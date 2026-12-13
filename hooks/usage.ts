import type { GeminiBucket, GeminiContext, WarnedLimit } from '../types'

const MINUTE_MS = 60_000
/** Two readings of one window's reset differ by seconds; the next window's is hours away. */
const SAME_RESET_MS = 60 * MINUTE_MS

function windowLabel(window: unknown): string | undefined {
  if (window === '5h') return '5h'
  if (window === 'weekly') return '7d'
  return undefined
}

/**
 * Turns `agy -p "/usage" --output-format json` output into display buckets.
 * Throws when the output is not the usage report, so the caller can say the check failed.
 */
export function parseGeminiUsage(stdout: string): GeminiBucket[] {
  const groups = JSON.parse(stdout)?.command?.data?.groups
  if (!Array.isArray(groups)) throw new Error('unexpected agy output')
  const buckets: GeminiBucket[] = []
  for (const group of groups) {
    const name = String(group?.name ?? '')
    // The "Claude and GPT models" group is Antigravity's own third-party quota; skip it.
    if (/claude|gpt/i.test(name)) continue
    const prefix = /argon/i.test(name) ? 'Ar ' : ''
    for (const bucket of group?.buckets ?? []) {
      const window = windowLabel(bucket?.window)
      const resetsAt = typeof bucket?.reset_time === 'string' ? bucket.reset_time : undefined
      // JSON writers may leave out a zero. With a reset time the window is in use, so a missing
      // fraction is read as nothing left; with neither, there is no reading to show.
      const left = bucket?.remaining_fraction ?? (resetsAt ? 0 : undefined)
      if (!window || typeof left !== 'number') continue
      buckets.push({ label: prefix + window, remainingPercent: Math.round(left * 100), resetsAt })
    }
  }
  return buckets
}

/** The last response's input side (fresh + cache-read tokens) in an Antigravity transcript tail. */
export function parseGeminiTranscriptTail(text: string): GeminiContext | undefined {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? '').trim()
    if (!line.startsWith('{')) continue
    try {
      const entry = JSON.parse(line)
      if (typeof entry.input_tokens === 'number') {
        const cached = typeof entry.cache_read_tokens === 'number' ? entry.cache_read_tokens : 0
        return { tokens: entry.input_tokens + cached }
      }
    } catch {
      // A line cut by the tail read.
    }
  }
  return undefined
}

/** True once a window's reset time has passed: its last reading says nothing about the new one. */
export function isPast(resetsAt: string | undefined, now: number): boolean {
  return resetsAt !== undefined && Date.parse(resetsAt) <= now
}

/** "41m" / "2h" / "6d": time left until a reset; empty when unknown or past. */
export function untilText(resetsAt: string | undefined, now: number): string {
  const ms = resetsAt ? Date.parse(resetsAt) - now : NaN
  return ms > 0 ? spanText(ms) : ''
}

/** "41m" / "2h" / "6d" style length of time. */
export function spanText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/** "84K" / "1.2M" style token count. */
export function tokensText(n: number): string {
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** Whether this window, as told by its reset time, was already warned about. */
export function wasWarned(seen: readonly WarnedLimit[], limit: WarnedLimit): boolean {
  return seen.some(each => {
    if (each.key !== limit.key) return false
    if (!each.resetsAt || !limit.resetsAt) return each.resetsAt === limit.resetsAt
    return Math.abs(Date.parse(each.resetsAt) - Date.parse(limit.resetsAt)) < SAME_RESET_MS
  })
}
