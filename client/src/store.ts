import { readdir, readFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { RunState } from '@codebuff/sdk'

/**
 * Saved chat sessions: one JSON file per session in `.data/sessions`
 * inside the client folder. The folder is created on demand.
 */

export interface ToolCounts {
  command: number
  read: number
  edit: number
  list: number
  search: number
  web: number
  other: number
}

export type AgentSegment =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; name: string; detail: string; result?: string }
  | { type: 'note'; text: string; kind: 'notice' | 'error' }

export type StoredMessage =
  | { role: 'user'; text: string; at: string }
  | {
      role: 'agent'
      at: string
      segments: AgentSegment[]
      counts: ToolCounts
    }

export interface SessionModel {
  /** Catalog key or compiled model id the session last ran on. */
  key: string
  /** Full model name at the time of the run. */
  name: string
  /** True when the model was not metered by a paid pool or paid plan. */
  free: boolean
}

export interface SessionRecord {
  id: string
  title: string
  project: string
  createdAt: string
  updatedAt: string
  messages: StoredMessage[]
  /** Engine conversation state, kept so the chat can resume after a restart. */
  runState?: RunState
  /** The model this session last ran on, so it reopens on that model. */
  model?: SessionModel
  /** The effort this session last ran at, so it reopens on that effort. */
  effort?: string
}

export interface SessionSummary {
  id: string
  title: string
  project: string
  updatedAt: string
  running: boolean
}

export interface SessionView {
  id: string
  title: string
  project: string
  createdAt: string
  updatedAt: string
  messages: StoredMessage[]
  running: boolean
  model?: SessionModel
  effort?: string
}

export const DATA_DIR = path.join(import.meta.dir, '..', '.data', 'sessions')

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/
/** One write chain per session, so saves land in order. */
const writeQueues = new Map<string, Promise<void>>()

export function isValidSessionId(id: string): boolean {
  return ID_PATTERN.test(id)
}

export function zeroCounts(): ToolCounts {
  return { command: 0, read: 0, edit: 0, list: 0, search: 0, web: 0, other: 0 }
}

function sessionFile(id: string): string {
  return path.join(DATA_DIR, `${id}.json`)
}

const EFFORT_WORDS = new Set([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
])

function readStoredEffort(value: unknown): string | undefined {
  const word = String(value ?? '').trim().toLowerCase()
  return word && EFFORT_WORDS.has(word) ? word : undefined
}

function readStoredModel(value: unknown): SessionModel | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as { key?: unknown; name?: unknown; free?: unknown }
  if (typeof raw.key !== 'string' || !raw.key.trim()) return undefined
  return {
    key: raw.key,
    name: typeof raw.name === 'string' && raw.name ? raw.name : raw.key,
    free: raw.free === true,
  }
}

export async function readSession(id: string): Promise<SessionRecord | null> {
  if (!isValidSessionId(id)) return null
  let raw: string
  try {
    raw = await readFile(sessionFile(id), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    console.error(`Could not read session ${id}:`, error)
    return null
  }

  try {
    const data = JSON.parse(raw) as Partial<SessionRecord>
    if (!data || data.id !== id) return null
    const now = new Date().toISOString()
    const model = readStoredModel(data.model)
    const effort = readStoredEffort(data.effort)
    return {
      id,
      title: typeof data.title === 'string' && data.title ? data.title : 'New session',
      project: typeof data.project === 'string' ? data.project : '',
      createdAt: typeof data.createdAt === 'string' ? data.createdAt : now,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : now,
      messages: Array.isArray(data.messages) ? data.messages : [],
      ...(data.runState ? { runState: data.runState } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    }
  } catch (error) {
    console.error(`Could not parse session ${id}:`, error)
    return null
  }
}

/** Queue a save. The snapshot is taken now, so later edits cannot leak in. */
export function saveSession(session: SessionRecord): Promise<void> {
  const id = session.id
  if (!isValidSessionId(id)) {
    return Promise.reject(new Error('Invalid session id.'))
  }
  const snapshot = JSON.stringify(session, null, 2)
  const previous = writeQueues.get(id) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(DATA_DIR, { recursive: true })
      const file = sessionFile(id)
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      await writeFile(temp, snapshot, 'utf8')
      await rename(temp, file)
    })
  writeQueues.set(id, next)
  void next
    .finally(() => {
      if (writeQueues.get(id) === next) writeQueues.delete(id)
    })
    .catch(() => {})
  return next
}

export async function flushSession(id: string): Promise<void> {
  const queue = writeQueues.get(id)
  if (queue) await queue.catch(() => {})
}

export async function deleteSessionFile(id: string): Promise<boolean> {
  if (!isValidSessionId(id)) return false
  await flushSession(id)
  try {
    await unlink(sessionFile(id))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function listSessionRecords(): Promise<SessionRecord[]> {
  let names: string[]
  try {
    names = await readdir(DATA_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .map((name) => readSession(name.slice(0, -5))),
  )
  return records.filter((record): record is SessionRecord => record !== null)
}

export function summarize(session: SessionRecord, running: boolean): SessionSummary {
  return {
    id: session.id,
    title: session.title,
    project: session.project,
    updatedAt: session.updatedAt,
    running,
  }
}

export function toSessionView(session: SessionRecord, running: boolean): SessionView {
  return {
    id: session.id,
    title: session.title,
    project: session.project,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: session.messages,
    running,
    ...(session.model ? { model: session.model } : {}),
    ...(session.effort ? { effort: session.effort } : {}),
  }
}
