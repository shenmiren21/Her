// node --test tests/chat.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const {webcrypto} = require('node:crypto')
const source = fs.readFileSync(require.resolve('../web/chat.js'), 'utf8')
const html = fs.readFileSync(require.resolve('../web/chat.html'), 'utf8')
const {setImmediate: nextTick} = require('node:timers/promises')

class Element {
  constructor() {
    this.children = []; this.value = ''; this.scrollReads = 0; this.clientHeight = 100
    this.scrollTop = 0; this.extra = 0; this.listeners = {}
  }
  get scrollHeight() { this.scrollReads++; return this.children.length * 50 + this.extra }
  addEventListener(type, fn) { this.listeners[type] = fn }
  scrollTo(top) { this.scrollTop = top; this.listeners.scroll?.() }
  set innerHTML(_) { throw Error('unsafe HTML') }
  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') this.textContent += item
      else if (item.fragment) this.append(...item.children)
      else { this.children.push(item); item.parent = this }
    }
  }
  replaceChildren(...items) { this.children = []; this.append(...items) }
  remove() { this.parent.children = this.parent.children.filter(n => n !== this) }
  focus() {}
}
function page(...responses) {
  const calls = [], nodes = {}
  const $ = selector => {
    assert.ok(html.includes(selector.startsWith('#') ? `id=${selector.slice(1)}` : `<${selector}`))
    return nodes[selector] ??= new Element()
  }
  $('#temp').checked = true
  $('#mode').value = 'auto'
  const contacts = [{id:0, name:'未分组'}, {id:7, name:'<小明>'}]
  const methods = [], all = []
  const document = {querySelector: $, createElement: () => new Element(),
    createDocumentFragment: () => Object.assign(new Element(), {fragment: true})}
  function fetch(url, options) {
    all.push(url)
    if (url === '/api/contacts' && options.method === 'GET' && !responses[0]?.contacts) return json(contacts)
    methods.push(options.method)
    calls.push([url, options.body && JSON.parse(options.body)])
    const r = responses.shift()
    return typeof r === 'function' ? r(options) : r
  }
  const frames = new Set()
  const requestAnimationFrame = fn => { frames.add(fn); return fn }
  const cancelAnimationFrame = fn => frames.delete(fn)
  vm.runInNewContext(source, {document, fetch, crypto: webcrypto, confirm: () => true, AbortController, TextDecoder, TextEncoder, btoa,
    requestAnimationFrame, cancelAnimationFrame})
  return {$, calls, methods, all, frames,
    paint() { for (const fn of frames) { frames.delete(fn); fn() } },
    choose(id) { $('#contact').value = String(id); return $('#contact').onchange() },
    submit(id) { return $(id).onsubmit({preventDefault() {}}) },
    persistent() { $('#temp').checked = false; return $('#temp').onchange() },
    login(text) { $('#password').value = text; return $('#login').onsubmit({preventDefault() {}}) },
    send(text = '问题') { $('#message').value = text; return $('#compose').onsubmit({preventDefault() {}}) }}
}
const json = (body, status = 200) => Response.json(body, {status})
const lines = (...frames) => new Response(frames.map(f => JSON.stringify(f)).join('\n'))
const saved = {answer: '回答', saved: true, id: 51}

test('history failure blocks sending until a successful batch reload', async () => {
  const rows = Array.from({length: 50}, (_, i) => ({id: i+1, question: '<img>', answer: '回答'}))
  const {$, persistent, send, calls} = page(new Response('', {status: 401}), json(rows), lines(saved))
  await persistent()
  assert.match($('output').textContent, /her/)
  assert.equal($('#send').disabled, true)
  await send()
  assert.equal(calls.length, 1)
  await $('#reload').onclick()
  assert.equal($('main').children.length, 100)
  assert.equal($('main').children[0].textContent, '<img>')
  assert.equal($('main').scrollReads, 1)
  await send()
  assert.equal(calls[2][1].history_id, 50)
  assert.equal($('#send').disabled, false)
})

test('temporary stream decodes split UTF-8, shows partial text and cancels without saving', async () => {
  let stream
  const {$, send, calls} = page(({signal}) => new Response(new ReadableStream({
    start(c) { stream = c; signal.addEventListener('abort', () => c.error(signal.reason)) }
  })))
  const sending = send()
  await send()
  const bytes = Buffer.from('{"delta":"你"}\r\n{"delta":"好<script>"}\n')
  stream.enqueue(bytes.subarray(0, 12)); stream.enqueue(bytes.subarray(12))
  await nextTick()
  assert.equal($('main').children[1].textContent, '你好<script>')
  $('#stop').onclick()
  await sending
  assert.match($('output').textContent, /停止/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].temporary, true)
  $('#discard').onclick()
  assert.equal($('#message').value, '问题')
  assert.equal($('#send').disabled, false)
})

