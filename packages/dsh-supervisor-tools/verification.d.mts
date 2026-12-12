type Outcome = 'passed' | 'failed' | 'pending'
export function bashVerification(args: unknown, outcome: Outcome | undefined, data: unknown): {
  labels: string[]
  outcome: Outcome
  /** Internal identity only. Contains raw arguments and must never be surfaced. */
  retryKey?: string
}
