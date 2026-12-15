import {
  FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
  LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE,
} from '@codebuff/common/constants/freebuff-models'

/**
 * Claim and release a free session. This is the one step the SDK does not do
 * itself: the hosted free tier answers a completions call with
 * `waiting_room_required` until a client claims a slot. Same POST the Freebuff
 * client makes, with the shared header names, model catalog and device
 * signature support.
 *
 * Shared by `tools/probe.ts` and `client/server.ts` so there is one copy.
 */

/** The plain `/api/v1/freebuff/session` route, used to release a claim. */
export const FREEBUFF_SESSION_PATH = '/api/v1/freebuff/session'

export interface FreeSessionOptions {
  token: string
  /** Hosted backend root. Kept for callers; the CLI helpers use build config. */
  baseUrl?: string
  /** Lets Stop cancel a claim that is still waiting for an answer. */
  signal?: AbortSignal
  /** Catalog key or compiled model id. Omitted: today's DeepSeek default. */
  model?: string
  /** Display name of the chosen model, for log lines and error text. */
  modelName?: string
  /**
   * The effort this turn asks for. Admission sends no effort header (the
   * engine has none); the value rides in the run metadata. Kept here so the
   * logs and the refusal hint can name it.
   */
  effort?: string
}

/** The backend root the session API and the SDK both talk to. */
export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ?? '').replace(/\/$/, '')
}

