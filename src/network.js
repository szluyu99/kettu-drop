// Kettu exposes no LAN preference. Test only our own listener on the Mac's
// selected private interface. No request, filename or secret is sent.
async function checkLocalAddress(s) {
  const ip = currentIP()
  if (!s || s.reading || (s.size && !s.source)) return
  const revision = (s.checkId = (s.checkId || 0) + 1)
  let result = 'unknown'
  if (
    ip &&
    privateAddress(ip) &&
    networks.some((n) => n.ip === ip) &&
    Number.isInteger(s.port) &&
    s.port >= 1024 &&
    s.port <= 65535
  ) {
    try {
      const test = await kettu.call('process.run', {
        command: '/usr/bin/nc',
        args: ['-n', '-z', '-G', '1', ip, String(s.port)],
        timeoutMs: 1800,
      })
      if (!test.timedOut && test.exitCode === 0) result = 'reachable'
      else if (!test.timedOut && test.exitCode === 1) result = 'unreachable'
    } catch {}
  }
  if (s.checkId === revision && currentIP() === ip) s.reach = result
}

function privateAddress(ip) {
  const numbers = ip.split('.')
  if (numbers.length !== 4 || numbers.some((n) => !/^\d{1,3}$/.test(n) || Number(n) > 255))
    return false
  const [a, b] = numbers.map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}
async function discover(ticket = generation) {
  const [route, list] = await Promise.all([
    kettu
      .call('process.run', {
        command: '/sbin/route',
        args: ['-n', 'get', 'default'],
        timeoutMs: 2500,
      })
      .catch(() => null),
    kettu.call('process.run', { command: '/sbin/ifconfig', args: ['-a'], timeoutMs: 3000 }),
  ])
  if (ticket !== generation) return
  if (list.exitCode !== 0 || list.timedOut) throw Error('地址查询失败，请重新检测')
  const preferred = route?.stdout.match(/interface:\s*(en\d+)\b/)?.[1]
  const found = []
  for (const group of list.stdout.split(/\n(?=\S)/)) {
    const name = group.match(/^(en\d+):/)?.[1]
    if (!name || /status:\s*inactive/.test(group) || !/<[^>]*\bUP\b/.test(group)) continue
    for (const line of group.split('\n')) {
      const ip = line.match(/^\s*inet\s+([0-9.]+)\s/)?.[1]
      if (ip && privateAddress(ip) && !found.some((x) => x.ip === ip)) found.push({ name, ip })
    }
  }
  const score = (x) => (x.name === preferred ? 0 : x.name === 'en0' ? 1 : 2)
  networks = found.sort((a, b) => score(a) - score(b))
  if (!found.some((x) => x.ip === selected)) selected = ''
}
const currentIP = () => selected || networks[0]?.ip || ''
function link() {
  const ip = currentIP()
  if (!live || !ip || live.reach === 'unreachable' || Date.now() >= live.until) return ''
  return live.url.replace('127.0.0.1', ip)
}
