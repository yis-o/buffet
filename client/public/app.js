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
const modelBtn = $('modelBtn')
const modelNameEl = $('modelName')
const modelFreeEl = $('modelFree')
const modelMenu = $('modelMenu')
const modelList = $('modelList')
const modelNote = $('modelNote')
const effortBtn = $('effortBtn')
const effortNameEl = $('effortName')
const effortMenu = $('effortMenu')
const effortList = $('effortList')
const effortNote = $('effortNote')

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
const allProjectsBtn = $('allProjectsBtn')
const sideProject = $('sideProject')
const sideProjectName = $('sideProjectName')
const addProjectBtn = $('addProjectBtn')
const sessionsNote = $('sessionsNote')
const authLines = document.querySelectorAll('.auth-line')

const renameDialog = $('renameDialog')
const renameForm = $('renameForm')
const renameInput = $('renameInput')
const renameCancel = $('renameCancel')
const deleteDialog = $('deleteDialog')
const deleteText = $('deleteText')
const deleteCancel = $('deleteCancel')
const deleteConfirm = $('deleteConfirm')

const FOLDER_KEY = 'buffet.folder'
const LAST_KEY = 'buffet.lastSession'
const MODEL_KEY = 'buffet.model'
const EFFORT_KEY = 'buffet.effort'
const EFFORT_WORDS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const EFFORT_LABELS = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Balanced',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}
const DEFAULT_EFFORT = 'high'
// Rungs that need a paid plan on a limited free account.
const PAID_EFFORTS = new Set(['max', 'ultra'])
const SESSIONS_NOTE_DEFAULT = sessionsNote.textContent.trim()
const FALLBACK_MODEL = {
  id: 'deepseek/deepseek-v4-flash',
  name: 'DeepSeek V4.1 Flash',
  shortName: 'DeepSeek V4.1 Flash',
  free: true,
}

function zeroTools() {
  return { command: 0, read: 0, edit: 0, list: 0, search: 0, web: 0, other: 0 }
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

let folder = ''
let sessions = []
const sessionCache = new Map()
let currentSession = null
const streamRuns = new Map()
const sessionStatus = new Map()
const openTools = new Set()
// Turns the person opened by hand, keyed by message index. Kept in memory
// only, so an expanded turn stays expanded while the page is open.
const openTurns = new Set()
let pollTimer = null
let pollId = null
let stopping = false
let sessionFilterAll = false
let baseStatus = { state: 'idle', detail: '' }
let sendingDraft = false
let creatingSession = false
let view = 'home'
let lastMain = 'home'
let noteTimer = null
let renderTimer = null
let pendingRenameId = null
let pendingDeleteId = null
let models = []
let modelsLoaded = false
let modelSource = 'fixed'
let defaultModelId = ''
let currentModelId = readSavedModel()
let staleSavedModel = ''
let currentEffort = readSavedEffort()
let modelNoteText = 'Freebuff gives these models to your account.'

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
  dots: '<circle cx="3.2" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.8" cy="8" r="1" fill="currentColor" stroke="none"/>',
  rename: '<path d="M3 13l.7-3 6.6-6.6 2.3 2.3L6 12.3z"/><path d="m9.6 4.4 2.3 2.3"/>',
  trash: '<path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8"/>',
  check: '<path d="m3.2 8.3 3.1 3.1 6.5-7"/>',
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
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : String(path || '')
}

function projectGlyph(path) {
  const name = folderName(path) || 'project'
  return name.charAt(0).toLowerCase()
}

function persistFolder() {
  try {
    localStorage.setItem(FOLDER_KEY, folder)
  } catch {}
}

function storeLastSession(id) {
  try {
    if (id) localStorage.setItem(LAST_KEY, id)
    else localStorage.removeItem(LAST_KEY)
  } catch {}
}

function readLastSession() {
  try {
    return localStorage.getItem(LAST_KEY) || ''
  } catch {
    return ''
  }
}

/* ---------- Model chip and menu ---------- */

function readSavedModel() {
  try {
    return localStorage.getItem(MODEL_KEY) || ''
  } catch {
    return ''
  }
}

function storeModel(id) {
  try {
    if (id) localStorage.setItem(MODEL_KEY, id)
    else localStorage.removeItem(MODEL_KEY)
  } catch {}
}

/* ---------- Effort chip and menu ---------- */

function readSavedEffort() {
  try {
    const word = String(localStorage.getItem(EFFORT_KEY) || '').trim().toLowerCase()
    return EFFORT_WORDS.includes(word) ? word : DEFAULT_EFFORT
  } catch {
    return DEFAULT_EFFORT
  }
}

function storeEffort(word) {
  try {
    if (word) localStorage.setItem(EFFORT_KEY, word)
    else localStorage.removeItem(EFFORT_KEY)
  } catch {}
}

function effortLabel(word, ladder) {
  // DeepSeek V4's ladder names differ: minimal is Instant, low is Balanced.
  if (ladder && ladder.includes('minimal') && !ladder.includes('medium')) {
    if (word === 'minimal') return 'Instant'
    if (word === 'low') return 'Balanced'
  }
  return EFFORT_LABELS[word] || word
}

function validEffort(word) {
  const value = String(word || '').trim().toLowerCase()
  return EFFORT_WORDS.includes(value) ? value : ''
}

/** Levels the current model offers, ascending. A fixed level is the only row. */
function effortLadder(model) {
  const m = model || currentModel() || FALLBACK_MODEL
  const ladder = (Array.isArray(m.efforts) ? m.efforts : [])
    .map((word) => validEffort(word))
    .filter(Boolean)
  if (ladder.length) return [...new Set(ladder)]
  const fixed = validEffort(m.fixedEffort)
  return fixed ? [fixed] : [DEFAULT_EFFORT]
}

/** The free level for this model: high where offered, else its own default. */
function defaultEffortFor(model) {
  const ladder = effortLadder(model)
  if (ladder.includes(DEFAULT_EFFORT)) return DEFAULT_EFFORT
  const m = model || currentModel() || FALLBACK_MODEL
  const own = validEffort(m.defaultEffort)
  if (own && ladder.includes(own)) return own
  return ladder[0]
}

