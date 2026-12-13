import { describe, expect, it, vi } from 'vitest'
import { route, selectRun } from '../work.mjs'
import { source } from '../board/server.mjs'

describe('Work reconnect entry', () => {
  const address = { sessionId: 'session', runId: 'run' }
  const live = { authoritativeSource: 'DSH_HOST_SESSIONS', sessionErrors: [], unavailableHosts: 0, entries: [address] }
  it('requires two explicit, distinct loopback ports', () => {
    expect(route({hostPort:18093,boardPort:18094})).toEqual({host:'http://127.0.0.1:18093',board:'http://127.0.0.1:18094'})
    for (const hostPort of [0, null, 65536, '8080', 8081.5, 18094, '127.0.0.1:8080']) {
      expect(() => route({hostPort,boardPort:18094})).toThrow()
    }
  })
  it('requires an exact session and run even with only one available result', () => {
    expect(selectRun(live, 'session', 'run')).toBe(address)
    expect(() => selectRun(live, 'other', 'run')).toThrow()
    expect(() => selectRun(live, 'session', 'stale')).toThrow()
    for (const patch of [{sessionErrors:[{}]}, {unavailableHosts:1}, {entries:[address,address]}, {entries:[]}, {authoritativeSource:'cache'}]) {
      expect(() => selectRun({...live,...patch}, 'session', 'run')).toThrow()
    }
  })
  it('invalidates board cache on Host switch and rejects mixed snapshots', async () => {
    let id = 'alpha'
    const describe = () => ({ hostInstanceId:id })
    const connection = { ensureConnected:describe, currentDescription:describe, ensureGateReady:vi.fn(), listSessions:()=>[] }
    const runs = vi.fn(async () => ({ entries:[], sessionErrors:[] }))
    const read = source({connection:()=>connection, runs}, 'primary')
    vi.useFakeTimers()
    try {
      const first = await read()
      expect(first.online).toBe(true)
      expect(first.instance).toMatch(/^[0-9a-f]{16}$/)
      id = 'beta'
      vi.advanceTimersByTime(3000)
      const second = await read()
      expect(second.instance).not.toEqual(first.instance)
      expect(runs).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(31000)
      runs.mockImplementationOnce(async () => { id='gamma'; return {entries:[],sessionErrors:[]} })
      expect(await read()).toMatchObject({online:false,instance:second.instance})
      vi.advanceTimersByTime(3000)
      const third = await read()
      expect(third.online).toBe(true)
      expect(third.instance).not.toEqual(second.instance)
    } finally { vi.useRealTimers() }
  })
})
