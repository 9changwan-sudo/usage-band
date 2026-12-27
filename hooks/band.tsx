import type { ElementTable, RenderChildren } from 'claude-code'

import type { ClaudeLimit, CodexStatus, ContextFill, GeminiStatus } from '../types'
import { isPast, spanText, tokensText, untilText } from './usage'

export const WARN_PERCENT_USED = 80

const COLORS = { codex: '#10A37F', claude: '#D97757', gemini: '#4C8DF6', warning: '#E8A33D', track: '#8080804D' }
const BAR_WIDTH = 32
const BAR_HEIGHT = 6
const TEXT_BAR_CELLS = 5
const NAME_COLS = 3

/**
 * Fixed grids so all rows line up: name, 5h, 7d, Ctx, then any extra limit last, so a narrow
 * window cuts the extra before the context. Widths are in text columns, each fitting its longest
 * content ("7d ■■■■■ 100% · 59m"). The first layout whose `min` fits is used.
 */
const LAYOUTS = [
  { min: 70, cell: 19, ctx: 26, hasBar: true, hasDetail: true },
  { min: 46, cell: 13, ctx: 14, hasBar: true, hasDetail: false },
  { min: 0, cell: 7, ctx: 8, hasBar: false, hasDetail: false },
] as const

type Limit = { label: string; used: number; resetsAt?: string }

export type BandInput = {
  Box: ElementTable<'desktop'>['Box']
  Text: ElementTable<'desktop'>['Text']
  Svg?: ElementTable<'desktop'>['Svg']
  columns: number
  now: number
  limits: readonly ClaudeLimit[]
  context: ContextFill | null
  codex?: CodexStatus | null
  gemini: GeminiStatus | null
  /** Antigravity reports no context window, so its fill is measured against this setting. */
  geminiWindow: number
}

export function claudeLabel(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  if (kind === 'spend_limit') return 'Spend'
  return kind
}

/** Rounded horizontal bar as SVG markup; the fill is clipped to the track. */
function barSvg(used: number, color: string): string {
  const width = Math.round((BAR_WIDTH * Math.max(0, Math.min(100, used))) / 100)
  const radius = BAR_HEIGHT / 2
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" viewBox="0 0 ${BAR_WIDTH} ${BAR_HEIGHT}">` +
    `<defs><clipPath id="c"><rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${radius}"/></clipPath></defs>` +
    `<rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${radius}" fill="${COLORS.track}"/>` +
    `<rect width="${width}" height="${BAR_HEIGHT}" fill="${color}" clip-path="url(#c)"/>` +
    `</svg>`
  )
}

function textBar(used: number): string {
  const filled = Math.max(0, Math.min(TEXT_BAR_CELLS, Math.round((used / 100) * TEXT_BAR_CELLS)))
  return '■'.repeat(filled) + '□'.repeat(TEXT_BAR_CELLS - filled)
}

