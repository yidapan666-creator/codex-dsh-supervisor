// A task-scoped observer independent of the stdio client's lifetime. Never restart a Host.
import { setTimeout as sleep } from 'node:timers/promises'
import { connect, dir } from './runtime.mjs'
import { transact } from './budget.mjs'
import { syncLedger, protect } from './guard.mjs'
import { publish } from './budget-report.mjs'

const [id,ticket]=process.argv.slice(2)
const current=fn=>transact(dir,rows=>{
  const r=rows.find(x=>x.id===id&&x.ticket===ticket)
  if(!r||r.closed||!r.managed)return
  return fn(r)
})
let errors=0
while(current(r=>{r.lease=Date.now()+45000;return true})){
  let manager
  const timer=setTimeout(()=>process.exit(2),30000)
  try{
    const connected=await connect(true)
    manager=connected.manager
    const report=await syncLedger(manager,dir,connected.hostId)
    const r=current(row=>row)
    if(r){
      const e=report.entries.find(x=>x.sessionId===r.sid&&x.runId===r.run)
      if(!e)throw Error('Run unavailable')
      const action=await protect(manager,connected.hostId,r,e).catch(()=>({control:'STOP_FAILED'}))
      if(action)current(row=>Object.assign(row,action))
    }
    await publish(dir)
    errors=0
    if(!r)break
  }catch{
    if(++errors>=6)break
  }finally{clearTimeout(timer);manager?.stopClients()}
  await sleep(10000)
}
current(r=>{r.lease=0})