test('interrupted stream reuses request and unsaved answer retries only save', async () => {
  const {$, send, calls, persistent} = page(json([]), lines({delta:'回'}),
    lines({...saved, saved:false, id:null, status:503, detail:'磁盘已满'}), json({}, 503), json(saved),
    lines({status:409, error:'冲突'}))
  await persistent()
  await send()
  assert.equal($('#retry').hidden, false)
  await $('#retry').onclick()
  assert.deepEqual(calls[1], calls[2])
  assert.equal(calls[1][0], '/api/chat/stream')
  assert.match(calls[1][1].request_id, /^[a-f\d-]{36}$/)
  assert.equal($('main').children.length, 2)
  assert.match($('output').textContent, /磁盘已满/)
  await $('#retry').onclick()
  await $('#retry').onclick()
  assert.deepEqual(calls[3], ['/api/chat/save', {request_id:calls[1][1].request_id, contact_id:0}])
  assert.deepEqual(calls[3], calls[4])
  await send()
  assert.equal(calls[5][1].history_id, 51)
  assert.notEqual(calls[5][1].request_id, calls[1][1].request_id)
  assert.equal($('#reload').hidden, false)
  assert.equal($('#send').disabled, true)
})

test('save conflict retains answer for manual copy and blocks retry', async () => {
  const {$, send, persistent, calls} = page(json([]), lines({...saved, saved:false, id:null}), json({}, 409), json([]))
  await persistent()
  await send()
  await $('#retry').onclick()
  assert.equal($('main').children[1].textContent, '回答')
  assert.match($('output').textContent, /复制/)
  await $('#retry').onclick()
  assert.equal(calls.length, 3)
  await $('#reload').onclick()
  assert.equal($('#message').value, '问题')
  assert.equal($('#message').disabled, false)
})

test('429 allows retry, final 409 requires reload regardless of detail', async () => {
  const {$, send, persistent, calls} = page(json([]), lines({status:429, error:'busy'}),
    lines({...saved, saved:false, id:null, status:409, detail:'conflict'}))
  await persistent()
  await send()
  assert.equal($('#retry').hidden, false)
  await $('#retry').onclick()
  assert.deepEqual(calls[1], calls[2])
  assert.equal($('#retry').hidden, true)
  assert.equal($('#reload').hidden, false)
  assert.equal($('main').children[1].textContent, '回答')
})

test('edit after failure restores draft, refreshes history and starts a new request', async () => {
  const {$, send, persistent, calls} = page(json([]), json({detail:'失败'}, 503), json([]), lines(saved))
  await persistent()
  await send('原问题')
  assert.equal($('main').children[0].textContent, '原问题')
  await $('#discard').onclick()
  assert.equal($('#message').value, '原问题')
  assert.equal($('#message').disabled, false)
  await send('修改后')
  assert.notEqual(calls[1][1].request_id, calls[3][1].request_id)
  assert.equal(calls[3][1].text, '修改后')
})

const authHeader = 'Basic ' + Buffer.from('her:mock:pass1').toString('base64')
test('401 offers manual login, allows correction, and keeps credentials only within this page', async () => {
  const headers = []
  const capture = response => options => { headers.push(options.headers.Authorization); return response }
  const unauthorized = () => capture(new Response('', {status:401}))
  const {$, persistent, login, send, calls} = page(unauthorized(), unauthorized(), capture(json([])), capture(lines(saved)))
  assert.equal($('#login').hidden, true)
  await persistent()
  assert.equal($('#login').hidden, false)
  await login('wrong')
  assert.equal($('#password').value, '')
  assert.equal($('#login').hidden, false)
  await login('mock:pass1')
  assert.equal($('#login').hidden, true)
  assert.equal($('#password').value, '')
  await send()
  assert.equal(headers[0], undefined)
  assert.deepEqual(headers.slice(2), [authHeader, authHeader])
  assert.doesNotMatch(JSON.stringify(calls), /mock:pass1|Basic/)
  await page(capture(json([]))).persistent()
  assert.equal(headers.at(-1), undefined)
})

