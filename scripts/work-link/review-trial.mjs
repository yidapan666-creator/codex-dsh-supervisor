import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trialSkill } from './offline-review.mjs'

const gateRoot=fileURLToPath(new URL('../../',import.meta.url))
const node=(str)=>JSON.stringify(str) // quoted JSON strings are valid here as TOML basic strings
const only=async(path,body)=>writeFile(path,body,{flag:'wx',mode:0o600})
export async function createOfflineReviewWorkspace(path){
  if(!isAbsolute(path)) throw Error('Pass a new absolute folder for the offline trial.')
  const resolved=resolve(path)
  const dest=join(await realpath(dirname(resolved)),basename(resolved))
  const rel=relative(await realpath(gateRoot),dest)
  if(!rel || (!rel.startsWith('..'+sep) && rel!=='..' && !isAbsolute(rel))){
    throw Error('Create the trial outside the Gate checkout, in a new folder.')
  }
  await access(new URL('../../packages/mcp-server/dist/server.js',import.meta.url),constants.R_OK)
  await access(new URL('../../packages/dsh-supervisor-tools/dist/build-identity.js',import.meta.url),constants.R_OK)
  // mkdir without recursive intentionally refuses any existing destination.
  await mkdir(dest,{mode:0o700})
  await mkdir(join(dest,'.codex'),{mode:0o700})
  await mkdir(join(dest,'.agents','skills','dsh-plan-review-trial'),{recursive:true,mode:0o700})
  const config=[
    // Codex validates the transport even for a disabled registration. It must not point at a Host.
    '[mcp_servers.dsh_gate]','enabled = false','command = '+node(process.execPath),
    'args = ["--eval", "process.exit(1)"]','',
    '[mcp_servers.dsh_gate_trial]',
    'command = '+node(process.execPath),
    'args = ['+node(fileURLToPath(new URL('./entry.mjs',import.meta.url)))+']',
    'startup_timeout_sec = 20','tool_timeout_sec = 30','',
    '[mcp_servers.dsh_gate_trial.env]','DSH_GATE_WORK_PROFILE = "offline-preview"','',
  ].join('\n')
  await only(join(dest,'.codex','config.toml'),config)
  await only(join(dest,'.agents','skills','dsh-plan-review-trial','SKILL.md'),await readFile(trialSkill))
  await only(join(dest,'README.md'),[
    '# DSH Gate offline plan-review trial','',
    'This is a synthetic, isolated Codex workspace. It cannot dispatch to a DSH Host, write to a Work ledger, or call any DSH model.',
    'Trust and open this new folder in Codex. Ask:',
    '`$dsh-plan-review-trial` 只规划怎么检查试用 README 的两个风险，先看预览，不派发。','',
    'Use the trial status to verify the profile. Do not switch to a regular MCP server if the trial is unavailable.',
    'Review the plan, the open questions, and what would be sent. The displayed review version is not a user consent credential.',
    'Return to the original Codex workspace to leave the trial. Nothing was added to global configuration.',
  ].join('\n')+'\n')
  return dest
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==3){console.error('Usage: node scripts/work-link/review-trial.mjs /absolute/path/to/new-folder');process.exitCode=2}
  else createOfflineReviewWorkspace(process.argv[2]).then(path=>console.log(path)).catch(error=>{
    console.error(error instanceof Error?error.message:String(error));process.exitCode=1
  })
}
