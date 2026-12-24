'use strict'
const $ = s => document.querySelector(s)
const box = $('main'), input = $('#message'), temp = $('#temp'), statusEl = $('output')
const retry = $('#retry'), reload = $('#reload'), discard = $('#discard'), stopButton = $('#stop')
const loginForm = $('#login'), password = $('#password')
const contact = $('#contact'), mode = $('#mode'), compact = $('#compact')
const contactInfo = $('#contactInfo'), contactPanel = $('#contactPanel')
let contacts = [], contactId = 0, feedback = null, memories = [], activeContact = null
let followBottom = true, lastScrollTop = 0

function nearBottom() {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= 2
}
function pinBottom() {
  box.scrollTop = box.scrollHeight
  lastScrollTop = box.scrollTop
}
// A real upward gesture must win over streaming auto-follow. Re-enable only
// after the user returns to the bottom. Scroll anchoring is disabled in CSS so
// appended text cannot drag a reading position downward.
box.addEventListener?.('scroll', () => {
  const top = box.scrollTop
  if (top < lastScrollTop - 1) followBottom = false
  else if (top > lastScrollTop && nearBottom()) followBottom = true
  lastScrollTop = top
}, {passive: true})
// Scroll events can arrive a frame late on touch devices. Catch the gesture
// itself so live output never fights the first few pixels of a swipe.
let touchY = null
box.addEventListener?.('wheel', event => {
  if (event.deltaY < 0) followBottom = false
}, {passive: true})
box.addEventListener?.('touchstart', event => {
  touchY = event.touches?.[0]?.clientY ?? null
}, {passive: true})
box.addEventListener?.('touchmove', event => {
  const next = event.touches?.[0]?.clientY
  if (touchY !== null && next != null && next > touchY + 4) followBottom = false
}, {passive: true})
box.addEventListener?.('keydown', event => {
  if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) followBottom = false
})
let authorization = '', needsLogin = false, retryAuth = null
let busy = false, historyReady = false, historyId = 0, pending = null, controller = null

function controls() {
  const blocked = !temp.checked && !historyReady
  loginForm.hidden = busy || !needsLogin
  if (!loginForm.hidden) password.focus()
  const locked = busy || !!pending
  temp.disabled = mode.disabled = locked
  compact.disabled = locked || temp.checked
  $('#compactLabel').hidden = temp.checked
  $('#compactHint').hidden = temp.checked || !compact.checked
  contact.disabled = $('#newContact').disabled = locked || !contacts.length
  $('#people').hidden = temp.checked
  $('#memories').hidden = !contactId
  $('#memories').disabled = locked || blocked
  contactInfo.hidden = !contactId
  contactInfo.disabled = locked
  $('#welcome').hidden = !!box.children.length || blocked || busy
  $('#greeting').textContent = temp.checked ? '今天想聊点什么？' : '开始一段对话'
  $('#intro').textContent = temp.checked ? '贴一段消息，或者说说你遇到的情况。' : `当前会话 · ${contactName()}`
  for (const id of ['createButton', 'saveMemory', 'saveFeedback', 'deleteFeedback', 'closeMemory', 'closeFeedback', 'closeCreate', 'closeContact', 'saveProfile']) {
    $('#' + id).disabled = locked
  }
  for (const id of ['contactName', 'memoryText', 'confirmed', 'feedbackText', 'profileName', 'profileAliases', 'profileRelation', 'profileNotes']) $('#' + id).disabled = locked
  $('#saveMemory').disabled = locked || !$('#confirmed').checked || memories.length >= 12
  input.disabled = busy || !!pending
  $('#send').disabled = input.disabled || blocked
  $('#send').hidden = !!controller
  stopButton.hidden = !controller
  reload.hidden = busy || !blocked
  retry.hidden = busy || !pending || blocked
  retry.textContent = pending?.saveOnly ? '重试保存' : '重试发送'
  discard.hidden = busy || !pending || blocked
  discard.textContent = pending?.saveOnly ? '放弃保存，修改原问题' : '修改原问题'
  reload.textContent = pending ? '重新加载历史并恢复原问题' : '重新加载历史'
}