export function drawBand({ Box, Text, Svg, columns, now, limits, context, codex, gemini, geminiWindow }: BandInput) {
  const small = { size: 'caption', wrap: 'truncate' } as const
  const layout = LAYOUTS.find(each => columns >= each.min) ?? LAYOUTS[0]
  const dim = (text: string) => <Text {...small} dimColor>{text}</Text>

  // "■■□□□ 43% · 2h": the one way a fill is drawn, for limits and contexts alike.
  const fill = (name: string, color: string, used: number, detail: string) => {
    const isHigh = used >= WARN_PERCENT_USED
    const percent = Math.round(used)
    const figure = `${percent}%${layout.hasDetail && detail ? ` · ${detail}` : ''}`
    const textColor = isHigh ? 'warning' : 'text'
    const bar = Svg ? (
      <Svg
        source={barSvg(used, isHigh ? COLORS.warning : color)}
        alt={`${name} ${percent}% used`}
        width={BAR_WIDTH}
        height={BAR_HEIGHT}
      />
    ) : (
      <Text {...small} color={textColor}>{textBar(used)}</Text>
    )
    return [...(layout.hasBar ? [bar] : []), <Text {...small} color={textColor}>{figure}</Text>]
  }

  const labelled = (width: number, label: string, body: RenderChildren[]) => (
    <Box width={width} flexShrink={0} flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={1}>
      <Box width={label.length} flexShrink={0}>{dim(label)}</Box>
      {body}
    </Box>
  )

  // A missing limit leaves its cell empty, keeping the grid. Past its reset a window starts over empty.
  const limitCell = (limit: Limit | undefined, color: string) => {
    if (!limit) return <Box width={layout.cell} flexShrink={0} />
    const used = isPast(limit.resetsAt, now) ? 0 : limit.used
    const width = layout.cell + Math.max(0, limit.label.length - 2)
    return labelled(width, limit.label, fill(limit.label, color, used, untilText(limit.resetsAt, now)))
  }

  const contextFill = (name: string, color: string, c: ContextFill & { tokens: number }) =>
    fill(
      `${name} ctx`,
      color,
      c.percent ?? Math.min(100, (c.tokens / c.window) * 100),
      `${tokensText(c.tokens)}/${tokensText(c.window)}`,
    )

  const row = (p: {
    name: string
    nameColor?: string
    color: string
    limits: Limit[]
    // Shown across the two limit cells when there is no limit to show.
    message: RenderChildren
    context: RenderChildren[]
    note?: string
  }) => {
    const find = (label: string) => p.limits.find(limit => limit.label === label)
    const extras = p.limits.filter(limit => limit.label !== '5h' && limit.label !== '7d')
    const extra = extras.find(limit => limit.label.endsWith('7d')) ?? extras[0]
    return (
      <Box flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={1}>
        <Box width={NAME_COLS} flexShrink={0}>
          <Text {...small} bold color={p.nameColor}>{p.name}</Text>
        </Box>
        {p.limits.length === 0 ? (
          <Box width={layout.cell * 2 + 1} flexShrink={0}>{p.message}</Box>
        ) : (
          [limitCell(find('5h'), p.color), limitCell(find('7d'), p.color)]
        )}
        {labelled(layout.ctx, 'Ctx', p.context)}
        {extra ? limitCell(extra, p.color) : null}
        {p.note ? dim(p.note) : null}
      </Box>
    )
  }

  const claudeContext = () => {
    if (context === null) return [dim('wait')]
    const { tokens } = context
    if (tokens !== undefined) return contextFill('CL', COLORS.claude, { ...context, tokens })
    return [dim(`${layout.hasDetail ? 'pending · ' : ''}${layout.hasBar ? 'win ' : ''}${tokensText(context.window)}`)]
  }

  const geminiContext = () => {
    if (gemini === null) return [dim(layout.hasBar ? 'checking…' : '…')]
    if (!gemini.context) return [dim(layout.hasBar ? 'no conv' : '--')]
    return contextFill('GM', COLORS.gemini, { ...gemini.context, window: geminiWindow })
  }

  return (
    <Box flexDirection="column">
      {row({
        name: 'CL',
        nameColor: 'claude',
        color: COLORS.claude,
        limits: limits.map(l => ({ label: claudeLabel(l.kind), used: l.percentUsed, resetsAt: l.resetsAt })),
        message: dim('waiting'),
        context: claudeContext(),
      })}
      {gemini?.isMissing
        ? null
        : row({
            name: 'GM',
            color: COLORS.gemini,
            limits: (gemini?.buckets ?? []).map(b => ({
              label: b.label,
              used: 100 - b.remainingPercent,
              resetsAt: b.resetsAt,
            })),
            message: gemini?.error ? (
              <Text {...small} color="error">{`ERR: ${gemini.error}`}</Text>
            ) : (
              // A first check under way, here or in another session, has no good one before it.
              dim(gemini?.checkedAt ? 'no limits' : 'checking…')
            ),
            context: geminiContext(),
            note: gemini?.error && gemini.buckets.length > 0 ? `${spanText(now - gemini.checkedAt)} old` : undefined,
          })}
      {codex ? row({
        name: 'CX',
        color: COLORS.codex,
        limits: codex.limits,
        message: dim('no limits'),
        context: codex.context ? contextFill('CX', COLORS.codex, codex.context) : [dim('--')],
      }) : null}
    </Box>
  )
}
