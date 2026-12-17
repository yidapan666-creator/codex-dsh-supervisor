import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const TRIAL_SESSION='offline-review-trial'
export const trialSkill=new URL('../../skills/dsh-plan-review-trial/SKILL.md',import.meta.url)
const sha256=data=>createHash('sha256').update(data).digest('hex')
const trialDigest=sha256('DSH Gate offline review fixture only')

export async function startOfflineReviewTrial({serveStdio,createServer}){
  // No Host connector or Work ledger is created, so these are offline guarantees,
  // not measurements obtained from a live user's provider, Host or ledger.
  const {DSH_GATE_COMPILED_BUILD_ID:gateBuildId}=await import('../../packages/dsh-supervisor-tools/dist/build-identity.js')
  const info=Object.freeze({
    admissionProfile:'preview-only', mode:'offline-preview', reviewAuthority:'conversation_only',
    hostUserConsentVerified:false, hostConnected:false, hostBuildId:null, gateBuildId,
    skillRevision:'sha256:'+sha256(readFileSync(trialSkill)), fixtureSessionId:TRIAL_SESSION,
    runDelta:0, reservationDelta:0, modelCallsUsed:0,
  })
  // This fixture does not implement any task, control, budget or network operation.
  const fixture={
    stopClients(){},
    prepare({sessionId,objective}){
      if(sessionId!==TRIAL_SESSION) throw Error('Use the offline-review-trial fixture session. No Host is connected.')
      return {sessionId,objective,projectDigest:trialDigest,fixture:true,modelCallsUsed:0}
    },
    runs(){return {entries:[],fixture:true,hostConnected:false}},
  }
  serveStdio(()=>{
    const server=createServer(fixture,{profile:'preview-only',requirePlanReview:true})
    server.registerTool('dsh_trial_status',{
      description:'Report the compiled Gate and bundled skill identities for this offline trial. No Host, budget ledger or provider exists in this profile.',
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true},
    },async()=>({structuredContent:info,content:[{type:'text',text:JSON.stringify(info)}]}))
    return server
  },{onerror:()=>console.error('Offline Work MCP transport error')})
}
