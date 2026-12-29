const fs = require('fs'),
  vm = require('vm'),
  assert = require('node:assert/strict')
const items = {},
  $ = (id) =>
    (items[id] ??= {
      value: '',
      hidden: true,
      classList: { toggle() {}, remove() {}, add() {} },
      children: [],
      replaceChildren() {
        this.children = []
      },
      append(...children) {
        this.children.push(...children)
      },
      add() {},
      removeAttribute() {},
      setAttribute() {},
    })
const posts = []
let listener
const ctx = vm.createContext({
  window: { addEventListener() {} },
  crypto: require('node:crypto').webcrypto,
  document: {
    createElement: () => $(Symbol()),
    createElementNS: () => $(Symbol()),
    documentElement: $('root'),
    getElementById: $,
    querySelector: $,
  },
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
for (const file of ['qr.js', 'history.js', 'view.js'])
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
assert.ok(fs.readFileSync('sh.kettu/ui/index.html', 'utf8').includes('id="link-panel"'))
assert.equal($('app').hidden, true)
listener({ ...session })
assert.equal($('app').hidden, false)
assert.equal($('link-panel').hidden, false)
assert.equal($('link').value, url)
assert.equal($('link-title').textContent, '复制上传链接')
$('copy-link').onclick()
assert.equal(posts.at(-1).action, 'copyLink')
assert.equal(posts.at(-1).displayId, 1)
listener({ copied: true, displayId: 1 })
assert.equal($('link-title').textContent, '已复制')
let selected = false
$('link').select = () => (selected = true)
listener({ copied: false, displayId: 1 })
assert.equal(selected, true)
assert.equal($('link-title').textContent, '按 ⌘C 复制')
$('renew').onclick()
assert.equal(posts.at(-1).action, 'renewCode')
assert.equal($('renew').disabled, true)
const oldQR = $('qr').src
listener({ ...session, displayId: 2, url: url + 'c' })
assert.notEqual($('qr').src, oldQR)
assert.equal($('renew-title').textContent, '已刷新')
assert.equal($('link').value, url + 'c')
listener({ copied: true, displayId: 1 })
assert.equal($('link-title').textContent, '复制上传链接')
const exampleRows = [
  'image.jpg',
  'photos.zip',
  'file.pdf',
  'clip.mov',
  'sound.mp3',
  'list.csv',
  'draft.docx',
  'other.bin',
].map((name) => ({ name, size: 120, time: 1000 }))
listener({ ...session, history: exampleRows })
const tiles = $('history').children.map((row) => row.children[0])
assert.deepEqual(
  tiles.map((x) => x.className.split(' ')[1]),
  ['photo', 'archive', 'pdf', 'video', 'audio', 'sheet', 'doc', 'file'],
)
listener({ ...session, history: [...exampleRows, { name: 'extra.txt', size: 1, time: 2000 }] })
assert.equal($('history').children[0].children[0], tiles[0])
listener({ ...session, history: exampleRows, folder: '/other' })
assert.notEqual($('history').children[0].children[0], tiles[0])
listener({ ...session })
assert.equal($('history').children.length, 0)
assert.ok($('qr').src.startsWith('data:image/gif;base64,'))
if (process.argv[2])
  fs.writeFileSync(process.argv[2], Buffer.from($('qr').src.split(',')[1], 'base64'))

const update = (displayId, offset) =>
  listener({ progress: { displayId, offset, size: 100, note: '正在接收', name: 'test.bin' } })
update(1, 10)
assert.equal($('renew').disabled, true)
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
assert.equal($('link-title').textContent, '复制下载链接')
listener({ ...session, displayId: 3, name: 'test.bin', size: 100, saved: 'test.bin' })
assert.equal($('qr').hidden, true)
assert.equal($('success').hidden, false)
assert.equal($('locate').hidden, true)
assert.equal($('up').textContent, '更换收件码')
listener({ ...session, displayId: 4, followup: true })
assert.equal($('qr').hidden, true)
assert.equal($('up').hidden, false)
assert.equal($('title').textContent, '等待手机发送')
listener({ progress: { displayId: 4, followup: false, offset: 20, size: 100, name: 'next.txt' } })
assert.equal($('title').textContent, '正在接收')
assert.equal($('progress').value, 20)

// The same send panel must bind each choice to its original source.
listener({ ...session, outgoing: 'preset.txt' })
$('down').onclick()
assert.equal(posts.at(-1).action, 'listFiles')
assert.equal($('hero').hidden, true)
assert.equal($('files-panel').hidden, false)
const page = { token: 'page', dir: '', entries: [{ name: 'same.txt', kind: 'file', size: 10 }] }
listener({ picker: { ...page, listId: posts.at(-1).listId } })
$('file-list').children[0].onclick()
assert.equal(posts.at(-1).action, 'chooseFile')
assert.equal(posts.at(-1).index, 0)
assert.equal(posts.at(-1).token, 'page')
const cancelled = posts.at(-1).sendId
assert.ok(cancelled)
assert.equal($('choices').disabled, true)
assert.equal($('files-hint').textContent, '正在生成下载码…')
const requests = posts.length
$('file-list').children[0].onclick()
assert.equal(posts.length, requests)
$('cancel-files').onclick()
assert.equal(posts.at(-1).action, 'closeFiles')
assert.equal(posts.at(-1).sendId, cancelled)
assert.equal($('choices').disabled, false)
assert.equal($('hero').hidden, false)
$('down').onclick()
listener({ picker: { ...page, listId: posts.at(-1).listId } })
$('picker').files = [{ name: 'same.txt', size: 10 }]
$('picker').onchange()
assert.equal(posts.at(-1).action, 'picked')
assert.equal(posts.at(-1).name, 'same.txt')
const second = posts.at(-1).id
assert.equal($('files-panel').hidden, false)
listener({ ...session, displayId: 4, mode: 'down', sendId: cancelled, url: url + 'a' })
assert.equal($('files-panel').hidden, false)
listener({ picker: { sendId: cancelled, error: 'stale' } })
assert.equal($('choices').disabled, true)
listener({
  ...session,
  displayId: 5,
  mode: 'down',
  url: url + 'b',
  sendId: second,
  pickId: second,
  picked: true,
})
assert.equal($('files-panel').hidden, true)
assert.equal($('link').value, url + 'b')
assert.equal(posts.at(-1).sendId, undefined)
$('down').onclick()
$('configured').onclick()
assert.equal(posts.at(-1).action, 'down')
listener({ picker: { sendId: posts.at(-1).sendId, error: '文件不可用' } })
assert.equal($('choices').disabled, false)
assert.equal($('files-error').textContent, '文件不可用')
$('cancel-files').onclick()
let opened = 0
$('picker').click = () => opened++
listener({ ...session, on: false, grant: '', folder: '', url: '' })
$('send-only').onclick()
assert.equal(opened, 1)

// Old list and share messages must not replace the current picker or its QR.
listener({ ...session })
function cancelOnce() {
  $('down').onclick()
  const listId = posts.at(-1).listId
  listener({ picker: { ...page, listId: listId - 1 } })
  assert.equal($('file-list').children.length, 0)
  listener({ picker: { ...page, listId } })
  $('file-list').children[0].onclick()
  const id = posts.at(-1).sendId
  $('cancel-files').onclick()
  return id
}
const ids = [cancelOnce(), cancelOnce()]
for (const sendId of ids) {
  listener({ ...session, displayId: 7, mode: 'down', url: url + 'old', sendId })
  assert.equal($('link').value, url)
}
