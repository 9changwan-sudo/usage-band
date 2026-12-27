import type { EngineInterface as Engine } from 'claude-code'

import type { GeminiContext, GeminiReport } from '../types'
import { parseGeminiTranscriptTail, parseGeminiUsage } from './usage'

const TRANSCRIPT_TAIL_BYTES = 1024 * 1024
// The limits are the account's, so every open session shares one report. Rename the key when its fields change.
const STORE_KEY = 'gemini-report-1'

type Home = { path: string; separator: string }

export async function findHome($: Engine): Promise<Home | undefined> {
  const windows = await $.env.get('USERPROFILE')
  if (windows) return { path: windows, separator: '\\' }
  const unix = await $.env.get('HOME')
  return unix ? { path: unix, separator: '/' } : undefined
}

/** Context of the newest Antigravity conversation, from its transcript under ~/.gemini. */
async function readGeminiContext($: Engine, home: Home): Promise<GeminiContext | undefined> {
  const join = (...parts: string[]) => parts.join(home.separator)
  const brain = join(home.path, '.gemini', 'antigravity-cli', 'brain')
  const dirs = (await $.fs.list(brain)).filter(entry => entry.kind === 'dir')
  const transcripts = await Promise.all(
    dirs.map(async dir => {
      const path = join(brain, dir.name, '.system_generated', 'logs', 'transcript.jsonl')
      const stat = await $.fs.stat(path).catch(() => undefined)
      return stat?.kind === 'file' ? { path, size: stat.size, mtimeMs: stat.mtimeMs } : undefined
    }),
  )
  const newest = transcripts
    .filter(each => each !== undefined)
    .reduce<{ path: string; size: number; mtimeMs: number } | undefined>(
      (best, each) => (best && best.mtimeMs >= each.mtimeMs ? best : each),
      undefined,
    )
  if (!newest) return undefined
  const offset = Math.max(0, newest.size - TRANSCRIPT_TAIL_BYTES)
  const text = await $.fs.read(newest.path, { offset, length: TRANSCRIPT_TAIL_BYTES })
  return parseGeminiTranscriptTail(text)
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Runs agy's own usage report (no model call); `undefined` when agy is not installed. */
async function runAgyUsage($: Engine, home: Home | undefined): Promise<string | undefined> {
  // The Windows installer's own folder first: it may not be on PATH yet. Looked up rather than
  // tried: Windows reports a missing full path as a plain exit 1, in the system's language.
  const localAppData = await $.env.get('LOCALAPPDATA')
  const installed = `${localAppData}\\agy\\bin\\agy.exe`
  const isInstalled = Boolean(localAppData) && (await $.fs.exists(installed).catch(() => false))
  let run
  try {
    run = await $.process.run(
      [isInstalled ? installed : 'agy', '-p', '/usage', '--output-format', 'json', '--print-timeout', '60s'],
      { timeoutMs: 90_000, cwd: home?.path },
    )
  } catch (err) {
    if (/failed to start: ENOENT/.test(messageOf(err))) return undefined
    throw err
  }
  if (run.exitCode !== 0) {
    throw new Error(run.stderr.trim().split('\n').pop() || `exit ${run.exitCode}`)
  }
  return run.stdout
}

/** The newest conversation's context, or `undefined` when there is none to read. */
export async function findGeminiContext($: Engine): Promise<GeminiContext | undefined> {
  const home = await findHome($)
  return home ? readGeminiContext($, home).catch(() => undefined) : undefined
}

async function readShared($: Engine): Promise<GeminiReport | undefined> {
  const saved = (await $.store.get(STORE_KEY).catch(() => undefined)) as GeminiReport | undefined
  return Array.isArray(saved?.buckets) ? saved : undefined
}

// Sharing is a saving, not a need: a store that cannot be written leaves this session its own report.
async function share($: Engine, report: GeminiReport): Promise<void> {
  await $.store.set(STORE_KEY, report).catch(() => undefined)
}

/**
 * The newer of this session's report and the shared one, checked anew once it is `maxAgeMs` old.
 * The time of a check is shared before it runs, so other sessions do not start their own
 * meanwhile, and a failed check counts too: it is not tried again at once.
 */
export async function getGeminiReport(
  $: Engine,
  own: GeminiReport | null,
  maxAgeMs: number,
): Promise<GeminiReport> {
  const triedAt = await $.clock.now()
  const shared = await readShared($)
  const last = shared && (!own || shared.triedAt >= own.triedAt) ? shared : own
  const age = last ? triedAt - last.triedAt : Infinity
  // A negative age is a clock set back: check again.
  if (last && age >= 0 && age < maxAgeMs) return last

  const kept = { buckets: last?.buckets ?? [], checkedAt: last?.checkedAt ?? 0 }
  await share($, { ...kept, error: last?.error, isMissing: last?.isMissing, triedAt })
  let report: GeminiReport
  try {
    const stdout = await runAgyUsage($, await findHome($))
    report =
      stdout === undefined
        ? { buckets: [], checkedAt: triedAt, triedAt, isMissing: true }
        : { buckets: parseGeminiUsage(stdout), checkedAt: triedAt, triedAt }
  } catch (err) {
    report = { ...kept, triedAt, error: messageOf(err).slice(0, 120) }
  }
  await share($, report)
  return report
}
