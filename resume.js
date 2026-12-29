// Validate the entire acknowledged prefix before sending any new bytes.
// The worker reads at most four blocks and only returns their digests.
async function verifyPrefix(file, s, read, progress) {
  const total = s.checks.length
  if (
    !Number.isSafeInteger(s.offset) ||
    s.offset < 0 ||
    s.offset > file.size ||
    (s.offset < file.size && s.offset % s.chunk !== 0) ||
    total !== Math.ceil(s.offset / s.chunk)
  )
    throw Error('续传进度异常，请重新扫码')
  if (!total) return
  const mismatch = Error('内容不匹配，请选择原文件')
  await scanBlocks(
    file,
    s.offset,
    s.chunk,
    0,
    read,
    progress,
    (i, hash) => {
      if (hash !== s.checks[i]) throw mismatch
    },
    mismatch,
  )
}

// Same manifest as the Mac: hash the ordered, fixed-width Base64 block digests.
// The first block is already available from the candidate lookup.
async function fileDigest(file, chunk, first, read, progress) {
  const hashes = [first]
  await scanBlocks(file, file.size, chunk, 1, read, progress, (i, hash) => {
    hashes[i] = hash
  })
  if (hashes.length !== Math.ceil(file.size / chunk) || hashes.includes(undefined))
    throw Error('校验未完成')
  return blockDigest(new TextEncoder().encode(hashes.join('')))
}

async function scanBlocks(file, end, chunk, skip, read, progress, accept, mismatch) {
  const total = Math.ceil(end / chunk)
  if (total === skip) return
  const threads = Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2))
  const pool = []
  let url,
    next = skip,
    finished = skip,
    closed = false
  async function lane() {
    const worker = new Worker(url)
    const slot = { worker }
    pool.push(slot)
    while (!closed && next < total) {
      const index = next,
        count = Math.min(4, total - next)
      next += count
      const part = file.slice(index * chunk, Math.min(end, next * chunk))
      const hashes = await new Promise((resolve, reject) => {
        const fail = () => reject(Error('后台校验不可用'))
        slot.cancel = fail
        slot.timeout = setTimeout(fail, 15000)
        worker.onerror = worker.onmessageerror = fail
        worker.onmessage = ({ data }) =>
          Array.isArray(data?.hashes) && data.hashes.length === count
            ? resolve(data.hashes)
            : fail()
        worker.postMessage({ part, chunk })
      })
      clearTimeout(slot.timeout)
      for (let j = 0; j < count; j++) accept(index + j, hashes[j])
      finished += count
      progress(finished, total)
    }
  }
  if (total >= 16 && threads >= 2 && typeof Worker === 'function') {
    try {
      url = URL.createObjectURL(
        new Blob([document.getElementById('hash-code').textContent], { type: 'text/javascript' }),
      )
      await Promise.all(Array.from({ length: threads }, lane))
      if (finished === total) return
    } catch (e) {
      if (mismatch && e === mismatch) throw e
    } finally {
      closed = true
      for (const slot of pool) {
        clearTimeout(slot.timeout)
        slot.cancel?.()
        slot.worker.terminate()
      }
      if (url) URL.revokeObjectURL(url)
    }
  }
  // Worker startup, messaging, and reading can fail on mobile browsers.
  // Recheck the entire requested range on the main thread.
  for (let i = skip; i < total; i++) {
    const part = file.slice(i * chunk, Math.min(end, (i + 1) * chunk))
    accept(i, (await read(part)).hash)
    if (i % 8 === 0 || i === total - 1) progress(i + 1, total)
  }
}
