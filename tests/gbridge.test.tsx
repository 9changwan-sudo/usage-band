import { expect, mock, test } from 'claude-code/testing'

import { gbridgeSignature, geminiWindow, toGBridgeGemini, toGBridgeLimits } from '../hooks/gbridge'

const NOW = Date.parse('2026-12-20T09:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const iso = (ms: number) => new Date(NOW + ms).toISOString()
const URL = 'https://example.supabase.co/functions/v1/usage-ingest'
const SET = { options: { gbridgeUrl: URL, gbridgeKey: 'test-key' } }
const BAND: any = {
  plugin: 'usage-band',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 4 }, view: {},
  },
}

const fiveHour = (percentUsed: number, resetsIn = 2 * HOUR) =>
  [{ kind: 'five_hour', percentUsed, resetsAt: iso(resetsIn) }]

// The engine beneath the mod: a clock, no agy, no Claude reading at start, and every fetch kept.
// Status 0: the fetch is refused, as when the network is down.
const world = (on: any, status = 200, rateLimits: () => unknown[] = () => []) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\L' })
  mock.store(on, {})
  const sent: any[] = []
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: rateLimits() } }))
  on('session.measure', (_: unknown, e: any) => ({ changed: e.changed }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('http.fetch', (_: unknown, e: any) => {
    sent.push(e)
    if (status === 0) return { deny: 'offline' }
    return { value: { status, ok: status >= 200 && status < 300, headers: {}, text: '{}' } }
  })
  on('ui.toast', (_: unknown, e: any) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  return { clock, sent, toasts }
}

const start = async ($: any, clock: any) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
}
const measure = async ($: any, clock: any, rateLimits: unknown[]) => {
  await $.session.measure({ context: { window: 200000 }, rateLimits, changed: ['rateLimits'] })
  await clock.settle()
}

test('sends the Claude limits as usage-ingest reads them, the key in a header', SET, async ($, on) => {
  const { clock, sent } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(72.4))
  expect(sent.length).toBe(1)
  expect(sent[0].url).toBe(URL)
  expect(sent[0].init.method).toBe('POST')
  expect(sent[0].init.headers['x-ingest-key']).toBe('test-key')
  expect(JSON.parse(sent[0].init.body)).toEqual({
    reportedAt: iso(0),
    limits: [{ source: 'claude', window: 'five_hour', percentUsed: 72.4, resetsAt: iso(2 * HOUR) }],
  })
})

test('the same value, to the whole percent, is not sent again', SET, async ($, on) => {
  const { clock, sent } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(72.4))
  await clock.advance(2 * MINUTE)
  await measure($, clock, fiveHour(72.2))
  expect(sent.length).toBe(1)
  await measure($, clock, fiveHour(73))
  expect(sent.length).toBe(2)
})

test('Claude is read again every five minutes with no conversation, and a change is sent', SET, async ($, on) => {
  // Use in the phone app moves the server's numbers while this session is idle.
  let used = 10
  const { clock, sent } = world(on, 200, () => fiveHour(used))
  await start($, clock)
  expect(sent.length).toBe(1)
  used = 30
  await clock.advance(4 * MINUTE)
  expect(sent.length).toBe(1)
  await clock.advance(MINUTE)
  expect(sent.length).toBe(2)
  expect(JSON.parse(sent[1].init.body).limits[0].percentUsed).toBe(30)
})

test('an unchanged value is sent again after five minutes, dated now', SET, async ($, on) => {
  const { clock, sent } = world(on, 200, () => fiveHour(40))
  await start($, clock)
  expect(sent.length).toBe(1)
  await clock.advance(4 * MINUTE)
  expect(sent.length).toBe(1)
  await clock.advance(MINUTE)
  expect(sent.length).toBe(2)
  expect(JSON.parse(sent[1].init.body).reportedAt).toBe(iso(5 * MINUTE))
})

test('sends at most once a minute, and then only the newest value', SET, async ($, on) => {
  const { clock, sent } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(10))
  await clock.advance(10_000)
  await measure($, clock, fiveHour(11))
  await measure($, clock, fiveHour(12))
  expect(sent.length).toBe(1)
  await clock.advance(MINUTE)
  expect(sent.length).toBe(2)
  expect(JSON.parse(sent[1].init.body).limits[0].percentUsed).toBe(12)
})

test('an empty URL sends nothing', { options: { gbridgeUrl: '', gbridgeKey: 'test-key' } }, async ($, on) => {
  const { clock, sent, toasts } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(50))
  await clock.advance(5 * MINUTE)
  expect(sent).toEqual([])
  expect(toasts).toEqual([])
})

test('nothing is sent with the default options', async ($, on) => {
  const { clock, sent } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(50))
  expect(sent).toEqual([])
})

test('a failed send keeps the row and tells it once', SET, async ($, on) => {
  const { clock, sent, toasts } = world(on, 401)
  await start($, clock)
  await measure($, clock, fiveHour(40))
  await clock.advance(2 * MINUTE)
  await measure($, clock, fiveHour(41))
  expect(sent.length).toBe(2)
  expect(toasts).toEqual(['G-Bridge 전송 실패: 401'])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '41% · 2h' })).toBeTruthy()
  await ui.unmount()
})

test('a send that throws keeps the row too', SET, async ($, on) => {
  const { clock, toasts } = world(on, 0)
  await start($, clock)
  await measure($, clock, fiveHour(30))
  expect(toasts).toEqual(['G-Bridge 전송 실패: 연결 안 됨'])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '30% · 2h' })).toBeTruthy()
  await ui.unmount()
})

