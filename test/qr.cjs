const fs = require('fs'),
  vm = require('vm'),
  assert = require('node:assert/strict')
const items = {},
  $ = (id) =>
    (items[id] ??= {
      value: '',
      hidden: true,
      classList: { toggle() {}, remove() {} },
      replaceChildren() {},
      add() {},
      removeAttribute() {},
      setAttribute() {},
    })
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
    postMessage() {},
  },
})
for (const file of ['qr.js', 'view.js'])
  vm.runInContext(fs.readFileSync('sh.kettu/ui/' + file, 'utf8'), ctx)
const url = 'http://192.168.8.123:51826/' + 'a'.repeat(32) + '/' + 'b'.repeat(32)
listener({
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
})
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
