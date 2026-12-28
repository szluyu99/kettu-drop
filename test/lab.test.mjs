import { loadPlugin } from '@kettuai/plugin-api/testing'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
const writer = { 'x-upload': 'a'.repeat(32), 'x-base': '0', 'x-revision': '0' }
const sha = (b) => createHash('sha256').update(b).digest('base64')
const net = {
  default: 'en3',
  raw: 'lo0: flags=1<UP>\n inet 127.0.0.1 netmask f\nen0: flags=7<UP,BROADCAST>\n inet 192.168.1.14 netmask f\nen3: flags=7<UP,BROADCAST>\n inet 10.9.1.2 netmask f\nutun2: flags=7<UP>\n inet 10.2.3.4 netmask f\nen9: flags=7<UP>\n inet 192.168.0.10 netmask f\n status: inactive',
}
const create = (settings = { inbox: '/tmp/chosen' }, config = net) =>
  loadPlugin('.', {
    settings,
    processRun: async ({ command, args }) => {
      if (command === '/sbin/route') {
        await config.beforeRoute?.()
        return { stdout: 'interface: ' + config.default }
      }
      if (command === '/sbin/ifconfig') return { stdout: config.raw }
      if (command === '/usr/bin/nc') {
        config.probe?.(args)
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
test('repeated and suffix downloads, expired links, transfer limit', async () => {
  const p = create({ outgoing: '/tmp/selected' })
  await p.files.change({ setting: 'outgoing' }, 'abcdef')
  await click(p, 'down')
  const client = attach(p)
  for (const [range, expected] of [
    ['bytes=-2', 'ef'],
    ['bytes=2-', 'cdef'],
    ['bytes=1-2', 'bc'],
  ]) {
    const req = client('/file', { headers: { range } })
    await tick()
    await p.advance(3)
    assert.equal((await req).body, expected)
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
