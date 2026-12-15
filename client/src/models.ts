import {
  DEFAULT_FREEBUFF_MODEL_ID,
  FREEBUFF_MODELS,
  FREEBUFF_PAUSED_FREE_MODEL_IDS,
  FREEBUFF_PRO_ONLY_EVERY_SURFACE_MODEL_IDS,
  SUPPORTED_FREEBUFF_MODELS,
  getFreebuffModelDefaultEffort,
  getFreebuffModelEfforts,
  getFreebuffModelReasoningEffort,
} from '@codebuff/common/constants/freebuff-models'
import {
  FREEBUFF_RETIRED_MODEL_IDS,
  FREEBUFF_UNLISTED_MODEL_IDS,
} from '@codebuff/common/constants/freebuff-model-retirement-schedule'
import {
  findFreebuffCatalogRowForLegacyId,
  freebuffLegacyModelDigest,
  listableFreebuffCatalogRows,
} from '@codebuff/common/types/freebuff-model-catalog'

import type { FreebuffModelCatalog } from '@codebuff/common/types/freebuff-model-catalog'

export interface ModelInfo {
  /** Stable id the page stores and sends back. Catalog key or compiled id. */
  id: string
  /** Full name shown in the menu. */
  name: string
  /** Short name shown on the composer chip. */
  shortName: string
  /** True when the model is not metered by a paid pool or paid plan. */
  free: boolean
  /**
   * Compiled model ids that name this same model. A pick saved before the
   * account catalog (or while the page used the fixed list) can be one of
   * these, so the page can still show and send the right model.
   */
  legacyIds?: string[]
  /**
   * The effort levels this model offers, ascending. Absent: the model sets
   * its own level and the effort menu shows only its fixed level.
   */
  efforts?: string[]
  /** Where this model's effort ladder starts when the user has not picked. */
  defaultEffort?: string
  /** A fixed effort the model always runs at (no ladder). */
  fixedEffort?: string
}

export interface ModelsResponse {
  models: ModelInfo[]
  defaultModel: string
  source: 'account' | 'fixed'
  cacheSeconds: number
  note?: string
}

/** Keep the model list for one minute so page loads do not hit the engine. */
export const MODEL_CACHE_MS = 60_000
export const MODEL_CACHE_SECONDS = Math.round(MODEL_CACHE_MS / 1000)

/** Strip a trailing build date such as "10/17" for the small chip. */
export function shortModelName(name: string): string {
  return String(name || '')
    .replace(/\s+\d{1,2}\/\d{1,2}$/, '')
    .trim()
}

const FIXED_EXCLUDED = new Set<string>([
  ...FREEBUFF_RETIRED_MODEL_IDS,
  ...FREEBUFF_UNLISTED_MODEL_IDS,
  ...FREEBUFF_PAUSED_FREE_MODEL_IDS,
  ...FREEBUFF_PRO_ONLY_EVERY_SURFACE_MODEL_IDS,
])

/**
 * Fixed list for a signed-out page, or when the account catalog is not
 * available. It is the compiled Freebuff catalog with retired, unlisted,
 * paused and paid-plan-only rows removed, so it only offers models a
 * no-plan account can run.
 */
export const FIXED_MODELS: readonly ModelInfo[] = FREEBUFF_MODELS.filter(
  (model) => !FIXED_EXCLUDED.has(model.id),
).map((model) => {
  const ladder = getFreebuffModelEfforts(model.id)
  const fixed = getFreebuffModelReasoningEffort(model.id)
  const ownDefault = getFreebuffModelDefaultEffort(model.id)
  return {
    id: model.id,
    name: model.displayName,
    shortName: shortModelName(model.displayName),
    free: !model.premium,
    ...(ladder && ladder.length > 0
      ? { efforts: [...ladder], ...(ownDefault ? { defaultEffort: ownDefault } : {}) }
      : fixed
        ? { fixedEffort: fixed }
        : {}),
  }
})

const COMPILED_ID_BY_DIGEST: ReadonlyMap<string, string> = new Map(
  SUPPORTED_FREEBUFF_MODELS.map((model) => [
    freebuffLegacyModelDigest(model.id),
    model.id,
  ]),
)

function validEffortWord(value: unknown): string | undefined {
  const word = String(value ?? '').trim().toLowerCase()
  return [
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    'ultra',
  ].includes(word)
    ? word
    : undefined
}

