const bridge = /** @type {import('@kettuai/plugin-api').KettuPage} */ (
  /** @type {unknown} */ (kettu)
)
const $ = (x) => /** @type {any} */ (document.querySelector(x))
const send = (action, name = undefined) => bridge.postMessage({ action, ...(name ? { name } : {}) })
const size = (n) =>
  n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
const text = (key, value) => ($(key).textContent = value)
let active = false,
  confirming = false,
  expires = 0,
  doneState = false,
  confirmTimer
const theme = (t) => document.documentElement.classList.toggle('dark', t.mode === 'dark')
theme(bridge.theme)
bridge.onTheme(theme)
function cancelConfirm() {
  clearTimeout(confirmTimer)
  confirming = false
  text('#stop', '关闭服务')
  $('#stop').classList.remove('confirm')
}
function updateClock() {
  if (!expires) return
  const seconds = Math.max(0, Math.ceil(expires - Date.now() / 1000))
  text(
    '#expiry',
    seconds === 0
      ? '正在关闭…'
      : doneState
        ? '等待手机确认 · ' + seconds + ' 秒后自动退出'
        : '剩余 ' +
          Math.ceil(seconds / 60) +
          ' 分钟 · ' +
          new Date(expires * 1000).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }) +
          ' 自动退出',
  )
}
let clockTimer
for (const key of ['start', 'send', 'receive', 'stop', 'folder', 'clear']) {
  $('#' + key).onclick = () => {
    if (key === 'stop' && active && !confirming) {
      confirming = true
      text('#stop', '确认关闭并放弃未完成的文件？')
      $('#stop').classList.add('confirm')
      confirmTimer = setTimeout(cancelConfirm, 4500)
      return
    }
    cancelConfirm()
    if (key === 'stop' || key === 'start') {
      $('#' + key).disabled = true
      text('#service', key === 'stop' ? '正在关闭…' : '正在开启…')
    }
    if (key === 'send') text('#note', '请在 Mac 上选择要发送的文件…')
    send(key === 'start' ? 'receive' : key)
  }
}
$('input').onclick = () => $('input').select()
let sampleTime = 0,
  sampleBytes = 0,
  rate = 0,
  idleTimer
function measure(bytes, total, reset = false) {
  const now = performance.now()
  $('progress').value = (100 * bytes) / total
  if (reset || !sampleTime || bytes < sampleBytes) {
    rate = 0
    sampleBytes = bytes
    sampleTime = now
    text('#speed', '正在测速…')
  } else if (now - sampleTime >= 450 && bytes > sampleBytes) {
    const instant = ((bytes - sampleBytes) * 1000) / (now - sampleTime)
    rate = rate ? 0.65 * rate + 0.35 * instant : instant
    sampleTime = now
    sampleBytes = bytes
    const sec = Math.ceil((total - bytes) / rate)
    const eta = sec < 60 ? sec + ' 秒' : Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒'
    text('#speed', size(rate) + '/s · 预计剩余 ' + eta)
  }
  clearTimeout(idleTimer)
  if (bytes === total) {
    text('#speed', '正在确认保存…')
    return
  }
  idleTimer = setTimeout(() => {
    if (active) {
      text('#speed', '等待手机继续发送…')
      sampleTime = 0
    }
  }, 5000)
}
bridge.onMessage((payload) => {
  if (payload && typeof payload === 'object' && 'progress' in payload) {
    const p = /** @type {any} */ (payload.progress)
    if (active) measure(p.sent, p.size)
    return
  }
  const wasActive = active
  const { state: s, items = [], text: err } = /** @type {any} */ (payload)
  const live = !!s.url,
    done = !!s.done,
    share = !!s.download
  active = live && !share && !done && !!s.name
  expires = live ? s.until : 0
  doneState = done
  if (!active) cancelConfirm()
  $('#light').classList.toggle('live', live)
  text(
    '#service',
    !live
      ? '服务已关闭'
      : done
        ? '服务已开启 · 收件完成'
        : active
          ? '服务已开启 · 正在接收'
          : share
            ? '服务已开启 · 正在分享'
            : '服务已开启 · 等待扫码',
  )
  text('#expiry', live ? '' : '没有监听端口，开启后生成新二维码')
  clearInterval(clockTimer)
  if (live) {
    updateClock()
    clockTimer = setInterval(updateClock, done ? 1000 : 10000)
  }
  $('#stop').hidden = !live
  $('#start').hidden = live
  $('#stop').disabled = $('#start').disabled = false
  text('#error', err || '')
  $('img').hidden = !live || done
  $('#empty').hidden = live && !done
  if (live && !done) $('img').src = 'data:image/png;base64,' + s.qr
  text('#empty', done ? '✓ 已收到' : '收发已关闭')
  text('#tag', !live ? '按需开启' : done ? '已保存至收件夹' : '局域网直传')
  text(
    '#title',
    !live
      ? '开启后扫码收件'
      : done
        ? '文件已收好'
        : share
          ? '扫码下载到手机'
          : active
            ? '正在接收'
            : '扫码发送到 Mac',
  )
  text(
    '#detail',
    !live
      ? '点击上方「开启服务」收件，也可以直接选择文件发到手机。'
      : s.name
        ? (s.done || s.name) + ' · ' + size(s.size)
        : '手机扫码后在浏览器里选择文件，无需安装应用。',
  )
  $('progress').hidden = !active
  $('#speed').hidden = !active
  if (active) measure(s.offset, s.size, !wasActive)
  else {
    clearTimeout(idleTimer)
    sampleTime = 0
  }
  text(
    '#note',
    active
      ? '已确认 ' + size(s.offset) + ' · 断线后选原文件继续'
      : done
        ? s.note || '分块校验通过'
        : share
          ? '仅分享这个文件，停止传输后链接失效。'
          : '单文件最大 8 GiB · 自动分块续传',
  )
  $('#receive').hidden = !live || (!share && !done)
  text('#receive', done ? '再收一份' : share ? '切换到收件' : '开启收件')
  $('#send').hidden = active
  $('#send').classList.toggle('primary', !$('#receive').hidden ? false : true)

  $('details').hidden = !live || done
  $('input').value = s.url || ''
  text('summary', share ? '查看下载链接' : '查看上传链接')
  const history = $('#history')
  history.replaceChildren()
  $('#clear').hidden = items.length === 0
  if (!items.length) history.textContent = '还没有收件。收到文件后，可从这里在 Finder 中定位。'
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
})
send('open')
