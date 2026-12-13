// Local preview with the exact compiler used by dsh_task. No Host or provider calls.
import { readFile } from 'node:fs/promises'
import { normalizeExecutionBrief } from '../packages/mcp-server/dist/task-prompt.js'
const [path, option] = process.argv.slice(2)
if (!path || (option && option !== '--legacy')) throw new Error('Usage: node scripts/compile-brief.mjs BRIEF.json [--legacy]')
const input = JSON.parse(await readFile(path, 'utf8'))
if (!input || typeof input !== 'object') throw new Error('Expected an executionBrief object')
const {workstreams, integration, reviewEverySteps, deliverable} = normalizeExecutionBrief('', input)
if (option === '--legacy' && deliverable) throw new Error('Legacy output cannot enforce prepared deliverables')
const result = { workstreams, integration, ...(option === '--legacy' ? {} : { reviewEverySteps, deliverable }) }
const count = workstreams.reduce((n,w)=>n+w.doneWhen.length,0)
console.error(workstreams.length+' streams / '+count+' criteria / '+Buffer.byteLength(JSON.stringify(result))+' bytes')
if (option === '--legacy' && reviewEverySteps !== undefined) console.error('Legacy mode uses the installed review interval. Submit with reviewed supervision.')
console.log(JSON.stringify(result,null,2))
