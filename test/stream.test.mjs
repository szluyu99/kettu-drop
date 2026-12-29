import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createHash } from 'node:crypto'

test('slow, independently padded body fragments preserve every byte', async () => {
  const source = readFileSync('sh.kettu/main.js', 'utf8')
  const context = vm.createContext({
    kettu: {
      on() {},
      async call(op, param) {
        if (op === 'network.read')
          return { data: parts.shift().toString('base64'), done: !parts.length }
        if (op === 'encoding.base64Decode') return { bytes: [...Buffer.from(param.data, 'base64')] }
        if (op === 'encoding.base64Encode')
          return { base64: Buffer.from(param.bytes).toString('base64') }
        throw Error(op)
      },
    },
  })
  vm.runInContext(source, context)
  const whole = Buffer.alloc(656 * 1024 + 3)
  for (let i = 0; i < whole.length; i++) whole[i] = i % 253
  let parts
  for (const boundary of [1, 2, 3, 33332, 524288]) {
    parts = [
      whole.subarray(0, boundary),
      whole.subarray(boundary, boundary + 1),
      whole.subarray(boundary + 1),
    ]
    const blob = await context.readBody({ bodyHandle: 'parts' })
    assert.ok(blob === whole.toString('base64'))
  }
})
test('HTTP fallback and system hash give identical block digests', () => {
  const context = vm.createContext({ window: {} })
  vm.runInContext(readFileSync('vendor/sha256.js', 'utf8'), context)
  for (const size of [1, 55, 64, 65536, 656 * 1024]) {
    const data = new Uint8Array(size).fill(255)
    assert.equal(
      Buffer.from(context.dropHash(data)).toString('hex'),
      createHash('sha256').update(data).digest('hex'),
    )
  }
})
test('background worker produces the same digest and transfers the original bytes', async () => {
  const src =
    readFileSync('vendor/sha256.js', 'utf8') + '\n' + readFileSync('hash-worker.js', 'utf8')
  let reply
  const self = {
    postMessage: (result, transfer) => {
      reply = result
      assert.equal(transfer[0], result.body.buffer)
    },
  }
  const ctx = vm.createContext({ performance, btoa, self })
  vm.runInContext(src, ctx)
  const raw = Buffer.alloc(656 * 1024, 0x80)
  await self.onmessage({ data: { id: 37, part: new Blob([raw]) } })
  assert.equal(reply.id, 37)
  assert.equal(reply.hash, createHash('sha256').update(raw).digest('base64'))
  assert.ok(Buffer.from(reply.body).equals(raw))
})

function prefixTest(mode) {
  const src =
    readFileSync('vendor/sha256.js', 'utf8') + '\n' + readFileSync('hash-worker.js', 'utf8')
  const ctx = {
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    navigator: { hardwareConcurrency: 8 },
    document: { getElementById: () => ({ textContent: src }) },
  }
  let count = 0,
    released = 0
  ctx.Worker = class {
    constructor() {
      count++
      this.scope = vm.createContext({
        performance,
        btoa,
        self: { postMessage: (data) => this.onmessage({ data }) },
      })
      vm.runInContext(src, this.scope)
    }
    postMessage(data) {
      if (mode === 'fail') return queueMicrotask(() => this.onerror())
      return this.scope.self.onmessage({ data })
    }
    terminate() {
      released++
    }
  }
  vm.createContext(ctx)
  vm.runInContext(readFileSync('resume.js', 'utf8'), ctx)
  const bytes = Buffer.alloc(20 * 64 + 13)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 239
  const digest = (b) => createHash('sha256').update(b).digest('base64')
  const checks = []
  for (let i = 0; i < bytes.length; i += 64) checks.push(digest(bytes.subarray(i, i + 64)))
  const meta = { offset: bytes.length, chunk: 64, checks }
  let reads = 0
  const fallback = async (blob) => {
    reads++
    return { hash: digest(Buffer.from(await blob.arrayBuffer())) }
  }
  const run = () => ctx.verifyPrefix(new Blob([bytes]), meta, fallback, () => {})
  ctx.TextEncoder = TextEncoder
  ctx.blockDigest = async (bytes) => digest(bytes)
  const fingerprint = () =>
    ctx.fileDigest(new Blob([bytes]), meta.chunk, checks[0], fallback, () => {})
  return { run, fingerprint, bytes, meta, counts: () => [count, released, reads] }
}
test('parallel prefix verifies short tails and catches corruption in each lane', async () => {
  const { run, bytes, counts } = prefixTest()
  await run()
  assert.deepEqual(counts(), [3, 3, 0])
  for (const at of [0, 640, bytes.length - 1]) {
    bytes[at] ^= 1
    await assert.rejects(run, /内容不匹配/)
    bytes[at] ^= 1
  }
  assert.deepEqual(counts(), [12, 12, 0])
})
test('failed workers trigger a full sequential check and invalid offsets are rejected', async () => {
  const { run, meta, counts, bytes } = prefixTest('fail')
  await run()
  assert.deepEqual(counts(), [3, 3, 21])
  bytes[1] ^= 1
  await assert.rejects(run, /内容不匹配/)
  meta.offset = 34
  await assert.rejects(run, /进度异常/)
})
test('duplicate manifest covers every block in order with worker and sequential fallback', async () => {
  for (const mode of ['ok', 'fail']) {
    const { fingerprint, bytes, meta, counts } = prefixTest(mode)
    const expected = createHash('sha256').update(meta.checks.join('')).digest('base64')
    assert.equal(await fingerprint(), expected)
    assert.deepEqual(counts(), [3, 3, mode === 'ok' ? 0 : 20])
    bytes[bytes.length - 1] ^= 1
    assert.notEqual(await fingerprint(), expected)
  }
})
