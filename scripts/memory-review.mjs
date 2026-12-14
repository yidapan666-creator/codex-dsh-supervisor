// Explicit maintainer action. No worker, Host, or automatic task hook calls this.
import { readFile, lstat, realpath, open, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMemory, corpus, sourceHash } from './work-link/notes.mjs'
import { digest, atomic } from './work-link/link.mjs'

async function current(file) {
  try {
    const st = await lstat(file)
    if (!st.isFile() || st.size > 131072) throw Error('Invalid memory file')
    return await readFile(file,'utf8')
  } catch (e) { if (e.code==='ENOENT') return ''; throw e }
}

export async function accept(cwd, candidate, expected) {
  const root = await realpath(cwd)
  const target = join(root,'WORKING_MEMORY.md')
  const lock = target+'.lock'
  const handle = await open(lock,'wx',0o600)
  try {
    const old = await current(target)
    const check = markdown => checkMemory(markdown,undefined,name=>sourceHash(root,name))
    const proposal = await check(candidate)
    if (proposal.records.length!==1 || proposal.rejected.length || !candidate.startsWith('## '))
      throw Error('Expected one current, evidenced record')
    const record = proposal.records[0]
    const parts = old.split(/(?=^## )/m)
    const matches = parts.filter(p=>p.split('\n')[0].trim()==='## '+record.id)
    if (matches.length>1) throw Error('Duplicate memory ID')
    const next = matches.length ? parts.map(p=>p===matches[0]?record.text+'\n\n':p).join('') :
      [old.trimEnd(),record.text].filter(Boolean).join('\n\n')+'\n'
    if (Buffer.byteLength(next)>131072) throw Error('Memory size limit')
    const before = await corpus(root)
    if (before.state==='unavailable' || before.records.some(r=>r.source.path!=='WORKING_MEMORY.md' && r.id===record.id)
        || before.rejected.some(r=>r.title===record.id || (!r.title.startsWith('WORKING_MEMORY.md / ') && r.title.endsWith(' / '+record.id))))
      throw Error('Resolve conflicting or invalid memory before promotion')
    if (matches[0]?.trim()===record.text) return {changed:false, revision:digest(old)}
    if (expected!==digest(old) || await current(target)!==old) throw Error('Stale memory revision')
    await atomic(target,next)
    return {changed:true,revision:digest(next)}
  } finally { await handle.close(); await unlink(lock) }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [action, file, expected] = process.argv.slice(2)
  if (action==='revision') console.log(digest(await current('WORKING_MEMORY.md')))
  else if (action==='accept' && file && expected) console.log(await accept(process.cwd(),await readFile(file,'utf8'),expected))
  else throw Error('Use revision or accept <reviewed-record.md> <prior-file-sha256>')
}
