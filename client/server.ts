#!/usr/bin/env bun

/**
 * Buffet web client: one local page in the browser that talks to the engine.
 *
 *   bun buffet/client/server.ts     (from the repo root)
 *
 * The page picks a project folder, sends a message, and shows the reply as it
 * streams. Sessions are saved as one JSON file per session in
 * `client/.data/sessions`. Each session has its own engine conversation, so a
 * job keeps running when another session is opened, and Stop stops only that
 * session's job.
 */

// Public build values, not secrets: the same ones a release build carries.
// They are set before any engine module loads, like tools/probe.ts does.
process.env.NEXT_PUBLIC_CB_ENVIRONMENT ??= 'prod'
process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ??= 'https://www.codebuff.com'
process.env.NEXT_PUBLIC_SUPPORT_EMAIL ??= 'support@freebuff.com'
process.env.NEXT_PUBLIC_POSTHOG_API_KEY ??= 'disabled'
process.env.NEXT_PUBLIC_POSTHOG_HOST_URL ??= 'https://us.i.posthog.com'
process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ??= 'disabled'
process.env.NEXT_PUBLIC_STRIPE_CUSTOMER_PORTAL ??= 'https://freebuff.com'
process.env.NEXT_PUBLIC_WEB_PORT ??= '3000'

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { statSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import path from 'node:path'

import {
  deleteSessionFile,
  flushSession,
  isValidSessionId,
  listSessionRecords,
  readSession,
  saveSession,
  summarize,
  toSessionView,
  zeroCounts,
} from './src/store'
import type {
  SessionRecord,
  StoredMessage,
  ToolCounts,
} from './src/store'

const PUBLIC_DIR = path.join(import.meta.dir, 'public')
const PORT = Number(process.env.BUFFET_CLIENT_PORT ?? '4321')
// All interfaces by default, so a phone on the same Wi-Fi can reach the page.
const HOST = process.env.BUFFET_CLIENT_HOST ?? '0.0.0.0'
// Optional password lock. When unset, every route stays open as before.
const PASSWORD = process.env.BUFFET_PASSWORD ?? ''
const AUTH_COOKIE = 'buffet_session'
/** Signed-in cookie tokens. Kept in memory, so a restart signs everyone out. */
const sessions = new Set<string>()

/** Running jobs, one per session id. Stop aborts only that session's job. */
const running = new Map<string, AbortController>()

const PAGE_FILES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
}

const FRESH_NOTICE =
  'This session has no saved engine conversation, so this reply starts a new conversation.'
const SIGNED_OUT_FALLBACK =
  'Signed out. This page needs a Freebuff sign-in to run chats.'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function serveFile(name: string): Promise<Response> {
  const file = Bun.file(path.join(PUBLIC_DIR, name))
  if (!(await file.exists())) return new Response('Not found', { status: 404 })
  const type =
    name.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : name.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : 'text/javascript; charset=utf-8'
  return new Response(file, { headers: { 'content-type': type } })
}

/* ---------- Saved session helpers ---------- */

function titleFromPrompt(prompt: string): string {
  const oneLine = prompt.replace(/\s+/g, ' ').trim()
  if (!oneLine) return 'New session'
  // About 50 characters total.
  return oneLine.length > 50 ? `${oneLine.slice(0, 47).trimEnd()}...` : oneLine
}

/** Same tool grouping the page uses, for the "Used N commands" line. */
function toolKey(name: string): keyof ToolCounts {
  const n = String(name || '').toLowerCase()
  if (/terminal|command|bash|shell|exec/.test(n)) return 'command'
  if (/read|view/.test(n)) return 'read'
  if (/write|edit|replace|patch|create|delete|remove|rename|move/.test(n)) {
    return 'edit'
  }
  if (/glob|list|dir/.test(n)) return 'list'
  if (/search|grep|find|query/.test(n)) return 'search'
  if (/web|fetch|browse|http/.test(n)) return 'web'
  return 'other'
}

type AgentMessage = Extract<StoredMessage, { role: 'agent' }>

function ensureAgent(session: SessionRecord): AgentMessage {
  const last = session.messages[session.messages.length - 1]
  if (last && last.role === 'agent') {
    if (!last.counts) last.counts = zeroCounts()
    if (!Array.isArray(last.segments)) last.segments = []
    return last
  }
  const agent: AgentMessage = {
    role: 'agent',
    at: new Date().toISOString(),
    segments: [],
    counts: zeroCounts(),
  }
  session.messages.push(agent)
  return agent
}

