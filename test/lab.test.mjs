import { loadPlugin } from '@kettuai/plugin-api/testing'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
const writer = { 'x-upload': 'a'.repeat(32), 'x-base': '0', 'x-revision': '0' }
const sha = (b) => createHash('sha256').update(b).digest('base64')
const net = {
  default: 'en3',
  raw: 'lo0: flags=1<UP>\n inet 127.0.0.1 netmask f\nen0: flags=7<UP,BROADCAST>\n inet 192.168.1.14 netmask f\nen3: flags=7<UP,BROADCAST>\n inet 10.9.1.2 netmask f\nutun2: flags=7<UP>\n inet 10.2.3.4 netmask f\nen9: flags=7<UP>\n inet 192.168.0.10 netmask f\n status: inactive',
}
const create = (settings = { inbox: '/tmp/chosen' }, config = net) =>
  loadPlugin('.', {
    settings,
    system: config.system,
    processRun: async ({ command, args }) => {
      if (command === '/sbin/route') {
        await config.beforeRoute?.()
        return { stdout: 'interface: ' + config.default }
      }
      if (command === '/sbin/ifconfig') return { stdout: config.raw }
      if (command === '/usr/bin/nc') {
        await config.probe?.(args)
        if (config.noCheck) throw Error('probe unavailable')
        return { exitCode: config.blocked ? 1 : 0 }
      }
      throw Error('unexpected command')
    },
  })
const click = (p, action, ip) => p.hook('ui.message', { view: 'lab', message: { action, ip } })
const view = (p) => p.posted.at(-1).message
test('automatic preferred interface and rescanning, no arbitrary IP', async () => {
  const c = { ...net },
    p = create(undefined, c)
  await click(p, 'open')
  assert.equal(view(p).ip, '10.9.1.2')
  assert.deepEqual(
    view(p).networks.map((n) => n.ip),
    ['10.9.1.2', '192.168.1.14'],
  )
  const path = new URL(view(p).url).pathname
  await click(p, 'select', '1.1.1.1')
  assert.equal(view(p).ip, '10.9.1.2')
  c.default = 'utun2'
  await click(p, 'refresh')
  assert.equal(view(p).ip, '192.168.1.14')
  c.raw = c.raw.replace('192.168.1.14', '192.168.1.51')
  await p.advance(60001)
  assert.equal(view(p).ip, '192.168.1.51')
  assert.equal(new URL(view(p).url).pathname, path)
  await click(p, 'stop')
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('reopening a healthy view reuses the QR without a second network probe', async () => {
  let calls = 0
  const p = create(undefined, { ...net, beforeRoute: () => calls++, probe: () => calls++ })
  await click(p, 'open')
  const url = view(p).url
  await click(p, 'open')
  assert.equal(view(p).url, url)
  assert.equal(calls, 2)
  await click(p, 'refresh')
  assert.equal(calls, 4)
  await click(p, 'stop')
})
test('closed without folder or private address', async () => {
  for (const p of [create({}), create(undefined, { raw: '', default: 'utun0' })]) {
    await click(p, 'open')
    assert.equal(p.listening.size, 0)
  }
})
test('resume, reject wrong offsets and never overwrite', async () => {
  const p = create(),
    loc = { setting: 'inbox', path: 'a.bin' }
  await p.files.change(loc, 'old')
  await click(p, 'open')
  const path = new URL(view(p).url).pathname.slice(33)
  const client = (tail, options = {}) => p.request('Kettu Drop', { path: path + tail, ...options })
  assert.equal((await client('')).status, 200)
  const post = (offset, body) =>
    client('/part', {
      method: 'POST',
      headers: {
        ...writer,
        'x-name': 'a.bin',
        'x-size': String(blockSize + 1),
        'x-offset': String(offset),
        'x-sha256': sha(body),
        'x-file': sha('a'.repeat(blockSize)),
        'content-length': String(body.length),
      },
      body,
    })
  assert.equal((await post(0, 'a'.repeat(blockSize))).status, 200)
  assert.equal((await post(0, 'x')).status, 409)
  assert.equal(JSON.parse((await client('/status')).body).offset, blockSize)
  assert.equal((await post(blockSize, 'b')).status, 200)
  assert.equal(view(p).saved, 'a (1).bin')
  assert.equal(p.files.text(loc), 'old')
  assert.equal(p.files.text({ ...loc, path: 'a (1).bin' }), 'a'.repeat(blockSize) + 'b')
  assert.equal((await client('/file')).status, 404)
  await click(p, 'stop')
})
test('only download explicitly chosen outgoing file', async () => {
  const p = create({ outgoing: '/tmp/out/a.bin' })
  await p.files.change({ setting: 'outgoing' }, 'hello')
  await click(p, 'down')
  const path = new URL(view(p).url).pathname.slice(33)
  const result = p.request('Kettu Drop', { path: path + '/file' })
  await new Promise((r) => setImmediate(r))
  await p.advance(3)
  assert.equal((await result).body, 'hello')
  await click(p, 'stop')
})

const tick = () => new Promise((resolve) => setImmediate(resolve))
const blockSize = 656 * 1024
const attach = (p) => {
  const path = new URL(view(p).url).pathname.slice(33)
  return (suffix, options = {}) => p.request('Kettu Drop', { path: path + suffix, ...options })
}
const packet = (
  client,
  data,
  pos,
  total,
  key = sha(data),
  hash = sha(data),
  name = 'probe.bin',
  lease = writer,
) =>
  client('/part', {
    method: 'POST',
    body: data,
    headers: {
      ...lease,
      'x-size': String(total),
      'x-offset': String(pos),
      'x-name': name,
      'x-sha256': hash,
      'x-file': key,
      'content-length': String(data.length),
    },
  })

// Drive the bundled phone page against the real request handler and the SDK's in-memory disk.
async function phonePage(p, fault) {
  await click(p, 'open')
  const url = new URL(view(p).url).pathname.slice(33)
  const html = (await attach(p)('')).body
  assert.match(html, /type="file" multiple/)
  const elements = {}
  const $ = (key) =>
    (elements[key] ??= {
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() {
          return false
        },
      },
      setAttribute() {},
      removeAttribute() {},
      click() {},
    })
  const context = vm.createContext({
    window: {},
    location: { pathname: url },
    document: { querySelector: $ },
    navigator: {},
    crypto,
    performance,
    btoa,
    Blob,
    TextEncoder,
    AbortController,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimeout,
    async fetch(path, { method, headers, body }) {
      const bytes =
        body instanceof Blob ? Buffer.from(await body.arrayBuffer()) : Buffer.from(body || '')
      const fields = Object.fromEntries(new Headers(headers))
      fields['content-length'] = String(bytes.length)
      const fail = path.endsWith('/part') && fault?.(fields)
      if (fail === 'before') return new Response('"中断"', { status: 507 })
      const r = await p.hook('network.request', {
        path,
        method,
        headers: fields,
        encoding: 'base64',
        body: bytes.toString('base64'),
      })
      if (fail === 'after') return new Response('"回执丢失"', { status: 507 })
      return new Response(r.body, { status: r.status })
    },
  })
  for (const [, script] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))
    await vm.runInContext(script, context)
  return $
}
test('phone batch skips duplicates and invalid files, then returns to single-file mode', async () => {
  const p = create(),
    $ = await phonePage(p)
  const file = new File(['abc'], 'a.txt')
  $('input').files = [file, new File([], 'empty'), file, new File(['def'], 'a.txt')]
  await $('input').onchange()
  assert.equal($('#name').textContent, '已送达 2 个 · 重复 1 个 · 未发送 1 个')
  assert.match($('#times').textContent, /空文件 · empty/)
  assert.equal(p.files.text({ setting: 'inbox', path: 'a (1).txt' }), 'def')
  assert.equal($('button').textContent, '继续发送')
  $('input').files = [file]
  await $('input').onchange()
  assert.equal($('#again').textContent, '仍然发送')
  await click(p, 'stop')
})
test('batch retry, lost receipt and cancellation never repeat earlier files', async () => {
  for (const mode of ['before', 'after', 'cancel']) {
    let interrupted = false
    const p = create(),
      $ = await phonePage(p, (headers) => {
        if (interrupted || headers['x-name'] !== 'b') return
        interrupted = true
        return mode === 'after' ? 'after' : 'before'
      })
    $('input').files = ['a', 'b', 'c'].map((name) => new File([name], name))
    await $('input').onchange()
    assert.equal($('h1').textContent, '发送暂停 · 2 / 3')
    assert.equal(p.files.text({ setting: 'inbox', path: 'c' }), null)
    await $(mode === 'cancel' ? '#again' : 'button').onclick()
    assert.deepEqual(
      view(p).history.map((x) => x.name),
      mode === 'cancel' ? ['a'] : ['c', 'b', 'a'],
    )
    await click(p, 'stop')
  }
})

