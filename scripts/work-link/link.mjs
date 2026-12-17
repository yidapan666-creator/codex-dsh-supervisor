import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

export const digest = value => createHash('sha256').update(value).digest('hex')
const hostPattern = /^[0-9a-f]{16}$/
const keyPattern = /^[0-9a-f]{20}$/
export const isPin = p => typeof p?.instance === 'string' && hostPattern.test(p.instance) &&
  typeof p.key === 'string' && keyPattern.test(p.key)

export function pinFor(receipt, input, hostId) {
  if (receipt?.accepted !== true || receipt.hostInstanceId !== hostId || !hostId ||
      !input.sessionId || receipt.sessionId !== input.sessionId || !receipt.requestId ||
      (input.requestId && receipt.requestId !== input.requestId) || !receipt.runId ||
      receipt.boardKey !== digest(hostId+':'+receipt.runId).slice(0,20)) {
    throw Error('Unverified task receipt')
  }
  return {instance:digest(hostId).slice(0,16),key:receipt.boardKey}
}

export async function atomic(file, bytes) {
  const tmp = file+'.'+randomUUID()+'.tmp'
  try {
    await writeFile(tmp,bytes,{flag:'wx',mode:0o600})
    await rename(tmp,file)
  } finally { await rm(tmp,{force:true}) }
}

const pointer = dir => join(dir,'desktop-receipt.json')
export async function readPin(dir) {
  try {
    const p = JSON.parse(await readFile(pointer(dir),'utf8'))
    if (isPin(p)) return {instance:p.instance,key:p.key}
    throw Error('Malformed local receipt')
  } catch (e) {
    if (e.code==='ENOENT') return null
    throw e
  }
}

// Preserve the original admission, including every approval, budget and error.
// A display failure after admission must never turn success into a retry.
export function observeAdmissions(manager, dir, hostId, warn = msg=>console.error(msg)) {
  const task = manager.task.bind(manager)
  manager.task = async input => {
    const receipt = await task(input)
    try {
      const pin = pinFor(receipt,input,hostId)
      // An idempotent retry of an old request must not steal focus.
      if (!receipt.reconciled) await atomic(pointer(dir),JSON.stringify(pin))
    } catch {
      warn('Gate admission returned. Display unavailable. Reconcile using the receipt, do not retry.')
    }
    return receipt
  }
  return manager
}

export function selectSnapshot(host, pin) {
  if (!host?.online) return {state:'offline'}
  if (!pin) return {state:'empty'}
  if (!isPin(pin) || host.instance !== pin.instance) return {state:'mismatch'}
  if (host.partial || !Array.isArray(host.runs)) return {state:'partial'}
  const matches = host.runs.filter(r=>r.id===pin.key)
  if (matches.length!==1) return {state:matches.length ? 'ambiguous' : 'missing'}
  const row = matches[0]
  // Only show fields already redacted by the board projection.
  return {state:'linked',pin:{instance:pin.instance,key:pin.key},
    run:{label:row.label,status:row.status,executing:row.executing===true,verdict:row.verdict,
      missing:row.missing,
      mode:['reviewed','delegated','legacy'].includes(row.mode)?row.mode:null,
      lastHostEventAt:Number.isFinite(row.lastHostEventAt)?row.lastHostEventAt:null,
      rootUsageObservedAt:Number.isFinite(row.rootUsageObservedAt)?row.rootUsageObservedAt:null,
      rootTokens:Number.isSafeInteger(row.rootTokens)&&row.rootTokens>=0?row.rootTokens:null,
      items:row.items.map(({id,title,message,time})=>({id,title,message,time}))}}
}

// A hung read must not occupy the control connection or trigger a second admission.
// Give discovery its own client. Closing it cannot cancel a wait or an approval.
export function boundedDiscovery(open, hostId, timeoutMs=15000) {
  let pending
  return () => {
    if (pending) return pending
    let expired = false, client, timer
    const deadline = new Promise((_,reject)=>{
      timer = setTimeout(()=>{
        expired = true
        reject(Error('DSH Host discovery timed out. Preserve the original receipt and reconcile.'))
      },timeoutMs)
    })
    const read = async () => {
      const result = await open()
      client = result.manager
      if (expired) { client.stopClients(); return }
      if (result.hostId!==hostId) throw Error('DSH Host changed. Reconnect before discovery.')
      const report = await client.runs(false)
      if (client.connection().currentDescription()?.hostInstanceId!==hostId ||
          report.entries.some(row=>row.hostInstanceId!==hostId)) throw Error('DSH Host changed during discovery.')
      return report
    }
    pending = Promise.race([read(),deadline]).finally(()=>{
      clearTimeout(timer)
      pending = undefined
      client?.stopClients()
    })
    return pending
  }
}
