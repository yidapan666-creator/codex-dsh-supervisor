import { it, expect, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { TaskAdmissionCoordinator } from '../../dsh-supervisor-tools/src/admission.js'
import { registerRunControlRoute } from '../../dsh-supervisor-tools/src/run-control.js'
import { RUN_CONTROL_PATH } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
import { postRunControl } from '../src/run-control.js'
import { initial, packet } from './supervision.fixture.js'

it('authenticated run-control HTTP preserves exact identity across transport replacement', async () => {
  const credential = 'synthetic-run-control-fixture-credential'
  vi.stubEnv('DSH_HOST_TOKEN', credential)
  const effects: string[] = []
  const agent = { session: { header: { id: 's1' }, events: initial() } }
  const coordinator = new TaskAdmissionCoordinator({ agents: { list: () => [agent] }, apiProxy: { sessions: {
    prompt: async () => { effects.push('steer'); return { result: { ok: true, value: { accepted: true } } } },
    cancel: async () => { effects.push('cancel'); return { result: { ok: true, value: { accepted: true } } } },
  } } } as never)
  let handler!: Parameters<Parameters<typeof registerRunControlRoute>[0]['register']>[0]['handler']
  registerRunControlRoute({ register(route) { handler = route.handler; return () => {} } }, coordinator)
  const server = createServer((req, res) => {
    if (req.url === RUN_CONTROL_PATH) void handler(req, res)
    else { res.writeHead(404); res.end() }
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const command = { schemaVersion: 1 as const, sessionId: 's1', runId: packet.runId, action: 'steer' as const, message: 'Synthetic correction.' }
    await expect(postRunControl(base, command, 'incorrect-fixture-credential')).rejects.toThrow('rejected')
    expect(effects).toEqual([])
    expect(await postRunControl(base, command, credential)).toMatchObject({ accepted: true, runId: packet.runId, action: 'steer' })
    const nextRun = '33333333-3333-4333-8333-333333333333'
    agent.session.events = initial({ runId: nextRun })
    await expect(postRunControl(base, { schemaVersion: 1, sessionId: 's1', runId: packet.runId, action: 'cancel' }, credential)).rejects.toThrow('rejected')
    expect(await postRunControl(base, { schemaVersion: 1, sessionId: 's1', runId: nextRun, action: 'cancel' }, credential)).toMatchObject({ accepted: true, runId: nextRun, action: 'cancel' })
    expect(effects).toEqual(['steer', 'cancel'])
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); vi.unstubAllEnvs() }
})
