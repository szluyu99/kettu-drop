import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPlugin } from '@kettuai/plugin-api/testing'
const click = (p, action, name) =>
  p.hook('ui.message', { view: 'drop', frame: 'f', message: { action, name } })
const last = (p) => JSON.parse(p.programs[0].input.trim().split('\n').at(-1))
test('open, receive split events, notification, reveal, clear', async () => {
  const p = loadPlugin('.')
  assert.equal((await p.hook('action.run', { action: 'open' })).open.view, 'drop')
  assert.equal(p.programs.length, 0)
  await click(p, 'open')
  assert.equal(last(p).action, 'receive')
  await p.programs[0].output('{"type":"rece')
  await p.programs[0].output('ived","size":30,"done":"a.zip","note":"ok"}\n')
  assert.equal(p.notices.length, 1)
  assert.equal(
    (await p.hook('view.data', { view: 'recent', locale: 'zh-CN' })).rows[0].title,
    'a.zip',
  )
  await click(p, 'reveal', 'a.zip')
  assert.equal(last(p).name, 'a.zip')
  await click(p, 'clear')
  assert.equal(p.posted.at(-1).message.items.length, 0)
})
test('only the fixed helper, no arbitrary commands or paths', async () => {
  const p = loadPlugin('.')
  await click(p, 'reveal', '../../private')
  await click(p, 'run')
  assert.equal(p.programs.length, 0)
  await click(p, 'send')
  assert.equal(last(p).action, 'send')
  assert.match(
    p.programs[0].options.command,
    /Applications\/KettuDrop.app\/Contents\/MacOS\/KettuDrop$/,
  )
  await click(p, 'stop')
  assert.equal(p.programs[0].inputEnded, true)
  await p.programs[0].exit(0)
  assert.equal(p.posted.at(-1).message.state.type, 'off')
})

test('timeout clears old QR, then a new helper starts', async () => {
  const p = loadPlugin('.')
  await click(p, 'open')
  await p.programs[0].output('{"type":"state","url":"temporary"}\n')
  assert.equal(p.posted.at(-1).message.state.url, 'temporary')
  await p.programs[0].exit(0)
  assert.equal(p.posted.at(-1).message.state.type, 'off')
  assert.equal(p.posted.at(-1).message.state.url, undefined)
  await click(p, 'receive')
  assert.equal(p.programs.length, 2)
  assert.equal(JSON.parse(p.programs[1].input).action, 'receive')
})
test('legacy install location comes from HOME, never from a page', async () => {
  const p = loadPlugin('.', {
    processRun: async ({ command }) =>
      command === '/bin/test' ? { exitCode: 1 } : { stdout: '/tmp/drop test\n' },
  })
  await click(p, 'open')
  assert.equal(
    p.programs[0].options.command,
    '/tmp/drop test/Applications/KettuDrop.app/Contents/MacOS/KettuDrop',
  )
  await p.programs[0].output('not-json\n{"type":"state","url":"live"}\n')
  assert.equal(p.posted.at(-1).message.state.url, 'live')
})

test(
  'macOS resolves an executable in the Applications directory',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { spawnSync } = await import('node:child_process')
    const p = loadPlugin('.', {
      processRun: async ({ command, args }) => {
        assert.ok(['/bin/test', '/usr/bin/printenv'].includes(command))
        const r = spawnSync(command, args, { encoding: 'utf8' })
        if (r.error) throw r.error
        return { exitCode: r.status, stdout: r.stdout }
      },
    })
    await click(p, 'open')
    const path = p.programs[0].options.command
    assert.ok(
      [
        '/Applications/KettuDrop.app/Contents/MacOS/KettuDrop',
        process.env.HOME + '/Applications/KettuDrop.app/Contents/MacOS/KettuDrop',
      ].includes(path),
    )
  },
)
test('in-flight progress is separate from a confirmed block', async () => {
  const p = loadPlugin('.')
  await click(p, 'open')
  const send = (data) => p.programs[0].output(JSON.stringify(data) + '\n')
  await send({ type: 'state', url: 'tmp', name: 'a', size: 100, offset: 0 })
  await send({ type: 'progress', sent: 60, size: 100, offset: 0 })
  assert.equal(p.posted.at(-1).message.progress.sent, 60)
  assert.equal(p.posted.at(-1).message.progress.offset, 0)
  assert.equal(p.notices.length, 0)
})