test('manual login retries the same send or save operation', async () => {
  const denied = () => json({}, 401)
  const {$, persistent, send, login, calls} = page(json([]), denied(),
    lines({...saved, saved:false, id:null, status:503}), denied(), json(saved))
  await persistent()
  await send()
  await login('mock:pass1')
  assert.deepEqual(calls[1], calls[2])
  await $('#retry').onclick()
  assert.equal($('#login').hidden, false)
  await login('mock:pass1')
  assert.deepEqual(calls[3], calls[4])
  assert.equal(calls[4][0], '/api/chat/save')
  assert.equal($('#send').disabled, false)
})


test('completed stream consumes EOF without aborting the response', async () => {
  let controller, cancelled = false
  const response = new Response(new ReadableStream({
    start(c) { controller = c },
    cancel() { cancelled = true }
  }))
  const {$, send} = page(response)
  const sending = send()
  controller.enqueue(new TextEncoder().encode(JSON.stringify(saved) + '\n'))
  await nextTick()
  assert.equal(cancelled, false)
  controller.close()
  await sending
  assert.equal($('main').children[1].textContent, '回答')
  assert.equal(cancelled, false)
})

const history = [{id:3, question:'<问题>', answer:'回答', feedback:'原反馈'}]

test('temporary mode makes no contact calls and switching clears all personal drafts', async () => {
  const {$, all, calls, send, persistent, choose} = page(lines({...saved, saved:false, id:null}), json([]), json(history), lines({...saved, saved:false, id:null}))
  assert.deepEqual(all, [])
  await send('临时')
  assert.deepEqual(all, ['/api/chat/stream'])
  assert.equal(calls[0][1].contact_id, 0)
  $('#message').value = '草稿'
  await persistent()
  assert.equal($('#message').value, '')
  assert.equal($('main').children.length, 0)
  assert.equal($('#memories').hidden, true)
  await $('#memories').onclick()
  await choose(7)
  assert.deepEqual(all.slice(1), ['/api/contacts', '/api/history?contact_id=0', '/api/history?contact_id=7'])
  assert.equal($('#contact').children[1].textContent, '<小明>')
  $('main').children[2].onclick()
  assert.equal($('#feedbackText').value, '原反馈')
  $('#message').value = '私人草稿'
  $('#temp').checked = true
  await $('#temp').onchange()
  assert.equal($('#feedbackText').value, '')
  assert.equal($('#message').value, '')
  assert.equal($('#contact').children.length, 0)
  assert.equal($('main').children.length, 0)
  await send()
  assert.equal(calls.at(-1)[1].contact_id, 0)
  assert.equal(calls.at(-1)[1].history_id, 0)
})

test('create contact, block racing switches and retry save with the same scoped request', async () => {
  let release
  const delayed = new Promise(resolve => { release = resolve })
  const {$, submit, choose, persistent, send, calls} = page(json([]), json({id:8, name:'新朋友'}), delayed,
    lines({...saved, saved:false, id:null, status:503, model:'<模型>', attempts:2}), json(saved))
  await persistent()
  $('#newContact').onclick()
  $('#contactName').value = ' 新朋友 '
  const creating = submit('#createContact')
  await nextTick()
  assert.equal($('#contact').disabled, true)
  await choose(7)
  assert.equal($('#contact').value, '8')
  release(json(history))
  await creating
  assert.deepEqual(calls[1], ['/api/contacts', {name:'新朋友'}])
  assert.equal(calls[2][0], '/api/history?contact_id=8')
  $('#mode').value = 'quality'
  await send()
  assert.equal(calls[3][1].mode, 'quality')
  assert.equal(calls[3][1].history_id, 3)
  assert.equal(calls[3][1].contact_id, 8)
  await choose(0)
  await $('#retry').onclick()
  assert.deepEqual(calls[4], ['/api/chat/save', {contact_id:8, request_id:calls[3][1].request_id}])
  assert.equal($('main').children.at(-2).textContent, '<模型> · 尝试 2 次')
  assert.equal($('main').children.at(-1).textContent, '添加反馈')
})

