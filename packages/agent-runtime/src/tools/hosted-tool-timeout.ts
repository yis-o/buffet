import { jsonToolResult } from '@codebuff/common/util/messages'

import type { ToolName } from '@codebuff/common/tools/constants'
import type { CodebuffToolOutput } from '@codebuff/common/tools/list'

/**
 * Hosted (non-local) tools wait on the web API, from this process, with the
 * run's API key as the credential. A refused key, a plan gate, or a job that
 * never answers must still end the tool call: the caller (a browser row, a
 * CLI spinner) must never wait forever. Local file and terminal tools are
 * not listed here; they run on the user's machine and end on their own.
 *
 * Limits match the web API's own waits plus slack: image jobs may resume
 * for up to 5 min (`GENERATE_IMAGE_MAX_WAIT_MS`), so 6 min covers a full
 * wait; the research tools use a 30 s fetch limit, so 45 s covers one call
 * plus its retry. `BUFFET_TOOL_TIMEOUT_MS` and
 * `BUFFET_TOOL_TIMEOUT_<TOOL>_MS` override them (tests set short limits).
 */
export const HOSTED_TOOL_TIMEOUTS_MS: Record<string, number> = {
  generate_image: 360_000,
  web_search: 45_000,
  read_url: 45_000,
  read_docs: 45_000,
  gravity_index: 45_000,
  render_ui: 45_000,
}

export function hostedToolTimeoutMs(
  toolName: string,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const specific = env[`BUFFET_TOOL_TIMEOUT_${toolName.toUpperCase()}_MS`]
  const parsedSpecific = specific ? Number(specific) : NaN
  if (Number.isFinite(parsedSpecific) && parsedSpecific > 0)
    return parsedSpecific
  const general = env.BUFFET_TOOL_TIMEOUT_MS
  const parsedGeneral = general ? Number(general) : NaN
  if (Number.isFinite(parsedGeneral) && parsedGeneral > 0) return parsedGeneral
  return HOSTED_TOOL_TIMEOUTS_MS[toolName]
}

export function hostedToolTimeoutMessage(
  toolName: string,
  timeoutMs: number,
): string {
  const seconds = Math.round(timeoutMs / 1000)
  const span =
    seconds >= 60 ? `${Math.floor(seconds / 60)} min` : `${seconds} sec`
  if (toolName === 'generate_image') {
    return `generate_image timed out after ${span}. The image service did not answer in time. Tell the user image generation did not finish, and do not call generate_image again for this request.`
  }
  return `${toolName} timed out after ${span}. The hosted service did not answer in time. Tell the user, and continue without this tool if you can.`
}

/**
 * Plain text for a hosted-tool error. A refused sign-in or a plan gate reads
 * as one short sentence for the user, never as engine wording.
 */
export function hostedToolErrorText(
  toolName: string,
  errorMessage: string,
): string {
  if (
    /sign in to generate images/i.test(errorMessage) ||
    /invalid codebuff api key/i.test(errorMessage)
  ) {
    return toolName === 'generate_image'
      ? 'Image generation is not available here. It needs a Codebuff sign-in or a paid plan.'
      : `${toolName} is not available: the hosted service refused the sign-in (invalid or missing API key).`
  }
  if (
    /paid plan|upgrade|plan required|not available on your plan|insufficient credits/i.test(
      errorMessage,
    )
  ) {
    return 'Image generation needs a paid plan.'
  }
  return errorMessage
}

export function withHostedToolTimeout<T extends ToolName>(
  toolName: T,
  run: Promise<{ output: CodebuffToolOutput<T>; creditsUsed?: number }>,
  signal: AbortSignal,
): Promise<{ output: CodebuffToolOutput<T>; creditsUsed?: number }> {
  const timeoutMs = hostedToolTimeoutMs(toolName)
  if (timeoutMs === undefined) return run
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (signal.aborted) {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error('Aborted'),
        )
        return
      }
      reject(new Error(hostedToolTimeoutMessage(toolName, timeoutMs)))
    }, timeoutMs)
  })
  return Promise.race([run, timedOut])
    .catch((error: unknown) => {
      if (signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      return {
        output: jsonToolResult({
          errorMessage: hostedToolErrorText(toolName, message),
        }) as CodebuffToolOutput<T>,
      }
    })
    .finally(() => {
      if (timer) clearTimeout(timer)
    })
}
