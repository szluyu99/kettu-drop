const fs = require('fs'),
  vm = require('vm'),
  assert = require('node:assert/strict')
const items = {},
  $ = (id) =>
    (items[id] ??= {
      value: '',
      hidden: true,
      classList: { toggle() {}, remove() {}, add() {} },
      replaceChildren() {},
      add() {},
      removeAttribute() {},
      setAttribute() {},
    })
const posts = []
let listener
const ctx = vm.createContext({
  window: { addEventListener() {} },
  document: { documentElement: $('root'), getElementById: $, querySelector: $ },
  Option: class {},
  performance,
  clearTimeout,
  setTimeout,
  kettu: {
    theme: { mode: 'light' },
    onTheme() {},
    onMessage(f) {
      listener = f
    },
    postMessage(msg) {
      posts.push(msg)
    },
  },
})
for (const file of ['qr.js', 'view.js'])
  vm.runInContext(fs.readFileSync('sh.kettu/ui/' + file, 'utf8'), ctx)
const url = 'http://192.168.8.123:51826/' + 'a'.repeat(32) + '/' + 'b'.repeat(32)
const session = {
  displayId: 1,
  note: 'test',
  on: true,
  grant: '/tmp/chosen',
  folder: '/tmp/chosen',
  mode: 'up',
  reach: 'reachable',
  networks: [{ ip: '192.168.8.123', name: 'en0' }],
  ip: '192.168.8.123',
  url,
}
listener({ ...session })
assert.ok($('qr').src.startsWith('data:image/gif;base64,'))
if (process.argv[2])
  fs.writeFileSync(process.argv[2], Buffer.from($('qr').src.split(',')[1], 'base64'))

const update = (displayId, offset) =>
  listener({ progress: { displayId, offset, size: 100, note: '正在接收', name: 'test.bin' } })
update(1, 10)
assert.equal($('progress').value, 10)
assert.equal($('title').textContent, '正在接收')
update(1, 65)
update(2, 90)
assert.equal($('progress').value, 65)

assert.equal($('meter').hidden, false)
assert.equal($('percent').textContent, '65%')
assert.equal($('actions').hidden, true)
const count = posts.length
$('stop').onclick()
assert.equal(posts.length, count)
assert.equal($('stop-label').textContent, '确认中断传输？')
$('stop').onclick()
assert.equal(posts.at(-1).action, 'stop')
listener({ ...session, on: false, url: '' })
assert.equal($('stop-label').textContent, '关闭服务')
assert.equal($('meter').hidden, true)
assert.equal($('link').value, '')
listener({ ...session, displayId: 2, mode: 'down', name: 'archive.zip', size: 1610612736 })
assert.equal($('detail').textContent, 'archive.zip · 1.50 GiB')
assert.equal($('link-title').textContent, '查看下载链接')
listener({ ...session, displayId: 3, name: 'test.bin', size: 100, saved: 'test.bin' })
assert.equal($('qr').hidden, true)
assert.equal($('success').hidden, false)
assert.equal($('locate').hidden, true)
