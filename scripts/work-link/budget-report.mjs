import { describe } from './insights.mjs'
import { join } from 'node:path'
import { atomic } from './link.mjs'
import { totals, today, day, transact } from './budget.mjs'

import { page } from './render-tokens.mjs'
export { page }
export function level(r){
  const ratio=r.used/r.limit
  return ratio>=1?'已耗尽':ratio>=0.9?'立即收尾':ratio>=0.7?'暂停扩展':ratio>=0.5?'复核进度':'正常'
}
export function summary(rows,now=Date.now()){
  const daily=today(rows,now)
  const tasks=[...rows].sort((a,b)=>Number(!!a.closed)-Number(!!b.closed)||b.started-a.started).slice(0,100).map(r=>{
    const group=totals(rows.filter(q=>q.group===r.group))
    return {...describe(r,now),review:r.review,quality:r.quality,children:r.childrenState,model:r.model,
      lessonCandidate:r.lesson,steps:r.steps,tools:r.tools,lastAction:r.lastAction,actionAt:r.actionAt,
      project:r.project?.slice(0,10),original:r.group,run:r.run?.slice(0,8),tier:r.tier,limit:r.limit,used:r.used,
      remaining:Math.max(0,r.limit-r.used),held:r.closed?0:Math.max(0,r.limit-r.used),
      originalLimit:r.cap,originalUsed:group.used,originalAvailable:Math.max(0,r.cap-group.committed),
      started:r.started,buckets:r.buckets,sessions:r.sessions,status:r.status,level:level(r),
      cause:r.cause,control:r.control,closed:!!r.closed,checked:r.checked}
  })
  const costs=rows.filter(r=>!r.closed||day(r.closed)===daily.date).filter(r=>r.used).map(r=>describe(r,now).cnyRange)
  daily.cnyRange=costs.includes(null)?null:[0,1].map(i=>costs.reduce((sum,c)=>sum+c[i],0))
  return {daily,tasks,asOf:now}
}
export async function publish(dir,health){
  const report=transact(dir,rows=>summary(rows))
  if(health)report.health=health
  await atomic(join(dir,'work-tokens.html'),page(report))
  return report
}
