paths.importFile='M12 16V3m-5 5 5-5 5 5M4 14v5q0 2 2 2h12q2 0 2-2v-5'
paths.gear='M9 3h6l1 3 3 1 2 5-2 3-1 4-4 1-2 2-4-2-4-1-1-4-2-3 3-5 3-1ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0'
paths.cube='M12 2L22 7 12 12 2 7ZM2 7v10l10 5 10-5V7M12 12v10'
paths.back='M15 5l-7 7 7 7'
labels.push('Bot 管理','Skill 管理')
paths.contacts='M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20c0-8 16-8 16 0M17 5q5 3 0 6m2 4q3 1 3 5'
paths.saved='M5 5q0-2 2-2h10q2 0 2 2v16l-7-5-7 5Z'
paths.drive='M3 14l3-10h12l3 10v4q0 2-2 2H5q-2 0-2-2ZM3 14h18m-4 3h.1'
const spaceEntries=[
 ['person','称呼、性格与表达习惯'],['contacts','管理联系人与关系档案'],
 ['chat','查找聊天片段与 Bot 会话'],['chart','回顾你们的关系变化'],
 ['heart','查看保存的重要细节'],['clock','回看历次对话分析'],
 ['edit','完善你的沟通偏好'],['saved','重温收藏的回复'],
 ['bot','配置顾问角色与模型'],['star','管理技能与顾问绑定']
]
function spaceHome(){
 return '<div class="space-home"><h2>我的空间<span>'+icon('drive')+'本地存储</span></h2><div class="grid">'+
 labels.map((name,i)=>{
  const [glyph,description]=spaceEntries[i]
  return '<button class="tile" style="--tone:'+colors[i%8]+'" onclick="space('+i+')" aria-label="'+name+'"><i aria-hidden="true">'+icon(glyph)+'</i><span>'+name+'<small>'+description+'</small></span>'+icon('back')+'</button>'
 }).join('')+'</div></div>'
}
const $=q=>document.querySelector(q),key='her.ui.v5', panel=document.body.appendChild(document.createElement('dialog'))
panel.id='panel'
let config={agent:0,services:[],bridges:[],skills:[{name:'对话分析',body:'区分已知事实、推测与其他解释。'},{name:'回复建议',body:'根据表达习惯，给出自然、尊重边界的回复。'}],agents:[{role:'私人顾问',skills:[0,1]},{role:'轻松表达',skills:[1]},{role:'沟通策略',skills:[0]}],mem:[],people:{},prefs:{},prompt:'结合已授权的对话，指出可能的误解。不要把推测当作事实。'}
let drafts={},last='',mode=0
const views=['模型与接口','','Bot 管理','Skill 管理','系统提示词','记忆与上下文','','','隐私与安全','数据与关于'],symbols=['cube','grid','bot','star','edit','heart','chart','pic','person','clock']
function restore(d){if(!d||d.version!==5)return;config=d.config;people=d.people;profile=d.profile;bots=d.bots;rooms=d.rooms;logs=d.logs;topics=d.topics;stars=d.stars;linked.splice(0,linked.length,...d.linked);syncOwners()}
function snapshot(disk=false){const strip=l=>disk?l:l.map(([who,text,imgs])=>[who,text||(imgs?.length?'[截图未保存]':''),[]]);return JSON.stringify({version:5,config,profile,bots,rooms:rooms.map(r=>({...r,log:strip(r.log)})),people,topics,logs:logs.slice(0,topics.length).map(strip),stars,linked:linked.slice(0,topics.length)})}
const action=(l,f,c='chip',k='')=>btn(k,f,l,c),card=s=>'<div class=card>'+s+'</div>',info=s=>'<div class=info>'+s+'</div>',note=s=>'<div class=note>'+s+'</div>',head=(s,b='')=>'<div class=row><b>'+s+'</b><div class=end>'+b+'</div></div>',empty=t=>card(info(t)),field=(k,l,v='',type='',ph='')=>`<label>${l}${type=='area'?`<textarea name="${k}" placeholder="${ph}">${esc(v)}</textarea>`:Array.isArray(type)?`<select name="${k}">${type.map((t,i)=>`<option value="${i}" ${i==v?'selected':''}>${esc(t)}</option>`).join('')}</select>`:`<input name="${k}" value="${esc(v)}" placeholder="${ph}" maxlength="100" ${type}>`}</label>`,
sw=(k,l,v)=>`<label class=switch>${l}<input type=checkbox class=fy-switch role=switch name="${k}" ${v?'checked':''}></label>`,
seg=(a,i,f)=>'<div class=seg>'+a.map((t,j)=>action(t,f+'('+j+')',i==j?'on':'')).join('')+'</div>'
function modal(title,html,back='',section=-1,menu=false){
 dlg.close();document.body.classList.remove('open')
 panel.className=section>=0?'wide'+(menu?' menu':''):''
 panel.innerHTML=`<header>${back?btn('back',back,'','circle','返回'):section>=0&&!menu?btn('back','settings()','','circle return','设置目录'):''}<b>${title}</b>${btn('x','panel.close()','','circle end','关闭')}</header><div class=body>${section<0?'':'<div class=rail>'+prefNav(section)+'</div>'}<article>${html}</article></div>`
 if(!panel.open)panel.showModal()
 panel.querySelector('header button').focus()
}
function form(body,cb,label='保存',extra=''){
 commit=cb
 return `<form onsubmit="submitForm(event)">${body}<p role=alert class=err></p><div class="row wrap"><button type=submit class=dark>${label}</button>${extra}</div></form>`
}
let commit
function submitForm(e){e.preventDefault();const f=e.target,d=Object.fromEntries(new FormData(f));for(const box of f.querySelectorAll('[type=checkbox]'))d[box.name]=box.checked
 for(let k in d)if(typeof d[k]=='string')d[k]=d[k].trim()
 if('name'in d&&!d.name)return fail('请填写名称')
 const result=commit(d);if(result===false)return;persist();refresh();panel.close();if(typeof result=='function')result()
}
function fail(t){$('#panel .err').textContent=t;return false}
function refresh(){let text=$('#msg')?.value;render();if(text&&$('#msg')){msg.value=text;msg.oninput()}if(photos.length&&$('#attached'))add([])}
function render(){
 document.body.classList.toggle('large',!!config.prefs.large)
 baseRender()
 if(config.prefs.hide){let el=$('aside .persons');while(el&&el.tagName!='FOOTER'){let next=el.nextElementSibling;el.remove();el=next}}
 if(page==0&&id>=0)feed.querySelectorAll('.reply-actions').forEach(el=>{if(!saveFailed&&stars.includes(el.previousElementSibling.textContent))markDone(el.lastElementChild,'已收藏')})
 if(page===0){let badge=$('header .badge')
 if(id<0||linked[id]==null||linked[id]<0)badge.outerHTML=action(esc(bots[config.agent])+'','chooseAgent()','badge','bot')
 if(id===topics.length){$('header .badge').outerHTML=action('临时 · 关联并保存','assign()','badge','person')}
 if(id<0)msg.placeholder='临时分析 · 关联联系人后保存'
 if(id>=0&&id<topics.length)feed.querySelectorAll('.reply-actions,.failed-response').forEach((el,k)=>!el.classList.contains('failed-response')&&el.insertAdjacentHTML('beforeend',smallBtn('edit','feedback('+k+')','实际反馈')))
 if(id>=0)feed.querySelector('center').innerHTML=smallBtn('cube','contextView()','上下文详情')+'<small>Magpie · 本机网关</small>'
 }

 if(page==1&&id<0)$('#search').placeholder='搜索 Bot 或群聊'
 if(page==1&&id>=0&&room().m.length>1) $('.mention').title='指定成员回复'
}
function make(g){baseMake(g);persist()}
function chooseAgent(){modal('选择首页顾问',bots.map((n,i)=>action(av(i)+esc(n)+(i==config.agent?' · 当前':''),'setAgent('+i+')','list')).join('')+card(info('每位顾问使用独立绑定或默认模型。')+smallBtn('gear','settings(2)','管理 Agent')))}
function setAgent(i){config.agent=i;persist();panel.close();refresh()}
function options(){modal('分析',newBtn()+card(smallBtn('person','space(1)','选择联系人')+smallBtn('bot','chooseAgent()','切换顾问')+(id>=0?smallBtn('cube','contextView()','上下文详情')+smallBtn('person','assign()','关联联系人'):'')+smallBtn('gear','settings()','设置'))+'<h4>最近分析</h4>'+historyRows())}
function assign(){if(!people.length)return editPerson(-1,true);modal('关联并保存本次分析',people.map((n,i)=>btn('person','bindPerson('+i+')',esc(n),'list')).join(''),'options()')}
function bindPerson(i){
 if(!people[i]||id<0||page!==0)return
 // A change of person must never relabel an existing analysis.
 if(linked[id]>=0&&linked[id]!==i){
  if(confirm('已有记录将留在原联系人下。为「'+people[i]+'」新建空白分析？'))start(i)
  return
 }
 if(id===topics.length)topics.push(people[i]+' · 已保存分析');linked[id]=i;persist();panel.close();refresh()}
