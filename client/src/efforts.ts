import {
  clampReasoningEffort,
  isReasoningEffort,
} from '@codebuff/common/constants/reasoning-effort'

import type { ReasoningEffort } from '@codebuff/common/constants/reasoning-effort'

/**
 * The effort choice for one Buffet turn.
 *
 * The engine words are shared with the CLI and Desktop: minimal, low, medium,
 * high, xhigh, max and ultra. A model offers only some of them (its ladder in
 * the catalog), and a turn asks for one rung through the run metadata key
 * `freebuff_reasoning_effort`, the same key the CLI sends. The server clamps
 * the ask to the model's ladder and refuses rungs a free account may not use.
 *
 * Buffet's own default is `high`: it is a free level on a limited free
 * account, while `max` and `ultra` need a paid plan. A brand-new user sends
 * `high` unless they pick another level, so a first prompt does not hit
 * "Max needs a paid plan".
 */
export const DEFAULT_BUFFET_EFFORT: ReasoningEffort = 'high'

export type BuffetEffort = ReasoningEffort

/** The levels a model can offer, in the shape the resolver needs. */
export interface EffortModel {
  /** The model's effort ladder, ascending. Absent: the model sets its own level. */
  efforts?: readonly string[]
  /** Where the model's ladder starts when the user has not picked. */
  defaultEffort?: string
  /** A fixed effort the model always runs at (no ladder). */
  fixedEffort?: string
}

export function isBuffetEffort(value: unknown): value is BuffetEffort {
  return isReasoningEffort(value)
}

/** The level a model runs at when the user sent no effort. */
export function defaultEffortForModel(model: EffortModel): BuffetEffort {
  const ladder = validLadder(model.efforts)
  if (ladder.length > 0) {
    if (ladder.includes(DEFAULT_BUFFET_EFFORT)) return DEFAULT_BUFFET_EFFORT
    const own = validWord(model.defaultEffort)
    if (own && ladder.includes(own)) return own
    return ladder[0]!
  }
  return validWord(model.fixedEffort) ?? DEFAULT_BUFFET_EFFORT
}

export type EffortChoiceResult =
  | { ok: true; effort: BuffetEffort; note?: string }
  | { ok: false; error: string }

/**
 * Resolve the effort the client sent against the chosen model.
 *
 * An unknown word is an error (400 at the HTTP layer). A known word the model
 * does not offer is clamped down to the closest level the model offers, and
 * the result carries a note so the reply can say so plainly. No effort sent
 * means the free default for this model.
 */
export function resolveEffortChoice(
  requested: string | undefined,
  model: EffortModel & { name?: string },
): EffortChoiceResult {
  const word = String(requested ?? '').trim().toLowerCase()
  if (!word) return { ok: true, effort: defaultEffortForModel(model) }
  if (!isReasoningEffort(word)) {
    return {
      ok: false,
      error: `The effort "${requested}" is not a known effort. Pick a level from the effort menu.`,
    }
  }
  const ladder = validLadder(model.efforts)
  if (ladder.length === 0) return { ok: true, effort: word }
  const fallback = defaultEffortForModel(model)
  const effort = clampReasoningEffort(word, ladder, fallback)
  if (effort === word) return { ok: true, effort }
  const name = model.name?.trim() || 'this model'
  return {
    ok: true,
    effort,
    note: `Effort ${word} is not offered for ${name}. This reply uses ${effort}.`,
  }
}

function validWord(value: unknown): BuffetEffort | undefined {
  const word = String(value ?? '').trim().toLowerCase()
  return isReasoningEffort(word) ? word : undefined
}

function validLadder(efforts: readonly string[] | undefined): BuffetEffort[] {
  if (!efforts) return []
  const ladder: BuffetEffort[] = []
  for (const item of efforts) {
    const word = validWord(item)
    if (word && !ladder.includes(word)) ladder.push(word)
  }
  return ladder
}
