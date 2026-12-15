export interface TokenBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}
export function usageSample(event: { type: string; data: unknown }): { key: string; buckets: TokenBuckets } | undefined
export function meteredCompactions(events: readonly { type: string; seq: number; data: unknown }[], asOfSeq?: number): Set<string>
export function observedRoute(events: readonly {type:string; seq:number; data:unknown}[], boundary:number,
  plan:{provider:string; root:{model:string;effort:string}}):{headers:number;status:'matched'|'mismatch'|'unobserved'}
