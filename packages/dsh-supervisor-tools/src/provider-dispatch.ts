/**
 * Compatibility adapter for the pinned DSH LlmRuntime final adapter boundary.
 * Its public llm/stream waterfall precedes async middleware; gating there alone
 * is insufficient. This narrow adapter wraps PreparedDispatch.dispatch instead,
 * after routing, preparation and middleware, without changing frozen requests.
 * No managed checkout patch or provider-specific code is installed.
 */
export interface DispatchRequest {
  sessionId?: string
  signal?: AbortSignal
  [key: string]: unknown
}
type Stream = AsyncIterable<unknown>
interface PreparedDispatch { dispatch(options: DispatchRequest): Stream; [key: string]: unknown }
export interface DispatchRuntime {
  adapterStream(options: DispatchRequest, prepared?: PreparedDispatch): Stream
  streamWithRegistration?(options: DispatchRequest, prepared?: PreparedDispatch): Stream
  prepareCall(options: DispatchRequest, signal?: AbortSignal): Promise<{ config: Record<string, unknown>; stream(options: DispatchRequest): Stream }>
}
export type DispatchGuard = (options: DispatchRequest, dispatch: (request?: DispatchRequest) => Stream, auxiliary: boolean) => Stream
const BOUNDARY = Symbol.for('dsh-gate.provider-dispatch.v1')
type Wrapped = DispatchRuntime['adapterStream'] & { [BOUNDARY]?: { original: DispatchRuntime['adapterStream'] } }

/** Startup rejects an incompatible runtime rather than advertising partial execution enforcement. */
export function installProviderDispatchBoundary(runtime: DispatchRuntime, guard: DispatchGuard, capture?: (options: DispatchRequest) => void): () => void {
  if (!runtime || typeof runtime.adapterStream !== 'function' || typeof runtime.prepareCall !== 'function') {
    throw new Error('DSH final provider dispatch boundary unavailable; use the pinned compatible runtime')
  }
  const installed = runtime.adapterStream as Wrapped
  const original = installed[BOUNDARY]?.original ?? installed
  const registration = runtime.streamWithRegistration as Wrapped | undefined
  const originalRegistration = registration?.[BOUNDARY]?.original ?? registration
  const preparedRaw = new WeakSet<DispatchRequest>()
  const auxiliaryPrepared = new WeakSet<DispatchRequest>()
  let active = true
  const wrapped: Wrapped = function (this: DispatchRuntime, options, prepared) {
    if (options.sessionId === undefined) return original.call(this, options, prepared)
    if (!active) throw new Error('Supervisor dispatch authority unloaded; reconnect a compatible Host')
    // Give auxiliary calls without a signal an immutable run binding too.
    if (options.signal === undefined) {
      const bound = { ...options, signal: new AbortController().signal }
      options = Object.isFrozen(options) ? Object.freeze(bound) : bound
    }
    capture?.(options)
    if (prepared === undefined) {
      // Hand-built session calls also need a prepared handle: the native raw
      // path otherwise performs async adapter preparation inside adapterStream.
      return (async function* () {
        if (originalRegistration === undefined) throw new Error('Incompatible DSH raw dispatch boundary; refusing provider invocation')
        // Only config scalars may be cloned/frozen by prepareCall. Passing the
        // entire request would clone AbortSignal into a nonfunctional object.
        const config = Object.fromEntries(['provider', 'model', 'reasoningEffort', 'temperature', 'maxTokens', 'stop']
          .filter(key => options[key] !== undefined).map(key => [key, options[key]]))
        const call = await runtime.prepareCall(config, options.signal)
        if (!active) throw new Error('Supervisor dispatch authority unloaded')
        const request = { ...options, ...call.config }
        if (Object.isFrozen(options)) Object.freeze(request)
        // The raw request already traversed llm/stream (including compaction
        // middleware). Its prepared handle must not run that waterfall twice.
        preparedRaw.add(request)
        auxiliaryPrepared.add(request)
        try { yield* call.stream(request) } finally { preparedRaw.delete(request) }
      })()
    }
    if (typeof prepared.dispatch !== 'function') throw new Error('Incompatible DSH prepared dispatch; refusing provider invocation')
    const auxiliary = auxiliaryPrepared.has(options) || options.purpose !== undefined
    return original.call(this, options, { ...prepared, dispatch: request => guard(request, (bounded = request) => {
      if (!active) throw new Error('Supervisor dispatch authority unloaded')
      return prepared.dispatch(bounded)
    }, auxiliary) })
  }
  wrapped[BOUNDARY] = { original }
  runtime.adapterStream = wrapped
  if (originalRegistration !== undefined) {
    const registrationWrapper: Wrapped = function (this: DispatchRuntime, options, prepared) {
      return preparedRaw.delete(options)
        ? runtime.adapterStream(options, prepared)
        : originalRegistration.call(this, options, prepared)
    }
    registrationWrapper[BOUNDARY] = { original: originalRegistration }
    runtime.streamWithRegistration = registrationWrapper
  }
  // Keep a closed boundary until a replacement plugin installs its guard.
  return () => { active = false }
}
