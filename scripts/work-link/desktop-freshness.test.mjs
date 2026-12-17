import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import test from 'node:test'
import { linkedBoard } from './board.mjs'
import { once } from 'node:events'

const script = readFileSync(new URL('./desktop.js', import.meta.url), 'utf8')
const instance = 'a'.repeat(16)
const key = 'b'.repeat(20)

async function render({payload, requestFails = false}) {
  const now = 1_800_000_000_000
  const elements = new Map()
  class MockDate extends Date { static now() { return now } }
  const createElement = () => ({
    textContent: '', hidden: false, children: [],
    replaceChildren(...nodes) { this.children = nodes },
    append(...nodes) { this.children.push(...nodes) }
  })
  const context = {
    AbortController,
    Date: MockDate,
    location: {hash: ''},
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, createElement())
        return elements.get(id)
      },
      addEventListener() {}, createElement
    },
    window: {addEventListener() {}},
    clearTimeout() {}, setTimeout() { return 0 },
    async fetch(url) {
      if (requestFails) throw new Error('fixture unavailable')
      if (url !== '/api/desktop') throw new Error('unexpected request')
      const data = payload ?? {state:'linked', instance, pin:{instance, key}, run:{
          status:'WAITING', label:'fixture', executing:true, missing:0,
          lastHostEventAt:now-360_000,rootTokens:0,rootUsageObservedAt:now-480_000,
          items:[{id:'last', title:'fixture event', message:'example', time:now-360_000}]
        }}
      return {ok:true, async json() {return data}}
    }
  }
  await runInNewContext(script, context)
  return id => elements.get(id)
}

test('a successful board check is not a current task event or fresh recorded usage', async () => {
  const el = await render({})
  assert.match(el('clock').textContent, /看板连接检查.*不等于任务进展/)
  assert.match(el('fresh').textContent, /Host 最后任务事件.*6 分钟前.*观察偏旧/)
  assert.match(el('meter').textContent, /Root 0 tokens.*最新 Root 用量观察.*8 分钟前.*观察偏旧/)
})

test('mismatched or unavailable usage is unknown, not zero', async () => {
  for (const rootTokens of [null, undefined, -1]) {
    const el = await render({payload:{state:'linked',instance,pin:{instance,key},run:{
      status:'WAITING', label:'fixture', missing:0, items:[],rootTokens,
    }}})
    assert.match(el('meter').textContent, /用量未知.*不等于 0/)
  }
})

test('offline does not reuse the last successful check or show a task snapshot', async () => {
  const el = await render({requestFails:true})
  assert.match(el('clock').textContent, /连接检查失败/)
  assert.equal(el('live').hidden, true)
  assert.equal(el('events').children.length, 0)
})

test('future event time is unknown rather than just now', async () => {
  const el = await render({payload:{state:'linked', instance, pin:{instance,key}, run:{
    status:'WAITING', label:'fixture', executing:true, lastHostEventAt:1_800_000_000_001, items:[{id:'last',title:'future event',message:'example',time:1_800_000_000_001}]
  }}})
  assert.match(el('fresh').textContent, /时间未知/)
})


test('real loopback Desktop endpoint delivers an allowlisted same-run observation',async()=>{
  const now = Date.now()
  const row = {id:key,label:'fixture',status:'WAITING',items:[],mode:'reviewed',
    lastHostEventAt:now-1000,rootUsageObservedAt:now-5000,rootTokens:0,internal:'not public'}
  let data={instance,online:true,runs:[row]}
  const server=linkedBoard(null,async()=>data,'.').listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const read=async()=>fetch(origin+'/api/desktop?host='+instance+'&run='+key,{headers:{'X-DSH-Board':'1'}}).then(r=>r.json())
  try{
    const page=await fetch(origin+'/desktop')
    assert.equal(page.status,200)
    assert.match(await page.text(), /desktop\.js/)
    const known=await read()
    assert.equal(known.state,'linked')
    assert.equal(known.run.lastHostEventAt,now-1000)
    assert.equal(known.run.rootUsageObservedAt,now-5000)
    assert.equal(known.run.rootTokens,0)
    assert.equal('internal' in known.run,false)
    data={...data,runs:[{...row,rootTokens:undefined,rootUsageObservedAt:undefined}]}
    const unknown=await read()
    assert.equal(unknown.run.rootTokens,null)
    assert.equal(unknown.run.rootUsageObservedAt,null)
    data={...data,instance:'c'.repeat(16)}
    assert.equal((await read()).state,'mismatch')
  } finally {
    await new Promise(resolve=>server.close(resolve))
  }
})
