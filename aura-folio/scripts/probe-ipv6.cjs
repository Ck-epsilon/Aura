const ipv6 = require('E:/workspaces/aura-folio/launcher/ipv6.js')
ipv6.probeAddresses({ platform: 'win32' }).then((result) => {
  console.log(JSON.stringify({
    chosen: result.chosen && result.chosen.address,
    label: result.chosen && result.chosen.originLabel,
    temporary: result.chosen && result.chosen.temporary,
    reason: result.reason,
    stableCount: result.stableCount,
    addresses: result.addresses.map((a) => ({ address: a.address.slice(-12), suffix: a.suffixOrigin, stable: a.stable, temporary: a.temporary })),
  }, null, 2))
})
