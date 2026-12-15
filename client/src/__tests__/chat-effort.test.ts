import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_FREEBUFF_MODEL_ID } from '@codebuff/common/constants/freebuff-models'
import { freebuffLegacyModelDigest } from '@codebuff/common/types/freebuff-model-catalog'

import { DEFAULT_BUFFET_EFFORT, resolveEffortChoice } from '../efforts'

/**
 * End-to-end effort choice test that needs no Freebuff sign-in.
 *
 * A mock upstream stands in for the Freebuff backend. The catalog rows carry
 * effort ladders (DeepSeek: minimal/low/high/max; the solar row's own default
 * is max). Each chat request must send the resolved effort in the completions
 * run metadata as `freebuff_reasoning_effort`, save it in the session file,
 * and return it when the saved session is read back. An unknown effort word
 * is a 400.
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
    efforts: string[],
    defaultEffort: string,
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
    efforts,
    defaultEffort,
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
        ['minimal', 'low', 'high', 'max'],
        'high',
      ),
      // The model's own default is max; Buffet must not ask for max by default.
      row(
        SOLAR_KEY,
        SOLAR_HANDLE,
        'Solar Pro 4',
        2,
        'upstage/solar-pro4',
        ['low', 'medium', 'high', 'xhigh', 'max'],
        'max',
      ),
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
  effort?: string
  model?: { key: string; name: string; free: boolean }
}

function sentEffort(body: string): string | undefined {
  const key = '"freebuff_reasoning_effort":"'
  const at = body.indexOf(key)
  if (at < 0) return undefined
  const rest = body.slice(at + key.length)
  const end = rest.indexOf('"')
  return end >= 0 ? rest.slice(0, end) : undefined
}

describe('effort resolver (unit)', () => {
  test('the Buffet default is high, a free level', () => {
    expect(DEFAULT_BUFFET_EFFORT).toBe('high')
  })

  test('no effort sent resolves to high even when the model default is max', () => {
    const result = resolveEffortChoice(undefined, {
      name: 'Solar Pro 4',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
    })
    expect(result).toEqual({ ok: true, effort: 'high' })
  })

  test('an unknown effort word is an error', () => {
    const result = resolveEffortChoice('gigantic', {
      name: 'Solar Pro 4',
      efforts: ['low', 'high'],
    })
    expect(result.ok).toBe(false)
  })

  test('a known word the model does not offer clamps down with a note', () => {
    const result = resolveEffortChoice('xhigh', {
      name: 'DeepSeek V4.1 Flash Fast',
      efforts: ['minimal', 'low', 'high', 'max'],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.effort).toBe('high')
      expect(result.note).toContain('xhigh')
    }
  })
})

describe('POST /api/chat effort choice', () => {
  let mock: ReturnType<typeof Bun.serve>
  let child: ReturnType<typeof Bun.spawn>
  let clientUrl = ''
  let tempDir = ''
  const captured: Captured[] = []
  const existingSessions = new Set<string>()

  function lastCompletion(): Captured | undefined {
    return [...captured]
      .reverse()
      .find((c) => c.path.startsWith('/api/v1/chat/completions'))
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
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'buffet-effort-test-'))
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
        captured.push({ method: request.method, path: url.pathname, headers: request.headers, body: raw })
        if (url.pathname === '/api/v1/freebuff/models') return Response.json(catalog)
        if (url.pathname === '/api/v1/freebuff/session/admission' && request.method === 'POST') {
          return Response.json({ status: 'active', instanceId: 'cli-test-instance' })
        }
        if (url.pathname.startsWith('/api/v1/freebuff/session')) return Response.json({ status: 'none' })
        if (url.pathname === '/api/v1/me') return Response.json({ id: 'test-user' })
        if (url.pathname === '/api/v1/agent-runs') return Response.json({ runId: 'run-test-1' })
        if (url.pathname.startsWith('/api/v1/chat/completions')) {
          return completionsSse('Hello at the chosen effort.')
        }
        return Response.json({})
      },
    })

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
        NEXT_PUBLIC_CODEBUFF_APP_URL: `http://127.0.0.1:${mock.port}`,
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
    try {
      for (const name of await readdir(SESSIONS_DIR)) {
        if (!existingSessions.has(name)) {
          await rm(path.join(SESSIONS_DIR, name), { force: true }).catch(() => {})
        }
      }
    } catch {}
  })

  test('a chosen non-default effort reaches the run request and the session file', async () => {
    const result = await chat({ prompt: 'hello low effort', model: SOLAR_KEY, effort: 'low' })
    expect(result.status).toBe(200)
    const body = lastCompletion()?.body ?? ''
    expect(sentEffort(body)).toBe('low')

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.effort).toBe('low')
    expect(sessionFile.model?.key).toBe(SOLAR_KEY)
  }, 60_000)

  test('the default effort is the free one (high), not the model max default', async () => {
    const result = await chat({ prompt: 'hello default effort', model: SOLAR_KEY })
    expect(result.status).toBe(200)
    expect(sentEffort(lastCompletion()?.body ?? '')).toBe('high')

    const sessionFile = await readSessionFile(result.id)
    expect(sessionFile.effort).toBe('high')
  }, 60_000)

  test('per-session effort is saved and restored on read-back', async () => {
    const first = await chat({ prompt: 'save my effort', model: SOLAR_KEY, effort: 'medium' })
    expect(first.status).toBe(200)
    expect((await readSessionFile(first.id)).effort).toBe('medium')

    const res = await fetch(`${clientUrl}/api/sessions/${first.id}`)
    expect(res.status).toBe(200)
    const view = (await res.json()) as SessionFile
    expect(view.effort).toBe('medium')
    expect(view.model?.key).toBe(SOLAR_KEY)

    // A later turn on another level replaces the saved value.
    const second = await chat({
      prompt: 'change my effort',
      sessionId: first.id,
      model: SOLAR_KEY,
      effort: 'xhigh',
    })
    expect(second.status).toBe(200)
    expect(sentEffort(lastCompletion()?.body ?? '')).toBe('xhigh')
    expect((await readSessionFile(first.id)).effort).toBe('xhigh')
  }, 60_000)

  test('an invalid effort value gives a 400', async () => {
    const result = await chat({ prompt: 'bad effort', model: SOLAR_KEY, effort: 'gigantic' })
    expect(result.status).toBe(400)
    expect(result.text).toContain('not a known effort')
  }, 60_000)

  test('a non-string effort value gives a 400', async () => {
    const result = await chat({ prompt: 'bad effort type', model: SOLAR_KEY, effort: 42 })
    expect(result.status).toBe(400)
  }, 60_000)
})