function contextView(){let p=linked[id],log=logs[id]||[]
 modal('上下文详情',note('预览本次可用的资料范围。仅显示资料范围，不代表完整请求。')+card(head('当前顾问',esc(bots[config.agent]))+info('关联联系人 · '+esc(people[p]||'未关联'))+'<h4>会话消息</h4><div class=number>'+log.length+' 条</div>'+info('本地文本共 '+log.reduce((a,b)=>a+b[1].length,0)+' 字，未计算模型 Token'))+card(['我的档案','联系人档案','历史对话','已确认记忆'].map((n,i)=>head(n,config.prefs['ctx'+i]===false?'已关闭':i&&p==null||i&&p<0?'未关联':'允许引用')).join(''))+smallBtn('gear','settings(5)','上下文设置'))}

function jump(p,i=-1){panel.close();go(p,i)}
function contact(i,noteText=''){let d=config.people[i]||{}
 modal(esc(people[i]),(noteText?note(noteText):'')+card(head(esc(d.relation||'未设置关系'),smallBtn('edit','editPerson('+i+')','编辑档案'))+info('目标 · '+esc(d.goal||'待填写'))+'<p>'+esc(d.notes||'')+'</p>'+smallBtn('chart','insight('+i+')','关系洞察')+smallBtn('heart','memories('+i+')','相关记忆')+smallBtn('clock','contactTimeline('+i+')','关系事件')+smallBtn('chat','dialoguePage('+i+')','双方原文')+smallBtn('bot','consultOwner('+i+')','咨询 Bot'))+sourceOverview(i)+candidateView(i)+head('分析会话',action('新建分析','panel.close();start('+i+')','dark','plus'))+card(topics.map((t,j)=>linked[j]===i?btn('chat','jump(0,'+j+')',esc(t),'list'):'').join('')||info('还没有分析记录。')),'space(1)')}
