const {chromium}=require('playwright'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage({viewport:{width:1180,height:760}})
 await p.addInitScript(()=>{window.go={main:{App:{Load:async()=>'',Save:async()=>[]}}}})
 await p.goto(require('url').pathToFileURL(process.cwd()+'/web/index.html').href)
 await p.evaluate(()=>{
  config.prefs.plain=true
  topics.push('周末的邀约');linked.push(-1)
  logs.push([[-1,'她说「这周有点忙，下周再约吧」，我怎么回比较好？'],[0,'她主动提到了下周，可以顺着这个提议聊。\n建议回复：好呀，那你先忙，下周我们再看哪天方便～']])
  go(0,0)
 })
 const css=(selector,key)=>p.locator(selector).first().evaluate((el,k)=>getComputedStyle(el)[k],key)
 assert.match(await css('main','backgroundImage'),/radial-gradient/)
 assert.equal(await css('.mine','backgroundColor'),'rgb(17, 157, 247)')
 assert.equal(await css('.mine','color'),'rgb(255, 255, 255)')
 assert.equal(await css('aside .on','backgroundColor'),'rgb(234, 234, 240)')
 if(process.env.SHOT)await p.screenshot({path:process.env.SHOT})
 console.log('HER palette passed')
 }finally{await b.close()}
})()
