// Codex stdio entry. Same MCP registration, tools, Host and permission policy.
import { connect, dir } from './runtime.mjs'
import { observeAdmissions, boundedDiscovery } from './link.mjs'

const deadline = setTimeout(()=>{console.error('Work Host unavailable. No task replayed.');process.exit(2)},15000)
const {serveStdio,createServer} = await import('../../packages/mcp-server/work-stdio.mjs')
const {manager,hostId} = await connect()
if (manager.prepare && manager.wait) {
  const {wireWork}=await import('./dispatch.mjs')
  wireWork(manager,dir,hostId)
}
observeAdmissions(manager,dir,hostId)
manager.runs = boundedDiscovery(()=>connect(true),hostId)
clearTimeout(deadline)
serveStdio(()=>createServer(manager),{onerror:()=>console.error('Work MCP transport error')})
