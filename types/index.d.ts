/** One Claude rate-limit window, as the last API response reported it. */
export type ClaudeLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type CodexStatus = {
  limits: { label: string; used: number; resetsAt: string }[]
  context?: { tokens: number; window: number }
}

/** One Gemini (Antigravity CLI) quota bucket. */
export type GeminiBucket = { label: string; remainingPercent: number; resetsAt?: string }

/** The newest Antigravity conversation's context: input tokens of its last response. */
export type GeminiContext = { tokens: number }

/**
 * The last Gemini quota check, tried at `triedAt`. After a failed one, `error` says why, while
 * `buckets` and `checkedAt` stay those of the last good check. `isMissing`: agy is not installed.
 */
export type GeminiReport = {
  buckets: GeminiBucket[]
  checkedAt: number
  triedAt: number
  error?: string
  isMissing?: boolean
}

/** The report as this session shows it, with the newest conversation's context. */
export type GeminiStatus = GeminiReport & { context?: GeminiContext }

/** This session's context window: tokens in use, the window size, and the fill as a percentage. */
export type ContextFill = { tokens?: number; window: number; percent?: number }

/** A limit window the person was already warned about. */
export type WarnedLimit = { key: string; resetsAt?: string }

declare module 'claude-code' {
  interface PluginState {
    'usage-band': {
      claude: Shaped<ClaudeLimit[]>
      context: Shaped<ContextFill | null>
      codex: Shaped<CodexStatus | null>
      gemini: Shaped<GeminiStatus | null>
      warned: Shaped<WarnedLimit[]>
      minute: number
    }
  }
}