function editPerson(i=-1,associate=false){let d=config.people[i]||{}
 modal(i<0?'新建联系人':'编辑联系人',form(card(field('name','昵称或备注',people[i]||'','required')+field('aliases','微信昵称及别名',d.aliases,'','多个名称用顿号分隔')+field('relation','当前关系',d.relation,'','朋友、暧昧、同事…')+field('goal','关系目标',d.goal)+field('style','和对方聊天时的表达偏好',d.style,'','例如，简短、少用表情')+field('notes','相识经历与沟通偏好',d.notes,'area')),v=>{if(people.some((n,j)=>j!=i&&n==v.name))return fail('已有同名联系人，请使用其他备注');if(i<0)i=people.length;people[i]=v.name;config.people[i]=v;return ()=>associate?bindPerson(i):contact(i)},'保存联系人'),i<0?'space(1)':'contact('+i+')')}
function newPerson(){editPerson()}
function listSearch(a){return '<input type=search placeholder="搜索" oninput="for(let b of panel.querySelectorAll(&quot;.list&quot;))b.hidden=!b.textContent.toLowerCase().includes(this.value.toLowerCase())">'+card(a||info('暂无记录'))}
function space(i){
 if(i==2)return historySearch()
 if(i>=8)return settings([2,3][i-8])
 if(i==1)return modal(labels[i],action('新建联系人','editPerson()','dark','plus')+listSearch(people.map((n,j)=>btn('person','contact('+j+')',esc(n),'list')).join('')))
 if(i==3)return insight(0)
 if(i==4)return memories(-1)
 let d=config.me||{},q=config.answers||{}
 if(i==0)return modal(labels[i],form(card(field('name','称呼',profile,'required')+field('bio','性格与兴趣',d.bio,'area')+field('style','说话习惯',d.style)+field('goal','希望 HER 帮助我…',d.goal,'area')),v=>{profile=v.name;config.me=v},'保存档案'))
 if(i==6)return modal(labels[i],form(card(field('initiative','关系中你通常更倾向于',q.initiative,['暂时跳过','主动','被动','视情况而定'])+field('wait','对方很久没回复时，你会怎么做？',q.wait,'area')+field('feel','对方的态度对你的情绪影响有多大？',q.feel,['暂时跳过','1 · 很小','2','3','4','5 · 很大']))+card(field('value','你最重视的品质',q.value)+field('boundary','不能接受的行为',q.boundary)+field('advice','希望 HER 怎样提醒你？',q.advice,['温和提醒','直接指出','先问我的看法'])),v=>{config.answers=v},'保存问卷'))
 if(i==7)return modal(labels[i],stars.map((s,j)=>card('<p>'+esc(s)+'</p>'+action('取消收藏','stars.splice('+j+',1);persist();space(7)'))).join('')||empty('在建议回复下点「收藏」，即可在这里查看。'))
 let rows=people.map((_,j)=>reportLinks(j)).join('')+topics.map((n,j)=>btn('clock','jump(0,'+j+')',esc(n)+' · '+esc(people[linked[j]]||'未关联'),'list')).reverse().join('')
 modal(labels[i],info(i==2?'Bot 会话与提交的聊天片段。已保存会话的截图保存在本机。':'按联系人汇总的微信月报和最近分析会话。')+listSearch(rows))
}
function insight(i){if(!people.length)return space(1);let list=logs.filter((l,j)=>linked[j]===i),n=list.flat().filter(a=>a[0]<0).length
 modal('关系洞察',field('who','选择联系人',i,people)+sourceOverview(i)+card(head('已关联会话','<span class=tag>本地统计</span>')+'<div class=number>'+list.length+' 次</div>'+info('共提交 '+n+' 条消息或截图。')+'<div class=bar><div style="width:'+100*list.length/Math.max(1,logs.length)+'%"></div></div>'+info('占全部分析会话的 '+Math.round(100*list.length/Math.max(1,logs.length))+'%'))+trendCard(i),'space(1)')
 panel.querySelector('select').onchange=e=>insight(+e.target.value)}
