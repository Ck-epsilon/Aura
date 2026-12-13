'use strict'
/**
 * Validate the external plan state machine (`.aurafolio/plan.json`).
 *
 * The plan is the durable "what am I doing next" so a new session does not have to
 * rediscover it. This checker is the contract: unknown statuses, dangling
 * dependencies, cycles, or a `verified` item without evidence make it fail.
 *
 * Usage: node scripts/plan-check.cjs --plan <path> [--json]
 */
const fs = require('node:fs')
const path = require('node:path')

function readPlan(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function parseArgs(argv) {
  const out = { plan: '', json: false }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--plan') out.plan = argv[++i] || ''
    else if (argv[i] === '--json') out.json = true
  }
  return out
}

function check(plan) {
  const errors = []
  const machines = plan && typeof plan.machines === 'object' ? plan.machines : {}
  if (Object.keys(machines).length === 0) errors.push('no machines defined')
  for (const [name, machine] of Object.entries(machines)) {
    if (!Array.isArray(machine.statuses) || machine.statuses.length === 0) errors.push(name + ': no statuses')
    if (!machine.statuses || !machine.statuses.includes(machine.initial)) errors.push(name + ': initial status missing')
    for (const [from, to] of Object.entries(machine.transitions || {})) {
      if (!machine.statuses || !machine.statuses.includes(from)) errors.push(name + ': unknown transition source ' + from)
      for (const target of to || []) {
        if (!machine.statuses || !machine.statuses.includes(target)) errors.push(name + ': unknown transition target ' + target)
      }
    }
  }
  const items = Array.isArray(plan && plan.items) ? plan.items : []
  if (items.length === 0) errors.push('no items')
  const ids = new Set()
  for (const item of items) {
    if (!item.id) errors.push('item without id')
    else if (ids.has(item.id)) errors.push('duplicate id ' + item.id)
    else ids.add(item.id)
    const machine = machines[item.machine]
    if (!machine) errors.push(item.id + ': unknown machine ' + item.machine)
    else if (!machine.statuses.includes(item.status)) errors.push(item.id + ': invalid status ' + item.status)
    if (item.status === 'verified' && (!item.evidence || String(item.evidence).trim() === '')) {
      errors.push(item.id + ': verified without evidence')
    }
    if (item.status === 'blocked' && (!item.blocked_reason || String(item.blocked_reason).trim() === '')) {
      errors.push(item.id + ': blocked without blocked_reason')
    }
    for (const dep of item.deps || []) {
      if (!ids.has(dep) && !items.some((candidate) => candidate.id === dep)) errors.push(item.id + ': unknown dep ' + dep)
    }
  }
  // Cycle detection over item -> deps.
  const byId = new Map(items.map((item) => [item.id, item]))
  const state = new Map()
  const visit = (id, stack) => {
    if (state.get(id) === 'done') return
    if (state.get(id) === 'visiting') {
      errors.push('cycle: ' + stack.concat(id).join(' -> '))
      return
    }
    state.set(id, 'visiting')
    const item = byId.get(id)
    for (const dep of (item && item.deps) || []) visit(dep, stack.concat(id))
    state.set(id, 'done')
  }
  for (const item of items) visit(item.id, [])
  const counts = { items: items.length, errors: errors.length }
  for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1
  return { pass: errors.length === 0, counts, errors }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.plan) {
    console.log(JSON.stringify({ pass: false, error: 'usage: node scripts/plan-check.cjs --plan <path>' }))
    process.exit(2)
  }
  const target = path.resolve(args.plan)
  if (!fs.existsSync(target)) {
    console.log(JSON.stringify({ pass: false, error: 'plan not found: ' + target }))
    process.exit(1)
  }
  let result = null
  try {
    result = check(readPlan(target))
  } catch (error) {
    result = { pass: false, counts: { items: 0, errors: 1 }, errors: [String(error.message)] }
  }
  if (args.json) console.log(JSON.stringify(result))
  else console.log(JSON.stringify(result, null, 2))
  process.exit(result.pass ? 0 : 1)
}

main()
