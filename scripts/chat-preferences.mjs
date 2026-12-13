// Read-only bridge for Codex sessions whose MCP predates dsh_prepare.
// Never submits the user's task or exposes a Host credential.
import { preferencesFile, readPreferences, chatPlan } from '../packages/mcp-server/dist/chat-preferences.js'
const {saved} = readPreferences(preferencesFile)
const plan = chatPlan(saved)
const {model, effort} = plan.root
console.log(JSON.stringify({
  source:saved?'saved':'built-in',profile:plan.profile,supervisorAdvice:plan.supervisorAdvice,
  legacyTaskOptions:{
    provider:plan.provider,model:model==='deepseek-flash'?'deepseek-v4-flash':model,reasoningEffort:effort,
    authority:{maxDirectChildren:plan.maxChildren},...(saved?.maxTokens?{tokenBudget:{maxTokens:saved.maxTokens}}:{}),
  },
  workerRoutingSupported:false,
}))
