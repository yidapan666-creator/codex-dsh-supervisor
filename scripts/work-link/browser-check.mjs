// Optional browser contract check. No connection to a real Host or Desktop.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { linkedBoard } from './board.mjs'
import { digest, observeAdmissions } from './link.mjs'
const require = createRequire(import.meta.url)
const {chromium} = require('playwright')
const dir = await mkdtemp(join(tmpdir(),'work-link-browser-'))
const host='example-a'
const instance=digest(host).slice(0,16)
const id=digest(host+':run-a').slice(0,20)
const row={id,status:'WAITING',executing:true,label:'同名任务 <img src=x>',items:[]}
const view={online:true,instance,runs:[{...row,id:'0'.repeat(20)},row]}
let calls=0
const task=async args=>{
  calls++
  return {...args,hostInstanceId:host,runId:'run-a',boardKey:id,accepted:true}
}
const manager=observeAdmissions({task},dir,host)
const server=linkedBoard(createServer((_,res)=>res.writeHead(404).end()),async()=>view,dir)
let browser
try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port+'/desktop'
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BIN})
  const page=await browser.newPage({viewport:{width:338,height:680}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const wait = text=>page.getByText(text,{exact:true}).first().waitFor({timeout:10000})
  await page.goto(url)
  await wait('尚未收到派发回执')
  await manager.task({sessionId:'a',requestId:'request'})
  await wait('执行中')
  assert.equal(await page.locator('img').count(),0)
  await page.locator('#pin').click()
  await page.waitForURL(url+'#'+instance+'.'+id)
  await wait('执行中')
  for (const message of ['已读取任务约束','已检查交付物']) {
    const time=Date.now()
    row.items.push({id:'p'+time,time,message,title:'进展'})
    await wait(message)
    const lag=Date.now()-time
    assert(lag<10000)
    console.log(message,lag+' ms')
  }
  view.online=false
  await wait('连接中断，记录可能已过期')
  assert.equal(await page.locator('li').count(),0)
  view.online=true
  await page.reload()
  await wait('已检查交付物')
  assert.equal(await page.locator('li').count(),2)
  view.instance='f'.repeat(16)
  await wait('主机不匹配，未关联任务')
  assert.equal(await page.locator('li').count(),0)
  view.instance=instance
  row.status='COMPLETED'
  row.executing=false
  row.items.push({id:'end',time:Date.now(),title:'提交交接',message:'测试完成'})
  await wait('运行完成')
  await wait('尚无独立验收结论')
  assert.equal(await page.locator('li').count(),3)
  assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true)
  assert.equal(calls,1)
  assert.deepEqual(errors,[])
  console.log('PASS: 1 simulated admission, 2 updates, reconnect, wrong Host, terminal handoff')
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  await rm(dir,{recursive:true,force:true})
}
