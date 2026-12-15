'use strict'

const $ = (id) => document.getElementById(id)

const app = $('app')
const menuBtn = $('menuBtn')
const crumbs = $('crumbs')
const crumbProject = $('crumbProject')
const sessionTitleEl = $('sessionTitle')
const stats = $('stats')
const statsTools = $('statsTools')
const statsMsgs = $('statsMsgs')
const statusPill = $('statusPill')
const statusText = $('statusText')

const homeView = $('homeView')
const sessionView = $('sessionView')
const sessionsView = $('sessionsView')

const homeComposerSlot = $('homeComposerSlot')
const sessionComposerSlot = $('sessionComposerSlot')
const composer = $('composer')
const promptBox = $('prompt')
const plusBtn = $('plusBtn')
const sendButton = $('send')
const stopButton = $('stop')

const projectBtn = $('projectBtn')
const projectMenu = $('projectMenu')
const projectNameEl = $('projectName')
const projectPathEl = $('projectPath')
const menuProjectName = $('menuProjectName')
const menuPathBtn = $('menuPath')
const menuPathText = $('menuPathText')
const editProjectBtn = $('editProject')
const projectDialog = $('projectDialog')
const projectForm = $('projectForm')
const folderInput = $('folderInput')
const projectCancel = $('projectCancel')

const chatScroll = $('chatScroll')
const messages = $('messages')
const emptySession = $('emptySession')

const sessionSearch = $('sessionSearch')
const sessionList = $('sessionList')
const emptySearch = $('emptySearch')
const newSessionBtn = $('newSessionBtn')
const sideProject = $('sideProject')
const sideProjectName = $('sideProjectName')
const addProjectBtn = $('addProjectBtn')
const sessionsNote = $('sessionsNote')
const authLines = document.querySelectorAll('.auth-line')

const FOLDER_KEY = 'buffet.folder'
const SESSIONS_NOTE_DEFAULT = sessionsNote.textContent.trim()

function zeroTools() {
  return { command: 0, read: 0, edit: 0, list: 0, search: 0, web: 0, other: 0 }
}

let folder = ''
let busy = false
let currentReply = null
let turnHadError = false
let view = 'home'
let lastMain = 'home'
let sessionTitleValue = 'New session'
let sessionHasUser = false
let messageCount = 0
let totalTools = zeroTools()
let noteTimer = null

/* ---------- Icons ---------- */

const ICONS = {
  terminal: '<path d="M3 4.5 6.5 8 3 11.5"/><path d="M8 11.5h5"/>',
  file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  edit: '<path d="M3 13l.7-3 6.6-6.6 2.3 2.3L6 12.3z"/><path d="m9.6 4.4 2.3 2.3"/>',
  search: '<circle cx="7" cy="7" r="3.8"/><path d="m10 10 3.2 3.2"/>',
  globe:
    '<circle cx="8" cy="8" r="5.5"/><path d="M2.7 8h10.6"/><path d="M8 2.5c1.8 1.6 1.8 9.4 0 11"/><path d="M8 2.5c-1.8 1.6-1.8 9.4 0 11"/>',
  chevron: '<path d="m5 6.5 3 3 3-3"/>',
  tool: '<path d="M4 5.5h8v6H4z"/><path d="M6.5 8h3"/>',
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('ico')
  svg.innerHTML = ICONS[name] || ICONS.tool
  return svg
}

/* ---------- Folder / project ---------- */

