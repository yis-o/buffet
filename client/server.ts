#!/usr/bin/env bun

/**
 * Buffet web client: one local page in the browser that talks to the engine.
 *
 *   bun buffet/client/server.ts     (from the repo root)
 *
 * The page asks for a project folder, sends a message, and shows the reply as
 * it streams. The server claims a free session like `tools/probe.ts`, runs the
 * free DeepSeek Flash agent, and forwards text and tool events over
 * server-sent events (SSE).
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

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { statSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import path from 'node:path'

import type { RunState } from '@codebuff/sdk'

const PUBLIC_DIR = path.join(import.meta.dir, 'public')
const PORT = Number(process.env.BUFFET_CLIENT_PORT ?? '4321')
// All interfaces by default, so a phone on the same Wi-Fi can reach the page.
const HOST = process.env.BUFFET_CLIENT_HOST ?? '0.0.0.0'
// Optional password lock. When unset, every route stays open as before.
const PASSWORD = process.env.BUFFET_PASSWORD ?? ''
const AUTH_COOKIE = 'buffet_session'
/** Signed-in cookie tokens. Kept in memory, so a restart signs everyone out. */
const sessions = new Set<string>()

/** The one turn that may run at a time, for Stop. */
let live: AbortController | null = null

/** Kept in memory so the next message continues the same conversation. */
let previousRun: RunState | undefined

const PAGE_FILES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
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

async function handleStatus(): Promise<Response> {
  const { readToken } = await import('./src/auth')
  const token = await readToken()
  return json({
    signedIn: Boolean(token.token),
    tokenSource: token.source,
    detail: token.detail ?? null,
    defaultFolder: process.cwd(),
    busy: Boolean(live),
  })
}

async function handleChat(request: Request): Promise<Response> {
  if (live) {
    return json({ error: 'A turn is already running. Stop it first.' }, 409)
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'The request body was not JSON.' }, 400)
  }
  const fields = (body ?? {}) as { prompt?: unknown; cwd?: unknown }
  const prompt = typeof fields.prompt === 'string' ? fields.prompt.trim() : ''
  const cwd = typeof fields.cwd === 'string' ? fields.cwd.trim() : ''

  if (!prompt) return json({ error: 'Type a message first.' }, 400)
  if (!cwd) return json({ error: 'Type a project folder first.' }, 400)
  const folder = statSync(cwd, { throwIfNoEntry: false })
  if (!folder?.isDirectory()) {
    return json({ error: `That is not a folder: ${cwd}` }, 400)
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const send = (event: string, data: unknown): void => {
        if (closed) return
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        )
      }
      const close = (): void => {
        if (closed) return
        closed = true
        try {
          controller.close()
        } catch {}
      }

      try {
        send('status', { state: 'signing in' })
        const { readToken } = await import('./src/auth')
        const auth = await readToken()
        if (!auth.token) {
          send('status', { state: 'signed out', detail: auth.detail })
          close()
          return
        }
        const token = auth.token

        send('status', { state: 'waiting for a free slot' })
        const { claimFreeSession, releaseFreeSession } = await import(
          './src/session'
        )
        let instanceId: string
        try {
          instanceId = await claimFreeSession({ token })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          send('status', { state: 'idle' })
          send('error', { message })
          close()
          return
        }

        const abort = new AbortController()
        live = abort
        send('status', { state: 'working' })

        const { runTurn } = await import('./src/run')
        try {
          const state = await runTurn({
            token,
            cwd,
            prompt,
            instanceId,
            signal: abort.signal,
            previousRun,
            onText: (text) => send('text', { text }),
            onTool: (name, detail) => send('tool', { name, detail }),
            onNotice: (message) => send('notice', { message }),
          })
          if (state.output.type !== 'error') previousRun = state
          else send('error', { message: state.output.message })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (abort.signal.aborted) send('notice', { message: 'Stopped.' })
          else send('error', { message })
        } finally {
          live = null
          await releaseFreeSession({ token, instanceId })
        }

        send('status', { state: 'idle' })
        close()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        send('error', { message })
        close()
      }
    },
    cancel() {
      // The browser closed the stream: stop the run and free the session.
      live?.abort()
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
    }

    if (request.method === 'POST') {
      if (url.pathname === '/api/chat') return handleChat(request)
      if (url.pathname === '/api/stop') {
        live?.abort()
        return json({ ok: true })
      }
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
