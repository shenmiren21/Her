// Run with node --test tests/demo.cjs. Execute both real scripts against a small DOM stand-in.
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const read = name => readFileSync(join(__dirname, '../web', name), 'utf8')
const inline = read('index.html').match(/<script>([\s\S]*?)<\/script>/)[1]
const ui = read('ui.js')
const key = 'her.ui.v5'
function boot(data = new Map()) {
  const writes = [], revoked = [], alerts = [], appended = []
  let urls = 0, renders = 0
  const node = {
    value:'', elements:{type:{}}, focus(){}, close(){}, showModal(){}, remove(){},
    classList:{toggle(){}, remove(){}}, querySelector(){return node},
    insertAdjacentHTML(where, html){appended.push(html)}
  }
  const context = vm.createContext({
    window:{addEventListener(type,fn){this[type]=fn}},
    document:{querySelector:q=>q==='#panel select'?{value:'1'}:node, createElement:()=>node, body:{...node,appendChild:x=>x}},
    msg:{}, app:{set innerHTML(html){renders++;context.msg.value=''}},
    feed:{...node}, attached:{}, files:{}, dlg:node,
    alert:t=>alerts.push(t), confirm:()=>true,
    URL:class extends URL {
      static createObjectURL(){return 'blob:'+ ++urls}
      static revokeObjectURL(u){revoked.push(u)}
    },
    localStorage:{
      get length(){return data.size}, key:i=>[...data.keys()][i],
      getItem:k=>data.get(k)??null,
      setItem(k,v){writes.push([k,v]);data.set(k,v)},
      removeItem:k=>data.delete(k)
    }
  })
  const run = code=>vm.runInContext(code,context)
  run(inline); run(ui)
  return {run, data, writes, revoked, appended, alerts, renders:()=>renders}
}

test('temporary sends never write or rebuild the existing feed, binding is final',()=>{
  const {run,writes,renders,appended,data}=boot()
  run(`send(); msg.value='first';send(); msg.value='<second>';send()`)
  assert.equal(writes.length,0)
  assert.equal(renders(),2)
  assert.equal(appended.length,1)
  assert.match(appended[0],/&lt;second&gt;/)
  assert.doesNotMatch(appended[0],/first|feedback/)
  assert.doesNotMatch(run('snapshot()'),/first/)
  run('bindPerson(1);bindPerson(0)')
  assert.equal(run('linked[id]'),1)
  assert.equal(boot(data).run('logs.at(-1).length'),4)
  run(`msg.value='third';send()`)
  assert.match(appended.at(-1),/feedback\(2\)/)
  run('go(0,2);bindPerson(0);bindPerson(1)')
  assert.equal(run('linked[2]'),0)
  assert.equal(run('topics.length'),4)
})

test('v5 reload, bounded append size, group replies and checkpoint recovery',t=>{
  const legacy=boot().run(`logs[0].push([-1,'x'.repeat(100000)]);snapshot()`)
  const data=new Map([[key,legacy]])
  const {run,writes,appended}=boot(data)
  run(`go(0,0);msg.value='test';send();go(1,0);msg.value='all';send()`)
  assert.equal(writes.length,2)
  assert.ok(writes.every(([,v])=>v.length<1000))
  assert.equal(data.get(key),legacy)
  assert.equal(appended.at(-1).match(/class=bubble/g).length,3)
  t.diagnostic(`checkpoint ${legacy.length} chars, appended ${writes.map(([,v])=>v.length).join(', ')} chars`)
  const reload=boot(data)
  assert.equal(reload.run('logs[0].length'),5)
  assert.equal(reload.run('rooms[0].log.length'),4)
  reload.run('persist()')
  assert.equal(data.has(writes[0][0]),false)
  data.set(...writes[0]) // interrupted cleanup after checkpoint
  const next=boot(data)
  assert.equal(next.run('logs[0].length'),5)
  assert.deepEqual(next.alerts,[])
  next.run('clearChats()')
  assert.equal(data.has(writes[0][0]),false)
})

test('draft, temporary, bound and room screenshots have distinct lifetimes',()=>{
  const {run,revoked,data}=boot()
  run(`const picture=[{type:'image/png'}];add(picture);removePhoto(0);add(picture);go(0);add(picture);send();start(1)`)
  assert.deepEqual(revoked,['blob:1','blob:2','blob:3'])
  run('add(picture);send();go(1,0);add(picture);send();go(0)')
  assert.equal(revoked.length,3)
  assert.ok([...data.values()].every(v=>!v.includes('blob:')))
  assert.equal(boot(data).run('logs.at(-1)[0][1]'),'[截图未保存]')
  run('clearChats()')
  assert.deepEqual(revoked,['blob:1','blob:2','blob:3','blob:4','blob:5'])
  assert.equal(boot(data).run('logs.length+rooms[0].log.length'),0)
  assert.ok([...data.keys()].every(k=>!k.includes('.append.')))
})

