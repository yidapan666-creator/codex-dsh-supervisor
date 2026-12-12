import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { InMemoryLexicalRetriever } from '../packages/rag-context/src/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const path = 'docs/project-memory-zh.md'
import { checkMemory as check, sourceHash } from '../packages/dsh-supervisor-tools/project-memory.mjs'
export function checkMemory(markdown, today, digest = relative => sourceHash(root, relative)) {
  return check(markdown, today, digest)
}

// Add adjacent Han pairs for Chinese queries without modifying returned prose.
function terms(text) {
  const pairs = [...text.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map(m => m[1])
  return text + ' ' + pairs.join(' ')
}

export async function searchMemory(records, query, budget = 8192) {
  const exact = records.filter(r => r.text.toLowerCase().includes(query.trim().toLowerCase()))
  const chunks = (exact.length ? exact : records).map(r => ({ ...r, text: terms(r.text) }))
  const index = new InMemoryLexicalRetriever('project-memory.v1', chunks)
  const { hits } = await index.retrieve({ text: terms(query), limit: records.length })
  const selected = []
  let used = 0
  for (const hit of hits) {
    const record = records.find(r => r.id === hit.chunk.id)
    const cost = Buffer.byteLength(record.text) + (selected.length ? 2 : 0)
    if (used + cost > budget || selected.length >= 3) continue
    selected.push(record.text)
    used += cost
  }
  return { text: selected.join('\n\n'), omitted: hits.length - selected.length }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { records, rejected } = await checkMemory(await readFile(join(root, path), 'utf8'))
  for (const entry of rejected) console.error('Excluded:', entry.title, entry.reason)
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.log(records.length, 'current records,', rejected.length, 'excluded')
    if (rejected.length) process.exitCode = 1
  } else {
    const result = await searchMemory(records, query)
    if (result.text) console.log(result.text)
    else console.error('No matching current evidence.')
    if (result.omitted) console.error('Matching records omitted:', result.omitted)
  }
}
