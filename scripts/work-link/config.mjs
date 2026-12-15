import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { root, profile, local } from './runtime.mjs'
import { atomic, digest } from './link.mjs'

// Deliberately handle only the installed, single-line Gate TOML format.
// Preserve unrelated tables and the entire per-tool approval table verbatim.
export function migrated(text, repo, p) {
  const lines = text.split('\n')
  const gate = 'mcp_servers.dsh_gate'
  const env = gate+'.env'
  const prompt = gate+'.tools.dsh_answer_approval'
  const values = new Map()
  const sections = new Set()
  let section
  for (const [i,line] of lines.entries()) {
    const clean = line.trim()
    if (!clean || clean.startsWith('#')) continue
    if (clean.includes('"""') || clean.includes("'''")) throw Error('Multiline TOML needs manual review')
    if (clean.startsWith('[')) {
      section = clean.match(/^\[([\w.-]+)\]\s*(?:#.*)?$/)?.[1]
      if ([gate,env,prompt].includes(section)) {
        if (sections.has(section)) throw Error('Duplicate Gate table')
        sections.add(section)
      }
      continue
    }
    if (![gate,env,prompt].includes(section)) continue
    const m = /^\s*(\w+)\s*=\s*(.+)$/.exec(clean)
    if (!m) throw Error('Unsupported Gate config line')
    const key = section+'.'+m[1]
    if (values.has(key)) throw Error('Duplicate Gate setting')
    values.set(key,{i,line,value:m[2]})
  }
  const get = key => values.get(key)?.value
  if (!/^["']prompt["']\s*(#.*)?$/.test(get(prompt+'.approval_mode')||'')) throw Error('Manual approval must be preserved')
  if (!/^["'](?:[^"']+\/)?node["']\s*(#.*)?$/.test(get(gate+'.command')||'')) throw Error('Unknown MCP command')
  if (!/^\d+$/.test(get(gate+'.tool_timeout_sec')||'') || Number(get(gate+'.tool_timeout_sec'))<360)
    throw Error('Check MCP wait timeout before switching')
  if (!sections.has(env) || ['DSH_HOST_TOKEN','DSH_HOST_URLS'].some(k=>values.has(env+'.'+k)))
    throw Error('Unsupported Host override')
  const old = JSON.parse(get(gate+'.args')||'null')
  const entry = join(repo,'scripts/work-link/entry.mjs')
  if (!Array.isArray(old) || ![1,2].includes(old.length) || typeof old[0]!=='string' ||
      !(old[0]===entry || old[0].endsWith('/packages/mcp-server/dist/cli.js') && old.length===1 ||
        old[0].endsWith('/scripts/work.mjs') && old.length===2 && old[1]==='mcp')) throw Error('Unexpected Gate entry')
  function set(key,value) {
    const item = values.get(key)
    if (!item) throw Error('Missing '+key)
    lines[item.i] = key.split('.').at(-1)+' = '+JSON.stringify(value)
  }
  set(gate+'.args',[entry])
  set(env+'.DSH_HOST_URL',local(p.hostPort))
  const tokenPath=join(repo,'.dsh-state/host/auth.token')
  if (values.has(env+'.DSH_HOST_TOKEN_FILE')) set(env+'.DSH_HOST_TOKEN_FILE',tokenPath)
  else lines[values.get(env+'.DSH_HOST_URL').i]+='\nDSH_HOST_TOKEN_FILE = '+JSON.stringify(tokenPath)
  const launch = values.get(env+'.DSH_HOST_LAUNCH')
  if (launch) lines[launch.i] = '# Work Host managed separately. No automatic fallback.'
  // Keep custom policy, journal, budget and model choices intact. Translate
  // stock paths only, without changing the policy revision.
  const oldRoot = old[0].replace(/\/(packages\/mcp-server\/dist\/cli\.js|scripts\/work\.mjs|scripts\/work-link\/entry\.mjs)$/,'')
  for (const name of ['DSH_DECISION_POLICY_DIR','DSH_DECISION_POLICY_FILE','DSH_DECISION_SHADOW_POLICY_FILE','DSH_RUN_JOURNAL_DIR']) {
    const key = env+'.'+name
    if (!get(key)) continue
    const original = JSON.parse(get(key))
    if (original.startsWith(oldRoot+'/config/decision-policies') || original===oldRoot+'/.dsh-state/memory/runs')
      set(key,repo+original.slice(oldRoot.length))
  }
  return lines.join('\n')
}

async function main(command) {
  if (!['check','activate','rollback'].includes(command)) throw Error('Expected check, activate or rollback')
  const path = join(process.env.CODEX_HOME || join(homedir(),'.codex'),'config.toml')
  if (!(await lstat(path)).isFile() || await realpath(path)!==resolve(path)) throw Error('Use a regular config file')
  const before = await readFile(path,'utf8')
  const p = await profile()
  const repo = await realpath(root)
  const backup = path+'.work-link-backup'
  const unchanged = async ()=>{ if (await readFile(path,'utf8')!==before) throw Error('Config changed, aborting') }
  if (command==='rollback') {
    if (!(await lstat(backup)).isFile()) throw Error('Invalid backup')
    const saved = JSON.parse(await readFile(backup,'utf8'))
    if (saved.after!==digest(before) || migrated(saved.before,repo,p)!==before)
      throw Error('Config changed since activation. Preserve edits and reconcile manually.')
    await unchanged()
    await atomic(path,saved.before)
    console.log('Previous config restored. Reconnect the MCP client.')
    return
  }
  const after = migrated(before,repo,p)
  const status = JSON.parse(execFileSync(process.execPath,['scripts/work.mjs','status'],
    {cwd:repo,encoding:'utf8',timeout:20000}).split('\n')[0])
  const response = await fetch(local(p.boardPort)+'/api/desktop',{headers:{'X-DSH-Board':'1'},redirect:'error',signal:AbortSignal.timeout(5000)})
  if (!response.ok) throw Error('The configured board has not loaded the Work Link module')
  const view = await response.json()
  if (!status.instance || view.instance!==status.instance || view.version!==1 ||
      status.host!==local(p.hostPort) || status.board!==local(p.boardPort) ||
      ['mismatch','partial','offline','ambiguous'].includes(view.state)) throw Error('Board/Host mismatch')
  console.log('Verified',status.instance,status.board+'/desktop',before===after?'active':'ready')
  if (command==='check' || before===after) return
  const contents = JSON.stringify({before,after:digest(after)})
  try { await writeFile(backup,contents,{flag:'wx',mode:0o600}) }
  catch (e) {
    if (e.code!=='EEXIST') throw Error('Cannot create config backup ('+e.code+'). Original config unchanged.')
    if (!(await lstat(backup)).isFile() || await readFile(backup,'utf8')!==contents)
      throw Error('Backup already exists or cannot be created')
  }
  await unchanged()
  await atomic(path,after)
  console.log('Config saved. Reconnect the MCP client. Existing runs stay on their original Host.')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main(process.argv[2]??'check').catch(e=>{console.error('Configuration check failed:',e instanceof SyntaxError?'unsupported format':e.message);process.exitCode=1})
}
