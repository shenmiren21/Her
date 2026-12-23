const {chromium}=require('playwright'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH})
 try{
 const p=await b.newPage({viewport:{width:1180,height:820}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.addInitScript(()=>{window.go={main:{App:{Load:async()=>localStorage.test||'',Save:async d=>{localStorage.test=d;return []}}}}})
 await p.goto(require('url').pathToFileURL(process.cwd()+'/web/index.html').href)
 p.on('filechooser',()=>errors.push('unexpected WebView file picker'))
 p.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
 const checks=await p.evaluate(async()=>{
  const app=window.go.main.App, png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII='
  let calls=0,attempts=0,next=[],resolve
  app.PickScreenshots=async()=>{calls++;return next}
  for(const [tab,index] of [[0,-1],[1,0],[1,1]]){
   go(tab,index)
   const element=document.querySelector('#msg')
   element.value='保留这段话'
   const buttons=Array.from(document.querySelectorAll('.compose [aria-label="添加截图"],.compose [aria-label="上传截图"]'))
   next=[png]
   await pickScreenshots()
   const prev=photos[0]
   if(!prev||!attached.querySelector('img'))throw Error('attachment missing')
   for(let i=0;i<100;i++){
    next=i%2?[]:null
    const before=calls
    buttons[i%buttons.length].click()
    await new Promise(r=>queueMicrotask(()=>queueMicrotask(r)))
    if(pickingScreenshots||calls!==before+1||!element.isConnected||element.value!=='保留这段话'||photos.length!==1||photos[0]!==prev)throw Error('cancel changed composer')
    attempts++
   }
   next=new Promise(r=>resolve=r)
   const before=calls
   const pending=pickScreenshots()
   for(let i=0;i<10;i++)buttons[0].click()
   if(calls!==before+1)throw Error('multiple pickers')
   resolve([]);await pending
   next=[png,png];await pickScreenshots()
   if(photos.length!==3)throw Error('reopen failed')
   attached.querySelector('button').click()
   if(photos.length!==2)throw Error('remove failed')
  }
  return attempts
 })
 assert.equal(checks,300)
 assert.deepEqual(errors,[])
 console.log('300 mocked picker cancels + reentry, multi-select, removal passed')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
