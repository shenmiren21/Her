const {chromium}=require('playwright'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage({viewport:{width:1180,height:820}})
 p.setDefaultTimeout(4500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.addInitScript(()=>{window.go={main:{App:{Load:async()=>'',Save:async()=>[]}}}})
 await p.goto(require('url').pathToFileURL(process.cwd()+'/web/index.html').href)
 const shot=async name=>{if(process.env.SKY_SHOTS)await p.screenshot({path:process.env.SKY_SHOTS+'/'+name+'.png'})}
 const click=t=>p.locator('#panel').getByText(t,{exact:true}).first().click()
 await p.evaluate(()=>go(2))
 for(const width of [1322,1180,768,540,393,320]){
  await p.setViewportSize({width,height:879})
  const tiles=p.locator('.space-home .tile')
  assert.equal(await tiles.count(),10)
  await tiles.nth(2).focus()
  await p.keyboard.press('Tab')
  assert(await tiles.nth(3).evaluate(el=>el.matches(':focus-visible')&&parseFloat(getComputedStyle(el).outlineOffset)<0))
  assert(await tiles.evaluateAll(list=>list.every(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=document.querySelector('#feed').getBoundingClientRect().right)))
  if(width===1322)await shot('focus')
 }
 await p.setViewportSize({width:1322,height:879})
 await p.evaluate(()=>document.activeElement.blur())
 await shot('space')
 await p.setViewportSize({width:1180,height:820})
 await p.evaluate(()=>space(2))
 await p.locator('#hScope').click()
 await p.locator('.sky-options[open]').waitFor()
 await shot('menu')
 await p.keyboard.press('ArrowDown');await p.keyboard.press('Escape')
 assert.equal(await p.locator('#hScope').inputValue(),'all')
 assert(await p.locator('#hScope').evaluate(el=>el===document.activeElement))
 await p.keyboard.press('Space');await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter')
 assert.equal(await p.locator('#hScope').inputValue(),'analysis')
 await p.locator('#hScope').click()
 await p.locator('.sky-options [role=option]').nth(2).click()
 assert.equal(await p.locator('#hScope').inputValue(),'bots')
 for(const width of [1180,768,540,393,320]){
  await p.setViewportSize({width,height:width===540?560:760})
  for(const i of [8,9,2,0,4,6,3,1,5,7]){
   await p.evaluate(i=>space(i),i)
   const overflow=await p.locator('#panel article').evaluate(el=>el.scrollWidth-el.clientWidth)
   if(overflow>1)errors.push('overflow '+width+' page '+i+': '+overflow)
   if(i===8||i===9)await shot('space'+i+'-'+width)
   if(i===2){
    await p.locator('#hScope').click()
    const bounds=await p.locator('.sky-options').boundingBox()
    assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1&&bounds.y>=0&&bounds.y+bounds.height<=(width===540?561:761))
    await p.keyboard.press('Escape')
   }
  }
 }
 await p.setViewportSize({width:1180,height:820})
 await p.evaluate(()=>settings(2))
 await click('新建 Bot')
 await shot('edit')
 await p.locator('[name=src]').click()
 await p.keyboard.press('Escape')
 await p.locator('input[name=history]').click()
 assert.equal(await p.locator('input[name=history]').isChecked(),false)
 await p.evaluate(()=>settings(0))
 await shot('settings')
 assert.deepEqual(errors,[])
 console.log('SkyUI tests passed')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
