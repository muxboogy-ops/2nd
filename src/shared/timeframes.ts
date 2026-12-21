export type TimeframeGroup = 'seconds' | 'minutes' | 'hours' | 'higher'

export type TimeframeConfig = {
  id: string
  label: string
  shortLabel: string
  seconds: number
  group: TimeframeGroup
}

/**
 * Full offline multi-timeframe catalog supported by Boogie Replay.
 * Higher timeframes are built purely from imported historical candles.
 */
export const TIMEFRAME_LIST: readonly TimeframeConfig[] = [
  { id: '1m', label: 'M1 (1m)', shortLabel: 'M1', seconds: 60, group: 'minutes' },
  { id: '5m', label: 'M5 (5m)', shortLabel: 'M5', seconds: 300, group: 'minutes' },
  { id: '15m', label: 'M15 (15m)', shortLabel: 'M15', seconds: 900, group: 'minutes' },
  { id: '30m', label: 'M30 (30m)', shortLabel: 'M30', seconds: 1800, group: 'minutes' },
  { id: '1h', label: 'H1 (1h)', shortLabel: 'H1', seconds: 3600, group: 'hours' },
  { id: '4h', label: 'H4 (4h)', shortLabel: 'H4', seconds: 14400, group: 'hours' },
  { id: '1d', label: 'D1 (1d)', shortLabel: 'D1', seconds: 86400, group: 'higher' }
] as const

export const TIMEFRAMES: Record<string, TimeframeConfig> = Object.fromEntries(
  TIMEFRAME_LIST.map((tf) => [tf.id, tf])
)

export const TIMEFRAME_IDS: string[] = TIMEFRAME_LIST.map((tf) => tf.id)
export const DEFAULT_TIMEFRAME = '15m'

export function getTimeframe(tfId: string): TimeframeConfig {
  return TIMEFRAMES[tfId] ?? TIMEFRAMES[DEFAULT_TIMEFRAME]
}

export function getTimeframeSeconds(tfId: string): number {
  return getTimeframe(tfId).seconds
}

/**
 * Compute exact UTC bucket open time (seconds) for any supported timeframe.
 * - `1w` (W1) aligns to Monday 00:00:00 UTC.
 * - `1M` (MN1) aligns to the 1st of the calendar month 00:00:00 UTC.
 * - All others (`5s`..`1d`) floor evenly on UTC epoch seconds.
 */
export function timeframeBucketStart(timeSeconds: number, tfId: string): number {
  const t = Math.floor(Number(timeSeconds))
  if (!Number.isFinite(t)) return 0

  if (tfId === '1M') {
    const d = new Date(t * 1000)
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000)
  }

  if (tfId === '1w') {
    const d = new Date(t * 1000)
    const day = d.getUTCDay() // 0 = Sun, 1 = Mon, ...
    const daysSinceMonday = (day + 6) % 7
    const mondayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysSinceMonday)
    return Math.floor(mondayMs / 1000)
  }

  const step = Math.max(1, getTimeframeSeconds(tfId))
  return Math.floor(t / step) * step
}

/**
 * Compute the last inclusive UTC second covered by the bucket opening at `bucketOpenSeconds`.
 */
export function timeframeBucketEnd(bucketOpenSeconds: number, tfId: string): number {
  const open = timeframeBucketStart(bucketOpenSeconds, tfId)

  if (tfId === '1M') {
    const d = new Date(open * 1000)
    const nextMonthMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
    return Math.floor(nextMonthMs / 1000) - 1
  }

  if (tfId === '1w') {
    return open + 604800 - 1
  }

  const step = Math.max(1, getTimeframeSeconds(tfId))
  return open + step - 1
}

export function alignTimeToInterval(timeSeconds: number, intervalSeconds: number): number {
  const t = Math.floor(Number(timeSeconds))
  const step = Math.max(1, Math.floor(Number(intervalSeconds)) || 1)
  if (!Number.isFinite(t)) return 0
  return Math.floor(t / step) * step
}

export function playheadCoverEnd(openTimeSeconds: number, intervalSeconds: number): number {
  const open = Math.floor(Number(openTimeSeconds))
  const step = Math.max(1, Math.floor(Number(intervalSeconds)) || 1)
  if (!Number.isFinite(open)) return 0
  return open + step - 1
}

export function canBuildTimeframeFromSource(tfId: string, sourceStepSeconds: number): boolean {
  const tf = getTimeframe(tfId)
  const src = Math.max(1, Math.floor(Number(sourceStepSeconds) || 60))
  return tf.seconds >= src
}

export function nearestSupportedTimeframe(stepSeconds: number): string {
  const src = Math.max(1, Math.floor(Number(stepSeconds) || 60))
  for (const tf of TIMEFRAME_LIST) {
    if (tf.seconds >= src) return tf.id
  }
  return '1d'
}

export function formatStepLabel(stepSeconds: number): string {
  const exact = TIMEFRAME_LIST.find((t) => t.seconds === stepSeconds)
  if (exact) return exact.shortLabel
  if (stepSeconds < 60) return `${stepSeconds}s`
  if (stepSeconds < 3600) return `${Math.round(stepSeconds / 60)}m`
  if (stepSeconds < 86400) return `${Math.round(stepSeconds / 3600)}h`
  return `${Math.round(stepSeconds / 86400)}d`
}
