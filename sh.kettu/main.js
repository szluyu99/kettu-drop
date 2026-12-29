// src/network.js
// Kettu exposes no LAN preference. Test only our own listener on the Mac's
// selected private interface. No request, filename or secret is sent.
async function checkLocalAddress(s) {
  const ip = currentIP()
  if (!s || s.reading || (s.size && !s.source)) return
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
  if (s.checkId === revision && currentIP() === ip) s.reach = result
}

function privateAddress(ip) {
  const numbers = ip.split('.')
  if (numbers.length !== 4 || numbers.some((n) => !/^\d{1,3}$/.test(n) || Number(n) > 255))
    return false
  const [a, b] = numbers.map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}
async function discover(ticket = generation) {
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
  if (ticket !== generation) return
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
  if (!live || !ip || live.reach === 'unreachable' || Date.now() >= live.until) return ''
  return live.url.replace('127.0.0.1', ip)
}

// src/files.js
// The Kettu folder grant remains the only writable root. A transfer pins its
// subfolder so a later UI change cannot redirect an in-flight append or cleanup.
const target = (path, where) => ({
  setting: 'inbox',
  path: where.subdir ? where.subdir + '/' + path : path,
})
// Reject path separators, controls and directional overrides in displayed names.
const validName = (name) =>
  typeof name === 'string' && !!name && !/[\\/:\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name)
const component = (name) => validName(name) && !name.startsWith('.')
const validChild = (value) => value === '' || (component(value) && value.length <= 64)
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
  // Each Base64 SHA-256 is 44 characters. Even at 8 GiB the ordered
  // manifest fits one crypto call. Only a compact summary goes into storage.
  if (s.version && s.checks.length === Math.ceil(s.size / chunk)) {
    const digest = await kettu.call('crypto.sha256', { data: s.checks.join('') }).catch(() => null)
    if (digest)
      item.match = {
        original: s.name,
        chunk,
        first: s.checks[0],
        digest: digest.base64,
        version: s.version,
        warning: s.warning,
      }
  }
  const items = await history()
  await kettu.call('storage.set', 'history', [item, ...items].slice(0, 15))
}

// The check is advisory and never claims a writer or consumes the QR.
// Neither stage returns stored hashes, directory paths or a list of names.
async function duplicate(s, headers, confirm = false) {
  const root = s.root
  const idle = () =>
    live === s &&
    s.root === root &&
    !s.source &&
    !s.size &&
    !s.verifying &&
    !s.testing &&
    !s.pending.size &&
    !s.draining &&
    transition?.action !== 'apply' &&
    Date.now() < s.until
  const first = headers['x-file'],
    size = Number(headers['x-size']),
    digest = headers['x-digest']
  if (
    !first ||
    !idle() ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit ||
    (confirm && (!digest || Number(headers['x-revision']) !== s.revision))
  )
    return null
  try {
    const name = decodeURIComponent(headers['x-name'] || '')
    if (!component(name) || name.length > 180) return null
    for (const item of await history()) {
      const m = item.match
      if (
        !m ||
        item.root !== root ||
        item.size !== size ||
        m.chunk !== chunk ||
        m.first !== first ||
        (m.original !== name && item.name !== name) ||
        (confirm && m.digest !== digest) ||
        !component(item.name)
      )
        continue
      if (!idle()) return null
      const disk = await diskSource(target(item.name, s), s.grant, s.subdir).catch(() => null)
      if (disk?.version === m.version && disk?.size === size && idle()) {
        return confirm ? { name: item.name, warning: m.warning } : true
      }
    }
  } catch {} // Cache, storage or grant failures must never prevent a normal upload.
  return null
}
// Only a receipt in the current folder can supply an image to the requesting view.
// Keep Base64 chunks aligned and reserve UI bandwidth for transfer progress.
let previewBusy = false,
  previewEpoch = 0,
  previewAt = 0
async function thumbnail(frame, { id, folder, name, time }) {
  if (!Number.isSafeInteger(id)) return
  const post = (data) => kettu.call('ui.postMessage', { thumbnail: id, ...data }, { frame })
  if (previewBusy || occupied()) return post({ wait: true })
  const epoch = previewEpoch
  previewBusy = true
  try {
    const where = await locationSettings()
    if (
      !where.grant ||
      where.root !== folder ||
      !component(name) ||
      !/\.(jpe?g|png|webp|gif|avif)$/i.test(name)
    )
      return post({})
    const item = (await history()).find(
      (x) => x.root === folder && x.name === name && x.time === time,
    )
    if (!item?.size || item.size > 12 * 1024 ** 2) return post({})
    const source = await diskSource(target(name, where), where.grant, where.subdir)
    if (
      source.size !== item.size ||
      (item.match?.version ? source.version !== item.match.version : source.modifiedAt > item.time)
    )
      return post({})
    const step = 510 * 1024
    for (let offset = 0; offset < item.size; offset += step) {
      const delay = previewAt - Date.now() - 900
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      if (epoch !== previewEpoch) return post({})
      if (occupied()) return post({ wait: true })
      const length = Math.min(step, item.size - offset)
      const data = await fileBlock({ source, size: item.size }, offset, length)
      if ((await locationSettings()).root !== folder || epoch !== previewEpoch) return post({})
      previewAt = Math.max(previewAt, Date.now()) + Math.ceil(length / 2800)
      if (!(await post({ data, last: offset + length === item.size }))) return
    }
  } catch {
    await post({}).catch(() => {})
  } finally {
    previewBusy = false
  }
}

async function finder(name) {
  const where = await locationSettings(),
    { root } = where
  if (!root || !root.startsWith('/')) throw Error('请先选择收件目录')
  let args = [root]
  if (name !== undefined) {
    if (!component(name) || !(await history()).some((x) => x.name === name && x.root === root))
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
    if (s === live) {
      note = s.warning ? '已保存 · 请检查 ZIP' : '已保存到收件目录'
      s.continuous = true
      expire(s, continueMs)
    }
    return
  }
  throw Error('同名文件过多')
}

async function removeTemp(s) {
  if (!s.version || s.saved || s.grant !== (await kettu.call('settings.get', 'inbox'))) return
  // Delete uses Trash. Empty only our last write, then verify before moving it.
  const at = target(s.tmp, s)
  const clean = await kettu.call('files.write', { ...at, version: s.version, text: '' })
  const file = await kettu.call('files.read', { ...at, length: 1, as: 'base64' })
  if (file.version === clean.version && s.grant === (await kettu.call('settings.get', 'inbox')))
    await kettu.call('files.delete', at)
}

// src/download.js
// One transient listing, bound to the requesting desktop frame. The frame can
// only choose an index from this page. No path or directory listing goes over HTTP.
let listing = null
async function checkParents(dir) {
  let path = ''
  for (const name of dir.split('/').filter(Boolean)) {
    if (!component(name)) throw Error('目录不可用')
    path = path ? path + '/' + name : name
    const f = await kettu.call('files.stat', { setting: 'inbox', path })
    if (f?.kind !== 'folder' || f.link) throw Error('目录已变化，请重新选择')
  }
}
const showPicker = (frame, picker) => kettu.call('ui.postMessage', { picker }, { frame })
const pickerError = ({ frame, id }, error) => showPicker(frame, { sendId: id, error })
async function directAction(frame, msg) {
  if (msg.action === 'closeFiles') {
    if (transition?.sharing && transition.frame === frame && transition.id !== msg.sendId) return
    if (listing?.frame === frame && (!msg.token || listing.token === msg.token)) listing = null
    cancelSelection(frame, msg.sendId)
    // The user can cancel just after the code is ready but before it is drawn.
    if (msg.sendId && live?.sendId === msg.sendId && live.owner === frame) {
      await stop()
      await refresh()
    }
    return
  }
  const { action, token, index, sendId } = msg
  const page = listing
  const fail = (error) => showPicker(frame, { sendId, listId: msg.listId, error })
  if (action !== 'listFiles' && (!page?.entries || page.frame !== frame || page.token !== token))
    return fail('列表已更新，请重新选择')
  const entry = action === 'chooseFile' && Number.isInteger(index) && page.entries[index]
  if (action === 'chooseFile' && !entry) return fail('请选择文件')
  if (entry?.kind === 'file')
    return command('direct', null, {
      entry,
      grant: page.grant,
      dir: page.dir,
      frame,
      token,
      sendId,
    })
  if (transition || occupied()) return fail('传输中，请稍后重试')
  // Closing or superseding the panel invalidates even a still-loading page.
  const request = { frame, token }
  listing = request
  try {
    const where = await locationSettings()
    if (!where.grant) throw Error('请先授权收件目录')
    let dir = where.subdir,
      cursor
    if (action !== 'listFiles') {
      if (page.grant !== where.grant) throw Error('授权目录已变化')
      if (action === 'parent') dir = page.dir.split('/').slice(0, -1).join('/')
      else if (action === 'moreFiles' && page.next) {
        dir = page.dir
        cursor = page.next
      } else if (entry?.kind === 'folder') dir = entry.path
      else throw Error('请选择文件')
    }
    if (listing !== request) return
    await checkParents(dir)
    const options = {
      setting: 'inbox',
      limit: 150,
      ...(dir ? { path: dir } : {}),
      ...(cursor ? { cursor } : {}),
    }
    const result = await kettu.call('files.list', options)
    if (where.grant !== (await kettu.call('settings.get', 'inbox'))) throw Error('授权目录已变化')
    const prefix = dir ? dir + '/' : ''
    const entries = []
    for (const entry of result.entries) {
      const name = entry.path.slice(prefix.length)
      if (!entry.path.startsWith(prefix) || !component(name) || entry.link) continue
      if (entry.kind === 'folder' || (entry.kind === 'file' && entry.size > 0))
        entries.push({ ...entry, name })
    }
    const nextToken = await kettu.call('random.bytes', 12)
    if (listing !== request) return
    listing = { token: nextToken, frame, grant: where.grant, dir, entries, next: result.nextCursor }
    await showPicker(frame, {
      token: nextToken,
      listId: msg.listId,
      dir,
      paged: !!cursor,
      next: !!result.nextCursor,
      entries: entries.map(({ name, size, kind }) => ({ name, size, kind })),
    })
  } catch (e) {
    if (listing === request) await fail(e.message || '无法读取目录')
  }
}