test('out-of-order blocks and missing acknowledgements are safe', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p),
    a = 'a'.repeat(blockSize),
    b = 'b'.repeat(blockSize),
    size = a.length + b.length + 1,
    key = sha(a)
  const last = packet(client, 'c', blockSize * 2, size, key)
  const middle = packet(client, b, blockSize, size, key)
  await tick()
  assert.equal(JSON.parse((await client('/status')).body).offset, 0)
  const first = packet(client, a, 0, size, key)
  for (const r of await Promise.all([first, middle, last])) assert.equal(r.status, 200)
  assert.equal(JSON.parse((await packet(client, 'c', blockSize * 2, size, key)).body).done, true)
  assert.equal((await packet(client, 'd', blockSize * 2, size, key)).status, 400)
  assert.equal(view(p).history.length, 1)
  await click(p, 'clear')
  assert.equal(view(p).history.length, 0)
  assert.equal(p.files.text({ setting: 'inbox', path: 'probe.bin' }), a + b + 'c')
  await click(p, 'stop')
  assert.equal(p.pendingTimers(), 0)
})
test('bad digest, traversal and gaps never advance the prefix', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p)
  assert.equal((await packet(client, 'x', 0, 1, sha('y'), sha('y'))).status, 422)
  assert.equal((await packet(client, 'x', 0, 1, sha('x'), sha('x'), '..%2fout')).status, 400)
  const future = packet(client, 'z', blockSize, blockSize + 1, sha('first'))
  await tick()
  await p.advance(5100)
  assert.equal((await future).status, 409)
  assert.equal(JSON.parse((await client('/status')).body).offset, 0)
  const pending = packet(client, 'z', blockSize, blockSize + 1, sha('first'))
  await tick()
  await click(p, 'stop')
  assert.equal((await pending).status, 410)
  assert.equal(p.pendingTimers(), 0)
})
const cancel = (client, headers = writer) =>
  client('/cancel', { method: 'POST', headers, body: '1' })