test('memory requires confirmation for the current text and supports scoped deletion', async () => {
  const {$, submit, persistent, choose, calls, methods} = page(json([]), json([]), json([]), json({id:4, text:'背景'}), json({deleted:true}), json([]))
  await persistent()
  await choose(7)
  await $('#memories').onclick()
  $('#memoryText').value = '背景'
  await submit('#remember')
  assert.equal(calls.length, 3)
  $('#confirmed').checked = true
  $('#memoryText').oninput()
  assert.equal($('#confirmed').checked, false)
  $('#confirmed').checked = true
  $('#confirmed').onchange()
  await submit('#remember')
  assert.deepEqual(calls[3], ['/api/contacts/7/memories', {text:'背景', confirmed:true}])
  assert.equal($('#confirmed').checked, false)
  await $('#memoryList').children[0].children[1].onclick()
  assert.equal(calls[4][0], '/api/contacts/7/memories/4')
  assert.equal(methods[4], 'DELETE')
  $('#memoryText').value = '未保存'
  await choose(0)
  assert.equal($('#memoryText').value, '')
  assert.equal($('#memoryPanel').hidden, true)
})

test('feedback uses its exchange and contact id, login retries PUT, then DELETE clears it', async () => {
  const {$, submit, persistent, choose, login, calls, methods} = page(json([]), json(history), json({},401), json({feedback:'新的'}), json({feedback:null}))
  await persistent()
  await choose(7)
  const feedback = $('main').children[2]
  feedback.onclick()
  $('#feedbackText').value = '新的'
  await submit('#feedbackPanel')
  await login('mock:pass1')
  assert.deepEqual(calls[2], ['/api/contacts/7/feedback/3', {text:'新的'}])
  assert.deepEqual(calls[2], calls[3])
  feedback.onclick()
  assert.equal($('#feedbackText').value, '新的')
  await $('#deleteFeedback').onclick()
  assert.deepEqual(methods.slice(2), ['PUT', 'PUT', 'DELETE'])
  assert.equal(feedback.textContent, '添加反馈')
})

test('contact list 401 pauses history loading and retries after login', async () => {
  const denied = Object.assign(json({}, 401), {contacts:true})
  const {$, login, persistent, all} = page(denied, json([]))
  await persistent()
  assert.equal($('#send').disabled, true)
  assert.deepEqual(all, ['/api/contacts'])
  await login('mock:pass1')
  assert.deepEqual(all, ['/api/contacts', '/api/contacts', '/api/history?contact_id=0'])
  assert.equal($('#send').disabled, false)
})


test('compact is opt-in, locked across generation and retry, and resets on contact and temporary switches', async () => {
  const {$, send, calls, persistent, choose} = page(lines({...saved,id:null,saved:false}), json(history), lines({delta:'半'}),
    lines(saved), json([]), lines(saved), lines({...saved,id:null,saved:false}))
  const compact = $('#compact')
  assert.equal($('#compactLabel').hidden, true)
  assert.equal(compact.disabled, true)
  await send()
  assert.ok(!('compact' in calls[0][1]))
  await persistent()
  assert.equal($('#compactLabel').hidden, false)
  assert.equal(compact.checked, false)
  compact.checked = true
  compact.onchange()
  assert.equal($('#compactHint').hidden, false)
  assert.equal($('main').children[0].textContent, '<问题>')
  const sending = send()
  assert.equal(compact.disabled, true)
  await sending
  assert.equal(compact.disabled, true)
  assert.equal(calls[2][1].compact, true)
  await $('#retry').onclick()
  assert.deepEqual(calls[2], calls[3])
  assert.equal(compact.disabled, false)
  await choose(7)
  assert.equal(compact.checked, false)
  assert.equal($('#compactHint').hidden, true)
  await send()
  assert.ok(!('compact' in calls[5][1]))
  compact.checked = true
  $('#temp').checked = true
  await $('#temp').onchange()
  assert.equal(compact.checked, false)
  assert.equal($('#compactLabel').hidden, true)
  await send()
  assert.ok(!('compact' in calls[6][1]))
})

test('burst updates batch layout reads, preserve error partials, and never paint over a final answer', async () => {
  let stream, second
  const response = start => new Response(new ReadableStream({start}))
  const {$, send, frames, paint} = page(response(c => {stream = c}), response(c => {second = c}))
  const emit = (target, data) => target.enqueue(Buffer.from(JSON.stringify(data)+'\n'))
  const sending = send()
  emit(stream, {delta:'首'})
  await nextTick()
  const answer = $('main').children[1]
  assert.equal(answer.textContent, '首')
  const reads = $('main').scrollReads
  for (let i=0; i<100; i++) emit(stream, {delta:'字'})
  await nextTick()
  assert.equal(frames.size, 1)
  paint()
  assert.equal(answer.textContent, '首'+'字'.repeat(100))
  assert.equal($('main').scrollReads-reads, 1)
  emit(stream, {delta:'尾'})
  emit(stream, {error:'失败', status:503})
  await sending
  assert.ok(answer.textContent.endsWith('尾'))
  assert.equal(frames.size, 0)
  assert.match($('output').textContent, /失败/)
  const retry = $('#retry').onclick()
  emit(second, {delta:'部分'})
  emit(second, {delta:'排队'})
  emit(second, {...saved, saved:false, id:null})
  second.close()
  await retry
  assert.equal(frames.size, 0)
  assert.equal(answer.textContent, '回答')
})

