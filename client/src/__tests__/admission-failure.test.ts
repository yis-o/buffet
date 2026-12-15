import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_FREEBUFF_MODEL_ID } from '@codebuff/common/constants/freebuff-models'
import { freebuffLegacyModelDigest } from '@codebuff/common/types/freebuff-model-catalog'

const REPO_ROOT = path.resolve(import.meta.dir, '../../..')
const SESSIONS_DIR = path.join(REPO_ROOT, 'client', '.data', 'sessions')

const DEFAULT_KEY = 'm-default'
const DEFAULT_HANDLE = 'fbm1.default-handle'
const SOLAR_KEY = 'm-solar-mini'
const SOLAR_NAME = 'Solar Mini 4.5'
const SOLAR_HANDLE = 'fbm1.solar-mini-handle'

function catalogBody(refreshAt: number) {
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
    refreshAt,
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
      row(SOLAR_KEY, SOLAR_HANDLE, SOLAR_NAME, 2, 'upstage/solar-mini4'),
    ],
  }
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

describe('admission failure text and retry', () => {
  let mock: ReturnType<typeof Bun.serve>
  let child: ReturnType<typeof Bun.spawn>
  let clientUrl = ''
  let tempDir = ''
  const existingSessions = new Set<string>()
  let admissionCalls = 0
  let admissionModels: Array<string | null> = []

  async function chat(body: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${clientUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: REPO_ROOT, ...body }),
    })
    return res.text()
  }

  async function readSession(id: string) {
    return JSON.parse(await readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8')) as {
      model?: { key: string; name: string; free: boolean }
      messages: Array<{ role: string; segments?: Array<{ type: string; text?: string }> }>
    }
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'buffet-admission-test-'))
    try {
      for (const name of await readdir(SESSIONS_DIR)) existingSessions.add(name)
    } catch {}

    mock = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const url = new URL(request.url)
        await request.arrayBuffer().catch(() => new ArrayBuffer(0))
        if (url.pathname === '/api/v1/freebuff/models') {
          return Response.json(catalogBody(Date.now() + 60_000))
        }
        if (url.pathname === '/api/v1/freebuff/session/admission' && request.method === 'POST') {
          admissionCalls += 1
          admissionModels.push(request.headers.get('x-freebuff-model'))
          if (admissionCalls === 1) {
            return Response.json(
              {
                status: 'model_unavailable',
                requestedModel: SOLAR_HANDLE,
                availableHours: '',
              },
              { status: 410 },
            )
          }
          return Response.json({ status: 'active', instanceId: 'cli-test-instance' })
        }
        if (url.pathname.startsWith('/api/v1/freebuff/session')) {
          return Response.json({ status: 'none' })
        }
        if (url.pathname === '/api/v1/me') return Response.json({ id: 'test-user' })
        if (url.pathname === '/api/v1/agent-runs') return Response.json({ runId: 'run-test-1' })
        if (url.pathname.startsWith('/api/v1/chat/completions')) {
          return completionsSse('Hello after retry.')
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
          await rm(path.join(SESSIONS_DIR, name), { force: true })
        }
      }
    } catch {}
  })

  test('model_unavailable once refreshes the model list and retries once', async () => {
    const text = await chat({ prompt: 'hello retry', model: SOLAR_KEY })
    expect(text).toContain('Hello after retry.')
    expect(text).not.toContain('model unavailable')
    expect(text).not.toContain(SOLAR_HANDLE)
    expect(admissionCalls).toBe(2)
    expect(admissionModels).toEqual([SOLAR_HANDLE, SOLAR_HANDLE])

    const match = text.match(/event: session\ndata: (\{.*\})/)
    expect(match).not.toBeNull()
    const id = (JSON.parse(match![1]!) as { id: string }).id
    const session = await readSession(id)
    expect(session.model?.key).toBe(SOLAR_KEY)
    expect(session.model?.name).toBe(SOLAR_NAME)
  }, 60_000)

  test('a repeated model_unavailable shows a clear error with the model name', async () => {
    const { admissionErrorText } = await import('../session')
    const text = admissionErrorText(
      { status: 'model_unavailable' },
      { modelName: SOLAR_NAME, modelId: SOLAR_KEY },
    )
    expect(text).toContain(SOLAR_NAME)
    expect(text).toContain('did not start a session')
    expect(text).toContain('pick another model')
    expect(text).not.toContain('model unavailable')
  })
})
