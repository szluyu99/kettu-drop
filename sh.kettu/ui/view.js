const $ = (id) => document.getElementById(id)
const send = (action, ip) => kettu.postMessage(ip ? { action, ip } : { action })
const size = (n) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + ' GiB'
    : n < 1024
      ? Math.round(n) + ' B'
      : n < 104858
        ? (n / 1024).toFixed(1) + ' KiB'
        : (n / 1048576).toFixed(1) + ' MiB'
let current,
  confirming = false,
  reset,
  picked = null,
  pending = null,
  lastHistory = '',
  lastURL = ''
const theme = (t) => document.documentElement.classList.toggle('dark', t.mode === 'dark')
theme(kettu.theme)
kettu.onTheme(theme)
$('refresh').onclick = () => send('refresh')
$('start').onclick = $('up').onclick = () => send('up')
$('browse').onclick = () => send('folder')
$('locate').onclick = () => send('reveal', current.saved)
$('clear').onclick = () => send('clear')
$('configured').onclick = () => send('down')
$('down').onclick = () => $('picker').click()
$('picker').onchange = () => {
  const file = $('picker').files[0]
  $('picker').value = ''
  if (!file) return
  if (!file.size) {
    $('note').textContent = '请选择非空文件'
    return
  }
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  pending = { id, file }
  kettu.postMessage({ action: 'picked', name: file.name, size: file.size, id })
}
async function supply(request) {
  const { token, offset, length } = request
  let data = ''
  try {
    if (
      picked?.id !== request.read ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      length < 1 ||
      length > 524288
    )
      throw Error()
    const part = picked.file.slice(offset, offset + length)
    data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = reject
      reader.readAsDataURL(part)
    })
  } catch {}
  kettu.postMessage({ action: 'slice', token, data })
}
$('ip').onchange = () => send('select', $('ip').value)
$('link').onclick = (e) => e.target.select()
function resetStop() {
  clearTimeout(reset)
  confirming = false
  $('stop').classList.remove('confirm')
  $('stop-label').textContent = '关闭服务'
}
$('stop').onclick = () => {
  if (
    (current.reading || (current.mode === 'up' && current.size && !current.saved)) &&
    !confirming
  ) {
    confirming = true
    $('stop').classList.add('confirm')
    $('stop-label').textContent = '确认中断传输？'
    reset = setTimeout(resetStop, 4000)
    return
  }
  send('stop')
}
let manualSetup = false,
  applying = false,
  listedGrant = ''