function bubble(text, cls = '') {
  const p = document.createElement('p')
  p.className = cls
  p.textContent = text
  return p
}

function failure(status, detail) {
  const message = status === 401 ? '登录失败，请使用账号 her 和启动时设置的本机密码重试。'
    : typeof detail === 'string' ? detail : `请求失败（${status}）`
  return Object.assign(new Error(message), {status})
}

function handleAuthError(error, resume) {
  if (error.status === 401) {
    authorization = ''
    needsLogin = true
    retryAuth = resume
  }
}

async function request(url, data, signal, method = data ? 'POST' : 'GET') {
  const headers = {}
  if (authorization) headers.Authorization = authorization
  const options = {cache: 'no-store', redirect: 'error', signal, headers, method}
  if (data) {
    headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(data)
  }
  const response = await fetch(url, options)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw failure(response.status, body?.detail)
  }
  return response
}

async function loadHistory() {
  if (busy) return
  needsLogin = false
  password.value = ''
  const restore = !!pending
  if (restore) input.value = pending.data.text
  pending = null
  historyReady = false
  historyId = 0
  box.replaceChildren()
  statusEl.textContent = ''
  closePanels()
  retryAuth = null
  $('#hint').open = false
  $('#privacy').textContent = temp.checked ? '仅发送本次问题给模型，不读取历史或记忆，不在本机保存。' : '对话保存在本机。切换会话会清空草稿。'
  $('#policy').textContent = temp.checked
    ? '每次只发送当前问题给模型服务。切换会话或刷新页面会清空临时消息和草稿。取消勾选可选择联系人并保存对话。'
    : '本机数据库未加密，显示最近 50 轮。默认发送给模型的历史最多最近 6 轮，问答及本次问题合计不超过 48,000 字符。默认发送当前联系人的全部记忆。精简上下文仅使用最近最多 3 轮完整问答，按关键词优先选择最多 4 条已确认记忆，可能遗漏细节。持久对话中粘贴的聊天记录会自动归档到当前联系人；临时提问不归档。历史原文不变，反馈仅保存在本机。未分组不使用记忆或反馈。'
  if (temp.checked) return controls()
  busy = true
  controls()
  statusEl.textContent = '正在加载历史…'
  try {
    if (!contacts.length) {
      const list = await (await request('/api/contacts')).json()
      if (!Array.isArray(list) || !list.every(validContact) || !list.some(c => c.id === 0)) throw Error('联系人列表异常')
      contacts = list
      renderContacts()
    }
    const rows = await (await request(`/api/history?contact_id=${contactId}`)).json()
    if (!Array.isArray(rows)) throw Error('历史格式异常')
    const fragment = document.createDocumentFragment()
    let last = 0
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || row.id <= last || typeof row.question !== 'string' || typeof row.answer !== 'string') {
        throw Error('历史格式异常')
      }
      fragment.append(bubble(row.question, 'q'), bubble(row.answer))
      if (row.stale === true) fragment.append(element('small', '此回答依赖的原始聊天记录已修改或删除，不再作为后续分析依据。', 'meta'))
      if (contactId) fragment.append(feedbackButton(row.id, row.feedback))
      last = row.id
    }
    box.replaceChildren(fragment)
    followBottom = true
    pinBottom()
    historyId = last
    historyReady = true
    statusEl.textContent = ''
  } catch (error) {
    handleAuthError(error, loadHistory)
    statusEl.textContent = `历史加载失败，已暂停发送。${error.message}`
  } finally {
    busy = false
    controls()
    if (restore && !needsLogin) input.focus()
  }
}

