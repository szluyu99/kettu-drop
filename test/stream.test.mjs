import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createHash } from 'node:crypto'

test('slow, independently padded body fragments preserve every byte', async () => {
  const source = readFileSync('controller.js', 'utf8')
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
