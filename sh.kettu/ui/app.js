const bridge = /** @type {import('@kettuai/plugin-api').KettuPage} */ (
  /** @type {unknown} */ (kettu)
)
const $ = (id) => /** @type {any} */ (document.getElementById(id))
let current,
  confirming = false,
  reset,
  lastHistory = '',
  lastURL = ''
const send = (action, name) =>
  bridge.postMessage({
    action,
    ...(name ? { name } : {}),
    ...(current?.url ? { url: current.url } : {}),
  })
const size = (n) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + ' GiB'
    : n < 1024
      ? Math.round(n) + ' B'
      : n < 104858
        ? (n / 1024).toFixed(1) + ' KiB'
        : (n / 1048576).toFixed(1) + ' MiB'
const theme = (t) => document.documentElement.classList.toggle('dark', t.mode === 'dark')
theme(bridge.theme)
bridge.onTheme(theme)
$('link').onclick = (e) => e.target.select()
let linkTimer,
  renewing = false
function linkLabels(copy, renew) {
  clearTimeout(linkTimer)
  $('link-title').textContent = copy || (current.mode === 'down' ? '复制下载链接' : '复制上传链接')
  $('renew-title').textContent = renew || '刷新二维码'
  if (copy || renew) linkTimer = setTimeout(() => linkLabels(), 1800)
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

$('down').onclick = () => send('send')
$('change').onclick = () => send('destination')
$('refresh').onclick = () => send(current.url ? 'refresh' : 'receive')
$('ip').onchange = () =>
  bridge.postMessage({ action: 'select', url: current.url, ip: $('ip').value })
$('start').onclick = $('up').onclick = () => send('receive')
$('copy-link').onclick = () => send('copyLink')
$('renew').onclick = () => {
  renewing = $('renew').disabled = true
  send('renew')
}
$('locate').onclick = () => send('reveal', current.saved)
$('browse').onclick = () => send('folder')
$('clear').onclick = () => send('clear')
function render({ state: s, items = [], text = '' }) {
  const on = !!s.url,
    down = !!s.download,
    done = !!s.done
  const offline = on && s.offline && !done
  const active = on && (down ? s.reading : !done && s.size > 0)
  const m = (current = {
    ...s,
    ended: s.done ? (s.until - 600) * 1000 : 0,
    mode: down ? 'down' : 'up',
    saved: s.done,
  })
  if (!active) resetStop()
  $('hero').hidden = false
  $('error').hidden = !text
  $('error').textContent = text
  $('light').classList.toggle('live', on && !offline)
  $('status').textContent = !on
    ? '已关闭'
    : offline
      ? '等待局域网'
      : active
        ? down
          ? '正在发送'
          : '正在接收'
        : done
          ? '已保存到收件目录'
          : down
            ? '等待手机下载'
            : '等待扫码'
  $('expiry').textContent = !on
    ? ''
    : active && !down
      ? '闲置 2 小时后关闭'
      : new Date(s.until * 1000).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }) + (down ? ' 链接到期' : ' 自动关闭')
  $('stop').hidden = !on
  $('start').hidden = on
  $('change').disabled = !!active
  $('network').hidden = !on || (s.networks?.length || 0) < 2
  $('ip').disabled = !!active
  $('refresh').hidden = !!active || !(s.offline || (!on && /局域网|网络/.test(text)))
  $('hero').classList.toggle('compact', done || !on)
  $('hero').classList.toggle('busy', !!active)
  $('actions').hidden = !!active
  $('qr').hidden = $('link-panel').hidden = done || !on || !!offline
  $('empty').hidden = on && !done && !offline
  $('success').hidden = !done
  $('offline').hidden = on && !offline
  $('locate').hidden =
    !done || s.receivedFolder !== s.folder || !items.some((i) => i.name === s.done)
  $('up').hidden = !on || active || (!done && !down)
  $('up').textContent = down ? '切换至收件' : '更换收件码'
  $('outbound').hidden = down
  $('tag').textContent = down ? 'Mac → 手机' : '手机 → Mac'
  $('title').textContent = !on
    ? '服务已关闭'
    : offline
      ? '等待网络恢复'
      : active
        ? down
          ? '正在发送'
          : '正在接收'
        : done
          ? '收件完成'
          : down
            ? '扫码下载到手机'
            : '扫码传到 Mac'
  $('detail').textContent = !on
    ? '开启服务后生成收件码'
    : offline
      ? '连接局域网后自动更新二维码'
      : s.name
        ? (s.done || s.name) + (active ? '' : ' · ' + size(s.size))
        : '手机与 Mac 需连接同一局域网'
  $('note').textContent = done
    ? s.note || '分块校验通过 · 手机可继续发送'
    : offline
      ? active
        ? '已确认进度保留'
        : ''
      : s.moved
        ? active
          ? '地址已更新 · 请重新扫码续传'
          : '局域网地址已更新'
        : down
          ? '仅共享所选文件'
          : active
            ? '分块校验 · 断点续传'
            : ''
  $('note').classList.toggle('warning', !!s.note && s.note.includes('无法'))
  const timing = (done && s.timing) || ''
  if (!timing || $('times').textContent !== timing || s.url !== lastURL) $('timing').open = false
  $('timing').hidden = !timing
  $('times').textContent = timing
  $('folder').title = $('folder').textContent = s.folder || '下载 / Kettu Drop'
  $('ip').replaceChildren()
  for (const ip of s.networks || []) $('ip').add(new Option(ip, ip))
  if (on) $('ip').value = new URL(s.url).hostname
  $('renew').disabled = !!active
  if (s.url !== lastURL || done || renewing || !s.name) {
    $('link').value = done || !on ? '' : s.url
    $('link').setAttribute('aria-label', down ? '下载链接' : '上传链接')
    linkLabels(null, renewing && on && lastURL !== s.url ? '已刷新' : null)
    if (s.qr && !done) $('qr').src = 'data:image/png;base64,' + s.qr
    else $('qr').removeAttribute('src')
  }
  renewing = false
  lastURL = s.url
  $('folder-row').hidden = !s.folder
  $('recent').hidden = !items.length
  const key = JSON.stringify([s.folder, items])
  if (lastHistory !== key) {
    renderHistory(items, s.folder)
    lastHistory = key
  }
  renderMeter(m, active)
  $('rates').textContent =
    s.speed && !active && !done
      ? [
          ['网络接收', s.speed.net],
          ['手机校验', s.speed.phone],
          ['Mac 校验', s.speed.mac],
          ['磁盘写入', s.speed.disk],
        ]
          .filter(([, v]) => v > 0)
          .map(([k, v]) => k + '　' + size(v) + '/s')
          .join('\n')
      : ''
  $('app').hidden = false
  loadVisible()
}
bridge.onMessage((/** @type {any} */ m) => {
  if (m.thumbnail) return void receiveThumbnail(m)
  if (m.copied !== undefined) {
    if (current?.url !== m.url) return
    if (!m.copied) $('link').select()
    linkLabels(m.copied ? '已复制' : '按 ⌘C 复制', null)
  } else if (m.progress) {
    if (!current?.url || current.saved) return
    if (!current.start) current.start = Date.now()
    renderMeter({ ...current, offset: m.progress.sent }, true)
  } else if (m.state) render(m)
})
send('open')
