export function readProject(cwd: string, objective?: string, sessionId?: string): Promise<{
  projectDigest: string; agreement: string; notes: string[]; excluded: number; omitted: number; state: 'checked' | 'absent' | 'unavailable'
}>
export function sourceHash(root: string, relative: string): Promise<string>
export function checkMemory(markdown: string, today: string | undefined, digest: (file: string) => Promise<string>): Promise<{
  records: Array<{ id: string; text: string; contentHash: string; source: { uri: string; path: string; symbol: string } }>
  rejected: Array<{ title: string; reason: string }>
}>
