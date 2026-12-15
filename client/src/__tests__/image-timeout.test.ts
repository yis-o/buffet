import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_FREEBUFF_MODEL_ID } from '@codebuff/common/constants/freebuff-models'
import { freebuffLegacyModelDigest } from '@codebuff/common/types/freebuff-model-catalog'
import {
  HOSTED_TOOL_TIMEOUTS_MS,
  hostedToolErrorText,
  hostedToolTimeoutMessage,
  hostedToolTimeoutMs,
} from '@codebuff/agent-runtime/tools/tool-executor'

import { toolResultDetail } from '../run'

/**
 * Piece 14: generate_image must end, never hang.
 *
 * A mock upstream stands in for the Freebuff backend (catalog, admission,
 * completions, agent runs) and for the image host. The real Buffet server
 * runs against it.
 *
 * Test A: the image host answers fast with the sign-in refusal the real
 * host sends for a Freebuff token. The stream must show a plain error and
 * the turn must end.
 *
 * Test B: the image host never answers. With a short host timeout the
 * generate_image call must still end with the timeout message.
 *
 * The model script is the same shape in both tests: step 1 calls
 * generate_image, step 2 (after the tool result) answers in text. The
 * second-step text quotes the tool result, so the test can see that the
 * model received the error, not a hang.
 */

const REPO_ROOT = path.resolve(import.meta.dir, '../../..')
const SESSIONS_DIR = path.join(REPO_ROOT, 'client', '.data', 'sessions')

const DEFAULT_KEY = 'm-default'
const DEFAULT_HANDLE = 'fbm1.default-handle'

function catalogBody() {
  const now = Date.now()
  return {
    protocol: 1,
    version: 'test',
    issuedAt: now,
    refreshAt: now + 60_000,
    fetchId: 'fetch-test-1',
    plansUrl: 'https://freebuff.com/plans',
    recommendedKey: DEFAULT_KEY,
    rows: [
      {
        key: DEFAULT_KEY,
        handle: DEFAULT_HANDLE,
        displayName: 'DeepSeek V4.1 Flash Fast',
        tagline: '',
        badges: [],
        multimodal: false,
        premium: false,
        dataUse: 'service',
        access: 'open',
        sortOrder: 1,
        legacyDigests: [freebuffLegacyModelDigest(DEFAULT_FREEBUFF_MODEL_ID)],
      },
    ],
  }
}

