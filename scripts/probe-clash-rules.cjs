const net = require('node:net')
const pipe = '\\\\.\\pipe\\verge-mihomo-sidecar-release-3537272001931b2166b9705c556873d3e35db99a52574fb2da97c0e23ab55996'
const socket = net.connect({ path: pipe })
let buffer = ''
socket.setTimeout(4000)
socket.on('connect', () => {
  socket.write('GET /rules HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer set-your-secret\r\nConnection: close\r\n\r\n')
})
socket.on('data', (chunk) => { buffer += chunk })
socket.on('end', () => {
  const body = buffer.slice(buffer.indexOf('\r\n\r\n') + 4)
  let rules = []
  try { rules = JSON.parse(body).rules || [] } catch (e) { rules = [] }
  const hits = rules.filter((r) => JSON.stringify(r).toLowerCase().includes('cloudflared'))
  console.log(JSON.stringify({ status: buffer.split('\r\n')[0], total: rules.length, hits: hits.slice(0, 3) }))
})
socket.on('timeout', () => { console.log('timeout'); socket.destroy() })
socket.on('error', (e) => console.log('error: ' + e.message))