// Pin both kinds of disk-backed shares before exposing a QR, including the preset.
async function diskSource(at, grant, dir, expected) {
  if (dir) await checkParents(dir)
  const f = await kettu.call('files.stat', at)
  if (
    f?.kind !== 'file' ||
    f.link ||
    !f.size ||
    (expected && (f.size !== expected.size || f.modifiedAt !== expected.modifiedAt))
  )
    throw Error('文件已变化，请重新选择')
  const head = await kettu.call('files.read', { ...at, offset: 0, length: 1, as: 'base64' })
  if (
    !head.version ||
    head.size !== f.size ||
    grant !== (await kettu.call('settings.get', at.setting))
  )
    throw Error('文件或授权已变化，请重新选择')
  return { at, grant, dir, size: f.size, modifiedAt: f.modifiedAt, version: head.version }
}

async function openSource(pick, where) {
  if (!pick) {
    const grant = await kettu.call('settings.get', 'outgoing')
    if (!grant) throw Error('请在插件详情的「发给手机的文件」中选择文件')
    const name = grant.split('/').pop()
    if (!validName(name)) throw Error('请重新选择文件')
    return { ...(await diskSource({ setting: 'outgoing' }, grant)), name }
  }
  if (pick.entry) {
    if (
      listing?.token !== pick.token ||
      listing?.frame !== pick.frame ||
      where.grant !== pick.grant
    )
      throw Error('授权已变化，请重新选择文件')
    const at = { setting: 'inbox', path: pick.entry.path }
    return { ...(await diskSource(at, pick.grant, pick.dir, pick.entry)), name: pick.entry.name }
  }
  const { frame, id, name, size } = pick
  if (!frame || !id || !validName(name) || !Number.isSafeInteger(size) || size < 1)
    throw Error('请选择有效的非空文件')
  return { frame, id, name, size }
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
  if (s !== live) throw Error('已关闭')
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
  const { at, version } = s.source
  const res = await kettu.call('files.read', { ...at, offset, length, as: 'base64' })
  if (
    res.size !== s.size ||
    res.version !== version ||
    !res.base64 ||
    decodedLength(res.base64) !== length
  )
    throw Error('文件已改变')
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
    reportProgress(s)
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
  const { at, grant, dir, version } = s.source
  if (at) {
    const current = await diskSource(at, grant, dir, s.source).catch(() => null)
    if (s !== live) return reply('链接已失效', 410)
    if (current?.version !== version) return reply('文件已改变，请重新分享', 409)
  }
  if (r.method === 'HEAD') return answer
  if (s.reading) return reply('请稍后再试', 409)
  s.reading = true
  s.start = Date.now()
  s.offset = start
  s.base = start
  s.end = end
  s.updated = 0
  const partial = end - start < s.size
  note = partial ? '正在分段发送' : '正在发送'
  setTimeout(async () => {
    try {
      await download(s, r, start, end)
      if (s === live) note = partial ? '已发送部分内容' : '已发送 · 可重复下载'
    } catch {
      if (s === live) note = '下载中断，请重试或重新选文件'
      await kettu.call('network.close', r.id).catch(() => {})
    } finally {
      s.reading = false
      if (s === live) {
        if (Date.now() >= s.until) await stop()
        await refresh()
      }
    }
  }, 0)
  return { ...answer, more: true }
}

// src/upload.js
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

const decodedLength = (data) =>
  (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
function timing(s) {
  if (!s?.checks.length) return null
  const count = s.checks.length
  return { hash: s.hashMs / count, write: s.writeMs / count }
}
const continueMs = 10 * 60 * 1000
function receipt(s, id) {
  return {
    done: true,
    revision: s.revision,
    saved: s.saved,
    size: s.size,
    timing: timing(s),
    warning: s.warning || s.zip || '',
    remaining: id === s.writer.id ? Math.max(0, s.until - Date.now()) : 0,
  }
}
const ack = (s, id = s.writer?.id) =>
  reply({ offset: s.offset, ...(s.saved ? receipt(s, id) : { done: false }) })
function cancelWaiting(s, answer) {
  for (const item of s.pending.values()) item.resolve(answer)
  s.pending.clear()
}
async function append(s, item) {
  const { data, n, hash } = item
  const writeStart = Date.now()
  const write = await kettu.call('files.write', {
    ...target(s.tmp, s),
    base64: data,
    mode: s.offset ? 'append' : 'create',
    ...(s.version ? { version: s.version } : {}),
  })
  s.version = write.version
  if (write.size !== s.offset + n) throw Error('写入长度错误')
  if (live !== s || s.cancelling) return
  // Out-of-order packets alone must not reserve the file or the two-hour window.
  if (!s.offset) {
    const { name, size, key } = s.writer
    Object.assign(s, { name, size, key, start: writeStart })
    expire(s, 7200000)
  }
  s.writer.until = Date.now() + leaseMs
  s.writeMs = (s.writeMs || 0) + Math.max(0, Date.now() - writeStart)
  s.hashMs = (s.hashMs || 0) + item.hashMs
  s.offset = write.size
  s.checks.push(hash)
  note = '正在接收'
  if (s.offset === s.size) await save(s)
  if (s.saved) await refresh().catch(() => {})
  else reportProgress(s)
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
      if (s.cancelling && !s.saved) item.resolve(reply('发送已取消', 423))
      else item.resolve(live === s ? ack(s) : reply('已关闭', 410))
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
const leaseMs = 8000
// Keep the listener, retire old packets and give the next file a distinct temp path.
function resetUpload(s, followup = null) {
  s.revision++
  Object.assign(s, {
    writer: null,
    followup,
    saved: '',
    finalName: '',
    warning: '',
    zip: '',
    ended: 0,
    version: null,
    key: null,
    name: '',
    size: 0,
    offset: 0,
    checks: [],
    start: 0,
    updated: 0,
    hashMs: 0,
    writeMs: 0,
    displayId: ++displaySerial,
    tmp: '.drop-' + s.path.slice(1) + '-' + s.revision + '.part',
  })
  note = followup ? '等待继续发送' : '等待扫码'
}

async function nextUpload(s, headers) {
  const id = headers['x-upload'],
    revision = Number(headers['x-revision'])
  // The first response may have been lost before the phone sent any data.
  if (s.followup && s.followup === id && revision + 1 === s.revision) return
  if (!s.saved || s.writer.id !== id || revision !== s.revision)
    return reply('收件状态已变化，请刷新页面', 423)
  if (s.draining || transition) return reply('正在保存，请稍后重试', 409)
  let where
  try {
    where = await locationSettings()
    await validateFolder(where)
  } catch {
    return reply('请检查 Mac 收件目录', 507)
  }
  if (live !== s || Date.now() >= s.until) return reply('链接已失效', 410)
  if (transition || revision !== s.revision || where.grant !== s.grant)
    return reply('收件状态已变化，请重试', 409)
  Object.assign(s, where)
  resetUpload(s, id)
  expire(s, continueMs)
  await refresh().catch(() => {})
}

async function cancelUpload(s, headers) {
  const id = headers['x-upload'],
    revision = Number(headers['x-revision'])
  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(revision)) return reply('请求无效', 400)
  if (s.saved) return ack(s, id)
  const owner = s.writer
  if (!owner && revision < s.revision) return reply({ revision: s.revision })
  if (revision !== s.revision && !(owner?.id === id && revision === owner.revision))
    return reply('任务已变化，请刷新页面', 423)
  if (s.testing || (owner && owner.id !== id && (s.verifying || Date.now() < owner.until)))
    return reply('其他页面正在发送，请稍后重试', 409)

  s.cancelling = true
  try {
    cancelWaiting(s, reply('发送已取消', 423))
    if (s.draining) await s.draining.catch(() => {})
    if (s.saved) return ack(s, id)
    await removeTemp(s).catch(() => {})
    if (live !== s) return reply('已关闭', 410)
    if (s.size)
      expire(s, Math.max(1, Math.min(s.continuous ? continueMs : 3600000, s.until - Date.now())))
    resetUpload(s)
    await refresh().catch(() => {})
    return reply({ revision: s.revision })
  } finally {
    s.cancelling = false
  }
}
// Revision and verified offset prevent late packets from reclaiming a transfer.
function admit(s, headers, meta) {
  const id = headers['x-upload']
  const revision = Number(headers['x-revision']),
    base = Number(headers['x-base'])
  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(revision) || !Number.isSafeInteger(base))
    return reply('请重新扫码上传', 400)
  const owner = s.writer
  const same = owner && owner.id === id && owner.revision === revision
  const pinned = s.size ? s : same ? owner : null
  if (pinned && (meta.name !== pinned.name || meta.key !== pinned.key || meta.size !== pinned.size))
    return reply('请重新选择原文件', 400)
  if (!same) {
    if (s.saved || revision !== s.revision || base !== s.offset)
      return reply('收件进度已变化，请重新选择原文件', 423)
    if (owner && (s.draining || s.pending.size || (owner.id !== id && Date.now() < owner.until)))
      return reply('另一个页面正在上传，请稍后重试', 409)
    s.followup = null
    s.writer = { ...meta, id, revision, base }
    s.revision++
  } else if (base !== owner.base) return reply('续传进度不一致', 400)
  s.writer.until = Date.now() + leaseMs
  return null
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
    !component(name) ||
    name.length > 180 ||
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
  const hashStart = Date.now()
  const digest = await kettu.call('crypto.sha256', { data, encoding: 'base64' })
  const hashMs = Math.max(0, Date.now() - hashStart)
  if (digest.base64 !== hash) return reply('分块校验失败', 422)
  if (s !== live) return reply('已停止', 410)
  if (s.cancelling) return reply('发送已取消', 423)
  if (s.testing) return reply('测速中', 503)
  const denied = admit(s, r.headers, { name, size, key })
  if (denied) return denied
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
      if (!s.pending.delete(offset)) return
      if (!s.offset && !s.pending.size && !s.draining) s.writer.until = 0
      resolve(reply('等待前一块超时', 409))
    }, 5000)
    s.pending.set(offset, {
      data,
      n,
      hash,
      hashMs,
      resolve(answer) {
        clearTimeout(deadline)
        resolve(answer)
      },
    })
    if (!s.draining && s.pending.has(s.offset)) s.draining = drain(s)
  })
}

