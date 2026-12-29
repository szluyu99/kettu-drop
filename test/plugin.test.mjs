import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPlugin } from '@kettuai/plugin-api/testing'
const click = (p, action, name) =>
  p.hook('ui.message', { view: 'drop', frame: 'f', locale: 'zh-CN', message: { action, name } })
test('on demand, one native helper, notification and history', async () => {
  const p = loadPlugin('.')
  assert.equal((await p.hook('action.run', { action: 'open' })).open.view, 'drop')
  assert.equal(p.native.starts, 1)
  assert.equal(p.native.sent.at(-1).action, 'receive')
  await p.native.say({ type: 'state', url: 'example', offset: 0 })
  await click(p, 'open')
  assert.equal(p.native.sent.at(-1).action, 'status')
  assert.equal(p.native.starts, 1)
  await p.native.say({ type: 'progress', offset: 0, sent: 23, size: 30 })
  assert.equal(p.posted.at(-1).message.progress.sent, 23)
  assert.equal(p.notices.length, 0)
  await p.native.say({ type: 'received', done: 'a.zip', size: 30 })
  assert.equal(p.notices.length, 1)
  assert.equal(
    (await p.hook('view.data', { view: 'recent', locale: 'zh-CN' })).rows[0].title,
    'a.zip',
  )
  await click(p, 'reveal', 'a.zip')
  assert.equal(p.native.sent.at(-1).name, 'a.zip')
  await click(p, 'clear')
  assert.deepEqual(p.posted.at(-1).message.items, [])
})
test('ignore unknown commands and names outside history', async () => {
  const p = loadPlugin('.')
  await click(p, 'reveal', '../private')
  await click(p, 'run')
  await click(p, 'direct')
  assert.equal(p.native.starts, 0)
  await click(p, 'send', '../private')
  assert.deepEqual(p.native.sent.at(-1), { action: 'send' })
  await click(p, 'stop')
  assert.equal(p.native.sent.at(-1).action, 'stop')
  await p.native.say({ type: 'close' })
  assert.equal(p.native.running, false)
  assert.equal(p.programs.length, 0)
})
test('idle close requests are handled as intentional stops', async () => {
  const p = loadPlugin('.')
  for (let i = 0; i < 4; i++) {
    await click(p, 'open')
    await p.native.say({ type: 'state', url: 'temporary' })
    await p.native.say({ type: 'close' })
    assert.equal(p.native.running, false)
    assert.equal(p.posted.at(-1).message.state.type, 'off')
    assert.equal(p.posted.at(-1).message.state.url, undefined)
  }
  assert.equal(p.native.starts, 4)
})
test('copy only the current native URL, preview only known items and ignore stale controls', async () => {
  const p = loadPlugin('.')
  await click(p, 'open')
  await p.native.say({ type: 'state', url: 'http://host/current', folder: '/tmp/inbox' })
  const post = (message) => p.hook('ui.message', { view: 'drop', frame: 'f', message })
  await post({ action: 'copyLink', url: 'old' })
  assert.notEqual(p.clipboard(), 'old')
  await post({ action: 'copyLink', url: 'http://host/current' })
  assert.equal(p.clipboard(), 'http://host/current')
  const n = p.native.sent.length
  await post({ action: 'thumbnail', name: 'outside', id: 9 })
  await post({ action: 'renew', url: 'old' })
  assert.equal(p.native.sent.length, n)
  await post({ action: 'renew', url: 'http://host/current' })
  assert.equal(p.native.sent.at(-1).action, 'renew')
  await click(p, 'stop')
})

test('stop is harmless before starting and after the helper exits', async () => {
  const p = loadPlugin('.')
  await p.hook('action.run', { action: 'stop' })
  assert.equal(p.native.starts, 0)
  assert.equal(p.native.sent.length, 0)
  await click(p, 'open')
  await p.native.say({ type: 'close' })
  const n = p.native.sent.length
  await click(p, 'stop')
  assert.equal(p.native.sent.length, n)
})
