const net = require('node:net')
const pipe = '\\\\.\\pipe\\verge-mihomo-production-3537272001931b2166b9705c556873d3e35db99a52574fb2da97c0e23ab55996'
const socket = net.connect({ path: pipe })
let buffer = ''
socket.setTimeout(6000)
socket.on('connect', () => socket.write('GET /rules HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer set-your-secret\r\nConnection: close\r\n\r\n'))
socket.on('data', (c) => { buffer += c })
socket.on('end', () => {
  const start = buffer.indexOf('{"rules"')
  const end = buffer.lastIndexOf('}')
  try {
    const parsed = JSON.parse(buffer.slice(start, end + 1))
    console.log(JSON.stringify({ total: parsed.rules.length, first: parsed.rules.slice(0, 2).map((r) => r.type + ' ' + r.payload + ' -> ' + r.proxy) }))
  } catch (e) { console.log('parse fail', e.message) }
})
socket.on('error', (e) => console.log('error', e.message))
