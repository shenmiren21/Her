// Exercise the original scripts with in-memory Wails bindings and no gateway.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const html=fs.readFileSync('web/index.html','utf8')
const el={classList:{remove(){},toggle(){}},focus(){},appendChild(){return el},close(){},querySelector(){return el},querySelectorAll(){return []},insertAdjacentHTML(){},showModal(){}}
const calls=[],handlers={},writes=[]
const bindings={Load:async()=>'',Save:async raw=>writes.push(JSON.parse(raw)),Chat:async(id,q)=>{
 calls.push(JSON.parse(q))
 handlers['her:'+id]('答')
 return '答复\n建议回复：好的'
}}
const c=vm.createContext({console,document:{body:el,createElement:()=>el,querySelector:()=>el,querySelectorAll:()=>[]},msg:{},app:{},files:{},feed:el,dlg:el,
 window:{addEventListener(){},go:{main:{App:bindings}},runtime:{EventsOn(k,f){handlers[k]=f;return ()=>delete handlers[k]}}},
 alert(e){throw Error(e)},assert,calls,writes})
for(const script of [html.split('<script>')[1].split('</script>')[0],...['ui','desktop'].map(n=>fs.readFileSync('web/'+n+'.js','utf8'))]) vm.runInContext(script,c)
vm.runInContext(`(async()=>{
 await init()
 assert.match(app.innerHTML,/HER/)
 config.services=[{models:'fixture',temp:0.3,tokens:512}]
 config.selected=[0,'fixture']
 msg.value='临时文字'
 await send()
 assert.equal(calls.length,1)
 assert.equal(writes.at(-1).logs.length,0)
 people.push('测试')
 bindPerson(0)
 await pending
 assert.equal(writes.at(-1).logs[0][1][1],'答复\\n建议回复：好的')
 go(1,0)
 msg.value='群聊'
 await send()
 assert.equal(calls.length,4)
 for(const req of calls.slice(1))assert(!JSON.stringify(req).includes('临时文字')&&!JSON.stringify(req).includes('答复'))
 msg.value='@HER 继续'
 await send()
 assert.equal(calls.length,5)
 assert.equal(writes.at(-1).rooms[0].log.length,6)
 const pics=['data:image/png;base64,AA==']
 rooms[0].log.push([-1,'截图',pics])
 const old=api().Save
 api().Save=async raw=>{await old(raw);return ['/screenshots/'+'a'.repeat(64)]}
 await persist()
 api().Save=old
 await persist()
 assert.equal(writes.at(-1).rooms[0].log.at(-1)[2][0],'/screenshots/'+'a'.repeat(64))
 go(2)
 settings(0)
 assert.match(panel.innerHTML,/Magpie/)
 console.log('Frontend bindings passed')
})()`,c).catch(e=>{console.error(e);process.exitCode=1})