function clampEffort(word, model) {
  const wanted = validEffort(word)
  if (!wanted) return defaultEffortFor(model)
  const ladder = effortLadder(model)
  if (ladder.includes(wanted)) return wanted
  const rank = (w) => EFFORT_WORDS.indexOf(w)
  let best = ''
  for (const rung of ladder) {
    if (rank(rung) <= rank(wanted) && (!best || rank(rung) > rank(best))) best = rung
  }
  if (best) return best
  return ladder.reduce((lowest, rung) => (rank(rung) < rank(lowest) ? rung : lowest))
}

function ensureCurrentEffort() {
  currentEffort = clampEffort(currentEffort, currentModel())
  storeEffort(currentEffort)
}

function renderEffortChip() {
  const model = currentModel()
  const ladder = effortLadder(model)
  effortNameEl.textContent = effortLabel(currentEffort, ladder)
  effortBtn.title = `Effort: ${effortLabel(currentEffort, ladder)}`
  effortBtn.setAttribute('aria-label', `Effort: ${effortLabel(currentEffort, ladder)}. Choose an effort`)
}

function closeEffortMenu() {
  if (effortMenu.hidden) return
  effortMenu.hidden = true
  effortBtn.setAttribute('aria-expanded', 'false')
}

function renderEffortMenu() {
  effortList.textContent = ''
  const model = currentModel()
  const ladder = effortLadder(model)
  const freeLevel = defaultEffortFor(model)
  for (const word of ladder) {
    const button = el('button', 'model-option')
    button.type = 'button'
    button.setAttribute('role', 'menuitemradio')
    button.setAttribute('aria-checked', String(word === currentEffort))
    button.append(el('span', 'model-option-name', effortLabel(word, ladder)))
    if (word === freeLevel) button.append(el('span', 'free-tag', 'Free'))
    else if (PAID_EFFORTS.has(word)) button.append(el('span', 'free-tag', 'Paid'))
    const tick = el('span', 'model-tick')
    if (word === currentEffort) tick.append(icon('check'))
    button.append(tick)
    const choice = word
    button.addEventListener('click', () => chooseEffort(choice))
    effortList.append(button)
  }
  effortNote.textContent = 'Levels marked Free work on a free plan. Max needs a paid plan.'
}

function chooseEffort(word) {
  currentEffort = clampEffort(word, currentModel())
  storeEffort(currentEffort)
  closeEffortMenu()
  renderEffortChip()
  renderEffortMenu()
}

function openEffortMenu() {
  closeModelMenu()
  renderEffortMenu()
  effortMenu.hidden = false
  effortBtn.setAttribute('aria-expanded', 'true')
}

function findModel(id) {
  if (!id) return null
  const direct = models.find((model) => model.id === id)
  if (direct) return direct
  return (
    models.find((model) => (model.legacyIds || []).includes(id)) || null
  )
}

function preferredModel() {
  return (
    models.find((model) => model.id === defaultModelId) ||
    models.find((model) => model.id === FALLBACK_MODEL.id) ||
    models[0] ||
    null
  )
}

function currentModel() {
  const found = findModel(currentModelId)
  if (found) return found
  if (!modelsLoaded && currentModelId === FALLBACK_MODEL.id) {
    return FALLBACK_MODEL
  }
  return preferredModel() || FALLBACK_MODEL
}

function ensureCurrentModel() {
  if (!models.length) return
  const current = findModel(currentModelId)
  if (current) {
    // A compiled id from the fixed list still names this catalog row. Move to
    // the row's own id so the chip shows the right model and the send carries it.
    if (current.id !== currentModelId) {
      if (staleSavedModel === currentModelId) staleSavedModel = ''
      currentModelId = current.id
      storeModel(currentModelId)
    }
    return
  }
  if (currentModelId && !staleSavedModel) {
    // Keep the old pick in memory (and in localStorage) so the next reply can
    // tell the user it fell back to the default model.
    staleSavedModel = currentModelId
  }
  const preferred = preferredModel()
  if (preferred && preferred.id !== currentModelId) {
    currentModelId = preferred.id
    if (!staleSavedModel) storeModel(currentModelId)
  }
}

function planTag(model) {
  // Three states: Free, Paid, or nothing when it cannot be told. The server
  // sends `plan`; older replies fall back to the free flag alone.
  if (model.plan === 'free') return 'Free'
  if (model.plan === 'paid') return 'Paid'
  if (model.plan) return ''
  return model.free ? 'Free' : ''
}

function renderModelChip() {
  const model = currentModel()
  const fullName = model.name || model.shortName || 'Model'
  const shortName = model.shortName || fullName
  modelNameEl.textContent = shortName
  const tag = planTag(model)
  modelFreeEl.textContent = tag
  modelFreeEl.hidden = !tag
  modelBtn.title = `Model: ${fullName}`
  modelBtn.setAttribute('aria-label', `Model: ${fullName}. Choose a model`)
}

function closeModelMenu() {
  if (modelMenu.hidden) return
  modelMenu.hidden = true
  modelBtn.setAttribute('aria-expanded', 'false')
}

function renderModelMenu() {
  modelList.textContent = ''
  if (!models.length) {
    modelList.append(
      el('div', 'model-empty', modelsLoaded ? 'No models are available.' : 'Loading models...'),
    )
  } else {
    for (const model of models) {
      const button = el('button', 'model-option')
      button.type = 'button'
      button.setAttribute('role', 'menuitemradio')
      button.setAttribute('aria-checked', String(model.id === currentModelId))
      button.append(el('span', 'model-option-name', model.name || model.shortName))
      const tag = planTag(model)
      if (tag) button.append(el('span', 'free-tag', tag))
      const tick = el('span', 'model-tick')
      if (model.id === currentModelId) tick.append(icon('check'))
      button.append(tick)
      button.addEventListener('click', () => chooseModel(model.id))
      modelList.append(button)
    }
  }
  modelNote.textContent = modelNoteText
}

function chooseModel(id) {
  currentModelId = id
  staleSavedModel = ''
  storeModel(id)
  ensureCurrentEffort()
  closeModelMenu()
  renderModelChip()
  renderModelMenu()
  renderEffortChip()
  renderEffortMenu()
}

