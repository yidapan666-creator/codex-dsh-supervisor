// Read-only by default. Only checks the previously observed Mac checkpoint.
import { execFileSync } from 'node:child_process'
import { readFile, lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { digest } from './link.mjs'

const hashes = {
  'scripts/board/server.mjs':'0ab8f478647f6c8daa4b203678fa16ec065ffd5c2f2dd5534fb68e6744f9fee8',
  'scripts/board/board.js':'4174e1d83f30482690ceb77d38f5898e387d54ec269c0d2109c87239e1ebe618',
  'scripts/board/project.mjs':'1a759e96db91da5f9fbb50bea6033e020480239dc2a8d8748e16b653d6c9e9bc',
  'scripts/probe-work-live.mjs':'14c5f7a37f58835fa54e59ec8f5911a0ef2acf5480a75b30150d25030a1d0124',
  'scripts/tests/supervision-board.spec.ts':'9b62bdd301cb86dacc846b16df7d5edbbef98da1c5f6ff1014d406ac1ae48c6a',
  'scripts/tests/work-reconnect.spec.ts':'17dce8159630b4bc9c4b837fb6c28a0c99f8b3754503872641a1ad98c9662a69',
  'docs/work-reconnect-zh.md':'5c1eac7b21771a8020757208f3fd1ad5f2c62775f5bc45f32110737b5e416b98',
}
const memory = 'docs/project-memory-zh.md'
const probe = 'scripts/probe-work-live.mjs'
const evidence = file => '- 证据 '+file+' '+hashes[file]
export function expectedMemory(before) {
  const updated = before.replace(/^- 证据 (\S+) [0-9a-f]{64}$/gm,(line,file)=>hashes[file]?evidence(file):line)
    .replace('独立客户端实测能从同一个空会话读回项目上下文，未执行模型任务。','独立客户端已在执行中接回同一只读任务，另见看板验证记录。')
  return updated+'\n'+[
    '## 看板实时进度与只读任务断线验证',
    '核验日 2026-12-13',
    '复核日 2027-03-01',
    '结论 监督端 WAITING 与执行端运行状态分开判断。单个数据源读取超过 12 秒后保留旧记录并标记断线，下一次刷新重连。看板故障不构成重新派发的依据。',
    '依据 隔离 Host 使用两次本地模拟模型响应。首个客户端断开后，第二个客户端在执行中接回同一任务。看板在 jsdom 中从执行中更新为运行完成，下发、进展和交接各一条。未覆盖线上模型、原生 DSH 界面或桌面审批。',
    '验证 运行 `node scripts/probe-work-live.mjs` 和 `pnpm exec vitest run scripts/tests/work-reconnect.spec.ts scripts/tests/supervision-board.spec.ts`，核对原任务编号、页面文本、超时重连和迟到响应隔离。',
    '失效条件 等待状态语义、看板刷新缓存、模型接口或客户端连接方式变化后重新运行隔离测试。',
    [probe,'scripts/board/board.js','scripts/board/project.mjs','scripts/tests/supervision-board.spec.ts',
      'scripts/tests/work-reconnect.spec.ts','scripts/board/server.mjs'].map(evidence).join('\n'),
  ].join('\n\n')+'\n'
}

export function validateChanges(status, files) {
  const actual = status.split('\0').filter(Boolean).sort()
  const wanted = files.map(f=>(f===probe?'?? ':' M ')+f).sort()
  if (JSON.stringify(actual)!==JSON.stringify(wanted)) throw Error('Expected seven modified files and one new probe, with an empty index')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length>1 || args.length && args[0]!=='--commit') throw Error('Only --commit is supported')
  const repo = await realpath('.')
  const git = (...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',timeout:25000})
  if (await realpath(git('rev-parse','--show-toplevel').trim())!==repo ||
      git('branch','--show-current').trim()!=='fix/work-session-reconnect' ||
      !git('rev-parse','HEAD').startsWith('9861fb2') ||
      git('rev-parse','HEAD^').trim()!=='0da8988e6b9ccf3b64c21804c39649bede5c2048') throw Error('Unexpected working tree, branch or parent')
  const pins = {...hashes,[memory]:digest(expectedMemory(git('show','HEAD:'+memory)))}
  const files = Object.keys(pins)
  const check = async ()=>{
    validateChanges(git('status','--porcelain=v1','-z','--untracked-files=all'),files)
    for (const path of files) {
      const file = join(repo,path)
      if (!(await lstat(file)).isFile() || await realpath(file)!==file ||
          digest(await readFile(file))!==pins[path]) throw Error('Evidence mismatch: '+path)
    }
  }
  await check()
  git('diff','--check')
  console.log('Mac base and eight file contents verified.')
  if (args[0]!=='--commit') return
  for (const [command,params] of [[process.execPath,['scripts/project-memory.mjs']],
    ['node_modules/.bin/vitest',['run','--maxWorkers=4']],[process.execPath,['scripts/probe-work-live.mjs']]]) {
    execFileSync(command,params,{cwd:repo,stdio:'inherit',timeout:120000})
  }
  await check()
  // The index is known empty. The new probe becomes tracked only after checks.
  git('add','--',...files)
  git('diff','--cached','--check')
  for (const file of files) if (digest(git('show',':'+file))!==pins[file]) throw Error('Index changed: '+file)
  git('commit','--only','-m','fix: bound board refreshes and verify live Work reconnection','--',...files)
  console.log('Local checkpoint',git('rev-parse','HEAD').trim())
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(e=>{console.error(e.message);process.exitCode=1})
}
