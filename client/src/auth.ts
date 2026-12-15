/**
 * Where the web client gets its Freebuff token.
 *
 * It uses the normal Freebuff sign-in first: the same `cli/` helpers the CLI
 * and `tools/probe.ts` use (OS keychain, then the saved credentials file).
 * When those are not usable it reads `FREEBUFF_TOKEN` from the environment.
 * It never signs in by itself and never writes credentials.
 */

export type TokenSource = 'saved sign-in' | 'FREEBUFF_TOKEN'

export interface TokenResult {
  token: string | null
  source: TokenSource | null
  /** What to tell the owner when there is no token. */
  detail?: string
}

export async function readToken(): Promise<TokenResult> {
  try {
    const auth = await import('../../cli/src/utils/auth')
    // Loads a token from the OS keychain into memory when one lives there.
    await auth.loadStoredAuthToken()
    const token = auth.getAuthToken()
    if (token) return { token, source: 'saved sign-in' }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const envToken = process.env.FREEBUFF_TOKEN?.trim()
    if (envToken) return { token: envToken, source: 'FREEBUFF_TOKEN' }
    return { token: null, source: null, detail: `The cli/ token helpers failed: ${detail}` }
  }

  const envToken = process.env.FREEBUFF_TOKEN?.trim()
  if (envToken) return { token: envToken, source: 'FREEBUFF_TOKEN' }

  return {
    token: null,
    source: null,
    detail:
      'No saved Freebuff sign-in and no FREEBUFF_TOKEN. Run "bun tools/probe.ts" once to sign in, or set FREEBUFF_TOKEN.',
  }
}
