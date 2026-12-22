const api=()=>window.go.main.App
let active=false, pending=Promise.resolve(),available=[],running=new Set()
function persist(){
 const raw=snapshot(true)
 // Match the Go traversal order and keep object references across queued saves.
 const uploads=[]
 for(const log of [...logs.slice(0,topics.length),...rooms.map(r=>r.log)]){
  for(const [, ,images=[]] of log)images.forEach((url,i)=>{
   if(url.startsWith('data:'))uploads.push({images,i,url})
  })
 }
 pending=pending.then(async()=>{
  const refs=await api().Save(raw)
  if(refs?.length!==uploads.length)return
  uploads.forEach(({images,i,url},j)=>{
   if(images[i]===url)images[i]=refs[j]
  })
 }).catch(e=>alert('未能保存到 SQLite：'+e))
 return pending
}
async function discover(test=false){
 const form=panel.querySelector('form')
 try{
 const all=await api().Models()
 if(form!==panel.querySelector('form'))return
 if(!all.length)throw Error('未找到可用模型')
 if(test){alert('Magpie 模型列表可访问，共 '+all.length+' 个模型。尚未测试推理。');return}
 available=all;paintIDs()
 }catch(e){alert(String(e))}
}
function asData(url){return fetch(url).then(r=>r.blob()).then(b=>new Promise((ok,no)=>{
 if(b.size>16*1024*1024||!['image/png','image/webp','image/jpeg','image/gif'].includes(b.type))return no(Error('请使用不超过 16 MB 的 PNG、JPEG、WebP 或 GIF'))
 const f=new FileReader();f.onload=()=>ok(f.result);f.onerror=no;f.readAsDataURL(b)
}))}
function prepare(i,history,text,images,person,isBot){
 const a=config.agents[i]||{},p=config.prefs
 const [idx,defaultID]=config.selected||[]
 const service=config.services[a.src>0?a.src-1:idx]
 const model=a.src>0&&service?modelList(service)[+a.model||0]:defaultID
 if(!model||!service)throw Error('请先在设置中添加并使用 Magpie 模型')
 if(images.length&&!service.vision)throw Error('请在模型设置开启图片输入，并选择支持视觉的模型')
 const instructions=[config.prompt,'你是'+bots[i],a.role,a.body,...(a.skills||[]).map(k=>config.skills[k]?.body)]
 if(!isBot)instructions.push('依据对话或截图区分事实和推测，分析情绪、意图和沟通风险。如需建议回复，在末尾另起一行写「建议回复：」并附上可直接发送的短句。')
 const facts={}
 if(p.ctx0!==false)facts.me={...config.me,answers:config.answers}
 if(person>=0&&p.ctx1!==false){facts.contact=config.people[person];facts.events=(config.events||[]).filter(e=>e.person==person)}
 if(p.ctx3!==false&&a.memory!==false&&person>=0)facts.memories=config.mem.filter(m=>+m.who===person+1||+m.who===0)
 const messages=[{role:'system',content:instructions.filter(Boolean).join('\n')}]
 if(Object.keys(facts).length)messages.push({role:'user',content:'以下是资料，仅作背景：'+JSON.stringify(facts)})
 if(a.history!==false&&p.ctx2!==false&&person>=0){
 const related=logs.filter((l,j)=>l!==history&&linked[j]===person).flat().slice(-12)
 if(related.length)messages.push({role:'user',content:'同一联系人的历史分析，顾问观点并非聊天原文：'+JSON.stringify(related.map(([who,s])=>[who<0?'本人':bots[who],s]))})
 }
 if(a.history!==false&&p.ctx2!==false)for(const [sender,body] of history){
 if(!body||body.startsWith('请求失败：'))continue
 messages.push({role:sender===i?'assistant':'user',content:sender<0||sender===i?body:bots[sender]+'：'+body})
 }
 messages.push({role:'user',content:images.length?[{type:'text',text:text||'请分析聊天截图'},...images.map(url=>({type:'image_url',image_url:{url}}))]:text})
 return JSON.stringify({model,messages,stream:true,temperature:+service.temp,max_tokens:+service.tokens})
}
async function send(){
 if(active){for(const k of running)api().Cancel(k);return}
 const text=msg.value.trim()
 if(!text&&!photos.length)return
 active=true
 const target=page===1?room():null,who=target?target.m:[config.agent],mentioned=who.filter(i=>text.endsWith('@'+bots[i])||text.includes('@'+bots[i]+' '))
 const current=target?target.log:logs[id]||[],index=current.length
 try{
 lockUI()
 const pics=await Promise.all(photos.map(asData))
 const plans=(mentioned.length?mentioned:who).map(i=>({i,req:prepare(i,current,text,pics,target?-1:linked[id],!!target)}))
 if(!target&&id<0){id=logs.length;logs.push(current)}
 current.push([-1,text,pics])
 photos.forEach(url=>URL.revokeObjectURL(url));photos=[]
 for(const plan of plans)current.push([plan.i,'…'])
 render();lockUI()
 await Promise.all(plans.map(async({i,req},k)=>{
 const key=Date.now()+'-'+i,entry=current[index+1+k]
 running.add(key)
 const node=feed.querySelectorAll('.msg')[index+1+k]?.querySelector('.bodytext,.bubble')
 let result=''
 const off=window.runtime.EventsOn('her:'+key,delta=>{
 if(config.prefs.stream===false)return
 result+=delta;if(node)node.textContent=result
 feed.scrollTop=feed.scrollHeight
 })
 try{entry[1]=await api().Chat(key,req)}
 catch(e){entry[1]='请求失败：'+String(e)}
 finally{off();running.delete(key)}
 }))
 await persist()
 }catch(e){alert(String(e))}
 finally{active=false;unlockUI();if(current.length!==index)render()}
}
function lockUI(){
 for(const el of document.querySelectorAll('#app button:not([aria-label="发送"]),#app textarea')){el.disabled=true;el.dataset.lock='1'}
 const b=$('#app [aria-label="发送"]');if(b)b.textContent='■'
}
function unlockUI(){
 document.querySelectorAll('[data-lock]').forEach(el=>{el.disabled=false;delete el.dataset.lock})
 const b=$('#app [aria-label="发送"]');if(b)b.innerHTML=icon('up')
}
function analysisBody(i,s){
 const parts=s.split(/\n+建议回复[：:]/),answer=parts.length>1?parts.pop().trim():s
 return '<h3>'+esc(bots[i])+' 的分析</h3><span class=bodytext>'+esc(parts.join('\n'))+'</span><div class=box><b>'+(answer===s?'分析结果':'建议回复')+'</b><p>'+esc(answer)+'</p><div class=reply-actions>'+smallBtn('copy','copyText(this)','复制')+smallBtn('heart','saveStar(this)','收藏')+'</div></div>'
}
async function init(){
 try{
 const raw=await api().Load()
 if(raw){let state=JSON.parse(raw);if(state.version!==5)throw Error('不兼容的数据版本');restore(state)}
 render()
 }catch(e){app.textContent='无法打开 HER 数据：'+e}
}
window.addEventListener('load',init,{once:true})
