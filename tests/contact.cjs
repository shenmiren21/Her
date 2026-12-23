const {chromium}=require('playwright'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage({viewport:{width:1180,height:820}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.addInitScript(()=>{window.go={main:{App:{Load:async()=>localStorage.test||'',Save:async d=>{localStorage.test=d;return []}}}}})
 await p.goto(require('url').pathToFileURL(process.cwd()+'/web/index.html').href)
 const check=await p.evaluate(()=>{
  people=['林夏','小满']
  config.originals=[{speaker:'对方',text:'我喜欢咖啡',date:'2026-11-01',person:1,key:88}]
  restore(JSON.parse(snapshot(true)))
  if(config.nextSource!==88||originals(1).length!==1)return false
  const text=Array.from({length:30},(_,i)=>'2026-11-'+String(i+1).padStart(2,'0')+'\n09:00 我：早\n09:01 对方：我喜欢茶\n09:02 我：好').join('\n')
  localStorage.batch=text
  try{datedBatch('2026-02-30 我：早','',[]);return false}catch{}
  previewDialogue(0,'',text,false)
  return true
 })
 assert(check)
  p.setDefaultTimeout(8000)
 await p.click('#storeLines')
 await p.evaluate(()=>pending)
 await p.reload()
 await p.waitForFunction(()=>people.length===2)
 assert.deepEqual(await p.evaluate(()=>{
  const r=monthlyReports(0)[0]
  return [r.days.size,r.mine,r.other,datedBatch(localStorage.batch,'',originals(0)).rows.length,historyHits('咖啡','c0').length,candidates(0).length,originals(0)[0].key]
 }),[30,60,30,0,0,1,89])
 await p.evaluate(()=>{people[0]='夏夏';insight(0)})
 await p.getByText('夏夏 · 2026-11 月报 · 90 条',{exact:true}).click()
 await p.getByText('30 天有记录 · 90 条',{exact:true}).waitFor()
 if(process.env.SHOT)await p.screenshot({path:process.env.SHOT})
 await p.evaluate(()=>reviewFacts(0))
 await p.getByText('加入记忆',{exact:true}).click()
 assert.deepEqual(await p.evaluate(()=>[config.mem.at(-1).who,candidates(0).length,candidates(1).length]),['1',0,1])
 await p.evaluate(()=>{panel.close();go(2)})
 await p.locator('.tile').nth(3).click()
 const dialog=p.locator('#panel')
 await dialog.getByText('事件记录',{exact:true}).click()
 await dialog.getByText('添加事件',{exact:true}).waitFor()
 await p.evaluate(()=>{panel.close();start(0);logs[id].push([-1,'仅属于夏夏']);render()})
 await p.locator('main [aria-label="更多"]').click()
 await dialog.getByText('关联联系人',{exact:true}).click()
 p.once('dialog',d=>d.accept())
 await dialog.getByText('小满',{exact:true}).click()
 assert.deepEqual(await p.evaluate(()=>[linked[0],linked[id],logs[id].length,historyHits('仅属于夏夏','c1').length,logs[0][0][1]]),[0,1,0,0,'仅属于夏夏'])
 await p.evaluate(()=>{panel.close();go(1,0)})
 const chooser=p.waitForEvent('filechooser')
 await p.locator('.compose [aria-label="添加截图"]').click()
 await chooser
 assert.deepEqual(errors,[])
 console.log('Contact migration, 90 rows, isolation, reports, memory, upload passed')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
