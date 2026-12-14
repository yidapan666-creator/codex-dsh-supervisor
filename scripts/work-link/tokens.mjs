import { connect,dir } from './runtime.mjs'
import { syncLedger } from './guard.mjs'
import { publish } from './budget-report.mjs'
const {manager,hostId}=await connect(true)
try{
  await syncLedger(manager,dir,hostId)
  const report=await publish(dir)
  console.log(JSON.stringify(report,null,2))
}finally{manager.stopClients()}
