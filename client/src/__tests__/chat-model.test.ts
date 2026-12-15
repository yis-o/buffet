import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_FREEBUFF_MODEL_ID,
  FREEBUFF_SOLAR_PRO_4_MODEL_ID,
} from '@codebuff/common/constants/freebuff-models'
import { freebuffLegacyModelDigest } from '@codebuff/common/types/freebuff-model-catalog'

/**
 * End-to-end model choice test that needs no Freebuff sign-in.
 *
 * A mock upstream stands in for the Freebuff backend (model catalog, session
 * admission, completions). The real Buffet server is started against it with
 * a dummy `FREEBUFF_TOKEN`. Each chat request must send the picked model's
 * handle to admission and completions, and save the picked model in the
 * session file.
 */

const REPO_ROOT = path.resolve(import.meta.dir, '../../..')
const SESSIONS_DIR = path.join(REPO_ROOT, 'client', '.data', 'sessions')

const DEFAULT_KEY = 'm-default'
const SOLAR_KEY = 'm-solar'
const DEFAULT_HANDLE = 'fbm1.default-handle'
const SOLAR_HANDLE = 'fbm1.solar-handle'

function catalogBody() {
  const now = Date.now()
  const row = (
    key: string,
    handle: string,
    displayName: string,
    sortOrder: number,
    legacyId: string,
  ) => ({
    key,
    handle,
    displayName,
    tagline: '',
    badges: [],
    multimodal: false,
    premium: false,
    dataUse: 'service',
    access: 'open',
    sortOrder,
    legacyDigests: [freebuffLegacyModelDigest(legacyId)],
  })
  return {
    protocol: 1,
    version: 'test',
    issuedAt: now,
    refreshAt: now + 60_000,
    fetchId: 'fetch-test-1',
    plansUrl: 'https://freebuff.com/plans',
    recommendedKey: DEFAULT_KEY,
    rows: [
      row(
        DEFAULT_KEY,
        DEFAULT_HANDLE,
        'DeepSeek V4.1 Flash Fast',
        1,
        DEFAULT_FREEBUFF_MODEL_ID,
      ),
      row(SOLAR_KEY, SOLAR_HANDLE, 'Solar Pro 4', 2, FREEBUFF_SOLAR_PRO_4_MODEL_ID),
    ],
  }
}

interface Captured {
  method: string
  path: string
  headers: Headers
  body: string
}

function completionsSse(text: string): Response {
  const chunks = [
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
  ]
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
  const port = probe.port
  probe.stop(true)
  if (!port) throw new Error('Could not reserve a port.')
  return port
}