function fillFolders(names) {
  const options = $('destinations')
  const before = options.value
  const entries = new Set(['Kettu Drop', current.subdir, ...names])
  options.replaceChildren()
  options.add(new Option('授权目录', ''))
  for (const name of entries) if (name) options.add(new Option(name, name))
  options.add(new Option('新建子文件夹…', '/new'))
  options.value = before
}
function syncDestination() {
  if (listedGrant === current.grant) return
  listedGrant = current.grant
  fillFolders([])
  $('destinations').value = current.subdir || ''
  $('child').hidden = true
  $('child').value = ''
  kettu.postMessage({ action: 'folders', grant: current.grant })
}
$('destinations').onchange = () => {
  $('child').hidden = $('destinations').value !== '/new'
  if (!$('child').hidden) $('child').focus()
}
function showSetup(m, active) {
  const missing = !m.grant && m.mode !== 'down'
  const blocked = m.reach === 'unreachable' && !active && !m.saved
  const required = missing || blocked || (!m.on && !!m.setupIssue)
  if (applying) {
    applying = false
    manualSetup = !!m.setupIssue
  }
  const shown = (required || manualSetup) && !active
  $('setup').hidden = !shown
  $('settings').hidden = shown || !!active
  $('settings').setAttribute('aria-expanded', String(shown))
  $('hero').hidden = shown
  $('service').hidden = shown && !m.on
  $('refresh').hidden = missing || (!shown && m.on && !!m.ip && m.networks.length <= 1)
  $('start').hidden = m.on || shown
  $('folder-row').hidden = shown || !m.grant
  $('recent').hidden = shown || !m.history?.length
  $('network').hidden = (!shown && m.networks.length <= 1 && !!m.ip) || missing
  if (!shown) {
    listedGrant = ''
    return
  }
  $('setup-title').textContent = missing ? '首次设置' : blocked ? '局域网未连通' : '收发设置'
  $('guide').textContent =
    missing || blocked
      ? 'Marketplace  ›  已安装  ›  Kettu Drop'
      : '授权管理 · Marketplace  ›  已安装  ›  Kettu Drop'
  $('folder-title').textContent = m.grant ? '收件目录' : '选择收件目录'
  $('grant-path').textContent = m.grant || '在插件详情中选择保存位置。'
  $('destination').hidden = !m.grant
  if (m.grant) syncDestination()
  $('folder-mark').textContent = m.grant ? '✓' : '1'
  $('folder-mark').classList.toggle('ok', !!m.grant)
  const reached = m.reach === 'reachable'
  $('lan-mark').textContent = reached ? '✓' : '2'
  $('lan-mark').classList.toggle('ok', reached)
  $('lan-title').textContent = reached ? '局域网访问' : '允许局域网访问'
  $('lan-help').textContent = reached
    ? '本机地址可连接'
    : blocked
      ? '检查插件详情中的「允许局域网访问」开关。'
      : !m.ip && m.grant
        ? '未检测到局域网地址，请检查网络连接。'
        : '在同一页开启此选项，手机与 Mac 需连接同一局域网。'
  $('apply').disabled = false
  $('apply').textContent = missing ? '已设置，重新检查' : m.on ? '保存并检查' : '保存并开启收件'
  $('send-only').hidden = !missing
  $('dismiss').hidden = required
  $('setup-error').textContent = m.setupIssue || ''
}
function toggleSetup(open) {
  if (!current) return
  manualSetup = open
  display({ ...current, setupIssue: '' })
}
$('settings').onclick = () => toggleSetup(true)
$('dismiss').onclick = () => toggleSetup(false)
$('send-only').onclick = () => $('picker').click()
$('apply').onclick = () => {
  const selected = $('destinations').value
  const subdir = selected === '/new' ? $('child').value.trim() : selected
  if (current.grant && selected === '/new' && !subdir) {
    $('setup-error').textContent = '请输入文件夹名称'
    $('child').focus()
    return
  }
  applying = true
  $('apply').disabled = true
  $('apply').textContent = '检查中…'
  kettu.postMessage({ action: 'apply', grant: current.grant, subdir: current.grant ? subdir : '' })
}
let page = null,
  chosen = -1
function fileAction(action, index) {
  $('files-info').textContent = '读取中…'
  $('files-send').disabled = true
  kettu.postMessage({ action, token: page?.token, index })
}
function closeFiles() {
  if ($('files-panel').hidden) return
  $('files-panel').hidden = true
  $('file-list').replaceChildren()
  $('hero').hidden = !$('setup').hidden
  page = null
  chosen = -1
  send('closeFiles')
}
$('direct').onclick = () => {
  $('files-panel').hidden = false
  $('hero').hidden = true
  $('files-path').textContent = current.folder
  $('files-parent').hidden = $('files-first').hidden = $('files-more').hidden = true
  fileAction('listFiles')
}
$('cancel-files').onclick = closeFiles
$('files-parent').onclick = () => fileAction('parent')
$('files-first').onclick = () => fileAction('listFiles')
$('files-more').onclick = () => fileAction('moreFiles')
$('files-send').onclick = () => {
  if (chosen >= 0) fileAction('chooseFile', chosen)
}
function displayFiles(m) {
  if ($('files-panel').hidden) return
  const list = $('file-list')
  list.replaceChildren()
  page = m
  chosen = -1
  $('files-send').disabled = true
  $('files-parent').hidden = !m.dir
  $('files-more').hidden = !m.next
  $('files-first').hidden = !m.paged && !m.error
  $('files-info').textContent = m.error || (m.entries.length ? '选择文件' : '暂无可发送文件')
  if (m.error) return
  $('files-path').textContent = current.grant + (m.dir ? '/' + m.dir : '')
  m.entries.forEach(({ name, kind, size: bytes }, index) => {
    const folder = kind === 'folder'
    const row = document.createElement('button')
    const title = document.createElement('span')
    const hint = document.createElement('span')
    title.textContent = name
    hint.textContent = folder ? '文件夹 ›' : size(bytes)
    row.append(title, hint)
    if (!folder) row.setAttribute('aria-pressed', 'false')
    row.onclick = () => {
      if (folder) return fileAction('chooseFile', index)
      if (chosen >= 0) list.children[chosen].setAttribute('aria-pressed', 'false')
      chosen = index
      row.setAttribute('aria-pressed', 'true')
      $('files-send').disabled = false
      $('files-info').textContent = name
    }
    list.append(row)
  })
  list.scrollTop = 0
}

