'use strict'
/**
 * Render the plan state machine into a readable board. Generated, never hand-edited:
 * plan.json is the state, plan.md is the view (the same rule AuraFolio applies to
 * the dossier and its index).
 *
 * Usage: node scripts/plan-render.cjs --plan <plan.json> --out <plan.md>
 */
const fs = require('node:fs')
const path = require('node:path')

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

const planPath = path.resolve(arg('--plan', '.aurafolio/plan.json'))
const outPath = path.resolve(arg('--out', '.aurafolio/plan.md'))
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'))

const order = ['doing', 'blocked', 'todo', 'verified']
const labels = { doing: '进行中', blocked: '阻塞', todo: '待办', verified: '已验证', draft: '草稿', built: '已构建', published: '已发布' }
const machineLines = Object.entries(plan.machines || {}).map(([name, machine]) => {
  const edges = Object.entries(machine.transitions || {})
    .map(([from, to]) => from + '→' + (to || []).join('/'))
    .join(' · ')
  return '| ' + name + ' | ' + machine.statuses.join(' / ') + ' | ' + edges + ' |'
})

const rows = []
for (const status of order) {
  const group = (plan.items || []).filter((item) => item.status === status)
  if (group.length === 0) continue
  rows.push('## ' + (labels[status] || status))
  rows.push('| ID | 标题 | 原则 | 证据 | 依赖 |')
  rows.push('|---|---|---|---|---|')
  for (const item of group) {
    rows.push(
      '| ' + item.id + ' | ' + item.title + ' | ' + (item.principle || '') + ' | ' +
        String(item.evidence || '').replace(/\|/g, '\\|') + ' | ' + (item.deps || []).join(', ') + ' |',
    )
  }
  rows.push('')
}

const text = [
  '# 计划状态机',
  '',
  '> 由 `plan.json` 生成（`node scripts/plan-render.cjs --plan .aurafolio/plan.json --out .aurafolio/plan.md`）；改状态请改 JSON。',
  '',
  '更新：' + (plan.updatedAt || '—'),
  '',
  '## 状态机',
  '',
  '| 机器 | 状态 | 允许迁移 |',
  '|---|---|---|',
  ...machineLines,
  '',
  ...rows,
].join('\n')

fs.writeFileSync(outPath, text, 'utf8')
console.log(JSON.stringify({ plan: planPath, out: outPath, items: (plan.items || []).length }))
