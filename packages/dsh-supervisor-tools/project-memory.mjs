import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

const path = 'docs/project-memory-zh.md'
const hash = text => createHash('sha256').update(text).digest('hex')
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
  && new Date(day).toISOString().slice(0, 10) === day

export async function sourceHash(root, relative) {
  if (!/^(?:scripts|packages|docs)\/(?:[\w-]+\/)*[\w.-]+\.(?:ts|mjs|md)$/.test(relative) || relative === path)
    throw new Error('unsupported evidence path')
  const file = resolve(root, relative)
  const metadata = await stat(file)
  if (await realpath(file) !== file || !metadata.isFile() || metadata.size > 2097152) throw new Error('non-local evidence')
  return hash(await readFile(file))
}

export async function checkMemory(markdown, today = new Date().toISOString().slice(0, 10), digest) {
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
      if (/dsh-supervised-task|completionToken|-----BEGIN .*PRIVATE KEY|Bearer\s+\S+|(?:password|api[_-]?key|token)\s*[:=]/i.test(section))
        throw new Error('unsafe record')
      const text = '## ' + section.trim()
      records.push({ id: title, text, contentHash: hash(text), source: { uri: path, path, symbol: title } })
    } catch (error) { rejected.push({ title, reason: error.message }) }
  }
  return { records, rejected }
}


// Only this workspace's evidence file is consulted. An absent or broken notes
// file cannot block task admission. Never import rules from workspace text.
export async function readProject(cwd) {
  const agreement = (await readFile(new URL('./PROJECT.md', import.meta.url), 'utf8')).trim()
  const view = { agreement, notes: [], excluded: 0, omitted: 0, state: 'absent' }
  try {
    const root = await realpath(cwd)
    const file = resolve(root, path)
    if (await realpath(file) !== file) throw new Error('link')
    const info = await stat(file)
    if (!info.isFile() || info.size > 131072) throw new Error('size')
    const hashes = new Map()
    const { records, rejected } = await checkMemory(await readFile(file, 'utf8'), undefined, name => {
      if (!hashes.has(name)) hashes.set(name, sourceHash(root, name))
      return hashes.get(name)
    })
    view.state = 'checked'
    view.excluded = rejected.length
    let remaining = 4096
    for (const record of records) {
      const lines = record.text.split('\n')
      const note = [lines[0], ...lines.filter(line => /^(结论|失效条件|复核日) /.test(line))].join('\n')
      const cost = Buffer.byteLength(JSON.stringify(note)) + 1
      if (remaining < cost || view.notes.length >= 16) { view.omitted++; continue }
      remaining -= cost
      view.notes.push(note)
    }
  } catch (error) {
    view.state = error.code === 'ENOENT' ? 'absent' : 'unavailable'
  }
  return view
}
