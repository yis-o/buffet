import { CodebuffClient } from '@codebuff/sdk'
import type { RunState } from '@codebuff/sdk'

import flashAgent from '../../agents/base3-free-deepseek-flash'

/**
 * One chat turn against the engine, on the free DeepSeek Flash agent.
 *
 * The free session must already be claimed (`./session`); the claim's id goes
 * in the run metadata exactly as `tools/probe.ts` sends it.
 */

export interface TurnHandlers {
  /** Text of the reply, in pieces as it arrives. */
  onText: (text: string) => void
  /** A tool the agent is calling, with a short one-line detail. */
  onTool: (name: string, detail: string) => void
  /** A recoverable notice (retry, recovered error). Not a failed turn. */
  onNotice: (message: string) => void
}

export interface TurnOptions extends TurnHandlers {
  token: string
  /** The project folder the agent works in. */
  cwd: string
  prompt: string
  instanceId: string
  signal: AbortSignal
  /** The previous turn's state, so the conversation continues. */
  previousRun?: RunState
}

/** First useful string in a tool call's input, for the page's tool line. */
function toolDetail(input: Record<string, unknown>): string {
  for (const key of ['path', 'file_path', 'command', 'pattern', 'query']) {
    const value = input[key]
    if (typeof value === 'string' && value.length > 0) {
      return value.length > 120 ? `${value.slice(0, 117)}...` : value
    }
  }
  return ''
}

export async function runTurn(options: TurnOptions): Promise<RunState> {
  const client = new CodebuffClient({
    apiKey: options.token,
    cwd: options.cwd,
  })

  return client.run({
    agent: 'base3-free-deepseek-flash',
    prompt: options.prompt,
    agentDefinitions: [flashAgent],
    // Free mode: the same billed path the Freebuff client uses for free roots.
    // No API key of the user's, no paid credits.
    costMode: 'free',
    disableAgentRegistry: true,
    maxAgentSteps: 30,
    signal: options.signal,
    previousRun: options.previousRun,
    extraCodebuffMetadata: {
      freebuff_instance_id: options.instanceId,
      freebuff_multi_session: '1',
      surface: 'cli',
    },
    handleStreamChunk: (chunk) => {
      if (typeof chunk === 'string') options.onText(chunk)
    },
    handleEvent: (event) => {
      if (event.type === 'tool_call') {
        options.onTool(event.toolName, toolDetail(event.input))
      } else if (event.type === 'error') {
        // A `source` means the run is retrying on its own; say so, keep going.
        options.onNotice(
          event.source
            ? `Retrying after a stream problem (${event.source}).`
            : event.message,
        )
      }
    },
  })
}
