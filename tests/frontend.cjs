// Exercise the original scripts with in-memory Wails bindings and no gateway.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const html=fs.readFileSync('web/index.html','utf8')
const el={open:true,contains(){return true},addEventListener(){},removeEventListener(){},classList:{remove(){},toggle(){}},focus(){},appendChild(){return el},close(){},querySelector(){return el},querySelectorAll(){return []},insertAdjacentHTML(){},showModal(){}}
const calls=[],handlers={},writes=[]
const bindings={Load:async()=>'',Save:async raw=>writes.push(JSON.parse(raw)),Chat:async(id,q)=>{
 calls.push(JSON.parse(q))
 handlers['her:'+id]('答')
 return '答复\n建议回复：好的'
}}
const c=vm.createContext({console,URL:{revokeObjectURL(){}},attached:{},document:{body:el,createElement:()=>el,querySelector:()=>el,querySelectorAll:()=>[]},msg:{style:{},scrollHeight:38,focus(){}},app:{},files:{},feed:el,dlg:el,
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
 await memoryDraft(0)
 assert.equal(config.mem.length,0)
 assert.match(panel.innerHTML,/确认记忆/)
 commit({name:'测试偏好'})
 assert.equal(config.mem[0].who,'1')
 config.events=[{person:'0',date:'2026-12-11',name:'见面'},{person:'1',date:'2026-12-10',name:'其他联系人隐私'},{person:'0',date:'2026-12-01',name:'约定'}]
 await compareEvents(0)
 assert.deepEqual(JSON.parse(calls.at(-1).messages[1].content).map(e=>e.name),['约定','见面'])
 assert(!prepare(0,[],'另一人',[],1,false).includes('测试偏好'))
 assert.throws(()=>taskPayload('测试','', ['fake']),/图片输入/)
 config.services[0].vision=true
 assert.equal(JSON.parse(taskPayload('测试','',['fake'])).messages[1].content[1].image_url.url,'fake')
 photos=['blob:test']
 const realReader=asData
 asData=async()=> 'data:image/png;base64,AA=='
 msg.value='我的问题'
 await readPhotos()
 assert.equal(photos.length,1)
 assert.match(panel.innerHTML,/校对聊天记录/)
 panel.onsubmit({preventDefault(){},target:{elements:{draft:{value:'已校对'}}}})
 assert.equal(photos.length,0)
 assert.match(msg.value,/我的问题.*已校对/s)
 asData=realReader
 calls.splice(1)
 go(1,0)
 msg.value='群聊'
 await send()
 assert.equal(calls.length,4)
 for(const req of calls.slice(1))assert(!JSON.stringify(req).includes('临时文字')&&!JSON.stringify(req).includes('答复'))
 msg.value='@HER 继续'
 await send()
 assert.equal(calls.length,5)
 assert.equal(writes.at(-1).rooms[0].log.length,6)
 await summarizeRound(3)
 const packet=JSON.parse(calls.at(-1).messages[1].content)
 assert.equal(packet.views.length,3)
 assert.equal(packet.question,'群聊')
 assert(!JSON.stringify(packet).includes('@HER'))
 assert.equal(roundData(rooms[0].log,5).views.length,1)
 const batch=room().log
 const boundary=batch.length
 batch.push([-1,'两位独立顾问'],[0,'甲'],[1,'乙'],[2,'请求失败：网络'])
 const prior=calls.length
 await summarizeRound(boundary+1)
 assert.equal(calls.length,prior,'one reply must not trigger summary')
 await summarizeRound(boundary+3)
 assert.equal(calls.length,prior+1,'two valid replies must trigger summary')
 assert.deepEqual(JSON.parse(calls.at(-1).messages[1].content).views.map(v=>v.text),['甲','乙'])
 batch.length=boundary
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
 settings(9)
 assert.match(panel.innerHTML,/加密备份/)
 archiveDialog(false)
 assert.match(panel.innerHTML,/再次输入密码/)
 archiveDialog(true)
 assert.match(panel.innerHTML,/选择备份文件/)
 assert(!snapshot(true).includes('备份密码'))
 assert.equal(historyHits('临时文字','c0').length,1)
 assert.equal(historyHits('临时文字','bots').length,0)
 assert.equal(historyHits('答复','analysis').length,1)
 assert.equal(historyHits('@her 继续','r0').length,1)
 assert.equal(historyHits('截图','r0').length,1)
 assert.equal(historyHits('群聊','c0').length,0)
 assert.equal(historyHits('临时文字 不存在的词','analysis').length,0,'all keywords required')
 assert.equal(historyHits('临时文字 测试','analysis').length,1)
 const imported=skillText('SKILL.md','---\\nname: 顾问\\n---\\n谨慎分析')
 assert.equal(imported.name,'顾问')
 assert.equal(imported.body,'谨慎分析')
 assert.throws(()=>skillText('test.exe','foo'))
 assert.throws(()=>skillText('bad.md',''))
 skill();const count=config.skills.length;assert.equal(commit({name:config.skills[0].name,body:"不同正文"}),false);assert.equal(commit({name:"新名称",body:config.skills[0].body}),false);assert.equal(config.skills.length,count)
 settings(3)
 assert.match(panel.innerHTML,/批量导入/)
 const prevQuery=document.querySelector;document.querySelector=k=>k==="#models"?{}:prevQuery(k)
 agent(-1,false,0)
 assert.match(panel.innerHTML,/HER 副本/)
 document.querySelector=prevQuery
 config.me={bio:'个人资料样例'}
 config.people[0]={notes:'联系人样例'}
 Object.assign(config.agents[0],{profile:false,contact:false,memory:false,history:false})
 const limited=prepare(0,logs[0],'当轮问题',[],0,false)
 for(const secret of ['个人资料样例','联系人样例','测试偏好','临时文字','见面'])assert(!limited.includes(secret))
 assert(limited.includes('当轮问题'))
 const timed=parseDialogue(['09:30 对方：好','---','09:31 对方：好'].join(String.fromCharCode(10)))
 assert.deepEqual(mergePages([],timed).rows.map(r=>r.time),['09:30','09:31'],'different times must survive overlap')
 assert.equal(mergePages([], [timed[0],timed[0]]).removed.length,1)
 const chunks=parseDialogue(['9:00 我：周末见','对方：好的','---','对方：好的','我：好的','10:00 我：好的'].join(String.fromCharCode(10)))
 const merged=mergePages([],chunks)
 assert.equal(merged.rows.length,4)
 assert.equal(merged.removed.length,1)
 assert.equal(merged.rows[0].time,'09:00')
 assert.equal(mergePages(merged.rows,[merged.rows]).rows.length,0)
 assert.throws(()=>parseDialogue('24:00 我：错误'))
 assert.throws(()=>parseDialogue('顾问：我的判断'))
 config.originals=merged.rows.map((x,k)=>({...x,person:0,key:k+1,date:k===0?'2026-01-01':'2026-01-02'}))
 config.originals.push({person:1,key:5,date:'2026-01-03',speaker:'我',text:'隔离内容'})
 assert(!prepare(0,[],'问题',[],0,false).includes('周末见'))
 config.agents[0].history=true
 const analysis=prepare(0,[],'问题',[],0,false)
 assert(analysis.includes('周末见')&&!analysis.includes('隔离内容'))
 assert(!prepare(0,[],'群聊',[],-1,true).includes('周末见'))
 assert.match(evidence('[M1][M5][M999]',originals(0)),/无法/)
 assert(!evidence('[M5]',originals(0)).includes('隔离内容'))
 await sourceTrend(0)
 assert(!JSON.stringify(calls.at(-1)).includes('隔离内容'))
 assert.equal(JSON.parse(snapshot(true)).originals,undefined)
 assert.equal(JSON.parse(snapshot(true)).config.originals.length,5)
 const longLog=Array.from({length:100},(_,i)=>[-1,'消息'+i])
 const compact=compactTurns(longLog)
 assert.equal(compact.length,25)
 assert.equal(compact.at(-1)[1],'消息99')
 assert.match(compact[0][1],/折叠/)
 assert.equal(longLog.length,100)
 const buttons={}
 const originalQuery=document.querySelector
 document.querySelector=k=>buttons[k]??={}
 config.mem=[{who:'1',topic:'饮食',name:'吃辣'},{who:'2',topic:'饮食',name:'吃辣'}]
 const candidate={who:'1',topic:'饮食',name:'不吃辣'}
 assert.equal(memoryWrite(candidate,0),false)
 assert.equal(config.mem.length,2)
 buttons['#replaceOld'].onclick()
 assert.equal(config.mem.filter(m=>+m.who===1)[0].name,'不吃辣')
 assert.equal(config.mem.filter(m=>+m.who===2)[0].name,'吃辣')
 assert.equal(memoryWrite(candidate,0),false)
 assert.equal(config.mem.length,2)
 document.querySelector=originalQuery
 await pending
 assert.match(probeError('Magpie HTTP 401'),/认证/)
 assert.match(probeError('Magpie HTTP 429'),/限流/)
 assert.match(probeError('Magpie HTTP 404'),/模型不存在/)
 assert(!probeError('sensitive response').includes('sensitive'))
 assert.equal((analysisBody(0,'单段原文').match(/单段原文/g)||[]).length,1)
 assert(!analysisBody(0,'请求失败：超时').includes('reply-actions'))
 assert(!analysisBody(0,'…',true).includes('收藏'))
 assert.equal((analysisBody(0,'…',true).match(/<i>/g)||[]).length,3)
 assert(!analysisBody(0,'<script>').includes('<script>'))
 const day='2026-09-10'
 const fragment=['10:01 我：早','10:02 对方：早'].join(String.fromCharCode(10))
 const previous=datedBatch(fragment+String.fromCharCode(10)+'12:00 我：中午好',day,[]).rows
 assert.equal(datedBatch(fragment,day,previous).rows.length,0)
 assert.equal(datedBatch(fragment,'2026-09-11',previous).rows.length,2)
 assert.equal(datedBatch('10:03 我：早',day,previous).rows.length,1)
 config.mem=[{name:'茶',who:'1',sourceKey:88}]
 memoryWrite({name:'茶叶',who:'1'},0,0)
 assert.equal(config.mem[0].sourceKey,88)
 memoryWrite({name:'茶叶',who:'2'},0,0)
 assert.equal(config.mem[0].sourceKey,undefined)
 console.log('Frontend bindings passed')
})()`,c).catch(e=>{console.error(e);process.exitCode=1})
