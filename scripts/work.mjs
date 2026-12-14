// Explicit project-local entry for Desktop Work clients without MCP env forwarding.
import { readFile, realpath } from 'node:fs/promises'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createHash } from 'node:crypto'

const root = fileURLToPath(new URL('../', import.meta.url))
const state = join(root, '.dsh-state')
const origin = port => 'http://127.0.0.1:' + port

export function route(profile) {
  const { hostPort, boardPort } = profile
  if (![hostPort, boardPort].every(p => Number.isInteger(p) && p >= 1024 && p <= 65535)
      || hostPort === boardPort) throw Error('Invalid work.json loopback port pair')
  return { host: origin(hostPort), board: origin(boardPort) }
}

export function selectRun(report, sessionId, runId) {
  if (report.authoritativeSource !== 'DSH_HOST_SESSIONS' || report.unavailableHosts !== 0 ||
      report.sessionErrors?.length !== 0) throw Error('Partial Host discovery. Do not re-dispatch.')
  const matches = report.entries.filter(r => r.sessionId === sessionId && r.runId === runId)
  if (!sessionId || !runId || matches.length !== 1) throw Error('Missing or stale sessionId/runId. No action taken.')
  return matches[0]
}

async function checkBoard(board, key) {
  const response = await fetch(board + '/api/runs', {
    headers: { 'X-DSH-Board': '1' }, signal: AbortSignal.timeout(4500), redirect: 'error',
  })
  if (!response.ok) throw Error('Board failed to return a live snapshot')
  const [primary] = await response.json()
  if (!primary?.online || primary.partial || primary.instance !== key) {
    throw Error('Board is offline, incomplete or bound to a different Host')
  }
}

async function main([command = 'status', ...args]) {
  if (!['status','recover','mcp','up'].includes(command) || args.length !== (command === 'recover' ? 2 : 0))
    throw Error('Usage: node scripts/work.mjs status | recover SESSION_ID RUN_ID | mcp | up')
  if (command === 'mcp') {
    await import('./work-link/entry.mjs')
    return
  }
  const profile = JSON.parse(await readFile(join(state, 'work.json'), 'utf8'))
  const { host, board } = route(profile)
  const home = join(state, 'work-home')
  const env = { ...process.env, DSH_HOST_URL: host, DSH_BOARD_PORT: String(profile.boardPort),
    DSH_HOST_TOKEN_FILE: join(state, 'host/auth.token') }
  const conflicts = ['DSH_HOST_URLS','DSH_HOST_LAUNCH','DSH_HOST_TOKEN','DSH_BOARD_SECONDARY_ROOT','DSH_BOARD_SECONDARY_URL']
  for (const name of conflicts) delete env[name]
  if (command === 'up') {
    const { connect } = await import('node:net')
    const listening = await new Promise((resolve, reject) => {
      const socket = connect(profile.hostPort, '127.0.0.1')
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('error', e => e.code === 'ECONNREFUSED' ? resolve(false) : reject(e))
    })
    if (!listening) execFileSync(process.execPath, ['scripts/dsh-gate.mjs','host','start','--host',host,'--dsh-home',home],
      {cwd:root, env, stdio:'inherit', timeout:45000})
  }
  const record = JSON.parse(await readFile(join(state, 'host', 'http-127.0.0.1-' + profile.hostPort + '.pid'), 'utf8'))
  if (record.url !== host || await realpath(record.dshHome) !== await realpath(home))
    throw Error('Wrong Host home. Refusing to fall back to another session store.')
  const { GatewayManager } = await import('../packages/mcp-server/dist/gateway.js')
  const manager = GatewayManager.fromEnvironment({ ...env, DSH_RUN_JOURNAL_ENABLED:'false' })
  const c = manager.connection()
  try {
    const description = await c.ensureConnected(3000)
    if (await realpath(description.cwd) !== await realpath(root)) throw Error('Wrong Host checkout')
    const gate = await c.ensureGateReady()
    const key = createHash('sha256').update(description.hostInstanceId).digest('hex').slice(0,16)
    const report = await manager.runs(false)
    if (report.authoritativeSource !== 'DSH_HOST_SESSIONS' || report.unavailableHosts !== 0 ||
        report.sessionErrors?.length !== 0 || report.entries.some(x => x.hostInstanceId !== description.hostInstanceId))
      throw Error('Incomplete or changed Host. Reconcile before dispatch.')
    if (command === 'recover') {
      const { sessionId, runId } = selectRun(report, ...args)
      const result = await manager.recover({sessionId,runId})
      if (result.runId !== runId || result.sessionId !== sessionId || result.failure?.kind === 'PROTOCOL_ERROR' ||
          result.hostInstanceId !== description.hostInstanceId) throw Error('Run changed during recovery. Recheck status.')
      const {status, stage, asOfSeq, recovery, decision} = result
      console.log(JSON.stringify({sessionId,runId,status,stage,asOfSeq,recovery:recovery?.kind,
        action:decision?.action,audience:decision?.audience, replayed:false}))
      return
    }
    const list = await c.listSessions()
    if (c.currentDescription()?.hostInstanceId !== description.hostInstanceId)
      throw Error('Host restarted during discovery. Check again before dispatch.')
    console.log(JSON.stringify({host, board, instance:key, build:gate.buildId, sessions:list.length,
      running:list.filter(x=>x.running).length,
      runs:report.entries.map(({sessionId,runId,requestId,status,stage,asOfSeq}) =>
        ({sessionId,runId,requestId,status,stage,asOfSeq}))}))
    try { await checkBoard(board,key) } catch (e) {
      if (command !== 'up' || e.cause?.code !== 'ECONNREFUSED') throw e
      const child = spawn(process.execPath, ['scripts/work-link/board.mjs'], {cwd:root, env, detached:true, stdio:'ignore'})
      child.unref()
      for (let i=0;;i++) {
        await sleep(250)
        try { await checkBoard(board,key); break } catch (err) {
          if (i>=15 || err.cause?.code !== 'ECONNREFUSED') throw err
        }
      }
    }
    const linked = await fetch(board + '/api/desktop', {
      headers: { 'X-DSH-Board': '1' }, signal: AbortSignal.timeout(4500), redirect: 'error',
    })
    if (!linked.ok) throw Error('This board does not support the desktop view. Keep the Host running.')
    const view = await linked.json()
    if (view.version !== 1 || view.instance !== key) throw Error('Desktop view does not match this Host')
    console.log('Board verified • ' + board + '/desktop • ' + view.state)
  } finally { c.stopClient() }
}

let deadline
if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  deadline = setTimeout(() => { console.error('Host timeout. No tasks replayed.'); process.exit(2) },
    process.argv[2] === 'up' ? 60000 : 18000)
  try { await main(process.argv.slice(2)) }
  catch (e) { console.error('Work connection failed:', e.message); process.exitCode = 1 }
  finally { clearTimeout(deadline) }
}
