// macOS commands are limited to network discovery, our listener check and requested Finder actions.
// Upload bodies below 900,000 Base64 characters arrive inline. Above that,
// the listener splits them into <=512 KiB reads, which have independent padding.
const chunk = 656 * 1024,
  streamChunk = 512 * 1024,
  limit = 8 * 1024 ** 3

const reply = (body, status = 200) => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// A cancelled selection must release the UI immediately, even while its network
// probe is pending. Only the selecting frame can supersede it.
function cancelSelection(frame, id) {
  if (!transition?.sharing || transition.frame !== frame || (id && id !== transition.id)) return
  generation++
  transition = null
  discardListener()
}

async function command(action, ip, pick) {
  // Reopening a healthy session can reuse its QR. Network polling stays active.
  if (action === 'open' && live?.reach === 'reachable' && currentIP()) return refresh()
  if (action === 'stop') {
    await stop()
    await refresh()
    return
  }
  const sharing = ['picked', 'direct', 'down'].includes(action)
  const task = { action, sharing, frame: pick?.frame, id: pick?.sendId }
  if (sharing && transition?.sharing && transition.frame === task.frame) {
    if (task.id && task.id === transition.id) return
    cancelSelection(task.frame)
  }
  const ticket = generation
  if (transition) {
    if (sharing && task.frame) return pickerError(task, '请稍后重试')
    if (action === 'apply') await refresh()
    return
  }
  transition = task
  if (['apply', 'open', 'up'].includes(action)) setupIssue = ''
  try {
    if (action === 'apply') await applySetup(pick)
    else if (action === 'folder') await finder()
    else if (action === 'reveal' && typeof ip === 'string') await finder(ip)
    else if (action === 'clear') {
      const { root } = await locationSettings()
      await kettu.call(
        'storage.set',
        'history',
        (await history()).filter((item) => item.root !== root),
      )
      previewEpoch++
    } else if (sharing) await begin('down', action === 'down' ? undefined : pick, ticket, task)
    else if ((action === 'open' && !live) || action === 'up') await begin('up')
    else if (action === 'refresh' || action === 'open') {
      if (action === 'refresh') selected = ''
      await discover()
      await checkLocalAddress(live)
    } else if (action === 'select' && networks.some((n) => n.ip === ip)) {
      selected = ip
      await checkLocalAddress(live)
    }
  } catch (e) {
    if (ticket !== generation) return
    if (sharing && task.frame && (task.id || action === 'direct'))
      return pickerError(task, e.message || '无法发送文件')
    if (action === 'apply') setupIssue = e.message || '检查失败，请重试'
    else note = e.message || '无法启动，请检查插件权限'
  } finally {
    if (transition === task) transition = null
  }
  if (ticket === generation) await refresh()
}
kettu.on('action.run', async ({ action }) => {
  await command(action)
  if (action === 'open') return { open: { view: 'lab' } }
})
kettu.on('view.data', () => ({
  rows: [
    {
      id: 'status',
      title:
        (live?.reach === 'unreachable' ? '请检查局域网访问' : note) +
        ' · ' +
        (currentIP() || '未连接'),
    },
    ...(link() ? [{ id: 'lan', title: link() }] : []),
    ...(live?.reach === 'reachable' ? [{ id: 'local', title: '本机地址可连接' }] : []),
  ],
}))
kettu.on('settings.changed', async ({ key } = {}) => {
  setupIssue = ''
  const task = transition
  if (task?.sharing) cancelSelection(task.frame)
  if (key === 'inbox') listing = null
  const activeSetting = live?.source ? live.source.at?.setting : 'inbox'
  if (!['inbox', 'outgoing'].includes(key) || key === activeSetting) await stop()
  if (task?.sharing && task.frame && task.id) await pickerError(task, '设置已变化，请重新选择')
  await refresh()
})
kettu.on('ui.message', async ({ view, message, frame }) => {
  if (view !== 'lab' || !message) return
  if (frame && message.action === 'renewCode') return renewCode(message.displayId)
  if (frame && message.action === 'copyLink') {
    const url = link()
    // Only write the current link, never text supplied by a page.
    if (!url || live.saved || live.followup || message.displayId !== live.displayId)
      return refresh()
    const copied = await kettu.call('system.clipboard.write', url).then(
      () => true,
      () => false,
    )
    if (url === link())
      await kettu.call('ui.postMessage', { copied, displayId: message.displayId }, { frame })
    return
  }
  if (frame && message.action === 'thumbnail') return thumbnail(frame, message)
  if (
    frame &&
    ['listFiles', 'chooseFile', 'parent', 'moreFiles', 'closeFiles'].includes(message.action)
  )
    return directAction(frame, message)
  if (message.action === 'folders' && frame) {
    // Only list immediate folders while the settings panel is open.
    const grant = await kettu.call('settings.get', 'inbox')
    if (!grant || grant !== message.grant) return
    const list = await kettu.call('files.list', { setting: 'inbox', limit: 1000 }).catch(() => null)
    const folders = (list?.entries || [])
      .filter((x) => x.kind === 'folder' && !x.link && validChild(x.path))
      .map((x) => x.path)
    if (grant === (await kettu.call('settings.get', 'inbox')))
      await kettu.call('ui.postMessage', { folders, grant }, { frame })
    return
  }
  if (message.action === 'leave') {
    if (live?.source?.frame === frame && frame && message.id === live.source.id) {
      await stop()
      await refresh()
    }
    return
  }
  if (message.action === 'slice') {
    if (live?.slice && live.source.frame === frame && message.token === live.slice.token)
      live.slice.finish(message.data)
    return
  }
  if (
    ![
      'open',
      'apply',
      'refresh',
      'select',
      'up',
      'down',
      'stop',
      'picked',
      'folder',
      'reveal',
      'clear',
    ].includes(message.action)
  )
    return
  await command(message.action, message.ip, {
    frame,
    sendId: message.sendId,
    grant: message.grant,
    subdir: message.subdir,
    id: message.id,
    name: message.name,
    size: message.size,
  })
})

