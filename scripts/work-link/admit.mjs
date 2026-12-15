import { AsyncLocalStorage } from 'node:async_hooks'
import { reserve,transact } from './budget.mjs'

// Run gateway validation before charging. Recheck the quote inside the SQLite
// transaction immediately before invoking the sole Work Host transport.
export function gateAdmissions(connection,dir) {
  const scope=new AsyncLocalStorage()
  const send=connection.admitTask?.bind(connection)
  if(send)connection.admitTask=async wire=>{
    const state=scope.getStore()
    if(!state||wire.sessionId!==state.quote.sid||wire.requestId!==state.quote.request)
      throw Error('Unbound Work admission')
    return state.submit(()=>send(wire))
  }
  return async(order,task)=>{
    const quote=transact(dir,rows=>reserve([...rows],order))
    const submit=async perform=>{
      const fresh=transact(dir,rows=>{
        const exists=rows.some(x=>x.id===quote.id)
        const current=reserve(rows,order)
        if(current.limit!==quote.limit||current.group!==quote.group||current.children!==quote.children)
          throw Error('Budget changed before admission. Prepare again.')
        if(!current.run){
          current.attempts=(current.attempts??0)+1
          current.status='RESERVED'
        }
        return !exists
      })
      try{return await perform()}
      catch(error){
        transact(dir,rows=>{
          const r=rows.find(x=>x.id===quote.id)
          if(!r||r.run||r.closed)return
          // Transport failures, concurrent retries and malformed responses may
          // conceal a durable commit. A timeout never proves non-admission.
          if(fresh&&r.attempts===1&&/^(BAD_REQUEST|SESSION_BUSY|SESSION_NOT_ATTACHED|WRITER_CONFLICT):/.test(error.message)){
            r.closed=Date.now()
            r.status='DECLINED'
          }else r.status='UNCERTAIN'
          r.checked=Date.now()
        })
        throw error
      }
    }
    const run=()=>task(quote)
    return send?scope.run({quote,submit},run):submit(run)
  }
}