function memories(i){modal('长期记忆',(i<0?people.map((_,j)=>candidateView(j)).join(''):candidateView(i))+form(card(field('name','新增已确认的记忆','','area')+field('topic','主题（可选）','','','例如 饮食偏好')+field('who','归属',i+1,['我的记忆',...people])),v=>memoryWrite(v,i),'添加记忆')+config.mem.map((m,j)=>i<0||+m.who===i+1?card(head(esc(people[m.who-1]||'我'),action('编辑','editMemory('+j+','+i+')')+action('删除','removeMem('+j+','+i+')','danger'))+info(esc(m.topic||''))+'<p>'+esc(m.name)+'</p>'):'').join(''))}
function removeMem(j,i){if(confirm('删除这条记忆？')){config.mem.splice(j,1);persist();memories(i)}}

function settings(i){
 let menu=i===undefined;i=i??0;mode=i
 let html='',p=config.prefs
 if(!i)html+=modelHome()
 if(i===2)html+=head('我的顾问',action('新建 Bot','agent()','dark','plus'))+bots.map((name,j)=>{
  const agent=config.agents[j]||{},service=config.services[+agent.src-1]
  const model=service?modelList(service)[+agent.model||0]:config.selected?.[1]
  const identity='<span class="bot-name">'+av(j)+'<span>'+esc(name)+'</span>'+(j===config.agent?'<small class="tag">首页默认</small>':'')+'</span>'
  return card(head(identity,smallBtn('edit','agent('+j+')','编辑'))+
   info(esc(agent.role||'自定义顾问'))+
   '<p class="model-caption">'+esc(model?(service?service.name:'默认模型')+' · '+model:'尚未配置默认模型')+'</p>'+
   '<div class="bot-actions">'+smallBtn('chat','privateChat('+j+')','私聊')+
    smallBtn('copy','agent(-1,false,'+j+')','复制配置')+
    (j===config.agent?'':smallBtn('star','setAgent('+j+');settings(2)','设为默认'))+'</div>')
 }).join('')
 if(i===3)html+=head('技能库',smallBtn('importFile','batchSkills()','批量导入')+action('新建 Skill','skill()','dark','plus'))+
 config.skills.map((d,j)=>card(head(esc(d.name),smallBtn('edit','skill('+j+')','编辑'))+
 info(esc(d.body.slice(0,110))+(d.body.length>110?'…':''))+
 '<small class="skill-count">已绑定 '+config.agents.filter(a=>a.skills?.includes(j)).length+' 位顾问</small>')).join('')
 if(i==4)html+=info('自定义 HER 的角色、沟通风格与分析原则。')+'<h4>系统提示词</h4>'+form(card(field('body','',config.prompt,'area')+info('全局规则适用于所有顾问。留空恢复默认提示词。')),d=>{config.prompt=d.body||'结合已授权的对话，指出可能的误解。不要把推测当作事实。';return ()=>settings(4)},'保存提示词')
 if([5,8].includes(i)){
 let content=[
 ['我的档案','当前联系人档案','关联的历史聊天','已确认的记忆'].map((n,j)=>sw('ctx'+j,n,p['ctx'+j]!==false)).join('')+sw('autoFile','自动整理已关联的聊天原文',p.autoFile!==false)+field('memory','写入方式',p.memory,['建议后由我确认','每次询问','禁止自动写入']),
 null,null,
 info('数据保存在本机应用目录，未加密。请使用示例资料，不要输入密钥或敏感信息。')+sw('hide','隐藏侧栏联系人与历史',p.hide)+info('隐藏只影响页面展示，无法替代访问控制。')][i-5]
 html+=form(note('模型请求仅通过本机 Magpie 网关发送。')+card(content),v=>Object.assign(p,v))}
 if(i==9)html+=info('管理本地对话记录与应用信息。')+'<h4>本地数据与关于</h4>'+card(head('<div><b>清空本地对话记录</b>'+info('删除本机双方原文、聊天和分析历史，保留模型配置与档案。')+'</div>',action('清空会话','clearChats()','danger'))+'<hr>'+info('HER · 桌面版，文字与配置保存在本机应用目录。'))+card(head('完整备份与恢复')+info('加密保存已归档的聊天、截图、联系人、记忆和设置。临时分析不包含在内。')+'<div class="row wrap">'+action('加密备份','archiveDialog(false)','dark')+action('恢复备份','archiveDialog(true)')+'</div><hr>'+head('文字副本',smallBtn('cube','backup()','导出 JSON'))+info('导出的 JSON 为明文，不包含截图。')+smallBtn('person','settings(8)','隐私与安全'))
 const core=[0,4,9].includes(i)
 modal(menu?'系统设置':views[i],html,core?'':i==5?'settings(0)':i==8?'settings(9)':'',core?i:-1,menu)
}
async function backup(){try{if(await api().Export(snapshot()))alert('备份已保存')}catch(e){alert(String(e))}}
function sources(){return ['未绑定',...config.services.map(d=>'API · '+d.name)]}
function agent(j=-1,chat=false,source=j){let d=config.agents[source]||{}
 modal(j<0?'创建 Bot':'编辑 Bot',form(card(field('name','名称',source!==j?bots[source]+' 副本':bots[j],'required')+field('role','角色定位',d.role)+field('body','人格与系统提示词',d.body,'area'))+card(field('src','执行后端',d.src,sources())+'<div id=models></div>'+info('可在设置中心添加本地或云端模型。'))+card('<b>挂载 Skill</b>'+config.skills.map((s,k)=>sw('skill'+k,esc(s.name),d.skills?.includes(k))).join(''))+card(head('访问范围')+sw('profile','读取我的档案和问卷',d.profile!==false)+sw('contact','读取联系人档案和事件',d.contact!==false)+sw('history','读取会话与关联历史',d.history!==false)+sw('memory','引用已确认记忆',d.memory!==false)+sw('primary','设为首页默认',j===config.agent)),v=>{
 if(bots.some((n,k)=>k!=j&&n==v.name)||rooms.some(r=>r.m.length>1&&r.n===v.name))return fail('名称已存在')
 if(j<0){j=bots.length;rooms.push({m:[j],log:[],n:v.name})}
 bots[j]=v.name;rooms.find(r=>r.m.length===1&&r.m[0]===j).n=v.name
 v.skills=config.skills.flatMap((_,k)=>v['skill'+k]?[k]:[]);config.agents[j]=v
 if(v.primary)config.agent=j
 return ()=>chat?privateChat(j):settings(2)
 },chat?'保存并私聊':'保存 Bot'),chat?'jump(1)':'settings(2)')
 let select=$('#panel [name=src]');select.onchange=()=>{let s=config.services[+select.value-1];$('#models').innerHTML=s?field('model','对话模型',d.model,s.models.split(',')):''};select.onchange()}
