import type { EngineInterface as Engine } from 'claude-code'

import type { ClaudeLimit } from '../types'

/** At most one send in this time. A value that comes sooner waits, and only the newest goes. */
export const SEND_EVERY_MS = 60_000
const TIMEOUT_MS = 15_000
// What usage-ingest accepts.
const MAX_LIMITS = 10
const MAX_WINDOW_LEN = 64

/** One limit as usage-ingest reads it. */
export type GBridgeLimit = { source: 'claude'; window: string; percentUsed: number; resetsAt?: string }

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

/** Two readings with the same whole percents and reset times are the same value. */
export function gbridgeSignature(limits: readonly GBridgeLimit[]): string {
  return JSON.stringify(limits.map(l => [l.window, Math.round(l.percentUsed), l.resetsAt ?? null]))
}

/** One sender's settings and what it last did. */
export type GBridge = {
  url: string
  key: string
  lastSent?: string
  lastTryAt: number
  pending?: GBridgeLimit[]
  timer?: { cancel: () => void }
  sending?: Promise<void>
  hasWarned: boolean
}

export function createGBridge(url: string, key: string): GBridge {
  return { url, key, lastTryAt: -Infinity, hasWarned: false }
}

function failGBridge($: Engine, g: GBridge, reason: string): void {
  if (g.hasWarned) return
  g.hasWarned = true
  $.ui.toast(`G-Bridge 전송 실패: ${reason}`)
}

async function sendGBridge($: Engine, g: GBridge, limits: GBridgeLimit[], signature: string, now: number): Promise<void> {
  if (!g.key) return failGBridge($, g, 'gbridgeKey 없음')
  try {
    const res = await $.http.fetch(g.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ingest-key': g.key },
      body: JSON.stringify({ reportedAt: new Date(now).toISOString(), limits }),
      timeoutMs: TIMEOUT_MS,
    })
    if (!res.ok) return failGBridge($, g, String(res.status))
    g.lastSent = signature
    g.hasWarned = false
  } catch {
    failGBridge($, g, '연결 안 됨')
  }
}

async function flushGBridge($: Engine, g: GBridge): Promise<void> {
  if (!g.pending || g.sending) return
  const signature = gbridgeSignature(g.pending)
  if (signature === g.lastSent) {
    g.pending = undefined
    return
  }
  const now = await $.clock.now()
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
  g.pending = undefined
  g.lastTryAt = now
  g.sending = sendGBridge($, g, limits, signature, now).finally(() => {
    g.sending = undefined
  })
  await g.sending
  if (g.pending) await flushGBridge($, g)
}

/**
 * Sends Claude limits to the G-Bridge usage-ingest function: numbers only, never tokens or text.
 * The key goes in a request header through the engine's fetch, never on a command line.
 * Sends only a changed value, at most once a minute (the newest waits). A failed send changes
 * nothing on screen; it shows one toast until a send works again.
 */
export async function pushToGBridge($: Engine, g: GBridge, limits: readonly ClaudeLimit[]): Promise<void> {
  if (!g.url) return
  const body = toGBridgeLimits(limits)
  if (body.length === 0) return
  g.pending = body
  await flushGBridge($, g)
}
