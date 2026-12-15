import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { checkMemory, searchMemory } from '../project-memory.mjs'

const markdown = await readFile(new URL('../../docs/project-memory-zh.md', import.meta.url), 'utf8')
// Read the repository snapshot at its latest review, independent of wall time.
const today = [...markdown.matchAll(/^核验日 (\d{4}-\d{2}-\d{2})$/gm)].map(m => m[1]!).sort().at(-1)!
const section = '## ' + markdown.split(/^## /m)[1]

describe('project memory evidence controls', () => {
  it('ranks a real Chinese query and omits incomplete records instead of cutting them mid-claim', async () => {
    const { records, rejected } = await checkMemory(markdown, today)
    expect(rejected).toEqual([])
    expect(records.length).toBeGreaterThanOrEqual(5)
    const result = await searchMemory(records, '会话恢复')
    expect(result.text).toMatch(/^## DSH 0\.3 会话恢复/)
    expect(result.text).not.toContain('需求变更何时')
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(8192)
    expect((await searchMemory(records, '会话恢复', 100)).text).toBe('')
  })

  it('drops only the affected record when a source changes and rejects evidence outside the project', async () => {
    const stale = markdown.replace(/ [a-f0-9]{64}\n/, ' ' + '0'.repeat(64) + '\n')
    const view = await checkMemory(stale, today)
    expect(view.rejected).toHaveLength(1)
    expect(view.records).toHaveLength(markdown.split(/^## /m).length - 2)
    expect((await searchMemory(view.records, 'resumeSession')).text).not.toContain('restoredWorkingDirectory')
    const outside = section.replace('scripts/probe-dsh03.mjs ', 'scripts/../../foreign.mjs ')
    expect((await checkMemory(outside, today)).records).toHaveLength(0)
  })

  it('rejects future, expired, impossible and unbounded review dates', async () => {
    for (const day of ['2026-12-11', '2027-01-12', '2027-02-30']) {
      expect((await checkMemory(section, day)).records).toHaveLength(0)
    }
    expect((await checkMemory(section.replace('2027-01-12', '2028-01-12'), today)).records).toHaveLength(0)
  })

  it('excludes duplicate, empty, placeholder and unsupported records', async () => {
    for (const text of ['', section + '\n' + section, section.replace(/^结论 .+$/m, '结论 TODO 暂时还没有完成这条记录的内容填写'),
      section.replace(/^- 证据 .+$/gm, ''), section.replace(/^依据 .+$/m, '')]) {
      const view = await checkMemory(text, today)
      expect(view.rejected.length).toBeGreaterThan(0)
      expect(view.records).toHaveLength(0)
    }
  })
})