function legacyIdsOfRow(row: { legacyDigests?: string[] }): string[] {
  const ids: string[] = []
  for (const digest of row.legacyDigests ?? []) {
    const id = COMPILED_ID_BY_DIGEST.get(digest)
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

function fixedResponse(): ModelsResponse {
  const defaultModel =
    FIXED_MODELS.find((model) => model.id === DEFAULT_FREEBUFF_MODEL_ID)?.id ??
    FIXED_MODELS[0]?.id ??
    ''
  return {
    models: FIXED_MODELS.map((model) => ({ ...model })),
    defaultModel,
    source: 'fixed',
    cacheSeconds: MODEL_CACHE_SECONDS,
    note: 'Showing the fixed free model list. After sign-in, Freebuff gives your account its own models.',
  }
}

interface CacheEntry {
  token: string
  expiresAt: number
  response: ModelsResponse
}

let cache: CacheEntry | null = null
let pending: { token: string; promise: Promise<ModelsResponse> } | null = null

function accountModels(catalog: FreebuffModelCatalog): {
  response: ModelsResponse
  expiresAt: number
} {
  const rows = listableFreebuffCatalogRows(catalog)
  const models: ModelInfo[] = rows.map((row) => {
    const legacyIds = legacyIdsOfRow(row)
    const fixed = validEffortWord(row.reasoningEffort)
    const ladder = (row.efforts ?? [])
      .map((item) => validEffortWord(item))
      .filter((item): item is string => Boolean(item))
    const ownDefault = validEffortWord(row.defaultEffort)
    return {
      id: row.key,
      name: row.displayName,
      shortName: shortModelName(row.displayName),
      // A locked row needs a paid plan. A premium row uses the paid pool.
      free: row.access === 'open' && !row.premium,
      ...(legacyIds.length > 0 ? { legacyIds } : {}),
      ...(ladder.length > 0
        ? { efforts: ladder, ...(ownDefault ? { defaultEffort: ownDefault } : {}) }
        : fixed
          ? { fixedEffort: fixed }
          : {}),
    }
  })
  const ids = new Set(models.map((model) => model.id))

  const deepseekRow = findFreebuffCatalogRowForLegacyId(
    catalog,
    DEFAULT_FREEBUFF_MODEL_ID,
  )
  const defaultModel =
    (deepseekRow && ids.has(deepseekRow.key) ? deepseekRow.key : '') ||
    (catalog.recommendedKey && ids.has(catalog.recommendedKey)
      ? catalog.recommendedKey
      : '') ||
    models.find((model) => model.free)?.id ||
    models[0]?.id ||
    ''

  const now = Date.now()
  const nextRefresh = Number.isFinite(catalog.refreshAt)
    ? catalog.refreshAt
    : now + MODEL_CACHE_MS
  const expiresAt = Math.max(
    now + 5_000,
    Math.min(now + MODEL_CACHE_MS, nextRefresh),
  )
  return {
    response: {
      models,
      defaultModel,
      source: 'account',
      cacheSeconds: Math.max(1, Math.round((expiresAt - now) / 1000)),
    },
    expiresAt,
  }
}

async function loadModelsForToken(token: string): Promise<{
  response: ModelsResponse
  expiresAt: number
}> {
  const { fetchFreebuffModelCatalog } = await import(
    '../../cli/src/utils/freebuff-model-catalog'
  )
  const { setFreebuffCatalog } = await import(
    '../../cli/src/state/freebuff-catalog-store'
  )

  const result = await fetchFreebuffModelCatalog(token, { timeoutMs: 6_000 })
  if (result.kind === 'ok') {
    const catalog = result.catalog
    setFreebuffCatalog(catalog)
    const loaded = accountModels(catalog)
    if (loaded.response.models.length > 0) return loaded
  }

  setFreebuffCatalog(null)
  return {
    response: fixedResponse(),
    expiresAt: Date.now() + MODEL_CACHE_MS,
  }
}

/**
 * Models the signed-in account may use. The engine catalog is kept for a
 * short time in memory. A signed-out page (or a failed catalog fetch) gets the
 * fixed compiled free list instead.
 */
export async function getModels(force = false): Promise<ModelsResponse> {
  const { readToken } = await import('./auth')
  const auth = await readToken()
  const { setFreebuffCatalog } = await import(
    '../../cli/src/state/freebuff-catalog-store'
  )

  if (!auth.token) {
    setFreebuffCatalog(null)
    cache = null
    pending = null
    return fixedResponse()
  }

  const token = auth.token
  if (!force && cache && cache.token === token && Date.now() < cache.expiresAt) {
    return cache.response
  }
  if (!force && pending && pending.token === token) return pending.promise

  const promise = loadModelsForToken(token)
    .catch(() => {
      setFreebuffCatalog(null)
      return {
        response: fixedResponse(),
        expiresAt: Date.now() + MODEL_CACHE_MS,
      }
    })
    .then((loaded) => {
      cache = {
        token,
        expiresAt: loaded.expiresAt,
        response: loaded.response,
      }
      return loaded.response
    })

  pending = { token, promise }
  void promise.finally(() => {
    if (pending?.promise === promise) pending = null
  })
  return promise
}

export type ModelChoiceResult =
  | { ok: true; model: ModelInfo }
  | { ok: false; error: string }

/**
 * Resolve a model the client sent, or today's default when none was sent.
 * Catalog mode also accepts a compiled model id and maps it through the
 * catalog's legacy digest, so a choice saved before sign-in still works.
 */
export async function resolveModelChoice(
  requested?: string,
): Promise<ModelChoiceResult> {
  const data = await getModels()
  const wanted = String(requested ?? '').trim()
  const target = wanted || data.defaultModel

  let found = data.models.find(
    (model) =>
      model.id === target ||
      (model.legacyIds?.includes(target) ?? false),
  )
  if (!found && data.source === 'account' && wanted) {
    const { getFreebuffCatalog } = await import(
      '../../cli/src/state/freebuff-catalog-store'
    )
    const catalog = getFreebuffCatalog()
    const row = catalog
      ? findFreebuffCatalogRowForLegacyId(catalog, wanted)
      : undefined
    if (row) found = data.models.find((model) => model.id === row.key)
  }

  if (!found) {
    if (!wanted) {
      return { ok: false, error: 'No model is available for this account.' }
    }
    return {
      ok: false,
      error: `The model "${wanted}" is not available for this account. Pick a model from the list.`,
    }
  }
  return { ok: true, model: found }
}
