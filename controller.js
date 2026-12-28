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

async function command(action, ip, pick) {
  if (action === 'stop') {
    await stop()
    await refresh()
    return
  }
  const ticket = generation
  if (transition) {
    if (action === 'apply') await refresh()
    return
  }
  transition = true
  if (['apply', 'open', 'up'].includes(action)) setupIssue = ''
  try {
    if (action === 'apply') {
      configuring = true
      await applySetup(pick)
    } else if (action === 'folder') await finder()
    else if (action === 'reveal' && typeof ip === 'string') await finder(ip)
    else if (action === 'clear') {
      const { root } = await locationSettings()
      await kettu.call(
        'storage.set',
        'history',
        (await history()).filter((item) => item.root !== root),
      )
    } else if (action === 'picked' || action === 'direct') await begin('down', pick)
    else if ((action === 'open' && !live) || action === 'up' || action === 'down')
      await begin(action === 'down' ? 'down' : 'up')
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
    if (action === 'direct')
      await kettu.call(
        'ui.postMessage',
        { picker: { error: e.message || '无法发送文件' } },
        { frame: pick.frame },
      )
    else if (action === 'apply') setupIssue = e.message || '检查失败，请重试'
    else note = e.message || '无法启动，请检查插件权限'
  } finally {
    configuring = false
    transition = false
  }
  await refresh()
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
  if (key === 'inbox') listing = null
  if (
    (key === 'outgoing' && (!live?.source || live.source.at || live.source.frame)) ||
    (key === 'inbox' && live?.source && !live.source.at)
  )
    return refresh()
  await stop()
  await refresh()
})
kettu.on('ui.message', async ({ view, message, frame }) => {
  if (
    view === 'lab' &&
    frame &&
    ['listFiles', 'chooseFile', 'parent', 'moreFiles', 'closeFiles'].includes(message?.action)
  )
    return directAction(frame, message)
  if (view === 'lab' && message?.action === 'folders' && frame) {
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
  if (view === 'lab' && message?.action === 'leave') {
    if (live?.source?.frame === frame && frame && message.id === live.source.id) {
      await stop()
      await refresh()
    }
    return
  }
  if (view === 'lab' && message?.action === 'slice') {
    if (live?.slice && live.source.frame === frame && message.token === live.slice.token)
      live.slice.finish(message.data)
    return
  }
  if (
    view !== 'lab' ||
    !message ||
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
  if (!path && r.method === 'GET')
    return {
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' },
      body: phone,
    }
  if ((path === '/status' || path === '/resume') && r.method === 'GET')
    return reply({
      name: s.name,
      offset: s.offset,
      size: s.size,
      revision: s.revision,
      ...(path === '/resume' && !s.saved && !s.source ? { checks: s.checks, key: s.key } : {}),
      warning: s.warning || s.zip,
      speed: s.speed,
      chunk,
      limit,
      done: !!s.saved,
      timing: s.saved ? timing(s) : undefined,
      saved: s.saved || '',
      download: !!s.source,
    })
  if (path === '/file' && (r.method === 'GET' || r.method === 'HEAD') && s.source)
    return serveFile(s, r)
  if (r.method !== 'POST' || s.source) return reply('无效请求', 404)
  if (configuring) return reply('正在应用设置，请重试', 503)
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
