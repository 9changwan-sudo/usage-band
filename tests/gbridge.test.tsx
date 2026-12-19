import { expect, mock, test } from 'claude-code/testing'

import { gbridgeSignature, toGBridgeLimits } from '../hooks/gbridge'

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
const world = (on: any, status = 200) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\L' })
  mock.store(on, {})
  const sent: any[] = []
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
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
