import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { crc32 } from 'node:zlib'
import assert from 'node:assert/strict'
import test from 'node:test'

const html = readFileSync(new URL('../helper/phone.html', import.meta.url), 'utf8')
const source = html.slice(html.indexOf('const table ='), html.indexOf('function sendChunk'))
const client = (request) =>
  Function('request', 'info', 'bar', source + ';return {crc,chooseChunk,upload}')(request, {}, {})
const MiB = 1024 * 1024
test('phone CRC matches IEEE for tails and across read boundaries', async () => {
  const { crc } = client()
  for (const n of [
    0,
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    9,
    15,
    16,
    17,
    31,
    32,
    33,
    4097,
    4 * MiB + 15,
    16 * MiB + 9,
  ]) {
    const bytes = randomBytes(n)
    assert.equal(await crc(new Blob([bytes])), crc32(bytes))
  }
})
test('fast links grow, slow links shrink and remain bounded', () => {
  const { chooseChunk } = client()
  assert.deepEqual(
    [0.1, 1.5, 4, 8, 16, 32, 1000].map((n) => chooseChunk(n * MiB) / MiB),
    [4, 4, 8, 16, 32, 64, 64],
  )
})
test('resume validates a variable prefix and sends only the remainder', async () => {
  const sent = []
  const { upload } = client(async (step, h, b) => {
    sent.push([h['X-Offset'], b.size])
    return { next: Number(h['X-Index']) + 1 }
  })
  const prefix = randomBytes(12 * MiB)
  const state = {
    chunk: 8 * MiB,
    lengths: [4 * MiB, 8 * MiB],
    offset: 12 * MiB,
    checks: [crc32(prefix.subarray(0, 4 * MiB)), crc32(prefix.subarray(4 * MiB))],
  }
  const stats = { start() {}, sample() {}, retries: 0 }
  const file = new Blob([prefix, 'tail'])
  assert.equal(await upload(file, state, {}, stats), 3)
  assert.deepEqual(sent, [[String(prefix.length), 4]])
  prefix[13] ^= 1
  await assert.rejects(upload(new Blob([prefix, 'tail']), state, {}, stats), /不匹配/)
  assert.equal(sent.length, 1)
})

test('after a retransmission the next block shrinks even if already prepared', async () => {
  const lengths = []
  const stats = { start() {}, sample() {}, retries: 0 }
  const { upload } = client(async (step, h, b) => {
    lengths.push(b.size / MiB)
    if (lengths.length === 1) stats.retries++
    return { next: Number(h['X-Index']) + 1 }
  })
  await upload(
    new Blob([new Uint8Array(18 * MiB)]),
    { chunk: 8 * MiB, lengths: [], offset: 0, checks: [] },
    {},
    stats,
  )
  assert.deepEqual(lengths, [8, 4, 4, 2])
})

test('a lost reply only sends the missing suffix or skips a confirmed block', async () => {
  const code = html.slice(html.indexOf('async function request('), html.indexOf('function action('))
  const make = Function(
    'sendChunk',
    'fetch',
    'info',
    'location',
    'backoff',
    'id',
    'revision',
    code + ';return request',
  )
  for (const state of [{ skip: 3 }, { next: 1 }]) {
    const sent = []
    const send = async (headers, body, progress) => {
      sent.push([headers['X-Skip'], await body.text()])
      if (sent.length === 1) throw Error('interrupted')
      progress(body.size)
      return { ok: true, status: 200, json: async () => ({ next: 1 }) }
    }
    const fetch = async (_, { headers }) => {
      assert.equal(headers['X-Step'], 'recover')
      assert.equal(headers['X-Revision'], '7')
      return { ok: true, status: 200, json: async () => state }
    }
    const request = make(send, fetch, {}, { pathname: '/test' }, async () => {}, 'test', 7)
    const ack = await request('chunk', { 'X-Length': '6' }, new Blob(['abcdef']), (n) =>
      assert.equal(n, 6),
    )
    assert.equal(ack.next, 1)
    assert.deepEqual(
      sent,
      state.skip
        ? [
            [undefined, 'abcdef'],
            ['3', 'def'],
          ]
        : [[undefined, 'abcdef']],
    )
  }
})
