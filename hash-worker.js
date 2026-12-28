// Shared by the phone page and its optional background worker. Send the exact
// bytes we verified instead of making the browser read the file a second time.
async function blockDigest(bytes) {
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    : globalThis.dropHash(bytes)
  return btoa(String.fromCharCode(...digest))
}
async function prepareBlock(part) {
  const body = new Uint8Array(await part.arrayBuffer())
  const started = performance.now()
  const hash = await blockDigest(body)
  return { body, hash, elapsed: performance.now() - started }
}
if (typeof window === 'undefined') {
  self.onmessage = async ({ data: { id, part, chunk } }) => {
    try {
      if (chunk) {
        const bytes = new Uint8Array(await part.arrayBuffer()),
          hashes = []
        for (let i = 0; i < bytes.length; i += chunk)
          hashes.push(await blockDigest(bytes.subarray(i, i + chunk)))
        self.postMessage({ hashes })
        return
      }
      const { body, hash, elapsed } = await prepareBlock(part)
      self.postMessage({ id, body, hash, elapsed }, [body.buffer])
    } catch {
      self.postMessage({ id, failed: true })
    }
  }
}
