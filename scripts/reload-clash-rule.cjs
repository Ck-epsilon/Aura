const net = require('node:net')
const pipe = '\\\\.\\pipe\\verge-mihomo-production-3537272001931b2166b9705c556873d3e35db99a52574fb2da97c0e23ab55996'
const path = 'C:\\Users\\cxk\\AppData\\Roaming\\io.github.clash-verge-rev.clash-verge-rev\\clash-verge.yaml'
function dechunk(raw) {
  if (!/^[0-9a-f]+\r\n/i.test(raw)) return raw
  let out = ''
  let rest = raw
  while (true) {
    const nl = rest.indexOf('\r\n')
    if (nl < 0) break
    const size = parseInt(rest.slice(0, nl), 16)
    if (!Number.isFinite(size) || size <= 0) break
    out += rest.slice(nl + 2, nl + 2 + size)
    rest = rest.slice(nl + 2 + size + 2)
  }
  return out
}
function request(method, url, body) {
  return new Promise((resolve) => {
    const socket = net.connect({ path: pipe })
    let buffer = ''
    socket.setTimeout(8000)
    socket.on('connect', () => {
      const payload = body === undefined ? '' : body
      socket.write(method + ' ' + url + ' HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer set-your-secret\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(payload) + '\r\nConnection: close\r\n\r\n' + payload)
    })
    socket.on('data', (chunk) => { buffer += chunk })
    socket.on('end', () => resolve(buffer))
    socket.on('error', (error) => resolve('ERROR ' + error.message))
    socket.on('timeout', () => { socket.destroy(); resolve('TIMEOUT') })
  })
}
;(async () => {
  for (const body of [JSON.stringify({ path, payload: '' }), JSON.stringify({ path })]) {
    const reload = await request('PUT', '/configs?force=true', body)
    console.log('reload:', reload.split('\r\n')[0], '| body:', body.slice(0, 60))
    if (reload.includes('204') || reload.includes('200')) break
  }
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const rules = await request('GET', '/rules')
  const raw = rules.slice(rules.indexOf('\r\n\r\n') + 4)
  try {
    const parsed = JSON.parse(dechunk(raw))
    console.log(JSON.stringify({ total: parsed.rules.length, first: parsed.rules.slice(0, 2).map((r) => r.type + ' ' + r.payload + ' -> ' + r.proxy) }))
  } catch (error) {
    console.log('parse failed:', dechunk(raw).slice(0, 160))
  }
})()
