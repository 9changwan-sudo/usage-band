import { describe, expect, test } from 'claude-code/testing'

import {
  isPast, parseGeminiTranscriptTail, parseGeminiUsage, spanText, tokensText, untilText, wasWarned,
} from '../hooks/usage'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const RESET = '2026-12-13T13:00:00Z'
const report = (buckets: unknown[], name = 'Gemini Models') =>
  JSON.stringify({ command: { data: { groups: [{ name, buckets }] } } })

describe('parseGeminiUsage', () => {
  test('reads both windows and skips the third-party group', async () => {
    const buckets = [
      { window: 'weekly', remaining_fraction: 0.1624, reset_time: RESET },
      { window: '5h', remaining_fraction: 0.9948 },
    ]
    expect(parseGeminiUsage(report(buckets))).toEqual([
      { label: '7d', remainingPercent: 16, resetsAt: RESET },
      { label: '5h', remainingPercent: 99, resetsAt: undefined },
    ])
    expect(parseGeminiUsage(report(buckets, 'Claude and GPT models'))).toEqual([])
  })

  test('a missing fraction is empty only while the window is in use', async () => {
    expect(parseGeminiUsage(report([{ window: '5h' }]))).toEqual([])
    expect(parseGeminiUsage(report([{ window: '5h', reset_time: RESET }]))).toEqual([
      { label: '5h', remainingPercent: 0, resetsAt: RESET },
    ])
  })

  test('an unknown window is left out, not called 7d', async () => {
    expect(parseGeminiUsage(report([{ window: 'monthly', remaining_fraction: 0.2 }]))).toEqual([])
  })

  test('output that is no usage report throws', async () => {
    expect(() => parseGeminiUsage('{"response":"hello"}')).toThrow()
    expect(() => parseGeminiUsage('not json')).toThrow()
  })
})

test('a transcript tail gives its last response, past cut and odd lines', async () => {
  const text = 'ens":9}\n{"input_tokens":5,"cache_read_tokens":2}\n{"input_tokens":null}\n{"cut'
  expect(parseGeminiTranscriptTail(text)).toEqual({ tokens: 7 })
  expect(parseGeminiTranscriptTail('')).toBeUndefined()
})

test('times and token counts', async () => {
  expect(untilText(RESET, NOW)).toBe('1h')
  expect(untilText(undefined, NOW)).toBe('')
  expect(untilText('no date', NOW)).toBe('')
  expect(untilText(RESET, NOW + 2 * 3600_000)).toBe('')
  expect(isPast(RESET, NOW)).toBe(false)
  expect(isPast(RESET, Date.parse(RESET))).toBe(true)
  expect([1, 41 * 60_000, 47 * 3600_000, 72 * 3600_000].map(spanText)).toEqual(['1m', '41m', '47h', '3d'])
  expect([999, 84_000, 999_999, 1_048_576, 1_200_000].map(tokensText)).toEqual(['999', '84K', '1M', '1M', '1.2M'])
})

test('a warning is repeated for a new window only', async () => {
  const seen = [{ key: 'Gemini 5h', resetsAt: RESET }, { key: 'Claude Spend' }]
  expect(wasWarned(seen, { key: 'Gemini 5h', resetsAt: '2026-12-13T13:00:07Z' })).toBe(true)
  expect(wasWarned(seen, { key: 'Gemini 5h', resetsAt: '2026-12-13T18:00:00Z' })).toBe(false)
  expect(wasWarned(seen, { key: 'Claude 5h', resetsAt: RESET })).toBe(false)
  expect(wasWarned(seen, { key: 'Claude Spend' })).toBe(true)
})