function touch(session: SessionRecord): void {
  session.updatedAt = new Date().toISOString()
}

function addText(session: SessionRecord, text: string): void {
  if (!text) return
  const agent = ensureAgent(session)
  const last = agent.segments[agent.segments.length - 1]
  if (last && last.type === 'text') last.text += text
  else agent.segments.push({ type: 'text', text })
  touch(session)
}

function addThinking(session: SessionRecord, text: string): void {
  if (!text) return
  const agent = ensureAgent(session)
  const last = agent.segments[agent.segments.length - 1]
  if (last && last.type === 'thinking') last.text += text
  else agent.segments.push({ type: 'thinking', text })
  touch(session)
}

/** Tool call ids by segment index, so a result lands on its own call. */
const toolCallIds = new Map<string, string>()

function markToolCallId(sessionId: string, segmentKey: string, id: string): void {
  if (id) toolCallIds.set(`${sessionId}:${segmentKey}`, id)
}

function addToolResult(
  session: SessionRecord,
  toolCallId: string,
  detail: string,
): void {
  if (!toolCallId) return
  const agent = ensureAgent(session)
  for (const [key, id] of toolCallIds) {
    if (id !== toolCallId || !key.startsWith(`${session.id}:`)) continue
    const index = Number(key.slice(session.id.length + 1))
    const segment = agent.segments[index]
    if (segment && segment.type === 'tool') {
      segment.result = detail
      touch(session)
    }
    return
  }
}

function addTool(session: SessionRecord, name: string, detail: string): void {
  const agent = ensureAgent(session)
  agent.segments.push({ type: 'tool', name, detail })
  const key = toolKey(name)
  agent.counts[key] = (agent.counts[key] ?? 0) + 1
  touch(session)
}

function addNote(
  session: SessionRecord,
  text: string,
  kind: 'notice' | 'error',
): void {
  if (!text) return
  const agent = ensureAgent(session)
  agent.segments.push({ type: 'note', text, kind })
  touch(session)
}

/* ---------- Status and sessions API ---------- */

async function handleStatus(): Promise<Response> {
  const { readToken } = await import('./src/auth')
  const token = await readToken()
  return json({
    signedIn: Boolean(token.token),
    tokenSource: token.source,
    detail: token.detail ?? null,
    defaultFolder: process.cwd(),
    busy: running.size > 0,
    running: [...running.keys()],
  })
}

async function handleModels(): Promise<Response> {
  try {
    const { getModels } = await import('./src/models')
    const data = await getModels()
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        // The list itself is cached in memory for a short time.
        'cache-control': 'private, max-age=30',
      },
    })
  } catch {
    return json({ error: 'Could not load the model list.' }, 500)
  }
}

async function handleListSessions(): Promise<Response> {
  const records = await listSessionRecords()
  const list = records
    .map((record) => summarize(record, running.has(record.id)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return json(list)
}

async function handleCreateSession(request: Request): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'The request body was not JSON.' }, 400)
  }
  const fields = (body ?? {}) as { project?: unknown; cwd?: unknown }
  const project =
    typeof fields.project === 'string'
      ? fields.project.trim()
      : typeof fields.cwd === 'string'
        ? fields.cwd.trim()
        : ''
  if (!project) return json({ error: 'Type a project folder first.' }, 400)
  const folder = statSync(project, { throwIfNoEntry: false })
  if (!folder?.isDirectory()) {
    return json({ error: `That is not a folder: ${project}` }, 400)
  }

  const now = new Date().toISOString()
  const session: SessionRecord = {
    id: randomUUID(),
    title: 'New session',
    project,
    createdAt: now,
    updatedAt: now,
    messages: [],
  }
  try {
    await saveSession(session)
  } catch (error) {
    return json({ error: `Could not save the session: ${errorMessage(error)}` }, 500)
  }
  return json(toSessionView(session, false), 201)
}

async function handleGetSession(id: string): Promise<Response> {
  if (!isValidSessionId(id)) return json({ error: 'Session not found.' }, 404)
  const session = await readSession(id)
  if (!session) return json({ error: 'Session not found.' }, 404)
  return json(toSessionView(session, running.has(id)))
}

