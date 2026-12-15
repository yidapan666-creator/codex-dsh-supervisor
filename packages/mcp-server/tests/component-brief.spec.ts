import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { finalReviewError } from '../../dsh-supervisor-tools/src/review-evidence.js'
import { executionBriefInputSchema, taskAdmissionReceiptSchema } from '../src/contracts.js'
import { parseTaskPacket } from '../src/fold.js'
import { normalizeExecutionBrief } from '../src/task-prompt.js'
import { FakeApi } from './host.fake.js'
import { managerWith } from './supervision.fixture.js'

const input = executionBriefInputSchema.parse(JSON.parse(readFileSync(new URL('../../../config/examples/x65.brief.json', import.meta.url),'utf8')))
const compiled = normalizeExecutionBrief('X65', input)
const first = input.workstreams[0]!
const part = first.components![0]!
const single = (components: unknown[]) => ({ workstreams: [{ ...first, components }], integration: input.integration })

describe('component verification contracts', () => {
  it('preserves original indexes, bounds the payload and assigns each component exactly one additional slot', () => {
    expect(compiled.workstreams).toHaveLength(4)
    expect(compiled.workstreams.flatMap(s=>s.doneWhen)).toHaveLength(18)
    expect(compiled.workstreams[0]!.doneWhen[0]).toBe(first.doneWhen[0])
    for (const val of Object.values(part)) expect(compiled.workstreams[0]!.doneWhen[1]).toContain(val)
    expect(JSON.stringify(compiled)).not.toContain('"components"')
    expect(Buffer.byteLength(JSON.stringify(compiled))).toBeLessThan(8192)
    const {schemaVersion, source, ...ready} = compiled
    expect(normalizeExecutionBrief('X65',ready)).toEqual(compiled)
  })
  it('fails closed on bad specs before provider admission', () => {
    for (const key of ['name','purpose','interfaces','verify','target']) {
      expect(executionBriefInputSchema.safeParse(single([{...part,[key]:'  '}])).success).toBe(false)
    }
    expect(executionBriefInputSchema.safeParse(single([part,{...part,name:' '+part.name}])).success).toBe(false)
    expect(executionBriefInputSchema.safeParse(single([])).success).toBe(false)
    const full = {...first,doneWhen:Array(5).fill('assembly check')}
    expect(executionBriefInputSchema.safeParse({...input,workstreams:[full]}).success).toBe(false)
    for (const reviewEverySteps of [0,1.5,49]) expect(executionBriefInputSchema.safeParse({...input,reviewEverySteps}).success).toBe(false)
  })
  it('rejects a missing metering check even with every system check met', () => {
    const criteria = compiled.workstreams.flatMap(w=>w.doneWhen.map((_,doneWhenIndex)=>({
      workstreamId:w.id,doneWhenIndex,status:'met',evidence:'fixture '+w.id+' '+doneWhenIndex,
    })))
    const review = {criteria,planChanges:[],negativeEvidence:[],evidencePaths:['Camera.md'],
      omitted:{criteria:0,planChanges:0,negativeEvidence:0,evidencePaths:0}}
    expect(finalReviewError(review,compiled.workstreams)).toBeUndefined()
    const missing = criteria.filter(c=>c.workstreamId!=='WIND' || c.doneWhenIndex!==2)
    expect(finalReviewError({...review,criteria:missing},compiled.workstreams)).toMatch(/cover every/)
    expect(finalReviewError({...review,criteria:[...missing,missing[0]]},compiled.workstreams)).toMatch(/duplicate/)
  })
  it('admits the reviewed brief once with a stable board key, and refuses weaker supervision',async()=>{
    const api = new FakeApi()
    api.addRow('s1',{cwd:'/fixture'})
    const manager = managerWith(api)
    const request = {sessionId:'s1',requestId:'efbc48f9-c06b-42fd-bd62-80ae9dfb47b3',writerMode:'read_only' as const,
      objective:'X65',executionBrief:input}
    await expect(manager.task({...request,supervisionMode:'delegated'})).rejects.toThrow(/require reviewed/)
    const result = taskAdmissionReceiptSchema.parse(await manager.task(request))
    expect(result).toMatchObject({supervisionMode:'reviewed',terminalReviewContract:'criteria-v1',
      executionBrief:{criterionCount:18,reviewEverySteps:6}})
    expect(result.boardKey).toMatch(/^[0-9a-f]{20}$/)
    const packet = parseTaskPacket(api.rows.get('s1')!.events)
    expect(packet).toMatchObject({executionBrief:compiled})
    const retry = await manager.task(request)
    expect(retry).toMatchObject({runId:result.runId,boardKey:result.boardKey,reconciled:true})
  })
})