function createBot(){agent(-1,true)}
function privateChat(i){jump(1,rooms.findIndex(r=>r.m.length==1&&r.m[0]==i))}
function skill(j=-1){let d=config.skills[j]||{};modal('Skill 详情',form(card(field('name','技能名称',d.name,'required')+field('body','技能指令',d.body,'area')+'<label>从 Markdown 文件读取<input type=file accept=".md,.txt" onchange="readSkill(this)"></label>'+info('仅作为文本导入，不执行文件内容。')),v=>{if(!v.body)return fail('请输入技能指令');if(config.skills.some((s,k)=>k!==j&&(normText(s.name)===normText(v.name)||s.body.trim()===v.body)))return fail('重名或指令重复');config.skills[j<0?config.skills.length:j]=v;return ()=>settings(3)}),'settings(3)')}
async function readSkill(el){let f=el.files[0];if(!f)return;if(f.size>200000)return fail('请选择小于 200 KB 的文本文件');let fields=el.form.elements;try{const v=skillText(f.name,await f.text());fields.body.value=v.body;fields.name.value ||= v.name}catch(e){fail(e.message)}}
function details(){let r=room()
 if(r.m.length==1)return agent(r.m[0],true)
 modal('群聊详情',form(card(field('name','群名称',r.n,'required')+bots.map((n,j)=>sw('m'+j,esc(n),r.m.includes(j))).join('')),v=>{let m=bots.flatMap((_,j)=>v['m'+j]?[j]:[]);if(m.length<2)return fail('请至少选择两位成员');r.n=v.name;r.m=m},'保存群聊'),'jump(1)')}
paths.gear='M9.6 2.4h4.8l.65 2.2 1.85 1.07 2.24-.52 2.4 4.15-1.6 1.67v2.06l1.6 1.67-2.4 4.15-2.24-.52-1.85 1.07-.65 2.2H9.6l-.65-2.2-1.85-1.07-2.24.52-2.4-4.15 1.6-1.67v-2.06L2.46 9.3l2.4-4.15 2.24.52 1.85-1.07ZM15.65 12a3.65 3.65 0 1 1-7.3 0 3.65 3.65 0 1 1 7.3 0'
paths.bin='M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'
paths.chip='M5 5h14v14H5ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 9h6v6H9Z'
paths.shell='M4 6l6 6-6 6m9 0h7'
paths.tune='M6 3v5m0 4v9M12 3v11m0 4v3m6-18v3m0 4v11M4 8h4v4H4Zm6 6h4v4h-4Zm6-8h4v4h-4Z'
paths.db='M4 6a8 3 0 1 1 16 0 8 3 0 1 1-16 0M4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0'
const presets=['自定义接口','Ollama','LM Studio','vLLM','DeepSeek','Anthropic','Gemini','Grok'],presetURL=['','http://127.0.0.1:11434/v1','http://127.0.0.1:1234/v1','http://127.0.0.1:8000/v1'],modelList=s=>s.models.split(',').filter(Boolean)
function prefNav(i){return '<div class=brand><img src=her.svg width=40><div><b>HER</b><small>偏好设置</small></div></div>'+[0,4,9].map((n,k)=>btn(['chip','shell','db'][k],'settings('+n+')',views[n],n===i?'on':'')).join('')+'<div class=footnote>配置保存在本机应用目录</div>'}
function remember(){persist();refresh()}
function setModel(i,m){config.selected=[i,modelList(config.services[i])[m]];remember();settings(0)}
function removeService(i){
 if(!confirm('删除此接口？绑定的 Agent 将恢复为未绑定。'))return
 config.services.splice(i,1)
 for(let a of config.agents){if(+a.src===i+1){a.src='0';a.model='0'}else if(+a.src>i+1)a.src=String(a.src-1)}
 if(config.selected?.[0]===i)config.selected=null
 else if(config.selected?.[0]>i)config.selected[0]--
 remember();settings(0)
}
function modelHome(){
 return head('Magpie · 本机网关',smallBtn('chip','diagnostics()','本机自检'))+info('网关可能将消息转发至外部服务。')+
 '<div class=topline>'+head('已配置的模型（'+config.services.length+'）',smallBtn('plus','service()','新增模型'))+'</div>'+
 (config.services.map((s,i)=>{
 let [x,y]=config.selected||[],local=/^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.)/.test(s.url)
 return `<div class="card provider ${i===x?'chosen':''}"><div><div class=row><b>${esc(s.name)}</b><small>${local?'本地':'自定义'}</small><small>${modelList(s).length} 个模型</small>${i===x?'<small class=sel>默认</small>':''}</div><code>${esc(s.url)}</code><div class=pills>${modelList(s).map((m,j)=>action((i===x&&m===y?'✓  ':'')+esc(m),'setModel('+i+','+j+')',i===x&&m===y?'active':'')).join('')}</div></div><div class=row>${action('编辑','service('+i+')')+btn('bin','removeService('+i+')','','delete','删除接口')}</div></div>`
 }).join('')||card('<div class="row empty-model">'+icon('chip')+'<div><b>还没有模型</b>'+info('添加一个服务地址，即可管理多个模型 ID。')+'</div></div>'))+
 '<h4>输出设置</h4>'+card(switchPref('stream','流式输出','逐步显示回复。')) }
