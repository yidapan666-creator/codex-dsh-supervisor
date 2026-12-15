// One JSON object per independently observed condition/repetition. No network calls.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const names=['A','B','C']
const median = list => {
  if (!list.length || list.some(x=>x==null)) return null
  const xs=[...list].sort((a,b)=>a-b)
  return (xs[Math.floor((xs.length-1)/2)]+xs[Math.floor(xs.length/2)])/2
}
const finite = x=>Number.isFinite(x)&&x>=0
export function compare(rows) {
  const groups=new Map()
  for (const row of rows) {
    const {task,trial,condition,commit,checks,seconds,passed,terminal,usd}=row
    if (typeof task!=='string' || typeof checks!=='string' || typeof commit!=='string' || !names.includes(condition) || !/^[\w-]{1,64}$/.test(task??'') || !Number.isSafeInteger(trial) || trial<1 ||
        !/^[0-9a-f]{40}$/.test(commit??'') || !/^[0-9a-f]{64}$/.test(checks??'') ||
        !finite(seconds) || typeof passed!=='boolean' || typeof terminal!=='string' || !terminal ||
        !(usd===null || finite(usd))) throw Error('Invalid benchmark row')
    const key=task+'/'+trial
    if (!groups.has(key)) groups.set(key,{commit,checks})
    const g=groups.get(key)
    if (g.commit!==commit || g.checks!==checks || g[condition]) throw Error('Mismatched or duplicate trial '+key)
    g[condition]=row
  }
  const paired=[], excluded=[]
  for (const [key,g] of groups) {
    if (names.some(n=>!g[n] || !['COMPLETED','FAILED','CANCELLED','ESCALATION_REQUIRED'].includes(g[n].terminal))) excluded.push(key)
    else paired.push(g)
  }
  const results=names.map(condition=>{
    const data=paired.map(g=>g[condition])
    const passed=data.filter(r=>r.passed && r.terminal==='COMPLETED' &&
      (condition!=='C' || r.handoff===true && r.turnEnded===true && r.childrenSettled===true)).length
    return {condition,passed,total:data.length,accuracy:data.length?passed/data.length:null,
      medianSeconds:median(data.map(x=>x.seconds)),medianBilledUSD:median(data.map(x=>x.usd))}
  })
  return {paired:paired.length,excluded,results}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const data=await readFile(process.argv[2],'utf8')
  console.log(JSON.stringify(compare(data.split(/\r?\n/).filter(l=>l.trim()).map(l=>JSON.parse(l))),null,2))
}
