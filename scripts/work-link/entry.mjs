// Codex stdio entry. Work and the explicitly offline review trial are distinct.
import { connect, dir } from './runtime.mjs'
import { observeAdmissions, boundedDiscovery } from './link.mjs'
import { startOfflineReviewTrial } from './offline-review.mjs'
import { registerCloseout } from './closure.mjs'

const profile=process.env.DSH_GATE_WORK_PROFILE??'supervised'
if(!['supervised','offline-preview'].includes(profile)) throw Error('Unknown DSH Gate Work profile')
const deadline=setTimeout(()=>{console.error('Work MCP unavailable. No task replayed.');process.exit(2)},15000)
const {serveStdio,createServer}=await import('../../packages/mcp-server/work-stdio.mjs')
if(profile==='offline-preview'){
  clearTimeout(deadline)
  await startOfflineReviewTrial({serveStdio,createServer})
}else{
  const {manager,hostId}=await connect()
  let budget
  if(manager.prepare&&manager.wait){
    const {wireWork}=await import('./dispatch.mjs')
    budget=await import('./guard.mjs')
    budget.wireBudget(manager,dir,hostId,undefined,{requireCallerRequestId:true})
    const repair=()=>{try{budget.resumeWatchers(dir)}catch{console.error('Work budget recovery unavailable')}}
    repair()
    setInterval(repair,25000).unref()
    wireWork(manager,dir,hostId)
  }
  observeAdmissions(manager,dir,hostId)
  manager.runs=boundedDiscovery(()=>connect(true),hostId)
  clearTimeout(deadline)
  serveStdio(()=>{
    const server=createServer(manager,{requirePlanReview:true,profile:'supervised'})
    budget?.registerBudget(server,manager,dir,hostId)
    if(budget)registerCloseout(server,dir,hostId)
    return server
  },{onerror:()=>console.error('Work MCP transport error')})
}
