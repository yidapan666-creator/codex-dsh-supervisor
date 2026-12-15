// Prepare a review draft from a validated checkpoint. No promotion or execution.
import { sourceHash,checkMemory } from './notes.mjs'
import { digest } from './link.mjs'
import { projectMemory } from '../../packages/dsh-supervisor-tools/working-memory.mjs'
import { taskPacketEntries } from '../../packages/mcp-server/dist/fold.js'

export async function draftLesson(cwd,record,paths,task,now=Date.now()) {
  const fields=[record?.lesson,record?.evidence,record?.verification]
  if(fields.some(v=>typeof v!=='string'||v.length<16||v.length>384||
    /[\r\n<>]|sk-[A-Za-z0-9]|ghp_|Bearer\s|(?:key|token|password)\s*[:=]/i.test(v)))return
  const evidence=[]
  for(const file of [...new Set(paths)].slice(0,6)){
    try{evidence.push('- 证据 '+file+' '+await sourceHash(cwd,file))}catch{}
  }
  const date=t=>new Date(t).toISOString().slice(0,10)
  const markdown=['## WORK-'+task+' · 交付复核记录','核验日 '+date(now),'复核日 '+date(now+30*86400000),
    '结论 '+record.lesson,'依据 '+record.evidence,'验证 '+record.verification,
    '失效条件 证据文件、适用范围、运行环境或验收条件发生变化时重新核验。',...evidence].join('\n')
  const result=await checkMemory(markdown,date(now),p=>sourceHash(cwd,p))
  return result.records.length===1&&!result.rejected.length?markdown:undefined
}

export async function candidate(manager,row){
  if(!row?.closed||row.status!=='COMPLETED'||row.review!=='ACCEPTED'||!row.lesson||row.lesson.conflicts)return
  const address={sessionId:row.sid,runId:row.run}
  const o=await manager.recover(address)
  if(o.status!=='COMPLETED'||o.runId!==row.run||o.executionAuthority?.independentReview?.verdict!=='ACCEPTED')return
  const s=await manager.connection().refreshSession(row.sid)
  const p=taskPacketEntries(s.events).at(-1)
  if(!p||p.packet.runId!==row.run||digest(s.cwd)!==row.project)return
  const view=projectMemory(s.events,row.sid,row.run,p.seq)
  const entry=view.entries.at(-1)
  if(view.conflicts||view.revision!==row.lesson.revision||!entry?.lesson||digest(entry.lesson).slice(0,16)!==row.lesson.hash)return
  return draftLesson(s.cwd,entry,o.finalReview?.evidencePaths??[],row.group)
}
