// A short local append benchmark. Never write to the actual transfer or its history.
async function measureDisk(s, data) {
  const test = {
    grant: s.grant,
    subdir: s.subdir,
    tmp: '.drop-speed-' + (await kettu.call('random.bytes', 16)) + '.part',
  }
  let start
  try {
    // Include warm-up writes on the same file to measure sustained append throughput.
    const rounds = Math.ceil(8388608 / chunk)
    for (let i = 0; i < rounds * 2; i++) {
      if (i === rounds) start = Date.now()
      if (live !== s) throw Error('已关闭')
      const w = await kettu.call('files.write', {
        ...target(test.tmp, test),
        base64: data,
        mode: i ? 'append' : 'create',
        ...(i ? { version: test.version } : {}),
      })
      test.version = w.version
      if (w.size !== (i + 1) * chunk) throw Error('写入失败')
    }
    return Math.round((1000 * rounds * chunk) / Math.max(1, Date.now() - start))
  } finally {
    if (test.version && test.grant === (await kettu.call('settings.get', 'inbox'))) {
      // files.delete uses Trash. Empty our own scratch file before moving it there.
      try {
        const clean = await kettu.call('files.write', {
          ...target(test.tmp, test),
          mode: 'replace',
          version: test.version,
          text: '',
        })
        test.version = clean.version
      } finally {
        await removeTemp(test)
      }
    }
  }
}
// Measure calls over the same payload and the same bridge as uploads. These
// independent rates have overlapping work and cannot be added together.
async function measureMac(s, data) {
  const since = Date.now()
  for (let i = 0; i < 8; i++) {
    if (s !== live) throw Error('已关闭')
    await kettu.call('crypto.sha256', { data, encoding: 'base64' })
  }
  const mac = Math.round((8000 * chunk) / Math.max(1, Date.now() - since))
  return { mac, disk: await measureDisk(s, data) }
}
async function probe(s, r, path) {
  if (s.size || s.source || s.testing) return reply('正在收发，请稍后测速', 409)
  if (Number(r.headers['content-length']) !== chunk) return reply('测速数据长度无效', 400)
  const data = await readBody(r)
  if (decodedLength(data) !== chunk) return reply('测速数据不完整', 422)
  if (path === '/probe') return reply({ bytes: chunk })
  const net = Number(r.headers['x-rate'])
  const phone = Number(r.headers['x-phone-rate'] || 0)
  if (
    !Number.isSafeInteger(net) ||
    net <= 0 ||
    net > 1e11 ||
    !Number.isSafeInteger(phone) ||
    phone < 0 ||
    phone > 1e11
  )
    return reply('测速结果无效', 400)
  if (s.size || s.testing || s.verifying || live !== s || Date.now() < (s.nextProbe || 0))
    return reply('请稍后重试', 409)
  s.nextProbe = Date.now() + 3000
  s.testing = measureMac(s, data)
  try {
    const { mac, disk } = await s.testing
    s.speed = { net, phone, mac, disk }
    await refresh()
    return reply(s.speed)
  } finally {
    s.testing = null
  }
}