test('cancel discards the partial file, retires queued packets and accepts a new file on the same QR', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    url = view(p).url,
    a = 'a'.repeat(blockSize)
  const total = 2 * blockSize + 1
  await packet(c, a, 0, total)
  const late = packet(c, 'z', blockSize * 2, total, sha(a))
  await tick()
  const reset = await cancel(c)
  assert.equal(reset.status, 200)
  assert.equal((await late).status, 423)
  assert.equal(view(p).url, url)
  assert.equal(view(p).size, 0)
  assert.equal(view(p).history.length, 0)
  assert.equal(p.files.trashed.length, 1)
  assert.equal((await cancel(c)).body, reset.body)
  assert.equal((await packet(c, a, 0, total)).status, 423)
  const next = { ...writer, 'x-revision': String(JSON.parse(reset.body).revision) }
  const sent = await packet(c, 'new', 0, 3, undefined, undefined, 'new.txt', next)
  assert.equal(JSON.parse(sent.body).saved, 'new.txt')
  assert.equal(JSON.parse((await cancel(c, next)).body).done, true)
  assert.equal(p.files.text({ setting: 'inbox', path: 'new.txt' }), 'new')
  assert.equal(view(p).history.length, 1)
  await click(p, 'stop')
  assert.equal(p.pendingTimers(), 0)
})
test('another tab cannot cancel an active writer or reuse an obsolete revision', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    a = 'a'.repeat(blockSize)
  await packet(c, a, 0, blockSize + 1)
  const other = { 'x-upload': 'b'.repeat(32), 'x-revision': '1' }
  assert.equal((await cancel(c, {})).status, 400)
  assert.equal((await cancel(c, other)).status, 409)
  assert.equal(JSON.parse((await c('/status')).body).offset, blockSize)
  await p.advance(8100)
  assert.equal((await cancel(c, other)).status, 200)
  await packet(c, a, 0, blockSize + 1, sha(a), sha(a), 'b.bin', { ...writer, 'x-revision': '2' })
  assert.equal((await cancel(c)).status, 423)
  assert.equal(JSON.parse((await c('/status')).body).name, 'b.bin')
  await click(p, 'stop')
})
test('cancel before first write invalidates late arrivals; same tab can resume immediately', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    a = 'a'.repeat(blockSize)
  await cancel(c)
  assert.equal((await packet(c, a, 0, blockSize + 1)).status, 423)
  const first = { ...writer, 'x-revision': '1' }
  await packet(c, a, 0, blockSize + 1, sha(a), sha(a), 'a.bin', first)
  const retry = { ...writer, 'x-revision': '2', 'x-base': String(blockSize) }
  const sent = await packet(c, 'z', blockSize, blockSize + 1, sha(a), sha('z'), 'a.bin', retry)
  assert.equal(JSON.parse(sent.body).done, true)
  assert.equal(p.files.text({ setting: 'inbox', path: 'a.bin' }), a + 'z')
  await click(p, 'stop')
})
test('stop discards only the original partial upload', async () => {
  for (const replace of [false, true]) {
    const p = create()
    await click(p, 'open')
    const id = new URL(view(p).url).pathname.split('/').pop()
    const at = { setting: 'inbox', path: '.drop-' + id + '.part' }
    await packet(attach(p), 'a'.repeat(blockSize), 0, blockSize + 1)
    assert.equal(p.files.bytes(at).length, blockSize)
    if (replace) await p.files.change(at, 'keep')
    await click(p, 'stop')
    assert.equal(p.files.text(at), replace ? 'keep' : null)
    assert.equal(p.files.trashed.length, replace ? 0 : 1)
  }
})
test('ZIP warning is retained in history without discarding the file', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    b = 'PK-broken'
  const r = await packet(c, b, 0, b.length, sha(b), sha(b), 'test.zip')
  assert.equal(JSON.parse(r.body).done, true)
  assert.match(view(p).history[0].note, /结尾/)
  await click(p, 'stop')
  assert.equal(p.files.text({ setting: 'inbox', path: 'test.zip' }), b)
})
test('speed test is isolated and leaves the link usable', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p),
    body = 'q'.repeat(blockSize)
  const params = {
    method: 'POST',
    body,
    headers: {
      'content-length': String(blockSize),
      'x-rate': '4500000',
      'x-phone-rate': '67000000',
    },
  }
  assert.equal((await client('/probe', params)).status, 200)
  const r = await client('/disk', params)
  assert.equal(r.status, 200)
  assert.equal(view(p).speed.net, 4500000)
  assert.equal(view(p).speed.phone, 67000000)
  assert.equal(p.files.trashed.length, 1)
  assert.ok(view(p).speed.mac > 0 && view(p).speed.disk > 0)
  assert.equal(view(p).offset, 0)
  assert.equal(view(p).history.length, 0)
  assert.equal((await packet(client, 'x', 0, 1)).status, 200)
  assert.equal((await client('/disk', params)).status, 409)
  await click(p, 'stop')
})
test('direct selection requests bytes only from the selecting frame', async () => {
  const p = create()
  const post = (message, frame = 'selected') =>
    p.hook('ui.message', { view: 'lab', message, frame })
  await post({ action: 'picked', id: 'one', name: 'a.bin', size: 8 })
  const client = attach(p)
  assert.equal((await client('/file', { headers: { range: 'bytes=8-' } })).status, 416)
  const request = client('/file', { headers: { range: 'bytes=2-4' } })
  await tick()
  const running = p.advance(1)
  await tick()
  const { message, frame } = p.posted.at(-1)
  assert.equal(frame, 'selected')
  assert.equal(message.offset, 2)
  assert.equal(message.length, 3)
  await post({ action: 'slice', token: message.token, data: btoa('bad') }, 'wrong')
  await post({ action: 'slice', token: message.token, data: btoa('cde') })
  await running
  const res = await request
  assert.equal(res.status, 206)
  assert.equal(res.headers['content-range'], 'bytes 2-4/8')
  assert.equal(res.body, 'cde')
  await click(p, 'stop')
})
test('expiry blocks new requests but the open response can finish', async () => {
  const p = create()
  const post = (message) => p.hook('ui.message', { view: 'lab', message, frame: 'selected' })
  await post({ action: 'picked', id: 'one', name: 'a.bin', size: 3 })
  const client = attach(p)
  await p.advance(3599990)
  const request = client('/file')
  await p.advance(1)
  const { token } = view(p)
  await p.advance(10)
  assert.equal(view(p).url, '')
  assert.equal((await client('/file')).status, 404)
  await post({ action: 'slice', token, data: btoa('abc') })
  assert.equal((await request).body, 'abc')
  await tick()
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('repeated and suffix downloads, expired links, transfer limit', async () => {
  const p = create({ outgoing: '/tmp/selected' })
  await p.files.change({ setting: 'outgoing' }, 'abcdef')
  await click(p, 'down')
  const client = attach(p)
  for (const [range, expected] of [
    ['bytes=0-0', 'a'],
    ['bytes=-2', 'ef'],
    ['bytes=2-', 'cdef'],
    ['bytes=1-2', 'bc'],
    ['bytes=0-', 'abcdef'],
  ]) {
    const req = client('/file', { headers: { range } })
    await tick()
    await p.advance(3)
    assert.equal((await req).body, expected)
    const progress = p.posted.findLast((x) => x.message.progress).message.progress
    assert.equal(progress.offset, expected.length)
    assert.equal(progress.size, expected.length)
    assert.equal(view(p).note, expected.length === 6 ? '已发送 · 可重复下载' : '已发送部分内容')
  }
  assert.equal((await client('/file', { headers: { range: 'bytes=2-0' } })).status, 416)
  await p.advance(3600010)
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('large uploads stay inline and reduce the number of writes', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p)
  const { chunk, limit } = JSON.parse((await c('/status')).body)
  assert.equal(chunk, blockSize)
  assert.ok(chunk > 512 * 1024 && Math.ceil((chunk + 3) / 3) * 4 < 900000)
  assert.ok(Math.ceil(limit / chunk) * 47 < 1000000)
  assert.equal(Math.ceil((64 * 1048576 + 3) / chunk), 100)
  await click(p, 'stop')
})
test('authorized large download respects stream cap and range across boundaries', async () => {
  const p = create({ outgoing: '/tmp/selected' })
  const data = 'a'.repeat(524288) + 'b'.repeat(524288) + 'c'.repeat(321)
  await p.files.change({ setting: 'outgoing' }, data)
  await click(p, 'down')
  const c = attach(p)
  const req = c('/file', { headers: { range: 'bytes=109-' } })
  await tick()
  await p.advance(5)
  const res = await req
  assert.equal(res.status, 206)
  assert.ok(res.body === data.slice(109))
  await click(p, 'stop')
})
const applySetup = (p, subdir = '') =>
  p.hook('ui.message', { view: 'lab', message: { action: 'apply', grant: view(p).grant, subdir } })
test('first run, folder permission and a failed LAN check recover without losing session', async () => {
  let args
  const config = {
    ...net,
    blocked: true,
    probe: (input) => {
      args = input
    },
  }
  const p = create({}, config)
  await click(p, 'open')
  assert.equal(view(p).on, false)
  assert.equal(view(p).grant, '')
  assert.match(view(p).note, /收件目录/)
  p.setSetting('inbox', '/tmp/new')
  await p.hook('settings.changed', { key: 'inbox', value: '/tmp/new' })
  await applySetup(p)
  assert.equal(view(p).reach, 'unreachable')
  assert.equal(view(p).url, '')
  assert.deepEqual(args, ['-n', '-z', '-G', '1', '10.9.1.2', '49152'])
  const before = p.listening.get('Kettu Drop').handle
  config.blocked = false
  await applySetup(p)
  assert.equal(view(p).reach, 'reachable')
  assert.ok(view(p).url)
  assert.equal(p.listening.get('Kettu Drop').handle, before)
  await click(p, 'stop')
  assert.equal(p.pendingTimers(), 0)
})
test('inline folder settings persist, save the actual bytes and isolate history', async () => {
  const p = create()
  await click(p, 'open')
  const link = view(p).url
  await applySetup(p, 'Kettu Drop')
  assert.equal(view(p).folder, '/tmp/chosen/Kettu Drop')
  assert.equal(view(p).url, link)
  await click(p, 'stop')
  await click(p, 'open')
  assert.equal(view(p).subdir, 'Kettu Drop')
  const client = attach(p)
  assert.equal((await packet(client, 'hello', 0, 5)).status, 200)
  assert.equal(p.files.text({ setting: 'inbox', path: 'Kettu Drop/probe.bin' }), 'hello')
  assert.equal(view(p).history.length, 1)
  await applySetup(p, '')
  assert.equal(view(p).history.length, 0)
  assert.equal(view(p).folder, '/tmp/chosen')
  await applySetup(p, 'Kettu Drop')
  assert.equal(view(p).history.length, 1)
  p.setSetting('inbox', '/tmp/other')
  await p.hook('settings.changed', { key: 'inbox', value: '/tmp/other' })
  assert.equal(view(p).subdir, '')
  assert.equal(view(p).on, false)
})
test('unsafe paths, file collisions and mid-upload reconfiguration are rejected', async () => {
  const p = create()
  await p.files.change({ setting: 'inbox', path: 'existing' }, 'old')
  await click(p, 'open')
  for (const value of ['../escape', 'one/two', 'a:b', '.hidden', 'existing']) {
    await applySetup(p, value)
    assert.ok(view(p).setupIssue)
    assert.equal(view(p).subdir, '')
  }
  await applySetup(p, 'OK')
  const client = attach(p)
  const first = 'x'.repeat(blockSize)
  assert.equal((await packet(client, first, 0, blockSize + 1)).status, 200)
  await applySetup(p, 'notOK')
  assert.equal(view(p).subdir, 'OK')
  assert.equal((await packet(client, 'y', blockSize, blockSize + 1, sha(first))).status, 200)
  assert.ok(p.files.text({ setting: 'inbox', path: 'OK/probe.bin' }) === first + 'y')
  await click(p, 'stop')
})
test('check unavailable is not treated as denied and no IP does not start a service', async () => {
  const p = create(undefined, { ...net, noCheck: true })
  await click(p, 'open')
  assert.equal(view(p).reach, 'unknown')
  assert.ok(view(p).url)
  await click(p, 'stop')
  const q = create(undefined, { raw: '' })
  await click(q, 'open')
  assert.equal(view(q).on, false)
  assert.match(view(q).note, /局域网/)
})
test('directory chooser returns only direct folders to the requesting page', async () => {
  const p = create()
  await p.files.change({ setting: 'inbox', path: 'Books/1.txt' }, 'test')
  await p.files.change({ setting: 'inbox', path: 'top-level.txt' }, 'test')
  await p.files.change({ setting: 'inbox', path: '.cache/private.txt' }, 'test')
  await click(p, 'open')
  await p.hook('ui.message', {
    view: 'lab',
    frame: 'open-pane',
    message: { action: 'folders', grant: view(p).grant },
  })
  assert.equal(p.posted.at(-1).frame, 'open-pane')
  assert.deepEqual(view(p).folders, ['Books'])
  await click(p, 'stop')
})

const desktop = (p, message, frame = 'mine') =>
  p.hook('ui.message', { view: 'lab', frame, message })
test('copy only writes the displayed link, and renewing retires the old QR without reopening the port', async () => {
  const p = create()
  await click(p, 'open')
  const { url, displayId } = view(p),
    old = attach(p)
  const listener = p.listening.get('Kettu Drop').handle
  const copy = { action: 'copyLink', displayId, url: 'ignored' }
  await desktop(p, copy)
  assert.equal(p.clipboard(), url)
  assert.deepEqual(view(p), { copied: true, displayId })
  assert.equal(p.posted.at(-1).frame, 'mine')
  await desktop(p, { action: 'renewCode', displayId })
  const next = view(p),
    c = attach(p)
  assert.notEqual(next.url, url)
  assert.equal(p.listening.get('Kettu Drop').handle, listener)
  assert.equal((await old('')).status, 404)
  assert.equal((await old('/status')).status, 404)
  assert.equal((await c('/status')).status, 200)
  await desktop(p, { action: 'renewCode', displayId })
  assert.equal(view(p).url, next.url)
  await desktop(p, copy)
  assert.equal(p.clipboard(), url)
  await desktop(p, { ...copy, displayId: next.displayId })
  assert.equal(p.clipboard(), next.url)
  await click(p, 'stop')
  await desktop(p, { action: 'renewCode', displayId: next.displayId })
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('a clipboard failure reports the fallback and renewal cannot interrupt an upload', async () => {
  const p = create(undefined, { ...net, system: { clipboard: false } })
  await click(p, 'open')
  const c = attach(p),
    { url, displayId } = view(p)
  await desktop(p, { action: 'copyLink', displayId })
  assert.deepEqual(view(p), { copied: false, displayId })
  const a = 'a'.repeat(blockSize)
  await packet(c, a, 0, blockSize + 1)
  await desktop(p, { action: 'renewCode', displayId })
  assert.equal(view(p).url, url)
  assert.equal(view(p).offset, blockSize)
  await packet(c, 'z', blockSize, blockSize + 1, sha(a))
  assert.equal(view(p).saved, 'probe.bin')
  await desktop(p, { action: 'renewCode', displayId })
  assert.equal(view(p).url, url)
  await click(p, 'stop')
})
test('renewing a download keeps the chosen file and rejects the old URL', async () => {
  const p = create({ outgoing: '/tmp/selected' })
  await p.files.change({ setting: 'outgoing' }, 'download')
  await click(p, 'down')
  const old = attach(p)
  await desktop(p, { action: 'renewCode', displayId: view(p).displayId })
  const { url, displayId } = view(p),
    c = attach(p)
  assert.equal(view(p).mode, 'down')
  assert.equal((await old('/file')).status, 404)
  await desktop(p, { action: 'copyLink', displayId })
  assert.equal(p.clipboard(), url)
  const request = c('/file')
  await tick()
  await desktop(p, { action: 'renewCode', displayId })
  assert.equal(view(p).url, url)
  await p.advance(5)
  assert.equal((await request).body, 'download')
  await click(p, 'stop')
})
test('thumbnails only reach the requesting view and match the received image across chunks', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    data = 'y'.repeat(blockSize)
  await packet(c, data, 0, data.length, undefined, undefined, 'photo.JPG')
  const { name, time } = view(p).history[0]
  const request = { action: 'thumbnail', id: 1, name, time, folder: view(p).folder }
  const count = p.posted.length
  await desktop(p, request)
  const parts = p.posted.slice(count)
  assert.equal(parts.length, 2)
  assert.ok(
    parts.every(
      (x) => x.frame === 'mine' && x.message.thumbnail === 1 && x.message.data.length < 900000,
    ),
  )
  assert.equal(parts.at(-1).message.last, true)
  assert.equal(Buffer.from(parts.map((x) => x.message.data).join(''), 'base64').toString(), data)
  assert.equal((await c('/thumbnail')).status, 404)
  assert.ok(!(await c('/status')).body.includes('thumbnail'))
  for (const extra of [{ time: time + 1 }, { folder: '/tmp/else' }, { name: '../photo.JPG' }]) {
    await desktop(p, { ...request, ...extra })
    assert.deepEqual(view(p), { thumbnail: 1 })
  }
  await p.files.change({ setting: 'inbox', path: name }, 'z'.repeat(data.length))
  await desktop(p, request)
  assert.deepEqual(view(p), { thumbnail: 1 })
  await p.files.change({ setting: 'inbox', path: name }, data)
  await click(p, 'clear')
  await desktop(p, request)
  assert.deepEqual(view(p), { thumbnail: 1 })
  await click(p, 'stop')
})
test('clearing receipts stops an in-flight thumbnail before the next chunk', async () => {
  const p = create(),
    folder = '/tmp/chosen',
    name = 'large.jpg',
    size = 4 * 1024 ** 2,
    time = Date.now() + 10000
  await click(p, 'open')
  await p.files.change({ setting: 'inbox', path: name }, 'x'.repeat(size))
  p.storage.set('history', [{ root: folder, name, size, time }])
  const chunks = () => p.posted.filter(({ message }) => message.thumbnail === 3 && message.data)
  const loading = desktop(p, { action: 'thumbnail', id: 3, name, time, folder })
  await tick()
  const sent = chunks()
  assert.ok(sent.length && !sent.at(-1).message.last)
  await click(p, 'clear')
  await p.advance(2000)
  await loading
  assert.equal(chunks().length, sent.length)
  assert.deepEqual(view(p), { thumbnail: 3 })
  await click(p, 'stop')
})
test('thumbnail reads defer to a transfer and reject missing, oversized and non-image receipts', async () => {
  const p = create(),
    folder = '/tmp/chosen'
  await click(p, 'open')
  const c = attach(p)
  const rows = ['a.zip', 'a.svg', 'missing.png', 'empty.png', 'big.jpg', 'ok.webp'].map((name) => ({
    name,
    time: Date.now() + 10000,
    root: folder,
    size: name === 'big.jpg' ? 13 * 1024 * 1024 : name === 'empty.png' ? 0 : 3,
  }))
  p.storage.set('history', rows)
  for (const { name, time } of rows.slice(0, -1)) {
    if (name !== 'missing.png')
      await p.files.change({ setting: 'inbox', path: name }, name === 'empty.png' ? '' : 'abc')
    await desktop(p, { action: 'thumbnail', id: 1, name, time, folder })
    assert.deepEqual(view(p), { thumbnail: 1 })
  }
  await packet(c, 'a'.repeat(blockSize), 0, blockSize + 1)
  await desktop(p, { action: 'thumbnail', id: 2, name: 'ok.webp', time: rows.at(-1).time, folder })
  assert.deepEqual(view(p), { thumbnail: 2, wait: true })
  await click(p, 'stop')
})
test('directory send pins a file, streams range bytes, never exposes its siblings', async () => {
  const p = create(),
    original = 'z'.repeat(1048576) + 'fin'
  await p.files.change({ setting: 'inbox', path: 'Samples/big.dat' }, original)
  await p.files.change({ setting: 'inbox', path: 'Samples/private.txt' }, 'private')
  await p.files.change({ setting: 'inbox', path: '.hidden' }, 'internal')
  await click(p, 'open')
  const old = attach(p)
  await desktop(p, { action: 'listFiles' })
  const root = view(p).picker
  assert.deepEqual(
    root.entries.map((x) => x.name),
    ['Samples'],
  )
  assert.equal(p.posted.at(-1).frame, 'mine')
  await desktop(p, { action: 'chooseFile', index: 0, token: root.token })
  const dir = view(p).picker
  assert.equal(dir.dir, 'Samples')
  assert.deepEqual(
    dir.entries.map((x) => x.name),
    ['big.dat', 'private.txt'],
  )
  const select = { action: 'chooseFile', token: dir.token, index: 0 }
  await desktop(p, select, 'foreign')
  assert.ok(view(p).picker.error)
  await desktop(p, { ...select, index: -1, path: '../private' })
  assert.ok(view(p).picker.error)
  await desktop(p, { ...select, path: '../private' })
  assert.equal(view(p).name, 'big.dat')
  assert.equal(view(p).direct, true)
  assert.equal((await old('/status')).status, 404)
  const client = attach(p)
  const exposed = await client('/status')
  assert.ok(!exposed.body.includes('private.txt') && !exposed.body.includes('Samples'))
  assert.equal((await client('/files')).status, 404)
  const count = p.posted.length
  const promise = client('/file', { headers: { range: 'bytes=123-' } })
  await tick()
  await p.advance(2)
  const result = await promise
  assert.equal(result.status, 206)
  assert.ok(result.body === original.slice(123))
  assert.ok(p.posted.slice(count).every((x) => !x.message.read))
  await p.files.change({ setting: 'inbox', path: 'Samples/big.dat' }, 'z'.repeat(1048576) + 'new')
  assert.equal((await client('/file')).status, 409)
  p.setSetting('inbox', '/tmp/else')
  await p.hook('settings.changed', { key: 'inbox' })
  assert.equal(p.listening.size, 0)
})
test('cancelled listings, changed grants and stale selections cannot start shares', async () => {
  const p = create()
  await p.files.change({ setting: 'inbox', path: 'a.bin' }, 'a')
  await desktop(p, { action: 'listFiles' })
  const pick = { action: 'chooseFile', token: view(p).picker.token, index: 0 }
  await desktop(p, { action: 'closeFiles' })
  await desktop(p, pick)
  assert.ok(view(p).picker.error)
  await desktop(p, { action: 'listFiles' })
  pick.token = view(p).picker.token
  p.setSetting('inbox', '/tmp/other')
  await desktop(p, pick)
  assert.ok(view(p).picker.error)
  assert.equal(p.listening.size, 0)
})

test('stop preempts discovery during refresh and a replacement start', async () => {
  for (const action of ['refresh', 'up']) {
    const config = { ...net },
      p = create(undefined, config)
    await click(p, 'open')
    const blocked = Promise.withResolvers()
    const seen = Promise.withResolvers()
    config.beforeRoute = () => {
      seen.resolve()
      return blocked.promise
    }
    const starting = click(p, action)
    await seen.promise
    await click(p, 'stop')
    assert.equal(p.listening.size, 0)
    blocked.resolve()
    await starting
    assert.equal(view(p).on, false)
    assert.equal(view(p).note, '已关闭')
    assert.equal(p.pendingTimers(), 0)
    assert.equal(p.listening.size, 0)
  }
})
test('a missing first block does not reserve a file or prevent another upload', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p)
  const gap = packet(c, 'x', blockSize, blockSize + 1, sha('prefix'))
  await tick()
  await p.advance(5001)
  assert.equal((await gap).status, 409)
  const s = JSON.parse((await c('/status')).body)
  assert.equal(s.size, 0)
  assert.equal(s.name, '')
  const next = { ...writer, 'x-upload': 'b'.repeat(32), 'x-revision': String(s.revision) }
  assert.equal((await packet(c, 'new', 0, 3, undefined, undefined, 'new.bin', next)).status, 200)
  assert.equal(p.files.text({ setting: 'inbox', path: 'new.bin' }), 'new')
  await click(p, 'up')
  assert.equal(view(p).note, '等待扫码')
  await click(p, 'stop')
})
test('only an idle upload at the verified offset may change writers', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p),
    a = 'a'.repeat(blockSize),
    total = blockSize * 2 + 1
  const send = (body, pos, lease) =>
    packet(client, body, pos, total, sha(a), undefined, 'probe.bin', lease)
  assert.equal((await send(a, 0)).status, 200)
  const status = JSON.parse((await client('/status')).body)
  assert.equal('checks' in status, false)
  assert.equal('key' in status, false)
  const snapshot = JSON.parse((await client('/resume')).body)
  assert.deepEqual(snapshot.checks, [sha(a)])
  const next = {
    ...writer,
    'x-upload': 'b'.repeat(32),
    'x-base': String(snapshot.offset),
    'x-revision': String(snapshot.revision),
  }
  const b = 'b'.repeat(blockSize)
  assert.equal((await send(b, blockSize, next)).status, 409)
  await p.advance(8100)
  assert.equal((await send(b, blockSize, { ...next, 'x-base': '0' })).status, 423)
  assert.equal((await send(b, blockSize, next)).status, 200)
  await p.advance(8100)
  assert.equal((await send('X', 2 * blockSize)).status, 423)
  assert.equal((await send('Y', 2 * blockSize, next)).status, 200)
  assert.equal(p.files.text({ setting: 'inbox', path: 'probe.bin' }), a + b + 'Y')
  await click(p, 'stop')
})
test('progress is throttled and excludes settings, history and the private URL', async () => {
  const p = create()
  await click(p, 'open')
  assert.ok(Number.isInteger(view(p).displayId))
  const displayId = view(p).displayId,
    client = attach(p),
    a = 'x'.repeat(blockSize)
  const before = p.posted.length
  for (let i = 0; i < 3; i++) {
    if (i === 2) await p.advance(451)
    assert.equal((await packet(client, a, i * blockSize, blockSize * 3 + 1)).status, 200)
  }
  const updates = p.posted.slice(before)
  assert.equal(updates.length, 2)
  for (const { message } of updates) {
    assert.deepEqual(Object.keys(message), ['progress'])
    assert.equal(message.progress.displayId, displayId)
    for (const k of ['url', 'history', 'grant', 'networks'])
      assert.equal(k in message.progress, false)
  }
  assert.equal(updates[1].message.progress.offset, 3 * blockSize)
  assert.equal((await packet(client, 'z', 3 * blockSize, blockSize * 3 + 1, sha(a))).status, 200)
  assert.equal(view(p).saved, 'probe.bin')
  assert.equal(view(p).history.length, 1)
  await click(p, 'stop')
})
test('two tabs cannot interleave different files with an identical first block', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p),
    prefix = 'H'.repeat(blockSize),
    total = 2 * blockSize + 1
  const other = { ...writer, 'x-upload': 'b'.repeat(32) }
  const send = (body, i, lease) =>
    packet(client, body, i * blockSize, total, sha(prefix), undefined, 'same.bin', lease)
  const middle = 'A'.repeat(blockSize)
  assert.equal((await send(prefix, 0)).status, 200)
  assert.equal((await send(prefix, 0, other)).status, 423)
  assert.equal((await send('b', 2, other)).status, 423)
  assert.equal((await send(middle, 1)).status, 200)
  assert.equal((await send('B'.repeat(blockSize), 1, other)).status, 423)
  assert.equal((await send('a', 2)).status, 200)
  assert.equal(p.files.text({ setting: 'inbox', path: 'same.bin' }), prefix + middle + 'a')
  await click(p, 'stop')
})

