import { FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID } from '@codebuff/common/constants/freebuff-models'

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
}

/** The backend root the session API and the SDK both talk to. */
export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ?? '').replace(/\/$/, '')
}

export async function claimFreeSession(
  options: FreeSessionOptions,
): Promise<string> {
  const { callFreebuffSession } = await import(
    '../../cli/src/utils/freebuff-session-api'
  )
  const { newFreebuffCliInstanceId } = await import(
    '../../cli/src/utils/freebuff-session-identity'
  )

  const instanceId = newFreebuffCliInstanceId()
  const result = await callFreebuffSession('POST', options.token, {
    instanceId,
    multiSession: true,
    model: options.model ?? FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
    signal: options.signal,
  })

  if (result.status === 'active' && result.instanceId) {
    return result.instanceId
  }

  const detail =
    'message' in result && typeof result.message === 'string'
      ? result.message.trim()
      : ''
  const status = String(result.status || 'unknown').replace(/_/g, ' ')
  throw new Error(detail || `Freebuff did not start a session (${status}).`)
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
