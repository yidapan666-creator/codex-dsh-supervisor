// Per-run observer survives stdio disconnects. The lease prevents competing
// observers from issuing commands after a new one takes over.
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
let delay=10000
while(current(r=>{r.lease=Date.now()+45000;return true})){
  let manager,expired=false,timer
  try{
    const check=async()=>{
      const connected=await connect(true)
      manager=connected.manager
      if(expired){manager.stopClients();return}
      const report=await syncLedger(manager,dir,connected.hostId)
      if(expired)return
      const r=current(row=>row)
      if(!r)return
      const e=report.entries.find(x=>x.sessionId===r.sid&&x.runId===r.run)
      if(!e)throw Error('Run unavailable')
      const action=await protect(manager,connected.hostId,r,e,Date.now(),()=>!expired&&!!current(x=>x.lease>Date.now()))
        .catch(()=>({control:'STOP_FAILED'}))
      if(!expired)current(row=>{
        Object.assign(row,action,{monitorFailures:0,heartbeat:Date.now()})
        delete row.retryAt
      })
    }
    await Promise.race([check(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timed out')),30000)})])
    delay=10000
  }catch{
    current(row=>{
      row.monitorFailures=(row.monitorFailures??0)+1
      delay=Math.min(60000,5000*2**Math.min(row.monitorFailures,4))
      row.retryAt=Date.now()+delay
    })
  }finally{expired=true;clearTimeout(timer);manager?.stopClients()}
  await publish(dir).catch(()=>{})
  if(!current(row=>{row.lease=Date.now()+delay+35000;return true}))break
  await sleep(delay)
}
