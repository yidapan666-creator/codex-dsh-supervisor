// Codex stdio entry. Local budget observation uses the existing Host and permission policy.
import { connect, dir } from './runtime.mjs'
import { observeAdmissions, boundedDiscovery } from './link.mjs'

const deadline = setTimeout(()=>{console.error('Work Host unavailable. No task replayed.');process.exit(2)},15000)
const {serveStdio,createServer} = await import('../../packages/mcp-server/work-stdio.mjs')
const {manager,hostId} = await connect()
let budget
if (manager.prepare && manager.wait) {
  const {wireWork}=await import('./dispatch.mjs')
  budget=await import('./guard.mjs')
  budget.wireBudget(manager,dir,hostId)
  const repair=()=>{try {budget.resumeWatchers(dir)}catch {console.error('Work budget recovery unavailable')}}
  repair()
  setInterval(repair,25000).unref()
  wireWork(manager,dir,hostId)
}
observeAdmissions(manager,dir,hostId)
manager.runs = boundedDiscovery(()=>connect(true),hostId)
clearTimeout(deadline)
serveStdio(()=>{
  const server=createServer(manager,{requirePlanReview:true})
  budget?.registerBudget(server,manager,dir,hostId)
  return server
},{onerror:()=>console.error('Work MCP transport error')})