function chunk(partial: Record<string, unknown>, finish?: string): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'test-model',
    choices: [{ index: 0, delta: partial, finish_reason: finish ?? null }],
  })}\n\n`
}

let completionsStep = 0

// Step 1: generate_image. Step 2+: final text that repeats what the tool
// returned, read back from the tool result in the request history.
function completionsSse(): Response {
  completionsStep += 1
  if (completionsStep === 1) {
    const body =
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_img',
            type: 'function',
            function: {
              name: 'generate_image',
              arguments: JSON.stringify({ prompt: 'Buffy the robot cat', aspect_ratio: '1:1' }),
            },
          },
        ],
      }) +
      chunk({}, 'tool_calls') +
      'data: [DONE]\n\n'
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  const body =
    chunk({ content: 'The image tool said: see the result above. I will stop here.' }) +
    chunk({}, 'stop') +
    'data: [DONE]\n\n'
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
  messages: Array<{
    role: string
    segments?: Array<{ type: string; text?: string; name?: string; detail?: string; result?: string }>
  }>
}

describe('hosted tool timeouts (unit)', () => {
  test('generate_image has a limit that covers a full job wait', () => {
    expect(HOSTED_TOOL_TIMEOUTS_MS.generate_image).toBeGreaterThanOrEqual(300_000)
    expect(hostedToolTimeoutMs('generate_image', {})).toBe(360_000)
    expect(hostedToolTimeoutMs('generate_image', { BUFFET_TOOL_TIMEOUT_GENERATE_IMAGE_MS: '1500' })).toBe(1500)
    expect(hostedToolTimeoutMs('web_search', { BUFFET_TOOL_TIMEOUT_MS: '2000' })).toBe(2000)
    expect(hostedToolTimeoutMs('read_files', {})).toBeUndefined()
  })

  test('timeout and sign-in errors read as plain sentences', () => {
    expect(hostedToolTimeoutMessage('generate_image', 1500)).toContain('timed out')
    expect(hostedToolTimeoutMessage('generate_image', 1500)).toContain('did not answer in time')
    expect(hostedToolErrorText('generate_image', 'Sign in to generate images.')).toContain(
      'not available here',
    )
    expect(hostedToolErrorText('generate_image', 'Invalid Codebuff API key')).toContain('paid plan')
    expect(hostedToolErrorText('generate_image', 'Image generation needs a paid plan to continue')).toContain(
      'paid plan',
    )
    expect(hostedToolErrorText('web_search', 'Invalid Codebuff API key')).toContain('refused the sign-in')
    expect(hostedToolErrorText('web_search', 'something else broke')).toBe('something else broke')
  })

  test('tool result summaries show the error text', () => {
    expect(
      toolResultDetail([{ type: 'json', value: { errorMessage: 'Image generation timed out.' } }]),
    ).toBe('Image generation timed out.')
  })
})

describe('generate_image ends with a fake backend (no sign-in)', () => {
  let mock: ReturnType<typeof Bun.serve>
  let child: ReturnType<typeof Bun.spawn>
  let clientUrl = ''
  let tempDir = ''
  let mode: 'refuse' | 'hang' = 'refuse'
  const existingSessions = new Set<string>()

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'buffet-image-test-'))
    try {
      for (const name of await readdir(SESSIONS_DIR)) existingSessions.add(name)
    } catch {}

    const catalog = catalogBody()
    mock = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const url = new URL(request.url)
        await request.arrayBuffer().catch(() => {})
        if (url.pathname === '/api/v1/freebuff/models') return Response.json(catalog)
        if (url.pathname === '/api/v1/freebuff/session/admission' && request.method === 'POST') {
          return Response.json({ status: 'active', instanceId: 'cli-test-instance' })
        }
        if (url.pathname.startsWith('/api/v1/freebuff/session')) return Response.json({ status: 'none' })
        if (url.pathname === '/api/v1/me') return Response.json({ id: 'test-user' })
        if (url.pathname === '/api/v1/agent-runs') return Response.json({ runId: 'run-test-1' })
        if (url.pathname.startsWith('/api/v1/chat/completions')) return completionsSse()
        if (url.pathname === '/api/v1/generate-image') {
          if (mode === 'hang') {
            // Never answer: hold the request open.
            return new Promise<Response>(() => {})
          }
          return Response.json({ error: 'Sign in to generate images.' }, { status: 401 })
        }
        return Response.json({})
      },
    })
    const baseUrl = `http://127.0.0.1:${mock.port}`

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
        // Short hosted-tool limit so the hang test ends in seconds.
        BUFFET_TOOL_TIMEOUT_GENERATE_IMAGE_MS: '1500',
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

  async function runChat(): Promise<{ text: string; id: string }> {
    completionsStep = 0
    const res = await fetch(`${clientUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Generate an image of Buffy.', cwd: REPO_ROOT }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    const events = [...text.matchAll(/event: (\w+)\ndata: (\{.*\})/g)]
    const sessionEvent = events.find((m) => m[1] === 'session')
    const id = (JSON.parse(sessionEvent![2]!) as { id: string }).id
    return { text, id }
  }

  test('a refused image call shows the plain error and the turn ends', async () => {
    mode = 'refuse'
    const started = Date.now()
    const { text, id } = await runChat()
    expect(Date.now() - started).toBeLessThan(30_000)

    const events = [...text.matchAll(/event: (\w+)\ndata: (\{.*\})/g)]
    const kinds = events.map((m) => m[1])
    expect(kinds).toContain('tool')
    expect(kinds).toContain('tool_result')
    expect(kinds).toContain('text')

    const resultEvent = events.find((m) => m[1] === 'tool_result')
    const result = JSON.parse(resultEvent![2]!) as { name: string; detail: string }
    expect(result.name).toBe('generate_image')
    expect(result.detail).toContain('not available here')

    const saved = JSON.parse(
      await readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8'),
    ) as SessionFile
    const agent = saved.messages.find((m) => m.role === 'agent')
    const toolSegs = (agent!.segments ?? []).filter((s) => s.type === 'tool')
    expect(toolSegs.length).toBeGreaterThanOrEqual(1)
    expect(toolSegs.some((s) => (s.result ?? '').includes('not available here'))).toBe(true)
  }, 60_000)

  test('an image call that never answers ends with the timeout message', async () => {
    mode = 'hang'
    const started = Date.now()
    const { text, id } = await runChat()
    const elapsed = Date.now() - started
    expect(elapsed).toBeLessThan(20_000)

    const events = [...text.matchAll(/event: (\w+)\ndata: (\{.*\})/g)]
    const kinds = events.map((m) => m[1])
    expect(kinds).toContain('tool_result')
    expect(kinds).toContain('text')

    const resultEvent = events.find((m) => m[1] === 'tool_result')
    const result = JSON.parse(resultEvent![2]!) as { name: string; detail: string }
    expect(result.name).toBe('generate_image')
    expect(result.detail).toContain('timed out')

    const saved = JSON.parse(
      await readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8'),
    ) as SessionFile
    const agent = saved.messages.find((m) => m.role === 'agent')
    const toolSegs = (agent!.segments ?? []).filter((s) => s.type === 'tool')
    expect(toolSegs.some((s) => (s.result ?? '').includes('timed out'))).toBe(true)
  }, 60_000)
})
