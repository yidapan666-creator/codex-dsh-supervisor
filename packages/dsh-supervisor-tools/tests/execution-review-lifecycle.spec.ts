import { it, expect, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../src/index.js'
import type { DecisionHistoryPage } from '../src/decision-history.js'

const runId = '11111111-1111-4111-8111-111111111111'
const address = { sessionId: 'root', runId }
const credential = 'synthetic-audit-only-credential-not-real-000'
function rootAt(cwd: string) {
  const packet = { schemaVersion: 2, ...address, completionToken: runId, objective: 'Synthetic review', writerMode: 'writer', supervisionMode: 'reviewed', executionReviewContract: 'execution-lease-v1', allowedScope: ['.'], executionBrief: { workstreams: [{ id: 'W1', doneWhen: ['Fixture done.'] }] } }
  return { header: { id: 'root', cwd }, events: [
    { type: 'user/message', seq: 0, time: 100, data: { content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify(packet)}</dsh-supervised-task>` }] } },
    { type: 'turn/start', seq: 1, time: 101, data: { turn: 1 } },
  ] }
}

type Question = { id: string }
type Answer = { answers: { id: string; selected: string[]; custom?: string }[] }
type Outcome = { approved: boolean; feedback: string }
type Tool = { name: string; execute: (args: object, context: object) => Promise<Outcome> }
type Response = { destroyed: boolean; writeHead: (status: number) => void; end: (body: string) => void }
type Route = { path: string; handler: (request: Readable, response: Response) => Promise<void> }
type State = { status: string; generation: number; decisionHistory: DecisionHistoryPage }

it.each(['channel-error', 'revise-after-renew', 'approve', 'pause-before-approve', 'revise-after-regrant', 'revise-with-feedback', 'long-feedback'] as const)(
  'native question + real execution-control handler + durable authority: %s', async variant => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-review-lifecycle-'))
    vi.stubEnv('DSH_HOME', cwd); vi.stubEnv('DSH_HOST_TOKEN', credential)
    const root = rootAt(cwd)
    const routes = new Map<string, Route['handler']>()
    const registered = new Map<string, Tool>()
    let question!: Question
    let rejectAnswer!: (error: Error) => void
    let resolveAnswer!: (answer: Answer) => void
    let ready!: () => void
    const asked = new Promise<void>(resolve => { ready = resolve })
    const channel = { ask: (input: { questions: Question[] }) => {
      question = input.questions[0]!
      ready()
      return new Promise<Answer>((resolve, reject) => { resolveAnswer = resolve; rejectAnswer = reject })
    } }
    const post = async (command: object, expectedStatus = 200): Promise<State> => {
      const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(command))]), {
        method: 'POST', headers: { authorization: `Bearer ${credential}` },
      })
      let value!: State; let status = 0
      await routes.get('/api/dsh-gate.execution-control')!(request, {
        destroyed: false, writeHead: code => { status = code }, end: body => { value = JSON.parse(body) },
      })
      expect(status).toBe(expectedStatus)
      return value
    }
    let settled: Promise<unknown> | undefined
    try {
      // Production registration and persistent store; isolated transport/delivery, no live Host.
      apply({
        llm: { adapterStream: async function* () {}, prepareCall: async () => { throw new Error('No provider in fixture') } },
        tools: { get: () => undefined, register: (tool: Tool) => registered.set(tool.name, tool), guard: () => {} },
        systemPrompt: { section: () => {} }, sessions: { list: () => [root] }, agents: { list: () => [] },
        sessionPersistence: {}, apiProxy: { sessions: {} }, sandboxPolicy: { defaultMode: 'workspace-write' },
        approval: { config: { policy: 'ask' } }, on: () => {}, effect: (fn: () => unknown) => fn(),
        webServer: { register: (route: Route) => { routes.set(route.path, route.handler); return () => {} } },
        get: (name: string) => name === 'userQuestions' ? channel : undefined,
      } as never)
      const task = registered.get('supervisor_review')!.execute({
        ...address, category: 'approach', proposal: 'W1: local fix', rationale: 'Synthetic evidence',
      }, { agent: { session: root }, signal: new AbortController().signal, callId: 'review-1' })
      const result = task.then(value => ({ value }), (error: Error) => ({ error: error.message }))
      settled = result
      await asked
      const state = await post({ ...address, action: 'status' })
      const staged = await post({ ...address, action: 'grant', expectedGeneration: state.generation, judgment: { asOfSeq: 1, decision: 'continue', workstreamId: 'W1', doneWhenIndex: 0, evidence: 'Fresh fixture review.', nextExpected: 'Implement the proposal.' }, phase: 'W1', paths: ['.'] })
      expect(staged.status).toBe('AWAITING_REVIEW')
      if (variant === 'channel-error') rejectAnswer(new Error('synthetic question cancellation'))
      else if (variant === 'long-feedback') resolveAnswer({ answers: [{ id: question.id, selected: ['Revise'], custom: 'x'.repeat(1024) + 'OMITTED' }] })
      else if (variant === 'revise-with-feedback') {
        resolveAnswer({ answers: [{ id: question.id, selected: ['Revise'], custom: 'Keep the public interface unchanged; fix the internal parser.' }] })
      } else if (variant === 'revise-after-renew') {
        await post({ ...address, action: 'renew', expectedGeneration: staged.generation }, 409)
        expect((await post({ ...address, action: 'status' })).generation).toBe(staged.generation)
        resolveAnswer({ answers: [{ id: question.id, selected: ['Revise'] }] })
      } else if (variant === 'revise-after-regrant') {
        root.events.push({ type: 'assistant/message', seq: 2, time: 102, data: { content: [] } } as never)
        await post({ ...address, action: 'grant', expectedGeneration: staged.generation, judgment: { asOfSeq: 2, decision: 'continue', workstreamId: 'W1', doneWhenIndex: 0, evidence: 'Reassessed revised capability.', nextExpected: 'Implement revision.' }, phase: 'W1 revised capability', paths: ['.'] })
        resolveAnswer({ answers: [{ id: question.id, selected: ['Revise'] }] })
      } else {
        if (variant === 'pause-before-approve') await post({ ...address, action: 'pause', expectedGeneration: staged.generation })
        expect((await post({ ...address, action: 'status' })).status).not.toBe('GRANTED')
        resolveAnswer({ answers: [{ id: question.id, selected: ['Approve'] }] })
      }
      const outcome = await result
      if (variant === 'channel-error') expect(outcome).toHaveProperty('error')
      else expect(outcome).toMatchObject({ value: { approved: variant === 'approve' } })
      if (variant === 'approve') {
        expect(outcome).toMatchObject({ value: { supervisorTarget: {
          generation: staged.generation + 1, workstreamId: 'W1', doneWhenIndex: 0, asOfSeq: 1, nextExpected: 'Implement the proposal.',
        } } })
        expect(JSON.stringify(outcome)).not.toContain('Fresh fixture review.')
      } else expect(outcome).not.toHaveProperty('value.supervisorTarget')
      if (variant === 'revise-with-feedback') expect(outcome).toMatchObject({ value: { feedback: expect.stringContaining('Keep the public interface unchanged; fix the internal parser.') } })
      const final = await post({ ...address, action: 'status' })
      if (variant === 'revise-with-feedback') expect(final.decisionHistory.entries[0]).toMatchObject({ action: 'review_rejected', source: 'REVIEW_CHANNEL_DECLARATION', evidence: 'Keep the public interface unchanged; fix the internal parser.' })
      if (variant === 'long-feedback') expect(final.decisionHistory.entries[0]).toMatchObject({ evidenceTruncated: true, evidence: 'x'.repeat(1024) })
      if (variant === 'channel-error') expect(final.decisionHistory.entries[0]).toMatchObject({ action: 'review_rejected', source: 'HOST_ENFORCEMENT' })
      if (variant === 'approve') expect(final.decisionHistory.entries[0]).toMatchObject({ action: 'review_approved', source: 'REVIEW_CHANNEL_DECLARATION' })
      if (variant === 'approve') expect(final.status).toBe('GRANTED')
      else expect(final.status).not.toBe('GRANTED')
    } finally {
      rejectAnswer?.(new Error('fixture cleanup'))
      await settled
      vi.unstubAllEnvs()
      await rm(cwd, { recursive: true, force: true })
    }
  },
)
