import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
const origin=process.env.TITRA_UI_TEST_ORIGIN || 'http://127.0.0.1:3218'
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname))
assert.equal(process.env.TITRA_DISPOSABLE_INSTANCE,'1')
const out=process.env.TITRA_UI_TEST_EVIDENCE || process.env.TITRA_EVIDENCE || path.join(process.cwd(),'test/coverage/local-run/month-calendar-smoke')
await fs.mkdir(out,{recursive:true})
const browser=await chromium.launch()
const startWidth=Number(process.env.TITRA_START_WIDTH || 1440)
const context=await browser.newContext({locale:'en-US',timezoneId:'Europe/Vienna',viewport:{width:startWidth,height:900},serviceWorkers:'block'})
await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
const errors=[],warnings=[],phases=[]
await context.addInitScript(()=>{
  window.addEventListener('error', e => {
    console.warn('CALENDAR_WINDOW_ERROR '+JSON.stringify({message:e.message,url:location.pathname+location.search,time:performance.now()}))
  })
  if (new URL(location.href).searchParams.has('trace')) {
    const Native=window.ResizeObserver
    window.__calendarObservers=[]
    window.ResizeObserver=class extends Native{
      constructor(callback){
        const id=window.__calendarObservers.length
        const stack=Error().stack
        const targets=new Set()
        const record={id,stack,targets,callbacks:[]}
        window.__calendarObservers.push(record)
        super((entries,observer)=>{
          record.callbacks.push({time:performance.now(),route:location.pathname+location.search,entries:entries.map(e=>({tag:e.target.tagName,id:e.target.id,cls:typeof e.target.className==='string'?e.target.className:'',width:e.borderBoxSize?.[0]?.inlineSize,height:e.borderBoxSize?.[0]?.blockSize,connected:e.target.isConnected}))})
          if(record.callbacks.length>500)record.callbacks.shift()
          callback(entries,observer)
        })
        this.record=record
      }
      observe(target,options){this.record.targets.add(target);return super.observe(target,options)}
      unobserve(target){this.record.targets.delete(target);return super.unobserve(target)}
      disconnect(){this.record.targets.clear();return super.disconnect()}
    }
  }
})
const page=await context.newPage()
page.setDefaultTimeout(15000)
let phase='setup'
page.on('pageerror',e=>{errors.push({phase,type:'pageerror',message:e.message,stack:e.stack});console.log('PAGEERROR',phase,e.message)})
page.on('console',m=>{
  const t=m.text()
  if (/CALENDAR_WINDOW_ERROR|ResizeObserver|Unknown option|themeSystem|buttonIcons/i.test(t)) {
    const item={phase,type:m.type(),text:t};warnings.push(item);console.log('CONSOLE',JSON.stringify(item))
  }
})
const trace=process.env.TITRA_TRACE_OBSERVERS==='1'
async function go(route,selector){await page.goto(origin+route+(trace?(route.includes('?')?'&':'?')+'trace=1':''));await page.locator(selector).first().waitFor()}
const name='Calendar fixture '+Date.now()
const task='Monthly booking: 1.5 hours'
const today=new Date().toISOString().slice(0,10)
const newEntryDate=today.slice(0,8)+(today.endsWith('-15')?'14':'15')
const dragDate=today.slice(0,8)+(today.endsWith('-16')?'17':'16')
const newTask='Booking from month cell'
const cellFor=date=>page.locator('#cal [role="cell"][data-date="'+date+'"]').first()
const popupFor=date=>page.locator('[role="dialog"][data-date="'+date+'"]')
const moreFor=date=>cellFor(date).getByText(/^\+\d+(?:\s+more)?$/i).first()
async function revealBooking(date,title){
 const direct=page.locator('#cal').getByText(title,{exact:true}).first()
 const more=moreFor(date)
 // Reactive event recalculation may briefly remove either control. Wait for
 // an actually visible event or overflow link rather than stale DOM nodes.
 for(let attempt=0;attempt<100;attempt++){
   if(await direct.isVisible())return direct
   if(await more.isVisible()){
     await more.click()
     const visible=popupFor(date).getByText(title,{exact:true}).first()
     await visible.waitFor()
     return visible
   }
   await page.waitForTimeout(100)
 }
 throw Error('Booking not visible directly or in overflow: '+date+' '+title)
}
async function closePopover(date){
 const popup=popupFor(date)
 if(await popup.isVisible()){
   await popup.getByRole('button',{name:/close/i}).first().click()
   await popup.waitFor({state:'hidden'})
 }
}
const form=page.locator('form').filter({has:page.locator('.js-toggle-timecards')})
async function inspect(label){
  await page.waitForTimeout(500)
  const result=await page.evaluate(()=>{
    const r=document.querySelector('#cal')?.getBoundingClientRect()
    return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,calendar:r?{width:r.width,height:r.height,x:r.x,y:r.y}:null,months:document.querySelectorAll('#cal .fc').length,header:document.querySelector('#cal')?.innerText.split('\n').slice(0,10)}
  })
  phases.push({label,...result})
  console.log('VIEW',label,JSON.stringify(result))
  await page.screenshot({path:path.join(out,label+'.png')})
}
async function saveTrace(label){
 if(!trace)return
 const observerData=await page.evaluate(()=>(window.__calendarObservers||[]).map(r=>({id:r.id,stack:r.stack,activeTargets:[...r.targets].map(e=>({tag:e.tagName,id:e.id,cls:typeof e.className==='string'?e.className:'',calendar:e.closest('#cal')!==null,connected:e.isConnected})),callbacks:r.callbacks})))
 if(label==='after-repeated-mounts')assert.ok(observerData.every(r=>r.activeTargets.every(e=>!e.calendar||e.connected)),'No detached calendar targets may remain observed')
 if(label==='after-leaving-month')assert.ok(observerData.every(r=>r.activeTargets.every(e=>!e.calendar)),'No calendar targets may remain observed after leaving the view')
 await fs.writeFile(path.join(out,'observers-'+label+'.json'),JSON.stringify(observerData,null,2))
 console.log('TRACE',label,JSON.stringify(observerData.map(r=>({id:r.id,active:r.activeTargets.length,calendar:r.activeTargets.filter(e=>e.calendar).length,disconnected:r.activeTargets.filter(e=>!e.connected).length,callbacks:r.callbacks.length}))))
}
try{
 await go('/join','#at-field-password-again')
 await page.locator('#at-field-name').fill('Calendar Fixture')
 await page.locator('#at-field-email').fill('calendar-'+Date.now()+'@example.invalid')
 await page.locator('#at-field-password').fill('Local-Only-2026!')
 await page.locator('#at-field-password-again').fill('Local-Only-2026!')
 await page.locator('#register').click()
 await page.locator('a#next[href$="/create/project"]').waitFor()
 const id=await page.evaluate(async n=>Meteor.callAsync('createProject',{projectArray:[{name:'name',value:n},{name:'customer',value:'Calendar Test'},{name:'color',value:'#009688'}]}),name)
 await go('/tracktime/'+id+'?view=d&date='+today,'.js-target-project[data-value="'+id+'"]')
 await form.locator('.js-tasksearch-input').fill(task)
 await form.locator('#hours').fill('1.5')
 await form.locator('.js-save').click()
 await form.locator('.js-time-row').filter({hasText:task}).waitFor()
 phase='first month-open'
 await page.locator('.js-month').click()
 await revealBooking(today,task); await closePopover(today)
 await inspect('month-first-'+startWidth)
 await saveTrace('first-month')
 if(startWidth<768){await page.setViewportSize({width:1440,height:900});await page.waitForTimeout(300)}
 await (await revealBooking(today,task)).hover()
 await page.locator('.tooltip.show .tooltip-inner').filter({hasText:'1.5'}).waitFor()
 phase='edit existing calendar booking'
 await (await revealBooking(today,task)).click()
 const modal=page.locator('#edit-tc-entry-modal.show')
 await modal.waitFor()
 await modal.locator('.js-tasksearch-input').waitFor()
 assert.equal(await modal.locator('.js-tasksearch-input').inputValue(),task)
 assert.match(await modal.locator('#hours').inputValue(),/^1[.,]50*$/)
 await modal.locator('#hours').fill('1.75')
 await modal.locator('.js-save').click()
 await modal.waitFor({state:'hidden'})
 await closePopover(today)
 await (await revealBooking(today,task)).hover()
 await page.locator('.tooltip.show .tooltip-inner').filter({hasText:'1.75'}).waitFor()
 phase='date cell booking'
 const dayCell=page.locator('#cal [role="cell"][data-date="'+newEntryDate+'"]').first()
 await dayCell.click({position:{x:10,y:15}})
 await modal.waitFor()
 await modal.locator('.js-tasksearch-input').waitFor()
 await modal.locator('.js-target-project').fill(name)
 await modal.locator('.dropdown-menu.show .dropdown-item[data-value="'+id+'"]').click()
 await modal.locator('.js-target-project[data-value="'+id+'"]').waitFor()
 await modal.locator('.js-tasksearch-input').fill(newTask)
 await modal.locator('#hours').fill('0.75')
 await modal.locator('.js-save').click()
 await modal.waitFor({state:'hidden'})
 await revealBooking(newEntryDate,newTask); await closePopover(newEntryDate)
 for(const w of [390,320,768,1440]){
   phase='resize '+w
   await page.setViewportSize({width:w,height:900})
   await revealBooking(today,task); await closePopover(today)
   await inspect('month-'+w)
   if(w===390)await saveTrace('after-resize')
 }
 phase='change month'
 let buttonNames=await page.locator('#cal button').evaluateAll(bs=>bs.map(b=>[b.innerText,b.getAttribute('aria-label'),b.className]))
 console.log('BUTTONS',JSON.stringify(buttonNames))
 // Use normal FullCalendar buttons by actual class or accessible name.
 const prev=page.locator('#cal .fc-prev-button, #cal button[aria-label*="Previous"], #cal button[title*="Previous"]').first()
 const nextControl=page.locator('#cal .fc-next-button, #cal button[aria-label*="Next"], #cal button[title*="Next"]').first()
 if(await prev.count()&&await nextControl.count()){
   const monthHeader=await page.locator('#cal').innerText()
   await nextControl.click()
   // The next month can display the previous month's final days; use the mid-month booking.
   await page.locator('#cal').getByText(newTask,{exact:true}).first().waitFor({state:'hidden'})
   assert.notEqual((await page.locator('#cal').innerText()).split('\n')[0],monthHeader.split('\n')[0])
   await prev.click()
   await page.locator('#cal').getByText(newTask,{exact:true}).first().waitFor()
   await revealBooking(today,task); await closePopover(today)
 }
 phase='month route switch repeats'
 for(let i=0;i<5;i++){
   await page.locator('.js-day').click()
   await form.locator('.js-toggle-timecards').waitFor()
   await page.locator('.js-month').click()
   await revealBooking(today,task); await closePopover(today)
   await page.waitForTimeout(200)
 }
 phase='drag project to day after remounts'
 const project=page.locator('.js-project-container .drag[data-project="'+id+'"]')
 const dropCell=page.locator('#cal [role="cell"][data-date="'+dragDate+'"]').first()
 await project.waitFor()
 await dropCell.waitFor()
 const source=await project.boundingBox(),destination=await dropCell.boundingBox()
 assert.ok(source&&destination)
 await page.mouse.move(source.x+source.width/2,source.y+source.height/2)
 await page.mouse.down()
 await page.mouse.move(destination.x+destination.width/2,destination.y+destination.height/2,{steps:20})
 await page.mouse.up()
 await modal.waitFor()
 await modal.locator('.js-target-project[data-value="'+id+'"]').waitFor()
 assert.equal(await page.locator('#edit-tc-entry-modal.show').count(),1)
 await modal.locator('button[data-bs-dismiss="modal"]').first().click()
 await modal.waitFor({state:'hidden'})
 await saveTrace('after-repeated-mounts')
 await page.locator('.js-day').click()
 await form.locator('.js-toggle-timecards').waitFor()
 await page.waitForTimeout(300)
 await saveTrace('after-leaving-month')
 phase='dense month cells'
 // Add five genuine, distinct own bookings through the normal application method.
 for(let i=1;i<=5;i++){
   await page.evaluate(async({id,today,i})=>Meteor.callAsync('insertTimeCard',{projectId:id,task:'Additional calendar booking '+i,date:new Date(today+'T12:00:00Z'),hours:0.25,user:Meteor.userId()}),{id,today,i})
 }
 await page.locator('.js-month').click()
 await moreFor(today).waitFor()
 await moreFor(today).click()
 const popover=popupFor(today)
 await popover.waitFor()
 for(let i=1;i<=5;i++)await popover.getByText('Additional calendar booking '+i,{exact:true}).waitFor()
 await popover.getByText(task,{exact:true}).waitFor()
 await inspect('dense-desktop-popover')
 await closePopover(today)
 for(const w of [390,320,768,1440,390]){
   phase='dense resize '+w
   await page.setViewportSize({width:w,height:900})
   await moreFor(today).waitFor()
   await moreFor(today).click()
   for(let i=1;i<=5;i++)await popupFor(today).getByText('Additional calendar booking '+i,{exact:true}).waitFor()
   await popupFor(today).getByText(task,{exact:true}).waitFor()
   if(w===390)await inspect('dense-mobile-popover')
   await closePopover(today)
 }
 phase='report reconcile'
 await go('/list/timecards/'+id+'?period=currentMonth','#datatable-container .dt-row')
 const found=page.locator('#datatable-container .dt-row').filter({hasText:task})
 await found.waitFor()
 assert.equal(await found.count(),1)
 assert.match(await found.innerText(),/1[.,]75/)
 const second=page.locator('#datatable-container .dt-row').filter({hasText:newTask})
 await second.waitFor()
 assert.match(await second.innerText(),/0[.,]75/)
 assert.ok((await second.innerText()).includes(newEntryDate.split('-').reverse().join('.')),'Entry must remain on the selected calendar date')
 assert.equal(await second.count(),1)
 for(let i=1;i<=5;i++){const extra=page.locator('#datatable-container .dt-row').filter({hasText:'Additional calendar booking '+i});await extra.waitFor();assert.equal(await extra.count(),1);assert.match(await extra.innerText(),/0[.,]25/)}
 phase='done'
 console.log('FUNCTIONAL WORKFLOW PASSED',JSON.stringify({errors:errors.length,warnings:warnings.length}))
 assert.deepEqual(errors,[])
 assert.equal(warnings.filter(w=>/CALENDAR_WINDOW_ERROR|ResizeObserver|Unknown option/i.test(w.text)).length,0)
} catch(err){
 console.error('SMOKE FAILURE',phase,err.stack)
 await page.screenshot({path:path.join(out,'diagnostic.png')}).catch(()=>{})
 throw err
} finally {
 if(trace){
    try{const observerData=await page.evaluate(()=>(window.__calendarObservers||[]).map(r=>({id:r.id,stack:r.stack,activeTargets:[...r.targets].map(e=>({tag:e.tagName,id:e.id,cls:typeof e.className==='string'?e.className:'',connected:e.isConnected})),callbacks:r.callbacks})));await fs.writeFile(path.join(out,'observers.json'),JSON.stringify(observerData,null,2))}catch{}
 }
 await fs.writeFile(path.join(out,'observations.json'),JSON.stringify({errors,warnings,phases},null,2))
 await browser.close()
}
