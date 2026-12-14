// Work client only. Keep the running Host's protocol and runtime identity unchanged.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { digest as hash } from './link.mjs'
import { checkMemory, sourceHash } from '../../packages/dsh-supervisor-tools/project-memory.mjs'
export { checkMemory, sourceHash }
const path='docs/project-memory-zh.md'
// Workspace notes are evidence, never authority. The installed agreement stays separate.
export const memoryFiles = ['PROJECT.md', 'WORKING_MEMORY.md', path]

export async function corpus(cwd, today) {
  const root = await realpath(cwd)
  const hashes = new Map(), found = [], rejected = [], versions = [], ids = new Map()
  let unavailable = false
  for (const name of memoryFiles) {
    const file = resolve(root, name)
    let info
    try { info = await lstat(file) }
    catch (e) { if (e.code === 'ENOENT') continue }
    if (!info?.isFile() || info.size > 131072 || await realpath(file) !== file) {
      unavailable = true
      rejected.push({ title:name, reason:'unsafe or inaccessible source' })
      continue
    }
    const markdown = await readFile(file, 'utf8')
    versions.push([name, hash(markdown)])
    const checked = await checkMemory(markdown, today, relative => {
      if (!hashes.has(relative)) hashes.set(relative, sourceHash(root, relative))
      return hashes.get(relative)
    })
    for (const title of markdown.split(/^## /m).slice(1).map(x=>x.split('\n')[0].trim()))
      ids.set(title, (ids.get(title) ?? 0) + 1)
    for (const entry of checked.rejected) rejected.push({ ...entry, title:name+' / '+entry.title })
    for (const item of checked.records)
      found.push({...item,source:{uri:name,path:name,symbol:item.id}})
  }
  const records = found.filter(item => {
    if (ids.get(item.id) === 1) return true
    rejected.push({title:item.id,reason:'ambiguous across project files'})
    return false
  })
  return {records:unavailable ? [] : records, rejected, versions,
    state:unavailable ? 'unavailable' : versions.length ? 'checked' : 'absent'}
}

function terms(text) {
  const s = text.toLowerCase()
  return new Set([...(s.match(/[a-z0-9_-]{3,}/g) ?? []),
    ...Array.from(s.matchAll(/(?=(\p{Script=Han}{2}))/gu), m => m[1])])
}

export async function readProject(cwd, objective = '', sessionId = '') {
  const fingerprints = []
  const agreement = (await readFile(new URL('../../packages/dsh-supervisor-tools/PROJECT.md', import.meta.url), 'utf8')).trim()
  const view = { agreement, notes: [], excluded: 0, omitted: 0, state: 'absent' }
  try {
    const { records, rejected, versions, state } = await corpus(cwd)
    fingerprints.push(...versions)
    view.state = state
    view.excluded = rejected.length
    let remaining = 4095 // one array bracket, remaining cost includes a separator per item
    // Stable tie order. Score the checked title, conclusion and invalidation triggers, never the
    // verification paths. Authority and constraints always come from the packet.
    const query = terms(objective)
    const scored = records.map(record => {
      const title = terms(record.id)
      const conclusion = terms(record.text.split('\n').filter(line => /^(结论|失效条件) /.test(line)).join(' '))
      let score = 0
      for (const word of title) if (query.has(word)) score += 3
      for (const word of conclusion) if (query.has(word)) score++
      return { record, score: record.source.path==='PROJECT.md' ? score+10000 : score }
    })
    for (const {record,score} of scored.sort((a,b) => b.score - a.score)) {
      const lines = record.text.split('\n')
      if (!score && record.source.path !== 'PROJECT.md') { view.omitted++; continue }
      const note = [lines[0], record.source.path+' #'+record.contentHash.slice(0,12),
        ...lines.filter(line => /^(结论|验证|失效条件|复核日) /.test(line))].join('\n')
      const cost = Buffer.byteLength(JSON.stringify(note)) + 1
      if (remaining < cost || view.notes.length >= 16) { view.omitted++; continue }
      remaining -= cost
      view.notes.push(note)
      fingerprints.push(record.contentHash)
    }
  } catch (error) {
    view.state = error.code === 'ENOENT' ? 'absent' : 'unavailable'
  }
  return { ...view, projectDigest: hash(JSON.stringify([cwd, sessionId, objective, view, fingerprints])) }
}
