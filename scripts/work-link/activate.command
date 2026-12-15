#!/bin/zsh -f
# Launch locally from Finder or Terminal. Never takes, copies or prints an API key.
set -eu
cd "${0:A:h}/../.."
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if [[ "${1:-}" == rollback ]]; then
  exec node scripts/work-link/config.mjs rollback
fi
if (( $# )); then
  echo "Usage: activate.command [rollback]" >&2
  exit 2
fi
node scripts/work.mjs up
node scripts/work-link/config.mjs check
node --input-type=module <<'JS'
import {connect} from './scripts/work-link/runtime.mjs'
const fail = () => {
  console.error('无法确认 Work Host 已配置 DeepSeek 密钥。请先在该 Host 中配置。桌面配置未更改。')
  process.exitCode = 1
}
const timer = setTimeout(() => { fail(); process.exit(1) }, 12000)
let manager
try {
  const work = await connect(true)
  manager = work.manager
  const c = manager.connection()
  const result = await c.api.credentials.describe({refs:['DEEPSEEK_API_KEY']})
  const config = result.value ?? result.result?.value
  if (c.currentDescription()?.hostInstanceId !== work.hostId ||
      config?.credentials?.DEEPSEEK_API_KEY?.configured !== true) fail()
} catch { fail() }
finally { manager?.stopClients(); clearTimeout(timer) }
JS
node scripts/work-link/config.mjs activate
node scripts/work-link/config.mjs check
echo '请重新加载桌面 MCP 连接。已有任务仍在原 Host。'