async function handleRenameSession(id: string, request: Request): Promise<Response> {
  if (!isValidSessionId(id)) return json({ error: 'Session not found.' }, 404)
  const session = await readSession(id)
  if (!session) return json({ error: 'Session not found.' }, 404)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'The request body was not JSON.' }, 400)
  }
  const fields = (body ?? {}) as { title?: unknown }
  const rawTitle = typeof fields.title === 'string' ? fields.title.trim() : ''
  if (!rawTitle) return json({ error: 'Type a session title first.' }, 400)
  session.title = rawTitle.length > 120 ? rawTitle.slice(0, 120) : rawTitle
  touch(session)
  try {
    await saveSession(session)
  } catch (error) {
    return json({ error: `Could not save the session: ${errorMessage(error)}` }, 500)
  }
  return json(toSessionView(session, running.has(id)))
}

async function handleDeleteSession(id: string): Promise<Response> {
  if (!isValidSessionId(id)) return json({ error: 'Session not found.' }, 404)
  if (running.has(id)) {
    return json({ error: 'This session is running. Stop it first.' }, 409)
  }
  const session = await readSession(id)
  if (!session) return json({ error: 'Session not found.' }, 404)
  try {
    await deleteSessionFile(id)
  } catch (error) {
    return json({ error: `Could not delete the session: ${errorMessage(error)}` }, 500)
  }
  return json({ ok: true })
}

/* ---------- Chat and stop ---------- */

