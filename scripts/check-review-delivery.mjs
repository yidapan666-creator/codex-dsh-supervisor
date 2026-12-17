// Read-only public identities and a local fixture, not an install or live Host probe.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DSH_PINNED_COMMIT } from './dsh-gate-lib.mjs'
import { DSH_GATE_BUILD_ID } from '../packages/dsh-supervisor-tools/build-identity.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
const nodeSupported = (major === 22 && minor >= 19) || major >= 24
// Do not forward credentials, NODE_OPTIONS, or runtime defaults to the Node children.
const nodeEnv = { PATH: '/usr/bin:/bin' }
function check(command, args, env = nodeEnv) {
  try {
    return execFileSync(command, args, {
      cwd: root, env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
      timeout: 20_000, maxBuffer: 1024 * 1024,
    }).trim()
  } catch {
    return undefined
  }
}
const sha = check('git', ['rev-parse', '--verify', 'HEAD'])
const sourceTreeClean=check('git',['--no-optional-locks','status','--porcelain','--untracked-files=normal'])===''
const skillHash=name=>createHash('sha256').update(readFileSync(new URL('../skills/'+name+'/SKILL.md',import.meta.url))).digest('hex')
const sourceBuild = check(process.execPath, ['scripts/update-build-identity.mjs', '--check'])
const compiledBuild = check(process.execPath, [
  '--input-type=module', '--eval',
  "import { DSH_GATE_COMPILED_BUILD_ID as id } from './packages/dsh-supervisor-tools/dist/build-identity.js'; console.log(id)",
])
const fixture = nodeSupported && sourceBuild === DSH_GATE_BUILD_ID && compiledBuild === DSH_GATE_BUILD_ID
  ? check(process.execPath, ['--test', '--test-name-pattern=offline profile', 'scripts/work-link/review-trial.test.mjs'])
  : undefined
const report = {
  scope: 'offline_fixture_only',
  gateCommit: /^[a-f0-9]{40}$/.test(sha ?? '') ? sha : null,
  sourceTreeClean,
  dshExpectedPin: DSH_PINNED_COMMIT,
  supervisorSkillSha256: skillHash('codex-dsh-supervisor'),
  trialSkillSha256: skillHash('dsh-plan-review-trial'),
  node: process.versions.node,
  nodeSupported,
  gateExpectedBuild: DSH_GATE_BUILD_ID,
  sourceBuildMatches: sourceBuild === DSH_GATE_BUILD_ID,
  compiledBuildMatches: compiledBuild === DSH_GATE_BUILD_ID,
  offlinePreviewAndDispatchRejectionVerified: !!fixture && /tests 1\b/.test(fixture) && /pass 1\b/.test(fixture),
  liveHostConnectionVerified: false,
}
console.log(JSON.stringify(report, null, 2))
if (!report.gateCommit || !report.sourceTreeClean || !report.offlinePreviewAndDispatchRejectionVerified) process.exitCode = 1
