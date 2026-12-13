import { afterEach } from 'vitest'
import { GatewayManager } from '../src/gateway.js'
import { EXPECTED_GATE_BUILD_ID, HostConnection } from '../src/host.js'
import { TASK_PACKET_END, TASK_PACKET_START, type DshEvent, type TaskRuntimeState } from '../src/contracts.js'
import { FakeApi } from './host.fake.js'
import type { RunControlCommand, RunControlReceipt } from '../src/run-control.js'

const packet = {
  schemaVersion: 2, sessionId: 's1',
  runId: '11111111-1111-4111-8111-111111111111',
  completionToken: '22222222-2222-4222-8222-222222222222',
  objective: 'Review a synthetic fixture', writerMode: 'writer', supervisionMode: 'reviewed',
}
const event = (type: string, seq: number, data: unknown): DshEvent => ({ type, seq, time: seq * 61_000, data })
const initial = (overrides: object = {}): DshEvent[] => [
  event('user/message', 0, { content: [{
    type: 'text', text: `${TASK_PACKET_START}\n${JSON.stringify({ ...packet, ...overrides })}\n${TASK_PACKET_END}`,
  }] }),
  event('turn/start', 1, { turn: 1 }),
]
const risk = {
  sessionId: packet.sessionId, runId: packet.runId, phase: 'implementing',
  milestone: 'Detected a material risk.', nextAction: 'Review the risk.',
  needsSupervisor: false, riskLevel: 'critical', risk: 'Public contract may break.',
}
const result = (seq: number, callId: string, value: object): DshEvent => event('tool/result', seq, {
  turn: 1, message: { source: { callId }, content: [{
    type: 'tool-result', isError: false, content: [{ type: 'text', text: JSON.stringify(value) }],
  }] },
})
const progress = (seq: number, payload: object = risk): DshEvent[] => [
  event('tool/call', seq, { turn: 1, callId: `p${seq}`, name: 'supervisor_progress', arguments: JSON.stringify(payload) }),
  result(seq + 1, `p${seq}`, { accepted: true, progress: payload }),
]
const end = (seq: number, kind = 'completed'): DshEvent => event('turn/end', seq, { turn: 1, reason: { kind } })
const handoff = (): DshEvent[] => {
  const args = {
    sessionId: packet.sessionId, runId: packet.runId, completionToken: packet.completionToken,
    status: 'completed', stage: 'done', summary: 'Fixture finished.', files: [], verification: [],
  }
  return [
    event('tool/call', 6, { turn: 1, callId: 'handoff', name: 'supervisor_handoff', arguments: JSON.stringify(args) }),
    result(7, 'handoff', { accepted: true, handoff: args, artifacts: [] }), end(8),
  ]
}
const state = (events: DshEvent[], extra: Partial<TaskRuntimeState> = {}): TaskRuntimeState => ({
  hostInstanceId: 'fake', events, workerState: 'RUNNING', ...extra,
})
const managers: GatewayManager[] = []
afterEach(() => { for (const manager of managers) manager.stopClients() })

function managerWith(api: FakeApi, runControl?: (command: RunControlCommand) => Promise<RunControlReceipt>, chatPreferencesFile?:string): GatewayManager {
  const manager = new GatewayManager({ hostUrls: ['http://fixture'], runJournal: false, ...(chatPreferencesFile ? {chatPreferencesFile} : {}) }, {
    resolveWriterDomain: async () => '/fixture',
    createConnection: () => new HostConnection(
      'http://fixture', api.api, request => api.admitTask(request),
      request => api.tokenBudgetState(request), request => api.recoveryCapsule(request),
      async () => ({
        schemaVersion: 1, gateProtocolVersion: 1, pluginName: '@dsh-gate/supervisor-tools',
        pluginVersion: '0.1.0', buildId: EXPECTED_GATE_BUILD_ID, workerProtocolVersion: 2,
        capabilities: [
          'idempotent-admission-v1', 'durable-before-execute-v1', 'recovery-capsule-v1',
          'run-tree-token-budget-v1', 'crash-durable-token-reservations-v1', 'host-git-baseline-v1',
          'direct-child-authority-v1', 'strict-handoff-v1', 'blocking-supervisor-review-v1', 'execution-lease-v1', 'bearer-auth-v1',
        ],
      }),
      input => api.executionControl(input),
      runControl,
    ),
  })
  managers.push(manager)
  return manager
}

export { managerWith, packet, initial, handoff, progress, event, state, risk, result, end }
