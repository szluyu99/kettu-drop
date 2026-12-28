// Shared by the phone page and its optional background worker. Send the exact
// bytes we verified instead of making the browser read the file a second time.
async function prepareBlock(part) {
  const bytes = new Uint8Array(await part.arrayBuffer())
  const started = performance.now()
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    : globalThis.dropHash(bytes)
  return {
    body: bytes,
    elapsed: performance.now() - started,
    hash: btoa(String.fromCharCode(...digest)),
  }
}
if (typeof window === 'undefined') {
  self.onmessage = async ({ data: { id, part } }) => {
    try {
      const { body, hash } = await prepareBlock(part)
      self.postMessage({ id, body, hash }, [body.buffer])
    } catch {
      self.postMessage({ id, failed: true })
    }
  }
}
