// @ts-check
/// <reference types="@kettuai/plugin-api" />
/** @typedef {{name:string,size:number,note:string,time:number,folder?:string,original?:string,stamp?:string}} Item */
/** @typedef {{type:string,name?:string,done?:string,size?:number,note?:string,text?:string,folder?:string,url?:string,stamp?:string,revision?:number}} EventData */
/** @typedef {{ action:string,name?:string,ip?:string,id?:number,time?:number,url?:string }} Command */
/** @type {EventData} */
let state = { type: 'off' }
let lastError = ''
let chinese = true
let running = false
/** @param {string} zh @param {string} en */
const label = (zh, en) => (chinese ? zh : en)
/** @returns {Promise<Item[]>} */
async function history() {
  const items = await kettu.call('storage.get', 'recent')
  return Array.isArray(items) ? items : []
}
/** @param {unknown} payload */
const post = (payload) => kettu.call('ui.postMessage', payload, { view: 'drop' })
async function draw(text = '') {
  const items = (await history()).filter((x) => !x.folder || x.folder === state.folder)
  await post({ state, items, text })
}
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
  if (m.type === 'close') {
    await kettu.call('native.stop')
    return
  }
  if (m.type === 'progress') {
    if (state.type === 'state' && !state.done) await post({ progress: m })
    return
  }
  if (m.type === 'thumbnail') return post(m)
  if (m.type === 'error') {
    lastError = m.text || ''
    return draw(lastError)
  }
  if (!['state', 'off', 'received'].includes(m.type)) return
  lastError = ''
  state = m
  if (m.type === 'received' && m.done) {
    const previous = await history()
    const item = {
      name: m.done,
      original: m.name || m.done,
      folder: m.folder || '',
      stamp: m.stamp || '',
      size: m.size || 0,
      time: Date.now(),
      note: m.note || '分块校验通过',
    }
    await kettu.call('storage.set', 'recent', [item, ...previous].slice(0, 15))
    await kettu
      .call('system.notify', {
        title: label('Kettu Drop · 文件已保存', 'Kettu Drop · File saved'),
        body: m.done + '\n' + (m.note || m.folder || 'Downloads / Kettu Drop'),
      })
      .catch(() => null)
    await kettu.call('views.refresh', { view: 'recent' })
  }
  await draw()
}
kettu.on('native.message', ({ message }) => onState(message))
kettu.on('native.exited', async ({ outcome }) => {
  running = false
  state = { type: 'off', folder: state.folder }
  const error =
    outcome === 'stopped'
      ? lastError
      : label(
          '收发程序已退出，请在插件详情中重新启动。',
          'The helper exited. Restart it from the plugin page.',
        )
  lastError = ''
  await draw(error)
})
/** @param {Command} m */
async function command(m) {
  const { action, name } = m
  try {
    if (action === 'clear') {
      const keep = (await history()).filter((x) => x.folder && x.folder !== state.folder)
      await kettu.call('storage.set', 'recent', keep)
      if (state.url) await kettu.call('native.send', { action })
      await kettu.call('views.refresh', { view: 'recent' })
      return draw()
    }
    if (action === 'copyLink') {
      const url = state.url
      if (!url || url !== m.url || state.done) return draw()
      const copied = await kettu.call('system.clipboard.write', url).then(
        () => true,
        () => false,
      )
      if (url === state.url) await post({ copied, url })
      return
    }
    if (action === 'stop') {
      if (!running) return
      lastError = ''
      // Let the helper close the socket and remove any partial file before exiting.
      await kettu.call('native.send', { action }).catch(() => kettu.call('native.stop'))
      return
    }
    if (action === 'thumbnail' || action === 'reveal') {
      const item = (await history()).find(
        (x) =>
          x.name === name &&
          (!x.folder || x.folder === state.folder) &&
          (action === 'reveal' || m.time === x.time),
      )
      if (action === 'thumbnail') {
        if (!state.url || !item || !Number.isSafeInteger(m.id)) return post({ thumbnail: m.id })
        return kettu.call('native.send', { action, name, id: m.id, items: [item] })
      }
      if (!item) return
    }
    if (
      ![
        'open',
        'receive',
        'send',
        'destination',
        'folder',
        'reveal',
        'renew',
        'select',
        'refresh',
      ].includes(action)
    )
      return
    const op = action === 'open' ? (state.url ? 'status' : 'receive') : action
    const control = ['renew', 'select', 'refresh'].includes(op)
    if (control && (!state.url || m.url !== state.url)) return draw()
    const data = control
      ? { url: state.url, ...(op === 'select' ? { ip: m.ip } : {}) }
      : op === 'reveal'
        ? { name }
        : op === 'receive'
          ? { items: await history() }
          : {}
    await kettu.call('native.start')
    running = true
    await kettu.call('native.send', { action: op, ...data })
  } catch (e) {
    await draw(
      e instanceof Error ? e.message : label('启动失败，请重试', 'Failed to start. Please retry.'),
    )
  }
}
kettu.on('action.run', async ({ action }) => {
  if (action === 'stop') {
    await command({ action })
    return
  }
  if (action === 'open') {
    await command({ action })
    return { open: { view: 'drop' } }
  }
})
kettu.on('ui.message', async ({ view, message, locale }) => {
  if (view !== 'drop' || !message || typeof message !== 'object' || !('action' in message)) return
  chinese = (locale || 'zh-CN').startsWith('zh')
  await command(/** @type {Command} */ (message))
})
