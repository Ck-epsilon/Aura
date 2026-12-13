const net = require('node:net')
const pipe = '\\\\.\\pipe\\verge-mihomo-production-3537272001931b2166b9705c556873d3e35db99a52574fb2da97c0e23ab55996'
function request(method, url, body) {
  return new Promise((resolve) => {
    const socket = net.connect({ path: pipe })
    let buffer = ''
    socket.setTimeout(5000)
    socket.on('connect', () => {
      const payload = body === undefined ? '' : body
      socket.write(method + ' ' + url + ' HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer set-your-secret\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(payload) + '\r\nConnection: close\r\n\r\n' + payload)
    })
    socket.on('data', (c) => { buffer += c })
    socket.on('end', () => resolve(buffer))
    socket.on('error', (e) => resolve('ERROR ' + e.message))
    socket.on('timeout', () => { socket.destroy(); resolve('TIMEOUT') })
  })
}
;(async () => {
  const variants = [
    ['PUT', '/configs?force=true', JSON.stringify({ path: 'C:/Users/cxk/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml', payload: '' })],
    ['POST', '/configs?force=true', JSON.stringify({ path: 'C:/Users/cxk/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml', payload: '' })],
    ['PUT', '/configs', JSON.stringify({ path: 'C:/Users/cxk/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml', payload: '' })],
  ]
  for (const [method, url, body] of variants) {
    const reply = await request(method, url, body)
    const head = reply.split('\r\n')[0]
    const bodyText = reply.slice(reply.indexOf('\r\n\r\n') + 4).slice(0, 120).replace(/\r?\n/g, ' ')
    console.log(method, url, '->', head, '|', bodyText)
  }
})()
