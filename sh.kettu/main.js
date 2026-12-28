// @ts-check
/// <reference types="@kettuai/plugin-api" />
/** @typedef {{name:string,size:number,note:string,time:number}} Item */
/** @typedef {{type:string,done?:string,size?:number,note?:string,text?:string}} EventData */
/** @type {EventData} */
let state = { type: 'off' }
/** @returns {Promise<Item[]>} */
async function history() {
  const items = await kettu.call('storage.get', 'recent')
  return Array.isArray(items) ? items : []
}
async function draw(text = '') {
  await kettu.call('ui.postMessage', { state, items: await history(), text }, { view: 'drop' })
}
// The Finder installer uses /Applications. Keep the per-user location for upgrades.
const executable = '/Applications/KettuDrop.app/Contents/MacOS/KettuDrop'
async function launch() {
  const system = await kettu.call('process.run', {
    command: '/bin/test',
    args: ['-x', executable],
  })
  let command = executable
  if (system.exitCode !== 0) {
    const home = await kettu.call('process.run', { command: '/usr/bin/printenv', args: ['HOME'] })
    const root = home.stdout.trim()
    if (home.exitCode !== 0 || !root.startsWith('/') || /[\r\n]/.test(root))
      throw Error('找不到用户目录，请将 KettuDrop.app 放入应用程序。')
    command = root + executable
  }
  try {
    return await kettu.call('process.start', { command, args: [] })
  } catch {
    throw Error('无法启动 KettuDrop.app。请确认已安装到应用程序目录，并查看 macOS 的启动提示。')
  }
}
/** @type {Promise<{id:string,pid:number}>|null} */
let starting = null
let current = '',
  buffer = '',
  lastError = ''
async function start() {
  if (!starting) starting = launch()
  try {
    current = (await starting).id
    return current
  } catch (e) {
    starting = null
    throw e
  }
}
async function connect() {
  const id = await start()
  await kettu.call('process.write', {
    id,
    text: JSON.stringify({ action: state.type === 'off' ? 'receive' : 'status' }) + '\n',
  })
}
kettu.on('action.run', () => ({ open: { view: 'drop' } }))
kettu.on('view.data', async ({ locale }) => ({
  rows: (await history()).map((x, i) => ({ id: String(i), title: x.name })),
  empty: {
    title: locale.startsWith('zh')
      ? '请在 Mac 的 Kettu Drop 页面扫码传送'
      : 'Open Kettu Drop on your Mac to transfer files',
  },
}))
/** @param {unknown} message */
async function onState(message) {
  if (!message || typeof message !== 'object' || !('type' in message)) return
  const m = /** @type {EventData} */ (message)
  if (m.type === 'progress') {
    if (state.type === 'state' && !state.done)
      await kettu.call('ui.postMessage', { progress: m }, { view: 'drop' })
    return
  }
  if (m.type === 'error') {
    lastError = m.text || ''
    return draw(lastError)
  }
  lastError = ''
  if (!['state', 'off', 'received'].includes(m.type)) return
  state = m
  if (m.type === 'received' && m.done) {
    const previous = await history()
    const item = { name: m.done, size: m.size || 0, time: Date.now(), note: m.note || '' }
    await kettu.call('storage.set', 'recent', [item, ...previous].slice(0, 15))
    await kettu
      .call('system.notify', {
        title: 'Kettu Drop · 文件已保存',
        body: m.done + '\n' + (m.note || '下载 / Kettu Drop'),
      })
      .catch(() => null)
    await kettu.call('views.refresh', { view: 'recent' })
  }
  await draw()
}
kettu.on('process.output', async ({ id, stream, text }) => {
  if (current !== id || stream !== 'stdout') return
  const lines = (buffer + text).split('\n')
  buffer = lines.pop() || ''
  for (const line of lines) {
    if (current !== id) break
    if (!line) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    await onState(event)
  }
})
kettu.on('process.exit', async ({ id, exitCode }) => {
  if (current !== id) return
  current = ''
  starting = null
  buffer = ''
  state = { type: 'off' }
  await draw(exitCode === 0 ? lastError : '收发程序已结束，请重新开启')
  lastError = ''
})
kettu.on('ui.message', async ({ view, message }) => {
  if (view !== 'drop' || !message || typeof message !== 'object' || !('action' in message)) return
  const { action, name } = /** @type {{action:string,name?:string}} */ (message)
  if (action === 'clear') {
    await kettu.call('storage.set', 'recent', [])
    await kettu.call('views.refresh', { view: 'recent' })
    await draw()
    return
  }
  if (!['open', 'receive', 'send', 'stop', 'folder', 'reveal'].includes(action)) return
  if (action === 'reveal' && !(await history()).some((x) => x.name === name)) return
  try {
    if (action === 'stop') {
      lastError = ''
      if (current)
        await kettu.call('process.write', { id: current, text: '{"action":"stop"}\n', end: true })
      else await draw()
      return
    }
    if (action === 'open') return await connect()
    const id = await start()
    const command = action === 'reveal' ? { action, name } : { action }
    await kettu.call('process.write', { id, text: JSON.stringify(command) + '\n' })
  } catch (e) {
    await draw(e instanceof Error ? e.message : '启动失败，请重试')
  }
})