function folderName(path) {
  const parts = String(path).split(/[\\/]+/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : path
}

function setFolder(path) {
  folder = String(path || '').trim()
  const name = folder ? folderName(folder) : 'Project'
  projectNameEl.textContent = name
  projectNameEl.title = folder
  projectPathEl.textContent = folder
  projectPathEl.title = folder
  crumbProject.textContent = name
  sideProjectName.textContent = name
  sideProjectName.title = folder
  menuProjectName.textContent = name
  menuPathText.textContent = folder
  menuPathBtn.title = folder
  folderInput.value = folder
  renderSessionList()
  document.title = sessionTitleValue === 'New session' ? 'Buffet' : `${sessionTitleValue} — Buffet`
}

function openProjectMenu() {
  projectMenu.hidden = false
  projectBtn.setAttribute('aria-expanded', 'true')
}

function closeProjectMenu() {
  if (projectMenu.hidden) return
  projectMenu.hidden = true
  projectBtn.setAttribute('aria-expanded', 'false')
}

function openProjectDialog() {
  closeProjectMenu()
  folderInput.value = folder
  projectDialog.hidden = false
  folderInput.focus()
  folderInput.select()
}

function closeProjectDialog() {
  projectDialog.hidden = true
}

/* ---------- Status pill and signed-out line ---------- */

const STATE_LABEL = {
  idle: 'Ready',
  'signing in': 'Signing in',
  'waiting for a free slot': 'Waiting for a free slot',
  working: 'Working',
  'signed out': 'Signed out',
  error: 'Error',
}

function setStatus(state, detail) {
  statusPill.dataset.state = state
  statusText.textContent = STATE_LABEL[state] || state
  statusPill.title = detail || ''
}

function setAuth(detail) {
  for (const el of authLines) {
    el.textContent = detail || ''
    el.hidden = !detail
  }
}

function setBusy(value) {
  busy = value
  sendButton.hidden = value
  stopButton.hidden = !value
  sendButton.disabled = value
  stopButton.disabled = !value
}

/* ---------- Views ---------- */

function showView(name) {
  view = name
  app.dataset.view = name
  homeView.hidden = name !== 'home'
  sessionView.hidden = name !== 'session'
  sessionsView.hidden = name !== 'sessions'
  if (name === 'home') homeComposerSlot.append(composer)
  else if (name === 'session') sessionComposerSlot.append(composer)
  crumbs.hidden = name !== 'session'
  stats.hidden = name !== 'session'
  menuBtn.classList.toggle('active', name === 'sessions')
  menuBtn.setAttribute('aria-expanded', String(name === 'sessions'))
  closeProjectMenu()
  if (name !== 'sessions') lastMain = name
  updateSessionUi()
  if (name === 'session') scrollToBottom()
}

function setNote(text) {
  sessionsNote.textContent = text
  clearTimeout(noteTimer)
  noteTimer = setTimeout(() => {
    sessionsNote.textContent = SESSIONS_NOTE_DEFAULT
  }, 3500)
}

/* ---------- Session header, stats, list ---------- */

function sumTools(counts) {
  let total = 0
  for (const key in counts) total += counts[key]
  return total
}

function updateSessionUi() {
  sessionTitleEl.textContent = sessionTitleValue
  const tools = sumTools(totalTools)
  statsTools.textContent = `${tools} tool${tools === 1 ? '' : 's'}`
  statsMsgs.textContent = ` · ${messageCount} message${messageCount === 1 ? '' : 's'}`
  emptySession.hidden = messages.children.length > 0
  renderSessionList()
  document.title = sessionTitleValue === 'New session' ? 'Buffet' : `${sessionTitleValue} — Buffet`
}

function renderSessionList() {
  sessionList.textContent = ''
  const projectName = folder ? folderName(folder) : 'Project'
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'session-item'
  item.dataset.search = `${sessionTitleValue} ${projectName}`.toLowerCase()

  const dot = document.createElement('span')
  dot.className = 'session-dot'
  dot.setAttribute('aria-hidden', 'true')

  const glyph = document.createElement('span')
  glyph.className = 'proj-glyph'
  glyph.setAttribute('aria-hidden', 'true')
  glyph.textContent = 'b'

  const title = document.createElement('span')
  title.className = 'session-item-title'
  title.textContent = sessionTitleValue

  const sub = document.createElement('span')
  sub.className = 'session-item-sub'
  sub.textContent = projectName

  item.append(dot, glyph, title, sub)
  item.addEventListener('click', () => showView('session'))
  sessionList.append(item)
  filterSessions()
}

function filterSessions() {
  const q = sessionSearch.value.trim().toLowerCase()
  let visible = 0
  for (const item of sessionList.querySelectorAll('.session-item')) {
    const match = !q || item.dataset.search.includes(q)
    item.hidden = !match
    if (match) visible += 1
  }
  emptySearch.hidden = visible > 0
}

function clearSession() {
  if (busy) return
  messages.textContent = ''
  currentReply = null
  sessionHasUser = false
  sessionTitleValue = 'New session'
  messageCount = 0
  totalTools = zeroTools()
  turnHadError = false
  updateSessionUi()
}

/* ---------- Scrolling ---------- */

function scrollToBottom() {
  chatScroll.scrollTop = chatScroll.scrollHeight
}

/* ---------- Text rendering (fenced code, inline code, bold) ---------- */

function appendInline(host, text) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
  for (const part of parts) {
    if (!part) continue
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      const strong = document.createElement('strong')
      strong.textContent = part.slice(2, -2)
      host.append(strong)
    } else if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      const code = document.createElement('code')
      code.textContent = part.slice(1, -1)
      host.append(code)
    } else {
      host.append(document.createTextNode(part))
    }
  }
}

