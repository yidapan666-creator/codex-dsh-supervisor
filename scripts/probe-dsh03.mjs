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
