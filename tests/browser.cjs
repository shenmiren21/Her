// Run with Playwright and optional CHROME_PATH. Only the native boundary is mocked.
const {chromium}=require('playwright'),assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
 try{
 const p=await browser.newPage({viewport:{width:1180,height:820}})
 p.setDefaultTimeout(3500)
 const errors=[]
 p.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 p.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
 await p.addInitScript(()=>{
 const listeners={}
 const draw=CanvasRenderingContext2D.prototype.fillText
 CanvasRenderingContext2D.prototype.fillText=function(text,...args){window.drawn=text;return draw.call(this,text,...args)}
 window.probes=[]

 window.runtime={EventsOn(k,f){listeners[k]=f;return ()=>delete listeners[k]}}
 window.go={main:{App:{
 Load:async()=>localStorage.testData||'',
 Save:async data=>{if(window.failSave)throw Error('disk full');localStorage.testData=data;return []},
 StorageProbe:async()=>{},
 Models:async()=>['vision-test'],
 Chat:async(k,raw)=>{
 if(window.failChat)throw Error('stream interrupted')
 const q=JSON.parse(raw)
 if(!q.stream||q.model!=='vision-test')throw Error('invalid request')
 if(k.startsWith('probe-')){
 const value=q.messages[0].content
 if(q.messages.length!==1||q.messages[0].role!=='user')throw Error('unexpected context')
 const code=typeof value==='string'?value.slice(-7):window.drawn
 if(Array.isArray(value)&&(!value[1].image_url.url.startsWith('data:image/png;')||value[0].text.includes(code)))throw Error('bad image')
 window.probes.push(code)
 await new Promise(done=>setTimeout(done,20))
 listeners['her:'+k](code.slice(0,2))
 listeners['her:'+k](code.slice(2))
 return code
 }
 if(window.hold&&q.messages.at(-1).content.includes('测试停止'))return new Promise((ok,no)=>window.go.main.App.Cancel=()=>no(Error('已取消')))
 if(window.hold){
 await new Promise(done=>window.releaseFirst=done)
 listeners['her:'+k]('正在分析')
 await new Promise(done=>window.releaseLast=done)
 }
 listeners['her:'+k]('分析')
 return '分析 [M1]。\n建议回复：下周见'
 }}}}
 })
 await p.goto(pathToFileURL(require('path').resolve('web/index.html')).href)
 const click=t=>p.getByText(t,{exact:true}).filter({visible:true}).first().click()
 const form=p.locator('#panel')
 const close=()=>form.locator('header [aria-label="关闭"]').click()
 await p.locator('.logo img').evaluate(async el=>{await el.decode();if(!el.naturalWidth)throw Error('logo failed')})
 await p.locator('aside footer button').click()
 await click('本机自检')
 await click('开始自检')
 await form.getByText(/2.2 项通过 · 4 项未检测/).waitFor()
 assert.equal(await p.evaluate(()=>window.probes.length),0)
 await form.locator('[aria-label="返回"]').click()
 await click('新增模型');await click('拉取模型');await click('vision-test');await form.locator('input[name=vision]').setChecked(true,{force:true});await click('添加并使用')
 await form.locator('.provider .active').waitFor()
 const saved=await p.evaluate(()=>localStorage.testData)
 await click('本机自检')
 await click('开始自检')
 await form.getByText(/6.6 项通过/).waitFor()
 assert.equal(await p.evaluate(()=>window.probes.length),4)
 assert.equal(await p.evaluate(()=>localStorage.testData),saved)
 await close()
 await p.locator('aside .add-person').click()
 await form.locator('[name=name]').fill('小林')
 await click('保存联系人');await click('双方原文');await click('添加原文')
 await form.locator('[name=day]').fill('2026-12-20')
 await form.locator('[name=lines]').fill('我：周末见吗\n对方：下周吧\n---\n对方：下周吧\n我：好')
 await click('预览并核对');await click('确认归档')
 await form.getByText('共 3 条',{exact:true}).waitFor()
 await close()
 await p.locator('aside').getByText('小林',{exact:true}).click()
 await form.getByText('新建分析',{exact:true}).click()
 await p.evaluate(()=>window.hold=true)
 await p.locator('#msg').fill('如何回复');await p.locator('#msg').press('Enter')
 await p.locator('.thinking-dots').waitFor()
 assert.equal(await p.locator('.thinking-dots i').count(),3)
 assert.equal(await p.locator('.reply-actions').count(),0)
 assert.equal(await p.locator('.stop-square').count(),1)
 const effect=selector=>p.locator(selector).evaluate(el=>getComputedStyle(el,'::before').animationName)
 assert.equal(await effect('.compose>.box'),'her-orbit')
 assert.equal(await effect('header .badge'),'her-orbit')
 await p.emulateMedia({reducedMotion:'reduce'})
 assert.equal(await effect('.compose>.box'),'none')
 await p.emulateMedia({reducedMotion:'no-preference'})
 await p.evaluate(()=>window.releaseFirst())
 await p.getByText('正在分析',{exact:true}).waitFor()
 assert.equal(await p.locator('.thinking-dots,.reply-actions').count(),0)
 assert.equal(await effect('.compose>.box'),'her-breathe')
 await p.evaluate(()=>{window.hold=false;window.releaseLast()})
 await p.locator('.reply-actions').waitFor()
 assert.equal(await p.locator('.stop-square').count(),0)
 assert(await p.locator('body.her-settling').count())
 await p.evaluate(()=>window.failSave=true)
 await click('收藏')
 await p.waitForFunction(()=>document.body.innerText.includes('已收藏')||document.body.innerText.includes('重试保存'))
 assert.match(errors.shift(),/disk full/)
 assert.equal(await p.getByText('已收藏',{exact:true}).count(),0,'failed save marked successful')
 await p.evaluate(()=>window.failSave=false)
 await click('重试保存')
 await p.getByText('已收藏',{exact:true}).waitFor()
 await p.reload()
 await p.locator('.history-row').first().click()
 await p.locator('summary').click()
 assert.match(await p.locator('details').innerText(),/周末见吗/)
 await p.getByText('已收藏',{exact:true}).waitFor()
 await p.evaluate(()=>window.failChat=true)
 await p.locator('#msg').fill('断流测试');await p.locator('#msg').press('Enter')
 await p.locator('.failed-response').waitFor()
 assert.equal(await p.locator('.reply-actions').count(),1)
 await p.evaluate(()=>window.failChat=false)
 await p.locator('#msg').fill('再次提问');await p.locator('#msg').press('Enter')
 await p.locator('.reply-actions').nth(1).waitFor()
 await p.locator('aside [aria-label="空间"]').click()
 for(let i=0;i<10;i++){
 await p.locator('.tile').nth(i).click()
 await form.waitFor()
 await close()
 }
 await p.locator('aside [aria-label="Bot"]').click()
 await click('恋爱军师团')
 await p.evaluate(()=>window.hold=true)
 await p.locator('#msg').fill('@HER 测试停止')
 await p.locator('#msg').press('Enter')
 await p.locator('.thinking-dots').waitFor()
 assert.equal(await effect('header .room-title'),'her-orbit')
 await p.locator('[aria-label="停止生成"]').click()
 await p.locator('body.her-settling').waitFor()
 await p.evaluate(()=>window.hold=false)
 await p.locator('#msg').fill('群聊问题');await p.locator('#msg').press('Enter')
 await click('汇总本轮观点')
 await close()
 for(const width of [540,760,1180]){
 await p.setViewportSize({width,height:600})
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 assert.deepEqual(errors,[])
 console.log('Chromium desktop flow passed')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
