import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from './link.mjs'

export const root = fileURLToPath(new URL('../../',import.meta.url))
export const dir = join(root,'.dsh-state')
export const local = port => 'http://127.0.0.1:'+port
export function parseProfile(p) {
  if (![p.hostPort,p.boardPort].every(n=>Number.isInteger(n)&&n>=1024&&n<=65535) ||
      p.hostPort===p.boardPort) throw Error('Invalid Work ports')
  return p
}
export const profile = async () => parseProfile(JSON.parse(await readFile(join(dir,'work.json'),'utf8')))

export function environment(env, port, stateDir) {
  const copy = {...env}
  for (const key of ['DSH_HOST_URLS','DSH_HOST_TOKEN','DSH_HOST_LAUNCH','DSH_BOARD_SECONDARY_URL',
    'DSH_BOARD_SECONDARY_ROOT']) delete copy[key]
  return {...copy,DSH_HOST_URL:local(port),DSH_HOST_TOKEN_FILE:join(stateDir,'host/auth.token')}
}

export async function connect(board=false) {
  const p = await profile()
  const pid = JSON.parse(await readFile(join(dir,'host','http-127.0.0.1-'+p.hostPort+'.pid'),'utf8'))
  if (pid.url!==local(p.hostPort) ||
      await realpath(pid.dshHome)!==await realpath(join(dir,'work-home'))) throw Error('Unexpected Work Host home')
  const { GatewayManager } = await import('../../packages/mcp-server/dist/gateway.js')
  const env = environment(process.env,p.hostPort,dir)
  if (board) env.DSH_RUN_JOURNAL_ENABLED='false'
  const manager = GatewayManager.fromEnvironment(env)
  try {
    const c = manager.connection()
    const desc = await c.ensureConnected(3000)
    if (!desc.hostInstanceId || await realpath(desc.cwd)!==await realpath(root)) throw Error('Host checkout mismatch')
    await c.ensureGateReady()
    if (desc.hostInstanceId!==c.currentDescription()?.hostInstanceId) throw Error('Host switched during setup')
    return {manager,hostId:desc.hostInstanceId,instance:digest(desc.hostInstanceId).slice(0,16),p}
  } catch (error) { manager.stopClients(); throw error }
}
