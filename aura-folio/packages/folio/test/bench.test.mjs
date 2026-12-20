import assert from 'node:assert/strict'
import test from 'node:test'

import { startV0Bench } from '../bin/v0-bench.mjs'

const EXPECTED = {
  happy: { status: 'settled', spentFen: 740, reservedFen: 0, events: 7, ignored: 0 },
  'lost-ack': { status: 'unknown', spentFen: 0, reservedFen: 1200, events: 4, ignored: 0 },
  'late-receipt': { status: 'settled', spentFen: 740, reservedFen: 0, events: 8, ignored: 0 },
  'failed-check': { status: 'settled', spentFen: 480, reservedFen: 0, events: 7, ignored: 0 },
  'missing-usage': { status: 'result_confirmed', spentFen: 0, reservedFen: 1200, events: 5, ignored: 0 },
  duplicate: { status: 'settled', spentFen: 740, reservedFen: 0, events: 7, ignored: 3 },
  cancel: { status: 'cancelled', spentFen: 0, reservedFen: 0, events: 3, ignored: 0 },
}

async function start(t) {
  const bench = await startV0Bench({ port: 0 })
  t.after(() => bench.close())
  return bench
}

function run(bench, scenario, headers = { 'Content-Type': 'application/json', 'X-Folio-Bench': '1' }) {
  return fetch(`${bench.url}/api/run`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ scenario }),
  })
}

test('the bench serves only its local assets and default read model', async (t) => {
  const bench = await start(t)
  assert.match(bench.url, /^http:\/\/127\.0\.0\.1:\d+$/)

  const html = await fetch(`${bench.url}/`)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-type'), /^text\/html/)
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(html.headers.get('access-control-allow-origin'), null)
  const markup = await html.text()
  assert.match(markup, /V0 试验台/)
  assert.match(markup, /仅 mock/)
  assert.match(markup, /id="folioTail"/)
  assert.match(markup, /id="folioSheet"/)
  assert.match(markup, /rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/)

  assert.equal((await fetch(`${bench.url}/app.css`)).status, 200)
  assert.equal((await fetch(`${bench.url}/app.js`)).status, 200)
  const icon = await fetch(`${bench.url}/favicon.svg`)
  assert.equal(icon.status, 200)
  assert.match(icon.headers.get('content-type'), /^image\/svg\+xml/)
  assert.equal((await fetch(`${bench.url}/src/kernel.js`)).status, 404)
  assert.equal((await fetch(`${bench.url}/../src/kernel.js`)).status, 404)

  const response = await fetch(`${bench.url}/api/state`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.scenario, 'happy')
  assert.equal(body.ledger.valid, true)
  assert.equal(body.view.runtime?.kind ?? body.view.project.runtime.kind, 'mock')
  assert.match(body.view.watermark.label, /不是生产运行/)
  assert.equal(body.view.latestIntent.status, 'settled')
})

test('every bench story crosses the same HTTP boundary and lands on its read model', async (t) => {
  const bench = await start(t)
  for (const [scenario, expected] of Object.entries(EXPECTED)) {
    const response = await run(bench, scenario)
    assert.equal(response.status, 200, scenario)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.scenario, scenario)
    assert.equal(body.view.latestIntent.status, expected.status, scenario)
    assert.equal(body.view.budget.spentFen, expected.spentFen, scenario)
    assert.equal(body.view.budget.reservedFen, expected.reservedFen, scenario)
    assert.equal(body.events.length, expected.events, scenario)
    assert.equal(body.ignored, expected.ignored, scenario)
    assert.equal(body.ledger.valid, true, scenario)
    assert.ok(body.trace.length > 0, scenario)
  }
})

test('the bench refuses cross-site, non-JSON, unknown, and oversized actions', async (t) => {
  const bench = await start(t)
  const before = bench.state.scenario

  const noHeader = await run(bench, 'cancel', { 'Content-Type': 'application/json' })
  assert.equal(noHeader.status, 400)

  const form = await run(bench, 'cancel', { 'Content-Type': 'text/plain', 'X-Folio-Bench': '1' })
  assert.equal(form.status, 400)

  const foreign = await run(bench, 'cancel', {
    'Content-Type': 'application/json',
    'X-Folio-Bench': '1',
    Origin: 'https://example.invalid',
  })
  assert.equal(foreign.status, 400)

  const unknown = await run(bench, 'definitely-not-a-story')
  assert.equal(unknown.status, 400)
  assert.equal(bench.state.scenario, before)

  const oversized = await fetch(`${bench.url}/api/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Folio-Bench': '1' },
    body: JSON.stringify({ scenario: 'cancel', padding: 'x'.repeat(5000) }),
  })
  assert.equal(oversized.status, 400)
  assert.equal(bench.state.scenario, before)

  const sameOrigin = await run(bench, 'cancel', {
    'Content-Type': 'application/json',
    'X-Folio-Bench': '1',
    Origin: bench.url,
  })
  assert.equal(sameOrigin.status, 200)
  assert.equal((await sameOrigin.json()).scenario, 'cancel')
})

test('the bench stays a mock-only, loopback-bound tool', async (t) => {
  const bench = await start(t)
  await assert.rejects(() => startV0Bench({ port: 0, host: '0.0.0.0' }), /loopback/)
  const body = await (await fetch(`${bench.url}/api/state`)).json()
  assert.equal(body.view.project.runtime.kind, 'mock')
  assert.equal(body.view.watermark.simulated, true)
})
