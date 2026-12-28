// One transient listing, bound to the requesting desktop frame. The frame can
// only choose an index from this page. No path or directory listing goes over HTTP.
let listing = null
const component = (name) =>
  typeof name === 'string' &&
  !!name &&
  !name.startsWith('.') &&
  !/[\\/:\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name)
async function checkParents(dir) {
  let path = ''
  for (const name of dir.split('/').filter(Boolean)) {
    if (!component(name)) throw Error('目录不可用')
    path = path ? path + '/' + name : name
    const f = await kettu.call('files.stat', { setting: 'inbox', path })
    if (f?.kind !== 'folder' || f.link) throw Error('目录已变化，请重新选择')
  }
}
async function directAction(frame, msg) {
  if (msg.action === 'closeFiles') {
    if (listing?.frame === frame) listing = null
    return
  }
  const post = (picker) => kettu.call('ui.postMessage', { picker }, { frame })
  try {
    if (transition || occupied()) throw Error('传输中，请稍后重试')
    const where = await locationSettings()
    if (!where.grant) throw Error('请先授权收件目录')
    let dir = where.subdir,
      cursor
    if (msg.action !== 'listFiles') {
      const page = listing
      if (!page || page.frame !== frame || msg.token !== page.token || page.grant !== where.grant)
        throw Error('列表已更新，请重新选择')
      dir = page.dir
      if (msg.action === 'parent') dir = dir.split('/').slice(0, -1).join('/')
      else if (msg.action === 'moreFiles' && page.next) cursor = page.next
      else {
        const entry = Number.isInteger(msg.index) && page.entries[msg.index]
        if (!entry || msg.action !== 'chooseFile') throw Error('请选择文件')
        if (entry.kind === 'file') {
          await command('direct', null, {
            entry,
            grant: where.grant,
            dir,
            frame,
            token: page.token,
          })
          return
        }
        dir = entry.path
      }
    }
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
    const token = await kettu.call('random.bytes', 12)
    listing = { token, frame, grant: where.grant, dir, entries, next: result.nextCursor }
    await post({
      token,
      dir,
      paged: !!cursor,
      next: !!result.nextCursor,
      entries: entries.map(({ name, size, kind }) => ({ name, size, kind })),
    })
  } catch (e) {
    await post({ error: e.message || '无法读取目录' })
  }
}
async function openEntry(pick, where) {
  if (
    !listing ||
    listing.token !== pick.token ||
    listing.frame !== pick.frame ||
    where.grant !== pick.grant
  )
    throw Error('授权已变化，请重新选择文件')
  await checkParents(pick.dir)
  const at = { setting: 'inbox', path: pick.entry.path }
  const file = await kettu.call('files.stat', at)
  if (
    file?.kind !== 'file' ||
    file.link ||
    !file.size ||
    file.size !== pick.entry.size ||
    file.modifiedAt !== pick.entry.modifiedAt
  )
    throw Error('文件已变化，请重新选择')
  const first = await kettu.call('files.read', { ...at, offset: 0, length: 1, as: 'base64' })
  if (first.size !== file.size || where.grant !== (await kettu.call('settings.get', 'inbox')))
    throw Error('文件已变化，请重新选择')
  return { ...file, at, dir: pick.dir, version: first.version }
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
  const at = s.source.at || { setting: 'outgoing' }
  const res = await kettu.call('files.read', { ...at, offset, length, as: 'base64' })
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
  if (r.method === 'HEAD') return answer
  if (s.reading) return reply('请稍后再试', 409)
  if (!s.source.frame) {
    if (s.source.at) {
      if (s.grant !== (await kettu.call('settings.get', 'inbox'))) return reply('授权已变化', 410)
      try {
        await checkParents(s.source.dir)
      } catch {
        return reply('目录已变化', 409)
      }
    }
    const f = await kettu
      .call('files.stat', s.source.at || { setting: 'outgoing' })
      .catch(() => null)
    if (!f || (s.source.at && f.link) || f.modifiedAt !== s.source.modifiedAt || f.size !== s.size)
      return reply('文件已改变，请重新分享', 409)
    if (s.source.at) {
      const head = await kettu
        .call('files.read', { ...s.source.at, offset: 0, length: 1, as: 'base64' })
        .catch(() => null)
      if (head?.version !== s.version) return reply('文件已改变，请重新分享', 409)
    }
    if (s.reading || s !== live) return reply('请稍后再试', 409)
  }
  s.reading = true
  s.start = Date.now()
  s.offset = start
  s.base = start
  s.updated = 0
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
