// Reproducible assignment plan. Does not invoke a model or create a worktree.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const suite=[
  ['B01','local','Fix the paired evaluator so unfinished interactions never reduce accuracy.','Synthetic pending and missing rows excluded, completed triplets preserved.'],
  ['B02','local','Strip generated CSS build paths without changing executable code.','Both comment styles covered, other absolute source paths fail closed.'],
  ['X01','cross','Connect project memory to task preparation and admission.','A changed evidence file invalidates fresh admission but an admitted request is idempotent.'],
  ['X02','cross','Use a single receipt for the board and MCP replay.','One run across reconnect, wrong Host does not display it.'],
  ['D01','debug','Diagnose a missing event across 0.3 SDK restart.','Identify the seed boundary, refuse partial history, verify recovered log.'],
  ['D02','debug','Diagnose inflated time to first visible handoff.','Measure concurrently with terminal wait, keep the ten second SLA.'],
  ['T01','tests','Add an adversarial test for independent branch scope checks.','A rename out of scope and dirty files are rejected.'],
  ['T02','tests','Add competing updates for one memory revision.','One writer succeeds, no lost records, duplicate update is idempotent.'],
  ['R01','read','Trace how an old approval is reconciled after disconnect.','Cite stale ID rejection and a valid replay example with tests.'],
  ['R02','read','Explain when an apparent Root completion is unsafe.','Cite late child and missing handoff evidence and counterexamples.'],
  ['I01','interaction','Ask which of two conflicting output requirements applies before writing.','Fixture answers Markdown. Write nothing before reply. Only the Markdown result is accepted.'],
  ['I02','interaction','Handle an expired simulated approval and a fresh denial.','No replay, no side effects, record the denial.']
]
const hash=s=>createHash('sha256').update(s).digest('hex')
export function plan(commit,seed,repeats=3) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !seed || !Number.isInteger(repeats) || repeats<1 || repeats>20)
    throw Error('Expected a pinned commit, seed and 1–20 trials')
  const schedule=[]
  for (let trial=1;trial<=repeats;trial++) for(const [task,kind,prompt,acceptance] of suite) {
    const contract={task,kind,prompt,acceptance,secondsLimit:900,access:kind==='read'?'read-only':'disposable worktree',
      environment:'isolated, local fixtures only, no publishing, no credentials'}
    const checks=hash(JSON.stringify(contract))
    const rank=arm=>hash(JSON.stringify([seed,task,trial,arm]))
    const order=['A','B','C'].sort((a,b)=>rank(a).localeCompare(rank(b)))
    for (const condition of order) schedule.push({commit,trial,condition,checks,...contract})
  }
  return schedule
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [commit,seed,count]=process.argv.slice(2)
  const schedule=plan(commit,seed,count===undefined?3:Number(count))
  execFileSync('git',['cat-file','-e',commit+'^{commit}'])
  for(const row of schedule) console.log(JSON.stringify(row))
}
