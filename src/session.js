let live = null,
  timer = null,
  polling = null,
  transition = null
let note = '已关闭',
  networks = [],
  selected = ''

function occupied() {
  return (
    live?.testing ||
    live?.cancelling ||
    live?.verifying ||
    live?.reading ||
    (live?.size && !live.source && !live.saved)
  )
}
let setupIssue = ''
async function applySetup(choice, ticket = generation) {
  if (occupied()) throw Error('传输中，请完成后再改设置')
  const where = await locationSettings()
  if (choice && choice.grant !== where.grant) throw Error('收件目录已变化，请确认后再保存')
  if (choice && where.grant && choice.subdir !== where.subdir) {
    const subdir = typeof choice.subdir === 'string' ? choice.subdir.trim() : null
    if (!validChild(subdir) || (subdir === '' && choice.subdir !== ''))
      throw Error('请输入单层文件夹名称，不能以点开头或包含斜杠、冒号')
    await validateFolder({ ...where, subdir }, true)
    if (occupied() || where.grant !== (await kettu.call('settings.get', 'inbox')))
      throw Error('收件状态已变化，请重新检查')
    await kettu.call('storage.set', 'destination', { grant: where.grant, subdir })
    if (live && !live.source && !live.saved && !occupied()) {
      live.subdir = subdir
      live.root = where.grant + (subdir ? '/' + subdir : '')
    }
  }
  if (ticket !== generation) return
  if (!live) return begin('up', undefined, ticket)
  if (!live.source) await validateFolder(await locationSettings())
  await discover()
  if (!currentIP()) throw Error('没有找到局域网地址，请检查网络后重试')
  await checkLocalAddress(live)
}

let displaySerial = 0
function progress(s) {
  const base = s?.reading ? s.base : 0
  return {
    displayId: s?.displayId,
    followup: !!s?.followup,
    note,
    reading: !!s?.reading,
    start: s?.start,
    until: s?.until || 0,
    name: s?.name || '',
    size: s?.reading ? s.end - base : s?.size || 0,
    offset: (s?.offset || 0) - base,
  }
}
// Never wait on the UI or reload settings and history inside a transfer.
function reportProgress(s) {
  const now = Date.now()
  if (s !== live || (s.updated && now - s.updated < 450)) return
  s.updated = now
  kettu.call('ui.postMessage', { progress: progress(s) }, { view: 'lab' }).catch(() => {})
}
async function status() {
  const [{ root, grant, subdir }, outbound, items] = await Promise.all([
    locationSettings(),
    kettu.call('settings.get', 'outgoing'),
    history(),
  ])
  return {
    ...progress(live),
    grant,
    subdir,
    setupIssue,
    reach: live?.reach || 'unknown',
    history: items
      .filter((item) => item.root === root)
      .map(({ name, size, time, note }) => ({ name, size, time, note })),
    direct: live?.source?.at?.setting === 'inbox',
    picked: !!live?.source?.frame,
    pickId: live?.source?.id,
    sendId: live?.sendId,
    zip: live?.zip,
    ended: live?.ended,
    ip: currentIP(),
    networks,
    url: link(),
    on: !!live,
    folder: root || '',
    outgoing: outbound?.split('/').pop() || '',
    mode: live?.mode || '',
    speed: live?.speed,
    timing: timing(live),
    warning: live?.warning,
    saved: live?.saved || '',
  }
}
async function refresh() {
  await kettu.call('ui.postMessage', await status(), { view: 'lab' })
}
// Stop preempts discovery and invalidates unfinished starts, even during a UI transition.
let generation = 0
// No new session is reachable while its address is being checked.
let opening = null
function discardListener() {
  const pending = opening
  opening = null
  if (pending) pending.then((l) => kettu.call('network.close', l.handle)).catch(() => {})
}
async function stop() {
  generation++
  discardListener()
  if (transition?.sharing) transition = null
  setupIssue = ''

  const old = live
  live = null
  listing = null
  if (timer) clearTimeout(timer)
  if (polling) clearTimeout(polling)
  if (old) {
    old.slice?.finish()
    cancelWaiting(old, reply('已关闭', 410))
    await kettu.call('network.close', old.listener.handle)
    if (old.draining) await old.draining.catch(() => {})
    if (old.testing) await old.testing.catch(() => {})
    await removeTemp(old).catch(() => {})
  }
  note = '已关闭'
}
function expire(s, ms) {
  if (timer) clearTimeout(timer)
  s.until = Date.now() + ms
  timer = setTimeout(async () => {
    if (live === s) {
      // New requests already fail at the deadline. Let the open response finish.
      if (!s.reading) await stop()
      await refresh()
    }
  }, ms)
}

