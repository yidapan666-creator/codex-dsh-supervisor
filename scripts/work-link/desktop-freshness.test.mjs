import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import test from 'node:test'

const script = readFileSync(new URL('./desktop.js', import.meta.url), 'utf8')
const instance = 'a'.repeat(16)
const key = 'b'.repeat(20)

async function render({payload, detail, requestFails = false}) {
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
      if (url !== '/api/desktop' && url !== '/api/runs') throw new Error('unexpected request')
      const data = url === '/api/desktop'
        ? payload ?? {state:'linked', instance, pin:{instance, key}, run:{
          status:'WAITING', label:'fixture', executing:true, missing:0,
          items:[{id:'last', title:'fixture event', message:'example', time:now-360_000}]
        }}
        : detail ?? []
      return {ok:true, async json() {return data}}
    }
  }
  await runInNewContext(script, context)
  return id => elements.get(id)
}

test('a successful board check is not a current task event or fresh recorded usage', async () => {
  const el = await render({detail:[{instance, online:true, runs:[{id:key,status:'WAITING',rootTokens:0}]}]})
  assert.match(el('clock').textContent, /看板连接检查.*不等于任务进展/)
  assert.match(el('fresh').textContent, /最后可见任务事件.*6 分钟前.*观察偏旧/)
  assert.match(el('meter').textContent, /Root 0 tokens.*已记录的 Root 样本.*更新时间未知/)
})

test('mismatched or unavailable usage is unknown, not zero', async () => {
  for (const detail of [[], [{instance:'c'.repeat(16), online:true,runs:[{id:key,status:'WAITING',rootTokens:9}]}]]) {
    const el = await render({detail})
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
    status:'WAITING', label:'fixture', executing:true, items:[{id:'last',title:'future event',message:'example',time:1_800_000_000_001}]
  }}})
  assert.match(el('fresh').textContent, /时间未知/)
})
