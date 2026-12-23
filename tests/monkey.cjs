// Run from the desktop root. Only synthetic, in-memory state is used.
const {chromium}=require('playwright')
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url')
const url=pathToFileURL(path.resolve(process.env.WEB||'web','index.html')).href
const seed=Number(process.env.SEED||1623),steps=Number(process.env.STEPS||200)
const out=path.resolve(process.env.OUT||'build/monkey')
const replay=process.env.REPLAY&&JSON.parse(fs.readFileSync(process.env.REPLAY))
function install(){
 window.errors=[]
 // Model clipboard denial after one more user gesture, without touching the OS.
 window.clipQueue=[]
 Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>new Promise((_,reject)=>clipQueue.push(()=>reject(Error('clipboard denied'))))}})
 addEventListener('error',e=>errors.push(e.message))
 addEventListener('unhandledrejection',e=>errors.push(String(e.reason)))
 window.alert=()=>{};window.confirm=text=>text.includes("新建空白分析")
 const listeners={}
 window.runtime={EventsOn(k,f){listeners[k]=f;return ()=>delete listeners[k]}}
 window.go={main:{App:{Load:async()=>'',Save:async()=>[],Models:async()=>['demo'],Cancel:async()=>{},StorageProbe:async()=>{},
  Chat:async key=>{listeners['her:'+key]?.('分析');await new Promise(r=>setTimeout(r,18));return '分析依据\n建议回复：好呀'}}}}
}
async function walk({seed,steps,trace,goal}){
 let state=seed>>>0
 const rnd=n=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return Math.floor(state*n/4294967296)}
 const pick=a=>a[rnd(a.length)],delay=n=>new Promise(r=>setTimeout(r,n))
 people=['林夏','小满'];topics=['林夏 · 新分析'];logs=[[[-1,'甲专属'],[0,'推测\n建议回复：好呀']]];linked.push(0)
 config.services=[{name:'测试',models:'demo',vision:true,temp:0.2,tokens:512}]
 config.selected=[0,'demo']
 config.originals=[1,2].map(key=>({person:0,speaker:'对方',date:'2026-01-0'+key,text:'我喜欢茶',key}))
 syncOwners();render()
 const actions=[],counts={},ignored=new Set()
 const all=(q,el=document)=>Array.from(el.querySelectorAll(q))
 const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'
 if(goal==='probe'){
  go(0,0)
  const el=document.querySelector('.suggestion')
  el.after(el.cloneNode(true))
  if(check()!=='duplicate .suggestion')throw Error('Missed duplicate result')
  el.remove()
  panel.innerHTML='<b>probe</b>';panel.showModal();dlg.showModal()
  if(check()!=='duplicate dialog')throw Error('Missed duplicate dialog')
  dlg.close();panel.close()
  const main=document.querySelector('main')
  main.hidden=true;main.style.display='none'
  if(check()!=='blank')throw Error('Missed blank')
  main.hidden=false;main.style.display=''
  go(0)
 }
 function check(){
  if(errors.length)return 'exception '+errors[0]
  const main=document.querySelector('#app main')
  if(!main||!visible(main)||!main.innerText.trim()||!main.querySelector('.hero,#feed'))return 'blank'
  const dialogs=all('dialog[open]')
  if(dialogs.filter(d=>!d.matches('.sky-options')).length>1||dialogs.filter(d=>d.matches('.sky-options')).length>1)return 'duplicate dialog'
  for(const d of dialogs)if(!d.innerText.trim()&&!d.querySelector('input,textarea,button'))return 'empty dialog'
  for(const el of all('#feed .msg')){
   for(const sel of ['.suggestion','.reply-actions','.bubble','.fold-response'])if(all(sel,el).length>1)return 'duplicate '+sel
  }
  if(page===0&&id>=0||page===1&&room()){
   const history=page===0?logs[id]:room().log
   if(all('#feed .msg').length!==history.length)return 'message count'
   if(!active&&page===0&&all('#feed .reply-actions').length!==history.filter(([i,s])=>i>=0&&!s.startsWith('请求失败：')).length)return 'result count'
  }
  if(all('#panel[open] .list[hidden]').some(visible))return 'hidden search result'
  if(linked[0]===1&&logs[0]?.some(x=>x[1]==='甲专属'))return 'contact crossover'
  for(const t of ignored)if(candidates(0).some(x=>x.text===t))return 'ignored returned'
  if(document.querySelector('x-monkey'))return 'unescaped input'
 }
 const noise=['<x-monkey>🤯</x-monkey>','\u200b\u202e👩🏽‍💻','\n \t','林夏','A'.repeat(500),'&"\x27<>','🧪%_\\','测试\n建议回复：好']
 function controls(){
  const scope=document.querySelector('.sky-options[open]')||document.querySelector('dialog[open]')||document.querySelector('#app')
  return all('button,textarea,input,select',scope).filter(e=>!e.disabled&&visible(e)&&!['file','hidden','password'].includes(e.type))
 }
 function name(e){return e.tagName+':'+(e.name||e.id||e.getAttribute('aria-label')||e.textContent.trim().slice(0,40)||e.type)}
 function act(a){
  if(a.op==='esc'){
   const d=document.querySelector('.sky-options[open]')||document.querySelector('dialog[open]')
   if(d&&d.dispatchEvent(new Event('cancel',{cancelable:true})))d.close()
   return
  }
  if(a.op==='wait')return
  const resolve=()=>controls().filter(x=>name(x)===a.key)[a.at]
  for(let j=0;j<a.times;j++){
   const e=resolve();if(!e)break
   counts.dispatched=(counts.dispatched||0)+1
   e.scrollIntoView({block:'nearest'})
   if(a.op==='input'){
    e.focus();e.value=a.text;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))
   }else if(e.tagName==='SELECT')e.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
   else{
    if(e.textContent.trim()==='忽略'&&panel.innerText.includes('林夏'))ignored.add('我喜欢茶')
    e.click()
   }
   const issue=check();if(issue)return issue
  }
 }
 const goals={copy:['林夏 · 新分析','复制','实际反馈'],event:['空间','关系洞察','事件记录'],search:['空间','联系人','搜索'],owner:['林夏 · 新分析','更多','关联联系人','小满'],memory:['林夏','核对','忽略']}
 const tail=goals[goal]||[]
 const length=trace?trace.length:steps+(tail.length?1+tail.length:0)
 for(let n=0;n<length;n++){
  let a=trace?.[n]
  if(!a){
   const list=controls()
   const wanted=tail[n-steps-1]
   let el=wanted?list.find(e=>e.getAttribute('aria-label')===wanted||e.textContent.trim()===wanted||e.placeholder===wanted):pick(list)
   if(!el||n===steps||!wanted&&rnd(10)===0)a={op:'esc'}
   else{
    const input=el.matches('textarea,input:not([type=checkbox]):not([type=radio])')
    a={op:input?'input':'click',key:name(el),at:list.filter(x=>name(x)===name(el)).indexOf(el),times:input||wanted||rnd(4)?1:2+rnd(4)}
    if(input)a.text=wanted?'不存在🧪':pick(noise)
   }
   a.ms=n%25===24?25:0
  }
  actions.push(a)
  counts[a.times>1?'burst':a.op]=(counts[a.times>1?'burst':a.op]||0)+1
  let issue
  try{const callbacks=clipQueue.splice(0);issue=act(a);callbacks.forEach(fn=>fn());await delay(a.ms||0);issue=issue||check()}catch(e){issue='exception '+e.message}
  if(issue)return {issue,actions,counts}
 }
 clipQueue.splice(0).forEach(fn=>fn())
 await delay(200)
 return {issue:check(),actions,counts}
}
;(async()=>{
 fs.mkdirSync(out,{recursive:true})
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage({viewport:{width:+process.env.WIDTH||1180,height:820}})
 await p.route(/^https?:/,r=>r.abort())
 await p.addInitScript(install)
 const run=async trace=>{await p.goto(url);return p.evaluate(walk,{seed,steps,trace,goal:process.env.GOAL})}
 if(process.env.SUITE){
  for(const file of fs.readdirSync(process.env.SUITE).filter(f=>f.endsWith('.json')).sort()){
   const data=JSON.parse(fs.readFileSync(path.join(process.env.SUITE,file)))
   const r=await run(data.actions)
   console.log(file,r.actions.length,r.counts,r.issue||'PASS')
   if(r.issue||file.endsWith('-min.json')&&!(r.counts.dispatched>=data.actions.filter(a=>a.key).length))process.exitCode=1
  }
  return
 }
 const result=await run(replay?.actions)
 const save=(tag,data)=>fs.writeFileSync(path.join(out,seed+'-'+tag+'.json'),JSON.stringify({...data,seed},null,2))
 console.log({seed,steps:result.actions.length,issue:result.issue,counts:result.counts})
 if(!result.issue){
  if(replay&&replay.actions.length<=5&&result.counts.dispatched<replay.actions.filter(a=>a.key).length)throw Error('Missing replay controls')
  save('pass',result);return
 }
 process.exitCode=1
 save('full',result)
 await p.screenshot({path:path.join(out,seed+'-failure.png')})
 let seq=result.actions
 const reproduces=async a=>(await run(a)).issue===result.issue
 // Require a second replay before accepting a reduction.
 const stable=async a=>await reproduces(a)&&await reproduces(a)
 // Prefer short suffixes; most navigation resets prior UI state.
 for(const n of [3,4,5,8,16]){
  if(n>=seq.length)break
  if(await stable(seq.slice(-n))){seq=seq.slice(-n);break}
 }
 if(!await reproduces(seq)){console.log('Unstable replay; retained raw trace');return}
 for(let size=2;size<=seq.length;){
  let reduced=false
  const block=Math.ceil(seq.length/size)
  for(let i=0;i<seq.length;i+=block){
   const trial=seq.slice(0,i).concat(seq.slice(i+block))
   if(await stable(trial)){seq=trial;reduced=true;size=Math.max(2,size-1);break}
  }
  if(!reduced){if(size===seq.length)break;size=Math.min(seq.length,size*2)}
 }
 for(let i=0;i<seq.length;i++)if(seq[i].times>1){
  const single=seq.map((x,j)=>i===j?{...x,times:1}:x)
  if(await stable(single))seq=single
 }
 console.log('candidate',seq)
 if(!await reproduces(seq))throw Error('Reduced replay unstable')
 save('min',{issue:result.issue,actions:seq})
 console.log('reduced',seq)
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=2})
