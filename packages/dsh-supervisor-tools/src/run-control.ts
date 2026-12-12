import { authorizeSupervisorRequest } from './host-auth.js'
import { TaskAdmissionCoordinator, TaskAdmissionError, type registerTaskAdmissionRoute } from './admission.js'
import { parseRunControl, RUN_CONTROL_PATH } from '../run-control-protocol.mjs'

export function registerRunControlRoute(webServer: Parameters<typeof registerTaskAdmissionRoute>[0], coordinator: TaskAdmissionCoordinator): () => void {
  return webServer.register({ kind: 'exact', path: RUN_CONTROL_PATH, handler: async (req, res) => {
    if (!authorizeSupervisorRequest(req, res)) return
    let status = 200; let result: unknown
    try {
      if (req.method !== 'POST') throw new Error('POST required')
      const chunks: Buffer[] = []; let size = 0
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += bytes.length
        if (size > 65_536) throw new Error('Run control request too large')
        chunks.push(bytes)
      }
      const command = parseRunControl(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      result = await coordinator.controlRun(command)
    } catch (error) {
      status = error instanceof TaskAdmissionError ? 409 : 400
      // Never reflect request text, credentials or native tool output.
      result = { error: { code: error instanceof TaskAdmissionError ? error.code : 'BAD_REQUEST',
        message: 'Run control rejected or uncertain; inspect the current run before further action.' } }
    }
    if (res.destroyed) return
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(result))
  } })
}
