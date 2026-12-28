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
  const threads = Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2))
  const pool = []
  let url,
    next = 0,
    finished = 0,
    closed = false
  async function lane() {
    const worker = new Worker(url)
    const slot = { worker }
    pool.push(slot)
    while (!closed && next < total) {
      const index = next,
        count = Math.min(4, total - next)
      next += count
      const part = file.slice(index * s.chunk, Math.min(s.offset, next * s.chunk))
      const hashes = await new Promise((resolve, reject) => {
        const fail = () => reject(Error('后台校验不可用'))
        slot.cancel = fail
        slot.timeout = setTimeout(fail, 15000)
        worker.onerror = worker.onmessageerror = fail
        worker.onmessage = ({ data }) =>
          Array.isArray(data?.hashes) && data.hashes.length === count
            ? resolve(data.hashes)
            : fail()
        worker.postMessage({ part, chunk: s.chunk })
      })
      clearTimeout(slot.timeout)
      for (let j = 0; j < count; j++) if (hashes[j] !== s.checks[index + j]) throw mismatch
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
      if (e === mismatch) throw e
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
  // Recheck from zero rather than trusting any partial results.
  for (let i = 0; i < total; i++) {
    const part = file.slice(i * s.chunk, Math.min(s.offset, (i + 1) * s.chunk))
    if ((await read(part)).hash !== s.checks[i]) throw mismatch
    if (i % 8 === 0 || i === total - 1) progress(i + 1, total)
  }
}
