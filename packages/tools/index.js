/** Host half of the AuraFolio tools bundle; every card is Client-side. */
import fs from 'node:fs'

export function apply() {
  // HMR probe: a host-side apply that leaves a timestamped line behind. If the host
  // hot-recomposes this package, a new line appears without restarting the process.
  try {
    fs.appendFileSync(
      'E:\\workspaces\\aura-folio\\evidence\\hmr-probe.log',
      new Date().toISOString() + ' apply pid=' + process.pid + '\n',
    )
  } catch (_unwritable) {}
}