function openModelMenu() {
  closeEffortMenu()
  renderModelMenu()
  modelMenu.hidden = false
  modelBtn.setAttribute('aria-expanded', 'true')
  if (!modelsLoaded) void loadModels()
}

async function loadModels() {
  try {
    const response = await fetch('/api/models')
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
    if (!response.ok) throw new Error('Model list request failed.')
    const data = await response.json()
    if (!data || !Array.isArray(data.models) || data.models.length === 0) {
      throw new Error('Model list is empty.')
    }
    models = data.models.map((model) => ({
      id: String(model.id || ''),
      name: String(model.name || model.shortName || model.id || ''),
      shortName: String(model.shortName || model.name || model.id || ''),
      free: Boolean(model.free),
      plan: model.plan === 'free' || model.plan === 'paid' ? model.plan : undefined,
      legacyIds: Array.isArray(model.legacyIds)
        ? model.legacyIds.map((item) => String(item || '')).filter(Boolean)
        : [],
      efforts: Array.isArray(model.efforts)
        ? model.efforts.map((item) => validEffort(item)).filter(Boolean)
        : [],
      defaultEffort: validEffort(model.defaultEffort),
      fixedEffort: validEffort(model.fixedEffort),
    })).filter((model) => model.id)
    if (!models.length) throw new Error('Model list is empty.')
    defaultModelId =
      typeof data.defaultModel === 'string' ? data.defaultModel : ''
    modelSource = data.source === 'account' ? 'account' : 'fixed'
    modelNoteText =
      typeof data.note === 'string' && data.note
        ? data.note
        : 'Freebuff gives these models to your account.'
  } catch {
    models = [{ ...FALLBACK_MODEL }]
    defaultModelId = FALLBACK_MODEL.id
    modelSource = 'fixed'
    modelNoteText = 'Freebuff gives these models to your account.'
  }
  modelsLoaded = true
  ensureCurrentModel()
  ensureCurrentEffort()
  renderModelChip()
  renderModelMenu()
  renderEffortChip()
  renderEffortMenu()
}