function switchPref(k,title,desc){return sw(k,'<div><b>'+title+'</b>'+info(desc)+'</div>',config.prefs[k]!==false).replace('type=checkbox','type=checkbox onchange="config.prefs[this.name]=this.checked;persist()"')}
let chips=[],preferred=''
function service(j=-1){
 let d=config.services[j]||{},type=0;available=[];chips=d.models?modelList(d):[];preferred=config.selected?.[0]===j?config.selected[1]:chips[0]
 const html=`<h2>模型与接口</h2><h4>${j<0?'添加新模型':'编辑模型'}</h4>`+form(card(
 '<div class=split>'+field('type','类型 / 预设',0,['Magpie'])+field('name','显示名称',d.name||'Magpie','required','例如：本地 Qwen2.5 / LM Studio')+'</div>'+
 field('url','接口地址（Base URL）','http://127.0.0.1:3425/v1','type=url required readonly','https://…')+
 `<label for=mid>可用模型（可添加多个）</label><div class="row pick"><input id=mid placeholder="输入模型 ID，回车添加，支持逗号分隔" onkeydown="if(event.key==='Enter'&&!event.isComposing){event.preventDefault();addIDs()}"><button type=button class=chip onclick="addIDs()">＋ 添加</button><button type=button onclick="discover()">拉取模型</button></div><div id=selectedIDs class=pills></div>`+
 info('点击标签选择默认模型。通过 Magpie 获取模型列表或手动填写。')+'<h4>常用模型（点击多选）</h4><div id=quick class=pills></div>'+
 info('如需认证，请设置 MAGPIE_API_KEY 环境变量。')+
 '<div class=split>'+field('temp','Temperature',d.temp??0.3,'type=number min=0 max=2 step=0.1 required')+field('tokens','最大输出 Tokens',d.tokens??4096,'type=number min=1 required')+'</div>'+sw('vision','支持图片输入',d.vision)),v=>{
 addIDs();if(!chips.length)return fail('请至少添加一个模型 ID')
 let u=new URL(v.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)return fail('请使用不含凭据、查询或片段的 HTTP(S) 地址')
 let i=j<0?config.services.length:j
 if(j>=0)for(let a of config.agents)if(+a.src===i+1){let n=chips.indexOf(modelList(d)[a.model||0]);if(n<0)return fail('该模型仍由 Agent 使用，请先更改 Agent 绑定。');a.model=String(n)}
 config.services[i]={...d,...v,models:chips.join(',')}
 if(!v.only||config.selected?.[0]===i)config.selected=[i,preferred]
 return ()=>settings(0)
 },j<0?'添加并使用':'保存并使用',`<input name=only type=hidden value=""><button class=chip onclick="this.form.elements.only.value='1'">${j<0?'仅添加到列表':'仅保存'}</button><button type=button onclick="discover(true)">测试连接</button><button type=button class=chip onclick="settings(0)">取消</button>`)
 modal('模型与接口',html,'settings(0)',0)
 const f=panel.querySelector('form');f.querySelector('.dark').onclick=()=>f.elements.only.value=''
 paintIDs()
}
function addIDs(){let input=$('#mid');chips=[...new Set([...chips,...input.value.split(/[,，\s]+/).filter(Boolean)])];input.value='';paintIDs()}
function paintIDs(){
 if(!chips.includes(preferred))preferred=chips[0]
 const quick=available
 $('#selectedIDs').innerHTML=chips.map((m,i)=>`<span><button type=button class="${preferred===m?'active':''}" onclick="preferred=chips[${i}];paintIDs()">${esc(m)}</button><button type=button aria-label="移除模型" onclick="chips.splice(${i},1);paintIDs()">×</button></span>`).join('')
 $('#quick').innerHTML=quick.map(m=>`<button type=button onclick="document.getElementById('mid').value=this.textContent;addIDs()" ${chips.includes(m)?'disabled':''}>${esc(m)}</button>`).join('')||info('请按服务商提供的 ID 手动添加。')
}
function clearChats(){if(!confirm('清空本机的双方原文、分析和 Bot 会话记录？模型配置、联系人、记忆、收藏和档案会保留。此操作无法撤销。'))return
 rooms.forEach(r=>r.log=[]);topics=[];config.feedback={};config.originals=[];linked.length=0;logs=[];persist();jump(0);settings(9)}


