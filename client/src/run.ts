import { CodebuffClient } from '@codebuff/sdk'
import type {
  AgentDefinition,
  CodebuffRequestHeadersProvider,
  RunState,
} from '@codebuff/sdk'

import flashAgent from '../../agents/base3-free-deepseek-flash'
import luna6Agent from '../../agents/base3-free-luna-6'
import solarMini4Agent from '../../agents/base3-free-solar-mini4'
import solarPro4Agent from '../../agents/base3-free-solar-pro4'
import museSpark13Agent from '../../agents/base3-free-muse-spark-1-3'
import gpt61TerraAgent from '../../agents/base3-free-gpt-6-1-terra'
import gpt61SolAgent from '../../agents/base3-free-gpt-6-1-sol'
import { FREEBUFF_CLI_CATALOG_ROOT_AGENT_ID } from '@codebuff/common/constants/free-agents'
import {
  DEFAULT_FREEBUFF_MODEL_ID,
  FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
  FREEBUFF_GPT_6_LUNA_MODEL_ID,
  FREEBUFF_GPT_61_SOL_MODEL_ID,
  FREEBUFF_GPT_61_TERRA_MODEL_ID,
  FREEBUFF_MUSE_SPARK_13_CONTRIBUTOR_MODEL_ID,
  FREEBUFF_SOLAR_MINI_4_MODEL_ID,
  FREEBUFF_SOLAR_PRO_4_MODEL_ID,
} from '@codebuff/common/constants/freebuff-models'
import {
  findFreebuffCatalogRowForLegacyId,
  listableFreebuffCatalogRows,
} from '@codebuff/common/types/freebuff-model-catalog'

/**
 * One chat turn against the engine, on the model the user chose.
 *
 * The free session must already be claimed (`./session`); the claim's id goes
 * in the run metadata exactly as `tools/probe.ts` sends it.
 *
 * In catalog mode the root agent is built from the account's catalog row:
 * its `model` field is the row's handle (never persisted), and completions
 * carry the catalog fetch id and device signature. Without a catalog the
 * compiled root for the chosen compiled model id is used.
 */

export interface TurnHandlers {
  /** Text of the reply, in pieces as it arrives. */
  onText: (text: string) => void
  /**
   * The model's thinking text, in pieces as it arrives. The stream carries
   * it live before the tool calls of the same step, so the page can show
   * thinking and tools in the order they happened.
   */
  onThinking?: (text: string) => void
  /** A tool the agent is calling, with a short one-line detail. */
  onTool: (name: string, detail: string, toolCallId: string) => void
  /** A tool's result, matched to its call by id. `detail` is a short summary. */
  onToolResult?: (toolCallId: string, toolName: string, detail: string) => void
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
  /** Catalog key or compiled model id. Omitted: DeepSeek V4.1 Flash. */
  modelId?: string
  /**
   * The reasoning effort for this turn (minimal, low, medium, high, xhigh,
   * max or ultra). Sent in the run metadata as `freebuff_reasoning_effort`,
   * the key the CLI uses, so the server runs the turn at that level.
   */
  effort?: string
}

const COMPILED_MODELS = {
  [FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID]: {
    agentId: 'base3-free-deepseek-flash',
    definition: flashAgent,
  },
  [FREEBUFF_GPT_6_LUNA_MODEL_ID]: {
    agentId: 'base3-free-luna-6',
    definition: luna6Agent,
  },
  [FREEBUFF_SOLAR_MINI_4_MODEL_ID]: {
    agentId: 'base3-free-solar-mini4',
    definition: solarMini4Agent,
  },
  [FREEBUFF_SOLAR_PRO_4_MODEL_ID]: {
    agentId: 'base3-free-solar-pro4',
    definition: solarPro4Agent,
  },
  [FREEBUFF_MUSE_SPARK_13_CONTRIBUTOR_MODEL_ID]: {
    agentId: 'base3-free-muse-spark-1-3',
    definition: museSpark13Agent,
  },
  [FREEBUFF_GPT_61_TERRA_MODEL_ID]: {
    agentId: 'base3-free-gpt-6-1-terra',
    definition: gpt61TerraAgent,
  },
  [FREEBUFF_GPT_61_SOL_MODEL_ID]: {
    agentId: 'base3-free-gpt-6-1-sol',
    definition: gpt61SolAgent,
  },
} as const

