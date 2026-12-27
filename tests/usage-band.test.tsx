import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-15T03:00:00Z')

const AGY_USAGE = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { window: 'weekly', remaining_fraction: 1, reset_time: '2026-11-22T01:33:12Z' },
            { window: '5h', remaining_fraction: 0.15, reset_time: '2026-11-15T06:33:12Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [{ window: 'weekly', remaining_fraction: 1 }],
        },
        {
          name: 'Gemini 4 Argon',
          buckets: [{ window: 'weekly', remaining_fraction: 0.9837 }],
        },
      ],
    },
  },
})

const BRAIN = '/Users/me/.gemini/antigravity-cli/brain'
const LOGS = '/.system_generated/logs/transcript.jsonl'
const plain = (path: string) => path.replace(/^[A-Z]:/, '').replaceAll('\\', '/')

// A tail read starts mid-line; the newest response carries the input side.
const TRANSCRIPT_TAIL = [
  'tokens":1}',
  JSON.stringify({ source: 'MODEL', model: 'gemini-4-argon-medium', input_tokens: 100, cache_read_tokens: 200, created_at: '2026-11-12T02:00:00Z' }),
  JSON.stringify({ source: 'USER', content: 'next' }),
  JSON.stringify({ source: 'MODEL', model: 'gemini-4-argon-medium', input_tokens: 2472, cache_read_tokens: 352463, created_at: '2026-11-12T03:00:00Z' }),
  '',
].join('\n')

const BAND = {
  plugin: 'usage-band',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: {} },
} as const

const FAILED_RUN = {
  value: { exitCode: 1, stdout: '', stderr: 'offline', isStdoutTruncated: false, isStderrTruncated: false },
}

test('each AI row ends in its context column, lined up with the limits', async ($, on) => {
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.clock(on, { now: NOW })
  on('env.get', (_, e) => ({
    value: e.name === 'HOME' ? '/Users/me' : e.name === 'LOCALAPPDATA' ? 'C:\\Users\\me\\AppData\\Local' : undefined,
  }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200000 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 23, resetsAt: '2026-11-15T05:00:00Z' },
        { kind: 'seven_day', percentUsed: 10 },
      ],
    },
  }))
  on('fs.list', (_, e) => {
    if (e.path.endsWith('sessions')) return { value: [] }
    expect(plain(e.path)).toBe(BRAIN)
    return {
      value: [
        { name: 'old', kind: 'dir', size: 0, mtimeMs: 0, isLink: false },
        { name: 'new', kind: 'dir', size: 0, mtimeMs: 0, isLink: false },
        { name: 'notes.txt', kind: 'file', size: 3, mtimeMs: 9, isLink: false },
      ],
    }
  })
  on('fs.stat', (_, e) => ({
    value:
      plain(e.path) === `${BRAIN}/new${LOGS}`
        ? { kind: 'file', size: 400_000, mtimeMs: 2, isLink: false }
        : { kind: 'file', size: 10, mtimeMs: 1, isLink: false },
  }))
  on('fs.read', (_, e) => {
    // Only the newest conversation's transcript is read (its tail, where the engine supports ranges).
    expect(plain(e.path)).toBe(`${BRAIN}/new${LOGS}`)
    return { value: TRANSCRIPT_TAIL }
  })
  on('fs.exists', () => ({ value: true }))
  on('process.run', (_, e) => {
    expect(e.argv).toEqual([
      'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe',
      '-p',
      '/usage',
      '--output-format',
      'json',
      '--print-timeout',
      '60s',
    ])
    return {
      value: { exitCode: 0, stdout: AGY_USAGE, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'usage-refresh', args: '', origin: { kind: 'user' } } as any)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // A fixed grid: name, 5h, 7d, then each row's own context; GM's Ar comes last.
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts).toEqual([
    'CL', '5h', '23% · 2h', '7d', '10%', 'Ctx', 'pending · win 200K',
    'GM', '5h', '85% · 4h', '7d', '0% · 7d', 'Ctx', '34% · 355K/1M', 'Ar 7d', '2%',
  ])
  // One bar per limit, plus GM's context (CL has no fill before its first reply).
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(6)
  expect(await ui.find({ type: 'Svg', alt: 'GM ctx 34% used' } as any)).toBeTruthy()
  await ui.unmount()

  // A narrow prompt drops reset times and the model name, keeping the context in view.
  const narrow = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 60 }, surface: 'desktop' } as any)
  expect((await narrow.findAll({ type: 'Text' })).map(t => t.text)).toEqual([
    'CL', '5h', '23%', '7d', '10%', 'Ctx', 'win 200K',
    'GM', '5h', '85%', '7d', '0%', 'Ctx', '34%', 'Ar 7d', '2%',
  ])
  await narrow.unmount()

  // The terminal has no Svg: it falls back to a five-cell text bar.
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: '■□□□□' })).toBeTruthy()
  await term.unmount()

  expect(toasts).toEqual(['Gemini 5h limit: 85% used'])
})

test("Claude's context shows the fill and turns to warning past 80%", async ($, on) => {
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.clock(on, { now: NOW })
  on('env.get', () => ({ value: 'C:\\L' }))
  on('session.usage', () => ({
    value: { startedAt: NOW, context: { window: 200000, tokens: 84000, percent: 42 }, rateLimits: [] },
  }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('process.run', () => FAILED_RUN)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'usage-refresh', args: '', origin: { kind: 'user' } } as any)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: '42% · 84K/200K' })).toBeTruthy()
  expect(await ui.find({ type: 'Svg', alt: 'CL ctx 42% used' } as any)).toBeTruthy()
  // No Antigravity transcript to read: the GM context says so.
  expect(await ui.find({ type: 'Text', text: 'no conv' })).toBeTruthy()
  await ui.unmount()

  // A later measurement moves the fill; past 80% the text goes to the warning color.
  await $.session.measure({
    context: { window: 1_000_000, tokens: 850_000, percent: 85 },
    rateLimits: [],
    changed: ['context'],
  } as any)
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const fill = await term.find({ type: 'Text', text: '85% · 850K/1M' })
  expect(fill).toBeTruthy()
  expect(fill?.props.color).toBe('warning')
  expect(await term.find({ type: 'Text', text: '■■■■□' })).toBeTruthy()
  await term.unmount()
})

test('a failed Gemini check shows the reason', async ($, on) => {
  on('command.register', () => ({ value: { command: 'usage-refresh' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.clock(on, { now: NOW })
  on('env.get', () => ({ value: 'C:\\L' }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1 }, rateLimits: [] } }))
  on('process.run', () => ({
    value: {
      exitCode: 1,
      stdout: '',
      stderr: 'authentication required',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'usage-refresh', args: '', origin: { kind: 'user' } } as any)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'waiting' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'ERR: authentication required' })).toBeTruthy()
  await ui.unmount()
})
