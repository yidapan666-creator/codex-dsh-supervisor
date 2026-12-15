interface BoundaryEvent { type: string; seq: number; data: unknown }
export function currentTurnEnd<T extends BoundaryEvent>(events: readonly T[], afterSeq?: number): T | undefined
export function terminalHandoffBoundaryError(events: readonly BoundaryEvent[], end: BoundaryEvent, result: BoundaryEvent, executionContract?: string): string | undefined