// src/speed.js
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
    await removeTemp(test)
  }
}
// Measure calls over the same payload and the same bridge as uploads. These
// independent rates have overlapping work and cannot be added together.
async function measureMac(s, data) {
  const since = Date.now()
  for (let i = 0; i < 8; i++) {
    if (s !== live) throw Error('已关闭')
    await kettu.call('crypto.sha256', { data, encoding: 'base64' })
  }
  const mac = Math.round((8000 * chunk) / Math.max(1, Date.now() - since))
  return { mac, disk: await measureDisk(s, data) }
}
async function probe(s, r, path) {
  if (s.size || s.source || s.testing) return reply('正在收发，请稍后测速', 409)
  if (Number(r.headers['content-length']) !== chunk) return reply('测速数据长度无效', 400)
  const data = await readBody(r)
  if (decodedLength(data) !== chunk) return reply('测速数据不完整', 422)
  if (path === '/probe') return reply({ bytes: chunk })
  const net = Number(r.headers['x-rate'])
  const phone = Number(r.headers['x-phone-rate'] || 0)
  if (
    !Number.isSafeInteger(net) ||
    net <= 0 ||
    net > 1e11 ||
    !Number.isSafeInteger(phone) ||
    phone < 0 ||
    phone > 1e11
  )
    return reply('测速结果无效', 400)
  if (s.size || s.testing || s.verifying || live !== s || Date.now() < (s.nextProbe || 0))
    return reply('请稍后重试', 409)
  s.nextProbe = Date.now() + 3000
  s.testing = measureMac(s, data)
  try {
    const { mac, disk } = await s.testing
    s.speed = { net, phone, mac, disk }
    await refresh()
    return reply(s.speed)
  } finally {
    s.testing = null
  }
}

// src/session.js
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

// controller.js
// macOS commands are limited to network discovery, our listener check and requested Finder actions.
// Upload bodies below 900,000 Base64 characters arrive inline. Above that,
// the listener splits them into <=512 KiB reads, which have independent padding.
const chunk = 656 * 1024,
  streamChunk = 512 * 1024,
  limit = 8 * 1024 ** 3

const reply = (body, status = 200) => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// A cancelled selection must release the UI immediately, even while its network
// probe is pending. Only the selecting frame can supersede it.
function cancelSelection(frame, id) {
  if (!transition?.sharing || transition.frame !== frame || (id && id !== transition.id)) return
  generation++
  transition = null
  discardListener()
}

async function command(action, ip, pick) {
  // Reopening a healthy session can reuse its QR. Network polling stays active.
  if (action === 'open' && live?.reach === 'reachable' && currentIP()) return refresh()
  if (action === 'stop') {
    await stop()
    await refresh()
    return
  }
  const sharing = ['picked', 'direct', 'down'].includes(action)
  const task = { action, sharing, frame: pick?.frame, id: pick?.sendId }
  if (sharing && transition?.sharing && transition.frame === task.frame) {
    if (task.id && task.id === transition.id) return
    cancelSelection(task.frame)
  }
  const ticket = generation
  if (transition) {
    if (sharing && task.frame) return pickerError(task, '请稍后重试')
    if (action === 'apply') await refresh()
    return
  }
  transition = task
  if (['apply', 'open', 'up'].includes(action)) setupIssue = ''
  try {
    if (action === 'apply') await applySetup(pick)
    else if (action === 'folder') await finder()
    else if (action === 'reveal' && typeof ip === 'string') await finder(ip)
    else if (action === 'clear') {
      const { root } = await locationSettings()
      await kettu.call(
        'storage.set',
        'history',
        (await history()).filter((item) => item.root !== root),
      )
      previewEpoch++
    } else if (sharing) await begin('down', action === 'down' ? undefined : pick, ticket, task)
    else if ((action === 'open' && !live) || action === 'up') await begin('up')
    else if (action === 'refresh' || action === 'open') {
      if (action === 'refresh') selected = ''
      await discover()
      await checkLocalAddress(live)
    } else if (action === 'select' && networks.some((n) => n.ip === ip)) {
      selected = ip
      await checkLocalAddress(live)
    }
  } catch (e) {
    if (ticket !== generation) return
    if (sharing && task.frame && (task.id || action === 'direct'))
      return pickerError(task, e.message || '无法发送文件')
    if (action === 'apply') setupIssue = e.message || '检查失败，请重试'
    else note = e.message || '无法启动，请检查插件权限'
  } finally {
    if (transition === task) transition = null
  }
  if (ticket === generation) await refresh()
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
  const task = transition
  if (task?.sharing) cancelSelection(task.frame)
  if (key === 'inbox') listing = null
  const activeSetting = live?.source ? live.source.at?.setting : 'inbox'
  if (!['inbox', 'outgoing'].includes(key) || key === activeSetting) await stop()
  if (task?.sharing && task.frame && task.id) await pickerError(task, '设置已变化，请重新选择')
  await refresh()
})
kettu.on('ui.message', async ({ view, message, frame }) => {
  if (view !== 'lab' || !message) return
  if (frame && message.action === 'renewCode') return renewCode(message.displayId)
  if (frame && message.action === 'copyLink') {
    const url = link()
    // Only write the current link, never text supplied by a page.
    if (!url || live.saved || live.followup || message.displayId !== live.displayId)
      return refresh()
    const copied = await kettu.call('system.clipboard.write', url).then(
      () => true,
      () => false,
    )
    if (url === link())
      await kettu.call('ui.postMessage', { copied, displayId: message.displayId }, { frame })
    return
  }
  if (frame && message.action === 'thumbnail') return thumbnail(frame, message)
  if (
    frame &&
    ['listFiles', 'chooseFile', 'parent', 'moreFiles', 'closeFiles'].includes(message.action)
  )
    return directAction(frame, message)
  if (message.action === 'folders' && frame) {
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
  if (message.action === 'leave') {
    if (live?.source?.frame === frame && frame && message.id === live.source.id) {
      await stop()
      await refresh()
    }
    return
  }
  if (message.action === 'slice') {
    if (live?.slice && live.source.frame === frame && message.token === live.slice.token)
      live.slice.finish(message.data)
    return
  }
  if (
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
    sendId: message.sendId,
    grant: message.grant,
    subdir: message.subdir,
    id: message.id,
    name: message.name,
    size: message.size,
  })
})

