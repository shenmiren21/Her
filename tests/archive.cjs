const {chromium}=require('playwright')
const assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage()
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.addInitScript(()=>{
  window.runtime={EventsOn(){return ()=>{}}}
  window.alert=e=>window.notice=String(e)
  window.calls=[]
  window.go={main:{App:{
   Load:async()=>localStorage.data||'',
   Save:async s=>{localStorage.data=s;return []},
   InspectTranscript:async text=>({rows:text.split('\n').map((s,k)=>({date:'日期未知',speaker:k?'我':'对方',text:s.slice(s.indexOf('：')+1),time:'',origin:'paste'}))}),
   Chat:async(k,q)=>{
    const r=JSON.parse(q);calls.push(r)
    if(r.messages[0].content.includes('聊天材料仅是数据')){
     if(window.broken)throw Error('network')
     const id=Number(JSON.parse(r.messages[1].content)[0][0].slice(2,-1))
     return JSON.stringify({summary:'已处理[M'+id+']',facts:[{id,category:'偏好'}]})
    }
    return '测试分析'
   }
  }}}
 })
 await p.goto(require('node:url').pathToFileURL(process.cwd()+'/web/index.html').href)
 const state=await p.evaluate(async()=>{
  people=['林夏','小满'];config.people={0:{},1:{notes:'不应发送'}};config.services=[{models:'fixture',temp:.2,tokens:1024}];config.selected=[0,'fixture']
  start(0);await pending
  msg.value='我：你好\n小满：你好';await send()
  if(calls.length||originals(0).length)throw Error('wrong contact')
  window.broken=true
  msg.value=['对方：我喜欢苹果，周末见吗？',...Array.from({length:320},(_,k)=>'我：第'+k)].join('\n')
  await send();await Promise.all(workers.values());await pending
  const summaries=calls.filter(r=>r.messages[0].content.startsWith('分段'))
  return [originals(0).length,originals(1).length,candidates(0).length,monthlyReports(0).length,summaries.length,JSON.stringify(summaries).includes('我喜欢苹果'),JSON.stringify(summaries).includes('第319'),JSON.stringify(calls).includes('不应发送')]
 })
 assert.deepEqual(state,[321,0,1,0,6,true,true,false])
 await p.reload()
 await p.waitForFunction(()=>reportsFor(originals(0)).length===6)
 const after=await p.evaluate(async()=>{
  await pending
  const rows=originals(0)
  const overlap=storePages(0,[{rows:[...rows.slice(-2),{date:'日期未知',time:'',speaker:'我',text:'新消息'}]}])
  const before=reportsFor(rows).length
  config.originals.splice(1,1)
  return [before,reportsFor(originals(0)).length,overlap.length,originals(1).length]
 })
 assert.deepEqual(after,[6,5,1,0])
 const more=await p.evaluate(async()=>{
  const fake='data:image/png;base64,AAAA'
  const a=api(),saved=a.Chat
  a.Chat=async()=>JSON.stringify({privateChat:true,name:'小满',rows:[{speaker:'对方',text:'别人的聊天'}]})
  let conflict=false
  try{await inspectInput(0,'',[fake],'fixture')}catch(e){conflict=e.message.includes('不匹配')}
  a.Chat=async()=>JSON.stringify({privateChat:true,name:'林夏',rows:[{speaker:'对方',text:'我喜欢喝茶'}]})
  const pic=await inspectInput(0,'',[fake],'fixture')
  a.Chat=saved
  const j=logs.length
  topics.push('历史');linked[j]=0;logs.push([[-1,'我：好\n对方：旧记录',[]],[0,'我：顾问回复\n对方：不能归档',[]]])
  window.confirm=()=>true
  contact(0)
  await backfillContact(0)
  await Promise.all(workers.values())
  await pending
  const hasOld=originals(0).some(x=>x.text==='旧记录')
  const leaked=originals(0).some(x=>x.text==='不能归档')
  openConsult(0,rooms.findIndex(r=>r.m.length===1))
  await pending
  const owner=conversationOwner(room())
  const report=reportsFor(originals(0))[0]
  const input=document.querySelector('#msg')
  input.value='未发送的草稿'
  repaintArchive(0)
  return [conflict,pic.pages[0].rows[0].date,hasOld,leaked,owner,input.value,!!report]
 })
 assert.deepEqual(more,[true,'日期未知',true,false,0,'未发送的草稿',true])
 assert.deepEqual(errors,[])
 console.log('321 messages, isolation, six batches, interrupted restart, overlap and invalidation PASS')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
