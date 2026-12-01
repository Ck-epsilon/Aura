const path = require('node:path')
const os = require('node:os')
const { createRemote } = require('E:/workspaces/aura-folio/launcher/remote.js')
const remote = createRemote({ userData: path.join(os.tmpdir(), 'auraf-lan-mode-test'), log: (l) => console.log('[remote] ' + l), appDir: 'E:/workspaces/aura-folio/launcher', resourcesPath: 'E:/workspaces/aura-folio/launcher', platform: process.platform })
remote.start({ port: 1830, token: '', mode: 'lan' }).then((state) => {
  console.log(JSON.stringify({ mode: state.mode, url: state.url, lan: state.lan, qr: (state.qr || '').slice(0, 40) }))
  remote.stop('test')
}).catch((e) => { console.error('FAIL', e.message); process.exitCode = 1 })
