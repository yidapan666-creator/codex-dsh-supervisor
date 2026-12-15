import { taskPacketEntries } from '../../packages/mcp-server/dist/fold.js'
import { readProject } from './notes.mjs'
import { indexPath, record } from './delivery.mjs'
import { digest } from './link.mjs'

const marker='\n[work-link-v1] '
const policy='Use one original per deliverable within approved scope. Report its workspace-relative path in artifacts. Do not create an archive copy or extra checkout. No additional permissions.'
function suffix(projectDigest,base) {
  return marker+JSON.stringify({source:'Codex Work',projectDigest,base,policy})
}
export function wireWork(manager,dir,hostId,warn=msg=>console.error(msg)) {
  const prepare=manager.prepare.bind(manager), task=manager.task.bind(manager), wait=manager.wait.bind(manager)
  const snapshot=async id=>{
    const connection=manager.connection()
    const state=await connection.refreshSession(id)
    if(!state.cwd || connection.currentDescription()?.hostInstanceId!==hostId) throw Error('Work Host changed')
    return state
  }
  async function checked(input,state) {
    const original=await prepare(input)
    const {projectDigest:check,notes,state:status,omitted,excluded}=await readProject(state.cwd,input.objective,input.sessionId)
    const base=original.projectDigest
    const projectDigest=digest(JSON.stringify(['work-link-v1',base,check]))
    return {base,view:{...original,projectDigest,notes,state:status,omitted,excluded,
      work:{source:'Codex Work',deliveryIndex:indexPath(dir),policy,
        documents:'For new documents agree on deliverables/<taskId>/ once, unless the user supplied a path. Set allowedScope to that folder only when authorized. Reuse originals for review. No checkout needed.',
        code:'Use an isolated checkout for code changes. Preserve the baseline, verify the diff and test before integrating.',
        review:'Checked notes are local evidence. Include only authorized context. Verify original files independently after dsh_wait.'}}}
  }
  manager.prepare=async input=>(await checked(input,await snapshot(input.sessionId))).view
  manager.task=async input=>{
    if(input.parentRunId || !input.projectDigest || !input.sessionId) return task(input)
    const state=await snapshot(input.sessionId)
    const prior=input.requestId && taskPacketEntries(state.events).find(({packet:p})=>
      p.schemaVersion===2 && p.sessionId===input.sessionId && p.requestId===input.requestId)?.packet
    let base
    if(prior) {
      // Replay must use the original bindings even after a restart or evidence change.
      if(!prior.context?.includes(marker)) return task(input)
      base=prior.sharedContext?.projectDigest
      if(!base || !prior.context.endsWith(suffix(input.projectDigest,base))) throw Error('Work receipt mismatch')
    } else {
      const result=await checked({sessionId:input.sessionId,objective:input.objective,
        reasoning:input.reasoning,maxDirectChildren:input.authority?.maxDirectChildren},state)
      base=result.base
      if(input.projectDigest===base) return task(input) // pre-upgrade preparation
      if(input.projectDigest!==result.view.projectDigest) throw Error('Work evidence changed. Run dsh_prepare again.')
    }
    const context=(input.context??'')+suffix(input.projectDigest,base)
    if(context.length>32768) throw Error('Shorten task context to leave space for the Work receipt')
    return task({...input,context,projectDigest:base})
  }
  manager.wait=async input=>{
    const result=await wait(input)
    if(result.status!=='COMPLETED' || result.hostInstanceId!==hostId ||
       result.sessionId!==(input.sessionId??input.taskId) || !result.runId ||
       (input.runId && result.runId!==input.runId)) return result
    let timer
    try {
      const state=await Promise.race([snapshot(result.sessionId),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Snapshot timeout')),2000)})])
      const key=digest(hostId+':'+result.runId).slice(0,20)
      await record(dir,{key,cwd:state.cwd,artifacts:result.artifacts,
        truncated:result.handoffTruncated?.fields?.includes('artifacts')})
    } catch {warn('Delivery index unavailable. Keep the original receipt. Do not redispatch.')}
    finally {clearTimeout(timer)}
    return result
  }
  return manager
}