function renderMeter(m, active) {
  const done = !!m.saved
  const progress = document.querySelector('progress')
  progress.hidden = !active
  $('meter').hidden = !active
  if (active) {
    progress.value = (100 * m.offset) / m.size
    $('percent').textContent = Math.floor(progress.value) + '%'
    $('amount').textContent = size(m.offset) + ' / ' + size(m.size)
  }
  const rate = m.start
    ? ((m.offset - (m.base || 0)) * 1000) / Math.max(1, (m.ended || Date.now()) - m.start)
    : 0
  $('speed').textContent = active
    ? rate > 0
      ? size(rate) +
        '/s · ' +
        (m.offset === m.size
          ? '正在确认'
          : '剩余约 ' + Math.ceil((m.size - m.offset) / rate) + ' 秒')
      : '可继续传输'
    : done && rate
      ? '平均 ' + size(rate) + '/s'
      : ''
}

function display(m) {
  if (m.progress) {
    const update = m.progress
    if (!current?.on || current.saved || current.displayId !== update.displayId) return
    if (current.mode === 'down' && !current.reading && update.start === current.start) return
    const active = current.mode === 'down' ? current.reading : current.size > 0
    Object.assign(current, update)
    if (active) return renderMeter(current, true)
    m = current
  }
  if (m.picker) {
    displayFiles(m.picker)
    return
  }
  if (m.folders) {
    if (listedGrant === m.grant && current?.grant === m.grant) fillFolders(m.folders)
    return
  }
  if (m.read) {
    supply(m)
    return
  }
  if (pending?.id && m.pickId === pending.id) {
    picked = pending
    pending = null
  }
  if (picked && m.pickId !== picked.id) picked = null
  if (!current || m.grant !== current.grant || m.subdir !== current.subdir) listedGrant = ''
  if ((m.mode === 'down' && current?.mode !== 'down') || (!m.on && current?.on)) manualSetup = false
  if (current && !current.grant && m.grant && !m.on && !m.setupIssue) manualSetup = true
  const resetFiles =
    current && (m.grant !== current.grant || m.url !== current.url || current.on !== m.on)
  current = m
  const done = !!m.saved,
    share = m.mode === 'down',
    active = share ? m.reading : !done && m.size > 0
  const live = m.on
  $('status').textContent =
    m.reach === 'unreachable' && !active && !done ? '等待局域网访问' : m.note
  $('light').classList.toggle('live', live && m.reach !== 'unreachable')
  $('expiry').textContent = live
    ? new Date(m.until).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' 自动关闭'
    : ''
  $('stop').hidden = !live
  showSetup(m, active)
  if (resetFiles || active || !$('setup').hidden) closeFiles()
  if (!$('files-panel').hidden) $('hero').hidden = true
  $('direct').hidden = !!active || !m.grant
  if (!active) resetStop()
  $('tag').textContent = share ? 'Mac → 手机' : '手机 → Mac'
  $('hero').classList.toggle('compact', done || !live || !m.url)
  $('hero').classList.toggle('busy', !!active)
  $('actions').hidden = !!active
  $('locate').hidden = !done || !m.history?.some((x) => x.name === m.saved)
  $('title').textContent = !live
    ? '服务已关闭'
    : done
      ? '收件完成'
      : active
        ? share
          ? '正在发送'
          : '正在接收'
        : share
          ? '扫码下载到手机'
          : '扫码传到 Mac'
  $('detail').textContent = m.name
    ? (m.saved || m.name) + (active ? '' : ' · ' + size(m.size))
    : live
      ? '手机与 Mac 需连接同一局域网'
      : '开启服务后生成收件码'
  renderMeter(m, active)
  $('rates').hidden = !m.speed || !!active || done
  if (m.speed)
    $('rates').textContent = [
      ['网络接收', m.speed.net],
      ['手机校验', m.speed.phone],
      ['Mac 校验', m.speed.mac],
      ['磁盘写入', m.speed.disk],
    ]
      .filter(([, rate]) => rate > 0)
      .map(([label, rate]) => label + '　' + size(rate) + '/s')
      .join('\n')
  if (done && m.timing) {
    $('rates').hidden = false
    $('rates').textContent =
      '每块平均 · 校验 ' +
      m.timing.hash.toFixed(1) +
      ' ms · 写入 ' +
      m.timing.write.toFixed(1) +
      ' ms'
  }
  $('note').textContent = done
    ? m.warning || m.zip || '分块校验通过'
    : share
      ? m.picked
        ? '保持页面打开 · 支持重复下载'
        : m.direct
          ? '目录直发 · 仅共享所选文件'
          : '仅共享所选文件'
      : active
        ? '分块校验 · 断点续传'
        : ''
  $('note').classList.toggle('warning', !!m.warning)
  $('down').hidden = !!active
  $('outbound').hidden = share
  $('browse').disabled = !m.folder
  $('configured').hidden = !!active || !m.outgoing
  $('configured').textContent = '发送 ' + (m.outgoing || '已指定文件')
  $('up').hidden = !live || active || (!done && !share)
  $('up').textContent = share ? '切换至收件' : '继续收件'
  $('ip').replaceChildren()
  for (const n of m.networks) $('ip').add(new Option(n.ip + ' · ' + n.name, n.ip))
  $('ip').value = m.ip
  $('mode').textContent = m.ip ? (m.networks.length > 1 ? '可切换' : '自动识别') : '请连接局域网'
  $('folder').title = m.folder || ''
  $('folder').textContent = m.folder || '请在插件详情中选择'

  $('link-title').textContent = share ? '查看下载链接' : '查看上传链接'
  const items = m.history || []
  const key = JSON.stringify(items)
  if (key !== lastHistory) {
    lastHistory = key
    renderHistory(items)
  }
  const show = !!m.url && !done
  $('qr').hidden = !show
  $('empty').hidden = show
  $('success').hidden = !done
  $('offline').hidden = done
  if (!show || m.url !== lastURL) document.querySelector('details').open = false
  document.querySelector('details').hidden = !show
  $('link').value = show ? m.url : ''
  if (show && lastURL !== m.url) {
    const q = qrcode(0, 'M')
    q.addData(m.url)
    q.make()
    $('qr').src = q.createDataURL(6, 24)
  }
  if (!show) $('qr').removeAttribute('src')
  lastURL = show ? m.url : ''
}
function renderHistory(items) {
  const history = $('history')
  history.replaceChildren()
  $('clear').hidden = items.length === 0
  if (!items.length) history.textContent = '暂无收件'
  for (const item of items) {
    const row = document.createElement('div'),
      info = document.createElement('div'),
      name = document.createElement('b'),
      meta = document.createElement('div'),
      button = document.createElement('button')
    row.className = 'row'
    meta.className = 'meta'
    name.textContent = item.name
    meta.textContent = [size(item.size), new Date(item.time).toLocaleString('zh-CN'), item.note]
      .filter(Boolean)
      .join(' · ')
    button.textContent = '在 Finder 显示'
    button.onclick = () => send('reveal', item.name)
    info.append(name, meta)
    row.append(info, button)
    history.append(row)
  }
}
window.addEventListener('pagehide', () => {
  if (!$('files-panel').hidden) send('closeFiles')
  if (picked) kettu.postMessage({ action: 'leave', id: picked.id })
})
kettu.onMessage(display)
send('open')
