import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const iso = (ms: number) => new Date(NOW + ms).toISOString()
const BAND: any = {
  plugin: 'usage-band',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 4 }, view: {},
  },
}

const exited = (exitCode: number, stdout: string, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})
const usage = (left: number, resetsIn = HOUR) =>
  exited(0, JSON.stringify({
    command: { data: { groups: [{ name: 'Gemini Models', buckets: [
      { window: '5h', remaining_fraction: left, reset_time: iso(resetsIn) },
      { window: 'weekly', remaining_fraction: 1 },
    ] }] } },
  }))

type World = {
  env?: Record<string, string>
  limits?: unknown[]
  context?: unknown
  files?: Record<string, { size: number; text: string }>
  isInstalled?: boolean
  store?: Record<string, unknown> | 'broken'
  run?: (count: number, argv: string[]) => unknown
}

// On Windows the engine writes "/home/me" as "C:\\home\\me": compare without drive and separators.
const plain = (path: string) => path.replace(/^[A-Z]:/, '').replaceAll('\\', '/')

// What a drawn element shows, its children included.
const textOf = (node: any): string =>
  typeof node === 'string' ? node : [node?.children ?? []].flat(9).map(textOf).join('')

// Stands for the engine beneath the mod: a clock, files, agy and the toasts shown.
const world = (on: any, given: World = {}) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, given.env ?? { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\L' })
  if (given.store === 'broken') {
    on('store.get', () => ({ deny: 'unreadable' }))
    on('store.set', () => ({ deny: 'unwritable' }))
  } else {
    mock.store(on, given.store ?? {})
  }
  const files = new Map(Object.entries(given.files ?? {}).map(([path, file]) => [plain(path), file]))
  const toasts: string[] = []
  const runs: string[][] = []
  const reads: any[] = []
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: given.context ?? { window: 200000, tokens: 1000, percent: 1 },
      rateLimits: given.limits ?? [],
    },
  }))
  on('fs.list', (_: unknown, e: any) => ({
    value: [...files.keys()]
      .filter(path => path.startsWith(plain(e.path)))
      .map(path => ({
        name: path.slice(plain(e.path).length + 1).split('/')[0],
        kind: 'dir', size: 0, mtimeMs: 0, isLink: false,
      })),
  }))
  on('fs.exists', (_: unknown, e: any) => ({
    value: (given.isInstalled ?? true) && plain(e.path) === '/L/agy/bin/agy.exe',
  }))
  on('fs.stat', (_: unknown, e: any) => ({
    value: { kind: 'file', size: files.get(plain(e.path))?.size ?? 0, mtimeMs: 1, isLink: false },
  }))
  on('fs.read', (_: unknown, e: any) => {
    reads.push(e)
    return { value: files.get(plain(e.path))?.text ?? '' }
  })
  on('process.run', (_: unknown, e: any) => {
    runs.push(e.argv)
    return given.run ? given.run(runs.length, e.argv) : usage(0.5)
  })
  on('ui.toast', (_: unknown, e: any) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  return { clock, toasts, runs, reads }
}

const start = async ($: any, clock: { settle: () => Promise<void> }) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
}
const refresh = ($: any) =>
  $.command.run({ command: 'usage-refresh', args: '', origin: { kind: 'user' } })
const texts = async ($: any, bodyColumns = 120, surface = 'desktop'): Promise<string[]> => {
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface })
  const found = (await ui.findAll({ type: 'Text' })).map((each: any) => each.text)
  await ui.unmount()
  return found
}

test('a failed check keeps the last good numbers and tells their age', async ($, on) => {
  const { clock } = world(on, { run: n => (n === 1 ? usage(0.5, 3 * HOUR) : exited(1, '', 'offline')) })
  await start($, clock)
  await clock.advance(12 * MINUTE)
  const shown = await texts($)
  expect(shown).toContain('50% · 3h')
  expect(shown).toContain('12m old')
  expect((await refresh($)).text).toBe('Gemini usage check failed: offline')
})

test('a window past its reset starts over empty, without a warning', async ($, on) => {
  const { clock, toasts } = world(on, {
    limits: [{ kind: 'five_hour', percentUsed: 77.4, resetsAt: iso(HOUR) }],
    run: () => exited(1, '', 'offline'),
  })
  await start($, clock)
  expect(await texts($)).toContain('77% · 1h')
  await clock.advance(2 * HOUR)
  expect((await texts($)).slice(0, 3)).toEqual(['CL', '5h', '0%'])
  expect(toasts).toEqual([])
})

