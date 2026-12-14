// Run the candidate in fresh homes. Never forward model keys or user configuration.
import { mkdtemp, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'

const version = '0.3.0-rc.1'
const runtime = resolve(process.argv[2] ?? '.dsh-state/lab03/runtime')
const packages = join(runtime, 'node_modules/@deepseek-ai')
for (const name of ['dsh', 'dsh-sdk-client', 'dsh-client-connection']) {
  const pkg = JSON.parse(await readFile(join(packages, name, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@deepseek-ai/' + name)
  assert.equal(pkg.version, version)
  if (name === 'dsh-client-connection') assert.equal(pkg.exports['./network-client'], undefined,
    'Re-evaluate the network client migration before changing the pin')
}
const { HarnessClient } = await import(pathToFileURL(join(packages, 'dsh-sdk-client/lib/index.js')).href)
const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh03-probe-')))
try {
  const cwd = join(home, 'fresh')
  const saved = join(home, 'saved')
  await Promise.all([mkdir(cwd), mkdir(saved)])
  const session = randomUUID()
  for (const resume of [false, true]) {
    const client = new HarnessClient({
      processCwd: cwd, dshHome: join(home, 'state'), initializeTimeoutMs: 20000,
      env: { HOME: home, PATH: process.env.PATH, CHOKIDAR_USEPOLLING: '1', DSH_TELEMETRY_DISABLED: '1' },
    })
    try {
      const { serverInfo } = await client.initialize({
        cwd, provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high',
      })
      assert.equal(serverInfo.name, 'deepseek-harness-sdk-runtime')
      if (resume) await client.resumeSession(session)
      else await client.setWorkingDirectory(session, saved)
      assert.equal(await client.getWorkingDirectory(session), saved)
    } finally { await client.close() }
  }
  console.log(JSON.stringify({ version, sdkInitialize: true, restoredWorkingDirectory: true,
    modelInvoked: false, legacyNetworkClient: false, reviewedMigrationReady: false }))
} finally { await rm(home, { recursive: true, force: true }) }

// Use the pinned candidate's own wire validator. Feed synthetic page boundaries
// here so no live Host or provider is needed to exercise loss and replay.
const {assertSessionWireEvent} = await import(pathToFileURL(join(packages,
  'dsh-api-session-controller/lib/types/client/session-wire-event.js')).href)
const {journalWindow} = await import('./session-window.mjs')
const window = journalWindow('probe',assertSessionWireEvent)
const entry = seq => ({type:'event', event:{seq,time:seq,type:'fixture/record',data:{},ignorable:true}})
const page = (type,seqs,hasMore=false)=>window.apply('probe',{type,page:{records:seqs.map(entry),hasMore}})
page('replace',[3,4],true)
assert.throws(()=>window.history())
page('prepend',[0,1,2,3])
page('prepend',[0,1,2,3])
window.apply('probe',{type:'append',entry:entry(5)})
assert.deepEqual(window.history().map(e=>e.seq),[0,1,2,3,4,5])
assert.throws(()=>window.apply('probe',{type:'append',entry:entry(7)}))
assert.throws(()=>window.history())
assert.throws(()=>page('replace',[2,1]))
page('replace',[0,1])
assert.equal(window.history().length,2)
console.log('RC.1 wire replay, overlap, gap, order and replacement checks passed.')
