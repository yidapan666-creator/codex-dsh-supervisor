import { parseRunControl, RUN_CONTROL_PATH, type RunControlCommand, type RunControlReceipt } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
export type { RunControlCommand, RunControlReceipt } from '../../dsh-supervisor-tools/run-control-protocol.mjs'

/** Never fall back to native session-only control when this endpoint is absent. */
export async function postRunControl(baseUrl: string, input: RunControlCommand, token?: string): Promise<RunControlReceipt> {
  const command = parseRunControl(input)
  const response = await fetch(new URL(RUN_CONTROL_PATH, baseUrl), {
    method: 'POST', headers: { 'content-type': 'application/json', ...token === undefined ? {} : { authorization: `Bearer ${token}` } },
    body: JSON.stringify(command), signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error('Host run control unavailable/rejected. Inspect the current run; never blindly replay a steer, cancel or task.')
  const receipt = await response.json() as Partial<RunControlReceipt> | null
  if (receipt?.schemaVersion !== 1 || receipt.accepted !== true || receipt.sessionId !== command.sessionId
    || receipt.runId !== command.runId || receipt.action !== command.action) throw new Error('Run control receipt identity mismatch')
  return receipt as RunControlReceipt
}
