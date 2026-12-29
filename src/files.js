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