test('failed service edit leaves all model references unchanged',()=>{
  const {run}=boot()
  run(`config.services=[{models:'a,b,c',url:'http://localhost'}];config.agents=[{src:'1',model:'1'},{src:'1',model:'2'}];service(0)`)
  const before=run('JSON.stringify(config)')
  assert.equal(run(`chips=['b','a'];commit({url:'http://localhost'})`),false)
  assert.equal(run('JSON.stringify(config)'),before)
  run(`chips=['b','c','a'];commit({url:'http://localhost'})`)
  assert.equal(run('config.agents.map(a=>a.model).join()'),'0,1')
})

test('failed append retries with a full checkpoint on next message',()=>{
  const {run,data,alerts}=boot()
  run(`persist();go(0,0);const write=localStorage.setItem;localStorage.setItem=()=>{throw Error()};msg.value='retry';send();localStorage.setItem=write;msg.value='next';send()`)
  assert.equal(alerts.length,1)
  assert.equal(boot(data).run('logs[0][2][1]'),'retry')
})

test('long chat checkpoints replay every reply without rebuilding the page',()=>{
  const {run,data,renders}=boot()
  run(`persist();go(0,0);for(let n=0;n<130;n++){msg.value='test';send()}`)
  assert.equal(renders(),2)
  assert.equal([...data.keys()].filter(k=>k.includes('.append.')).length,2)
  assert.equal(boot(data).run('logs[0].length'),262)
})

test('external storage changes block both stale snapshots and appends',()=>{
  const tab=boot()
  tab.run('persist()')
  const stale=boot(tab.data)
  tab.run(`go(0,0);msg.value='newer';send()`)
  stale.run(`window.storage({key:deltaPrefix+'0'});go(0,0);msg.value='stale';send();persist()`)
  assert.equal(stale.writes.length,0)
  assert.equal(stale.alerts.length,1)
  assert.equal(boot(tab.data).run('logs[0].at(-2)[1]'),'newer')
})

test('unreadable snapshots and malformed appends are preserved',()=>{
  for(const raw of ['{','null','{"version":6}','{"version":5}',boot().run('snapshot()')]){
    const data=new Map([[key,raw],[key+'.append.0','{']])
    const tab=boot(data)
    tab.run(`go(0,0);msg.value='x';send();persist()`)
    assert.equal(tab.alerts.length,1)
    assert.equal(tab.writes.length,0)
    assert.equal(data.get(key),raw)
    assert.equal(data.get(key+'.append.0'),'{')
  }
})

test('10,000 Chinese messages, UTF-8 bytes including keys and exact reload',t=>{
  const seed=boot()
  seed.run(`logs=[Array.from({length:10000},(_,i)=>[i%2?0:-1,'聊'.repeat(100)])];topics=['测试'];linked.length=1;persist()`)
  const tab=boot(seed.data)
  tab.run(`id=0;msg.value='问'.repeat(100);send()`)
  assert.equal(tab.writes.length,1)
  const expected=tab.run('snapshot()')
  const full=Buffer.byteLength(key)+Buffer.byteLength(expected)
  const delta=tab.writes.reduce((total,[k,v])=>total+Buffer.byteLength(k)+Buffer.byteLength(v),0)
  const refreshed=boot(seed.data)
  assert.equal(refreshed.run('logs[0].length'),10002)
  assert.equal(refreshed.run('snapshot()')===expected,true)
  assert.ok(delta<1000 && full>3000000)
  t.diagnostic(`UTF-8 including keys: full v5 ${full} B, append ${delta} B`)
})

test('missing checkpoint or interrupted message sequence blocks writes',()=>{
  const seed=boot()
  seed.run(`persist();go(0,0);msg.value='one';send();msg.value='two';send()`)
  for(const missing of [key,key+'.append.0']){
    const data=new Map(seed.data)
    data.delete(missing)
    const tab=boot(data)
    tab.run('persist()')
    assert.equal(tab.writes.length,0)
    assert.equal(tab.alerts.length,1)
  }
})


test('128 sends including checkpoint reduce encoded writes and restore exactly', t => {
  const seed = boot()
  seed.run(`logs=[Array.from({length:10000},(_,i)=>[i%2?0:-1,'聊'.repeat(100)])];topics=['测试'];linked.length=1;persist()`)
  const tab = boot(seed.data)
  tab.run('id=0')
  let legacy = 0
  for(let i=0;i<128;i++) {
    tab.run(`msg.value='问'.repeat(100);send()`)
    legacy += Buffer.byteLength(key) + Buffer.byteLength(tab.run('snapshot()'))
  }
  const current = tab.writes.reduce((n,[name,value])=>n+Buffer.byteLength(name)+Buffer.byteLength(value),0)
  assert.equal(tab.writes.filter(([name])=>name===key).length,1)
  assert.ok(boot(seed.data).run('snapshot()')===tab.run('snapshot()'))
  assert.ok(legacy/current>100)
  t.diagnostic(`128 sends including one full checkpoint: ${legacy} vs ${current} bytes, ratio ${(legacy/current).toFixed(2)}x`)
})