async function stream(turn, signal) {
  const response = await request('/api/chat/stream', turn.data, signal)
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', {fatal: true})
  let buffer = '', first = true, final = null
  let queued = '', paint = null
  // Show the first text immediately. Later bursts share one layout per animation frame.
  function flush() {
    paint = null
    if (!queued) return
    if (first) turn.answer.textContent = ''
    first = false
    turn.answer.append(queued)
    queued = ''
    if (followBottom) pinBottom()
  }
  try {
    while (true) {
      const {value, done} = await reader.read()
      signal.throwIfAborted()
      const lines = (buffer + decoder.decode(value, {stream: !done})).split('\n')
      buffer = done ? '' : lines.pop()
      let delta = ''
      for (const line of lines) {
        if (!line.trim()) continue
        const frame = JSON.parse(line)
        if (typeof frame.error === 'string') throw failure(frame.status, frame.error)
        if (typeof frame.answer === 'string') {
          final = frame
          continue
        }
        if (typeof frame.delta !== 'string') throw Error('响应格式异常')
        delta += frame.delta
      }
      if (delta) {
        queued += delta
        if (first) flush()
        else if (paint === null) paint = requestAnimationFrame(flush)
      }
      if (done) {
        if (final) return final
        throw Error('连接中断，未收到完整回答。')
      }
    }
  } finally {
    if (paint !== null) cancelAnimationFrame(paint)
    if (!final) {
      flush()
      reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}

async function send() {
  if (busy || (!temp.checked && !historyReady)) return
  if (!pending) {
    const text = input.value.trim()
    if (!text) return
    const data = {text, temporary: temp.checked, request_id: crypto.randomUUID(), history_id: historyId,
      contact_id: contactId, mode: mode.value}
    if (!temp.checked && compact.checked) data.compact = true
    const preview = text.length > 4000 ? `${text.slice(0, 4000)}\n…（共 ${text.length} 字符，后台自动归档分析）` : text
    pending = {data, question: bubble(preview, 'q'), answer: bubble(''), saveOnly: false}
    box.append(pending.question, pending.answer)
    followBottom = true
    pinBottom()
    input.value = ''
  }
  needsLogin = false
  password.value = ''
  retryAuth = null
  const turn = pending
  busy = true
  controller = turn.saveOnly ? null : new AbortController()
  controls()
  statusEl.textContent = turn.saveOnly ? '正在保存…' : '正在生成…'
  try {
    const result = turn.saveOnly
      ? await (await request('/api/chat/save', {request_id: turn.data.request_id, contact_id: turn.data.contact_id})).json()
      : await stream(turn, controller.signal)
    controller?.signal.throwIfAborted()
    if (typeof result.answer !== 'string') throw Error('响应格式异常')
    turn.answer.textContent = result.answer
    if (result.model) turn.model = result.model
    if (result.attempts) turn.attempts = result.attempts
    if (followBottom) pinBottom()
    if (!turn.data.temporary) {
      turn.saveOnly = true
      if (result.saved !== true || !Number.isSafeInteger(result.id) || result.id <= historyId) {
        throw failure(result.status ?? 503, result.detail ?? '未能确认保存。')
      }
      historyId = result.id
    }
    if (turn.model) {
      const attempts = Number.isInteger(turn.attempts) ? ` · 尝试 ${turn.attempts} 次` : ''
      box.append(element('div', turn.model + attempts, 'meta'))
    }
    if (contactId) box.append(feedbackButton(result.id, null))
    if (followBottom) pinBottom()
    pending = null
    statusEl.textContent = ''
  } catch (error) {
    handleAuthError(error, send)
    if (!turn.data.temporary && (error.status === 409 || (turn.saveOnly && [404, 410].includes(error.status)))) {
      historyReady = false
      const reason = error.status === 409 ? '历史已变更或请求冲突。' : '待保存的回答已失效。'
      statusEl.textContent = reason + '请先复制需要保留的内容，再重新加载历史。'
    } else if (turn.saveOnly) {
      statusEl.textContent = `回答尚未确认保存。${error.message} 请先复制回答。服务进程仅暂存最近 8 条，最长 30 分钟。`
    } else {
      statusEl.textContent = controller.signal.aborted ? '已停止生成。' : `未完成。${error.message}`
    }
  } finally {
    controller = null
    busy = false
    controls()
    if (!pending) input.focus()
  }
}

compact.onchange = controls
reload.onclick = loadHistory
temp.onchange = () => switchTo(0, temp.checked)
contact.onchange = () => switchTo(Number(contact.value), false)
loginForm.onsubmit = event => {
  event.preventDefault()
  if (busy || !needsLogin || !password.value) return
  const bytes = new TextEncoder().encode('her:' + password.value)
  password.value = ''
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  authorization = 'Basic ' + btoa(binary)
  return retryAuth()
}
$('#compose').onsubmit = event => {
  event.preventDefault()
  if (!pending) return send()
}
retry.onclick = () => { if (pending) return send() }
stopButton.onclick = () => controller?.abort()
discard.onclick = () => {
  if (busy || !pending) return
  if (!pending.data.temporary) return loadHistory()
  input.value = pending.data.text
  needsLogin = false
  password.value = ''
  pending.question.remove()
  pending.answer.remove()
  pending = null
  statusEl.textContent = ''
  controls()
  input.focus()
}

function element(tag, text, cls = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

function validContact(c) {
  return Number.isSafeInteger(c?.id) && c.id >= 0 && typeof c.name === 'string'
}
function contactName() { return contacts.find(c => c.id === contactId)?.name ?? '未分组' }
function renderContacts() {
  contact.replaceChildren(...contacts.map(c => {
    const option = element('option', c.name)
    option.value = String(c.id)
    return option
  }))
  contact.value = String(contactId)
}

// A switch is allowed only between requests. Never carry a draft or a retry into another conversation.
let temporary = true
function switchTo(id, useTemporary) {
  if (busy || pending || !Number.isSafeInteger(id) || (id && !contacts.some(c => c.id === id))) {
    contact.value = String(contactId)
    temp.checked = temporary
    return
  }
  compact.checked = false
  temporary = temp.checked = useTemporary
  contactId = useTemporary ? 0 : id
  if (useTemporary) contacts = []
  renderContacts()
  input.value = ''
  return loadHistory()
}
function closePanels() {
  for (const id of ['createContact', 'memoryPanel', 'feedbackPanel', 'contactPanel']) $('#' + id).hidden = true
  for (const id of ['contactName', 'memoryText', 'feedbackText', 'profileName', 'profileAliases', 'profileRelation', 'profileNotes']) $('#' + id).value = ''
  $('#confirmed').checked = false
  $('#memoryTitle').textContent = $('#feedbackTitle').textContent = ''
  $('#contactTitle').textContent = ''
  $('#memoryList').replaceChildren()
  $('#sourceList').replaceChildren()
  $('#sourceView').textContent = ''
  $('#sourceView').hidden = true
  feedback = null
  memories = []
  activeContact = null
}
function splitAliases(value) {
  return [...new Set(value.split(/[，,、\n;；]+/).map(item => item.trim()).filter(Boolean))]
}
async function loadContactPanel() {
  const bundle = await (await request(`/api/contacts/${contactId}/bundle`)).json()
  if (!bundle || !validContact(bundle.contact) || bundle.contact.id !== contactId || !Array.isArray(bundle.sources)) {
    throw Error('联系人资料格式异常')
  }
  activeContact = bundle.contact
  $('#contactTitle').textContent = `${bundle.contact.name} · 资料与聊天记录`
  $('#profileName').value = bundle.contact.name
  $('#profileAliases').value = Array.isArray(bundle.contact.aliases) ? bundle.contact.aliases.join('、') : ''
  $('#profileRelation').value = typeof bundle.contact.relation === 'string' ? bundle.contact.relation : ''
  $('#profileNotes').value = typeof bundle.contact.notes === 'string' ? bundle.contact.notes : ''
  renderSources(bundle.sources)
}
function renderSources(sources) {
  const list = $('#sourceList')
  list.replaceChildren()
  if (!sources.length) {
    list.append(element('small', '暂无自动归档的聊天记录。'))
    return
  }
  for (const source of sources) {
    if (!Number.isSafeInteger(source?.id) || typeof source.title !== 'string' ||
        !Number.isSafeInteger(source.message_count)) throw Error('聊天记录格式异常')
    const row = element('div', '')
    const actions = element('span', '')
    const view = element('button', '查看', 'minor')
    view.type = 'button'
    view.onclick = () => viewSource(source.id)
    const remove = element('button', '删除', 'minor')
    remove.type = 'button'
    remove.onclick = () => deleteSource(source.id)
    actions.append(view, remove)
    row.append(element('span', `${source.title || '未命名聊天记录'} · ${source.message_count} 条`), actions)
    list.append(row)
  }
}
function viewSource(id) {
  if (busy || pending) return
  return action(async () => {
    const detail = await (await request(`/api/contacts/${contactId}/sources/${id}`)).json()
    if (!Number.isSafeInteger(detail?.id) || typeof detail.raw_text !== 'string') throw Error('聊天记录格式异常')
    const view = $('#sourceView')
    view.textContent = detail.raw_text
    view.hidden = false
  })
}
function deleteSource(id) {
  if (busy || pending || !confirm('删除这条原始聊天记录？历史记录保留，但依赖它的回答不再用于后续模型上下文。')) return
  return action(async () => {
    await request(`/api/contacts/${contactId}/sources/${id}`, null, undefined, 'DELETE')
    $('#sourceView').hidden = true
    $('#sourceView').textContent = ''
    await loadContactPanel()
    return '聊天记录已删除。'
  })
}

// Serialize contact actions with chat requests, including authentication retries.
async function action(run) {
  if (busy || pending || temporary) return
  busy = true
  needsLogin = false
  retryAuth = null
  password.value = ''
  controls()
  statusEl.textContent = '正在处理…'
  let created
  try {
    const outcome = await run()
    if (typeof outcome === 'string') statusEl.textContent = outcome
    else {
      created = outcome
      statusEl.textContent = ''
    }
  } catch (error) {
    handleAuthError(error, () => action(run))
    statusEl.textContent = error.message
  } finally {
    busy = false
    controls()
  }
  if (created) return switchTo(created.id, false)
}
function showPanel(id) {
  if (busy || pending || temporary) return false
  closePanels()
  needsLogin = false
  retryAuth = null
  password.value = ''
  statusEl.textContent = ''
  if (id) $('#' + id).hidden = false
  controls()
  return true
}
$('#closeCreate').onclick = $('#closeMemory').onclick = $('#closeFeedback').onclick = $('#closeContact').onclick = () => showPanel()
$('#newContact').onclick = () => {
  if (showPanel('createContact')) $('#contactName').focus()
}
$('#contactInfo').onclick = () => {
  if (!contactId || !historyReady || !showPanel('contactPanel')) return
  return action(loadContactPanel)
}
$('#profileForm').onsubmit = event => {
  event.preventDefault()
  if (!contactId || busy || pending || contactPanel.hidden) return
  const name = $('#profileName').value.trim()
  const aliases = splitAliases($('#profileAliases').value)
  const relation = $('#profileRelation').value.trim()
  const notes = $('#profileNotes').value.trim()
  if (!name || name.length > 40) return statusEl.textContent = '联系人昵称为 1 至 40 字。'
  if (aliases.length > 20 || aliases.some(item => item.length > 40)) return statusEl.textContent = '最多 20 个别名，每个不超过 40 字。'
  if (relation.length > 80 || notes.length > 2000) return statusEl.textContent = '关系最多 80 字，背景资料最多 2,000 字。'
  const body = {name, aliases, relation, notes}
  if (Number.isSafeInteger(activeContact?.revision)) body.revision = activeContact.revision
  const owner = contactId
  return action(async () => {
    const updated = await (await request(`/api/contacts/${owner}`, body, undefined, 'PATCH')).json()
    if (!validContact(updated) || !Number.isSafeInteger(updated.revision)) throw Error('联系人资料异常')
    contacts = contacts.map(c => c.id === updated.id ? updated : c)
    if (owner === contactId) {
      activeContact = updated
      renderContacts()
      await loadContactPanel()
    }
    return '联系人资料已保存。'
  })
}
$('#createContact').onsubmit = event => {
  event.preventDefault()
  const name = $('#contactName').value.trim()
  if (!name || name.length > 40) return statusEl.textContent = '请输入 1 至 40 字的唯一昵称。'
  return action(async () => {
    const created = await (await request('/api/contacts', {name})).json()
    if (!validContact(created) || !created.id) throw Error('联系人数据异常')
    contacts.push(created)
    return created
  })
}

function memoryUrl() { return `/api/contacts/${contactId}/memories` }
function renderMemories() {
  $('#memoryTitle').textContent = `${contactName()} · 记忆 ${memories.length}/12`
  const list = $('#memoryList')
  list.replaceChildren()
  if (!memories.length) list.append(element('small', '暂无记忆。仅保存经你确认的内容。'))
  for (const item of memories) {
    const row = element('div', '')
    const remove = element('button', '删除', 'minor')
    remove.onclick = () => {
      if (busy || pending || !memories.includes(item) || !confirm('确定删除这条记忆吗？')) return
      return action(async () => {
        await request(`${memoryUrl()}/${item.id}`, null, undefined, 'DELETE')
        memories = memories.filter(m => m !== item)
        renderMemories()
      })
    }
    row.append(element('span', item.text), remove)
    list.append(row)
  }
}
$('#memories').onclick = () => {
  if (!contactId || !historyReady || !showPanel()) return
  return action(async () => {
    const rows = await (await request(memoryUrl())).json()
    if (!Array.isArray(rows) || !rows.every(m => Number.isSafeInteger(m?.id) && typeof m.text === 'string')) throw Error('记忆数据异常')
    memories = rows
    renderMemories()
    $('#memoryPanel').hidden = false
  })
}
function editedPanel() {
  // A previous 401 must never submit a version the user has since changed.
  if (!pending && needsLogin) {
    retryAuth = null
    needsLogin = false
    password.value = ''
    statusEl.textContent = ''
  }
  controls()
}
$('#contactName').oninput = $('#feedbackText').oninput = $('#confirmed').onchange = editedPanel
$('#memoryText').oninput = () => {
  $('#confirmed').checked = false
  editedPanel()
}
$('#remember').onsubmit = event => {
  event.preventDefault()
  if (!contactId || $('#memoryPanel').hidden || !$('#confirmed').checked || memories.length >= 12) return
  const text = $('#memoryText').value.trim()
  if (!text || text.length > 500) return statusEl.textContent = '记忆需为 1 至 500 字。'
  return action(async () => {
    const saved = await (await request(memoryUrl(), {text, confirmed:true})).json()
    if (!Number.isSafeInteger(saved?.id)) throw Error('请重新打开记忆列表以确认保存结果。')
    $('#memoryText').value = ''
    $('#confirmed').checked = false
    memories.push({id:saved.id, text})
    renderMemories()
  })
}

function feedbackButton(id, value) {
  const owner = contactId
  const button = element('button', '', 'minor')
  function update(text) {
    value = text
    button.textContent = text ? '查看 / 修改反馈' : '添加反馈'
  }
  update(value)
  button.onclick = () => {
    if (!owner || owner !== contactId || !showPanel('feedbackPanel')) return
    feedback = {id, update}
    $('#feedbackTitle').textContent = `${contactName()} · 回答反馈（仅保存到本机）`
    $('#feedbackText').value = value || ''
    $('#deleteFeedback').hidden = !value
    $('#feedbackText').focus()
  }
  return button
}
function writeFeedback(remove) {
  if (!contactId || !feedback || busy || pending) return
  const text = $('#feedbackText').value.trim()
  if (!remove && (!text || text.length > 1000)) return statusEl.textContent = '反馈需为 1 至 1,000 字。'
  if (remove && !confirm('确定删除这条反馈吗？')) return
  return action(async () => {
    await request(`/api/contacts/${contactId}/feedback/${feedback.id}`, remove ? null : {text}, undefined, remove ? 'DELETE' : 'PUT')
    feedback.update(remove ? null : text)
    closePanels()
  })
}
$('#feedbackPanel').onsubmit = event => { event.preventDefault(); return writeFeedback(false) }
$('#deleteFeedback').onclick = () => writeFeedback(true)

for (const [id, template] of [['reply', '帮我想想怎么回复这条消息：\n'], ['rewrite', '请把这句话改得更自然一些：\n'], ['analyze', '帮我梳理这段话可能的意思：\n']]) {
  $('#' + id).onclick = () => {
    if (busy || pending) return
    if (template.length + input.value.length <= input.maxLength) input.value = template + input.value
    input.focus()
  }
}
input.onkeydown = event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault()
    $('#compose').requestSubmit()
  }
}
compact.checked = false
temp.checked = true
loadHistory()
