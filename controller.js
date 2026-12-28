// macOS commands are limited to network discovery, our listener check and requested Finder actions.
// Upload bodies below 900,000 Base64 characters arrive inline. Above that,
// the listener splits them into <=512 KiB reads, which have independent padding.
const chunk = 656 * 1024,
  streamChunk = 512 * 1024,
  limit = 8 * 1024 ** 3
// The Kettu folder grant remains the only writable root. A transfer pins its
// subfolder so a later UI change cannot redirect an in-flight append or cleanup.
const target = (path, where) => ({
  setting: 'inbox',
  path: where.subdir ? where.subdir + '/' + path : path,
})
const validChild = (value) =>
  typeof value === 'string' &&
  value.length <= 64 &&
  !value.startsWith('.') &&
  !/[\\/:\x00-\x1f\u202e]/.test(value)
async function locationSettings() {
  const [grant, pref] = await Promise.all([
    kettu.call('settings.get', 'inbox'),
    kettu.call('storage.get', 'destination'),
  ])
  const subdir = grant && pref?.grant === grant && validChild(pref.subdir) ? pref.subdir : ''
  return { grant: grant || '', subdir, root: grant ? grant + (subdir ? '/' + subdir : '') : '' }
}
async function validateFolder(where, create = false) {
  if (!where.grant) throw Error('请在插件详情中选择收件目录')
  const parent = await kettu.call('files.stat', { setting: 'inbox' }).catch(() => null)
  if (parent?.kind !== 'folder') throw Error('收件目录不可用，请在插件详情中重新选择')
  if (where.subdir) {
    const at = { setting: 'inbox', path: where.subdir }
    let info = await kettu.call('files.stat', at)
    if (!info && create) {
      await kettu.call('files.mkdir', at)
      info = await kettu.call('files.stat', at)
    }
    if (info?.kind !== 'folder' || info.link) throw Error('子文件夹不可用，请更换名称或留空')
  }
}
// Kettu exposes no LAN preference. Test only our own listener on the Mac's
// selected private interface. No request, filename or secret is sent.
async function checkLocalAddress(s) {
  const ip = currentIP()
  if (!s || s !== live || s.reading || (s.size && !s.source)) return
  const revision = (s.checkId = (s.checkId || 0) + 1)
  let result = 'unknown'
  if (
    ip &&
    privateAddress(ip) &&
    networks.some((n) => n.ip === ip) &&
    Number.isInteger(s.port) &&
    s.port >= 1024 &&
    s.port <= 65535
  ) {
    try {
      const test = await kettu.call('process.run', {
        command: '/usr/bin/nc',
        args: ['-n', '-z', '-G', '1', ip, String(s.port)],
        timeoutMs: 1800,
      })
      if (!test.timedOut && test.exitCode === 0) result = 'reachable'
      else if (!test.timedOut && test.exitCode === 1) result = 'unreachable'
    } catch {}
  }
  if (s === live && s.checkId === revision && currentIP() === ip) s.reach = result
}
function occupied() {
  return (
    live?.testing || live?.verifying || live?.reading || (live?.size && !live.source && !live.saved)
  )
}
let setupIssue = '',
  configuring = false
async function applySetup(choice) {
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
  if (!live) return begin('up')
  if (!live.source) await validateFolder(await locationSettings())
  await discover()
  if (!currentIP()) throw Error('没有找到局域网地址，请检查网络后重试')
  await checkLocalAddress(live)
}

const reply = (body, status = 200) => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
let live = null,
  timer = null,
  polling = null,
  transition = false
let note = '已关闭',
  networks = [],
  selected = ''
function privateAddress(ip) {
  const numbers = ip.split('.')
  if (numbers.length !== 4 || numbers.some((n) => !/^\d{1,3}$/.test(n) || Number(n) > 255))
    return false
  const [a, b] = numbers.map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}
