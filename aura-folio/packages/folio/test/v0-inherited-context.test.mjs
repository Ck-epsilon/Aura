import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
  FolioKernel,
  FolioLedger,
  MOCK_DSH_CONTEXT_SOURCE,
  MockDshProvider,
  V0_ENVIRONMENT,
  V0_RUNTIME,
  V0_SCENARIOS,
  V0_SESSION_CATALOG,
  V0_STORIES,
  V0_WORKSPACE,
  canonicalJson,
  foldEvents,
  runV0Scenario,
} from '../src/index.js'

function context(overrides = {}) {
  return {
    source: MOCK_DSH_CONTEXT_SOURCE,
    workspace: V0_WORKSPACE,
    session: { id: 'ses_mock_other', title: '另一个模拟会话' },
    environment: V0_ENVIRONMENT,
    policy: { environmentInfo: 'full', permissions: 'full' },
    ...overrides,
  }
}

function input(overrides = {}) {
  return {
    runtime: V0_RUNTIME,
    title: '检查 mock 上下文',
    goal: '确认继承的环境信息与会话来自哪里。',
    why: '工作区与会话先被看见，Folio 的内部规则才可以按需展开。',
    boundaries: ['只在 V0 的 mock 中检查。'],
    ceilingFen: 1500,
    workPackage: {
      title: '检查继承快照',
      objective: '把同一个模拟快照完整带入账本。',
      acceptanceCriteria: ['工作区、会话、环境信息和权限都来自 mock。'],
    },
    ...overrides,
  }
}

function withKernel(run) {
  const ledger = new FolioLedger(':memory:')
  try {
    run(new FolioKernel(ledger))
  } finally {
    ledger.close()
  }
}

test('one mock catalog drives the seven sessions without losing their headings', () => {
  assert.deepEqual(V0_SCENARIOS, V0_SESSION_CATALOG.map((story) => story.id))
  assert.equal(new Set(V0_SCENARIOS).size, 7)
  for (const entry of V0_SESSION_CATALOG) {
    const full = V0_STORIES[entry.id]
    assert.equal(entry.title, full.title)
    assert.equal(entry.label, full.label)
    assert.equal(entry.tone, full.tone)
    assert.equal(typeof entry.description, 'string')
    assert.ok(entry.title.length > 0 && entry.label.length > 0)
  }
  assert.equal(Object.isFrozen(V0_STORIES), true)
  assert.equal(Object.isFrozen(V0_STORIES.happy.acceptance), true)
  assert.equal(Object.isFrozen(V0_SESSION_CATALOG), true)
})

test('every V0 story keeps and delivers its complete inherited mock environment through the ledger', () => {
  for (const scenario of V0_SCENARIOS) {
    withKernel((kernel) => {
      const provider = new MockDshProvider()
      const run = runV0Scenario(kernel, scenario, { provider })
      const story = V0_STORIES[scenario]
      const inherited = run.view.project.inheritedContext
      assert.equal(run.view.project.title, story.title)
      assert.equal(run.view.watermark.simulated, true)
      assert.equal(run.ledger.valid, true)
      assert.deepEqual(inherited, {
        source: 'mock-dsh/0',
        workspace: { id: 'ws_mock_aurafolio', name: 'AuraRepo', path: 'aura-folio' },
        session: { id: `ses_mock_${scenario}`, title: story.title },
        environment: {
          platform: 'windows',
          arch: 'x64',
          shell: 'pwsh',
          tools: ['read', 'write', 'pwsh'],
        },
        policy: { environmentInfo: 'full', permissions: 'full' },
      })
      assert.deepEqual(run.events[0].data.inheritedContext, inherited)
      assert.deepEqual(foldEvents(run.events).inheritedContext, inherited)
      assert.deepEqual(run.view.latestIntent.inheritedContext, inherited)
      const expectedDigest = createHash('sha256').update(canonicalJson(inherited)).digest('hex')
      assert.equal(run.view.latestIntent.inheritedContextDigest, expectedDigest)
      assert.equal(run.view.project.runtime.kind, 'mock')
      // The display contract is read-only projection: changing a copy cannot
      // change the next projection from the same append-only events.
      const copy = structuredClone(inherited)
      copy.policy.permissions = 'none'
      assert.equal(kernel.snapshot(run.view.project.id).view.project.inheritedContext.policy.permissions, 'full')
      if (scenario === 'cancel') {
        assert.throws(
          () => provider.inheritedContextFor(run.view.latestIntent.id),
          (error) => error.code === 'MOCK_UNKNOWN_RUN',
          'cancelled work was never submitted, so the provider has no received context',
        )
      } else {
        const received = provider.inheritedContextFor(run.view.latestIntent.id)
        assert.deepEqual(received, inherited)
        received.environment.tools.push('not-a-tool')
        received.policy.permissions = 'none'
        assert.deepEqual(provider.inheritedContextFor(run.view.latestIntent.id), inherited)
      }
    })
  }
})

