import { expect, it } from 'vitest'
import { pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { managerWith } from './supervision.fixture.js'
import { FakeApi } from './host.fake.js'
const native = process.env.DSH_NATIVE_CHECKOUT ?? resolve('.dsh-state/dsh')
const load = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(native, path)).href)

it.skipIf(!existsSync(join(native, 'packages/core/agent-loop/lib/types/tool-calls.js'))).each(['none', 'positive', 'negative'])('pinned native completion boundary with %s trailing progress', async trailing => {
  const h = await reviewRuntime()
  const [{ Context }, { default: Tools }, { default: Prompt }, { executeToolCalls }] = await Promise.all([
    load('vendor/cordis/lib/index.js'), load('packages/core/tools/lib/index.js'), load('packages/core/system-prompt/lib/index.js'), load('packages/core/agent-loop/lib/types/tool-calls.js'),
  ])
  const ctx = new Context(); const prompt = await ctx.plugin(Prompt); const tools = await ctx.plugin(Tools, { mode: 'native' })
  const root = h.root()
  const first = root.events[0]!.data as { content: [{text:string}] }
  first.content[0].text = first.content[0].text.replace('"executionReviewContract"', '"terminalReviewContract":"criteria-v1","executionReviewContract"')
  const append = (type: string, data: unknown) => { const e = { type, seq: root.events.at(-1)!.seq + 1, time: Date.now(), data }; root.events.push(e); return e }
  Object.assign(root, { append })
  const agent = { session: root }
  for (const name of ['supervisor_handoff', 'supervisor_progress']) ctx.tools.register(h.definitions.get(name))
  const evidence = { criteria: [{ workstreamId: 'API', doneWhenIndex: 0, status: 'met', evidence: 'Fixture validation claim.' }], planChanges: [], negativeEvidence: [], evidencePaths: ['src/api.ts'], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } }
  try {
    const result = await executeToolCalls({ tools: ctx.tools, agents: { requireInitiator: () => agent }, agentLoop: { config: { maxParallelToolCalls: 2 } } }, 1, 1, [
      { type: 'tool-call', id: 'handoff', name: 'supervisor_handoff', arguments: JSON.stringify({ ...h.address, completionToken: h.address.runId, status: 'completed', stage: 'done', summary: 'Claimed complete.', files: [], verification: [], artifacts: [], finalReview: evidence }) },
      ...trailing === 'none' ? [] : [{ type: 'tool-call', id: 'late-progress', name: 'supervisor_progress', arguments: JSON.stringify({ ...h.address, phase: 'verifying', milestone: 'Late failure found.', nextAction: 'Investigate.', needsSupervisor: false, reviewEvidence: { ...evidence, negativeEvidence: trailing === 'negative' ? ['Compatibility failed.'] : [] } }) }],
    ], new AbortController().signal, () => {})
    expect(result.concluded).toBe(true)
    expect(root.events.filter(e => e.type === 'tool/result')).toHaveLength(trailing === 'none' ? 1 : 2)
    expect((await h.post({ action: 'status' }))?.reviewIssues?.openCount).toBe(trailing === 'negative' ? 1 : 0)
    append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const api = new FakeApi(); api.addRow('root', { cwd: '/fixture', running: false, events: root.events })
    api.executionControl = async input => (await h.post(input))!
    const observed = await managerWith(api).recover(h.address)
    expect(observed.status).toBe(trailing === 'none' ? 'COMPLETED' : 'FAILED')
    expect(observed.executionAuthority?.reviewIssues?.openCount).toBe(trailing === 'negative' ? 1 : 0)
  } finally { await tools.dispose(); await prompt.dispose(); await h.close() }
})

it.skipIf(!existsSync(join(native, 'packages/core/agent-loop/lib/types/tool-calls.js')))('native DSH renders the agreed target and routes a rapid downgrade back to the same supervisor', async () => {
  const h = await reviewRuntime()
  const [{ Context }, { default: Tools }, { default: Prompt }, { executeToolCalls }] = await Promise.all([
    load('vendor/cordis/lib/index.js'), load('packages/core/tools/lib/index.js'), load('packages/core/system-prompt/lib/index.js'), load('packages/core/agent-loop/lib/types/tool-calls.js'),
  ])
  const ctx = new Context()
  const prompt = await ctx.plugin(Prompt)
  const tools = await ctx.plugin(Tools, { mode: 'native' })
  const root = h.root()
  Object.assign(root, { append(type: string, data: unknown) {
    const event = { type, seq: root.events.at(-1)!.seq + 1, time: Date.now(), data }
    root.events.push(event)
    return event
  } })
  const agent = { session: root }
  const api = new FakeApi()
  api.executionControl = async input => (await h.post(input))!
  const manager = managerWith(api)
  const sync = () => api.addRow('root', { cwd: '/fixture', running: true, events: root.events })
  try {
    ctx.tools.register(h.definitions.get('supervisor_progress'))
    sync()
    const nextExpected = 'Check the old client against the current adapter.'
    await manager.executionControl({ ...h.address, action: 'grant', expectedGeneration: 0, phase: 'Compatibility', paths: [],
      judgment: { workstreamId: 'API', doneWhenIndex: 0, asOfSeq: 1, decision: 'continue', evidence: 'Private assessment', nextExpected } })
    for (const [step, status] of [[1, 'met'], [2, 'unmet']] as const) {
      const reviewEvidence = { criteria: [{ workstreamId: 'API', doneWhenIndex: 0, status, evidence: 'Observed ' + status }],
        planChanges: [], negativeEvidence: [], evidencePaths: ['src/api.ts'],
        omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } }
      await executeToolCalls({ tools: ctx.tools, agents: { requireInitiator: () => agent }, agentLoop: { config: { maxParallelToolCalls: 1 } } }, 1, step, [
        { type: 'tool-call', id: 'report-' + step, name: 'supervisor_progress', arguments: JSON.stringify({ ...h.address,
          phase: 'verifying', milestone: 'Compatibility ' + status, nextAction: 'Verify adapter.', needsSupervisor: false, reviewEvidence }) },
      ], new AbortController().signal, () => {})
      const response = root.events.at(-1)!.data as { message: { content: [{ content: [{ text: string }] }] } }
      const text = response.message.content[0].content[0].text
      expect(JSON.parse(text)).toMatchObject({ accepted: true, supervisorTarget: { workstreamId: 'API', doneWhenIndex: 0, nextExpected } })
      expect(text).not.toContain('Private assessment')
    }
    sync()
    const observed = await manager.wait({ ...h.address, timeoutMs: 1000, afterAsOfSeq: 3 })
    expect(observed.decision?.reasonCode).toBe('WORKER_CRITERION_REGRESSED')
    expect(observed.planCheck?.focus?.nextExpected).toBe(nextExpected)
    expect(observed.planCheck?.reportedRegression).toMatchObject({ previous: { status: 'met' }, current: { status: 'unmet' } })
    expect(api.promptCalls).toBe(0)
  } finally { await tools.dispose(); await prompt.dispose(); await h.close() }
})
