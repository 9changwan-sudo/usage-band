import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { ClaudeLimit, ContextFill, WarnedLimit } from '../types'
import { WARN_PERCENT_USED, claudeLabel, drawBand } from './band'
import { readCodex } from './codex'
import { type GBridge, createGBridge, pushGeminiToGBridge, pushToGBridge } from './gbridge'
import { findGeminiContext, getGeminiReport } from './gemini'
import { isPast, wasWarned } from './usage'

// Bump a shape tag when that value's fields change: an older stored value is then declined.
const claude = atom({ plugin: 'usage-band', key: 'claude' } as const, [], { shape: 'claude-1' })
const context = atom({ plugin: 'usage-band', key: 'context' } as const, null, { shape: 'context-1' })
const gemini = atom({ plugin: 'usage-band', key: 'gemini' } as const, null, { shape: 'gemini-5' })
const codex = atom({ plugin: 'usage-band', key: 'codex' } as const, null, { shape: 'codex-1' })
const warned = atom({ plugin: 'usage-band', key: 'warned' } as const, [], { shape: 'warned-2' })
// Read while drawing, so the countdowns move on without a new measurement.
const minute = atom({ plugin: 'usage-band', key: 'minute' } as const, 0)

const MINUTE_MS = 60_000
const CHECK_EVERY_MS = 5 * MINUTE_MS
// A refresh asked for while a check runs takes that one's answer.
const JUST_CHECKED_MS = 10_000

async function warnIfHigh($: Engine): Promise<void> {
  const now = await $.clock.now()
  const limits = [
    ...((await read($, codex))?.limits ?? []).map(l => ({ ...l, key: `Codex ${l.label}` })),
    ...(await read($, claude)).map(l => ({
      key: `Claude ${claudeLabel(l.kind)}`,
      used: l.percentUsed,
      resetsAt: l.resetsAt,
    })),
    ...((await read($, gemini))?.buckets ?? []).map(b => ({
      key: `Gemini ${b.label}`,
      used: 100 - b.remainingPercent,
      resetsAt: b.resetsAt,
    })),
  ]
  const seen = await read($, warned)
  const fresh: WarnedLimit[] = []
  for (const { key, used, resetsAt } of limits) {
    if (used < WARN_PERCENT_USED || isPast(resetsAt, now) || wasWarned(seen, { key, resetsAt })) continue
    fresh.push({ key, resetsAt })
    $.ui.toast(`${key} limit: ${Math.round(used)}% used`)
  }
  if (fresh.length > 0) {
    await update($, warned, list => [...list, ...fresh].slice(-50))
  }
}

// Set in register from the options: an empty gbridgeUrl sends nothing.
let gbridge: GBridge = createGBridge('', '')
// Gemini has its own sender: its value and once-a-minute limit do not hold up Claude's.
let gbridgeGemini: GBridge = createGBridge('', '')

async function setClaude($: Engine, limits: readonly ClaudeLimit[]): Promise<void> {
  const copy = limits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt }))
  await update($, claude, () => copy)
  await warnIfHigh($)
  // Not awaited: a slow or failed send never holds up the row.
  void pushToGBridge($, gbridge, copy).catch(() => undefined)
}

async function setContext($: Engine, c: ContextFill): Promise<void> {
  const copy: ContextFill = { tokens: c.tokens, window: c.window, percent: c.percent }
  await update($, context, () => copy)
}

async function readClaude($: Engine): Promise<void> {
  try {
    const usage = await $.session.usage()
    await setContext($, usage.context)
    await setClaude($, usage.rateLimits)
  } catch {
    // No reading yet; the next session.measure fills it.
  }
}

async function checkGemini($: Engine, maxAgeMs: number): Promise<void> {
  const shown = await read($, gemini)
  const report = await getGeminiReport($, shown, maxAgeMs)
  const isSame =
    shown?.triedAt === report.triedAt &&
    shown.checkedAt === report.checkedAt &&
    shown.error === report.error
  if (isSame) return
  const newest = await findGeminiContext($)
  await update($, gemini, () => ({ ...report, context: newest }))
  await warnIfHigh($)
  // The last good reading only: a failed check keeps its old buckets and checkedAt, so nothing new goes.
  if (!report.isMissing && report.buckets.length > 0) {
    void pushGeminiToGBridge($, gbridgeGemini, report.buckets, report.checkedAt).catch(() => undefined)
  }
}

let queue: Promise<void> = Promise.resolve()

/** One check at a time: a later caller waits, and then mostly finds a report new enough. */
function refreshGemini($: Engine, maxAgeMs = CHECK_EVERY_MS): Promise<void> {
  queue = queue.then(() => checkGemini($, maxAgeMs)).catch(() => undefined)
  return queue
}

async function refreshCodex($: Engine): Promise<void> {
  const status = await readCodex($).catch(() => null)
  await update($, codex, () => status)
  if (status) await warnIfHigh($)
}

let timer: { cancel: () => void } | undefined
let ticks = 0
let readingClaude: Promise<void> | undefined

/**
 * Reads Claude's limits without a conversation, so use elsewhere (the phone app, claude.ai)
 * shows up within five minutes. One reading at a time.
 */
function pollClaude($: Engine): Promise<void> {
  readingClaude ??= readClaude($).finally(() => {
    readingClaude = undefined
  })
  return readingClaude
}

// Each minute moves the countdowns and looks for a newer report, which is mostly another session's.
// Every fifth minute Claude's limits are read again too.
function startTimer($: Engine): void {
  timer?.cancel()
  ticks = 0
  timer = $.clock.every(MINUTE_MS, () => {
    void update($, minute, n => n + 1)
    void refreshGemini($)
    void refreshCodex($)
    ticks += 1
    if (ticks % (CHECK_EVERY_MS / MINUTE_MS) === 0) void pollClaude($)
  })
}

export const register: Register = (on, options) => {
  const geminiWindow = Number(options.geminiContextWindow)
  const gbridgeUrl = String(options.gbridgeUrl ?? '').trim()
  const gbridgeKey = String(options.gbridgeKey ?? '').trim()
  gbridge = createGBridge(gbridgeUrl, gbridgeKey)
  gbridgeGemini = createGBridge(gbridgeUrl, gbridgeKey)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'usage-refresh',
      description: 'Refresh the Claude / Gemini / Codex usage row now',
    })
    await readClaude($)
    startTimer($)
    void refreshGemini($)
    void refreshCodex($)
    return started
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) await setContext($, e.context)
    if (e.changed.includes('rateLimits')) await setClaude($, e.rateLimits)
    return next(e)
  })

  on('command.run', { command: 'usage-refresh' }, async $ => {
    await readClaude($)
    await Promise.all([refreshGemini($, JUST_CHECKED_MS), refreshCodex($)])
    const status = await read($, gemini)
    if (status?.error) return { text: `Gemini usage check failed: ${status.error}` }
    if (status?.isMissing) return { text: 'Claude usage refreshed. Antigravity CLI (agy) was not found.' }
    return { text: 'Usage refreshed.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    await read($, minute)
    const { Box, Text } = $.ui.resolve(e)
    return drawBand({
      Box,
      Text,
      // The terminal has no Svg: its bars are text.
      Svg: e.surface === 'terminal' ? undefined : $.ui.resolve(e).Svg,
      columns: e.props.bodyColumns,
      now: await $.clock.now(),
      limits: await read($, claude),
      context: await read($, context),
      codex: await read($, codex),
      gemini: await read($, gemini),
      geminiWindow,
    })
  })
}
