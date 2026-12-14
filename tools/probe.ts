#!/usr/bin/env bun

/**
 * A tiny client with no interface. It proves the engine works from source
 * against the hosted Freebuff service with a normal account.
 *
 * What it does:
 *   1. Sets the public build values a release build would carry (hosted prod).
 *   2. Reads the sign-in token the Freebuff CLI saved (the normal login).
 *   3. If there is no token, runs the normal browser sign-in and saves it.
 *   4. Sends one short prompt through the SDK and prints the reply.
 *
 * Run it from the repo root:
 *   bun tools/probe.ts
 */

// These are public build values, not secrets. A release binary has the same
// ones compiled in. The app URL is the hosted Freebuff/Codebuff backend.
process.env.NEXT_PUBLIC_CB_ENVIRONMENT ??= 'prod'
process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ??= 'https://www.codebuff.com'
process.env.NEXT_PUBLIC_SUPPORT_EMAIL ??= 'support@freebuff.com'
process.env.NEXT_PUBLIC_POSTHOG_API_KEY ??= 'disabled'
process.env.NEXT_PUBLIC_POSTHOG_HOST_URL ??= 'https://us.i.posthog.com'
process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ??= 'disabled'
process.env.NEXT_PUBLIC_STRIPE_CUSTOMER_PORTAL ??= 'https://freebuff.com'
process.env.NEXT_PUBLIC_WEB_PORT ??= '3000'

import { randomBytes, randomUUID } from 'node:crypto'

const PROMPT = 'Reply with exactly this text and nothing else: probe-ok'

async function getToken(): Promise<string | null> {
  const auth = await import('../cli/src/utils/auth')
  // Loads a token from the OS keychain into memory when one lives there.
  await auth.loadStoredAuthToken()
  return auth.getAuthToken() ?? null
}

/** The normal Freebuff sign-in: print a freebuff.com URL, poll until approved. */
async function signIn(): Promise<string> {
  const { generateLoginUrl, pollLoginStatus } = await import(
    '../cli/src/login/login-flow'
  )
  const { LOGIN_WEBSITE_URL } = await import('../cli/src/login/constants')
  const { saveUserCredentials } = await import('../cli/src/utils/auth')
  const { logger } = await import('../cli/src/utils/logger')

  // The same shape the CLI's legacy fallback mints (fingerprint.ts).
  const fingerprintId = `codebuff-cli-${randomBytes(6)
    .toString('base64url')
    .slice(0, 8)}`
  const login = await generateLoginUrl(
    { logger },
    { baseUrl: LOGIN_WEBSITE_URL, fingerprintId, via: 'plain_command' },
  )

  console.log('\nSign in to Freebuff in your browser:\n')
  console.log(login.loginUrl)
  console.log('\nWaiting for sign-in...\n')

  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms))
  const result = await pollLoginStatus(
    { sleep, logger },
    {
      baseUrl: LOGIN_WEBSITE_URL,
      fingerprintId,
      fingerprintHash: login.fingerprintHash,
      expiresAt: login.expiresAt,
      via: 'plain_command',
    },
  )

  if (result.status !== 'success') {
    throw new Error(`Sign-in did not finish (${result.status}).`)
  }

  const user = result.user as Parameters<typeof saveUserCredentials>[0]
  saveUserCredentials(user)
  if (!user.authToken) throw new Error('Sign-in returned no token.')
  console.log(`Signed in as ${user.email}\n`)
  return user.authToken
}

async function main(): Promise<void> {
  const token = (await getToken()) ?? (await signIn())

  const { CodebuffClient } = await import('@codebuff/sdk')
  const { default: flashAgent } = await import(
    '../agents/base3-free-deepseek-flash'
  )
  const {
    FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
    FREEBUFF_INSTANCE_HEADER,
    FREEBUFF_MODEL_HEADER,
    FREEBUFF_MULTI_SESSION_HEADER,
    FREEBUFF_PURCHASE_CONTINUITY_HEADER,
    FREEBUFF_SESSION_ADMISSION_PATH,
    FREEBUFF_WALLET_SPEND_LIMIT_HEADER,
  } = await import('@codebuff/common/constants/freebuff-models')
  const { FREEBUFF_CLI_CLAIM_PREFIX, FREEBUFF_DESKTOP_ATTEMPT_HEADER } =
    await import('@codebuff/common/constants/freebuff-desktop-sessions')

  const base = (process.env.NEXT_PUBLIC_CODEBUFF_APP_URL ?? '').replace(
    /\/$/,
    '',
  )

  /**
   * Claim a free session. This is the one step the SDK does not do itself:
   * the hosted free tier answers a completions call with
   * `waiting_room_required` until a client claims a slot. Same POST the
   * Freebuff client makes, with the shared header names.
   */
  const admit = async (): Promise<string> => {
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

  const instanceId = await admit()
  console.log('Free session claimed. Sending one prompt...\n')

  const client = new CodebuffClient({
    apiKey: token,
    cwd: process.cwd(),
  })

  let streamedText = ''
  let sawError = false

  const result = await client.run({
    agent: 'base3-free-deepseek-flash',
    prompt: PROMPT,
    agentDefinitions: [flashAgent],
    // Free mode: the same billed path the Freebuff client uses for free roots.
    // No API key, no paid credits.
    costMode: 'free',
    disableAgentRegistry: true,
    maxAgentSteps: 6,
    extraCodebuffMetadata: {
      freebuff_instance_id: instanceId,
      freebuff_multi_session: '1',
      surface: 'cli',
    },
    handleStreamChunk: (chunk) => {
      if (typeof chunk === 'string') {
        streamedText += chunk
        process.stdout.write(chunk)
      }
    },
    handleEvent: (event) => {
      if (event.type === 'tool_call') {
        process.stdout.write(`\n[tool] ${event.toolName}\n`)
      } else if (event.type === 'error') {
        sawError = true
        process.stderr.write(`\n[error] ${event.message}\n`)
      }
    },
  })

  // Release this probe's own claim; ignore a refusal.
  await fetch(`${base}/api/v1/freebuff/session`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
      [FREEBUFF_INSTANCE_HEADER]: instanceId,
    },
  }).catch(() => {})

  console.log('\n\n--- result ---')
  if (result.output.type === 'error') {
    console.log(`run failed: ${result.output.message}`)
    process.exitCode = 1
    return
  }
  const finalText =
    result.output.type === 'lastMessage' ? result.output.message : ''
  const printed = (streamedText || finalText).trim()
  console.log(`reply: ${printed || '(no text)'}`)
  console.log(`trace: ${result.traceSessionId}`)
  process.exitCode = sawError && !printed ? 1 : 0
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
