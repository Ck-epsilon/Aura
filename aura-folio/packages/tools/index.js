/** Host half of the AuraFolio tools bundle; every card is Client-side. */
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function apply() {
  // HMR probe: a host-side apply that leaves a timestamped line behind, proving
  // the host hot-recomposed this package without restarting the process. Opt-in
  // (AURAFOLIO_TOOLS_PROBE=1) so the shipped package writes nothing by default,
  // and the log lives under the OS temp directory instead of a repository path.
  if (process.env.AURAFOLIO_TOOLS_PROBE !== '1') return
  try {
    appendFileSync(
      join(tmpdir(), 'aurafolio-hmr-probe.log'),
      new Date().toISOString() + ' apply pid=' + process.pid + '\n',
    )
  } catch (_unwritable) {}
}
