const fs = require('node:fs')
const read = (file) => fs.readFileSync(file, 'utf8')
const phone = read('phone.html').replace(
  '<!-- digest -->',
  () =>
    '<script id="hash-code">\n' +
    read('vendor/sha256.js') +
    '\n' +
    read('hash-worker.js') +
    '\n</script>\n<script>\n' +
    read('resume.js') +
    '\n</script>',
)
// QuickJS runs one entry. Keep source modules readable in the generated file.
const modules = [
  'src/network.js',
  'src/files.js',
  'src/download.js',
  'src/upload.js',
  'src/speed.js',
  'src/session.js',
  'controller.js',
]
const script =
  modules.map((file) => '// ' + file + '\n' + read(file)).join('\n') +
  '\nconst phone=' +
  JSON.stringify(phone) +
  '\n'
const entry = 'sh.kettu/main.js'
if (process.argv.includes('--check')) {
  if (read(entry) !== script) throw Error('Run npm run build to refresh the bundled entry.')
} else {
  fs.writeFileSync(entry, script)
}
