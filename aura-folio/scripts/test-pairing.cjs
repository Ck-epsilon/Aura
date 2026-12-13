process.env.AURAFOLIO_TUNNEL_CMD = process.execPath
process.env.AURAFOLIO_TUNNEL_ARGS = JSON.stringify(['-e', "console.log('https://pair-test.trycloudflare.com');setTimeout(function(){},60000)"])
const path = require('node:path')
const os = require('node:os')
const { createRemote } = require('E:/workspaces/aura-folio/launcher/remote.js')
const remote = createRemote({ userData: path.join(os.tmpdir(), 'auraf-pair-test'), log: () => {}, appDir: 'E:/workspaces/aura-folio/launcher', resourcesPath: 'E:/workspaces/aura-folio/launcher', platform: process.platform })
const secret = 'a'.repeat(36)
;(async () => {
  const first = await remote.start({ port: 1830, token: '', mode: 'auto', pairing: secret })
  remote.stop('test')
  const second = await remote.start({ port: 1830, token: '', mode: 'auto', pairing: secret })
  console.log(JSON.stringify({ firstPairing: first.pairing, secondPairing: second.pairing, same: first.pairing === second.pairing, inUrl: String(second.url).includes(secret) }))
  remote.stop('done')
})()