function contactTimeline(i){
 const events=(config.events||[]).map((e,k)=>({...e,k})).filter(e=>e.person==i).sort((a,b)=>b.date.localeCompare(a.date))
 modal(esc(people[i])+' · 关系事件',action('添加事件','eventForm('+i+')','dark','plus')+(events.map(e=>card(head(esc(e.name),smallBtn('edit','eventForm('+i+','+e.k+')','编辑'))+info(esc(e.date))+'<p>'+esc(e.body)+'</p>'+info(esc(e.reflection)))).join('')||empty('可以记录一次见面、约定或争执。')),'contact('+i+')')
}
function eventForm(i=page===0?linked[id]:0,k=-1){if(!people.length)return editPerson();
 const e=config.events?.[k]||{},now=new Date()
 modal('关系事件',form(card(field('person','联系人',e.person??i,people)+field('name','事件名称',e.name,'required')+field('date','发生时间',e.date||new Date(now-now.getTimezoneOffset()*60000).toISOString().slice(0,10),'type=date required')+field('body','实际经过',e.body,'area')+field('reflection','我的感受与反思',e.reflection,'area')),v=>{config.events??=[];config.events[k<0?config.events.length:k]={...v,created:e.created||Date.now()};return ()=>contactTimeline(+v.person)},'保存事件'))
}
function feedback(k){
 let key=id+'-'+k,d=config.feedback?.[key]||{}
 modal('实际反馈',form(note('复制不代表已发送。只记录真实发生的交流。')+card(field('sent','实际发送的内容',d.sent,'area')+field('result','对方的后续回应',d.result,'area')+field('style','下次希望如何表达',d.style)),v=>{config.feedback??={};config.feedback[key]=v},'保存反馈'))
}
const normText=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
function historyHits(query,scope='all'){
 const terms=normText(query).split(' ').filter(Boolean),hits=[]
 function scan(p,j,label,log){
  for(let k=log.length-1;k>=0;k--){
   const [sender,body,imgs]=log[k],author=sender<0?'我':bots[sender]
   const text=body+(imgs?.length?' [截图]':'')
   const hay=normText([label,author,text].join(' '))
   if(terms.every(t=>hay.includes(t)))hits.push({p,j,k,label,author,text})
  }
 }
 for(let j=topics.length-1;j>=0;j--){
  if(scope==='all'||scope==='analysis'||scope==='c'+linked[j])scan(0,j,(people[linked[j]]||'未关联')+' · '+topics[j],logs[j])
 }
 rooms.forEach((r,j)=>{if(scope==='all'||scope==='bots'||scope==='r'+j)scan(1,j,r.n,r.log)})
 for(const x of config.originals||[]){
  const j=x.person
  if(!people[j]||x.ownerId!=null&&x.ownerId!==config.contactIds?.[j]||scope!=='all'&&scope!=='c'+j)continue
  const label=people[j]+' · 微信原文 · '+x.date
  if(terms.every(t=>normText(label+' '+x.speaker+' '+x.text).includes(t)))hits.push({label,j,day:Number(x.date.replaceAll('-','')),text:x.text,author:x.speaker})
 }
 return hits
}
function historySearch(){
 const choices=[['all','全部记录'],['analysis','联系人分析'],['bots','全部 Bot'],...people.map((n,i)=>['c'+i,'联系人 · '+n]),...rooms.map((r,i)=>['r'+i,'Bot · '+r.n])]
 modal('聊天记录','<input id=hQuery type=search placeholder="搜索关键词、联系人或顾问" aria-label="搜索聊天记录"><select aria-label="范围" id=hScope>'+choices.map(([v,n])=>'<option value="'+v+'">'+esc(n)+'</option>').join('')+'</select><div id=hResults></div>')
 const q=$('#hQuery'),s=$('#hScope'),out=$('#hResults')
 let timer
 const update=()=>{
  const hits=historyHits(q.value,s.value)
  let pos=0
  out.innerHTML=info(hits.length?'共 '+hits.length+' 条 · 仅检索本地文字':q.value?'没有匹配记录，试试其他关键词或范围。':'当前范围还没有聊天记录。')
  const more=()=>{
   out.querySelector('.nextPage')?.remove()
   const rows=hits.slice(pos,pos+40)
   pos+=rows.length
   out.insertAdjacentHTML('beforeend',rows.map(h=>{
    const start=Math.max(0,normText(h.text).indexOf(normText(q.value).split(' ')[0])-24)
    return card(head(esc(h.label),action('定位',Number.isNaN(h.day)?'dialoguePage('+h.j+')':h.day?'sourceDay('+h.j+','+h.day+')':'locateMessage('+[h.p,h.j,h.k].join(',')+')'))+info(esc(h.author))+'<p style="overflow-wrap:anywhere">'+(start?'…':'')+esc(h.text.slice(start,start+130))+(h.text.length>start+130?'…':'')+'</p>')
   }).join(''))
   if(hits.length>pos){
    out.insertAdjacentHTML('beforeend','<button class="chip nextPage">显示更多</button>')
    out.querySelector('.nextPage').onclick=more
   }
  }
  more()
 }
 q.oninput=()=>{clearTimeout(timer);timer=setTimeout(update,160)}
 s.onchange=update
 update()
}
function locateMessage(p,j,k){
 jump(p,j)
 const el=feed.querySelectorAll('.msg')[k]
 el?.scrollIntoView({block:'center'})
 el?.animate?.([{background:'#edeaff'},{background:'transparent'}],{duration:2400})
}