const DEFAULT_COMPILED = COMPILED_MODELS[FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID]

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

/**
 * Short one-line summary of a tool result, for the expanded list. Output
 * parts are json or media; json values are read for a plain count or message
 * only, and the text is capped so a big result cannot flood the page.
 */
export function toolResultDetail(output: unknown): string {
  const parts = Array.isArray(output) ? output : []
  const texts: string[] = []
  const walk = (value: unknown, depth: number): void => {
    if (depth > 3 || texts.length > 6) return
    if (typeof value === 'string') {
      if (value.trim()) texts.push(value.trim())
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1)
      return
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      for (const key of ['message', 'error', 'errorMessage', 'output', 'result', 'content', 'files', 'paths', 'entries', 'count']) {
        if (key in record) walk(record[key], depth + 1)
      }
    }
  }
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue
    const record = part as Record<string, unknown>
    if (record.type === 'json') walk(record.value, 0)
    else if (record.type === 'media') texts.push('[media]')
  }
  const joined = texts.join(' ')
  if (!joined) return ''
  const flat = joined.replace(/\s+/g, ' ')
  return flat.length > 160 ? `${flat.slice(0, 157)}...` : flat
}

export async function runTurn(options: TurnOptions): Promise<RunState> {
  const { getFreebuffCatalog } = await import(
    '../../cli/src/state/freebuff-catalog-store'
  )
  const { freebuffCatalogRootAgent } = await import(
    '../../cli/src/utils/freebuff-catalog-agent'
  )
  const { freebuffCatalogCompletionHeaders } = await import(
    '../../cli/src/utils/freebuff-device-key'
  )

  const catalog = getFreebuffCatalog()
  const modelId = options.modelId?.trim() ?? ''

  const client = new CodebuffClient({
    apiKey: options.token,
    cwd: options.cwd,
  })

  let runModel:
    | {
        agent: string
        agentDefinitions: AgentDefinition[]
        requestHeaders?: CodebuffRequestHeadersProvider
        compressRequestBodies?: boolean
      }
    | undefined

  if (catalog) {
    const rows = listableFreebuffCatalogRows(catalog)
    const row =
      rows.find((item) => item.key === modelId) ??
      (modelId
        ? findFreebuffCatalogRowForLegacyId(catalog, modelId)
        : undefined) ??
      findFreebuffCatalogRowForLegacyId(catalog, DEFAULT_FREEBUFF_MODEL_ID) ??
      rows.find((item) => item.access === 'open') ??
      rows[0]
    if (row) {
      runModel = {
        agent: FREEBUFF_CLI_CATALOG_ROOT_AGENT_ID,
        agentDefinitions: [freebuffCatalogRootAgent(row)],
        requestHeaders: async (request) =>
          freebuffCatalogCompletionHeaders(options.token, request),
        compressRequestBodies: true,
      }
    }
  }

  if (!runModel) {
    const compiled =
      COMPILED_MODELS[modelId as keyof typeof COMPILED_MODELS] ??
      DEFAULT_COMPILED
    runModel = {
      agent: compiled.agentId,
      agentDefinitions: [compiled.definition],
    }
  }

  return client.run({
    agent: runModel.agent,
    prompt: options.prompt,
    agentDefinitions: runModel.agentDefinitions,
    ...(runModel.requestHeaders
      ? { requestHeaders: runModel.requestHeaders }
      : {}),
    ...(runModel.compressRequestBodies
      ? { compressRequestBodies: true }
      : {}),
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
      ...(options.effort
        ? { freebuff_reasoning_effort: options.effort }
        : {}),
    },
    handleStreamChunk: (chunk) => {
      if (typeof chunk === 'string') options.onText(chunk)
      else if (chunk.type === 'reasoning_chunk') options.onThinking?.(chunk.chunk)
      // Subagent text is not the root reply; the page shows root thinking
      // and tools only.
    },
    handleEvent: (event) => {
      if (event.type === 'tool_call') {
        options.onTool(event.toolName, toolDetail(event.input), event.toolCallId)
      } else if (event.type === 'tool_result') {
        options.onToolResult?.(
          event.toolCallId,
          event.toolName,
          toolResultDetail(event.output),
        )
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