function renderText(host, raw) {
  host.textContent = ''
  const lines = raw.split('\n')
  let inCode = false
  let codeLang = ''
  let codeLines = []
  let textLines = []

  const flushText = () => {
    if (!textLines.length) return
    const joined = textLines.join('\n').replace(/^\n+|\n+$/g, '')
    textLines = []
    if (!joined.trim()) return
    const block = document.createElement('div')
    block.className = 'text-block'
    appendInline(block, joined)
    host.append(block)
  }

  const flushCode = () => {
    const wrap = document.createElement('div')
    wrap.className = 'code-block'
    if (codeLang) {
      const lang = document.createElement('span')
      lang.className = 'code-lang'
      lang.textContent = codeLang
      wrap.append(lang)
    }
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.textContent = codeLines.join('\n')
    pre.append(code)
    wrap.append(pre)
    host.append(wrap)
    codeLines = []
    codeLang = ''
  }

  for (const line of lines) {
    const fence = line.match(/^\s*```(.*)$/)
    if (fence) {
      if (inCode) {
        flushCode()
        inCode = false
      } else {
        flushText()
        inCode = true
        codeLang = fence[1].trim().split(/\s+/)[0] || ''
      }
      continue
    }
    if (inCode) codeLines.push(line)
    else textLines.push(line)
  }

  if (inCode) flushCode()
  else flushText()
}

/* ---------- Messages ---------- */

function addUserMessage(text) {
  const box = document.createElement('div')
  box.className = 'msg user'
  box.textContent = text
  messages.append(box)
  messageCount += 1
  updateSessionUi()
  scrollToBottom()
  return box
}

function ensureReply() {
  if (currentReply) return currentReply
  const root = document.createElement('div')
  root.className = 'msg agent'

  const used = document.createElement('div')
  used.className = 'used-line'
  used.hidden = true

  const working = document.createElement('div')
  working.className = 'working-line'
  working.hidden = !busy
  const spin = document.createElement('span')
  spin.className = 'spinner'
  spin.setAttribute('aria-hidden', 'true')
  working.append(spin, document.createTextNode('Working'))

  const body = document.createElement('div')
  body.className = 'agent-body'

  root.append(used, working, body)
  messages.append(root)
  emptySession.hidden = true
  scrollToBottom()
  currentReply = {
    root,
    used,
    working,
    body,
    segments: [],
    counts: zeroTools(),
    hasContent: false,
  }
  return currentReply
}

function appendText(text) {
  if (!text) return
  const reply = ensureReply()
  let segment = reply.segments[reply.segments.length - 1]
  if (!segment || segment.type !== 'text') {
    const host = document.createElement('div')
    host.className = 'agent-text'
    reply.body.append(host)
    segment = { type: 'text', raw: '', host }
    reply.segments.push(segment)
  }
  segment.raw += text
  reply.hasContent = true
  renderText(segment.host, segment.raw)
  scrollToBottom()
}

function addLineNote(text, className) {
  const reply = ensureReply()
  const line = document.createElement('div')
  line.className = `line-note ${className}`
  line.textContent = text
  reply.body.append(line)
  reply.segments.push({ type: 'note' })
  reply.hasContent = true
  scrollToBottom()
}

/* ---------- Tool rows ---------- */

function toolKind(name) {
  const n = String(name || '').toLowerCase()
  if (/terminal|command|bash|shell|exec/.test(n)) return { label: 'Command', icon: 'terminal', key: 'command' }
  if (/read|view/.test(n)) return { label: 'Read file', icon: 'file', key: 'read' }
  if (/write|edit|replace|patch|create|delete|remove|rename|move/.test(n)) {
    return { label: 'Edit file', icon: 'edit', key: 'edit' }
  }
  if (/glob|list|dir/.test(n)) return { label: 'List files', icon: 'file', key: 'list' }
  if (/search|grep|find|query/.test(n)) return { label: 'Search', icon: 'search', key: 'search' }
  if (/web|fetch|browse|http/.test(n)) return { label: 'Web', icon: 'globe', key: 'web' }
  if (/think|plan/.test(n)) return { label: 'Think', icon: 'tool', key: 'other' }
  return { label: String(name || 'Tool'), icon: 'tool', key: 'other' }
}

function buildUsed(counts) {
  const parts = []
  if (counts.command) parts.push(`${counts.command} command${counts.command === 1 ? '' : 's'}`)
  if (counts.read) parts.push(`read ${counts.read} file${counts.read === 1 ? '' : 's'}`)
  if (counts.edit) parts.push(`edited ${counts.edit} file${counts.edit === 1 ? '' : 's'}`)
  if (counts.list) parts.push(`listed ${counts.list} folder${counts.list === 1 ? '' : 's'}`)
  if (counts.search) parts.push(`${counts.search} search${counts.search === 1 ? '' : 'es'}`)
  if (counts.web) parts.push(`${counts.web} web fetch${counts.web === 1 ? '' : 'es'}`)
  if (counts.other) parts.push(`${counts.other} other tool${counts.other === 1 ? '' : 's'}`)
  return parts.length ? `Used ${parts.join(', ')}` : ''
}

function updateUsedLine(reply) {
  const text = buildUsed(reply.counts)
  reply.used.textContent = text
  reply.used.hidden = !text
}

function addToolRow(name, detail) {
  const reply = ensureReply()
  const kind = toolKind(name)
  totalTools[kind.key] += 1
  reply.counts[kind.key] += 1
  reply.hasContent = true
  updateUsedLine(reply)

  const row = document.createElement('div')
  row.className = 'tool-row'

  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'tool-head'
  head.setAttribute('aria-expanded', 'false')
  head.append(icon(kind.icon))

  const label = document.createElement('span')
  label.className = 'tool-label'
  label.textContent = kind.label
  head.append(label)

  if (detail) {
    const info = document.createElement('span')
    info.className = 'tool-detail'
    info.textContent = detail
    info.title = detail
    head.append(info)
  }

  const chevron = icon('chevron')
  chevron.classList.add('tool-chevron')
  head.append(chevron)

  const body = document.createElement('div')
  body.className = 'tool-body'
  body.hidden = true
  body.textContent = detail ? `${name}\n${detail}` : String(name || 'No details for this call.')

  head.addEventListener('click', () => {
    const open = body.hidden
    body.hidden = !open
    head.setAttribute('aria-expanded', String(open))
  })

  row.append(head, body)
  reply.body.append(row)
  reply.segments.push({ type: 'note' })
  updateSessionUi()
  scrollToBottom()
}

/* ---------- Status from the server ---------- */

async function loadStatus() {
  try {
    const response = await fetch('/api/status')
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
    const info = await response.json()
    let saved = ''
    try {
      saved = localStorage.getItem(FOLDER_KEY) || ''
    } catch {}
    setFolder(saved || info.defaultFolder || '')
    if (info.signedIn) {
      setStatus('idle', info.tokenSource ? `Token from ${info.tokenSource}` : '')
      setAuth(null)
    } else {
      setStatus('signed out', info.detail || '')
      setAuth(info.detail || 'Signed out. This page needs a Freebuff sign-in to run chats.')
    }
  } catch {
    setStatus('error', 'The server is not answering.')
  }
}

/* ---------- SSE frames ---------- */

function handleFrame(frame) {
  let event = 'message'
  let data = ''
  for (const line of frame.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice(7)
    else if (line.startsWith('data: ')) data += line.slice(6)
  }
  if (!data) return

  let payload
  try {
    payload = JSON.parse(data)
  } catch {
    return
  }

  if (event === 'status') {
    if (payload.state === 'idle' && turnHadError) return
    setStatus(payload.state, payload.detail)
    if (payload.state === 'signed out') setAuth(payload.detail)
  } else if (event === 'text') {
    appendText(payload.text)
  } else if (event === 'tool') {
    addToolRow(payload.name, payload.detail)
  } else if (event === 'notice') {
    addLineNote(payload.message, 'notice')
  } else if (event === 'error') {
    turnHadError = true
    addLineNote(payload.message, 'error')
    setStatus('error', payload.message)
  }
}

/* ---------- Send / stop ---------- */

function autoGrow() {
  promptBox.style.height = 'auto'
  const limit = window.innerWidth <= 860 ? 132 : 168
  promptBox.style.height = `${Math.min(promptBox.scrollHeight, limit)}px`
}

function hideWorking() {
  for (const el of document.querySelectorAll('.working-line')) el.hidden = true
}

async function send() {
  if (busy) return
  const prompt = promptBox.value.trim()
  if (!prompt) return
  if (!folder) {
    setStatus('error', 'No project folder set.')
    openProjectDialog()
    return
  }

  if (view !== 'session') showView('session')
  addUserMessage(prompt)
  if (!sessionHasUser) {
    sessionHasUser = true
    const oneLine = prompt.replace(/\s+/g, ' ')
    sessionTitleValue = oneLine.length > 48 ? `${oneLine.slice(0, 47)}...` : oneLine
    updateSessionUi()
  }
  promptBox.value = ''
  autoGrow()
  currentReply = null
  turnHadError = false
  totalTools = zeroTools()
  setBusy(true)
  setStatus('working')
  ensureReply()

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, cwd: folder }),
    })

    if (response.status === 401) {
      window.location.href = '/login'
      return
    }

    if (!response.ok || !response.body) {
      let message = `Request failed (${response.status}).`
      try {
        const body = await response.json()
        if (body.error) message = body.error
      } catch {}
      turnHadError = true
      addLineNote(message, 'error')
      setStatus('error', message)
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let split
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        handleFrame(frame)
      }
    }
  } catch (error) {
    turnHadError = true
    addLineNote(String(error), 'error')
    setStatus('error', 'The connection stopped.')
  } finally {
    setBusy(false)
    hideWorking()
    if (currentReply && !currentReply.hasContent) {
      currentReply.root.remove()
      currentReply = null
    }
    const state = statusPill.dataset.state
    if (!turnHadError && (state === 'working' || state === 'waiting for a free slot' || state === 'signing in')) {
      setStatus('idle')
    }
    updateSessionUi()
  }
}

/* ---------- Events ---------- */

menuBtn.addEventListener('click', () => {
  if (view === 'sessions') showView(lastMain)
  else showView('sessions')
})

composer.addEventListener('submit', (event) => {
  event.preventDefault()
  void send()
})

promptBox.addEventListener('input', autoGrow)

promptBox.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send()
  }
})

stopButton.addEventListener('click', () => {
  stopButton.disabled = true
  void fetch('/api/stop', { method: 'POST' })
})

plusBtn.addEventListener('click', () => promptBox.focus())

projectBtn.addEventListener('click', () => {
  if (projectMenu.hidden) openProjectMenu()
  else closeProjectMenu()
})

editProjectBtn.addEventListener('click', openProjectDialog)
menuPathBtn.addEventListener('click', openProjectDialog)
addProjectBtn.addEventListener('click', openProjectDialog)
projectCancel.addEventListener('click', closeProjectDialog)

projectDialog.addEventListener('click', (event) => {
  if (event.target === projectDialog) closeProjectDialog()
})

projectForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const value = folderInput.value.trim()
  if (!value) {
    folderInput.focus()
    return
  }
  setFolder(value)
  try {
    localStorage.setItem(FOLDER_KEY, value)
  } catch {}
  closeProjectDialog()
})

document.addEventListener('click', (event) => {
  if (projectMenu.hidden) return
  if (!event.target.closest('.project-area')) closeProjectMenu()
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (!projectDialog.hidden) closeProjectDialog()
  else if (!projectMenu.hidden) closeProjectMenu()
})

newSessionBtn.addEventListener('click', () => {
  if (busy) return
  clearSession()
  showView('home')
  if (window.innerWidth > 860) promptBox.focus()
})

sideProject.addEventListener('click', () => showView('home'))

sessionSearch.addEventListener('input', filterSessions)

for (const btn of document.querySelectorAll('[data-note]')) {
  btn.addEventListener('click', () => setNote(btn.dataset.note))
}

window.addEventListener('resize', autoGrow)

showView('home')
void loadStatus()