function skillText(filename,raw){
 let body=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim()
 if(!/\.(md|txt)$/i.test(filename)||!body||/[\0\uFFFD]/.test(body))throw Error('需要非空 UTF-8 Markdown 或文本')
 let name=filename.replace(/\.[^.]+$/,'')
 const header=body.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
 if(header){
  const title=header[1].match(/^name:\s*([^\n]+)/m)
  if(title)name=title[1].trim().replace(/^['"]|['"]$/g,'')
  body=body.slice(header[0].length).trim()
 }
 if(!body||!name.trim()||name.length>100)throw Error('请检查名称和正文')
 return {name,body}
}
function batchSkills(){
 modal('导入 Skill',note('选择最多 20 个 .md 或 .txt 文件，每个不超过 200 KB。先审阅再勾选，保存后需手动挂载到 Bot。')+'<input type=file accept=".md,.txt" multiple><div id=skillPreview></div>','settings(3)')
 const input=panel.querySelector('input'),out=$('#skillPreview')
 input.onchange=async()=>{
  out.innerHTML=''
  const files=Array.from(input.files)
  if(files.length>20)return alert('每批最多 20 个文件')
  input.disabled=true
  const pool=[...config.skills],items=[]
  for(const file of files){
   try{
    if(file.size>200000)throw Error('超过 200 KB')
    const item=skillText(file.name,await file.text())
    if(pool.some(s=>normText(s.name)===normText(item.name)||s.body.trim()===item.body))throw Error('重名或指令重复，已跳过')
    pool.push(item)
    items.push(item)
    out.insertAdjacentHTML('beforeend',card(sw('pick'+(items.length-1),esc(item.name),false)+'<details><summary>查看指令</summary><p style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(item.body)+'</p></details>'))
   }catch(e){out.insertAdjacentHTML('beforeend',info(esc(file.name)+' · '+esc(e.message)))}
  }
  input.disabled=false
  if(items.length){
   out.insertAdjacentHTML('beforeend','<button class=dark>导入所选</button>')
   out.querySelector('button').onclick=()=>{
    const chosen=items.filter((_,i)=>out.querySelector('[name=pick'+i+']').checked)
    if(!chosen.length)return alert('请先勾选技能')
    config.skills.push(...chosen);persist();settings(3)
   }
  }
 }
}
function memoryWrite(v,back,edit=-1){
 const name=v.name.trim(),topic=(v.topic||'').trim(),who=String(v.who)
 const same=config.mem.map((m,k)=>({m,k})).filter(({m,k})=>k!==edit&&+m.who===+who)
 if(same.some(({m})=>normText(m.name)===normText(name)))return fail('该归属下已有相同记忆')
 const item={name,topic,who,created:config.mem[edit]?.created||Date.now(),updated:Date.now()}
 const old=config.mem[edit]
 if(old?.sourceKey!=null&&+old.who===+who)item.sourceKey=old.sourceKey
 const matches=topic?same.filter(({m})=>normText(m.topic)===normText(topic)):[]
 const apply=replace=>{
  if(edit<0)config.mem.push(item);else config.mem[edit]=item
  if(replace)for(const {k} of matches.reverse())config.mem.splice(k,1)
 }
 if(!matches.length){apply(false);return ()=>memories(back)}
 modal('核对同主题记忆',note(esc(people[+who-1]||'我')+' · '+esc(topic))+
 matches.map(({m})=>card('<b>已有记录</b><p>'+esc(m.name)+'</p>')).join('')+
 card('<b>新内容</b><p>'+esc(name)+'</p>')+
 '<div class="row wrap"><button id=keepOld>取消更改</button><button id=keepBoth>保留两者</button><button class=dark id=replaceOld>替换上述旧记录</button></div>')
 $('#keepOld').onclick=()=>memories(back)
 for(const [key,replace] of [['#keepBoth',false],['#replaceOld',true]])$(key).onclick=()=>{
  apply(replace);persist();memories(back)
 }
 return false
}
function editMemory(j,i){
 const m=config.mem[j]
 modal('编辑记忆',form(field('name','记忆内容',m.name,'area')+field('topic','主题（可选）',m.topic)+field('who','归属',+m.who,['我的记忆',...people]),v=>memoryWrite(v,i,j)),'memories('+i+')')
}
