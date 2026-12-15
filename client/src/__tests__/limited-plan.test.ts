import { describe, expect, test } from 'bun:test'

import {
  FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
  FREEBUFF_SOLAR_MINI_4_MODEL_ID,
  FREEBUFF_SOLAR_PRO_4_MODEL_ID,
  LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE,
} from '@codebuff/common/constants/freebuff-models'

import { planForModel, FIXED_MODELS } from '../models'
import { admissionErrorText, limitedFreeMismatchText } from '../session'

const ALLOWED_LIST =
  'DeepSeek V4.1 Flash 10/17, MiMo v2.6 Flash Fast, Solar Mini 4.5, Solar Pro 4'
const READABLE = `This model needs a paid plan. Free models on a limited plan: ${ALLOWED_LIST}.`

describe('limited plan badge', () => {
  test('a limited-list model is Free even when the catalog says not free', () => {
    // By compiled id, with a false free flag and no paid signal.
    expect(
      planForModel({
        id: FREEBUFF_SOLAR_MINI_4_MODEL_ID,
        name: 'Solar Mini 4.5',
        free: false,
      }),
    ).toBe('free')
    // By account catalog key plus a legacy id that names the same model.
    expect(
      planForModel({
        id: 'm-69307952f8',
        legacyIds: [FREEBUFF_SOLAR_PRO_4_MODEL_ID],
        name: 'Solar Pro 4',
        free: false,
        access: 'locked',
      }),
    ).toBe('free')
    // By display name alone, with different case and a build date.
    expect(
      planForModel({ name: '  deepseek v4.1 flash 10/17 ', free: false }),
    ).toBe('free')
    // The limited list wins over a premium flag too.
    expect(
      planForModel({
        id: FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
        premium: true,
        free: false,
      }),
    ).toBe('free')
  })

  test('a premium model is Paid', () => {
    expect(planForModel({ name: 'Some Premium Model', premium: true })).toBe(
      'paid',
    )
    expect(
      planForModel({ name: 'Some Locked Model', access: 'locked' }),
    ).toBe('paid')
  })

  test('catalog free stays free, and a false flag alone shows nothing', () => {
    expect(planForModel({ name: 'Glyph Cluster', free: true })).toBe('free')
    expect(planForModel({ name: 'Unknown Model', free: false })).toBeUndefined()
    expect(planForModel({})).toBeUndefined()
  })

  test('the fixed list marks limited models free with a plan', () => {
    for (const id of [
      FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
      FREEBUFF_SOLAR_MINI_4_MODEL_ID,
      FREEBUFF_SOLAR_PRO_4_MODEL_ID,
    ]) {
      const model = FIXED_MODELS.find((item) => item.id === id)
      expect(model).toBeDefined()
      expect(model!.plan).toBe('free')
      expect(model!.free).toBe(true)
    }
  })
})

describe('limited-free refusal text', () => {
  test('the known message is rewritten with commas', () => {
    expect(LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE).toContain(ALLOWED_LIST.split(', ')[0]!)
    expect(limitedFreeMismatchText(LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE)).toBe(
      READABLE,
    )
    expect(
      admissionErrorText(
        { status: 'session_model_mismatch', message: LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE },
        { modelName: 'Some Paid Model' },
      ),
    ).toBe(READABLE)
  })

  test('the known message wrapped in a 409 error is rewritten too', () => {
    const wrapped = `freebuff session POST failed: 409 {"status":"session_model_mismatch","message":"${LIMITED_FREEBUFF_MODEL_MISMATCH_MESSAGE}"}`
    expect(limitedFreeMismatchText(wrapped)).toBe(READABLE)
  })

  test('an unknown message passes through unchanged', () => {
    const other = 'Your free session ended. Send a message to start a new session.'
    expect(limitedFreeMismatchText(other)).toBe(other)
    expect(limitedFreeMismatchText('')).toBe('')
    expect(
      admissionErrorText(
        { status: 'session_expired', message: other },
        { modelName: 'Some Model' },
      ),
    ).toBe(other)
  })
})
