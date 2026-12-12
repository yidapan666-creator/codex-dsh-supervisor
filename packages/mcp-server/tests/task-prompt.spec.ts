import { describe, expect, it } from 'vitest'
import { parseTaskPacket } from '../src/fold.js'
import type { TaskPacketV2 } from '../src/contracts.js'
import {
  compileTaskPrompt, DEFAULT_MAX_DIRECT_CHILDREN, normalizeExecutionBrief, normalizeTaskInstructions,
  resolveSupervisionMode, TASK_INSTRUCTION_PROFILE,
} from '../src/task-prompt.js'

describe('Codex-to-DSH task instruction compiler', () => {
  it('defaults writers to reviewed supervision and read-only work to delegated supervision', () => {
    expect(resolveSupervisionMode('writer')).toBe('reviewed')
    expect(resolveSupervisionMode('read_only')).toBe('delegated')
    expect(resolveSupervisionMode('writer', 'delegated')).toBe('delegated')
  })

  it('fills safe engineering defaults without a model call', () => {
    const value = normalizeTaskInstructions({ writerMode: 'writer' })
    expect(value.allowedScope).toEqual(['.'])
    expect(value.authority?.maxDirectChildren).toBe(DEFAULT_MAX_DIRECT_CHILDREN)
    expect(value.constraints).toEqual(expect.arrayContaining([expect.stringMatching(/preserve unrelated/)]))
    expect(value.acceptanceCriteria).toHaveLength(3)
    expect(value.verification[0]).toMatch(/narrowest relevant/)
    expect(value.escalationConditions[0]).toMatch(/material ambiguity/)
  })

  it('preserves explicit instructions and an explicit zero-child cap', () => {
    const value = normalizeTaskInstructions({
      writerMode: 'read_only',
      constraints: ['custom constraint'],
      acceptanceCriteria: ['custom acceptance'],
      verification: ['custom verify'],
      escalationConditions: ['custom escalation'],
      authority: { maxDirectChildren: 0 },
    })
    expect(value).toMatchObject({
      constraints: ['custom constraint'], acceptanceCriteria: ['custom acceptance'],
      verification: ['custom verify'], escalationConditions: ['custom escalation'],
      authority: { maxDirectChildren: 0 },
    })
    expect(value.allowedScope).toBeUndefined()
  })

  it('compiles the packet, execution order, and strict completion rule into one durable prompt', () => {
    const packet = {
      schemaVersion: 2,
      sessionId: 'session-1',
      runId: '11111111-1111-4111-8111-111111111111',
      completionToken: '22222222-2222-4222-8222-222222222222',
      objective: 'Fix the parser',
      writerMode: 'writer',
      supervisionMode: 'reviewed',
    } as TaskPacketV2
    const prompt = compileTaskPrompt(packet)
    expect(prompt).toContain(`profile="${TASK_INSTRUCTION_PROFILE}"`)
    expect(prompt).toContain('inspect evidence; choose the smallest coherent approach; implement within scope')
    expect(prompt).toContain('A plain turn end is not success')
    expect(prompt).toContain('independent terminal review')
    expect(prompt).toContain('riskLevel')
    expect(prompt).toContain('BEFORE implementing')
    expect(prompt).toContain('supervisor_review')
    expect(prompt).toContain('before a third attempt')
    expect(prompt).toContain('category=plan_change')
    expect(prompt).toContain('bounded Host execution grant before implementation')
    expect(prompt).toContain('Routine milestones')
    expect(prompt).toContain('Standard/native tools')
    expect(prompt).toContain('generic steer are not approvals')
    expect(prompt).toContain('Treat executionBrief as a bounded work map')
    expect(prompt).toContain(JSON.stringify(packet))
  })

  it('round-trips an evidence-based engineering baseline without changing scope or unknowns', () => {
    const packet: TaskPacketV2 = {
      schemaVersion: 2, sessionId: 'session-1', runId: '11111111-1111-4111-8111-111111111111',
      completionToken: '22222222-2222-4222-8222-222222222222', objective: 'Make recovery retry-safe',
      writerMode: 'writer', supervisionMode: 'reviewed',
      context: 'RECOVERY: reuse the existing request lookup. Crash after commit before receipt remains unknown; inspect src/recovery.ts before implementation.',
      ...normalizeTaskInstructions({ writerMode: 'writer', allowedScope: ['src/recovery.ts', 'tests/recovery.spec.ts'],
        constraints: ['Preserve user changes.', 'Keep request identity and the public response schema.'], authority: { maxDirectChildren: 0 } }),
      executionBrief: normalizeExecutionBrief('Make recovery retry-safe', {
        workstreams: [{ id: 'RECOVERY', outcome: 'Safe retry', delegation: 'root', doneWhen: ['Retry after a lost receipt does not dispatch twice.'], evidenceToGather: ['Inspect the commit/receipt boundary and its test.'] }],
        integration: ['Root integrates the change; identity or public schema changes require review.'],
      }),
    }
    const recovered = parseTaskPacket([{ type: 'user/message', seq: 0, time: 0,
      data: { content: [{ type: 'text', text: compileTaskPrompt(packet) }] } }])
    expect(recovered).toEqual(packet)
  })

  it('keeps delegated supervision autonomous while preserving bounded evidence', () => {
    const prompt = compileTaskPrompt({
      schemaVersion: 2,
      sessionId: 'session-1',
      runId: '11111111-1111-4111-8111-111111111111',
      completionToken: '22222222-2222-4222-8222-222222222222',
      objective: 'Review the parser',
      writerMode: 'read_only',
      supervisionMode: 'delegated',
    } as TaskPacketV2)
    expect(prompt).toContain('delegated supervision')
    expect(prompt).toContain('structured terminal evidence')
    expect(prompt).not.toContain('call supervisor_review')
    expect(prompt).not.toContain('before a third attempt')
  })

  it('marks an omitted decomposition as an explicit single-stream fallback', () => {
    expect(normalizeExecutionBrief('Fix the parser')).toEqual({
      schemaVersion: 1,
      source: 'SINGLE_STREAM_FALLBACK',
      workstreams: [{
        id: 'W1', outcome: 'Fix the parser', delegation: 'root',
        doneWhen: ['The task-level acceptance criteria and verification requirements are satisfied.'],
      }],
      integration: ['Root owns implementation coherence, final verification, and the authoritative supervisor handoff.'],
    })
  })

  it('persists a bounded Codex decomposition and rejects invalid dependency graphs', () => {
    const brief = normalizeExecutionBrief('Harden authentication', {
      workstreams: [
        {
          id: 'AUTH', outcome: 'Define the token lifecycle', delegation: 'child_candidate',
          doneWhen: ['Refresh behavior is covered by focused tests.'],
        },
        {
          id: 'RECONNECT', outcome: 'Reconnect with the same durable session', dependsOn: ['AUTH'],
          delegation: 'child_candidate', doneWhen: ['Two managers reconnect to the same session.'],
        },
      ],
      integration: ['Root resolves shared interfaces and runs the complete verification suite.'],
    })
    expect(brief).toMatchObject({ source: 'CODEX_COMPILED', workstreams: [{ id: 'AUTH' }, { id: 'RECONNECT' }] })
    expect(() => normalizeExecutionBrief('cycle', {
      workstreams: [
        { id: 'A', outcome: 'A', dependsOn: ['B'], delegation: 'root', doneWhen: ['A done'] },
        { id: 'B', outcome: 'B', dependsOn: ['A'], delegation: 'root', doneWhen: ['B done'] },
      ],
      integration: ['Integrate.'],
    })).toThrow(/acyclic/)
  })
})