test('a missing key sends nothing and tells it once', { options: { gbridgeUrl: URL, gbridgeKey: '' } }, async ($, on) => {
  const { clock, sent, toasts } = world(on)
  await start($, clock)
  await measure($, clock, fiveHour(30))
  await clock.advance(2 * MINUTE)
  await measure($, clock, fiveHour(31))
  expect(sent).toEqual([])
  expect(toasts).toEqual(['G-Bridge 전송 실패: gbridgeKey 없음'])
})

test('limits are kept to what usage-ingest accepts', () => {
  const out = toGBridgeLimits([
    { kind: 'five_hour', percentUsed: 104, resetsAt: '2026-12-20T11:40:00+09:00' },
    { kind: 'seven_day', percentUsed: -2, resetsAt: 'soon' },
    { kind: '', percentUsed: 5 },
    { kind: 'spend_limit', percentUsed: NaN },
  ])
  expect(out).toEqual([
    { source: 'claude', window: 'five_hour', percentUsed: 100, resetsAt: '2026-12-20T02:40:00.000Z' },
    { source: 'claude', window: 'seven_day', percentUsed: 0 },
  ])
  expect(gbridgeSignature(toGBridgeLimits([{ kind: 'x', percentUsed: 9.6 }])))
    .toBe(gbridgeSignature(toGBridgeLimits([{ kind: 'x', percentUsed: 10.4 }])))
})

// agy's usage report: the default Gemini group and the Argon group (the Claude/GPT group is skipped).
const AGY = (fiveHourLeft: number) => JSON.stringify({
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { window: '5h', remaining_fraction: fiveHourLeft, reset_time: iso(3 * HOUR) },
      { window: 'weekly', remaining_fraction: 0.6, reset_time: iso(48 * HOUR) },
    ] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 1 }] },
    { name: 'Gemini 4 Argon', buckets: [{ window: 'weekly', remaining_fraction: 0.9 }] },
  ] } },
})

const withAgy = (on: any, stdout: () => string) => {
  on('process.run', () => ({
    value: { exitCode: 0, stdout: stdout(), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
}

test('Gemini labels become usage-ingest windows', () => {
  expect(geminiWindow('5h')).toBe('five_hour')
  expect(geminiWindow('7d')).toBe('seven_day')
  expect(geminiWindow('Ar 5h')).toBe('argon_five_hour')
  expect(geminiWindow('Ar 7d')).toBe('argon_seven_day')
  expect(geminiWindow('1d')).toBe(undefined)
})

test('Gemini remaining is sent as used, kept to 0-100', () => {
  expect(toGBridgeGemini([
    { label: '5h', remainingPercent: 15, resetsAt: iso(HOUR) },
    { label: 'Ar 7d', remainingPercent: 120 },
    { label: 'odd', remainingPercent: 50 },
  ])).toEqual([
    { source: 'gemini', window: 'five_hour', percentUsed: 85, resetsAt: iso(HOUR) },
    { source: 'gemini', window: 'argon_seven_day', percentUsed: 0 },
  ])
})

test('the Gemini reading is sent apart from Claude, dated when agy measured it', SET, async ($, on) => {
  const { clock, sent } = world(on)
  withAgy(on, () => AGY(0.15))
  await start($, clock)
  const gem = sent.map(s => JSON.parse(s.init.body)).filter(b => b.limits[0]?.source === 'gemini')
  expect(gem.length).toBe(1)
  expect(gem[0].reportedAt).toBe(iso(0))
  expect(gem[0].limits).toEqual([
    { source: 'gemini', window: 'five_hour', percentUsed: 85, resetsAt: iso(3 * HOUR) },
    { source: 'gemini', window: 'seven_day', percentUsed: 40, resetsAt: iso(48 * HOUR) },
    { source: 'gemini', window: 'argon_seven_day', percentUsed: 10 },
  ])
  expect(sent[0].init.headers['x-ingest-key']).toBe('test-key')
})

test('an unchanged Gemini reading goes again only after five minutes; a changed one goes', SET, async ($, on) => {
  const { clock, sent } = world(on)
  let left = 0.15
  withAgy(on, () => AGY(left))
  await start($, clock)
  const gem = () => sent.filter(s => JSON.parse(s.init.body).limits[0]?.source === 'gemini')
  expect(gem().length).toBe(1)
  await clock.advance(4 * MINUTE)
  await clock.settle()
  expect(gem().length).toBe(1)
  // the five-minute check finds the same numbers: sent again so the phone sees them as current
  await clock.advance(2 * MINUTE)
  await clock.settle()
  expect(gem().length).toBe(2)
  left = 0.1
  await clock.advance(5 * MINUTE)
  await clock.settle()
  expect(gem().length).toBe(3)
  expect(JSON.parse(gem()[2].init.body).limits[0].percentUsed).not.toBe(JSON.parse(gem()[1].init.body).limits[0].percentUsed)
})

test('no agy installed sends no Gemini value', SET, async ($, on) => {
  const { clock, sent } = world(on)
  on('process.run', () => { throw new Error('failed to start: ENOENT') })
  await start($, clock)
  expect(sent.filter(s => JSON.parse(s.init.body).limits[0]?.source === 'gemini').length).toBe(0)
})