async function waitFor(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {}
    await Bun.sleep(100)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

interface SessionFile {
  id: string
  model?: { key: string; name: string; free: boolean }
  messages: Array<{
    role: string
    segments?: Array<{ type: string; text?: string; kind?: string }>
  }>
  runState?: {
    sessionState?: {
      fileContext?: { agentTemplates?: Record<string, { model?: string }> }
    }
  }
}

describe('POST /api/chat model choice', () => {
  let mock: ReturnType<typeof Bun.serve>
  let child: ReturnType<typeof Bun.spawn>
  let baseUrl = ''
  let clientUrl = ''
  let tempDir = ''
  const captured: Captured[] = []
  const existingSessions = new Set<string>()

  function lastCompletionModel(): string | undefined {
    const req = [...captured].reverse().find((c) => c.path.startsWith('/api/v1/chat/completions'))
    if (!req) return undefined
    try {
      return (JSON.parse(req.body) as { model?: string }).model
    } catch {
      return undefined
    }
  }

  async function chat(body: Record<string, unknown>): Promise<{ status: number; text: string; id: string }> {
    const res = await fetch(`${clientUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: REPO_ROOT, ...body }),
    })
    const text = await res.text()
    const match = text.match(/event: session\ndata: (\{.*\})/)
    return {
      status: res.status,
      text,
      id: match ? (JSON.parse(match[1]) as { id: string }).id : '',
    }
  }

  async function readSessionFile(id: string): Promise<SessionFile> {
    return JSON.parse(await readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8')) as SessionFile
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'buffet-model-test-'))
    try {
      for (const name of await readdir(SESSIONS_DIR)) existingSessions.add(name)
    } catch {}

    const catalog = catalogBody()
    mock = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const url = new URL(request.url)
        const bytes = new Uint8Array(await request.arrayBuffer())
        const raw =
          request.headers.get('content-encoding') === 'gzip'
            ? new TextDecoder().decode(Bun.gunzipSync(bytes))
            : new TextDecoder().decode(bytes)
        captured.push({
          method: request.method,
          path: url.pathname,
          headers: request.headers,
          body: raw,
        })
        if (url.pathname === '/api/v1/freebuff/models') {
          return Response.json(catalog)
        }
        if (url.pathname === '/api/v1/freebuff/session/admission' && request.method === 'POST') {
          return Response.json({ status: 'active', instanceId: 'cli-test-instance' })
        }
        if (url.pathname.startsWith('/api/v1/freebuff/session')) {
          return Response.json({ status: 'none' })
        }
        if (url.pathname === '/api/v1/me') {
          return Response.json({ id: 'test-user' })
        }
        if (url.pathname === '/api/v1/agent-runs') {
          return Response.json({ runId: 'run-test-1' })
        }
        if (url.pathname.startsWith('/api/v1/chat/completions')) {
          return completionsSse('Hello from the picked model.')
        }
        return Response.json({})
      },
    })
    baseUrl = `http://127.0.0.1:${mock.port}`

    const clientPort = await freePort()
    clientUrl = `http://127.0.0.1:${clientPort}`
    child = Bun.spawn(['bun', 'client/server.ts'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        BUFFET_CLIENT_PORT: String(clientPort),
        BUFFET_CLIENT_HOST: '127.0.0.1',
        FREEBUFF_TOKEN: 'test-token',
        FREEBUFF_CONFIG_DIR: tempDir,
        NEXT_PUBLIC_CODEBUFF_APP_URL: baseUrl,
        CODEBUFF_ALLOW_CUSTOM_APP_URL: '1',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    await waitFor(`${clientUrl}/api/status`)
  }, 60_000)

  afterAll(async () => {
    child?.kill()
    mock?.stop(true)
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    // Remove only session files this test created.
    try {
      for (const name of await readdir(SESSIONS_DIR)) {
        if (!existingSessions.has(name)) {
          await rm(path.join(SESSIONS_DIR, name), { force: true })
        }
      }
    } catch {}
  })

  test('account catalog lists the test rows with their compiled ids', async () => {
    const res = await fetch(`${clientUrl}/api/models`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      source: string
      defaultModel: string
      models: Array<{ id: string; name: string; legacyIds?: string[] }>
    }
    expect(data.source).toBe('account')
    expect(data.defaultModel).toBe(DEFAULT_KEY)
    expect(data.models.map((m) => m.id)).toEqual([DEFAULT_KEY, SOLAR_KEY])
    expect(data.models[1]?.legacyIds).toEqual([FREEBUFF_SOLAR_PRO_4_MODEL_ID])
  })

  test('unknown model key gets 400 and starts no run', async () => {
    const before = captured.length
    const res = await fetch(`${clientUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'hi',
        cwd: REPO_ROOT,
        model: 'm-not-a-model',
      }),
    })
    expect(res.status).toBe(400)
    const data = (await res.json()) as { error: string }
    expect(data.error).toContain('not available')
    const started = captured
      .slice(before)
      .filter((c) => c.path.startsWith('/api/v1/chat/completions'))
    expect(started.length).toBe(0)
  })

  test('picked non-default model reaches admission, completions, run state, and the session file', async () => {
    const before = captured.length
    const result = await chat({ prompt: 'hello solar', model: SOLAR_KEY })
    expect(result.status).toBe(200)
    expect(result.id).not.toBe('')
    expect(result.text).toContain('Hello from the picked model.')

    const newCalls = captured.slice(before)
    const admission = newCalls.find((c) => c.path === '/api/v1/freebuff/session/admission')
    expect(admission?.headers.get('x-freebuff-model')).toBe(SOLAR_HANDLE)
    expect(lastCompletionModel()).toBe(SOLAR_HANDLE)

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.model).toEqual({
      key: SOLAR_KEY,
      name: 'Solar Pro 4',
      free: true,
    })
    expect(
      sessionFile.runState?.sessionState?.fileContext?.agentTemplates?.[
        'base3-free-catalog'
      ]?.model,
    ).toBe(SOLAR_HANDLE)
  }, 60_000)

  test('a compiled id saved from the fixed list runs its catalog row', async () => {
    const before = captured.length
    const result = await chat({
      prompt: 'hello legacy solar',
      model: FREEBUFF_SOLAR_PRO_4_MODEL_ID,
    })
    expect(result.status).toBe(200)
    const newCalls = captured.slice(before)
    const admission = newCalls.find((c) => c.path === '/api/v1/freebuff/session/admission')
    expect(admission?.headers.get('x-freebuff-model')).toBe(SOLAR_HANDLE)
    expect(lastCompletionModel()).toBe(SOLAR_HANDLE)

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.model).toEqual({
      key: SOLAR_KEY,
      name: 'Solar Pro 4',
      free: true,
    })
  }, 60_000)

  test('missing model field runs the default model', async () => {
    const before = captured.length
    const result = await chat({ prompt: 'hello default' })
    expect(result.status).toBe(200)
    const newCalls = captured.slice(before)
    const admission = newCalls.find((c) => c.path === '/api/v1/freebuff/session/admission')
    expect(admission?.headers.get('x-freebuff-model')).toBe(DEFAULT_HANDLE)
    expect(lastCompletionModel()).toBe(DEFAULT_HANDLE)

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.model).toEqual({
      key: DEFAULT_KEY,
      name: 'DeepSeek V4.1 Flash Fast',
      free: true,
    })
  }, 60_000)

  test('a saved pick no longer in the list falls back to default and says so', async () => {
    const result = await chat({
      prompt: 'hello fallback',
      model: DEFAULT_KEY,
      savedModel: 'm-retired-model',
    })
    expect(result.status).toBe(200)
    expect(result.text).toContain('event: notice')
    expect(result.text).toContain('m-retired-model')
    expect(result.text).toContain(
      'is no longer available. This reply uses DeepSeek V4.1 Flash Fast.',
    )
    expect(lastCompletionModel()).toBe(DEFAULT_HANDLE)

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.model?.key).toBe(DEFAULT_KEY)
    const notes = (sessionFile.messages || []).flatMap((m) =>
      (m.segments || []).filter((s) => s.type === 'note').map((s) => s.text || ''),
    )
    expect(
      notes.some((note) => note.includes('m-retired-model') && note.includes('DeepSeek V4.1 Flash Fast')),
    ).toBe(true)
  }, 60_000)

  test('a second turn in the same session can switch model and updates the session', async () => {
    const first = await chat({ prompt: 'turn one default' })
    expect(first.status).toBe(200)
    const firstFile = await readSessionFile(first.id)
    expect(firstFile.model?.key).toBe(DEFAULT_KEY)
    expect(
      firstFile.runState?.sessionState?.fileContext?.agentTemplates?.[
        'base3-free-catalog'
      ]?.model,
    ).toBe(DEFAULT_HANDLE)

    const before = captured.length
    const second = await chat({
      prompt: 'turn two solar',
      sessionId: first.id,
      model: SOLAR_KEY,
    })
    expect(second.status).toBe(200)
    const newCalls = captured.slice(before)
    const admission = newCalls.find((c) => c.path === '/api/v1/freebuff/session/admission')
    expect(admission?.headers.get('x-freebuff-model')).toBe(SOLAR_HANDLE)
    expect(lastCompletionModel()).toBe(SOLAR_HANDLE)

    const secondFile = await readSessionFile(first.id)
    expect(secondFile.model).toEqual({
      key: SOLAR_KEY,
      name: 'Solar Pro 4',
      free: true,
    })
    expect(
      secondFile.runState?.sessionState?.fileContext?.agentTemplates?.[
        'base3-free-catalog'
      ]?.model,
    ).toBe(SOLAR_HANDLE)
  }, 60_000)
})
