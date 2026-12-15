// Shared by Host recovery and MCP activity. Display labels deliberately collapse
// arguments, so they must never identify a particular retry.
const VERIFICATION_TOKENS = new Set([
  'pnpm', 'npm', 'yarn', 'npx', 'bun', 'deno', 'tsc', 'vitest', 'jest', 'mocha',
  'eslint', 'prettier', 'make', 'gradle', 'mvn', 'ant', 'cargo', 'go', 'dotnet',
  'pytest', 'mypy', 'ruff',
])
const VERIFICATION_ACTIONS = new Set(['build', 'check', 'lint', 'pack', 'run', 'test', 'typecheck', 'verify'])

function verificationCommandLabels(command) {
  const labels = new Set()
  for (const segment of command.split(/&&|\n/)) {
    if (/\|\||(?<!\|)\|(?!\|)/.test(segment)) continue
    const tokens = segment.trim().split(/\s+/)
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? '')) tokens.shift()
    const first = tokens[0]?.toLowerCase()
    if (first === undefined) continue
    let label
    if (first === 'test') {
      const flag = tokens[1]?.toLowerCase()
      label = flag === '-e' || flag === '-f' || flag === '-s' ? `test ${flag}` : 'test'
    } else if (first === 'git' && tokens[1]?.toLowerCase() === 'diff' && tokens.includes('--check')) {
      label = 'git diff --check'
    } else if (VERIFICATION_TOKENS.has(first)) {
      const action = tokens.slice(1).map(token => token.toLowerCase())
        .find(token => VERIFICATION_ACTIONS.has(token))
      label = action === undefined ? first : `${first} ${action}`
    }
    // Only allowlisted words are surfaced, never arbitrary arguments.
    if (label !== undefined) labels.add(label)
  }
  return [...labels]
}

// The pinned native Bash renderer reports nonzero exits as a final text line,
// even when the tool itself succeeded. This is a conservative review hint.
// A process can print the same string, so it must never authorize a decision.
function bashOutcome(args, outcome, data) {
  if (outcome !== 'passed') return outcome ?? 'pending'
  if (args.run_in_background === true) return 'pending'
  const blocks = data?.message?.content
  const content = Array.isArray(blocks) && blocks.find(block => block?.type === 'tool-result')?.content
  const last = Array.isArray(content) && content.at(-1)
  if (last?.type === 'text' && typeof last.text === 'string'
    && /(?:^|\n)\[(?:exit code: [1-9]\d*|killed by signal: SIG[A-Z0-9]+|timed out after \d+ms)\]\r?\n?$/.test(last.text)) return 'failed'
  return 'passed'
}

// Activity labels are intentionally broad. Only a single recognized check
// qualifies for early review, never an install, arbitrary script or shell chain.
function isCheck(command) {
  if (/[\r\n;&|<>`$()]/.test(command)) return false
  return /^(?:(?:pnpm|npm|yarn|bun)(?: run)? (?:test|verify|lint|build|check|typecheck)|(?:npx )?(?:vitest|jest|mocha|tsc|eslint|pytest|mypy)|(?:go|cargo|dotnet|deno|make|gradle|mvn) (?:test|check|build)|ruff check|git diff --check)(?:\s|$)/.test(command)
}

export function bashVerification(args, outcome, data) {
  if (typeof args?.command !== 'string') return { labels: [], outcome: 'pending' }
  const command = args.command.trim()
  const labels = verificationCommandLabels(command)
  const check = { labels, outcome: bashOutcome(args, outcome, data) }
  if (args.run_in_background === true || labels.length !== 1 || !isCheck(command)
    || (args.workdir !== undefined && typeof args.workdir !== 'string')) return check
  // Internal only. Never include the command, arguments or workdir in MCP output.
  return { ...check, retryKey: JSON.stringify([args.workdir ?? null, command]) }
}
