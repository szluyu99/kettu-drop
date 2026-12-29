// All icons are local. Only raster image receipts request file data.
/** @type {Array<[string,RegExp,string]>} */
const fileKinds = [
  [
    'photo',
    /^(jpe?g|png|gif|webp|avif|heic|heif|tiff?|svg|bmp)$/,
    'M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-5 5 6M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
  ],
  [
    'archive',
    /^(zip|7z|rar|tar|gz|bz2|xz|dmg)$/,
    'M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4',
  ],
  [
    'video',
    /^(mp4|mov|m4v|avi|mkv|webm)$/,
    'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 4.5v7l6-3.5z',
  ],
  [
    'audio',
    /^(mp3|m4a|flac|wav|ogg|aac|opus)$/,
    'M9 17V6l11-2v11M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  ],
  ['sheet', /^(xlsx?|csv|numbers|tsv)$/, 'M4 4h16v16H4zM4 10h16M4 15h16M10 10v10'],
  ['pdf', /^pdf$/, 'M5 3h9l5 5v13H5zM14 3v6h5M8 17c4-2 6-9 4-8s1 7 4 6-7-1-8 2Z'],
  ['doc', /^(docx?|pptx?|pages|key|txt|rtf|md|epub)$/, 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h5'],
]
function glyph(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const shape = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  shape.setAttribute('d', path)
  svg.append(shape)
  return svg
}

let tiles = new Map(),
  loading,
  serial = 0
const visible = new Set()
const observer =
  typeof IntersectionObserver === 'function' &&
  new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting && e.target.isConnected) visible.add(e.target)
      else visible.delete(e.target)
    }
    loadVisible()
  })
if (observer) document.addEventListener('visibilitychange', loadVisible)

function loadVisible() {
  if (
    loading ||
    !visible.size ||
    document.hidden ||
    current?.reading ||
    (current?.mode === 'up' && current.size && !current.saved)
  )
    return
  const tile = visible.values().next().value
  const id = ++serial
  loading = { tile, id, data: '', timer: 0 }
  loading.timer = setTimeout(() => receiveThumbnail({ thumbnail: id }), 12000)
  bridge.postMessage({ action: 'thumbnail', id, ...tile.receipt })
}

async function receiveThumbnail(m) {
  const job = loading
  if (!job || job.id !== m.thumbnail) return
  const { tile } = job
  if (m.data) job.data += m.data
  if (m.data && !m.last) return
  clearTimeout(job.timer)
  if (m.wait) {
    setTimeout(() => {
      loading = null
      loadVisible()
    }, 900)
    return
  }
  observer.unobserve(tile)
  visible.delete(tile)
  try {
    if (tile.isConnected && m.data) await showThumbnail(tile, job.data)
  } catch {} // Corrupt or unsupported images retain their file icon.
  loading = null
  loadVisible()
}

async function showThumbnail(tile, data) {
  const source = new Image()
  await new Promise((resolve, reject) => {
    source.onload = resolve
    source.onerror = reject
    source.src = 'data:image/' + tile.format + ';base64,' + data
  })
  if (!tile.isConnected || source.naturalWidth * source.naturalHeight > 50000000) return
  await source.decode()
  if (!tile.isConnected) return
  const scale = Math.min(1, 1024 / Math.max(source.naturalWidth, source.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
  const preview = canvas.toDataURL('image/webp', 0.9)
  // Retain only a small square canvas and an encoded preview, not full-size pixels.
  canvas.width = canvas.height = 96
  const side = Math.min(source.naturalWidth, source.naturalHeight)
  canvas
    .getContext('2d')
    .drawImage(
      source,
      (source.naturalWidth - side) / 2,
      (source.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      96,
      96,
    )
  const button = document.createElement('button')
  button.setAttribute('aria-label', '预览 ' + tile.receipt.name)
  button.append(canvas)
  button.onclick = () => {
    const dialog = $('preview')
    $('preview-name').textContent = tile.receipt.name
    $('preview-image').src = preview
    $('close-preview').onclick = () => dialog.close()
    dialog.onclick = (e) => {
      if (e.target === dialog) dialog.close()
    }
    dialog.onclose = () => {
      $('preview-image').removeAttribute('src')
      $('preview-name').textContent = ''
    }
    dialog.showModal()
  }
  tile.replaceChildren(button)
}

function fileTile(item, folder) {
  const ext = item.name.match(/\.([^.]+)$/)?.[1].toLowerCase() || ''
  const [kind, , path] = fileKinds.find(([, pattern]) => pattern.test(ext)) || [
    'file',
    null,
    'M5 3h9l5 5v13H5zM14 3v6h5',
  ]
  const tile = /** @type {any} */ (document.createElement('span'))
  tile.className = 'file-tile ' + kind
  tile.append(glyph(path))
  if (
    observer &&
    item.size > 0 &&
    item.size <= 12 * 1024 ** 2 &&
    /^(jpe?g|png|webp|gif|avif|heic|heif)$/.test(ext)
  ) {
    tile.receipt = { name: item.name, time: item.time, folder }
    tile.format = 'jpeg'
    observer.observe(tile)
  }
  return tile
}
function renderHistory(items, folder) {
  const history = $('history'),
    next = new Map()
  history.replaceChildren()
  $('clear').hidden = items.length === 0
  for (const item of items) {
    const row = document.createElement('div'),
      info = document.createElement('div'),
      name = document.createElement('b'),
      meta = document.createElement('div'),
      button = document.createElement('button')
    row.className = 'row'
    meta.className = 'meta'
    name.textContent = name.title = item.name
    meta.textContent = [size(item.size), new Date(item.time).toLocaleString('zh-CN'), item.note]
      .filter(Boolean)
      .join(' · ')
    button.className = 'reveal'
    button.title = '在 Finder 显示'
    button.setAttribute('aria-label', '在 Finder 显示 ' + item.name)
    button.append(
      glyph('M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18'),
      button.title,
    )
    button.onclick = () => send('reveal', item.name)
    const key = JSON.stringify([folder, item.name, item.time, item.size])
    const tile = tiles.get(key) || fileTile(item, folder)
    next.set(key, tile)
    info.append(name, meta)
    row.append(tile, info, button)
    history.append(row)
  }
  for (const [key, tile] of tiles)
    if (!next.has(key)) {
      if (observer) observer.unobserve(tile)
      visible.delete(tile)
      if ($('preview').open && $('preview-name').textContent === tile.receipt?.name)
        $('preview').close()
    }
  tiles = next
}
