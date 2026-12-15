import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { connect, dir, local } from './runtime.mjs'
import { isPin, readPin, selectSnapshot } from './link.mjs'

const pages = new Map([['/desktop','desktop.html'],['/desktop.js','desktop.js'],['/desktop.css','desktop.css']])
export function linkedBoard(original, readHost, stateDir) {
  return createServer(async (req,res)=>{
    const path = req.url.split('?')[0]
    if (!pages.has(path) && path!=='/api/desktop') {
      original.emit('request',req,res)
      return
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    const origin = local(req.socket.localPort)
    if (req.method!=='GET' || req.headers.host!==new URL(origin).host ||
        (req.headers.origin && req.headers.origin!==origin)) return res.writeHead(403).end()
    try {
      if (pages.has(path)) {
        const type = path==='/desktop' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css'
        res.setHeader('Content-Type',type+'; charset=utf-8')
        return res.end(await readFile(new URL(pages.get(path),import.meta.url)))
      }
      if (req.headers['x-dsh-board']!=='1') return res.writeHead(403).end()
      const params = new URL(req.url,origin).searchParams
      const pin = params.size ? {instance:params.get('host'),key:params.get('run')} : await readPin(stateDir)
      if (params.size && (params.size!==2 || !isPin(pin))) return res.writeHead(400).end()
      const host = await readHost()
      const result = selectSnapshot(host,pin)
      res.setHeader('Content-Type','application/json; charset=utf-8')
      res.end(JSON.stringify({...result,instance:host.instance,version:1}))
    } catch { res.writeHead(503).end() }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const {source,serve} = await import('../board/server.mjs')
  const {manager,p,instance} = await connect(true)
  const read = source(manager,'主机 A')
  const server = linkedBoard(serve([read]),read,dir)
  server.on('error',err=>{
    manager.stopClients()
    console.error('Cannot start board on configured port:',err.code)
    process.exitCode=1
  })
  server.listen(p.boardPort,'127.0.0.1',()=>console.log(local(p.boardPort)+'/desktop',instance))
}