test('a hand-built mock opening without inheritedContext stays backward compatible', () => {
  withKernel((kernel) => {
    const opened = kernel.openProject(input())
    assert.equal(opened.view.project.inheritedContext, null)
    const recorded = kernel.snapshot(opened.view.project.id)
    assert.equal(recorded.view.project.inheritedContext, null)
    assert.equal(recorded.events[0].data.inheritedContext, null)
    assert.equal(foldEvents(recorded.events).inheritedContext, null)
  })
})

test('a mock opening accepts and stores exactly the validated inherited snapshot', () => {
  withKernel((kernel) => {
    const supplied = context({ extra: 'dropped', policy: { environmentInfo: 'full', permissions: 'full', approval: 'never' } })
    const opened = kernel.openProject(input({ inheritedContext: supplied }))
    assert.deepEqual(opened.view.project.inheritedContext, {
      source: 'mock-dsh/0',
      workspace: { id: 'ws_mock_aurafolio', name: 'AuraRepo', path: 'aura-folio' },
      session: { id: 'ses_mock_other', title: '另一个模拟会话' },
      environment: { platform: 'windows', arch: 'x64', shell: 'pwsh', tools: ['read', 'write', 'pwsh'] },
      policy: { environmentInfo: 'full', permissions: 'full' },
    })
    assert.equal('extra' in opened.view.project.inheritedContext, false)
    assert.equal('approval' in opened.view.project.inheritedContext.policy, false)
    assert.deepEqual(opened.events[0].data.inheritedContext, opened.view.project.inheritedContext)
  })
})

test('the mock context boundary rejects a native-looking source before opening a project', () => {
  for (const source of ['native-dsh/1', 'dsh', 'rc4', '', undefined, 42]) {
    withKernel((kernel) => {
      assert.throws(
        () => kernel.openProject(input({ inheritedContext: context({ source }) })),
        (error) => error.code === 'V0_MOCK_CONTEXT_ONLY',
        `source ${String(source)} must be refused`,
      )
    })
  }
})

test('V0 only inherits full environment information and full access', () => {
  for (const policy of [
    { environmentInfo: 'minimal', permissions: 'full' },
    { environmentInfo: 'full', permissions: 'restricted' },
    { environmentInfo: 'full' },
    { permissions: 'full' },
  ]) {
    withKernel((kernel) => {
      assert.throws(
        () => kernel.openProject(input({ inheritedContext: context({ policy }) })),
        (error) => error.code === 'V0_FULL_ENVIRONMENT_REQUIRED',
        `policy ${JSON.stringify(policy)} must be refused`,
      )
    })
  }
})

test('full environment information requires a complete environment descriptor, not only a label', () => {
  for (const environment of [
    undefined,
    null,
    {},
    { ...V0_ENVIRONMENT, platform: ' ' },
    { ...V0_ENVIRONMENT, shell: undefined },
    { ...V0_ENVIRONMENT, tools: [] },
    { ...V0_ENVIRONMENT, tools: ['read', 42] },
  ]) {
    withKernel((kernel) => {
      assert.throws(
        () => kernel.openProject(input({ inheritedContext: context({ environment }) })),
        (error) => error.code === 'INVALID_INPUT',
        `environment ${JSON.stringify(environment)} must be refused`,
      )
    })
  }
})

test('the mock executor refuses a snapshot that no longer matches the intent it was given', () => {
  withKernel((kernel) => {
    const opened = kernel.openProject(input({ inheritedContext: context() }))
    const prepared = kernel.prepareIntent(opened.view.project.id, {
      requestId: 'v0:mock-context:request',
      actionKey: 'v0:mock-context:action',
      summary: '把一个完整继承快照交给模拟执行者',
      estimatedFen: 100,
    })
    const provider = new MockDshProvider()
    const tampered = structuredClone(prepared.intent)
    tampered.inheritedContext.policy.permissions = 'restricted'
    assert.throws(
      () => provider.submit(tampered),
      (error) => error.code === 'MOCK_CONTEXT_MISMATCH',
    )
    assert.throws(() => provider.inheritedContextFor(prepared.intent.id), (error) => error.code === 'MOCK_UNKNOWN_RUN')
    provider.submit(prepared.intent)
    assert.deepEqual(provider.inheritedContextFor(prepared.intent.id), opened.view.project.inheritedContext)
  })
})

test('a native runtime is still refused even when a mock context is attached', () => {
  withKernel((kernel) => {
    assert.throws(
      () => kernel.openProject(input({
        runtime: { kind: 'dsh', installationId: 'real-looking-id' },
        inheritedContext: context(),
      })),
      (error) => error.code === 'V0_MOCK_ONLY',
    )
  })
})