async function handleChat(request: Request): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'The request body was not JSON.' }, 400)
  }
  const fields = (body ?? {}) as {
    prompt?: unknown
    cwd?: unknown
    sessionId?: unknown
    model?: unknown
    effort?: unknown
    savedModel?: unknown
  }
  const prompt = typeof fields.prompt === 'string' ? fields.prompt.trim() : ''
  const cwd = typeof fields.cwd === 'string' ? fields.cwd.trim() : ''
  const requestedId =
    typeof fields.sessionId === 'string' ? fields.sessionId.trim() : ''

  if (!prompt) return json({ error: 'Type a message first.' }, 400)
  if (
    fields.model !== undefined &&
    fields.model !== null &&
    typeof fields.model !== 'string'
  ) {
    return json({ error: 'The model must be a string.' }, 400)
  }
  if (
    fields.effort !== undefined &&
    fields.effort !== null &&
    typeof fields.effort !== 'string'
  ) {
    return json({ error: 'The effort must be a string.' }, 400)
  }
  const requestedEffort =
    typeof fields.effort === 'string' ? fields.effort.trim() : ''
  const requestedModel =
    typeof fields.model === 'string' ? fields.model.trim() : ''
  // A saved pick the page could not match to the model list anymore. The page
  // falls back to the default model and sends the old pick here, so the reply
  // can say plainly that the old pick is gone.
  const savedModel =
    typeof fields.savedModel === 'string' ? fields.savedModel.trim() : ''

  // Check the model before touching the session or starting a run. A missing
  // model keeps today's DeepSeek V4.1 Flash default.
  const { resolveModelChoice } = await import('./src/models')
  let model
  try {
    const choice = await resolveModelChoice(requestedModel || undefined)
    if (!choice.ok) return json({ error: choice.error }, 400)
    model = choice.model
  } catch {
    return json({ error: 'Could not check the model list.' }, 500)
  }

  // Resolve the effort against this model before touching the session. An
  // unknown word is a 400; a known word the model does not offer clamps down
  // to the closest offered level with a note. No effort sent means the free
  // default for this model (high where the model offers it).
  const { resolveEffortChoice } = await import('./src/efforts')
  const effortChoice = resolveEffortChoice(
    requestedEffort || undefined,
    model,
  )
  if (!effortChoice.ok) return json({ error: effortChoice.error }, 400)
  const effort = effortChoice.effort
  const effortNote = effortChoice.note ?? ''

  let session: SessionRecord
  let createdFresh = false
  if (requestedId) {
    if (!isValidSessionId(requestedId)) {
      return json({ error: 'Session not found.' }, 404)
    }
    const found = await readSession(requestedId)
    if (!found) return json({ error: 'Session not found.' }, 404)
    if (running.has(found.id)) {
      return json(
        { error: 'A turn is already running in this session. Stop it first.' },
        409,
      )
    }
    session = found
    if (!session.project) session.project = cwd
    if (!session.project) {
      return json({ error: 'Type a project folder first.' }, 400)
    }
    const folder = statSync(session.project, { throwIfNoEntry: false })
    if (!folder?.isDirectory()) {
      return json({ error: `That is not a folder: ${session.project}` }, 400)
    }
  } else {
    // Old route: no session id, so create one automatically.
    if (!cwd) return json({ error: 'Type a project folder first.' }, 400)
    const folder = statSync(cwd, { throwIfNoEntry: false })
    if (!folder?.isDirectory()) {
      return json({ error: `That is not a folder: ${cwd}` }, 400)
    }
    const now = new Date().toISOString()
    session = {
      id: randomUUID(),
      title: 'New session',
      project: cwd,
      createdAt: now,
      updatedAt: now,
      messages: [],
    }
    createdFresh = true
  }

  // Reserve the session before any more awaits. A second chat request for
  // the same session now gets 409.
  if (running.has(session.id)) {
    return json(
      { error: 'A turn is already running in this session. Stop it first.' },
      409,
    )
  }
  const abort = new AbortController()
  running.set(session.id, abort)

  const priorMessages = session.messages.length
  const hadUserMessage = session.messages.some((message) => message.role === 'user')
  const hasRunState = Boolean(session.runState)
  // If this session already has messages but no engine state, say plainly
  // that the new reply starts a new engine conversation.
  const needsFreshNotice = priorMessages > 0 && !hasRunState

  if (!hadUserMessage && (session.title === 'New session' || !session.title)) {
    session.title = titleFromPrompt(prompt)
  }
  // Record the model this session runs on, so the saved session reopens on it
  // and the session file shows the evidence plainly.
  session.model = { key: model.id, name: model.name, free: model.free }
  session.effort = effort
  const savedModelNote =
    savedModel &&
    savedModel !== model.id &&
    !(model.legacyIds?.includes(savedModel) ?? false)
      ? `The saved model "${savedModel}" is no longer available. This reply uses ${model.name}.`
      : ''
  session.messages.push({
    role: 'user',
    text: prompt,
    at: new Date().toISOString(),
  })
  touch(session)

  try {
    await saveSession(session)
  } catch (error) {
    if (running.get(session.id) === abort) running.delete(session.id)
    return json(
      { error: `Could not save the session: ${errorMessage(error)}` },
      500,
    )
  }

  const encoder = new TextEncoder()
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown): void => {
        if (closed) return
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          )
        } catch {
          closed = true
        }
      }
      const close = (): void => {
        if (closed) return
        closed = true
        try {
          controller.close()
        } catch {}
      }
      const queueSave = (): void => {
        void saveSession(session).catch((error) => {
          console.error('Could not save session:', error)
        })
      }

      let token = ''
      let instanceId: string | null = null
      let releaseClaim: ((options: { token: string; instanceId: string }) => Promise<void>) | null = null

      try {
        send('session', {
          id: session.id,
          title: session.title,
          project: session.project,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          createdFresh,
        })

        if (needsFreshNotice) {
          addNote(session, FRESH_NOTICE, 'notice')
          queueSave()
          send('notice', { message: FRESH_NOTICE })
        }

        if (savedModelNote) {
          addNote(session, savedModelNote, 'notice')
          queueSave()
          send('notice', { message: savedModelNote })
        }

        if (effortNote) {
          addNote(session, effortNote, 'notice')
          queueSave()
          send('notice', { message: effortNote })
        }

        send('status', { state: 'signing in' })
        const { readToken } = await import('./src/auth')
        const auth = await readToken()
        if (!auth.token) {
          const detail = auth.detail || SIGNED_OUT_FALLBACK
          addNote(session, detail, 'notice')
          await saveSession(session)
          send('notice', { message: detail })
          send('status', { state: 'signed out', detail: auth.detail ?? null })
          close()
          return
        }
        token = auth.token

        send('status', { state: 'waiting for a free slot' })
        const { claimFreeSession, releaseFreeSession } = await import(
          './src/session'
        )
        releaseClaim = releaseFreeSession
        try {
          instanceId = await claimFreeSession({
            token,
            signal: abort.signal,
            model: model.id,
            modelName: model.name,
            effort,
          })
        } catch (error) {
          if (abort.signal.aborted) {
            addNote(session, 'Stopped.', 'notice')
            await saveSession(session)
            send('notice', { message: 'Stopped.' })
            send('status', { state: 'idle' })
            close()
            return
          }
          const message = errorMessage(error)
          addNote(session, message, 'error')
          await saveSession(session)
          send('error', { message })
          send('status', { state: 'idle' })
          close()
          return
        }

        if (abort.signal.aborted) {
          addNote(session, 'Stopped.', 'notice')
          await saveSession(session)
          send('notice', { message: 'Stopped.' })
          send('status', { state: 'idle' })
          close()
          return
        }

        send('status', { state: 'working' })
        const { runTurn } = await import('./src/run')
        try {
          const state = await runTurn({
            token,
            cwd: session.project,
            prompt,
            instanceId,
            modelId: model.id,
            effort,
            signal: abort.signal,
            previousRun: session.runState,
            onText: (text) => {
              addText(session, text)
              queueSave()
              send('text', { text })
            },
            onThinking: (text) => {
              addThinking(session, text)
              queueSave()
              send('thinking', { text })
            },
            onTool: (name, detail, toolCallId) => {
              addTool(session, name, detail)
              const lastMsg = session.messages[session.messages.length - 1]!
              const segLen = lastMsg.role === 'agent' ? lastMsg.segments.length : 0
              markToolCallId(session.id, String(segLen - 1), toolCallId)
              queueSave()
              send('tool', { name, detail })
            },
            onToolResult: (toolCallId, toolName, detail) => {
              addToolResult(session, toolCallId, detail)
              queueSave()
              send('tool_result', { name: toolName, detail })
            },
            onNotice: (message) => {
              addNote(session, message, 'notice')
              queueSave()
              send('notice', { message })
            },
          })

          if (abort.signal.aborted) {
            const { toUserInterruptedRunState } = await import('@codebuff/sdk')
            const interrupted = toUserInterruptedRunState(state)
            if (interrupted) session.runState = interrupted
            addNote(session, 'Stopped.', 'notice')
            await saveSession(session)
            send('notice', { message: 'Stopped.' })
          } else if (state.output.type !== 'error') {
            session.runState = state
            touch(session)
            await saveSession(session)
          } else {
            addNote(session, state.output.message, 'error')
            await saveSession(session)
            send('error', { message: state.output.message })
          }
        } catch (error) {
          const message = errorMessage(error)
          if (abort.signal.aborted) {
            addNote(session, 'Stopped.', 'notice')
            await saveSession(session)
            send('notice', { message: 'Stopped.' })
          } else {
            addNote(session, message, 'error')
            await saveSession(session)
            send('error', { message })
          }
        }

        send('status', { state: 'idle' })
        close()
      } catch (error) {
        const message = errorMessage(error)
        try {
          addNote(session, message, 'error')
          await flushSession(session.id)
          await saveSession(session)
        } catch {}
        send('error', { message })
        close()
      } finally {
        if (token && instanceId && releaseClaim) {
          const claimed = instanceId
          instanceId = null
          await releaseClaim({ token, instanceId: claimed }).catch(() => {})
        }
        await flushSession(session.id).catch(() => {})
        if (running.get(session.id) === abort) running.delete(session.id)
      }
    },
    cancel() {
      // The browser closed the stream. The job keeps running and keeps saving
      // to the session file, so it can be watched again or stopped later.
      closed = true
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}