function makeSession(listener, id, where, source, owner, sendId) {
  return {
    listener,
    owner,
    sendId,
    path: '/' + id,
    url: listener.url + '/' + id,
    mode: source ? 'down' : 'up',
    ...where,
    port: listener.port,
    source,
    name: source?.name || '',
    size: source?.size || 0,
    offset: 0,
    revision: 0,
    pending: new Map(),
    checks: [],
    tmp: '.drop-' + id + '.part',
  }
}

async function renewCode(displayId) {
  const s = live
  const idle = () =>
    s &&
    live === s &&
    s.displayId === displayId &&
    link() &&
    !transition &&
    !occupied() &&
    !s.saved &&
    !s.followup &&
    !s.draining &&
    !s.pending.size
  if (idle()) {
    const id = await kettu.call('random.bytes', 16).catch(() => null)
    if (!id && idle()) note = '刷新失败，请重试'
    if (id && idle()) {
      const { listener, grant, subdir, root, reach, source, owner, sendId } = s
      activate(makeSession(listener, id, { grant, subdir, root, reach }, source, owner, sendId))
    }
  }
  await refresh()
}

async function begin(mode, pick, ticket = generation, task) {
  if (occupied()) throw Error('传输尚未完成，请先关闭当前服务')
  const received = live?.saved
  const [where] = await Promise.all([locationSettings(), discover(ticket)])
  if (ticket !== generation) return
  if (!currentIP()) throw Error('没有找到局域网 IPv4 地址，请连接 Wi-Fi 或有线网络')
  const source = mode === 'down' ? await openSource(pick, where) : null
  if (!source) {
    try {
      await validateFolder(where)
    } catch (e) {
      if (where.grant) setupIssue = e.message
      throw e
    }
  }
  if (ticket !== generation) return
  const id = await kettu.call('random.bytes', 16)
  if (ticket !== generation) return
  // Keep the current QR usable until we can atomically swap in the new random path.
  let listener = live?.listener
  if (!listener) {
    opening = kettu.call('network.listen', { name: 'Kettu Drop' })
    try {
      listener = await opening
    } catch (e) {
      if (ticket === generation) opening = null
      throw e
    }
    if (ticket !== generation) return
  }
  const s = makeSession(listener, id, where, source, task?.frame, task?.id)
  await checkLocalAddress(s)
  if (ticket !== generation) return
  // A small upload can finish during discovery. Keep its receipt and acknowledgement link.
  if (live?.saved !== received) return
  if (occupied()) throw Error('正在传输，请稍后再试')
  opening = null
  activate(s)
}

function activate(s) {
  if (polling) clearTimeout(polling)
  listing = null
  s.displayId = ++displaySerial
  live = s
  setupIssue = ''
  note = s.source ? '等待手机下载' : '等待扫码'
  expire(s, 3600000)
  async function updateNetwork() {
    if (live !== s) return
    const before = JSON.stringify(networks)
    try {
      await discover()
      if (live === s && (before !== JSON.stringify(networks) || s.reach === 'unreachable')) {
        const previous = s.reach
        await checkLocalAddress(s)
        if (previous !== s.reach || before !== JSON.stringify(networks)) await refresh()
      }
    } catch {}
    if (live === s) polling = setTimeout(updateNetwork, 60000)
  }
  polling = setTimeout(updateNetwork, 60000)
}
