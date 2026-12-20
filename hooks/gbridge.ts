import type { EngineInterface as Engine } from 'claude-code'

import type { ClaudeLimit, GeminiBucket } from '../types'

/** At most one send in this time. A value that comes sooner waits, and only the newest goes. */
export const SEND_EVERY_MS = 60_000
/** An unchanged value is sent again after this, so the phone sees it is still current. */
export const RESEND_SAME_MS = 5 * 60_000
const TIMEOUT_MS = 15_000
// What usage-ingest accepts.
const MAX_LIMITS = 10
const MAX_WINDOW_LEN = 64

/** One limit as usage-ingest reads it. */
export type GBridgeLimit = { source: 'claude' | 'gemini'; window: string; percentUsed: number; resetsAt?: string }

/** Claude limits as usage-ingest accepts them: `kind` is the window, percent kept to 0-100. */
export function toGBridgeLimits(limits: readonly ClaudeLimit[]): GBridgeLimit[] {
  const byWindow = new Map<string, GBridgeLimit>()
  for (const l of limits) {
    if (typeof l.kind !== 'string' || l.kind.length < 1 || l.kind.length > MAX_WINDOW_LEN) continue
    if (typeof l.percentUsed !== 'number' || !Number.isFinite(l.percentUsed)) continue
    const resetMs = typeof l.resetsAt === 'string' ? Date.parse(l.resetsAt) : NaN
    byWindow.set(l.kind, {
      source: 'claude',
      window: l.kind,
      percentUsed: Math.min(100, Math.max(0, l.percentUsed)),
      ...(Number.isFinite(resetMs) ? { resetsAt: new Date(resetMs).toISOString() } : {}),
    })
  }
  return [...byWindow.values()].slice(0, MAX_LIMITS)
}

/** "5h" → "five_hour", "Ar 7d" → "argon_seven_day": Gemini bucket labels as usage-ingest windows. */
export function geminiWindow(label: string): string | undefined {
  const m = /^(?:(Ar) )?(5h|7d)$/.exec(label.trim())
  if (!m) return undefined
  const base = m[2] === '5h' ? 'five_hour' : 'seven_day'
  return m[1] ? `argon_${base}` : base
}

/** Gemini buckets as usage-ingest accepts them: remaining is turned into used, 0-100. */
export function toGBridgeGemini(buckets: readonly GeminiBucket[]): GBridgeLimit[] {
  const byWindow = new Map<string, GBridgeLimit>()
  for (const b of buckets) {
    const window = typeof b.label === 'string' ? geminiWindow(b.label) : undefined
    if (!window || typeof b.remainingPercent !== 'number' || !Number.isFinite(b.remainingPercent)) continue
    const resetMs = typeof b.resetsAt === 'string' ? Date.parse(b.resetsAt) : NaN
    byWindow.set(window, {
      source: 'gemini',
      window,
      percentUsed: Math.min(100, Math.max(0, 100 - b.remainingPercent)),
      ...(Number.isFinite(resetMs) ? { resetsAt: new Date(resetMs).toISOString() } : {}),
    })
  }
  return [...byWindow.values()].slice(0, MAX_LIMITS)
}

/** Two readings with the same whole percents and reset times are the same value. */
export function gbridgeSignature(limits: readonly GBridgeLimit[]): string {
  return JSON.stringify(limits.map(l => [l.window, Math.round(l.percentUsed), l.resetsAt ?? null]))
}

/** One sender's settings and what it last did. */
export type GBridge = {
  url: string
  key: string
  lastSent?: string
  /** When lastSent went out. */
  lastSentAt: number
  lastTryAt: number
  pending?: GBridgeLimit[]
  /** When the pending value was measured; the send time when not given. */
  pendingAt?: number
  timer?: { cancel: () => void }
  sending?: Promise<void>
  hasWarned: boolean
}

export function createGBridge(url: string, key: string): GBridge {
  return { url, key, lastSentAt: -Infinity, lastTryAt: -Infinity, hasWarned: false }
}

function failGBridge($: Engine, g: GBridge, reason: string): void {
  if (g.hasWarned) return
  g.hasWarned = true
  $.ui.toast(`G-Bridge 전송 실패: ${reason}`)
}

async function sendGBridge($: Engine, g: GBridge, limits: GBridgeLimit[], signature: string, reportedAt: number, now: number): Promise<void> {
  if (!g.key) return failGBridge($, g, 'gbridgeKey 없음')
  try {
    const res = await $.http.fetch(g.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ingest-key': g.key },
      body: JSON.stringify({ reportedAt: new Date(reportedAt).toISOString(), limits }),
      timeoutMs: TIMEOUT_MS,
    })
    if (!res.ok) return failGBridge($, g, String(res.status))
    g.lastSent = signature
    g.lastSentAt = now
    g.hasWarned = false
  } catch {
    failGBridge($, g, '연결 안 됨')
  }
}

async function flushGBridge($: Engine, g: GBridge): Promise<void> {
  if (!g.pending || g.sending) return
  const signature = gbridgeSignature(g.pending)
  const now = await $.clock.now()
  // The same value again goes only once it is old on the phone's side.
  if (signature === g.lastSent && now - g.lastSentAt < RESEND_SAME_MS) {
    g.pending = undefined
    return
  }
  // Another call may have sent or queued while this one read the clock.
  if (!g.pending || g.sending || gbridgeSignature(g.pending) !== signature) return flushGBridge($, g)
  const wait = g.lastTryAt + SEND_EVERY_MS - now
  if (wait > 0) {
    g.timer ??= $.clock.after(wait, () => {
      g.timer = undefined
      void flushGBridge($, g).catch(() => undefined)
    })
    return
  }
  const limits = g.pending
  // A measurement time ahead of this clock would be refused; never send one later than now.
  const reportedAt = Math.min(g.pendingAt ?? now, now)
  g.pending = undefined
  g.pendingAt = undefined
  g.lastTryAt = now
  g.sending = sendGBridge($, g, limits, signature, reportedAt, now).finally(() => {
    g.sending = undefined
  })
  await g.sending
  if (g.pending) await flushGBridge($, g)
}

/**
 * Sends Claude limits to the G-Bridge usage-ingest function: numbers only, never tokens or text.
 * The key goes in a request header through the engine's fetch, never on a command line.
 * Sends a changed value at most once a minute (the newest waits); an unchanged one again after
 * five minutes, so the phone can tell it is current. A failed send changes
 * nothing on screen; it shows one toast until a send works again.
 */
export async function pushToGBridge($: Engine, g: GBridge, limits: readonly ClaudeLimit[]): Promise<void> {
  if (!g.url) return
  const body = toGBridgeLimits(limits)
  if (body.length === 0) return
  g.pending = body
  g.pendingAt = undefined
  await flushGBridge($, g)
}

/**
 * Sends the last good Gemini (Antigravity) reading the same way, with its own once-a-minute limit.
 * `checkedAt` is when agy measured it, so the phone shows the true age of the value.
 */
export async function pushGeminiToGBridge($: Engine, g: GBridge, buckets: readonly GeminiBucket[], checkedAt: number): Promise<void> {
  if (!g.url) return
  const body = toGBridgeGemini(buckets)
  if (body.length === 0 || !Number.isFinite(checkedAt) || checkedAt <= 0) return
  g.pending = body
  g.pendingAt = checkedAt
  await flushGBridge($, g)
}
