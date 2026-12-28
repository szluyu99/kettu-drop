let live = null,
  timer = null,
  polling = null,
  transition = false
let note = '已关闭',
  networks = [],
  selected = ''

function occupied() {
  return (
    live?.testing || live?.verifying || live?.reading || (live?.size && !live.source && !live.saved)
  )
}
let setupIssue = '',
  configuring = false
async function applySetup(choice, ticket = generation) {
  if (occupied()) throw Error('传输中，请完成后再改设置')
  const where = await locationSettings()
  if (choice && choice.grant !== where.grant) throw Error('收件目录已变化，请确认后再保存')
  if (choice && where.grant && choice.subdir !== where.subdir) {
    if (!validChild(choice.subdir))
      throw Error('请输入单层文件夹名称，不能以点开头或包含斜杠、冒号')
    const subdir = choice.subdir.trim()
    if (!validChild(subdir)) throw Error('请使用普通文件夹名称')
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
  return {
    displayId: s?.displayId,
    note,
    reading: !!s?.reading,
    base: s?.base || 0,
    start: s?.start,
    until: s?.until || 0,
    name: s?.name || '',
    size: s?.size || 0,
    offset: s?.offset || 0,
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
    history: items.filter((item) => item.root === root),
    direct: !!live?.source?.at,
    picked: !!live?.source?.frame,
    pickId: live?.source?.id,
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
async function stop() {
  generation++
  setupIssue = ''
  await closeSession()
}
async function closeSession() {
  const old = live
  live = null
  listing = null
  if (timer) clearTimeout(timer)
  if (polling) clearTimeout(polling)
  if (old) {
    old.slice?.finish()
    cancelWaiting(old, reply('已关闭', 410))
    await kettu.call('network.close', old.handle)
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
      await stop()
      await refresh()
    }
  }, ms)
}

async function begin(mode, pick, ticket = generation) {
  if (occupied()) throw Error('传输尚未完成，请先关闭当前服务')
  await discover()
  if (!currentIP()) throw Error('没有找到局域网 IPv4 地址，请连接 Wi-Fi 或有线网络')
  const where = await locationSettings()
  let source,
    name = ''
  if (pick?.entry) {
    source = await openEntry(pick, where)
    name = pick.entry.name
  } else if (pick) {
    if (
      !pick.frame ||
      !pick.id ||
      typeof pick.name !== 'string' ||
      !pick.name ||
      /[\\/:\x00-\x1f]/.test(pick.name) ||
      !Number.isSafeInteger(pick.size) ||
      pick.size < 1
    )
      throw Error('请选择非空文件')
    source = pick
    name = pick.name
  } else if (mode === 'down') {
    const file = await kettu.call('settings.get', 'outgoing')
    if (!file) throw Error('请在插件详情的「发给手机的文件」中选择文件')
    source = await kettu.call('files.stat', { setting: 'outgoing' })
    if (!source || source.kind !== 'file' || !source.size) throw Error('请选择可读取的非空文件')
    name = file.split('/').pop()
  } else {
    try {
      await validateFolder(where)
    } catch (e) {
      if (where.grant) setupIssue = e.message
      throw e
    }
  }
  if (occupied()) throw Error('正在传输，请稍后再试')
  if (ticket !== generation) return
  await closeSession()
  const id = await kettu.call('random.bytes', 16)
  if (ticket !== generation) return
  const listener = await kettu.call('network.listen', { name: 'Kettu Drop' })
  if (ticket !== generation) {
    await kettu.call('network.close', listener.handle)
    return
  }
  const s = {
    displayId: ++displaySerial,
    handle: listener.handle,
    path: '/' + id,
    url: listener.url + '/' + id,
    mode,
    ...where,
    port: listener.port,
    source,
    version: source?.version,
    name,
    size: source?.size || 0,
    offset: 0,
    revision: 0,
    pending: new Map(),
    checks: [],
    tmp: '.drop-' + id + '.part',
  }
  live = s
  setupIssue = ''
  await checkLocalAddress(s)
  if (live !== s) return
  note = source ? '等待手机下载' : '等待扫码'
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