async function discover() {
  const [route, list] = await Promise.all([
    kettu
      .call('process.run', {
        command: '/sbin/route',
        args: ['-n', 'get', 'default'],
        timeoutMs: 2500,
      })
      .catch(() => null),
    kettu.call('process.run', { command: '/sbin/ifconfig', args: ['-a'], timeoutMs: 3000 }),
  ])
  if (list.exitCode !== 0 || list.timedOut) throw Error('地址查询失败，请重新检测')
  const preferred = route?.stdout.match(/interface:\s*(en\d+)\b/)?.[1]
  const found = []
  for (const group of list.stdout.split(/\n(?=\S)/)) {
    const name = group.match(/^(en\d+):/)?.[1]
    if (!name || /status:\s*inactive/.test(group) || !/<[^>]*\bUP\b/.test(group)) continue
    for (const line of group.split('\n')) {
      const ip = line.match(/^\s*inet\s+([0-9.]+)\s/)?.[1]
      if (ip && privateAddress(ip) && !found.some((x) => x.ip === ip)) found.push({ name, ip })
    }
  }
  const score = (x) => (x.name === preferred ? 0 : x.name === 'en0' ? 1 : 2)
  networks = found.sort((a, b) => score(a) - score(b))
  if (!found.some((x) => x.ip === selected)) selected = ''
}
const currentIP = () => selected || networks[0]?.ip || ''
function link() {
  const ip = currentIP()
  return live && ip && live.reach !== 'unreachable' ? live.url.replace('127.0.0.1', ip) : ''
}
async function status() {
  const [{ root, grant, subdir }, outbound, items] = await Promise.all([
    locationSettings(),
    kettu.call('settings.get', 'outgoing'),
    history(),
  ])
  return {
    note,
    grant,
    subdir,
    setupIssue,
    reach: live?.reach || 'unknown',
    history: items.filter((item) => item.root === root),
    reading: !!live?.reading,
    base: live?.base || 0,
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
    warning: live?.warning,
    start: live?.start,
    until: live?.until || 0,
    name: live?.name || '',
    saved: live?.saved || '',
    size: live?.size || 0,
    offset: live?.offset || 0,
  }
}
async function refresh() {
  await kettu.call('ui.postMessage', await status(), { view: 'lab' })
}
async function stop() {
  const old = live
  live = null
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
async function begin(mode, pick) {
  if (live?.testing || live?.reading || (live?.size && !live.source && !live.saved))
    throw Error('传输尚未完成，请先关闭当前服务')
  await discover()
  if (!currentIP()) throw Error('没有找到局域网 IPv4 地址，请连接 Wi-Fi 或有线网络')
  const where = await locationSettings()
  let source,
    name = ''
  if (pick) {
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
  if (live?.testing || live?.reading || (live?.size && !live.source && !live.saved))
    throw Error('正在传输，请稍后再试')
  await stop()
  const id = await kettu.call('random.bytes', 16)
  const listener = await kettu.call('network.listen', { name: 'Kettu Drop' })
  const s = {
    handle: listener.handle,
    path: '/' + id,
    url: listener.url + '/' + id,
    mode,
    ...where,
    port: listener.port,
    source,
    name,
    size: source?.size || 0,
    offset: 0,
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
async function command(action, ip, pick) {
  if (transition) {
    if (action === 'apply') await refresh()
    return
  }
  transition = true
  if (['apply', 'open', 'up', 'stop'].includes(action)) setupIssue = ''
  try {
    if (action === 'apply') {
      configuring = true
      await applySetup(pick)
    } else if (action === 'folder') await finder()
    else if (action === 'reveal' && typeof ip === 'string') await finder(ip)
    else if (action === 'clear') {
      const { root } = await locationSettings()
      await kettu.call(
        'storage.set',
        'history',
        (await history()).filter((item) => item.root !== root),
      )
    } else if (action === 'picked') await begin('down', pick)
    else if (action === 'stop') await stop()
    else if ((action === 'open' && !live) || action === 'up' || action === 'down')
      await begin(action === 'down' ? 'down' : 'up')
    else if (action === 'refresh' || action === 'open') {
      if (action === 'refresh') selected = ''
      await discover()
      await checkLocalAddress(live)
    } else if (action === 'select' && networks.some((n) => n.ip === ip)) {
      selected = ip
      await checkLocalAddress(live)
    }
  } catch (e) {
    if (action === 'apply') setupIssue = e.message || '检查失败，请重试'
    else note = e.message || '无法启动，请检查插件权限'
  } finally {
    configuring = false
    transition = false
  }
  await refresh()
}
kettu.on('action.run', async ({ action }) => {
  await command(action)
  if (action === 'open') return { open: { view: 'lab' } }
})
kettu.on('view.data', () => ({
  rows: [
    {
      id: 'status',
      title:
        (live?.reach === 'unreachable' ? '请检查局域网访问' : note) +
        ' · ' +
        (currentIP() || '未连接'),
    },
    ...(link() ? [{ id: 'lan', title: link() }] : []),
    ...(live?.reach === 'reachable' ? [{ id: 'local', title: '本机地址可连接' }] : []),
  ],
}))
kettu.on('settings.changed', async ({ key } = {}) => {
  setupIssue = ''
  if ((key === 'outgoing' && !live?.source) || (key === 'inbox' && live?.source)) return refresh()
  await stop()
  await refresh()
})
kettu.on('ui.message', async ({ view, message, frame }) => {
  if (view === 'lab' && message?.action === 'folders' && frame) {
    // Only list immediate folders while the settings panel is open.
    const grant = await kettu.call('settings.get', 'inbox')
    if (!grant || grant !== message.grant) return
    const list = await kettu.call('files.list', { setting: 'inbox', limit: 1000 }).catch(() => null)
    const folders = (list?.entries || [])
      .filter((x) => x.kind === 'folder' && !x.link && validChild(x.path))
      .map((x) => x.path)
    if (grant === (await kettu.call('settings.get', 'inbox')))
      await kettu.call('ui.postMessage', { folders, grant }, { frame })
    return
  }
  if (view === 'lab' && message?.action === 'leave') {
    if (live?.source?.frame === frame && frame && message.id === live.source.id) {
      await stop()
      await refresh()
    }
    return
  }
  if (view === 'lab' && message?.action === 'slice') {
    if (live?.slice && live.source.frame === frame && message.token === live.slice.token)
      live.slice.finish(message.data)
    return
  }
  if (
    view !== 'lab' ||
    !message ||
    ![
      'open',
      'apply',
      'refresh',
      'select',
      'up',
      'down',
      'stop',
      'picked',
      'folder',
      'reveal',
      'clear',
    ].includes(message.action)
  )
    return
  await command(message.action, message.ip, {
    frame,
    grant: message.grant,
    subdir: message.subdir,
    id: message.id,
    name: message.name,
    size: message.size,
  })
})
async function readBody(r) {
  if (!r.bodyHandle) {
    return r.encoding === 'base64'
      ? r.body
      : (await kettu.call('encoding.base64Encode', { data: r.body })).base64
  }
  // A slow request can span several separately padded base64 strings. Preserve
  // the last one or two bytes until the next fragment completes a triplet.
  let result = '',
    carry = [],
    total = 0
  for (;;) {
    const p = await kettu.call('network.read', r.bodyHandle, { encoding: 'base64' })
    const data = p.data || ''
    total += decodedLength(data)
    if (total > chunk + 3) throw Error('数据过长')
    if (!carry.length) {
      if (p.done) return result + data
      if (!data.endsWith('=')) {
        result += data
        continue
      }
      result += data.slice(0, -4)
      carry = (await kettu.call('encoding.base64Decode', { data: data.slice(-4), output: 'bytes' }))
        .bytes
      continue
    }
    for (let i = 0; i < data.length; i += 65536) {
      const part = await kettu.call('encoding.base64Decode', {
        data: data.slice(i, i + 65536),
        output: 'bytes',
      })
      const bytes = carry.concat(part.bytes)
      carry = bytes.splice(bytes.length - (bytes.length % 3))
      if (bytes.length) result += (await kettu.call('encoding.base64Encode', { bytes })).base64
    }
    if (p.done)
      return (
        result +
        (carry.length ? (await kettu.call('encoding.base64Encode', { bytes: carry })).base64 : '')
      )
  }
}
async function history() {
  const list = await kettu.call('storage.get', 'history')
  return Array.isArray(list) ? list : []
}
async function remember(s) {
  const item = {
    name: s.saved,
    size: s.size,
    time: Date.now(),
    note: s.warning || s.zip || '分块校验通过',
    root: s.root,
  }
  const items = await history()
  await kettu.call('storage.set', 'history', [item, ...items].slice(0, 15))
}
async function finder(name) {
  const where = await locationSettings(),
    { root } = where
  if (!root || !root.startsWith('/')) throw Error('请先选择收件目录')
  let args = [root]
  if (name !== undefined) {
    if (
      !name ||
      /[\\/:\x00-\x1f]/.test(name) ||
      name.startsWith('.') ||
      !(await history()).some((x) => x.name === name && x.root === root)
    )
      throw Error('请在原收件目录中查找')
    const info = await kettu.call('files.stat', target(name, where))
    if (info?.kind !== 'file' || info.link) throw Error('文件已移走或删除')
    args = ['-R', root + '/' + name]
  }
  const res = await kettu.call('process.run', { command: '/usr/bin/open', args, timeoutMs: 4000 })
  if (res.exitCode !== 0) throw Error('无法在 Finder 中显示')
}
// Read central-directory records in small windows. Do not extract files or trust
// lengths from an unverified archive. Leave unsupported archives on disk as-is.
async function inspectZip(s) {
  let cache,
    base = -1
  async function read(at, len) {
    if (live !== s || !Number.isSafeInteger(at) || at < 0 || at + len > s.size) throw Error()
    if (!cache || at < base || at + len > base + cache.length) {
      const f = await kettu.call('files.read', {
        ...target(s.finalName, s),
        offset: at,
        length: Math.max(65557, len),
        as: 'base64',
      })
      if (f.size !== s.size) throw Error()
      cache = (await kettu.call('encoding.base64Decode', { data: f.base64, output: 'bytes' })).bytes
      base = at
    }
    if (at + len > base + cache.length) throw Error()
    return cache.slice(at - base, at - base + len)
  }
  const u16 = (b, i) => b[i] + b[i + 1] * 256
  const u32 = (b, i) => u16(b, i) + u16(b, i + 2) * 65536
  const u64 = (b, i) => u32(b, i) + u32(b, i + 4) * 4294967296
  const start = Math.max(0, s.size - 65557),
    tail = await read(start, s.size - start)
  let j = tail.length - 22
  while (
    j >= 0 &&
    (tail[j] !== 80 || u32(tail, j) !== 0x06054b50 || j + 22 + u16(tail, j + 20) !== tail.length)
  )
    j--
  if (j < 0) return 'ZIP 缺少完整结尾，可能导出中断。请保留原文件。'
  if (u32(tail, j + 4) !== 0) return '分卷 ZIP 未检查，请保留全部分卷。'
  let end = start + j,
    count = u16(tail, j + 10),
    length = u32(tail, j + 12),
    pos = u32(tail, j + 16)
  if (count === 65535 || length === 4294967295 || pos === 4294967295) {
    const locator = await read(end - 20, 20)
    if (u32(locator, 0) !== 0x07064b50) return 'ZIP64 目录未确认，请检查原文件。'
    end = u64(locator, 8)
    const head = await read(end, 56)
    if (u32(head, 0) !== 0x06064b50) throw Error()
    count = u64(head, 32)
    length = u64(head, 40)
    pos = u64(head, 48)
  }
  if (!Number.isSafeInteger(count) || pos + length > end || count * 46 > length) throw Error()
  if (length > 8388608 || count > 50000) return 'ZIP 目录过大，未逐项检查。'
  const boundary = pos + length
  for (let i = 0; i < count; i++) {
    const entry = await read(pos, 46)
    if (u32(entry, 0) !== 0x02014b50) throw Error()
    pos += 46 + u16(entry, 28) + u16(entry, 30) + u16(entry, 32)
    if (pos > boundary) throw Error()
  }
  if (pos !== boundary) throw Error()
  s.zip = 'ZIP 目录可读 · ' + count + ' 项，未解压检查内容'
  return ''
}
function rangeOf(value, size) {
  if (!value) return [0, size]
  const m = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size, Number(m[2]) + 1) : size
  return start < end ? [start, end] : null
}
// The picker holds a browser File. Ask only that frame for the requested slice.
// No broad filesystem permission or second copy of the file is needed.
async function fromView(s, offset, length) {
  const token = await kettu.call('random.bytes', 12)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(), 15000)
    function finish(data) {
      clearTimeout(timer)
      s.slice = null
      if (typeof data === 'string' && decodedLength(data) === length) resolve(data)
      else reject(Error('请重新选择要分享的文件，并保持 Kettu Drop 页面打开'))
    }
    s.slice = { token, finish }
    kettu
      .call(
        'ui.postMessage',
        { read: s.source.id, token, offset, length },
        { frame: s.source.frame },
      )
      .then(
        (sent) => {
          if (!sent && s.slice?.token === token) finish()
        },
        () => {
          if (s.slice?.token === token) finish()
        },
      )
  })
}
async function fileBlock(s, offset, length) {
  const res = await kettu.call('files.read', { setting: 'outgoing', offset, length, as: 'base64' })
  if (
    res.size !== s.size ||
    (s.version && res.version !== s.version) ||
    !res.base64 ||
    decodedLength(res.base64) !== length
  )
    throw Error('文件已改变')
  s.version = res.version
  return res.base64
}
async function download(s, r, start, end) {
  // Prefetch one authorized file slice while the socket drains. File picker
  // messages have a separate rate limit and are requested one at a time.
  let ahead
  for (let offset = start; offset < end; offset += streamChunk) {
    if (live !== s) throw Error('已关闭')
    const length = Math.min(streamChunk, end - offset),
      next = offset + length
    let data
    if (s.source.frame) data = await fromView(s, offset, length)
    else {
      data = await (ahead || fileBlock(s, offset, length))
      if (!data) throw Error('文件已改变')
      if (next < end && s === live)
        ahead = fileBlock(s, next, Math.min(streamChunk, end - next)).catch(() => null)
    }
    if (s !== live) throw Error('已关闭')
    await kettu.call('network.write', r.id, data, { encoding: 'base64' })
    s.offset = next
    if (!s.updated || Date.now() - s.updated >= 450) {
      s.updated = Date.now()
      await refresh()
    }
  }
  await kettu.call('network.finish', r.id)
}
async function serveFile(s, r) {
  const range = rangeOf(r.headers.range, s.size)
  if (!range) return { status: 416, headers: { 'content-range': 'bytes */' + s.size } }
  const [start, end] = range
  const answer = {
    status: r.headers.range ? 206 : 200,
    headers: {
      'accept-ranges': 'bytes',
      'content-type': 'application/octet-stream',
      'content-disposition':
        "attachment; filename*=UTF-8''" + encodeURIComponent(s.name).replace(/'/g, '%27'),
      ...(r.headers.range
        ? { 'content-range': 'bytes ' + start + '-' + (end - 1) + '/' + s.size }
        : {}),
    },
  }
  if (r.method === 'HEAD') return answer
  if (s.reading) return reply('请稍后再试', 409)
  if (!s.source.frame) {
    const f = await kettu.call('files.stat', { setting: 'outgoing' })
    if (!f || f.modifiedAt !== s.source.modifiedAt || f.size !== s.size)
      return reply('文件已改变，请重新分享', 409)
    if (s.reading || s !== live) return reply('请稍后再试', 409)
  }
  s.reading = true
  s.start = Date.now()
  s.offset = start
  s.base = start
  note = '正在发送'
  setTimeout(async () => {
    try {
      await download(s, r, start, end)
      if (s === live) note = '已发送 · 可重复下载'
    } catch {
      if (s === live) note = '下载中断，请重试或重新选文件'
      await kettu.call('network.close', r.id).catch(() => {})
    } finally {
      s.reading = false
      if (s === live) await refresh()
    }
  }, 0)
  return { ...answer, more: true }
}
async function save(s) {
  const name = s.name
  const dot = name.lastIndexOf('.'),
    stem = dot > 0 ? name.slice(0, dot) : name,
    ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 0; i < 1000; i++) {
    const candidate = i ? stem + ' (' + i + ')' + ext : name
    if (await kettu.call('files.stat', target(candidate, s))) continue
    if (live !== s) throw Error('已关闭')
    await kettu.call('files.move', {
      from: target(s.tmp, s),
      to: target(candidate, s),
      replace: false,
    })
    s.ended = Date.now()
    s.finalName = candidate
    if (/\.zip$/i.test(name)) {
      s.warning = await inspectZip(s).catch(() => 'ZIP 目录未能读完整，请检查原文件。')
    }
    s.saved = candidate
    await remember(s).catch(() => {})
    kettu
      .call('system.notify', {
        title: 'Drop 已收件',
        body: [s.saved, s.warning].filter(Boolean).join(' · ').slice(0, 500),
      })
      .catch(() => {})
    if (s === live) note = s.warning ? '已保存 · 请检查 ZIP' : '已保存到收件目录'
    if (s === live) expire(s, 90000)
    return
  }
  throw Error('同名文件过多')
}
const decodedLength = (data) =>
  (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
const ack = (s) =>
  reply({
    offset: s.offset,
    done: !!s.saved,
    saved: s.saved || '',
    warning: s.warning || s.zip || '',
  })
function cancelWaiting(s, answer) {
  for (const item of s.pending.values()) item.resolve(answer)
  s.pending.clear()
}
async function append(s, item) {
  const { data, n, hash } = item
  const write = await kettu.call('files.write', {
    ...target(s.tmp, s),
    base64: data,
    mode: s.offset ? 'append' : 'create',
    ...(s.version ? { version: s.version } : {}),
  })
  s.version = write.version
  if (write.size !== s.offset + n) throw Error('写入长度错误')
  if (live !== s) return
  s.offset = write.size
  s.checks.push(hash)
  note = '正在接收'
  if (s.offset === s.size) await save(s)
  if (s.saved || !s.updated || Date.now() - s.updated >= 450) {
    s.updated = Date.now()
    // Do not hold the write queue for a progress-only redraw.
    if (s.saved) await refresh().catch(() => {})
    else refresh().catch(() => {})
  }
}
// Validate in parallel. Only the contiguous prefix may be committed and acknowledged.
async function drain(s) {
  while (live === s && s.pending.has(s.offset)) {
    const pos = s.offset,
      item = s.pending.get(pos)
    s.pending.delete(pos)
    s.writing = pos
    try {
      await append(s, item)
      item.resolve(live === s ? ack(s) : reply('已关闭', 410))
    } catch {
      note = '写入失败，请检查收件目录和磁盘空间'
      const failure = reply(note, 507)
      item.resolve(failure)
      cancelWaiting(s, failure)
      await refresh().catch(() => {})
      break
    } finally {
      s.writing = null
    }
  }
  s.draining = null
}
async function receive(s, r) {
  const size = Number(r.headers['x-size']),
    offset = Number(r.headers['x-offset'])
  const framed = r.headers['x-binary'] === '1'
  const n = Number(r.headers['content-length']) - (framed ? 3 : 0)
  const hash = r.headers['x-sha256'],
    key = r.headers['x-file']
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % chunk ||
    offset >= size ||
    n !== Math.min(chunk, size - offset) ||
    offset > s.offset + 3 * chunk
  )
    return reply('分块位置无效', 409)
  let name
  try {
    name = decodeURIComponent(r.headers['x-name'] || '')
  } catch {
    return reply('文件名无效', 400)
  }
  const valid = /^[A-Za-z0-9+/]{43}=$/
  if (
    !name ||
    name.length > 180 ||
    /[\\/:\u0000-\u001f\u202e]/.test(name) ||
    name.startsWith('.') ||
    !valid.test(hash) ||
    !valid.test(key) ||
    (!offset && key !== hash)
  )
    return reply('文件名或校验值无效', 400)
  let data
  try {
    data = await readBody(r)
  } catch {
    return reply('数据不完整，正在重试', 422)
  }
  if (framed) {
    if (!data.startsWith('/wD/')) return reply('分块格式错误', 422)
    data = data.slice(4)
  }
  if (!data || decodedLength(data) !== n) return reply('分块不完整', 422)
  const digest = await kettu.call('crypto.sha256', { data, encoding: 'base64' })
  if (digest.base64 !== hash) return reply('分块校验失败', 422)
  if (s !== live) return reply('已停止', 410)
  if (s.testing) return reply('测速中', 503)
  if (s.size && (s.size !== size || s.name !== name || s.key !== key))
    return reply('请重新选择原文件', 400)
  if (!s.size) {
    s.name = name
    s.size = size
    s.key = key
    s.start = Date.now()
    expire(s, 7200000)
  }
  if (offset < s.offset) {
    if (s.checks[offset / chunk] !== hash) return reply('分块内容冲突', 400)
    if (s.offset === size && !s.saved && s.draining) return reply('正在保存', 409)
    if (s.offset === size && !s.saved) {
      s.draining = save(s).finally(() => {
        s.draining = null
      })
      await s.draining
      await refresh()
    }
    return ack(s)
  }
  if (s.writing === offset || s.pending.has(offset)) return reply('等待写入', 409)
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      if (s.pending.delete(offset)) resolve(reply('等待前一块超时', 409))
    }, 5000)
    s.pending.set(offset, {
      data,
      n,
      hash,
      resolve(answer) {
        clearTimeout(deadline)
        resolve(answer)
      },
    })
    if (!s.draining && s.pending.has(s.offset)) s.draining = drain(s)
  })
}
async function removeTemp(s) {
  if (!s.version || s.saved || s.grant !== (await kettu.call('settings.get', 'inbox'))) return
  const file = await kettu.call('files.read', {
    ...target(s.tmp, s),
    offset: 0,
    length: 1,
    as: 'base64',
  })
  if (file.version === s.version) await kettu.call('files.delete', target(s.tmp, s))
}
// A short local append benchmark. Never write to the actual transfer or its history.
async function measureDisk(s, data) {
  const test = {
    grant: s.grant,
    subdir: s.subdir,
    tmp: '.drop-speed-' + (await kettu.call('random.bytes', 16)) + '.part',
  }
  let start
  try {
    // Include warm-up writes on the same file to measure sustained append throughput.
    const rounds = Math.ceil(8388608 / chunk)
    for (let i = 0; i < rounds * 2; i++) {
      if (i === rounds) start = Date.now()
      if (live !== s) throw Error('已关闭')
      const w = await kettu.call('files.write', {
        ...target(test.tmp, test),
        base64: data,
        mode: i ? 'append' : 'create',
        ...(i ? { version: test.version } : {}),
      })
      test.version = w.version
      if (w.size !== (i + 1) * chunk) throw Error('写入失败')
    }
    return Math.round((1000 * rounds * chunk) / Math.max(1, Date.now() - start))
  } finally {
    if (test.version && test.grant === (await kettu.call('settings.get', 'inbox'))) {
      // files.delete uses Trash. Empty our own scratch file before moving it there.
      try {
        const clean = await kettu.call('files.write', {
          ...target(test.tmp, test),
          mode: 'replace',
          version: test.version,
          text: '',
        })
        test.version = clean.version
      } finally {
        await removeTemp(test)
      }
    }
  }
}
async function probe(s, r, path) {
  if (s.size || s.source || s.testing) return reply('正在收发，请稍后测速', 409)
  if (Number(r.headers['content-length']) !== chunk) return reply('测速数据长度无效', 400)
  const data = await readBody(r)
  if (decodedLength(data) !== chunk) return reply('测速数据不完整', 422)
  if (path === '/probe') return reply({ bytes: chunk })
  const net = Number(r.headers['x-rate'])
  if (!Number.isSafeInteger(net) || net <= 0 || net > 1e11) return reply('测速结果无效', 400)
  if (s.size || s.testing || s.verifying || live !== s || Date.now() < (s.nextProbe || 0))
    return reply('请稍后重试', 409)
  s.nextProbe = Date.now() + 3000
  s.testing = measureDisk(s, data)
  try {
    const disk = await s.testing
    s.speed = { net, disk }
    await refresh()
    return reply(s.speed)
  } finally {
    s.testing = null
  }
}
kettu.on('network.request', async (r) => {
  const s = live
  if (!s || Date.now() >= s.until || !r.path.startsWith(s.path)) return reply('链接已失效', 404)
  const path = r.path.slice(s.path.length)
  if (!path && r.method === 'GET')
    return {
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' },
      body: phone,
    }
  if (path === '/status' && r.method === 'GET')
    return reply({
      name: s.name,
      offset: s.offset,
      size: s.size,
      checks: s.checks,
      key: s.key,
      warning: s.warning || s.zip,
      speed: s.speed,
      chunk,
      limit,
      done: !!s.saved,
      saved: s.saved || '',
      download: !!s.source,
    })
  if (path === '/file' && (r.method === 'GET' || r.method === 'HEAD') && s.source)
    return serveFile(s, r)
  if (r.method !== 'POST' || s.source) return reply('无效请求', 404)
  if (configuring) return reply('正在应用设置，请重试', 503)
  try {
    if (path === '/probe' || path === '/disk') return await probe(s, r, path)
    if (path !== '/part') return reply('无效请求', 404)
    if (s.testing || s.verifying >= 4) return reply('请稍后重试', 503)
    s.verifying = (s.verifying || 0) + 1
    try {
      return await receive(s, r)
    } finally {
      s.verifying--
    }
  } catch {
    return reply('请检查收件目录权限和磁盘空间', 507)
  }
})