kettu.on('network.request', async (r) => {
  const s = live
  if (!s || Date.now() >= s.until || !r.path.startsWith(s.path)) return reply('链接已失效', 404)
  const path = r.path.slice(s.path.length)
  if (s.cancelling) return reply('正在取消发送，请稍后重试', 409)
  if (!path && r.method === 'GET')
    return {
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' },
      body: phone,
    }
  const next = path === '/next' && r.method === 'POST' && !s.source
  if (s.followup && r.headers['x-upload'] !== s.followup && path !== '/status')
    return reply('请在原页面继续发送', 423)
  if (next) {
    const error = await nextUpload(s, r.headers)
    if (error) return error
  }
  if (next || ((path === '/status' || path === '/resume') && r.method === 'GET')) {
    const resume = path !== '/status' && !s.saved && !s.source
    const candidate = resume && (await duplicate(s, r.headers))
    if (s !== live) return reply('链接已失效', 410)
    return reply({
      candidate: candidate || undefined,
      name: s.name,
      offset: s.offset,
      size: s.size,
      revision: s.revision,
      ...(resume ? { checks: s.checks, key: s.key } : {}),
      speed: s.speed,
      chunk,
      limit,
      ...(s.saved ? receipt(s, r.headers['x-upload']) : { done: false, saved: '' }),
      download: !!s.source,
    })
  }
  if (path === '/file' && (r.method === 'GET' || r.method === 'HEAD') && s.source)
    return serveFile(s, r)
  if (r.method !== 'POST' || s.source) return reply('无效请求', 404)
  if (transition?.action === 'apply') return reply('正在应用设置，请重试', 503)
  if (path === '/cancel') return cancelUpload(s, r.headers)
  if (path === '/duplicate') {
    const match = await duplicate(s, r.headers, true)
    if (match && s === live && s.followup) {
      expire(s, continueMs)
      await refresh().catch(() => {})
    }
    return reply({ duplicate: match, remaining: match && s.followup ? continueMs : undefined })
  }
  try {
    if (path === '/probe' || path === '/disk') return await probe(s, r, path)
    if (path !== '/part') return reply('无效请求', 404)
    if (
      s.writer &&
      r.headers['x-upload'] !== s.writer.id &&
      Number(r.headers['x-revision']) !== s.revision
    )
      return reply('此收件码已有上传任务', 423)
    if (s.testing || s.verifying >= 4) return reply('请稍后重试', 503)
    s.verifying = (s.verifying || 0) + 1
    try {
      return await receive(s, r)
    } finally {
      s.verifying--
    }
  } catch {
    return reply('请检查收件目录权限和磁盘空间', 507)
  }
})