export async function claimFreeSession(
  options: FreeSessionOptions,
): Promise<string> {
  const runAttempt = async (): Promise<{
    result: Record<string, unknown>
    instanceId?: string
  }> => {
    const { callFreebuffSession, FreebuffSessionRequestError } = await import(
      '../../cli/src/utils/freebuff-session-api'
    )
    const { newFreebuffCliInstanceId } = await import(
      '../../cli/src/utils/freebuff-session-identity'
    )
    const instanceId = newFreebuffCliInstanceId()
    const runModel = options.model ?? FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID
    try {
      const result = await callFreebuffSession('POST', options.token, {
        instanceId,
        multiSession: true,
        model: runModel,
        signal: options.signal,
      })
      const record = result as unknown as Record<string, unknown>
      logAdmission(record, {
        modelName: options.modelName,
        modelId: runModel,
        effort: options.effort,
      })
      return { result: record }
    } catch (error) {
      const isUnavailable410 =
        error instanceof FreebuffSessionRequestError &&
        error.statusCode === 410 &&
        (error.errorCode === 'model_unavailable' ||
          String(error.message).includes('"model_unavailable"'))
      if (isUnavailable410) {
        const record: Record<string, unknown> = {
          status: 'model_unavailable',
        }
        const match = String(error.message).match(/availableHours[^\"]*\"([^\"]*)\"/)
        if (match?.[1]) record.availableHours = match[1]
        const textMatch = String(error.message).match(/message[^\"]*\"([^\"]*)\"/)
        if (textMatch?.[1]) record.message = textMatch[1]
        for (const flag of ['withdrawn', 'requiresSubscription'] as const) {
          if (String(error.message).includes(`"${flag}":true`)) record[flag] = true
        }
        const accessMatch = String(error.message).match(/accessTier[^\"]*\"([^\"]*)\"/)
        if (accessMatch?.[1]) record.accessTier = accessMatch[1]
        const reasonMatch = String(error.message).match(/limitedOfferReason[^\"]*\"([^\"]*)\"/)
        if (reasonMatch?.[1]) record.limitedOfferReason = reasonMatch[1]
        const atMatch = String(error.message).match(/availableAt[^\"]*\"([^\"]*)\"/)
        if (atMatch?.[1]) record.availableAt = atMatch[1]
        logAdmission(record, {
          modelName: options.modelName,
          modelId: runModel,
        })
        return { result: record }
      }
      if (error instanceof FreebuffSessionRequestError) {
        const safeMessage = String(error.message).replace(
          /fbm1\.[A-Za-z0-9._-]+/g,
          '[handle]',
        )
        const readable = limitedFreeMismatchText(safeMessage)
        if (readable !== safeMessage) {
          // The known limited-free refusal, wrapped in a 409 error. Show the
          // readable text to the person; the log keeps the original words.
          throw new Error(readable)
        }
        console.warn(
          `[buffet] admission failed model_key=${runModel} model_name="${options.modelName?.trim() || runModel}" effort=${options.effort?.trim() || 'none'} status=${error.errorCode || 'error'} error_code=${error.errorCode || 'none'} message="${safeMessage}"`,
        )
      }
      throw error
    }
  }

  const first = await runAttempt()
  let result = first.result
  if (String(result.status) === 'model_unavailable' && !options.signal?.aborted) {
    await refreshCatalogOnce()
    result = (await runAttempt()).result
  }

  if (result.status === 'active' && typeof result.instanceId === 'string' && result.instanceId) {
    return result.instanceId
  }

  throw new Error(
    admissionErrorText(result, {
      modelName: options.modelName,
      modelId: options.model,
      effort: options.effort,
    }),
  )
}

/**
 * Readable text for the limited-free refusal. Only the known server sentence
 * (the shared `LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE`) is rewritten, with
 * commas instead of the repeated "or"; any other message passes through
 * unchanged. The names come from that known sentence itself, so the list
 * cannot drift from what the server named. The sentence may arrive alone or
 * wrapped in a `freebuff session POST failed: 409 {...}` one-line error.
 */
export function limitedFreeMismatchText(message: string): string {
  const clean = String(message ?? '').trim()
  if (!clean.includes(LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE)) return clean
  const prefix = 'Limited free access is only available with '
  const names = LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE.slice(prefix.length)
    .replace(/\.$/, '')
    .split(' or ')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!names.length) return clean
  return `This model needs a paid plan. Free models on a limited plan: ${names.join(', ')}.`
}

/**
 * Text for a failed admission. The answer can hold a server message, a note
 * about when the model is open again, or a code. We name the model and say
 * what to do next, and we never show only the bare status word.
 */
export function admissionErrorText(
  result: Record<string, unknown>,
  options: { modelName?: string; modelId?: string; effort?: string } = {},
): string {
  const status = String(result.status || 'unknown')
  const message =
    typeof result.message === 'string' ? result.message.trim() : ''
  const hours =
    typeof result.availableHours === 'string'
      ? result.availableHours.trim()
      : ''
  const detail = limitedFreeMismatchText(message) || hours
  const name =
    options.modelName?.trim() ||
    options.modelId?.trim() ||
    'the model you picked'
  if (status === 'model_unavailable') {
    const base = detail
      ? `Freebuff did not start a session with ${name}. ${detail} Try again, or pick another model.`
      : `Freebuff did not start a session with ${name}. Try again, or pick another model.`
    if (needsPaidPlanHint(detail, options.effort)) {
      return `${base} Tip: pick a lower effort from the effort menu next to the model.`
    }
    return base
  }
  if (detail) return detail
  if (status === 'model_locked') {
    return `Freebuff did not start a session with ${name}. The account is still on another model. Pick that model, or wait for that session to end, then try again.`
  }
  return `Freebuff did not start a session with ${name} (${status.replace(/_/g, ' ')}). Try again, or pick another model.`
}

/**
 * True when the refusal reads as an effort that needs a paid plan, so the
 * one-line hint can point at the effort menu. The server's own words cover
 * most cases ("Max needs a paid plan"); the chosen effort being max/ultra is
 * the fallback signal.
 */
function needsPaidPlanHint(detail: string, effort?: string): boolean {
  if (/needs a paid plan/i.test(detail)) return true
  if (/(max|ultra) needs/i.test(detail)) return true
  const word = String(effort ?? '').trim().toLowerCase()
  return (word === 'max' || word === 'ultra') && /paid plan|effort/i.test(detail)
}

/** One safe log line for an admission result. It never holds a handle or a token. */
export function logAdmission(
  result: unknown,
  options: { modelName?: string; modelId?: string; effort?: string } = {},
): void {
  const record =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {}
  const status = String(record.status ?? 'unknown')
  const message =
    typeof record.message === 'string' ? record.message.trim() : ''
  const hours =
    typeof record.availableHours === 'string'
      ? record.availableHours.trim()
      : ''
  const errorCode =
    typeof record.error === 'string'
      ? record.error.trim()
      : status === 'active'
        ? ''
        : status
  const detail = message || hours || errorCode
  const name =
    options.modelName?.trim() ||
    options.modelId?.trim() ||
    'unknown model'
  const key = options.modelId?.trim() || 'unknown key'
  const effort = options.effort?.trim() || 'none'
  if (status === 'active') {
    console.log(
      `[buffet] admission ok model_key=${key} model_name="${name}" effort=${effort} status=active`,
    )
    return
  }
  const flags = [
    record.withdrawn === true ? 'withdrawn=true' : '',
    record.requiresSubscription === true ? 'requiresSubscription=true' : '',
    typeof record.accessTier === 'string' ? `accessTier=${record.accessTier}` : '',
    typeof record.limitedOfferReason === 'string'
      ? `limitedOfferReason=${record.limitedOfferReason}`
      : '',
    typeof record.availableAt === 'string' ? `availableAt=${record.availableAt}` : '',
  ]
    .filter(Boolean)
    .join(' ')
  console.warn(
        `[buffet] admission failed model_key=${key} model_name="${name}" effort=${effort} status=${status} error_code=${errorCode || 'none'} ${flags} message="${detail}"`,
  )
}

async function refreshCatalogOnce(): Promise<void> {
  try {
    const { getModels } = await import('./models')
    await getModels(true)
  } catch {
    // Admission is the caller. A failed refresh leaves the error to show.
  }
}

/** Give up this client's own claim. A refusal is ignored. */
export async function releaseFreeSession(
  options: FreeSessionOptions & { instanceId: string },
): Promise<void> {
  try {
    const { callFreebuffSession } = await import(
      '../../cli/src/utils/freebuff-session-api'
    )
    await callFreebuffSession('DELETE', options.token, {
      instanceId: options.instanceId,
      multiSession: true,
    })
  } catch {
    // A refusal is ignored, as before.
  }
}