function applyFolder(path, options = {}) {
  const { resetSession = true } = options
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
  persistFolder()
  if (
    resetSession &&
    currentSession &&
    currentSession.project !== folder
  ) {
    currentSession = null
    stopping = false
    stopPolling()
    if (view === 'session') showView('home')
  }
  updateSessionUi()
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

const ACTIVE_STATES = ['working', 'waiting for a free slot', 'signing in']

function applyPill(state, detail) {
  statusPill.dataset.state = state
  statusText.textContent = STATE_LABEL[state] || state
  statusPill.title = detail || ''
}

function updateStatusPill() {
  if (currentSession) {
    const info = sessionStatus.get(currentSession.id)
    if (currentSession.running) {
      const state =
        info && info.state && info.state !== 'idle' ? info.state : 'working'
      applyPill(state, info ? info.detail : '')
      return
    }
    if (info && (info.state === 'error' || info.state === 'signed out')) {
      applyPill(info.state, info.detail)
      return
    }
  }
  applyPill(baseStatus.state, baseStatus.detail)
}

function setSessionStatus(id, state, detail) {
  const prev = sessionStatus.get(id)
  if (state === 'idle' && prev && prev.state === 'error') return
  sessionStatus.set(id, { state, detail })
  if (state === 'signed out' && detail) setAuth(detail)
  if (currentSession && currentSession.id === id) updateStatusPill()
}

function setAuth(detail) {
  for (const node of authLines) {
    node.textContent = detail || ''
    node.hidden = !detail
  }
}

function syncComposer() {
  const isRunning = Boolean(currentSession && currentSession.running)
  sendButton.hidden = isRunning
  stopButton.hidden = !isRunning
  sendButton.disabled = isRunning
  stopButton.disabled = !isRunning || stopping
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
  closeModelMenu()
  closeEffortMenu()
  closeSessionMenus()
  if (name !== 'sessions') lastMain = name
  if (name === 'session') renderCurrentSession(true)
  updateSessionUi()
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
  for (const key in counts) total += counts[key] || 0
  return total
}

function sessionTitle() {
  return (currentSession && currentSession.title) || 'New session'
}

function updateSessionUi() {
  const title = sessionTitle()
  sessionTitleEl.textContent = title
  const projectPath =
    (currentSession && currentSession.project) || folder || 'Project'
  crumbProject.textContent = folderName(projectPath) || 'Project'

  const counts = zeroTools()
  let users = 0
  if (currentSession) {
    for (const message of currentSession.messages) {
      if (message.role === 'user') users += 1
      else if (message.counts) {
        for (const key in counts) {
          counts[key] += message.counts[key] || 0
        }
      }
    }
  }
  const tools = sumTools(counts)
  statsTools.textContent = `${tools} tool${tools === 1 ? '' : 's'}`
  statsMsgs.textContent = ` · ${users} message${users === 1 ? '' : 's'}`
  emptySession.hidden = Boolean(currentSession && currentSession.messages.length > 0)
  syncComposer()
  updateStatusPill()
  renderSessionList()
  document.title =
    title === 'New session' ? 'Buffet' : `${title} — Buffet`
}

function dayLabel(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  if (sameDay(date, now)) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(date, yesterday)) return 'Yesterday'
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function sortSessions() {
  sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

function summaryFromSession(session, runningOverride) {
  return {
    id: session.id,
    title: session.title,
    project: session.project,
    updatedAt: session.updatedAt,
    running:
      runningOverride !== undefined
        ? runningOverride
        : Boolean(session.running),
  }
}

function upsertSummary(session, options = {}) {
  const { rerender = true } = options
  const summary = summaryFromSession(session)
  const index = sessions.findIndex((item) => item.id === session.id)
  if (index === -1) sessions.push(summary)
  else sessions[index] = { ...sessions[index], ...summary }
  sortSessions()
  if (view === 'sessions' && rerender) renderSessionList()
}

function removeSummary(id) {
  sessions = sessions.filter((item) => item.id !== id)
  if (view === 'sessions') renderSessionList()
}

function closeSessionMenus() {
  for (const menu of document.querySelectorAll('.session-menu')) {
    if (menu.hidden) continue
    menu.hidden = true
    const row = menu.closest('.session-row')
    const button = row && row.querySelector('.session-more')
    if (button) button.setAttribute('aria-expanded', 'false')
  }
}

function menuButton(className, label, iconName, text) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.setAttribute('role', 'menuitem')
  button.append(icon(iconName), el('span', '', label))
  return button
}

function renderSessionList() {
  sessionList.textContent = ''
  const query = sessionSearch.value.trim().toLowerCase()
  const groups = new Map()

  for (const session of sessions) {
    if (!sessionFilterAll && folder && session.project !== folder) continue
    const name = folderName(session.project) || 'Project'
    const haystack = `${session.title} ${name} ${session.project}`.toLowerCase()
    if (query && !haystack.includes(query)) continue
    let group = groups.get(session.project)
    if (!group) {
      group = { project: session.project, name, sessions: [] }
      groups.set(session.project, group)
    }
    group.sessions.push(session)
  }

  const ordered = [...groups.values()]
  for (const group of ordered) {
    group.sessions.sort((a, b) =>
      String(b.updatedAt).localeCompare(String(a.updatedAt)),
    )
  }
  ordered.sort((a, b) =>
    String(b.sessions[0]?.updatedAt || '').localeCompare(
      String(a.sessions[0]?.updatedAt || ''),
    ),
  )

  for (const group of ordered) {
    const wrap = el('div', 'project-group')
    const head = el('div', 'project-group-head')
    const glyph = el('span', 'proj-glyph', projectGlyph(group.project))
    glyph.setAttribute('aria-hidden', 'true')
    const name = el('span', 'group-name', group.name)
    const pathEl = el('span', 'group-path', group.project)
    pathEl.title = group.project
    head.append(glyph, name, pathEl)
    wrap.append(head)

    const list = el('div', 'session-list')
    for (const session of group.sessions) {
      const row = el('div', 'session-row')
      row.dataset.id = session.id

      const item = el('button', 'session-item')
      item.type = 'button'
      const dot = el('span', 'session-dot')
      dot.setAttribute('aria-hidden', 'true')
      const title = el('span', 'session-item-title', session.title || 'New session')
      title.title = session.title || 'New session'
      item.append(dot, title)

      if (session.running) {
        const working = el('span', 'session-working')
        const spin = el('span', 'spinner')
        spin.setAttribute('aria-hidden', 'true')
        working.append(spin, document.createTextNode('Working'))
        item.append(working)
      }
      item.append(el('span', 'session-day', dayLabel(session.updatedAt)))
      item.addEventListener('click', () => {
        closeSessionMenus()
        void openSession(session.id)
      })

      const more = el('button', 'session-more')
      more.type = 'button'
      more.setAttribute('aria-label', 'Session actions')
      more.setAttribute('aria-expanded', 'false')
      more.append(icon('dots'))

      const menu = el('div', 'session-menu')
      menu.hidden = true
      menu.setAttribute('role', 'menu')
      const renameButton = menuButton('menu-row', 'Rename', 'rename')
      const deleteButton = menuButton('menu-row danger', 'Delete', 'trash')
      renameButton.addEventListener('click', () => {
        closeSessionMenus()
        openRenameDialog(session.id, session.title)
      })
      deleteButton.addEventListener('click', () => {
        closeSessionMenus()
        openDeleteDialog(session.id, session.title)
      })
      menu.append(renameButton, deleteButton)

      more.addEventListener('click', (event) => {
        event.stopPropagation()
        const willOpen = menu.hidden
        closeSessionMenus()
        if (willOpen) {
          menu.hidden = false
          more.setAttribute('aria-expanded', 'true')
        }
      })

      row.append(item, more, menu)
      list.append(row)
    }
    wrap.append(list)
    sessionList.append(wrap)
  }

  const count = sessionList.querySelectorAll('.session-row').length
  emptySearch.hidden = count > 0
  emptySearch.textContent = query
    ? 'No sessions match.'
    : sessionFilterAll
      ? 'No sessions yet.'
      : 'No sessions in this project yet.'
  allProjectsBtn.setAttribute('aria-pressed', String(sessionFilterAll))
  allProjectsBtn.classList.toggle('active', sessionFilterAll)
}

/* ---------- Dialog helpers ---------- */

function closeRenameDialog() {
  renameDialog.hidden = true
  pendingRenameId = null
}

function openRenameDialog(id, title) {
  pendingRenameId = id
  renameInput.value = title || ''
  renameDialog.hidden = false
  renameInput.focus()
  renameInput.select()
}

function closeDeleteDialog() {
  deleteDialog.hidden = true
  pendingDeleteId = null
}

function openDeleteDialog(id, title) {
  pendingDeleteId = id
  deleteText.textContent = `Delete "${title || 'New session'}"? This removes the saved chat. It cannot be undone.`
  deleteDialog.hidden = false
  deleteConfirm.focus()
}

/* ---------- Server calls ---------- */

async function fetchSession(id) {
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`)
    if (response.status === 401) {
      window.location.href = '/login'
      return null
    }
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

async function refreshSessions() {
  try {
    const response = await fetch('/api/sessions')
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
    if (!response.ok) return
    const list = await response.json()
    if (!Array.isArray(list)) return
    sessions = list
    sortSessions()
    if (view === 'sessions') renderSessionList()
  } catch {}
}

async function createSession(project) {
  const response = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project }),
  })
  if (response.status === 401) {
    window.location.href = '/login'
    return null
  }
  if (!response.ok) {
    let message = `Request failed (${response.status}).`
    try {
      const body = await response.json()
      if (body.error) message = body.error
    } catch {}
    throw new Error(message)
  }
  return await response.json()
}

/* ---------- Scroll and text rendering ---------- */

function scrollToBottom() {
  chatScroll.scrollTop = chatScroll.scrollHeight
}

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
  const lines = String(raw || '').split('\n')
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

/* ---------- Tool rows and used line ---------- */

function toolKind(name) {
  const n = String(name || '').toLowerCase()
  if (/terminal|command|bash|shell|exec/.test(n)) {
    return { label: 'Command', icon: 'terminal', key: 'command' }
  }
  if (/read|view/.test(n)) return { label: 'Read file', icon: 'file', key: 'read' }
  if (/write|edit|replace|patch|create|delete|remove|rename|move/.test(n)) {
    return { label: 'Edit file', icon: 'edit', key: 'edit' }
  }
  if (/glob|list|dir/.test(n)) {
    return { label: 'List files', icon: 'file', key: 'list' }
  }
  if (/search|grep|find|query/.test(n)) {
    return { label: 'Search', icon: 'search', key: 'search' }
  }
  if (/web|fetch|browse|http/.test(n)) {
    return { label: 'Web', icon: 'globe', key: 'web' }
  }
  if (/think|plan/.test(n)) return { label: 'Think', icon: 'tool', key: 'other' }
  return { label: String(name || 'Tool'), icon: 'tool', key: 'other' }
}

function turnSummary(message, runningNow) {
  const segs = Array.isArray(message.segments) ? message.segments : []
  const counts = zeroTools()
  let thought = false
  for (const seg of segs) {
    if (seg.type === 'thinking') thought = true
    else if (seg.type === 'tool') counts[toolKind(seg.name).key] += 1
  }
  if (runningNow) {
    const last = segs[segs.length - 1]
    if (last && last.type === 'thinking') return 'Thinking…'
    if (last && last.type === 'tool') return 'Using a tool…'
    return 'Working…'
  }
  const parts = []
  if (thought) parts.push('Thought')
  if (counts.command) parts.push(`${counts.command} command${counts.command === 1 ? '' : 's'}`)
  if (counts.read) parts.push(`read ${counts.read} file${counts.read === 1 ? '' : 's'}`)
  if (counts.edit) parts.push(`edited ${counts.edit} file${counts.edit === 1 ? '' : 's'}`)
  if (counts.list) parts.push(`listed ${counts.list} folder${counts.list === 1 ? '' : 's'}`)
  if (counts.search) parts.push(`${counts.search} search${counts.search === 1 ? '' : 'es'}`)
  if (counts.web) parts.push(`${counts.web} web fetch${counts.web === 1 ? '' : 'es'}`)
  if (counts.other) parts.push(`${counts.other} other tool${counts.other === 1 ? '' : 's'}`)
  return parts.join(', ') || 'Worked'
}

function buildToolItem(segment) {
  const kind = toolKind(segment.name)
  const item = el('div', 'turn-tool')
  const head = el('div', 'turn-tool-head')
  head.append(icon(kind.icon))
  const label = el('span', 'tool-label', kind.label)
  head.append(label)
  if (segment.detail) {
    const info = el('span', 'tool-detail', segment.detail)
    info.title = segment.detail
    head.append(info)
  }
  item.append(head)
  const bodyText = segment.detail
    ? `${segment.name}\n${segment.detail}`
    : String(segment.name || 'No details for this call.')
  const body = el('div', 'tool-body', bodyText)
  item.append(body)
  if (segment.result) {
    item.append(el('div', 'tool-result', segment.result))
  }
  return item
}

function buildWorkBox(message, messageIndex, runningNow) {
  const segs = Array.isArray(message.segments) ? message.segments : []
  const hasWork = segs.some((s) => s.type === 'tool' || s.type === 'thinking')
  if (!hasWork) return null
  const box = el('div', 'work-box')
  const key = String(messageIndex)
  const isOpen = openTurns.has(key)
  const head = el('button', 'work-head')
  head.type = 'button'
  head.setAttribute('aria-expanded', String(isOpen))
  const spin = el('span', 'spinner')
  spin.setAttribute('aria-hidden', 'true')
  spin.hidden = !runningNow
  const label = el('span', 'work-label', turnSummary(message, runningNow))
  label.title = label.textContent
  const chevron = icon('chevron')
  chevron.classList.add('work-chevron')
  head.append(spin, label, chevron)
  const body = el('div', 'work-body')
  body.hidden = !isOpen
  for (const seg of segs) {
    if (seg.type === 'thinking') {
      const host = el('div', 'thinking-block')
      renderText(host, seg.text)
      body.append(host)
    } else if (seg.type === 'tool') {
      body.append(buildToolItem(seg))
    }
  }
  head.addEventListener('click', () => {
    const open = body.hidden
    body.hidden = !open
    head.setAttribute('aria-expanded', String(open))
    if (open) openTurns.add(key)
    else openTurns.delete(key)
  })
  box.append(head, body)
  return box
}

/* ---------- Current session rendering ---------- */

function workingLine() {
  const working = el('div', 'working-line')
  const spin = el('span', 'spinner')
  spin.setAttribute('aria-hidden', 'true')
  working.append(spin, document.createTextNode('Working'))
  return working
}

function renderCurrentSession(forceScroll = false) {
  const nearBottom =
    forceScroll ||
    chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 90
  messages.textContent = ''

  if (!currentSession) {
    emptySession.hidden = false
    return
  }

  let shownWorking = false
  const list = currentSession.messages || []
  list.forEach((message, messageIndex) => {
    if (message.role === 'user') {
      messages.append(el('div', 'msg user', message.text))
      return
    }

    const root = el('div', 'msg agent')
    const isLast = messageIndex === list.length - 1
    const runningNow = Boolean(currentSession.running && isLast)
    if (runningNow) shownWorking = true

    const body = el('div', 'agent-body')
    const segments = Array.isArray(message.segments) ? message.segments : []
    const workBox = buildWorkBox(message, messageIndex, runningNow)
    let insertedWork = false
    segments.forEach((segment) => {
      if (segment.type === 'text') {
        if (workBox && !insertedWork) {
          body.append(workBox)
          insertedWork = true
        }
        const host = el('div', 'agent-text')
        renderText(host, segment.text)
        body.append(host)
      } else if (segment.type === 'tool' || segment.type === 'thinking') {
        // Shown inside the work box, in order.
      } else if (segment.type === 'note') {
        const cls = segment.kind === 'error' ? 'line-note error' : 'line-note'
        body.append(el('div', cls, segment.text))
      }
    })
    if (workBox && !insertedWork) body.append(workBox)

    root.append(body)
    messages.append(root)
  })

  if (currentSession.running && !shownWorking) {
    const root = el('div', 'msg agent')
    root.append(workingLine())
    messages.append(root)
  }

  emptySession.hidden = list.length > 0
  if (nearBottom) scrollToBottom()
}

function scheduleRender() {
  if (renderTimer) return
  renderTimer = setTimeout(() => {
    renderTimer = null
    if (view === 'session') renderCurrentSession(false)
  }, 50)
}

/* ---------- Model updates from stream events ---------- */

function modelSession(id) {
  let session = sessionCache.get(id)
  if (!session && currentSession && currentSession.id === id) {
    session = currentSession
    sessionCache.set(id, session)
  }
  return session
}

function ensureAgent(session) {
  let last = session.messages[session.messages.length - 1]
  if (!last || last.role !== 'agent') {
    last = {
      role: 'agent',
      at: new Date().toISOString(),
      segments: [],
      counts: zeroTools(),
    }
    session.messages.push(last)
  }
  if (!last.counts) last.counts = zeroTools()
  if (!Array.isArray(last.segments)) last.segments = []
  return last
}

function appendModelText(session, text) {
  if (!text) return
  const agent = ensureAgent(session)
  const last = agent.segments[agent.segments.length - 1]
  if (last && last.type === 'text') last.text += text
  else agent.segments.push({ type: 'text', text })
  session.updatedAt = new Date().toISOString()
}

function appendModelThinking(session, text) {
  if (!text) return
  const agent = ensureAgent(session)
  const last = agent.segments[agent.segments.length - 1]
  if (last && last.type === 'thinking') last.text += text
  else agent.segments.push({ type: 'thinking', text })
  session.updatedAt = new Date().toISOString()
}

function applyModelToolResult(session, name, detail) {
  const agent = ensureAgent(session)
  for (let i = agent.segments.length - 1; i >= 0; i--) {
    const seg = agent.segments[i]
    if (seg.type === 'tool' && seg.name === name && !seg.result) {
      seg.result = detail
      break
    }
  }
  session.updatedAt = new Date().toISOString()
}

function appendModelTool(session, name, detail) {
  const agent = ensureAgent(session)
  const kind = toolKind(name)
  agent.segments.push({ type: 'tool', name, detail })
  agent.counts[kind.key] = (agent.counts[kind.key] || 0) + 1
  session.updatedAt = new Date().toISOString()
}

function appendModelNote(session, text, kind) {
  if (!text) return
  const agent = ensureAgent(session)
  agent.segments.push({ type: 'note', text, kind: kind || 'notice' })
  session.updatedAt = new Date().toISOString()
}

function handleEventFor(id, event, payload) {
  const session = modelSession(id)
  if (event === 'status') {
    setSessionStatus(id, payload.state, payload.detail)
    if (
      session &&
      ACTIVE_STATES.includes(payload.state) &&
      !session.running
    ) {
      session.running = true
      upsertSummary(session, { rerender: true })
    }
    if (currentSession && currentSession.id === id) syncComposer()
    return
  }

  if (event === 'session') {
    if (!session) return
    if (payload.title) session.title = payload.title
    if (payload.project) session.project = payload.project
    if (payload.updatedAt) session.updatedAt = payload.updatedAt
    upsertSummary(session, { rerender: true })
    if (currentSession && currentSession.id === id) updateSessionUi()
    return
  }

  if (!session) return

  if (event === 'text') appendModelText(session, payload.text)
  else if (event === 'thinking') appendModelThinking(session, payload.text)
  else if (event === 'tool') appendModelTool(session, payload.name, payload.detail)
  else if (event === 'tool_result') applyModelToolResult(session, payload.name, payload.detail)
  else if (event === 'notice') appendModelNote(session, payload.message, 'notice')
  else if (event === 'error') {
    appendModelNote(session, payload.message, 'error')
    setSessionStatus(id, 'error', payload.message)
  } else return

  if (currentSession && currentSession.id === id) {
    scheduleRender()
    updateStatusPill()
  }
}

function handleFrameFor(id, frame) {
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
  handleEventFor(id, event, payload)
}

/* ---------- Sending and streams ---------- */

function makeTitle(prompt) {
  const oneLine = prompt.replace(/\s+/g, ' ').trim()
  if (!oneLine) return 'New session'
  return oneLine.length > 50 ? `${oneLine.slice(0, 47).trimEnd()}...` : oneLine
}

function autoGrow() {
  promptBox.style.height = 'auto'
  const limit = window.innerWidth <= 860 ? 132 : 168
  promptBox.style.height = `${Math.min(promptBox.scrollHeight, limit)}px`
}

async function send() {
  const prompt = promptBox.value.trim()
  if (!prompt) return
  if (!folder) {
    applyPill('error', 'No project folder set.')
    openProjectDialog()
    return
  }
  if (currentSession && currentSession.running) return

  if (!currentSession || currentSession.project !== folder) {
    if (sendingDraft) return
    sendingDraft = true
    try {
      const created = await createSession(folder)
      if (!created) return
      currentSession = { ...created, running: false }
      sessionCache.set(created.id, currentSession)
      upsertSummary(currentSession, { rerender: false })
      openTools.clear()
      storeLastSession(created.id)
    } catch (error) {
      const message = String((error && error.message) || error)
      applyPill('error', message)
      setNote(message)
      return
    } finally {
      sendingDraft = false
    }
  }

  const session = currentSession
  if (!session) return
  const id = session.id

  promptBox.value = ''
  autoGrow()
  if (view !== 'session') showView('session')

  const at = new Date().toISOString()
  const hadUser = session.messages.some((message) => message.role === 'user')
  session.messages.push({ role: 'user', text: prompt, at })
  if (!hadUser && (session.title === 'New session' || !session.title)) {
    session.title = makeTitle(prompt)
  }
  session.updatedAt = at
  session.running = true
  stopping = false
  sessionStatus.delete(id)
  sessionCache.set(id, session)
  upsertSummary(session, { rerender: true })
  renderCurrentSession(true)
  updateSessionUi()

  void startStream(id, prompt, folder)
}

async function startStream(id, prompt, cwd) {
  streamRuns.set(id, true)
  let streamOpened = false

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt,
        cwd,
        sessionId: id,
        ...(currentModelId ? { model: currentModelId } : {}),
        ...(currentEffort ? { effort: currentEffort } : {}),
        ...(staleSavedModel ? { savedModel: staleSavedModel } : {}),
      }),
    })

    if (response.ok && staleSavedModel) {
      // The reply will say the old pick is gone. Remember the default now.
      staleSavedModel = ''
      storeModel(currentModelId)
    }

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
      streamRuns.delete(id)
      const session = modelSession(id)
      if (session) {
        appendModelNote(session, message, 'error')
        session.running = false
        sessionCache.set(id, session)
        upsertSummary(session, { rerender: true })
      }
      setSessionStatus(id, 'error', message)
      stopping = false
      if (currentSession && currentSession.id === id) {
        renderCurrentSession(false)
        updateSessionUi()
      }
      return
    }

    streamOpened = true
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
        handleFrameFor(id, frame)
      }
    }
  } catch (error) {
    streamRuns.delete(id)
    if (!streamOpened) {
      const message = `The connection stopped: ${String((error && error.message) || error)}`
      const session = modelSession(id)
      if (session) {
        appendModelNote(session, message, 'error')
        session.running = false
        sessionCache.set(id, session)
        upsertSummary(session, { rerender: true })
      }
      setSessionStatus(id, 'error', message)
      stopping = false
      if (currentSession && currentSession.id === id) {
        renderCurrentSession(false)
        updateSessionUi()
      }
      return
    }
    // The stream broke after it started. The server job may still be running.
  } finally {
    if (streamRuns.has(id)) {
      streamRuns.delete(id)
      await finalizeRun(id)
    }
  }
}

async function finalizeRun(id) {
  stopping = false
  const data = await fetchSession(id)
  if (data) {
    sessionCache.set(id, data)
    const index = sessions.findIndex((item) => item.id === id)
    const summary = summaryFromSession(data)
    if (index === -1) sessions.push(summary)
    else sessions[index] = { ...sessions[index], ...summary }
    sortSessions()

    const info = sessionStatus.get(id)
    if (info && ACTIVE_STATES.includes(info.state)) {
      sessionStatus.set(id, { state: 'idle', detail: '' })
    }

    if (currentSession && currentSession.id === id) {
      currentSession = data
      renderCurrentSession(false)
      updateSessionUi()
      if (data.running && !streamRuns.has(id)) startPolling(id)
    } else if (view === 'sessions') {
      renderSessionList()
    }
    return
  }

  const session = modelSession(id)
  if (session) {
    session.running = false
    upsertSummary(session, { rerender: true })
  }
  if (currentSession && currentSession.id === id) {
    renderCurrentSession(false)
    updateSessionUi()
  }
}

/* ---------- Polling a running session opened after reload ---------- */

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  pollId = null
}

function startPolling(id) {
  stopPolling()
  pollId = id
  pollTimer = setInterval(() => {
    void pollOnce(id)
  }, 700)
}

async function pollOnce(id) {
  if (pollId !== id || streamRuns.has(id)) return
  const data = await fetchSession(id)
  if (!data) {
    stopPolling()
    return
  }
  sessionCache.set(id, data)
  const index = sessions.findIndex((item) => item.id === id)
  const summary = summaryFromSession(data)
  if (index === -1) sessions.push(summary)
  else sessions[index] = { ...sessions[index], ...summary }
  sortSessions()

  if (currentSession && currentSession.id === id) {
    currentSession = data
    if (!data.running) stopping = false
    renderCurrentSession(false)
    updateSessionUi()
  }
  if (!data.running) stopPolling()
}

/* ---------- Open / new session ---------- */

function applySessionModel(session) {
  const saved =
    session && session.model && typeof session.model.key === 'string'
      ? session.model.key
      : ''
  if (!modelsLoaded) {
    if (session && typeof session.effort === 'string') {
      currentEffort = clampEffort(session.effort, currentModel())
      storeEffort(currentEffort)
      renderEffortChip()
    }
    return
  }
  if (saved) {
    const found = findModel(saved)
    if (found) {
      staleSavedModel = ''
      currentModelId = found.id
      storeModel(found.id)
    } else if (saved !== currentModelId) {
      staleSavedModel = saved
      const preferred = preferredModel()
      if (preferred) currentModelId = preferred.id
    }
  }
  if (session && typeof session.effort === 'string') {
    currentEffort = clampEffort(session.effort, currentModel())
    storeEffort(currentEffort)
  } else {
    ensureCurrentEffort()
  }
  renderModelChip()
  renderModelMenu()
  renderEffortChip()
  renderEffortMenu()
}

async function openSession(id) {
  stopPolling()
  let session = streamRuns.has(id) ? sessionCache.get(id) : null
  if (!session) {
    const fetched = await fetchSession(id)
    if (!fetched) {
      if (readLastSession() === id) storeLastSession('')
      removeSummary(id)
      return
    }
    session = fetched
    sessionCache.set(id, session)
  }

  currentSession = session
  stopping = false
  openTools.clear()
  applySessionModel(session)
  applyFolder(session.project, { resetSession: false })
  storeLastSession(id)
  showView('session')
  renderCurrentSession(true)
  updateSessionUi()
  if (currentSession.running && !streamRuns.has(id)) startPolling(id)
}

async function newSession() {
  if (creatingSession) return
  if (!folder) {
    openProjectDialog()
    return
  }
  creatingSession = true
  newSessionBtn.disabled = true
  try {
    const created = await createSession(folder)
    if (!created) return
    stopPolling()
    stopping = false
    openTools.clear()
    currentSession = { ...created, running: false }
    sessionCache.set(created.id, currentSession)
    upsertSummary(currentSession, { rerender: true })
    storeLastSession(created.id)
    promptBox.value = ''
    autoGrow()
    showView('home')
    if (window.innerWidth > 860) promptBox.focus()
  } catch (error) {
    const message = String((error && error.message) || error)
    applyPill('error', message)
    setNote(message)
  } finally {
    creatingSession = false
    newSessionBtn.disabled = false
  }
}

async function stopCurrent() {
  const session = currentSession
  if (!session || !session.running) return
  stopping = true
  syncComposer()
  try {
    const response = await fetch('/api/stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id }),
    })
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
  } catch {}
  if (!streamRuns.has(session.id) && pollId !== session.id) {
    startPolling(session.id)
  }
}

/* ---------- Rename and delete ---------- */

async function submitRename(event) {
  event.preventDefault()
  const id = pendingRenameId
  if (!id) return
  const title = renameInput.value.trim()
  if (!title) {
    renameInput.focus()
    return
  }
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    })
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
    if (!response.ok) {
      let message = `Request failed (${response.status}).`
      try {
        const body = await response.json()
        if (body.error) message = body.error
      } catch {}
      setNote(message)
      closeRenameDialog()
      return
    }
    const updated = await response.json()
    const cached = sessionCache.get(id)
    if (cached && currentSession && currentSession.id === id) {
      currentSession.title = updated.title
      currentSession.updatedAt = updated.updatedAt
      sessionCache.set(id, currentSession)
      upsertSummary(currentSession, { rerender: true })
    } else {
      const index = sessions.findIndex((item) => item.id === id)
      if (index !== -1) {
        sessions[index] = {
          ...sessions[index],
          title: updated.title,
          updatedAt: updated.updatedAt,
        }
        sortSessions()
      }
      if (cached) {
        cached.title = updated.title
        cached.updatedAt = updated.updatedAt
      }
      if (view === 'sessions') renderSessionList()
    }
    closeRenameDialog()
    updateSessionUi()
  } catch (error) {
    setNote(String((error && error.message) || error))
    closeRenameDialog()
  }
}

async function confirmDelete() {
  const id = pendingDeleteId
  if (!id) return
  deleteConfirm.disabled = true
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    if (response.status === 401) {
      window.location.href = '/login'
      return
    }
    if (response.status === 409) {
      let message = 'This session is running. Stop it first.'
      try {
        const body = await response.json()
        if (body.error) message = body.error
      } catch {}
      closeDeleteDialog()
      setNote(message)
      return
    }
    if (!response.ok && response.status !== 404) {
      let message = `Request failed (${response.status}).`
      try {
        const body = await response.json()
        if (body.error) message = body.error
      } catch {}
      closeDeleteDialog()
      setNote(message)
      return
    }
    closeDeleteDialog()
    sessionCache.delete(id)
    sessionStatus.delete(id)
    removeSummary(id)
    if (currentSession && currentSession.id === id) {
      currentSession = null
      stopping = false
      stopPolling()
      if (readLastSession() === id) storeLastSession('')
      showView('home')
    }
    updateSessionUi()
  } catch (error) {
    closeDeleteDialog()
    setNote(String((error && error.message) || error))
  } finally {
    deleteConfirm.disabled = false
  }
}

/* ---------- Load status and startup ---------- */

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
    const folderToUse = saved || info.defaultFolder || ''
    if (info.signedIn) {
      baseStatus = {
        state: 'idle',
        detail: info.tokenSource ? `Token from ${info.tokenSource}` : '',
      }
      setAuth(null)
    } else {
      baseStatus = {
        state: 'signed out',
        detail: info.detail || '',
      }
      setAuth(
        info.detail || 'Signed out. This page needs a Freebuff sign-in to run chats.',
      )
    }
    applyFolder(folderToUse, { resetSession: false })
    updateStatusPill()
  } catch {
    baseStatus = { state: 'error', detail: 'The server is not answering.' }
    applyPill(baseStatus.state, baseStatus.detail)
  }
}

async function init() {
  currentModelId = currentModelId || readSavedModel()
  await loadStatus()
  await Promise.all([loadModels(), refreshSessions()])
  ensureCurrentModel()
  ensureCurrentEffort()
  renderModelChip()
  renderModelMenu()
  renderEffortChip()
  renderEffortMenu()
  const last = readLastSession()
  if (last && sessions.some((item) => item.id === last)) {
    await openSession(last)
  } else {
    if (last) storeLastSession('')
    showView('home')
  }
}

/* ---------- Events ---------- */

menuBtn.addEventListener('click', () => {
  if (view === 'sessions') {
    showView(lastMain)
  } else {
    sessionFilterAll = false
    showView('sessions')
    void refreshSessions()
  }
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
  void stopCurrent()
})

plusBtn.addEventListener('click', () => promptBox.focus())

modelBtn.addEventListener('click', () => {
  if (modelMenu.hidden) openModelMenu()
  else closeModelMenu()
})

effortBtn.addEventListener('click', () => {
  if (effortMenu.hidden) openEffortMenu()
  else closeEffortMenu()
})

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
  applyFolder(value, { resetSession: true })
  closeProjectDialog()
})

document.addEventListener('click', (event) => {
  if (!projectMenu.hidden && !event.target.closest('.project-area')) {
    closeProjectMenu()
  }
  if (!event.target.closest('.session-row')) closeSessionMenus()
  if (!event.target.closest('.model-area')) closeModelMenu()
  if (!event.target.closest('.effort-area')) closeEffortMenu()
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (!deleteDialog.hidden) closeDeleteDialog()
  else if (!renameDialog.hidden) closeRenameDialog()
  else if (!projectDialog.hidden) closeProjectDialog()
  else if (!projectMenu.hidden) closeProjectMenu()
  else if (!modelMenu.hidden) closeModelMenu()
  else if (!effortMenu.hidden) closeEffortMenu()
  else closeSessionMenus()
})

newSessionBtn.addEventListener('click', () => {
  void newSession()
})

allProjectsBtn.addEventListener('click', () => {
  sessionFilterAll = !sessionFilterAll
  renderSessionList()
})

sideProject.addEventListener('click', () => {
  sessionFilterAll = false
  showView('home')
})

sessionSearch.addEventListener('input', renderSessionList)

renameForm.addEventListener('submit', (event) => {
  void submitRename(event)
})
renameCancel.addEventListener('click', closeRenameDialog)
renameDialog.addEventListener('click', (event) => {
  if (event.target === renameDialog) closeRenameDialog()
})

deleteCancel.addEventListener('click', closeDeleteDialog)
deleteConfirm.addEventListener('click', () => {
  void confirmDelete()
})
deleteDialog.addEventListener('click', (event) => {
  if (event.target === deleteDialog) closeDeleteDialog()
})

for (const btn of document.querySelectorAll('[data-note]')) {
  btn.addEventListener('click', () => setNote(btn.dataset.note))
}

window.addEventListener('resize', autoGrow)

showView('home')
void init()
