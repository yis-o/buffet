import { randomUUID } from 'node:crypto'

import {
  FREEBUFF_CLI_CLAIM_PREFIX,
  FREEBUFF_DESKTOP_ATTEMPT_HEADER,
  FREEBUFF_PURCHASE_CONTINUITY_HEADER,
} from '@codebuff/common/constants/freebuff-desktop-sessions'
import {
  FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
  FREEBUFF_INSTANCE_HEADER,
  FREEBUFF_MODEL_HEADER,
  FREEBUFF_MULTI_SESSION_HEADER,
  FREEBUFF_SESSION_ADMISSION_PATH,
  FREEBUFF_WALLET_SPEND_LIMIT_HEADER,
} from '@codebuff/common/constants/freebuff-models'

/**
 * Claim and release a free session. This is the one step the SDK does not do
 * itself: the hosted free tier answers a completions call with
 * `waiting_room_required` until a client claims a slot. Same POST the Freebuff
 * client makes, with the shared header names.
 *
 * Shared by `tools/probe.ts` and `client/server.ts` so there is one copy.
 */

/** The plain `/api/v1/freebuff/session` route, used to release a claim. */
export const FREEBUFF_SESSION_PATH = '/api/v1/freebuff/session'

export interface FreeSessionOptions {
  token: string
  /** Hosted backend root. Defaults to the build's app URL. */
  baseUrl?: string
  /** Lets Stop cancel a claim that is still waiting for an answer. */
  signal?: AbortSignal
}

/** The backend root the session API and the SDK both talk to. */
export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ?? '').replace(/\/$/, '')
}

export async function claimFreeSession(
  options: FreeSessionOptions,
): Promise<string> {
  const { token } = options
  const base = options.baseUrl ?? appBaseUrl()
  const instanceId = `${FREEBUFF_CLI_CLAIM_PREFIX}${randomUUID()}`
  const response = await fetch(`${base}${FREEBUFF_SESSION_ADMISSION_PATH}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      [FREEBUFF_MODEL_HEADER]: FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
      [FREEBUFF_WALLET_SPEND_LIMIT_HEADER]: 'session',
      [FREEBUFF_MULTI_SESSION_HEADER]: '1',
      [FREEBUFF_PURCHASE_CONTINUITY_HEADER]: '1',
      [FREEBUFF_INSTANCE_HEADER]: instanceId,
      [FREEBUFF_DESKTOP_ATTEMPT_HEADER]: instanceId.slice(
        FREEBUFF_CLI_CLAIM_PREFIX.length,
      ),
    },
    signal: options.signal,
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Admission failed (${response.status}):\n${text}`)
  }
  const body = JSON.parse(text) as {
    status?: string
    instanceId?: string
    message?: string
  }
  if (body.status !== 'active' || !body.instanceId) {
    throw new Error(
      `Admission did not start a session (${body.status ?? 'unknown'})` +
        (body.message ? `: ${body.message}` : ''),
    )
  }
  return body.instanceId
}

/** Give up this client's own claim. A refusal is ignored. */
export async function releaseFreeSession(
  options: FreeSessionOptions & { instanceId: string },
): Promise<void> {
  const base = options.baseUrl ?? appBaseUrl()
  await fetch(`${base}${FREEBUFF_SESSION_PATH}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${options.token}`,
      [FREEBUFF_INSTANCE_HEADER]: options.instanceId,
    },
  }).catch(() => {})
}
