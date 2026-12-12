import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { InMemoryLexicalRetriever } from '../packages/rag-context/src/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const path = 'docs/project-memory-zh.md'
const hash = text => createHash('sha256').update(text).digest('hex')
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
  && new Date(day).toISOString().slice(0, 10) === day

async function sourceHash(relative) {
  if (!/^(?:scripts|packages|docs)\/(?:[\w-]+\/)*[\w.-]+\.(?:ts|mjs|md)$/.test(relative) || relative === path)
    throw new Error('unsupported evidence path')
  const file = resolve(root, relative)
  if (await realpath(file) !== file || !(await stat(file)).isFile()) throw new Error('non-local evidence')
  return hash(await readFile(file))
}

export async function checkMemory(markdown, today = new Date().toISOString().slice(0, 10), digest = sourceHash) {
  const sections = markdown.split(/^## /m).slice(1)
  const titles = sections.map(s => s.split('\n', 1)[0].trim())
  const rejected = []
  const records = []
  if (!sections.length) rejected.push({ title: path, reason: 'no records' })
  for (const [i, section] of sections.entries()) {
    const title = titles[i]
    try {
      if (title.length < 6 || titles.filter(t => t === title).length !== 1) throw new Error('empty or duplicate title')
      const lines = section.trim().split('\n').slice(1).filter(Boolean)
      const field = key => {
        const values = lines.filter(l => l.startsWith(key + ' '))
        if (values.length !== 1) throw new Error('missing or duplicate ' + key)
        return values[0].slice(key.length + 1).trim()
      }
      const checked = field('核验日')
      const expires = field('复核日')
      if (![checked, expires, today].every(validDay) || checked > today || today >= expires
        || Date.parse(expires) - Date.parse(checked) > 90 * 86400000) throw new Error('review date invalid or expired')
      const fields = ['结论', '依据', '验证', '失效条件']
      const body = fields.map(field)
      if (body.some(v => v.length < 16 || /TODO|TBD|待补|待填|占位|待完善/i.test(v)) || new Set(body).size !== fields.length)
        throw new Error('incomplete record')
      const evidence = lines.filter(l => l.startsWith('- 证据 '))
      if (lines.length !== 6 + evidence.length || !evidence.length || evidence.length > 6) throw new Error('invalid evidence list')
      const paths = new Set()
      for (const line of evidence) {
        const match = /^- 证据 (\S+) ([a-f0-9]{64})$/.exec(line)
        if (!match || paths.has(match[1])) throw new Error('invalid evidence reference')
        if (await digest(match[1]) !== match[2]) throw new Error('source changed: ' + match[1])
        paths.add(match[1])
      }
      if (![...paths].some(p => /\.(ts|mjs)$/.test(p))) throw new Error('missing code evidence')
      const text = '## ' + section.trim()
      records.push({ id: title, text, contentHash: hash(text), source: { uri: path, path, symbol: title } })
    } catch (error) { rejected.push({ title, reason: error.message }) }
  }
  return { records, rejected }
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
