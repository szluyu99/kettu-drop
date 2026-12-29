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
