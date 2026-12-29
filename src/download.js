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