kettu.on('network.request', async (r) => {
  const s = live
  if (!s || Date.now() >= s.until || !r.path.startsWith(s.path)) return reply('链接已失效', 404)
  const path = r.path.slice(s.path.length)
  if (s.cancelling) return reply('正在取消发送，请稍后重试', 409)
  if (!path && r.method === 'GET')
    return {
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' },
      body: phone,
    }
  const next = path === '/next' && r.method === 'POST' && !s.source
  if (s.followup && r.headers['x-upload'] !== s.followup && path !== '/status')
    return reply('请在原页面继续发送', 423)
  if (next) {
    const error = await nextUpload(s, r.headers)
    if (error) return error
  }
  if (next || ((path === '/status' || path === '/resume') && r.method === 'GET')) {
    const resume = path !== '/status' && !s.saved && !s.source
    const candidate = resume && (await duplicate(s, r.headers))
    if (s !== live) return reply('链接已失效', 410)
    return reply({
      candidate: candidate || undefined,
      name: s.name,
      offset: s.offset,
      size: s.size,
      revision: s.revision,
      ...(resume ? { checks: s.checks, key: s.key } : {}),
      speed: s.speed,
      chunk,
      limit,
      ...(s.saved ? receipt(s, r.headers['x-upload']) : { done: false, saved: '' }),
      download: !!s.source,
    })
  }
  if (path === '/file' && (r.method === 'GET' || r.method === 'HEAD') && s.source)
    return serveFile(s, r)
  if (r.method !== 'POST' || s.source) return reply('无效请求', 404)
  if (transition?.action === 'apply') return reply('正在应用设置，请重试', 503)
  if (path === '/cancel') return cancelUpload(s, r.headers)
  if (path === '/duplicate') {
    const match = await duplicate(s, r.headers, true)
    if (match && s === live && s.followup) {
      expire(s, continueMs)
      await refresh().catch(() => {})
    }
    return reply({ duplicate: match, remaining: match && s.followup ? continueMs : undefined })
  }
  try {
    if (path === '/probe' || path === '/disk') return await probe(s, r, path)
    if (path !== '/part') return reply('无效请求', 404)
    if (
      s.writer &&
      r.headers['x-upload'] !== s.writer.id &&
      Number(r.headers['x-revision']) !== s.revision
    )
      return reply('此收件码已有上传任务', 423)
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

const phone="<!doctype html>\n<html lang=\"zh-CN\">\n  <meta charset=\"utf-8\" />\n  <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\" />\n  <title>Kettu Drop</title>\n  <style>\n    :root {\n      color-scheme: light dark;\n      --bg: #f2f7f5;\n      --paper: #fff;\n      --ink: #142d29;\n      --sub: #576e68;\n      --accent: #07705e;\n      --soft: #d9f4e9;\n      --line: #dfebe6;\n      --warn: #a3461d;\n    }\n    @media (prefers-color-scheme: dark) {\n      :root {\n        --bg: #121917;\n        --paper: #1a2623;\n        --ink: #eff7f4;\n        --sub: #b1c5bf;\n        --accent: #7be2c3;\n        --soft: #23483d;\n        --line: #344b43;\n        --warn: #ffb17e;\n      }\n    }\n    * {\n      box-sizing: border-box;\n    }\n    [hidden],\n    :empty:is(#speed, #result, #resume-info) {\n      display: none !important;\n    }\n    body {\n      margin: 0;\n      background: var(--bg);\n      color: var(--ink);\n      font:\n        16px/1.55 -apple-system,\n        BlinkMacSystemFont,\n        'PingFang SC',\n        system-ui,\n        sans-serif;\n      padding: clamp(22px, 6vh, 70px) 5vw;\n      font-variant-numeric: tabular-nums;\n    }\n    main {\n      max-width: 430px;\n      margin: auto;\n    }\n    header {\n      display: flex;\n      align-items: center;\n      gap: 9px;\n      font-size: 18px;\n      font-weight: 680;\n      letter-spacing: -0.5px;\n      margin: 0 3px 22px;\n    }\n    #state {\n      margin-left: auto;\n      color: var(--sub);\n      font-size: 13px;\n      font-weight: 500;\n      letter-spacing: 0;\n    }\n    #state::before {\n      content: '';\n      display: inline-block;\n      width: 7px;\n      height: 7px;\n      border-radius: 50%;\n      background: currentColor;\n      margin-right: 7px;\n      vertical-align: 2px;\n    }\n    #state.connected {\n      color: var(--accent);\n    }\n    #info.error,\n    #hint.warning {\n      color: var(--warn);\n    }\n    section {\n      text-align: center;\n      padding: clamp(18px, 6vw, 32px);\n      border-radius: 23px;\n      background: var(--paper);\n      box-shadow: 0 6px 24px #0a362f06;\n      border: 1px solid var(--line);\n      overflow-wrap: anywhere;\n    }\n    #devices {\n      display: block;\n      margin: 8px auto 18px;\n      color: var(--accent);\n      width: 180px;\n      max-width: 100%;\n    }\n    #devices.download {\n      transform: scaleX(-1);\n    }\n    #success {\n      background: var(--soft);\n      color: var(--accent);\n      border-radius: 50%;\n      padding: 17px;\n      margin: 8px auto;\n    }\n    h1 {\n      font-size: 25px;\n      letter-spacing: -0.5px;\n      margin: 6px 0;\n      font-weight: 660;\n    }\n    p {\n      margin: 0;\n    }\n    #name,\n    #hint,\n    #info {\n      font-size: 14px;\n      color: var(--sub);\n    }\n    #name.file {\n      font-weight: 550;\n      color: var(--ink);\n    }\n    #info:not(:empty) {\n      margin-top: 8px;\n    }\n    #hint {\n      margin-top: 15px;\n      font-size: 13px;\n    }\n    progress {\n      width: 100%;\n      display: block;\n      appearance: none;\n      background: var(--line);\n      height: 8px;\n      margin: 20px 0 12px;\n      border-radius: 9px;\n      overflow: hidden;\n      border: none;\n      accent-color: var(--accent);\n    }\n    progress::-webkit-progress-bar {\n      background: var(--line);\n    }\n    progress::-webkit-progress-value {\n      background: var(--accent);\n      border-radius: 8px;\n    }\n    #speed {\n      font-size: 14px;\n      color: var(--accent);\n      margin-top: 5px;\n      font-weight: 600;\n    }\n    button {\n      display: block;\n      cursor: pointer;\n      color: #fff;\n      border: 0;\n      background: #087762;\n      font: inherit;\n      font-weight: 600;\n      min-height: 50px;\n      border-radius: 13px;\n      padding: 13px 12px;\n      margin: 25px 0 0;\n      width: 100%;\n    }\n    button:disabled {\n      opacity: 0.75;\n    }\n    #again,\n    #probe {\n      color: var(--accent);\n      background: transparent;\n      margin: 10px auto 0;\n      font-size: 14px;\n      width: fit-content;\n      min-height: 44px;\n    }\n    #result,\n    #timing,\n    #resume-info {\n      white-space: pre-line;\n      font-size: 13px;\n      font-variant-numeric: tabular-nums;\n      color: var(--sub);\n      margin: 12px auto 0;\n    }\n    #result,\n    #times {\n      overflow-wrap: anywhere;\n      background: var(--paper);\n      border-radius: 14px;\n      text-align: left;\n      padding: 16px 20px;\n      line-height: 1.9;\n    }\n    #result {\n      border: 1px solid var(--line);\n    }\n    summary {\n      cursor: pointer;\n      text-align: center;\n      padding: 8px;\n      color: var(--accent);\n    }\n  </style>\n  <main>\n    <header>\n      <svg aria-hidden=\"true\" viewBox=\"0 0 40 40\" width=\"30\" height=\"30\">\n        <rect width=\"40\" height=\"40\" rx=\"12\" fill=\"#087762\" />\n        <path\n          stroke=\"white\"\n          fill=\"none\"\n          stroke-linejoin=\"round\"\n          stroke-linecap=\"round\"\n          stroke-width=\"2.5\"\n          d=\"M13 28V10l-5 5m5-5 5 5m9-3v18l5-5m-5 5-5-5\"\n        />\n      </svg>\n      Kettu Drop\n      <span id=\"state\">连接中</span>\n    </header>\n    <section>\n      <svg\n        id=\"devices\"\n        aria-hidden=\"true\"\n        viewBox=\"0 0 180 90\"\n        fill=\"none\"\n        stroke=\"currentColor\"\n        stroke-linejoin=\"round\"\n        stroke-linecap=\"round\"\n        stroke-width=\"2\"\n      >\n        <circle cx=\"90\" cy=\"45\" r=\"44\" fill=\"var(--soft)\" stroke=\"none\" />\n        <rect x=\"16\" y=\"20\" width=\"30\" height=\"50\" rx=\"6\" fill=\"var(--paper)\" />\n        <path d=\"M28 25h6m-5 40h4\" />\n        <rect x=\"108\" y=\"27\" width=\"52\" height=\"35\" rx=\"4\" fill=\"var(--paper)\" />\n        <path d=\"M102 62h64q-1 6-7 6h-50q-6 0-7-6Z\" fill=\"var(--paper)\" />\n        <path d=\"M58 45h7m7 0h22m-7-7 7 7-7 7\" stroke-width=\"2.5\" />\n      </svg>\n      <svg\n        id=\"success\"\n        hidden\n        aria-hidden=\"true\"\n        viewBox=\"0 0 32 32\"\n        width=\"74\"\n        height=\"74\"\n        fill=\"none\"\n      >\n        <path\n          d=\"M5 16l7 7L27 8\"\n          stroke=\"currentColor\"\n          stroke-width=\"3\"\n          stroke-linecap=\"round\"\n          stroke-linejoin=\"round\"\n        />\n      </svg>\n      <h1>发送至 Mac</h1>\n      <p id=\"name\">支持多选 · 单文件最大 8 GiB</p>\n      <progress hidden value=\"0\" max=\"100\" aria-label=\"发送进度\"></progress>\n      <p id=\"info\" role=\"status\"></p>\n      <div id=\"speed\"></div>\n      <input type=\"file\" multiple hidden /><button disabled>选择文件并发送</button>\n      <button id=\"again\" hidden>仍然发送</button>\n      <p id=\"hint\">传输期间请保持页面在前台</p>\n      <div id=\"resume-info\"></div>\n    </section>\n    <button id=\"probe\" hidden>测速 · 约 10 MiB</button>\n    <div id=\"result\" role=\"status\"></div>\n    <details id=\"timing\" hidden>\n      <summary>分块耗时</summary>\n      <div id=\"times\"></div>\n    </details>\n  </main>\n  <script id=\"hash-code\">\n/*! @noble/hashes 1.8.0 · SHA-256 browser bundle\nThe MIT License (MIT)\n\nCopyright (c) 2022 Paul Miller (https://paulmillr.com)\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the “Software”), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in\nall copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\nTHE SOFTWARE.*/\n(() => {\n  // package/esm/utils.js\n  function isBytes(a) {\n    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === \"Uint8Array\";\n  }\n  function abytes(b, ...lengths) {\n    if (!isBytes(b))\n      throw new Error(\"Uint8Array expected\");\n    if (lengths.length > 0 && !lengths.includes(b.length))\n      throw new Error(\"Uint8Array expected of length \" + lengths + \", got length=\" + b.length);\n  }\n  function aexists(instance, checkFinished = true) {\n    if (instance.destroyed)\n      throw new Error(\"Hash instance has been destroyed\");\n    if (checkFinished && instance.finished)\n      throw new Error(\"Hash#digest() has already been called\");\n  }\n  function aoutput(out, instance) {\n    abytes(out);\n    const min = instance.outputLen;\n    if (out.length < min) {\n      throw new Error(\"digestInto() expects output buffer of length at least \" + min);\n    }\n  }\n  function clean(...arrays) {\n    for (let i = 0; i < arrays.length; i++) {\n      arrays[i].fill(0);\n    }\n  }\n  function createView(arr) {\n    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);\n  }\n  function rotr(word, shift) {\n    return word << 32 - shift | word >>> shift;\n  }\n  function utf8ToBytes(str) {\n    if (typeof str !== \"string\")\n      throw new Error(\"string expected\");\n    return new Uint8Array(new TextEncoder().encode(str));\n  }\n  function toBytes(data) {\n    if (typeof data === \"string\")\n      data = utf8ToBytes(data);\n    abytes(data);\n    return data;\n  }\n  var Hash = class {\n  };\n  function createHasher(hashCons) {\n    const hashC = (msg) => hashCons().update(toBytes(msg)).digest();\n    const tmp = hashCons();\n    hashC.outputLen = tmp.outputLen;\n    hashC.blockLen = tmp.blockLen;\n    hashC.create = () => hashCons();\n    return hashC;\n  }\n\n  // package/esm/_md.js\n  function setBigUint64(view, byteOffset, value, isLE) {\n    if (typeof view.setBigUint64 === \"function\")\n      return view.setBigUint64(byteOffset, value, isLE);\n    const _32n = BigInt(32);\n    const _u32_max = BigInt(4294967295);\n    const wh = Number(value >> _32n & _u32_max);\n    const wl = Number(value & _u32_max);\n    const h = isLE ? 4 : 0;\n    const l = isLE ? 0 : 4;\n    view.setUint32(byteOffset + h, wh, isLE);\n    view.setUint32(byteOffset + l, wl, isLE);\n  }\n  function Chi(a, b, c) {\n    return a & b ^ ~a & c;\n  }\n  function Maj(a, b, c) {\n    return a & b ^ a & c ^ b & c;\n  }\n  var HashMD = class extends Hash {\n    constructor(blockLen, outputLen, padOffset, isLE) {\n      super();\n      this.finished = false;\n      this.length = 0;\n      this.pos = 0;\n      this.destroyed = false;\n      this.blockLen = blockLen;\n      this.outputLen = outputLen;\n      this.padOffset = padOffset;\n      this.isLE = isLE;\n      this.buffer = new Uint8Array(blockLen);\n      this.view = createView(this.buffer);\n    }\n    update(data) {\n      aexists(this);\n      data = toBytes(data);\n      abytes(data);\n      const { view, buffer, blockLen } = this;\n      const len = data.length;\n      for (let pos = 0; pos < len; ) {\n        const take = Math.min(blockLen - this.pos, len - pos);\n        if (take === blockLen) {\n          const dataView = createView(data);\n          for (; blockLen <= len - pos; pos += blockLen)\n            this.process(dataView, pos);\n          continue;\n        }\n        buffer.set(data.subarray(pos, pos + take), this.pos);\n        this.pos += take;\n        pos += take;\n        if (this.pos === blockLen) {\n          this.process(view, 0);\n          this.pos = 0;\n        }\n      }\n      this.length += data.length;\n      this.roundClean();\n      return this;\n    }\n    digestInto(out) {\n      aexists(this);\n      aoutput(out, this);\n      this.finished = true;\n      const { buffer, view, blockLen, isLE } = this;\n      let { pos } = this;\n      buffer[pos++] = 128;\n      clean(this.buffer.subarray(pos));\n      if (this.padOffset > blockLen - pos) {\n        this.process(view, 0);\n        pos = 0;\n      }\n      for (let i = pos; i < blockLen; i++)\n        buffer[i] = 0;\n      setBigUint64(view, blockLen - 8, BigInt(this.length * 8), isLE);\n      this.process(view, 0);\n      const oview = createView(out);\n      const len = this.outputLen;\n      if (len % 4)\n        throw new Error(\"_sha2: outputLen should be aligned to 32bit\");\n      const outLen = len / 4;\n      const state = this.get();\n      if (outLen > state.length)\n        throw new Error(\"_sha2: outputLen bigger than state\");\n      for (let i = 0; i < outLen; i++)\n        oview.setUint32(4 * i, state[i], isLE);\n    }\n    digest() {\n      const { buffer, outputLen } = this;\n      this.digestInto(buffer);\n      const res = buffer.slice(0, outputLen);\n      this.destroy();\n      return res;\n    }\n    _cloneInto(to) {\n      to || (to = new this.constructor());\n      to.set(...this.get());\n      const { blockLen, buffer, length, finished, destroyed, pos } = this;\n      to.destroyed = destroyed;\n      to.finished = finished;\n      to.length = length;\n      to.pos = pos;\n      if (length % blockLen)\n        to.buffer.set(buffer);\n      return to;\n    }\n    clone() {\n      return this._cloneInto();\n    }\n  };\n  var SHA256_IV = /* @__PURE__ */ Uint32Array.from([\n    1779033703,\n    3144134277,\n    1013904242,\n    2773480762,\n    1359893119,\n    2600822924,\n    528734635,\n    1541459225\n  ]);\n\n  // package/esm/sha2.js\n  var SHA256_K = /* @__PURE__ */ Uint32Array.from([\n    1116352408,\n    1899447441,\n    3049323471,\n    3921009573,\n    961987163,\n    1508970993,\n    2453635748,\n    2870763221,\n    3624381080,\n    310598401,\n    607225278,\n    1426881987,\n    1925078388,\n    2162078206,\n    2614888103,\n    3248222580,\n    3835390401,\n    4022224774,\n    264347078,\n    604807628,\n    770255983,\n    1249150122,\n    1555081692,\n    1996064986,\n    2554220882,\n    2821834349,\n    2952996808,\n    3210313671,\n    3336571891,\n    3584528711,\n    113926993,\n    338241895,\n    666307205,\n    773529912,\n    1294757372,\n    1396182291,\n    1695183700,\n    1986661051,\n    2177026350,\n    2456956037,\n    2730485921,\n    2820302411,\n    3259730800,\n    3345764771,\n    3516065817,\n    3600352804,\n    4094571909,\n    275423344,\n    430227734,\n    506948616,\n    659060556,\n    883997877,\n    958139571,\n    1322822218,\n    1537002063,\n    1747873779,\n    1955562222,\n    2024104815,\n    2227730452,\n    2361852424,\n    2428436474,\n    2756734187,\n    3204031479,\n    3329325298\n  ]);\n  var SHA256_W = /* @__PURE__ */ new Uint32Array(64);\n  var SHA256 = class extends HashMD {\n    constructor(outputLen = 32) {\n      super(64, outputLen, 8, false);\n      this.A = SHA256_IV[0] | 0;\n      this.B = SHA256_IV[1] | 0;\n      this.C = SHA256_IV[2] | 0;\n      this.D = SHA256_IV[3] | 0;\n      this.E = SHA256_IV[4] | 0;\n      this.F = SHA256_IV[5] | 0;\n      this.G = SHA256_IV[6] | 0;\n      this.H = SHA256_IV[7] | 0;\n    }\n    get() {\n      const { A, B, C, D, E, F, G, H } = this;\n      return [A, B, C, D, E, F, G, H];\n    }\n    // prettier-ignore\n    set(A, B, C, D, E, F, G, H) {\n      this.A = A | 0;\n      this.B = B | 0;\n      this.C = C | 0;\n      this.D = D | 0;\n      this.E = E | 0;\n      this.F = F | 0;\n      this.G = G | 0;\n      this.H = H | 0;\n    }\n    process(view, offset) {\n      for (let i = 0; i < 16; i++, offset += 4)\n        SHA256_W[i] = view.getUint32(offset, false);\n      for (let i = 16; i < 64; i++) {\n        const W15 = SHA256_W[i - 15];\n        const W2 = SHA256_W[i - 2];\n        const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;\n        const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;\n        SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;\n      }\n      let { A, B, C, D, E, F, G, H } = this;\n      for (let i = 0; i < 64; i++) {\n        const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);\n        const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;\n        const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);\n        const T2 = sigma0 + Maj(A, B, C) | 0;\n        H = G;\n        G = F;\n        F = E;\n        E = D + T1 | 0;\n        D = C;\n        C = B;\n        B = A;\n        A = T1 + T2 | 0;\n      }\n      A = A + this.A | 0;\n      B = B + this.B | 0;\n      C = C + this.C | 0;\n      D = D + this.D | 0;\n      E = E + this.E | 0;\n      F = F + this.F | 0;\n      G = G + this.G | 0;\n      H = H + this.H | 0;\n      this.set(A, B, C, D, E, F, G, H);\n    }\n    roundClean() {\n      clean(SHA256_W);\n    }\n    destroy() {\n      this.set(0, 0, 0, 0, 0, 0, 0, 0);\n      clean(this.buffer);\n    }\n  };\n  var sha256 = /* @__PURE__ */ createHasher(() => new SHA256());\n\n  // entry.js\n  globalThis.dropHash = sha256;\n})();\n/*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) */\n\n// Shared by the phone page and its optional background worker. Send the exact\n// bytes we verified instead of making the browser read the file a second time.\nasync function blockDigest(bytes) {\n  const digest = globalThis.crypto?.subtle\n    ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))\n    : globalThis.dropHash(bytes)\n  return btoa(String.fromCharCode(...digest))\n}\nasync function prepareBlock(part) {\n  const body = new Uint8Array(await part.arrayBuffer())\n  const started = performance.now()\n  const hash = await blockDigest(body)\n  return { body, hash, elapsed: performance.now() - started }\n}\nif (typeof window === 'undefined') {\n  self.onmessage = async ({ data: { id, part, chunk } }) => {\n    try {\n      if (chunk) {\n        const bytes = new Uint8Array(await part.arrayBuffer()),\n          hashes = []\n        for (let i = 0; i < bytes.length; i += chunk)\n          hashes.push(await blockDigest(bytes.subarray(i, i + chunk)))\n        self.postMessage({ hashes })\n        return\n      }\n      const { body, hash, elapsed } = await prepareBlock(part)\n      self.postMessage({ id, body, hash, elapsed }, [body.buffer])\n    } catch {\n      self.postMessage({ id, failed: true })\n    }\n  }\n}\n\n</script>\n<script>\n// Validate the entire acknowledged prefix before sending any new bytes.\n// The worker reads at most four blocks and only returns their digests.\nasync function verifyPrefix(file, s, read, progress) {\n  const total = s.checks.length\n  if (\n    !Number.isSafeInteger(s.offset) ||\n    s.offset < 0 ||\n    s.offset > file.size ||\n    (s.offset < file.size && s.offset % s.chunk !== 0) ||\n    total !== Math.ceil(s.offset / s.chunk)\n  )\n    throw Error('续传进度异常，请重新扫码')\n  if (!total) return\n  const mismatch = Error('内容不匹配，请选择原文件')\n  await scanBlocks(\n    file,\n    s.offset,\n    s.chunk,\n    0,\n    read,\n    progress,\n    (i, hash) => {\n      if (hash !== s.checks[i]) throw mismatch\n    },\n    mismatch,\n  )\n}\n\n// Same manifest as the Mac: hash the ordered, fixed-width Base64 block digests.\n// The first block is already available from the candidate lookup.\nasync function fileDigest(file, chunk, first, read, progress) {\n  const hashes = [first]\n  await scanBlocks(file, file.size, chunk, 1, read, progress, (i, hash) => {\n    hashes[i] = hash\n  })\n  if (hashes.length !== Math.ceil(file.size / chunk) || hashes.includes(undefined))\n    throw Error('校验未完成')\n  return blockDigest(new TextEncoder().encode(hashes.join('')))\n}\n\nasync function scanBlocks(file, end, chunk, skip, read, progress, accept, mismatch) {\n  const total = Math.ceil(end / chunk)\n  if (total === skip) return\n  const threads = Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2))\n  const pool = []\n  let url,\n    next = skip,\n    finished = skip,\n    closed = false\n  async function lane() {\n    const worker = new Worker(url)\n    const slot = { worker }\n    pool.push(slot)\n    while (!closed && next < total) {\n      const index = next,\n        count = Math.min(4, total - next)\n      next += count\n      const part = file.slice(index * chunk, Math.min(end, next * chunk))\n      const hashes = await new Promise((resolve, reject) => {\n        const fail = () => reject(Error('后台校验不可用'))\n        slot.cancel = fail\n        slot.timeout = setTimeout(fail, 15000)\n        worker.onerror = worker.onmessageerror = fail\n        worker.onmessage = ({ data }) =>\n          Array.isArray(data?.hashes) && data.hashes.length === count\n            ? resolve(data.hashes)\n            : fail()\n        worker.postMessage({ part, chunk })\n      })\n      clearTimeout(slot.timeout)\n      for (let j = 0; j < count; j++) accept(index + j, hashes[j])\n      finished += count\n      progress(finished, total)\n    }\n  }\n  if (total >= 16 && threads >= 2 && typeof Worker === 'function') {\n    try {\n      url = URL.createObjectURL(\n        new Blob([document.getElementById('hash-code').textContent], { type: 'text/javascript' }),\n      )\n      await Promise.all(Array.from({ length: threads }, lane))\n      if (finished === total) return\n    } catch (e) {\n      if (mismatch && e === mismatch) throw e\n    } finally {\n      closed = true\n      for (const slot of pool) {\n        clearTimeout(slot.timeout)\n        slot.cancel?.()\n        slot.worker.terminate()\n      }\n      if (url) URL.revokeObjectURL(url)\n    }\n  }\n  // Worker startup, messaging, and reading can fail on mobile browsers.\n  // Recheck the entire requested range on the main thread.\n  for (let i = skip; i < total; i++) {\n    const part = file.slice(i * chunk, Math.min(end, (i + 1) * chunk))\n    accept(i, (await read(part)).hash)\n    if (i % 8 === 0 || i === total - 1) progress(i + 1, total)\n  }\n}\n\n</script>\n  <script>\n    const $ = (q) => document.querySelector(q),\n      btn = $('button'),\n      again = $('#again'),\n      input = $('input'),\n      bar = $('progress'),\n      info = $('#info'),\n      title = $('#name'),\n      hint = $('#hint')\n    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))\n    const path = location.pathname\n    const mb = (n) =>\n      n >= 1073741824\n        ? (n / 1073741824).toFixed(2) + ' GiB'\n        : n < 1024\n          ? Math.round(n) + ' B'\n          : n < 104858\n            ? (n / 1024).toFixed(1) + ' KiB'\n            : (n / 1048576).toFixed(1) + ' MiB'\n    const speed = $('#speed')\n    async function call(action, headers = {}, body = null, signal) {\n      signal?.throwIfAborted()\n      const ctrl = new AbortController(),\n        abort = () => ctrl.abort(),\n        timer = setTimeout(abort, action === 'cancel' ? 8000 : 40000)\n      signal?.addEventListener('abort', abort)\n      try {\n        const r = await fetch(path + '/' + action, {\n          method: body ? 'POST' : 'GET',\n          cache: 'no-store',\n          headers,\n          body,\n          signal: ctrl.signal,\n        })\n        if (r.status === 404 || r.status === 410)\n          throw Object.assign(Error('链接已失效，请重新扫码'), { fatal: true, expired: true })\n        const a = await r.json()\n        if (!r.ok) throw Object.assign(Error(a), { fatal: ![409, 422, 503].includes(r.status) })\n        return a\n      } finally {\n        clearTimeout(timer)\n        signal?.removeEventListener('abort', abort)\n      }\n    }\n    const probeButton = $('#probe'),\n      result = $('#result')\n    function report(test) {\n      if (!test) return\n      result.textContent = [\n        ['网络接收', test.net],\n        ['手机校验', test.phone],\n        ['Mac 校验', test.mac],\n        ['写入磁盘', test.disk],\n      ]\n        .filter(([, rate]) => rate > 0)\n        .map(([label, rate]) => label + '　' + mb(rate) + '/s')\n        .join('\\n')\n    }\n    async function measure() {\n      btn.disabled = probeButton.disabled = true\n      try {\n        const { chunk } = await call('status')\n        const bytes = new Uint8Array(chunk)\n        for (let i = 0; i < chunk; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536))\n        bytes[0] = 255\n        const sample = new Blob([bytes])\n        result.textContent = '正在测量上传速度…'\n        await call('probe', {}, sample)\n        const start = performance.now()\n        const rounds = Math.max(1, Math.round(((10 * 1048576) / chunk - 2) / 3))\n        async function stream() {\n          for (let i = 0; i < rounds; i++) await call('probe', {}, sample)\n        }\n        await Promise.all([stream(), stream(), stream()])\n        const net = Math.round((3000 * rounds * chunk) / Math.max(1, performance.now() - start))\n        result.textContent = '正在测量校验速度…'\n        await blockDigest(bytes)\n        const since = performance.now()\n        for (let i = 0; i < 8; i++) await blockDigest(bytes)\n        const phone = Math.round((8000 * chunk) / Math.max(1, performance.now() - since))\n        result.textContent = '正在测量 Mac 校验与写入速度…'\n        report(await call('disk', { 'X-Rate': String(net), 'X-Phone-Rate': String(phone) }, sample))\n      } catch (e) {\n        result.textContent = '测速未完成 · ' + e.message\n      } finally {\n        btn.disabled = probeButton.disabled = false\n      }\n    }\n    probeButton.onclick = measure\n    // LAN HTTP usually has no SubtleCrypto. Keep the JS fallback off the UI\n    // thread for large transfers, with the same algorithm when Workers fail.\n    function createReader(size) {\n      let worker,\n        seq = 0,\n        slow = 0,\n        closed = false\n      const pending = new Map()\n      function close() {\n        closed = true\n        worker?.terminate()\n        worker = null\n        for (const callback of pending.values()) callback(null)\n        pending.clear()\n      }\n      function startWorker() {\n        let url\n        try {\n          url = URL.createObjectURL(\n            new Blob([$('#hash-code').textContent], { type: 'text/javascript' }),\n          )\n          worker = new Worker(url)\n          worker.onmessage = ({ data }) => {\n            const callback = pending.get(data.id)\n            pending.delete(data.id)\n            callback?.(data.failed ? null : data)\n          }\n          worker.onerror = worker.onmessageerror = close\n        } catch {\n          close()\n        } finally {\n          if (url) URL.revokeObjectURL(url)\n        }\n      }\n      async function read(part) {\n        if (worker) {\n          const prepared = await new Promise((resolve) => {\n            const id = seq++\n            pending.set(id, resolve)\n            try {\n              worker.postMessage({ id, part })\n            } catch {\n              close()\n            }\n          })\n          if (prepared) return prepared\n        }\n        const block = await prepareBlock(part)\n        if (\n          !closed &&\n          !worker &&\n          size >= 4 * 1024 * 1024 &&\n          !globalThis.crypto?.subtle &&\n          typeof Worker === 'function' &&\n          block.elapsed >= 12 &&\n          ++slow === 2\n        )\n          startWorker()\n        return block\n      }\n      return { read, close }\n    }\n    const uploadId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>\n      b.toString(16).padStart(2, '0'),\n    ).join('')\n    async function upload(file, s, progress, ready, first, signal) {\n      const reader = createReader(file.size)\n      signal.addEventListener('abort', reader.close)\n      try {\n        return await transfer(file, s, progress, ready, reader.read, first, signal)\n      } finally {\n        reader.close()\n      }\n    }\n    async function transfer(file, s, progress, ready, read, first, signal) {\n      const partAt = (pos) => file.slice(pos, pos + s.chunk)\n      const verifyStart = performance.now()\n      await verifyPrefix(file, s, read, (n, total) => {\n        signal.throwIfAborted()\n        info.textContent = '续传校验 · ' + Math.floor((100 * n) / total) + '%'\n      })\n      signal.throwIfAborted()\n      if (s.checks.length) {\n        const elapsed = performance.now() - verifyStart\n        $('#resume-info').textContent =\n          '已校验 ' +\n          mb(s.offset) +\n          ' · ' +\n          (elapsed < 1000\n            ? Math.max(1, Math.round(elapsed)) + ' ms'\n            : (elapsed / 1000).toFixed(1) + ' 秒')\n      }\n      ready()\n      if (!first && !s.offset) first = await read(partAt(0))\n      const key = first?.hash || s.checks[0]\n      if (!key || (s.key && s.key !== key)) throw Error('请选择原文件')\n      let next = s.offset === file.size ? Math.floor((file.size - 1) / s.chunk) * s.chunk : s.offset\n      let width = 3,\n        good = 0,\n        stopped = false\n      let checksumMs = 0,\n        roundTripMs = 0,\n        replies = 0\n      const jobs = new Set()\n      async function send(pos) {\n        const part = partAt(pos)\n        const { body, hash, elapsed } = pos === 0 && first ? first : await read(part)\n        if (!pos) first = null\n        const headers = {\n          'Content-Type': 'application/octet-stream',\n          'X-Name': encodeURIComponent(file.name),\n          'X-Size': String(file.size),\n          'X-Upload': uploadId,\n          'X-Base': String(s.offset),\n          'X-Revision': String(s.revision),\n          'X-Offset': String(pos),\n          'X-SHA256': hash,\n          'X-File': key,\n          'X-Binary': '1',\n        }\n        // A 3-byte prefix forces binary handling without shifting Base64\n        // alignment. Reuse this immutable Blob for every retry.\n        const payload = new Blob([new Uint8Array([255, 0, 255]), body], {\n          type: 'application/octet-stream',\n        })\n        for (let i = 0; !stopped; i++) {\n          try {\n            const sent = performance.now()\n            const a = await call('part', headers, payload, signal)\n            roundTripMs += performance.now() - sent\n            checksumMs += elapsed\n            replies++\n            if (a.done) a.client = { hash: checksumMs / replies, roundTrip: roundTripMs / replies }\n            if (a.offset < pos + part.size || a.offset > file.size) throw Error('确认位置有误')\n            if (i === 0 && ++good >= 3) {\n              width = Math.min(4, width + 1)\n              good = 0\n            }\n            return a\n          } catch (e) {\n            if (signal.aborted || stopped || e.fatal || i >= 8) throw e\n            width = Math.max(1, width - 1)\n            good = 0\n            speed.textContent = '正在重连 · 进度已保留'\n            await wait(Math.min(6000, 350 * 2 ** i))\n          }\n        }\n      }\n      try {\n        while (next < file.size || jobs.size) {\n          while (jobs.size < width && next < file.size) {\n            const job = send(next).then(\n              (a) => ({ job, a }),\n              (error) => ({ job, error }),\n            )\n            jobs.add(job)\n            next += s.chunk\n          }\n          const { job, a, error } = await Promise.race(jobs)\n          signal.throwIfAborted()\n          jobs.delete(job)\n          if (error) throw error\n          if (progress(a)) return\n        }\n        const final = await call('status', { 'X-Upload': uploadId }, null, signal)\n        signal.throwIfAborted()\n        if (!progress(final)) throw Error('等待 Mac 保存，请检查桌面提示')\n      } finally {\n        stopped = true\n      }\n    }\n    let receiptTimer\n    function complete(remaining, warning) {\n      bar.value = 100\n      bar.hidden = btn.hidden = result.hidden = again.hidden = true\n      again.onclick = null\n      probeButton.hidden = true\n      $('#devices').setAttribute('hidden', '')\n      $('#success').removeAttribute('hidden')\n      title.classList.add('file')\n      hint.classList.toggle('warning', !!warning)\n      hint.textContent = warning || (remaining ? '10 分钟内可继续发送' : '可关闭页面')\n      if (remaining !== 0) {\n        btn.hidden = btn.disabled = false\n        btn.textContent = '继续发送'\n        btn.onclick = () => pick()\n      }\n      if (remaining) {\n        receiptTimer = setTimeout(() => {\n          btn.hidden = true\n          $('#state').textContent = '已过期'\n          $('#state').classList.remove('connected')\n          if (!warning) hint.textContent = '请重新扫码发送'\n        }, remaining)\n      }\n    }\n    function done(s, batch) {\n      if (!s.done) return false\n      previous.revision = s.revision\n      previous.next = s.remaining > 0\n      if (batch) return true\n      complete(s.remaining, s.warning)\n      $('h1').textContent = '已送达'\n      title.textContent = s.saved\n      info.textContent = mb(s.size) + ' · 已保存到 Mac'\n      if (s.timing) {\n        $('#timing').hidden = false\n        $('#timing summary').textContent = '分块耗时'\n        $('#times').textContent =\n          [\n            ['手机校验', s.client?.hash],\n            ['请求往返', s.client?.roundTrip],\n            ['Mac 校验', s.timing.hash],\n            ['写入磁盘', s.timing.write],\n          ]\n            .filter(([, n]) => Number.isFinite(n))\n            .map(([label, n]) => label + '　' + n.toFixed(1) + ' ms')\n            .join('\\n') + '\\n每块平均耗时，往返已含 Mac 处理时间。'\n      }\n      return true\n    }\n    let previous,\n      switching = false\n    async function checkDuplicate(file, s, headers, first, signal, position) {\n      $('h1').textContent = '正在核对文件' + position\n      info.textContent = '核对内容中…'\n      bar.hidden = true\n      const reader = createReader(file.size)\n      try {\n        const digest = await fileDigest(file, s.chunk, first.hash, reader.read, (n, total) => {\n          signal.throwIfAborted()\n          info.textContent = '内容校验 · ' + Math.floor((n * 100) / total) + '%'\n        })\n        const answer = await call(\n          'duplicate',\n          { ...headers, 'X-Revision': String(s.revision), 'X-Digest': digest },\n          '1',\n          signal,\n        )\n        if (answer.duplicate) return { ...answer.duplicate, remaining: answer.remaining }\n      } catch {\n        // A cache miss or a failed check must not prevent the actual upload.\n        return null\n      } finally {\n        reader.close()\n      }\n    }\n    function showDuplicate(file, match) {\n      $('h1').textContent = '文件已存在'\n      title.textContent = match.name + ' · ' + mb(file.size)\n      info.textContent = 'Mac 已有相同内容，已跳过上传'\n      hint.textContent = match.warning || '仍然发送会另存一份，原文件不变。'\n      hint.classList.toggle('warning', !!match.warning)\n      btn.textContent = '选择其他文件'\n      btn.onclick = () => pick()\n      btn.hidden = btn.disabled = false\n      secondary('仍然发送', () => run(file, true))\n    }\n    function secondary(label, action) {\n      again.textContent = label\n      again.onclick = action\n      again.hidden = false\n    }\n    function pick(replace = false, single = false) {\n      switching = replace\n      input.multiple = !single\n      input.click()\n    }\n    input.onchange = () => {\n      const files = Array.from(input.files)\n      input.value = ''\n      const replace = switching\n      switching = false\n      if (files.length > 1)\n        return sendBatch({ files, replace, rows: [], saved: 0, skipped: 0, bytes: 0 })\n      if (files.length) return run(files[0], false, replace)\n    }\n    function invalid(file) {\n      if (!file.size) return '空文件'\n      if (file.size > previous.limit) return '超过 8 GiB'\n      if (\n        !file.name ||\n        file.name.length > 180 ||\n        /^\\.|[\\\\/:\\x00-\\x1f\\u202a-\\u202e\\u2066-\\u2069]/.test(file.name)\n      )\n        return '文件名无效'\n    }\n    // Advance only on a receipt, a verified duplicate or a local validation error.\n    async function sendBatch(batch) {\n      const { files, rows } = batch\n      while (rows.length < files.length) {\n        const file = files[rows.length]\n        const reason = invalid(file)\n        if (reason) {\n          rows.push(\n            reason + ' · ' + file.name.replace(/[\\x00-\\x1f\\u202a-\\u202e\\u2066-\\u2069]/g, ''),\n          )\n          continue\n        }\n        const entry = await run(file, false, batch.replace, batch)\n        if (!entry) return\n        if (entry.saved) {\n          batch.saved++\n          batch.bytes += file.size\n        } else batch.skipped++\n        if (entry.warning) batch.warning = true\n        batch.attempt = undefined\n        rows.push(\n          (entry.saved ? '已送达 · ' + entry.saved : '已存在 · ' + entry.name) +\n            (entry.warning ? ' · ' + entry.warning : ''),\n        )\n        batch.remaining = entry.remaining\n      }\n      const failed = files.length - batch.saved - batch.skipped\n      if (failed === files.length) {\n        info.classList.add('error')\n        info.textContent = '没有可发送的文件'\n      } else {\n        complete(batch.remaining, failed || batch.warning ? '请查看发送明细' : '')\n        $('h1').textContent = failed ? '部分未发送' : batch.saved ? '发送完成' : '文件已存在'\n        title.textContent = [\n          batch.saved && '已送达 ' + batch.saved + ' 个',\n          batch.skipped && '重复 ' + batch.skipped + ' 个',\n          failed && '未发送 ' + failed + ' 个',\n        ]\n          .filter(Boolean)\n          .join(' · ')\n        info.textContent = batch.saved ? mb(batch.bytes) + ' · 已保存到 Mac' : '已跳过重复文件'\n        speed.textContent = $('#resume-info').textContent = ''\n      }\n      $('#timing').hidden = false\n      $('#timing summary').textContent = '发送明细'\n      $('#times').textContent = rows.join('\\n')\n    }\n    function offerSwitch(file) {\n      if (file) secondary('改发此文件', () => run(file, false, true))\n      else secondary('改发其他文件', () => pick(true))\n      hint.textContent = '改发将放弃当前进度'\n    }\n    async function run(f, force = false, replace = false, batch = null) {\n      const task = new AbortController(),\n        { signal } = task\n      const position = batch ? ' · ' + (batch.rows.length + 1) + ' / ' + batch.files.length : ''\n      const cancel = async () => {\n        task.abort()\n        await run(null, false, true)\n        if (batch && !info.classList.contains('error'))\n          hint.textContent = '已停止批量发送，已保存的文件不受影响'\n      }\n      btn.disabled = true\n      btn.onclick = null\n      again.hidden = true\n      again.onclick = null\n      hint.classList.remove('warning')\n      if (f) {\n        clearTimeout(receiptTimer)\n        $('#success').setAttribute('hidden', '')\n        $('#devices').removeAttribute('hidden')\n        $('#timing').hidden = true\n        $('#timing').open = false\n        $('h1').textContent = batch ? '正在发送' + position : '正在准备'\n        bar.value = 0\n        if (batch) secondary('取消剩余发送', cancel)\n        title.textContent = f.name\n        hint.textContent = '请保持页面在前台'\n        btn.hidden = probeButton.hidden = result.hidden = true\n        speed.textContent = ''\n      }\n      try {\n        $('#resume-info').textContent = ''\n        info.classList.remove('error')\n        info.textContent = ''\n        const reason = f && invalid(f)\n        if (reason) throw Error(reason + '，请重新选择')\n        if (!batch) {\n          $('#state').textContent = '连接中'\n          $('#state').classList.remove('connected')\n        }\n        // Read a replacement before retiring the old transfer. Reuse these bytes on upload.\n        let first =\n          f && !force && (previous.next || replace || !previous.size)\n            ? await prepareBlock(f.slice(0, previous.chunk))\n            : null\n        signal.throwIfAborted()\n        if (replace) {\n          $('h1').textContent = f ? '正在切换文件' : '正在取消'\n          btn.hidden = true\n          speed.textContent = ''\n          const reset = await call(\n            'cancel',\n            { 'X-Upload': uploadId, 'X-Revision': String(previous.revision) },\n            '1',\n          )\n          signal.throwIfAborted()\n          if (reset.done) {\n            $('#state').textContent = '已连接'\n            $('#state').classList.add('connected')\n            done(reset)\n            if (f) info.textContent = '原文件已保存，请重新选择新文件'\n            return\n          }\n          previous.revision = reset.revision\n          if (batch) batch.replace = false\n        }\n        const headers = first\n          ? { 'X-Name': encodeURIComponent(f.name), 'X-Size': String(f.size), 'X-File': first.hash }\n          : {}\n        headers['X-Upload'] = uploadId\n        const next = f && previous.next\n        if (next) headers['X-Revision'] = String(previous.revision)\n        const s = await call(\n          next ? 'next' : f ? 'resume' : 'status',\n          headers,\n          next ? '1' : null,\n          signal,\n        )\n        signal.throwIfAborted()\n        if (s.offset || s.chunk !== previous?.chunk) first = null\n        previous = { revision: s.revision, chunk: s.chunk, limit: s.limit, size: s.size }\n        $('#state').textContent = '已连接'\n        $('#state').classList.add('connected')\n        title.classList.toggle('file', !!(s.name || f))\n        // Recover only this file's receipt if the final acknowledgement was lost.\n        if (\n          batch &&\n          s.done &&\n          s.remaining &&\n          s.revision === batch.attempt &&\n          s.name === f.name &&\n          s.size === f.size\n        ) {\n          done(s, batch)\n          return s\n        }\n        if (done(s)) {\n          if (f) {\n            $('h1').textContent = '收件已完成'\n            info.textContent = '本次所选文件未发送'\n          }\n          return\n        }\n        if (s.download) {\n          $('h1').textContent = '从 Mac 下载'\n          $('#devices').classList.add('download')\n          title.textContent = s.name\n          info.textContent = mb(s.size)\n          bar.hidden = true\n          btn.textContent = '下载到手机'\n          btn.disabled = false\n          btn.onclick = () => location.assign(path + '/file')\n          hint.textContent = '临时链接，请勿转发。'\n          return\n        }\n        result.hidden = !!(s.name || f)\n        report(s.speed)\n        probeButton.hidden = !!(s.name || f)\n        let offset = s.offset\n        function show() {\n          bar.hidden = false\n          bar.value = (100 * offset) / (s.size || f?.size || 1)\n          info.textContent =\n            '已确认 ' +\n            mb(offset) +\n            ' / ' +\n            mb(s.size || f.size) +\n            ' · ' +\n            Math.floor(bar.value) +\n            '%'\n        }\n        if (!f) {\n          btn.hidden = false\n          btn.onclick = () => pick(false, !!s.name)\n          if (s.name) {\n            $('h1').textContent = '继续发送'\n            offerSwitch()\n            title.textContent = s.name\n            show()\n          } else {\n            bar.hidden = true\n            $('h1').textContent = '发送至 Mac'\n            title.textContent = '支持多选 · 单文件最大 8 GiB'\n            hint.textContent = replace ? '已取消发送' : '传输期间请保持页面在前台'\n          }\n          btn.textContent = s.name ? '选择原文件继续' : '选择文件并发送'\n          btn.disabled = false\n          return\n        }\n        if (s.name && (f.name !== s.name || f.size !== s.size)) {\n          bar.hidden = true\n          $('h1').textContent = '所选文件不同'\n          info.textContent = '原文件 · ' + s.name\n          btn.hidden = btn.disabled = false\n          btn.textContent = '选择原文件继续'\n          btn.onclick = () => pick(false, true)\n          return offerSwitch(f)\n        }\n        if (!batch) secondary('取消发送', cancel)\n        if (first && s.candidate) {\n          const match = await checkDuplicate(f, s, headers, first, signal, position)\n          signal.throwIfAborted()\n          if (match) return batch ? match : showDuplicate(f, match)\n        }\n        $('h1').textContent = '正在发送' + position\n        hint.textContent = batch\n          ? '传输期间请保持页面在前台'\n          : '请保持页面在前台，中断后可选择原文件续传'\n        if (batch) batch.attempt = s.revision + 1\n        show()\n\n        let receipt,\n          uploadStart,\n          start,\n          base = offset,\n          checkpoint = offset,\n          at,\n          rolling\n        await upload(\n          f,\n          s,\n          (a) => {\n            const t = performance.now()\n            if (!start) {\n              start = t\n              at = t\n              checkpoint = a.offset\n            }\n            offset = Math.max(offset, a.offset)\n            show()\n            const avg = (1000 * (offset - base)) / Math.max(1, t - uploadStart)\n            if (t - at >= 1200) {\n              rolling = ((offset - checkpoint) * 1000) / (t - at)\n              at = t\n              checkpoint = offset\n            }\n            const rate = rolling || avg\n            speed.textContent =\n              rate > 0\n                ? mb(rate) + '/s · 剩余约 ' + Math.ceil((f.size - offset) / rate) + ' 秒'\n                : '正在确认…'\n            if (done(a, batch)) {\n              receipt = a\n              speed.textContent = avg > 0 ? '平均 ' + mb(avg) + '/s' : ''\n              return true\n            }\n          },\n          () => {\n            uploadStart = performance.now()\n          },\n          first,\n          signal,\n        )\n        return receipt\n      } catch (e) {\n        if (signal.aborted) return\n        task.abort()\n        again.hidden = true\n        if (!$('#state').classList.contains('connected')) $('#state').textContent = '未连接'\n        $('h1').textContent = f ? '发送未完成' : replace ? '取消未确认' : '连接失败'\n        btn.hidden = false\n        info.classList.add('error')\n        info.textContent = e.message\n        speed.textContent = ''\n        if (e.expired) {\n          btn.hidden = true\n          again.onclick = null\n          hint.textContent = '请在 Mac 上重新开启收件'\n          return\n        }\n        btn.disabled = false\n        if (batch) {\n          $('h1').textContent = '发送暂停' + position\n          btn.textContent = '重试当前文件'\n          btn.onclick = () => sendBatch(batch)\n          secondary('取消剩余发送', cancel)\n          hint.textContent = '已送达 ' + batch.saved + ' 个 · 重试后继续发送'\n          return\n        }\n        btn.textContent = f ? '选择原文件重试' : '重新连接'\n        btn.onclick = f ? () => pick(false, true) : () => run()\n        if (f && previous.next) {\n          btn.textContent = '重新选择文件'\n          hint.textContent = '上一份文件已保存'\n        } else if (f) offerSwitch()\n        else if (replace) secondary('重试取消', () => run(null, false, true))\n      }\n    }\n    run()\n  </script>\n</html>\n"
