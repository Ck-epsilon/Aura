const net = require('node:net')
const fs = require('node:fs')
const pipe = '\\\\.\\pipe\\verge-mihomo-production-3537272001931b2166b9705c556873d3e35db99a52574fb2da97c0e23ab55996'
const yaml = fs.readFileSync('C:/Users/cxk/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml', 'utf8')
function request(method, url, body) {
  return new Promise((resolve) => {
    const socket = net.connect({ path: pipe })
    let buffer = ''
    socket.setTimeout(15000)
    socket.on('connect', () => {
      const payload = body === undefined ? '' : body
      socket.write(method + ' ' + url + ' HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer set-your-secret\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(payload) + '\r\nConnection: close\r\n\r\n' + payload)
    })
    socket.on('data', (c) => { buffer += c })
    socket.on('end', () => resolve(buffer))
    socket.on('error', (e) => resolve('ERROR ' + e.message))
    socket.on('timeout', () => { socket.destroy(); resolve('TIMEOUT') })
    setTimeout(() => resolve('SLOW'), 12000)
  })
}
;(async () => {
  const reply = await request('PUT', '/configs?force=true', JSON.stringify({ path: '', payload: yaml }))
  const head = reply.split('\r\n')[0]
  const body = reply.slice(reply.indexOf('\r\n\r\n') + 4).slice(0, 160).replace(/\r?\n/g, ' ')
  console.log('reload:', head, '|', body)
})()
