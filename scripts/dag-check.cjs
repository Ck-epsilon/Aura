'use strict'
/**
 * Print a state.json graph summary as JSON: node/edge counts and acyclicity.
 * Kahn's algorithm — a cycle leaves nodes unvisited, which is the report.
 * Usage: node scripts/dag-check.cjs <path-to-state.json>
 */
const fs = require('node:fs')

const file = process.argv[2]
if (!file) {
  console.error('usage: node dag-check.cjs <state.json>')
  process.exit(2)
}

let graph
try {
  graph = JSON.parse(fs.readFileSync(file, 'utf8')).graph
} catch (error) {
  console.log(JSON.stringify({ error: String((error && error.message) || error) }))
  process.exit(1)
}

if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
  console.log(JSON.stringify({ error: 'graph.nodes / graph.edges missing' }))
  process.exit(1)
}

const indegree = new Map(graph.nodes.map((node) => [node.id, 0]))
for (const edge of graph.edges) {
  indegree.set(edge.to, (indegree.get(edge.to) || 0) + 1)
}

const queue = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id)
let visited = 0
while (queue.length > 0) {
  const id = queue.shift()
  visited += 1
  for (const edge of graph.edges) {
    if (edge.from !== id) continue
    const next = indegree.get(edge.to) - 1
    indegree.set(edge.to, next)
    if (next === 0) queue.push(edge.to)
  }
}

console.log(
  JSON.stringify({
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    acyclic: visited === graph.nodes.length,
    sorted: visited,
  }),
)
