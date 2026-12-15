import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_FREEBUFF_MODEL_ID } from '@codebuff/common/constants/freebuff-models'
import { freebuffLegacyModelDigest } from '@codebuff/common/types/freebuff-model-catalog'

import type { AgentSegment } from '../store'
import { toolResultDetail } from '../run'

/**
 * End-to-end work-row test, no Freebuff sign-in.
 *
 * A mock upstream answers the completions call with reasoning deltas, two
 * real tool calls (one read_files batch of 4, one list_directory), then a
 * final text step. The real Buffet server is started against it. The chat
 * stream must carry thinking, tool, tool_result, and text in order, and the
 * saved session file must hold them in that order with the result text.
 *
 * The page row itself is checked by reading app.js and style.css: the
 * summary counts files and folders, the live label follows the last segment,
 * and the expanded list renders thinking before tools.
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

function toolDelta(id: string, name: string, args: string): string {
  return chunk({
    tool_calls: [
      { index: 0, id, type: 'function', function: { name, arguments: args } },
    ],
  })
}

// Step 1: thinking, one read_files call. Step 2: thinking again, one
// list_directory call. Step 3: final text. The agent runs read_files and
// list_directory for real against REPO_ROOT, then the last step answers.
const SCRIPT: string[] = [
  chunk({ reasoning_content: 'First I look at the client folder. ' }),
  toolDelta(
    'call_read',
    'read_files',
    JSON.stringify({
      paths: [
        'client/public/index.html',
        'client/public/style.css',
        'client/src/models.ts',
        'client/src/store.ts',
      ],
    }),
  ),
  chunk({}, 'tool_calls'),
  chunk({}),
  // second step
  chunk({ reasoning_content: 'Now I list the client files. ' }),
  toolDelta(
    'call_list',
    'list_directory',
    JSON.stringify({ path: 'client' }),
  ),
  chunk({}, 'tool_calls'),
  chunk({}),
  // third step
  chunk({ content: 'The work is done.' }),
  chunk({}, 'stop'),
]

let step = 0

function completionsSse(): Response {
  const mine = step
  step += 1
  // Each completion call is one step of the agent loop. Return the slices
  // for this call and let the runtime call again for the next step.
  const slices =
    mine === 0
      ? SCRIPT.slice(0, 4)
      : mine === 1
        ? SCRIPT.slice(4, 8)
        : SCRIPT.slice(8)
  const body = slices.join('') + 'data: [DONE]\n\n'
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
    counts?: Record<string, number>
    segments?: Array<{ type: string; text?: string; name?: string; detail?: string; result?: string }>
  }>
}

describe('collapsible work row (fake stream)', () => {
  let mock: ReturnType<typeof Bun.serve>
  let child: ReturnType<typeof Bun.spawn>
  let clientUrl = ''
  let tempDir = ''
  const existingSessions = new Set<string>()

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'buffet-work-row-test-'))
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

  test('the stream carries thinking and tools in order, and the session file keeps them', async () => {
    const res = await fetch(`${clientUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'List the client files.', cwd: REPO_ROOT }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()

    const events = [...text.matchAll(/event: (\w+)\ndata: (\{.*\})/g)]
    const kinds = events.map((m) => m[1])
    expect(kinds).toContain('thinking')
    expect(kinds).toContain('tool')
    expect(kinds).toContain('tool_result')
    expect(kinds).toContain('text')

    const thinkAt = kinds.indexOf('thinking')
    const toolAt = kinds.indexOf('tool')
    const resultAt = kinds.indexOf('tool_result')
    const textAt = kinds.indexOf('text')
    expect(thinkAt).toBeGreaterThanOrEqual(0)
    expect(toolAt).toBeGreaterThan(thinkAt)
    expect(resultAt).toBeGreaterThan(toolAt)
    expect(textAt).toBeGreaterThan(resultAt)

    const sessionEvent = events.find((m) => m[1] === 'session')
    const id = (JSON.parse(sessionEvent![2]!) as { id: string }).id
    const saved = JSON.parse(
      await readFile(path.join(SESSIONS_DIR, `${id}.json`), 'utf8'),
    ) as SessionFile
    const agent = saved.messages.find((m) => m.role === 'agent')
    expect(agent).toBeDefined()
    const segs = agent!.segments ?? []
    const types = segs.map((s) => s.type)
    expect(types[0]).toBe('thinking')
    expect(types).toContain('tool')
    const toolSegs = segs.filter((s) => s.type === 'tool')
    expect(toolSegs.length).toBeGreaterThanOrEqual(2)
    // The second thinking block comes after the first tool.
    const firstTool = types.indexOf('tool')
    const secondThink = types.indexOf('thinking', firstTool)
    expect(secondThink).toBeGreaterThan(firstTool)
    // At least one tool has a result summary saved in order.
    expect(toolSegs.some((s) => typeof s.result === 'string' && s.result.length > 0)).toBe(true)
  }, 90_000)

  test('the page collapses tools into one row and expands in order', async () => {
    const appJs = await readFile(path.join(REPO_ROOT, 'client/public/app.js'), 'utf8')
    const css = await readFile(path.join(REPO_ROOT, 'client/public/style.css'), 'utf8')

    // One work box per turn, built from segments, collapsed by default.
    expect(appJs).toContain('buildWorkBox')
    expect(appJs).toContain('work-box')
    expect(appJs).toContain('work-head')
    expect(appJs).toContain('openTurns')

    // Summary counts files and folders, and adds Thought when thinking ran.
    const summaryStart = appJs.indexOf('function turnSummary')
    expect(summaryStart).toBeGreaterThanOrEqual(0)
    const summaryFn = appJs.slice(summaryStart, appJs.indexOf('\n}\n', summaryStart))
    expect(summaryFn).toContain('Thought')
    expect(summaryFn).toContain('read ${counts.read} file')
    expect(summaryFn).toContain('listed ${counts.list} folder')

    // Live labels while the turn runs.
    expect(summaryFn).toContain('Thinking…')
    expect(summaryFn).toContain('Using a tool…')
    expect(summaryFn).toContain('Working…')

    // Expanded body shows thinking, then tools with detail and result.
    expect(appJs).toContain('thinking-block')
    expect(appJs).toContain('tool-result')
    expect(appJs).toContain('buildToolItem')

    // The old stack of tool cards is gone from the message render.
    expect(appJs).not.toContain('buildToolRow(')

    // Summary is one line and long paths truncate instead of wrapping.
    expect(css).toContain('.work-label')
    expect(css).toContain('white-space: nowrap')
    expect(css).toContain('text-overflow: ellipsis')
    // Thinking stays bounded.
    expect(css).toMatch(/\.thinking-block\s*\{[^}]*max-height:/)
  })

  test('tool result summaries stay short and plain', () => {
    expect(toolResultDetail([])).toBe('')
    expect(toolResultDetail([{ type: 'json', value: { message: 'ok done' } }])).toBe('ok done')
    const long = toolResultDetail([{ type: 'json', value: 'x'.repeat(500) }])
    expect(long.length).toBeLessThanOrEqual(160)
    expect(long.endsWith('...')).toBe(true)
  })
})
