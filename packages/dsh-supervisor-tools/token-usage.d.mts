export interface TokenBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}
export function usageSample(event: { type: string; data: unknown }): { key: string; buckets: TokenBuckets } | undefined
export function meteredCompactions(events: readonly { type: string; seq: number; data: unknown }[], asOfSeq?: number): Set<string>