async function delayedShare({ idle = true, step = 'probe' } = {}) {
  const config = { ...net }
  const p = create({ inbox: '/tmp/chosen', outgoing: '/tmp/preset.txt' }, config)
  await p.files.change({ setting: 'inbox', path: 'a.txt' }, 'AAA')
  await p.files.change({ setting: 'inbox', path: 'b.txt' }, 'BBB')
  await p.files.change({ setting: 'outgoing' }, 'preset')
  if (idle) await click(p, 'open')
  const old = idle ? attach(p) : null
  if (idle) assert.ok(Number.isInteger(view(p).displayId))
  await desktop(p, { action: 'listFiles' })
  const token = view(p).picker.token
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers()
  config[step] = () => {
    delete config[step]
    entered.resolve()
    return gate.promise
  }
  const first = desktop(p, { action: 'chooseFile', token, index: 0, sendId: 'first' })
  await entered.promise
  return {
    p,
    old,
    token,
    finish: async () => {
      gate.resolve()
      await first
    },
  }
}
test('cancel during discovery or listener check preserves the original receiving code', async () => {
  for (const step of ['beforeRoute', 'probe']) {
    const { p, old, finish } = await delayedShare({ step })
    const count = p.posted.length
    await desktop(p, { action: 'closeFiles', sendId: 'first' })
    await finish()
    assert.equal(
      p.posted.slice(count).some((x) => x.message.mode === 'down'),
      false,
    )
    assert.equal(JSON.parse((await old('/status')).body).download, false)
    assert.equal((await old('/file')).status, 404)
    assert.equal((await packet(old, 'ok', 0, 2)).status, 200)
    await click(p, 'stop')
    assert.equal(p.pendingTimers(), 0)
  }
})
test('cancelling a first share from the off state closes the provisional listener', async () => {
  const { p, finish } = await delayedShare({ idle: false })
  assert.equal(p.listening.size, 1)
  await desktop(p, { action: 'closeFiles', sendId: 'first' })
  await tick()
  assert.equal(p.listening.size, 0)
  await finish()
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('a new choice wins while the previous download is preparing', async () => {
  for (const action of ['chooseFile', 'picked', 'down']) {
    const { p, old, token, finish } = await delayedShare()
    const at = p.posted.length
    if (action !== 'chooseFile') await desktop(p, { action: 'closeFiles', sendId: 'first' })
    await desktop(p, {
      action,
      token,
      index: 1,
      sendId: 'second',
      id: 'second',
      name: 'other.txt',
      size: 3,
    })
    await finish()
    assert.equal(view(p).sendId, 'second')
    assert.equal(
      view(p).name,
      { chooseFile: 'b.txt', picked: 'other.txt', down: 'preset.txt' }[action],
    )
    assert.ok(p.posted.slice(at).every(({ message }) => message.sendId !== 'first'))
    assert.equal((await old('/status')).status, 404)
    const client = attach(p)
    const result = client('/file')
    await tick()
    await p.advance(3)
    if (action === 'picked') {
      const read = view(p)
      assert.equal(read.read, 'second')
      await desktop(p, { action: 'slice', token: read.token, data: btoa('new') })
    }
    assert.equal((await result).body, { chooseFile: 'BBB', picked: 'new', down: 'preset' }[action])
    await click(p, 'stop')
  }
})
test('foreign or stale cancellation cannot revoke another selection, stop still wins', async () => {
  const { p, finish } = await delayedShare()
  await desktop(p, { action: 'closeFiles', sendId: 'first' }, 'foreign')
  await desktop(p, { action: 'closeFiles', sendId: 'earlier' })
  await finish()
  assert.equal(view(p).sendId, 'first')
  await desktop(p, { action: 'closeFiles', sendId: 'first' }, 'foreign')
  assert.equal(p.listening.size, 1)
  await desktop(p, { action: 'closeFiles', sendId: 'first' })
  assert.equal(p.listening.size, 0)
  const next = await delayedShare()
  await click(next.p, 'stop')
  await next.finish()
  assert.equal(next.p.listening.size, 0)
  assert.equal(next.p.pendingTimers(), 0)
})
test('incoming bytes take priority over an unconfirmed download', async () => {
  const { p, old, finish } = await delayedShare()
  const raw = 'A'.repeat(blockSize)
  assert.equal((await packet(old, raw, 0, blockSize + 1)).status, 200)
  await finish()
  assert.equal(JSON.parse((await old('/status')).body).offset, blockSize)
  assert.equal((await packet(old, 'Z', blockSize, blockSize + 1, sha(raw))).status, 200)
  assert.equal(p.files.text({ setting: 'inbox', path: 'probe.bin' }), raw + 'Z')
  await click(p, 'stop')
})

test('replacing a preset at the same time and size invalidates both HEAD and ranged downloads', async () => {
  const p = create({ outgoing: '/tmp/a.txt' })
  const at = { setting: 'outgoing' }
  await p.files.change(at, 'first')
  await click(p, 'down')
  const client = attach(p)
  assert.equal((await client('/file', { method: 'HEAD' })).status, 200)
  await p.files.change(at, 'other')
  for (const options of [{ method: 'HEAD' }, { headers: { range: 'bytes=1-' } }, {}]) {
    const get = client('/file', options)
    await tick()
    await p.advance(2)
    assert.equal((await get).status, 409)
  }
  await click(p, 'stop')
})
test('changing the other grant leaves the existing share alone, revoking its grant ends it', async () => {
  for (const setting of ['outgoing', 'inbox']) {
    const p = create({ inbox: '/tmp/demo', outgoing: '/tmp/preset.txt' })
    await p.files.change({ setting: 'inbox', path: 'a.txt' }, 'inbox')
    await p.files.change({ setting: 'outgoing' }, 'preset')
    if (setting === 'inbox') {
      await desktop(p, { action: 'listFiles' })
      await desktop(p, { action: 'chooseFile', token: view(p).picker.token, index: 0 })
    } else await click(p, 'down')
    const client = attach(p)
    const other = setting === 'inbox' ? 'outgoing' : 'inbox'
    p.setSetting(other, '/tmp/new')
    await p.hook('settings.changed', { key: other })
    assert.equal((await client('/file', { method: 'HEAD' })).status, 200)
    p.setSetting(setting, '/tmp/replaced')
    await p.hook('settings.changed', { key: setting })
    assert.equal(p.listening.size, 0)
    assert.equal(p.pendingTimers(), 0)
  }
})
test('discard a directory response if closed before the listing resolves', async () => {
  const p = create()
  await p.files.change({ setting: 'inbox', path: 'a.txt' }, 'data')
  await click(p, 'open')
  const n = p.posted.length
  const list = desktop(p, { action: 'listFiles', listId: 1 })
  await desktop(p, { action: 'closeFiles' })
  await list
  assert.equal(p.posted.length, n)
  await desktop(p, { action: 'listFiles', listId: 2 })
  assert.equal(view(p).picker.listId, 2)
  assert.equal(view(p).picker.entries.length, 1)
  await click(p, 'stop')
})
test('a short upload completed during discovery keeps its receipt and confirmation link', async () => {
  const { p, old, finish } = await delayedShare()
  await packet(old, 'ok', 0, 2)
  await finish()
  assert.equal(view(p).saved, 'probe.bin')
  assert.equal(view(p).mode, 'up')
  assert.equal(JSON.parse((await old('/status')).body).done, true)
  assert.equal((await old('/file')).status, 404)
  assert.equal(p.files.text({ setting: 'inbox', path: 'probe.bin' }), 'ok')
  await p.advance(599999)
  assert.equal(JSON.parse((await old('/status')).body).done, true)
  await p.advance(1)
  assert.equal(p.listening.size, 0)
})
const nextFile = (c, revision, extra) =>
  c('/next', {
    method: 'POST',
    body: '1',
    headers: { ...writer, 'x-revision': String(revision), ...extra },
  })
test('one QR receives multiple files with independent receipts and a fresh idle deadline', async () => {
  const p = create()
  await click(p, 'open')
  const url = view(p).url,
    c = attach(p)
  const first = JSON.parse((await packet(c, 'bad', 0, 3, undefined, undefined, 'test.zip')).body)
  assert.match(first.warning, /结尾/)
  assert.equal(first.remaining, 600000)
  await p.advance(590000)
  const next = JSON.parse((await nextFile(c, first.revision)).body)
  assert.equal(next.done, false)
  assert.equal(next.offset, 0)
  assert.deepEqual(next.checks, [])
  assert.equal(view(p).url, url)
  assert.equal(view(p).followup, true)
  assert.equal(view(p).ended, 0)
  assert.equal(view(p).timing, null)
  assert.equal((await packet(c, 'old', 0, 3)).status, 423)
  const lease = { ...writer, 'x-revision': String(next.revision) }
  const second = JSON.parse(
    (await packet(c, 'new', 0, 3, undefined, undefined, 'note.txt', lease)).body,
  )
  assert.equal(second.saved, 'note.txt')
  assert.equal(second.warning, '')
  assert.equal(second.remaining, 600000)
  assert.equal(view(p).url, url)
  assert.equal(view(p).followup, false)
  assert.deepEqual(
    view(p).history.map((x) => x.name),
    ['note.txt', 'test.zip'],
  )
  assert.equal(p.files.text({ setting: 'inbox', path: 'test.zip' }), 'bad')
  assert.equal(p.files.text({ setting: 'inbox', path: 'note.txt' }), 'new')
  await p.advance(599999)
  const retry = await packet(c, 'new', 0, 3, undefined, undefined, 'note.txt', lease)
  assert.equal(JSON.parse(retry.body).remaining, 1)
  await p.advance(1)
  assert.equal(p.listening.size, 0)
  assert.equal(p.pendingTimers(), 0)
})
test('only the sending page can continue and delayed requests cannot reopen a receipt', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    stranger = { 'x-upload': 'd'.repeat(32) }
  await packet(c, 'one', 0, 3)
  assert.equal((await nextFile(c, 1, stranger)).status, 423)
  assert.equal((await nextFile(c, 0)).status, 423)
  assert.equal(JSON.parse((await c('/status')).body).remaining, 0)
  assert.equal(view(p).saved, 'probe.bin')
  const next = await nextFile(c, 1)
  assert.equal(next.status, 200)
  assert.equal((await nextFile(c, 1)).body, next.body)
  const lease = { ...writer, 'x-revision': '2' }
  assert.equal((await cancel(c, { ...lease, ...stranger })).status, 423)
  const bytes = 'x'.repeat(blockSize)
  await packet(c, bytes, 0, blockSize + 1, undefined, undefined, 'two.bin', lease)
  assert.equal((await nextFile(c, 1)).status, 423)
  assert.equal((await cancel(c)).status, 423)
  await p.advance(600001)
  assert.equal(JSON.parse((await c('/status')).body).offset, blockSize)
  await packet(c, 'z', blockSize, blockSize + 1, sha(bytes), undefined, 'two.bin', lease)
  assert.equal((await nextFile(c, 1)).status, 423)
  assert.equal(view(p).saved, 'two.bin')
  await click(p, 'up')
  assert.equal((await nextFile(c, 3)).status, 404)
  await click(p, 'stop')
})
test('continuing respects deduplication, numbered copies and directory changes', async () => {
  const p = create()
  await click(p, 'open')
  const c = attach(p),
    name = 'probe.bin'
  await packet(c, 'abc', 0, 3)
  const headers = { 'x-name': name, 'x-size': '3', 'x-file': sha('abc') }
  const next = JSON.parse((await nextFile(c, 1, headers)).body)
  assert.equal(next.candidate, true)
  const lease = { ...writer, 'x-revision': String(next.revision) }
  assert.deepEqual(await lookup(c, name, ['abc']).confirm(lease), { name })
  await packet(c, 'abc', 0, 3, undefined, undefined, name, lease)
  assert.equal(view(p).saved, 'probe (1).bin')
  await applySetup(p, 'Other')
  const third = JSON.parse((await nextFile(c, 3, headers)).body)
  assert.equal(third.candidate, undefined)
  await packet(c, 'abc', 0, 3, undefined, undefined, name, {
    ...writer,
    'x-revision': String(third.revision),
  })
  assert.equal(p.files.text({ setting: 'inbox', path: 'Other/probe.bin' }), 'abc')
  await click(p, 'stop')
  assert.equal(p.listening.size, 0)
})
test('invalid filenames and direction overrides cannot enter the picker or inbox', async () => {
  const p = create()
  await click(p, 'open')
  const client = attach(p)
  for (const name of ['a\\b', 'a\u202eb', 'a\u2066b']) {
    await desktop(p, { action: 'picked', name, id: 'test', size: 1, sendId: 'test' })
    assert.ok(view(p).picker.error)
    assert.equal(
      (await packet(client, 'x', 0, 1, undefined, undefined, encodeURIComponent(name))).status,
      400,
    )
  }
  await click(p, 'stop')
})

// Use a fresh receiving code with the same simulated disk and persistent history.
function lookup(client, name, blocks) {
  const hashes = blocks.map(sha)
  const headers = {
    'x-name': encodeURIComponent(name),
    'x-size': String(blocks.join('').length),
    'x-file': hashes[0],
  }
  return {
    candidate: async () => JSON.parse((await client('/resume', { headers })).body),
    confirm: async (overrides = {}) =>
      JSON.parse(
        (
          await client('/duplicate', {
            method: 'POST',
            body: '1',
            headers: {
              ...headers,
              'x-revision': '0',
              'x-digest': sha(hashes.join('')),
              ...overrides,
            },
          })
        ).body,
      ).duplicate,
  }
}
async function receiveAgain(p, name, blocks) {
  await click(p, 'up')
  const c = attach(p)
  const size = blocks.join('').length
  for (let i = 0; i < blocks.length; i++) {
    const r = await packet(
      c,
      blocks[i],
      i * blockSize,
      size,
      sha(blocks[0]),
      undefined,
      encodeURIComponent(name),
    )
    assert.equal(r.status, 200)
  }
  await click(p, 'up')
  return attach(p)
}
test('exact duplicate skips all parts, leaves history and QR intact, force saves a numbered copy', async () => {
  const p = create(),
    name = '文件 01.bin',
    parts = ['a'.repeat(blockSize), 'tail']
  const c = await receiveAgain(p, name, parts)
  const same = lookup(c, name, parts)
  const before = p.storage.get('history')
  assert.equal(before.length, 1)
  const candidate = await same.candidate()
  assert.equal(candidate.candidate, true)
  assert.equal(JSON.stringify(candidate).includes(sha(parts[0])), false)
  assert.equal('match' in view(p).history[0], false)
  assert.deepEqual(await same.confirm(), { name })
  assert.equal(JSON.parse((await c('/status')).body).offset, 0)
  assert.deepEqual(p.storage.get('history'), before)
  assert.equal(view(p).saved, '')
  assert.equal(
    (await packet(c, parts[0], 0, blockSize + 4, undefined, undefined, encodeURIComponent(name)))
      .status,
    200,
  )
  assert.equal(await same.confirm(), null)
  assert.equal(
    (
      await packet(
        c,
        'tail',
        blockSize,
        blockSize + 4,
        sha(parts[0]),
        undefined,
        encodeURIComponent(name),
      )
    ).status,
    200,
  )
  assert.equal(view(p).saved, '文件 01 (1).bin')
  assert.equal(view(p).history.length, 2)
  for (const path of [name, view(p).saved])
    assert.equal(p.files.text({ setting: 'inbox', path }), parts.join(''))
  await click(p, 'stop')
})
test('same name, size and first block but different tail cannot count as a duplicate', async () => {
  const p = create(),
    name = 'a.bin',
    a = 'a'.repeat(blockSize)
  const c = await receiveAgain(p, name, [a, 'b'])
  const other = lookup(c, name, [a, 'c'])
  assert.equal((await other.candidate()).candidate, true)
  assert.equal(await other.confirm(), null)
  assert.equal(await lookup(c, name, [a, 'b']).confirm({ 'x-revision': '1' }), null)
  for (const check of [
    lookup(c, 'b.bin', [a, 'b']),
    lookup(c, name, [a, 'bb']),
    lookup(c, name, ['z'.repeat(blockSize), 'b']),
  ]) {
    assert.equal((await check.candidate()).candidate, undefined)
    assert.equal(await check.confirm(), null)
  }
  await packet(c, a, 0, blockSize + 1, sha(a), undefined, name)
  await packet(c, 'c', blockSize, blockSize + 1, sha(a), undefined, name)
  assert.equal(view(p).saved, 'a (1).bin')
  await click(p, 'up')
  const next = attach(p)
  assert.equal((await lookup(next, name, [a, 'c']).confirm()).name, 'a (1).bin')
  assert.equal((await lookup(next, name, [a, 'b']).confirm()).name, name)
  await click(p, 'stop')
})
test('recheck the actual file, destination and cache after the phone has started hashing', async () => {
  for (const mode of ['replace', 'delete', 'clear', 'folder', 'legacy']) {
    const p = create(),
      name = 'same.txt',
      parts = ['first']
    const c = await receiveAgain(p, name, parts)
    const match = lookup(c, name, parts)
    assert.equal((await match.candidate()).candidate, true)
    if (mode === 'folder') await applySetup(p, 'other')
    else if (mode === 'clear') await click(p, 'clear')
    else if (mode === 'legacy')
      p.storage.set(
        'history',
        view(p).history.map((x) => ({ ...x, root: '/tmp/chosen' })),
      )
    else await p.files.change({ setting: 'inbox', path: name }, mode === 'delete' ? null : 'other')
    assert.equal(await match.confirm(), null, mode)
    assert.equal((await match.candidate()).candidate, undefined, mode)
    assert.equal((await packet(c, 'first', 0, 5, undefined, undefined, name)).status, 200)
    assert.equal(view(p).saved, ['folder', 'delete'].includes(mode) ? name : 'same (1).txt')
    await click(p, 'stop')
  }
})
test('ZIP warning survives duplicate detection and eviction removes the fingerprint', async () => {
  const p = create(),
    name = 'bad.zip',
    parts = ['PK-broken']
  const c = await receiveAgain(p, name, parts)
  assert.match((await lookup(c, name, parts).confirm()).warning, /结尾/)
  let next
  for (let i = 0; i < 15; i++) next = await receiveAgain(p, 'file' + i, ['a'])
  assert.equal(p.storage.get('history').length, 15)
  assert.equal(await lookup(next, name, parts).confirm(), null)
  assert.equal(p.files.text({ setting: 'inbox', path: name }), 'PK-broken')
  await click(p, 'stop')
})