async function handleStop(request: Request): Promise<Response> {
  let sessionId = ''
  const raw = await request.text()
  if (raw.trim()) {
    try {
      const body = JSON.parse(raw) as { sessionId?: unknown; id?: unknown }
      if (typeof body.sessionId === 'string') sessionId = body.sessionId.trim()
      else if (typeof body.id === 'string') sessionId = body.id.trim()
    } catch {
      return json({ error: 'The request body was not JSON.' }, 400)
    }
  }

  if (sessionId) {
    running.get(sessionId)?.abort()
    return json({ ok: true })
  }
  // Old route with no session id: stop every running job.
  for (const controller of running.values()) controller.abort()
  return json({ ok: true })
}

/* ---------- Optional password lock ---------- */

function sameSecret(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest()
  const right = createHash('sha256').update(b).digest()
  return timingSafeEqual(left, right)
}

function isHttps(request: Request): boolean {
  if (new URL(request.url).protocol === 'https:') return true
  const proto = request.headers.get('x-forwarded-proto')
  return proto?.split(',')[0]?.trim().toLowerCase() === 'https'
}

function isAuthed(request: Request): boolean {
  const header = request.headers.get('cookie')
  if (!header) return false
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (name === AUTH_COOKIE && sessions.has(value)) return true
  }
  return false
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
}

