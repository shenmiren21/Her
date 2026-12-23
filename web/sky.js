// Preserve native fields for FormData and change handlers. The menu uses the
// top layer so scrollable cards and bottom sheets cannot clip its options.
;(()=>{
 const sheet=document.createElement('dialog')
 sheet.className='fy-menu sky-options'
 sheet.setAttribute('aria-label','选择选项')
 document.body.append(sheet)
 let owner
 function dismiss(){
  if(!sheet.open)return
  sheet.close()
  owner?.setAttribute('aria-expanded','false')
  if(owner?.isConnected)owner.focus({preventScroll:true})
  owner=null
 }
 function show(select){
  if(select.disabled||select.multiple||!select.options.length)return
  dismiss()
  owner=select
  const rect=select.getBoundingClientRect()
  const label=select.getAttribute('aria-label')||select.labels?.[0]?.firstChild?.textContent||'选择选项'
  const list=document.createElement('div')
  list.setAttribute('role','listbox')
  list.setAttribute('aria-label',label)
  sheet.setAttribute('aria-label',label)
  const opts=Array.from(select.options)
  const buttons=opts.map((option,index)=>{
   const item=document.createElement('button')
   item.type='button'
   item.disabled=option.disabled
   item.setAttribute('role','option')
   item.setAttribute('aria-selected',String(option.selected))
   item.textContent=option.label
   item.tabIndex=-1
   item.onclick=()=>{
    const changed=index!==select.selectedIndex
    select.selectedIndex=index
    dismiss()
    if(changed)for(const type of ['input','change'])select.dispatchEvent(new Event(type,{bubbles:true}))
   }
   list.append(item)
   return item
  })
  sheet.replaceChildren(list)
  const margin=10,gap=5
  const below=innerHeight-rect.bottom-margin-gap,above=rect.top-margin-gap
  const up=below<Math.min(260,opts.length*40+16)&&above>below
  const width=Math.min(innerWidth-margin*2,Math.max(210,rect.width))
  Object.assign(sheet.style,{width:width+'px',left:Math.max(margin,Math.min(rect.left,innerWidth-margin-width))+'px',
   top:up?'auto':rect.bottom+gap+'px',bottom:up?innerHeight-rect.top+gap+'px':'auto',
   maxHeight:Math.min(340,Math.max(80,up?above:below))+'px'})
  select.setAttribute('aria-expanded','true')
  sheet.showModal()
  const available=buttons.filter(b=>!b.disabled)
  function focus(item){
   if(!item)return
   for(const b of available)b.tabIndex=b===item?0:-1
   item.focus({preventScroll:true})
   item.scrollIntoView({block:'nearest'})
  }
  focus(available.find(b=>b.getAttribute('aria-selected')==='true')||available[0])
  let prefix='',time=0
  sheet.onkeydown=e=>{
   const k=e.key,i=available.indexOf(document.activeElement),n=available.length
   if(k==='Escape'||k==='Tab'){e.preventDefault();dismiss();return}
   if(!n)return
   const moves={ArrowDown:(i+1)%n,ArrowUp:(i+n-1)%n,Home:0,End:n-1}
   if(Object.hasOwn(moves,k)){e.preventDefault();focus(available[moves[k]])}
   else if(k.length===1&&k!==' '&&!e.ctrlKey&&!e.metaKey){
    prefix=(Date.now()-time>750?'':prefix)+k.toLowerCase();time=Date.now()
    focus(available.find(b=>b.textContent.toLowerCase().startsWith(prefix)))
   }
  }
 }
 sheet.addEventListener('click',e=>{if(e.target===sheet)dismiss()})
 sheet.addEventListener('cancel',e=>{e.preventDefault();dismiss()})
 window.addEventListener('resize',dismiss)
 document.addEventListener('pointerdown',e=>{
  if(e.button===0&&e.target.matches('select:not([multiple]):enabled')){
   e.preventDefault();show(e.target)
  }
 })
 document.addEventListener('keydown',e=>{
  if(e.target.matches('select:not([multiple]):enabled')&&['ArrowDown','ArrowUp','Enter',' ','F4'].includes(e.key)){
   e.preventDefault();show(e.target)
  }
 })
})()
window.addEventListener('resize',()=>document.getElementById('msg')?.oninput?.())
