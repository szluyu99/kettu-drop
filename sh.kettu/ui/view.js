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
$('configured').onclick = () => prepare({ action: 'down' })
$('choose-mac').onclick = () => $('picker').click()
$('picker').onchange = () => {
  const file = $('picker').files[0]
  $('picker').value = ''
  if (!file) return
  if (!file.size) {
    const notice = !$('files-panel').hidden
      ? 'files-error'
      : $('setup').hidden
        ? 'note'
        : 'setup-error'
    $(notice).textContent = '请选择非空文件'
    return
  }
  prepare({ action: 'picked', name: file.name, size: file.size }, file)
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
let linkTimer,
  renewing = false
function linkLabels(copy, renew) {
  clearTimeout(linkTimer)
  $('link-title').textContent = copy || (current.mode === 'down' ? '复制下载链接' : '复制上传链接')
  $('renew-title').textContent = renew || '刷新二维码'
  if (copy || renew) linkTimer = setTimeout(() => linkLabels(), 1800)
}
$('copy-link').onclick = () => {
  kettu.postMessage({ action: 'copyLink', displayId: current.displayId })
}
$('renew').onclick = () => {
  if ($('renew').disabled) return
  renewing = $('renew').disabled = true
  kettu.postMessage({ action: 'renewCode', displayId: current.displayId })
}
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
$('send-only').onclick = openFiles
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
// A system File has no trusted path. Never substitute a similarly named inbox file.
// Distinguish old selections from this view without storing every cancelled ID.
const sender = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-') + ':'
let page = null,
  sequence = 0,
  listId = 0
const hint = $('files-hint').textContent
function setPending(selection) {
  pending = selection
  $('choices').disabled = !!selection
  $('files-hint').textContent = selection ? '正在生成下载码…' : hint
}
function prepare(message, file) {
  if (pending) return
  const id = sender + ++sequence
  $('files-panel').hidden = false
  $('hero').hidden = true
  $('files-error').textContent = ''
  setPending({ id, file })
  kettu.postMessage({ ...message, sendId: id, ...(file ? { id } : {}) })
}
function fileAction(action, index) {
  if (pending) return
  if (action === 'chooseFile' && page?.entries[index]?.kind === 'file')
    return prepare({ action, token: page.token, index })
  $('files-info').textContent = '读取中…'
  $('file-list').replaceChildren()
  $('files-parent').hidden = $('files-first').hidden = $('files-more').hidden = true
  kettu.postMessage({ action, token: page?.token, index, listId: ++listId })
}
function closeFiles() {
  if ($('files-panel').hidden) return
  $('files-panel').hidden = true
  $('file-list').replaceChildren()
  $('hero').hidden = !$('setup').hidden
  kettu.postMessage({ action: 'closeFiles', token: page?.token, sendId: pending?.id })
  setPending(null)
  page = null
}
function openFiles() {
  $('inbox-files').hidden = !current.grant
  if (!current.grant && !current.outgoing) return $('picker').click()
  $('files-panel').hidden = false
  $('hero').hidden = true
  $('files-error').textContent = ''
  if (current.grant) {
    $('files-path').textContent = current.folder
    fileAction('listFiles')
  }
}
$('down').onclick = openFiles
$('cancel-files').onclick = closeFiles
$('files-parent').onclick = () => fileAction('parent')
$('files-first').onclick = () => fileAction('listFiles')
$('files-more').onclick = () => fileAction('moreFiles')
function displayFiles(m) {
  if ($('files-panel').hidden) return
  if (m.sendId) {
    if (m.sendId !== pending?.id) return
    setPending(null)
    $('files-error').textContent = m.error
    if (current.grant) fileAction('listFiles')
    return
  }
  if (m.listId !== listId) return
  const list = $('file-list')
  list.replaceChildren()
  page = m
  $('files-parent').hidden = !m.dir
  $('files-more').hidden = !m.next
  $('files-first').hidden = !m.paged && !m.error
  $('files-info').textContent = m.error || (m.entries.length ? '' : '此目录暂无可发送的文件')
  if (m.error) return
  $('files-path').textContent = current.grant + (m.dir ? '/' + m.dir : '')
  m.entries.forEach(({ name, kind, size: bytes }, index) => {
    const row = document.createElement('button')
    const title = document.createElement('span')
    const hint = document.createElement('span')
    title.textContent = name
    hint.textContent = kind === 'folder' ? '文件夹 ›' : size(bytes)
    row.append(title, hint)
    row.onclick = () => fileAction('chooseFile', index)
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
  const rate = m.start ? (m.offset * 1000) / Math.max(1, (m.ended || Date.now()) - m.start) : 0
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
  if (typeof m.copied === 'boolean') {
    if (current?.displayId === m.displayId && lastURL) {
      if (!m.copied) $('link').select()
      linkLabels(m.copied ? '已复制' : '按 ⌘C 复制')
    }
    return
  }
  if (m.thumbnail) return receiveThumbnail(m)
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
  if (m.sendId?.startsWith(sender) && m.sendId !== pending?.id && m.sendId !== current?.sendId)
    return
  if (pending && m.sendId === pending.id) {
    if (m.pickId === pending.id) picked = pending
    setPending(null)
  }
  if (picked && m.pickId !== picked.id) picked = null
  if (!current || m.grant !== current.grant || m.subdir !== current.subdir) listedGrant = ''
  if ((m.mode === 'down' && current?.mode !== 'down') || (!m.on && current?.on)) manualSetup = false
  if (current && !current.grant && m.grant && !m.on && !m.setupIssue) manualSetup = true
  const resetFiles =
    current &&
    (m.grant !== current.grant ||
      m.displayId !== current.displayId ||
      current.on !== m.on ||
      current.saved !== m.saved)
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
      }) + (share ? ' 链接到期' : ' 自动关闭')
    : ''
  $('stop').hidden = !live
  showSetup(m, active)
  if (resetFiles || active || !$('setup').hidden) closeFiles()
  if (!$('files-panel').hidden) $('hero').hidden = true
  if (!active) resetStop()
  $('tag').textContent = share ? 'Mac → 手机' : '手机 → Mac'
  $('hero').classList.toggle('compact', done || m.followup || !live || !m.url)
  $('hero').classList.toggle('busy', !!active)
  $('actions').hidden = !!active
  $('locate').hidden = !done || !m.history?.some((x) => x.name === m.saved)
  $('title').textContent = !live
    ? '服务已关闭'
    : m.followup
      ? '等待手机发送'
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
      ? m.followup
        ? '可在原页面继续选择文件'
        : '手机与 Mac 需连接同一局域网'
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
    ? m.warning || m.zip || '分块校验通过 · 手机可继续发送'
    : share
      ? m.picked
        ? '保持页面打开 · 支持重复下载'
        : '仅共享所选文件'
      : active
        ? '分块校验 · 断点续传'
        : ''
  $('note').classList.toggle('warning', !!m.warning)
  $('down').hidden = !!active
  $('outbound').hidden = share
  $('browse').disabled = !m.folder
  $('configured').hidden = !!active || !m.outgoing
  $('configured').textContent = m.outgoing ? '预设文件 · ' + m.outgoing : ''
  $('up').hidden = !live || active || (!done && !share && !m.followup)
  $('up').textContent = share ? '切换至收件' : '更换收件码'
  $('ip').replaceChildren()
  for (const n of m.networks) $('ip').add(new Option(n.ip + ' · ' + n.name, n.ip))
  $('ip').value = m.ip
  $('mode').textContent = m.ip ? (m.networks.length > 1 ? '可切换' : '自动识别') : '请连接局域网'
  $('folder').title = m.folder || ''
  $('folder').textContent = m.folder || '请在插件详情中选择'

  const items = m.history || []
  const key = JSON.stringify([m.folder, items])
  if (key !== lastHistory) {
    lastHistory = key
    renderHistory(items, m.folder)
  }
  const show = !!m.url && !done && !m.followup
  $('qr').hidden = !show
  $('empty').hidden = show
  $('success').hidden = !done && !m.followup
  $('offline').hidden = done || m.followup
  $('link-panel').hidden = !show
  $('renew').disabled = !!active
  if (!show || m.url !== lastURL || renewing) {
    $('link').value = show ? m.url : ''
    $('link').setAttribute('aria-label', share ? '下载链接' : '上传链接')
    linkLabels(null, renewing && show && m.url !== lastURL ? '已刷新' : null)
  }
  renewing = false
  if (show && lastURL !== m.url) {
    const q = qrcode(0, 'M')
    q.addData(m.url)
    q.make()
    $('qr').src = q.createDataURL(6, 24)
  }
  if (!show) $('qr').removeAttribute('src')
  lastURL = show ? m.url : ''
  $('app').hidden = false
  loadVisible()
}
window.addEventListener('pagehide', () => {
  closeFiles()
  if (picked) kettu.postMessage({ action: 'leave', id: picked.id })
})
kettu.onMessage(display)
send('open')