function loginPage(error = ''): Response {
  const notice = error ? `<p class="error">${escapeHtml(error)}</p>` : ''
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="theme-color" content="#121212" />
<title>Buffet - sign in</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; padding: 16px; background: #1b1b1b; color: #f1f1f1;
    font: 14.5px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  form { width: min(360px, 100%); display: flex; flex-direction: column; gap: 10px; padding: 20px;
    background: #222; border: 1px solid #333; border-radius: 14px; }
  h1 { margin: 0; font-size: 16px; font-weight: 600; }
  p { margin: 0; color: #8a8a8a; font-size: 12.5px; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; background: #161616; color: #f1f1f1;
    border: 1px solid #3a3a3a; border-radius: 8px; font: inherit; font-size: 16px; outline: none; }
  input:focus { border-color: #6a6a6a; }
  button { height: 38px; border: 0; border-radius: 8px; background: #e8e8e8; color: #161616;
    font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #fff; }
  .error { color: #e8a0a0; }
</style>
</head>
<body>
  <form method="POST" action="/login">
    <h1>Buffet</h1>
    <p>This page is locked. Type the password to open it.</p>
    ${notice}
    <input type="password" name="password" autocomplete="current-password" autofocus aria-label="Password" />
    <button type="submit">Sign in</button>
  </form>
</body>
</html>`
  return new Response(html, {
    status: error ? 401 : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

async function handleLogin(request: Request): Promise<Response> {
  let password = ''
  const raw = await request.text()
  const type = request.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    try {
      const body = JSON.parse(raw) as { password?: unknown }
      if (typeof body.password === 'string') password = body.password
    } catch {}
  } else {
    password = new URLSearchParams(raw).get('password') ?? ''
  }

  if (!password || !sameSecret(password, PASSWORD)) {
    return loginPage('Wrong password. Try again.')
  }

  const token = randomBytes(32).toString('hex')
  sessions.add(token)
  const cookie = [
    `${AUTH_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    isHttps(request) ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ')
  return new Response(null, {
    status: 303,
    headers: { location: '/', 'set-cookie': cookie },
  })
}

function lanUrls(port: number): string[] {
  const urls: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`)
      }
    }
  }
  return urls
}

const SESSION_ROUTE = /^\/api\/sessions\/([^/]+)$/

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 255,
  async fetch(request) {
    const url = new URL(request.url)

    if (PASSWORD) {
      if (url.pathname === '/login') {
        if (request.method === 'GET') return loginPage()
        if (request.method === 'POST') return handleLogin(request)
        return new Response('Method not allowed', { status: 405 })
      }
      if (!isAuthed(request)) {
        if (url.pathname.startsWith('/api/')) {
          return json({ error: 'Sign in first.' }, 401)
        }
        return new Response(null, {
          status: 302,
          headers: { location: '/login' },
        })
      }
    }

    if (request.method === 'GET') {
      const file = PAGE_FILES[url.pathname]
      if (file) return serveFile(file)
      if (url.pathname === '/api/status') return handleStatus()
      if (url.pathname === '/api/models') return handleModels()
      if (url.pathname === '/api/sessions') return handleListSessions()
      const match = url.pathname.match(SESSION_ROUTE)
      if (match) return handleGetSession(decodeURIComponent(match[1]))
    }

    if (request.method === 'POST') {
      if (url.pathname === '/api/chat') return handleChat(request)
      if (url.pathname === '/api/stop') return handleStop(request)
      if (url.pathname === '/api/sessions') return handleCreateSession(request)
    }

    const match = url.pathname.match(SESSION_ROUTE)
    if (match) {
      const id = decodeURIComponent(match[1])
      if (request.method === 'PATCH') return handleRenameSession(id, request)
      if (request.method === 'DELETE') return handleDeleteSession(id)
      return new Response('Method not allowed', { status: 405 })
    }

    return new Response('Not found', { status: 404 })
  },
})

const port = server.port ?? PORT
console.log(`Buffet client local: http://127.0.0.1:${port}`)
if (HOST === '0.0.0.0' || HOST === '::') {
  const urls = lanUrls(port)
  if (urls.length) {
    for (const url of urls) console.log(`On your Wi-Fi (phone): ${url}`)
  } else {
    console.log('No LAN IPv4 address found. Your phone cannot reach this server yet.')
  }
} else {
  console.log(`Listening on: http://${HOST}:${port}`)
}
if (PASSWORD) console.log('Password lock is on. The page asks for the password once.')
console.log('Ctrl+C stops the server.')
