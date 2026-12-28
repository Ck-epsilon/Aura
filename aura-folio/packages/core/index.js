import { AURA_FOLIO_BROWSER_COMPAT } from './compat.js'

/**
 * Host half of the AuraFolio core bundle. It installs the browser compatibility
 * shims ahead of every DSH client script; the remaining state lives in the
 * Client half.
 */
export function apply(ctx) {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'script', placement: 'head', text: AURA_FOLIO_BROWSER_COMPAT })
  })
}
