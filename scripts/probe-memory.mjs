// Probe an already-running loopback Host through the built MCP stdio entry.
// No provider prompt, task admission, control request or session data output.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const url = new URL(process.argv[2] || 'http://127.0.0.1:18080')
assert.equal(url.protocol, 'http:')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.href, url.origin + '/')
const root = fileURLToPath(new URL('../', import.meta.url))
const child = spawn(process.execPath, ['packages/mcp-server/dist/cli.js'], {
  cwd: root, stdio: ['pipe', 'pipe', 'inherit'],
  env: { PATH: process.env.PATH, HOME: process.env.HOME, DSH_HOST_URL: url.origin,
    ...(process.env.DSH_HOST_TOKEN_FILE ? { DSH_HOST_TOKEN_FILE: process.env.DSH_HOST_TOKEN_FILE } : {}) },
})
const done = once(child, 'exit')
const timer = setTimeout(() => child.kill(), 30000)
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let cursor = 0
function send(data) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
}
async function request(method, params = {}) {
  const id = ++cursor
  send({ method, params, id })
  for (;;) {
    const item = await lines.next()
    if (item.done) throw new Error('MCP process terminated during ' + method)
    const response = JSON.parse(item.value)
    if (response.id !== id) continue
    if (response.error) throw new Error(method + ' failed at protocol level')
    return response.result
  }
}
try {
  const init = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'memory-compatibility-probe', version: '1' },
  })
  assert.equal(init.serverInfo.name, 'dsh-gate')
  send({ method: 'notifications/initialized' })
  const { tools } = await request('tools/list')
  const tool = name => tools.find(t => t.name === name)
  for (const name of ['dsh_memory_read', 'dsh_memory_history']) {
    assert.equal(tool(name)?.annotations?.readOnlyHint, true, 'Expected read-only ' + name)
  }
  assert.ok(tool('dsh_task')?.outputSchema?.properties?.sharedContext)
  const brief = tool('dsh_task').inputSchema.properties.executionBrief.properties
  assert.equal(tool('dsh_prepare')?.annotations?.readOnlyHint, true)
  assert.ok(tool('dsh_task').inputSchema.properties.projectDigest)
  assert.ok(tool('dsh_prepare').inputSchema.properties.reasoning)
  assert.ok(tool('dsh_task').inputSchema.properties.reasoning)
  assert.ok(tool('dsh_task').outputSchema.properties.modelPlan)
  assert.ok(brief.deliverable && brief.workstreams.items.properties.units)
  assert.ok(tool('dsh_memory_read').inputSchema.properties.view)
  assert.ok(brief.reviewEverySteps && brief.workstreams.items.properties.components)
  assert.ok(tool('dsh_task').outputSchema.properties.boardKey)
  assert.ok(tool('dsh_recover')?.outputSchema?.properties?.resumeMemory)
  const call = (name, args) => request('tools/call', { name, arguments: args })
  const runs = await call('dsh_runs', {})
  assert.equal(runs.structuredContent?.authoritativeSource, 'DSH_HOST_SESSIONS', 'Live Host unavailable or incompatible')
  assert.equal(runs.structuredContent.unavailableHosts, 0)
  const missing = { sessionId: randomUUID(), runId: randomUUID() }
  for (const name of ['dsh_memory_read', 'dsh_memory_history']) {
    const result = await call(name, missing)
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent?.failure?.kind, 'PROTOCOL_ERROR')
  }
  console.log('MCP memory schemas, live Host discovery and unknown-run rejection passed.')
} finally {
  child.stdin.end()
  // The server can retain its Host mux after stdio EOF. Reap only our child.
  const close = setTimeout(() => child.kill('SIGTERM'), 500)
  await done
  clearTimeout(close)
  clearTimeout(timer)
}
