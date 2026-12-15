import { createHash } from 'node:crypto'
import { preferencesFile, readPreferences, savePreferences } from '../../packages/mcp-server/dist/chat-preferences.js'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { projectRun } from './project.mjs'
import { preview } from './preview.mjs'

async function decisions(c, row) {
  if (!row.executionAuthority) return
  const page = row.executionAuthority.decisionHistory
  if (page && !page.nextCursor) return page
  const entries = []
  let historyCursor
  for (let i = 0; i < 8; i++) {
    const {decisionHistory: page} = await c.executionControl({
      sessionId: row.sessionId, runId: row.runId, action: 'status', asOfSeq: row.asOfSeq,
      ...(historyCursor ? {historyCursor} : {}),
    })
    if (!page) return
    entries.push(...page.entries)
    historyCursor = page.nextCursor
    if (!historyCursor || i === 7) return {...page, entries}
  }
}

export function source(manager, name) {
  let last = {name, online: false, runs: []}
  let signature, full = 0, pending, until = 0
  async function refresh(signal) {
    const c = manager.connection()
    const description = await c.ensureConnected()
    const instance = description?.hostInstanceId
      ? createHash('sha256').update(description.hostInstanceId).digest('hex').slice(0,16)
      : undefined
    await c.ensureGateReady()
    const sessions = await c.listSessions()
    const key = JSON.stringify(sessions.map(s => [s.sessionId,s.updatedAt,s.running]))
    if (instance === last.instance && key === signature && !sessions.some(s => s.running) && last.online && !last.partial &&
        last.runs.every(r => r.mode === 'legacy' || (!r.historyUnavailable && ['COMPLETED','FAILED'].includes(r.status) && r.verdict)) && Date.now()-full < 30000) return last
    signal.throwIfAborted()
    const report = await manager.runs(false)
    signal.throwIfAborted()
    if (report.unavailableHosts) throw new Error('offline')
    const runs = []
    let partial = report.sessionErrors.length > 0
    for (const row of report.entries) {
      signal.throwIfAborted()
      try {
        const snapshot = c.cachedSession(row.sessionId)
        if (!snapshot || snapshot.hostInstanceId !== row.hostInstanceId) { partial = true; continue }
        let history
        try { history = await decisions(c,row) } catch { row.executionAuthorityWarning = 'unavailable' }
        // Streaming frames can advance the cache during runs(). Project only the
        // validated prefix. Never attach a newer packet to the previous run.
        const events = snapshot.events.filter(e => e.seq <= row.asOfSeq)
        const run = projectRun({...snapshot, events}, row, history)
        if (run) runs.push({...run, source:name})
        else partial = true
      } catch { partial = true }
    }
    if (instance && c.currentDescription()?.hostInstanceId !== description.hostInstanceId)
      throw Error('Host changed during refresh')
    signal.throwIfAborted()
    signature = key
    full = Date.now()
    return {name, instance, online: true, partial, runs}
  }
  return async () => {
    if (pending) return pending
    if (Date.now() < until) return last
    // The browser may disconnect while a shared Host RPC is still pending.
    // Bound each source independently and prevent late reads changing its cache.
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(controller.signal.reason)
      }, 12000)
    })
    pending = Promise.race([refresh(controller.signal), timeout])
      .then(data => last = data, () => {
        if (controller.signal.aborted) manager.stopClients()
        return last = {...last, online:false}
      })
      .finally(() => { clearTimeout(timer); pending = null; until = Date.now()+2400 })
    return pending
  }
}

async function connect(dir, url, name) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) throw Error('Expected a loopback DSH Host URL')
  const {GatewayManager} = await import(pathToFileURL(join(dir, 'packages/mcp-server/dist/gateway.js')))
  return source(GatewayManager.fromEnvironment({DSH_HOST_URL:url,DSH_RUN_JOURNAL_ENABLED:'false'}),name)
}

const assets = new Map([['/', ['index.html','text/html']],['/board.css',['board.css','text/css']],['/board.js',['board.js','text/javascript']]])
assets.set('/reasoning', ['reasoning.html','text/html'])
assets.set('/reasoning.js', ['reasoning.js','text/javascript'])
assets.set('/policy.json', ['../../packages/mcp-server/dist/reasoning-policy.json','application/json'])
export function serve(sources, file = preferencesFile) {
  return http.createServer(async (req, res) => {
    const host = '127.0.0.1:'+req.socket.localPort
    const origin = 'http://'+host
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return res.writeHead(403).end()
    try {
      if (req.url === '/api/preferences' && req.headers['x-dsh-board'] === '1') {
        res.setHeader('Content-Type','application/json; charset=utf-8')
        if (req.method === 'GET') return res.end(JSON.stringify(readPreferences(file)))
        // Only local preference changes. No endpoint accepts a prompt, workspace,
        // Host credentials, permissions, commands or a run control operation.
        if (req.method !== 'PUT' || req.headers.origin !== origin ||
            req.headers['content-type'] !== 'application/json') return res.writeHead(403).end()
        const chunks = []
        let bytes = 0
        for await (const chunk of req) {
          bytes += chunk.length
          if (bytes > 8192) return res.writeHead(413).end()
          chunks.push(chunk)
        }
        let updated
        try {
          updated = savePreferences(file, req.headers['if-match'], JSON.parse(Buffer.concat(chunks).toString()))
        } catch (e) {
          if (e instanceof SyntaxError || e.name === 'ZodError' || !e.code) return res.writeHead(400).end()
          throw e
        }
        if (!updated) return res.writeHead(409).end()
        return res.end(JSON.stringify(updated))
      }
      if (req.method !== 'GET') return res.writeHead(403).end()
      if (req.url === '/api/runs' && req.headers['x-dsh-board'] === '1') {
        const data = await Promise.all(sources.map(read => read()))
        res.setHeader('Content-Type','application/json; charset=utf-8')
        return res.end(JSON.stringify(data))
      }
      if (req.url === '/x65') {
        res.setHeader('Content-Type','text/html; charset=utf-8')
        return res.end(await preview())
      }
      const asset = assets.get(req.url)
      if (!asset) return res.writeHead(404).end()
      res.setHeader('Content-Type',asset[1]+'; charset=utf-8')
      res.end(await readFile(new URL(asset[0],import.meta.url)))
    } catch { res.writeHead(503).end() }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const env = process.env
  const sources = [await connect(fileURLToPath(new URL('../../',import.meta.url)),env.DSH_HOST_URL || 'http://127.0.0.1:8080','主机 A')]
  if (env.DSH_BOARD_SECONDARY_ROOT) sources.push(await connect(env.DSH_BOARD_SECONDARY_ROOT,env.DSH_BOARD_SECONDARY_URL,'主机 B'))
  const port = Number(env.DSH_BOARD_PORT || 18085)
  serve(sources).listen(port,'127.0.0.1',()=>console.log('DSH Gate · http://127.0.0.1:'+port+'/'))
}
