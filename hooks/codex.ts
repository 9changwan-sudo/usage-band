import type { EngineInterface as Engine } from 'claude-code'
import type { CodexStatus } from '../types'
import { findHome } from './gemini'

export function parseCodexTail(text: string): CodexStatus | null {
  const limits: CodexStatus['limits'] = []
  let context: CodexStatus['context']
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"token_count"')) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const p = entry?.payload
    if (entry?.type !== 'event_msg' || p?.type !== 'token_count') continue
    const tokens = p.info?.last_token_usage?.total_tokens
    const window = p.info?.model_context_window
    if (!context && Number.isFinite(tokens) && tokens >= 0 && Number.isFinite(window) && window > 0) {
      context = { tokens, window }
    }
    const rates = p.rate_limits
    if (!rates || (rates.limit_id && rates.limit_id !== 'codex')) continue
    for (const bucket of [rates.primary, rates.secondary]) {
      const label = bucket?.window_minutes === 300 ? '5h' : bucket?.window_minutes === 10080 ? '7d' : undefined
      if (!label) continue
      const used = bucket.used_percent
      const reset = new Date(bucket.resets_at * 1000)
      if (!Number.isFinite(used) || used < 0 || used > 100 || !Number.isFinite(reset.getTime())) continue
      limits.push({ label, used, resetsAt: reset.toISOString() })
    }
    if (limits.length) break
  }
  return limits.length || context ? { limits, context } : null
}

// Rollouts are grouped by start date. Check recent folders for sessions spanning midnight.
export async function readCodex($: Engine): Promise<CodexStatus | null> {
  const home = await findHome($)
  if (!home) return null
  const join = (...parts: string[]) => parts.join(home.separator)
  const root = await $.env.get('CODEX_HOME') || join(home.path, '.codex')
  const files: { path: string; size: number; mtimeMs: number }[] = []
  async function visit(path: string, depth: number): Promise<void> {
    const entries = await $.fs.list(path)
    if (depth) {
      const dirs = entries.filter(e => e.kind === 'dir' && /^\d+$/.test(e.name)).map(e => e.name).sort().reverse()
      for (const name of dirs.slice(0, 2)) {
        await visit(join(path, name), depth - 1)
        if (files.length && depth > 1) break
      }
      return
    }
    for (const e of entries) {
      if (!/^rollout-.*\.jsonl$/.test(e.name)) continue
      const file = join(path, e.name)
      const stat = await $.fs.stat(file).catch(() => undefined)
      if (stat?.kind === 'file') files.push({ path: file, size: stat.size, mtimeMs: stat.mtimeMs })
    }
  }
  await visit(join(root, 'sessions'), 3)
  const length = 1024 * 1024
  for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 3)) {
    const offset = Math.max(0, file.size - length)
    const status = parseCodexTail(await $.fs.read(file.path, { offset, length }))
    if (status) return status
  }
  return null
}