test('manual scroll up pauses streaming auto-follow until the user returns to bottom', async () => {
  let stream
  const {$, send, frames, paint} = page(({signal}) => new Response(new ReadableStream({
    start(c) { stream = c }
  })))
  const main = $('main')
  main.extra = 900
  const sending = send()
  await nextTick()
  const answer = main.children[1]
  assert.equal(main.scrollTop, main.scrollHeight)
  main.scrollTo(200)
  assert.ok(main.scrollTop < main.scrollHeight - main.clientHeight)
  const emit = data => stream.enqueue(Buffer.from(JSON.stringify(data) + '\n'))
  for (let i = 0; i < 30; i++) emit({delta: '长'.repeat(20)})
  await nextTick()
  assert.equal(frames.size, 1)
  const reads = main.scrollReads
  paint()
  assert.equal(answer.textContent, '长'.repeat(600))
  assert.equal(main.scrollTop, 200)
  assert.equal(main.scrollReads, reads)
  main.extra = 1800
  main.scrollTo(main.scrollHeight)
  emit({delta: '继续'})
  await nextTick()
  paint()
  assert.equal(main.scrollTop, main.scrollHeight)
  main.scrollTo(300)
  emit({delta: '说完'})
  emit({...saved, saved: false, id: null})
  stream.close()
  await sending
  assert.equal(answer.textContent, '回答')
  assert.equal(main.scrollTop, 300)
})

test('contact data panel edits profile and views/deletes auto-archived sources', async () => {
  assert.equal(html.includes('id=importChat'), false)
  assert.equal(html.includes('id=sourceText'), false)
  const historyRows = [{id:1, question:'旧问题', answer:'旧回答'}]
  const contact1 = {id:7, name:'<小明>', aliases:['明'], relation:'朋友', notes:'旧注', revision:2}
  const contact2 = {id:7, name:'小明', aliases:['明明', '小夏'], relation:'好友', notes:'新注', revision:3}
  const source = {id:5, title:'自动归档聊天记录', message_count:2}
  const bundle1 = {contact:contact1, sources:[source], memories:[], exchange_count:1}
  const bundle2 = {contact:contact2, sources:[source], memories:[], exchange_count:1}
  const bundle3 = {contact:contact2, sources:[], memories:[], exchange_count:1}
  const {$, choose, persistent, calls, methods, submit} = page(
    json([]), json(historyRows), json(bundle1), json(contact2), json(bundle2),
    json({id:5, raw_text:'我：你好\n对方：嗨'}), json({deleted:true}), json(bundle3)
  )
  await persistent()
  await choose(7)
  await $('#contactInfo').onclick()
  assert.equal($('#profileName').value, '<小明>')
  assert.equal($('#profileAliases').value, '明')
  assert.equal($('#sourceList').children[0].children[0].textContent, '自动归档聊天记录 · 2 条')
  $('#profileName').value = '小明'
  $('#profileAliases').value = '明明，小夏、明明'
  $('#profileRelation').value = '好友'
  $('#profileNotes').value = '新注'
  await submit('#profileForm')
  assert.deepEqual(calls[3], ['/api/contacts/7', {
    name:'小明', aliases:['明明', '小夏'], relation:'好友', notes:'新注', revision:2
  }])
  assert.equal(methods[3], 'PATCH')
  assert.match($('output').textContent, /已保存/)
  const row = $('#sourceList').children[0]
  await row.children[1].children[0].onclick()
  assert.equal(calls[5][0], '/api/contacts/7/sources/5')
  assert.equal($('#sourceView').textContent, '我：你好\n对方：嗨')
  assert.equal($('#sourceView').hidden, false)
  await row.children[1].children[1].onclick()
  assert.equal(calls[6][0], '/api/contacts/7/sources/5')
  assert.equal(methods[6], 'DELETE')
  assert.equal($('#sourceList').children[0].textContent, '暂无自动归档的聊天记录。')
  assert.match($('output').textContent, /已删除/)
})
