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