test('without agy the band is the Claude row alone', async ($, on) => {
  const { clock, runs } = world(on, {
    isInstalled: false,
    run: () => ({ deny: 'failed to start: ENOENT: Command not found' }),
  })
  await start($, clock)
  expect(runs.map(argv => argv[0])).toEqual(['agy'])
  const shown = await texts($)
  expect(shown).toContain('CL')
  expect(shown).not.toContain('GM')
  expect((await refresh($)).text).toMatch(/not found/)
})

test('macOS and Linux paths are used where there is no USERPROFILE', async ($, on) => {
  const path = '/home/me/.gemini/antigravity-cli/brain/a/.system_generated/logs/transcript.jsonl'
  const { clock, runs } = world(on, {
    env: { HOME: '/home/me' },
    files: { [path]: { size: 20, text: '{"input_tokens":104858}' } },
  })
  await start($, clock)
  expect(runs.map(argv => argv[0])).toEqual(['agy'])
  expect(await texts($)).toContain('10% · 105K/1M')
})

test('only the end of a large transcript is read', async ($, on) => {
  const path = '/home/me/.gemini/antigravity-cli/brain/a/.system_generated/logs/transcript.jsonl'
  const { clock, reads } = world(on, {
    env: { HOME: '/home/me' },
    files: { [path]: { size: 9 * 1024 * 1024, text: 'cut\n{"input_tokens":104858}' } },
  })
  await start($, clock)
  expect(reads.length).toBe(1)
  // Claude Code before ranged reads drops the range.
  if (reads[0].offset !== undefined) {
    expect([reads[0].offset, reads[0].length]).toEqual([8 * 1024 * 1024, 1024 * 1024])
  }
  expect(await texts($)).toContain('10% · 105K/1M')
})

test('a reset time that moves by seconds warns once', async ($, on) => {
  const { clock, toasts } = world(on, { run: n => usage(0.1, 3 * HOUR + n * 1000) })
  await start($, clock)
  for (let i = 0; i < 2; i += 1) {
    await clock.advance(MINUTE)
    await refresh($)
  }
  expect(toasts).toEqual(['Gemini 5h limit: 90% used'])
})

test('checks that overlap share one agy run', async ($, on) => {
  let clock: any
  const made = world(on, {
    run: async () => {
      await clock.sleep(1000)
      return usage(0.5)
    },
  })
  clock = made.clock
  await start($, clock)
  const both = Promise.all([refresh($), refresh($)])
  await clock.advance(2000)
  await both
  expect(made.runs.length).toBe(1)
})

test('a session started again keeps one poll', async ($, on) => {
  const { clock, runs } = world(on)
  await start($, clock)
  await start($, clock)
  const before = runs.length
  await clock.advance(5 * MINUTE)
  expect(runs.length - before).toBe(1)
})

test('a spend limit is drawn', async ($, on) => {
  const { clock } = world(on, { limits: [{ kind: 'spend_limit', percentUsed: 30 }] })
  await start($, clock)
  expect(await texts($)).toEqual(expect.arrayContaining(['Spend', '30%']))
})

// A cell narrower than its content is cut on screen, which no text check would show.
test('every cell holds its longest content, and the rows fit the prompt', async ($, on) => {
  const { clock } = world(on, {
    context: { window: 200000, tokens: 200000, percent: 100 },
    limits: [
      { kind: 'five_hour', percentUsed: 100, resetsAt: iso(59 * MINUTE) },
      { kind: 'seven_day', percentUsed: 100, resetsAt: iso(47 * HOUR) },
    ],
    run: () => usage(0, 59 * MINUTE),
  })
  await start($, clock)
  for (const bodyColumns of [120, 70, 69, 46, 45, 30]) {
    const ui: any = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns }, surface: 'terminal' })
    const rows = (await ui.findAll({ type: 'Box' })).filter((box: any) => box.props.columnGap === 1)
    const cells = rows.filter((box: any) => typeof box.props.width === 'number')
    expect(cells.length).toBe(6)
    for (const cell of cells) {
      const parts = (cell.children as any[]).flat(9).map(textOf)
      expect(parts.length).toBeGreaterThan(1)
      const needed = parts.join(' ').length
      expect(`${bodyColumns}: "${parts.join(' ')}" ${needed <= cell.props.width}`)
        .toBe(`${bodyColumns}: "${parts.join(' ')}" true`)
    }
    const oneRow = cells.slice(0, 3).reduce((sum: number, cell: any) => sum + cell.props.width + 1, 3)
    expect(`${bodyColumns} ${oneRow <= bodyColumns}`).toBe(`${bodyColumns} true`)
    await ui.unmount()
  }
})

