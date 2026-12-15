import { connect,dir } from './runtime.mjs'
import { syncLedger } from './guard.mjs'
import { health } from './operations.mjs'
import { candidate } from './lessons.mjs'
import { readLedger } from './budget.mjs'
import { publish } from './budget-report.mjs'
const {manager,hostId}=await connect(true)
try{
  await syncLedger(manager,dir,hostId)
  const report=await publish(dir,await health())
  if(process.argv[2]==='lessons'){
    const rows=readLedger(dir).filter(r=>r.lesson&&r.review==='ACCEPTED').slice(-20)
    for(const row of rows){
      const draft=await candidate(manager,row)
      if(draft)console.log(draft+'\n')
    }
  }else console.log(JSON.stringify(report,null,2))
}finally{manager.stopClients()}
