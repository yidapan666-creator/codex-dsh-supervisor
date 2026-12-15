import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { reasoningInput, requestedPlan, type ReasoningInput } from './reasoning.js'

// Local to this Gate installation. A delegated workspace must not select a
// preferences file, grant permissions or submit a task through the board.
export const preferencesFile = fileURLToPath(new URL('../../../.dsh-state/chat-preferences.json',import.meta.url))
const preferences = z.object({
  reasoning:reasoningInput,
  maxDirectChildren:z.number().int().min(0).max(64),
  maxTokens:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict()
export type ChatPreferences = z.infer<typeof preferences>
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function parse(value:unknown) {
  const p = preferences.parse(value)
  if (!p.reasoning.profile || /(?:Bearer\s+|(?:token|password|api[_-]?key)\s*[:=]|sk-|ghp_|github_pat_)/i.test(p.reasoning.reason ?? '')) {
    throw new Error('Expected a profile and public reason')
  }
  requestedPlan(p.reasoning,p.maxDirectChildren)
  return p
}

export function readPreferences(file:string) {
  let saved:ChatPreferences | null = null
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 8192) throw new Error('Invalid preferences file')
    saved = parse(JSON.parse(readFileSync(file,'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not verify saved chat preferences')
  }
  return {saved,revision:hash(saved)}
}

// One local board serializes the check and atomic replacement. Stale tabs
// must reload. Reset removes only this installation's preference record.
export function savePreferences(file:string, revision:string, value:unknown) {
  if (readPreferences(file).revision !== revision) return undefined
  if (value === null) rmSync(file,{force:true})
  else {
    const saved = parse(value)
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    const tmp = file+'.'+randomUUID()+'.tmp'
    try {
      writeFileSync(tmp,JSON.stringify(saved)+'\n',{mode:0o600,flag:'wx'})
      renameSync(tmp,file)
    } finally { rmSync(tmp,{force:true}) }
  }
  return readPreferences(file)
}

export function bindPreferences(digest:string, saved:ChatPreferences|null) {
  return saved ? hash([digest,saved]) : digest
}

// A named preset replaces the old model choices. A field-only override
// changes just that field. A user-specified budget applies independently.
export function chatPlan(saved:ChatPreferences|null, input?:ReasoningInput, cap?:number) {
  const base = input?.profile ? null : saved
  if (!base) return requestedPlan(input ?? {},cap)
  const limit = cap ?? base.maxDirectChildren
  const options = base.reasoning
  const newPro = (input?.root?.model === 'deepseek-v4-pro' && options.root?.model !== 'deepseek-v4-pro')
    || (input?.worker?.model === 'deepseek-v4-pro' && options.worker?.model !== 'deepseek-v4-pro')
  return requestedPlan({
    ...options,...input,
    ...(newPro ? {reason:input?.reason} : {}),
    supervisor:{...options.supervisor,...input?.supervisor},
    root:{...options.root,...input?.root},
    worker:limit ? {...options.worker,...input?.worker} : input?.worker,
  },limit)
}