const KEY = 'gemini-report-1'
const report = (triedAt: number, given: object = {}) => ({
  buckets: [{ label: '5h', remainingPercent: 70, resetsAt: iso(3 * HOUR) }],
  checkedAt: triedAt, triedAt, ...given,
})

test("another session's recent report is shown without running agy", async ($, on) => {
  const { clock, runs } = world(on, { store: { [KEY]: report(NOW - 2 * MINUTE) } })
  await start($, clock)
  expect(await texts($)).toContain('30% · 3h')
  expect(runs.length).toBe(0)
  // Due five minutes after that session's check, not this one's start.
  await clock.advance(3 * MINUTE)
  expect(runs.length).toBe(1)
  expect(await texts($)).toContain('50% · 57m')
})

test("another session's first check under way is waited for", async ($, on) => {
  const { clock, runs } = world(on, { store: { [KEY]: { buckets: [], checkedAt: 0, triedAt: NOW - 1000 } } })
  await start($, clock)
  expect(await texts($)).toContain('checking…')
  expect(runs.length).toBe(0)
})

for (const [name, saved] of Object.entries({ 'in an unknown shape': { triedAt: NOW }, 'dated in the future': report(NOW + HOUR) })) {
  test(`a shared report ${name} is replaced`, async ($, on) => {
    const { clock, runs } = world(on, { store: { [KEY]: saved } })
    await start($, clock)
    expect(runs.length).toBe(1)
    expect(await texts($)).toContain('50% · 1h')
  })
}

test('without a working store each session still checks every five minutes only', async ($, on) => {
  const { clock, runs } = world(on, { store: 'broken' })
  await start($, clock)
  await clock.advance(10 * MINUTE)
  expect(runs.length).toBe(3)
  expect(await texts($)).toContain('50% · 50m')
})

test('a failing check is not tried again each minute', async ($, on) => {
  const { clock, runs } = world(on, { run: () => exited(1, '', 'offline') })
  await start($, clock)
  await clock.advance(4 * MINUTE)
  expect(runs.length).toBe(1)
})

test('the context window setting scales the Gemini fill', { options: { geminiContextWindow: 200_000 } }, async ($, on) => {
  const path = '/home/me/.gemini/antigravity-cli/brain/a/.system_generated/logs/transcript.jsonl'
  const { clock } = world(on, { env: { HOME: '/home/me' }, files: { [path]: { size: 20, text: '{"input_tokens":50000}' } } })
  await start($, clock)
  expect(await texts($)).toContain('25% · 50K/200K')
})

test('every surface draws both rows', async ($, on) => {
  const { clock } = world(on)
  await start($, clock)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile']) {
    const shown = await texts($, 120, surface)
    expect([surface, shown.includes('CL'), shown.includes('GM')]).toEqual([surface, true, true])
  }
})

function codexFiles() {
  const path = '/home/me/.codex/sessions/2026/11/15/rollout-test.jsonl'
  const text = JSON.stringify({
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { last_token_usage: { total_tokens: 50000 }, model_context_window: 200000 },
      rate_limits: {
        limit_id: 'codex',
        primary: { window_minutes: 300, used_percent: 86, resets_at: (NOW + HOUR) / 1000 },
        secondary: { window_minutes: 10080, used_percent: 42, resets_at: (NOW + 48 * HOUR) / 1000 },
      },
    },
  })
  return { [path]: { size: text.length + 4, text: 'cut\n' + text } }
}

test('Claude, Gemini and Codex appear together', async ($, on) => {
  const { clock } = world(on, { env: { HOME: '/home/me' }, files: codexFiles() })
  await start($, clock)
  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile']) {
    const shown = await texts($, 120, surface)
    expect(shown.filter(t => ['CL', 'GM', 'CX'].includes(t))).toEqual(['CL', 'GM', 'CX'])
  }
})

test('Codex shows local limits and context without agy', async ($, on) => {
  const { clock, toasts } = world(on, {
    env: { HOME: '/home/me' }, isInstalled: false,
    run: () => ({ deny: 'failed to start: ENOENT: Command not found' }),
    files: codexFiles(),
  })
  await start($, clock)
  const shown = await texts($)
  expect(shown).not.toContain('GM')
  expect(shown).toContain('CX')
  expect(shown).toContain('86% · 1h')
  expect(shown).toContain('42% · 2d')
  expect(shown).toContain('25% · 50K/200K')
  expect(toasts).toContain('Codex 5h limit: 86% used')
})
