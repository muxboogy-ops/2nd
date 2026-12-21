import type { Candle } from './candleUtils'
import { timeframeBucketStart } from './timeframes'

/**
 * Aggregate any sorted source candle series into any supported timeframe (`5s`..`1M`).
 * Uses exact Monday-aligned weeks for `1w` and calendar-month bounds for `1M`.
 */
export function aggregateCandlesForTimeframe(sourceCandles: Candle[], tfId: string): Candle[] {
  if (!Array.isArray(sourceCandles) || sourceCandles.length === 0) return []

  const out: Candle[] = []
  let bucketOpen = Number.NaN
  let open = 0
  let high = 0
  let low = 0
  let close = 0
  let volume = 0
  let hasVolume = false

  const flush = () => {
    if (!Number.isFinite(bucketOpen)) return
    const bar: Candle = { time: bucketOpen, open, high, low, close }
    if (hasVolume) bar.volume = volume
    out.push(bar)
  }

  for (let i = 0; i < sourceCandles.length; i += 1) {
    const c = sourceCandles[i]
    const t = Math.floor(Number(c.time))
    if (!Number.isFinite(t)) continue
    const bOpen = timeframeBucketStart(t, tfId)

    if (bOpen !== bucketOpen) {
      flush()
      bucketOpen = bOpen
      open = c.open
      high = c.high
      low = c.low
      close = c.close
      volume = c.volume ?? 0
      hasVolume = c.volume != null
    } else {
      if (c.high > high) high = c.high
      if (c.low < low) low = c.low
      close = c.close
      if (c.volume != null) {
        volume += c.volume
        hasVolume = true
      }
    }
  }

  flush()
  return out
}

/**
 * Strict zero-leakage forming candle builder.
 * `slice` must contain ONLY source candles inside `[bucketOpen, replayHorizonSec]`.
 */
export function formingCandleForTimeframe(slice: Candle[], tfId: string): Candle | null {
  if (!Array.isArray(slice) || slice.length === 0) return null
  const first = slice[0]
  const bucketOpen = timeframeBucketStart(first.time, tfId)
  let open = first.open
  let high = first.high
  let low = first.low
  let close = first.close
  let volume = first.volume ?? 0
  let hasVolume = first.volume != null

  for (let i = 1; i < slice.length; i += 1) {
    const c = slice[i]
    if (c.high > high) high = c.high
    if (c.low < low) low = c.low
    close = c.close
    if (c.volume != null) {
      volume += c.volume
      hasVolume = true
    }
  }

  const bar: Candle = { time: bucketOpen, open, high, low, close }
  if (hasVolume) bar.volume = volume
  return bar
}

/**
 * Strict zero-leakage point-in-time candle slicer for any timeframe.
 * - Completed buckets strictly before the active bucket are returned as-is from `tfCandles`.
 * - The active bucket covering `replayHorizonSec` is synthesized ONLY from `sourceCandles`
 *   with `activeBucketOpen <= time <= replayHorizonSec`.
 */
export function sliceVisibleCandlesNoLeak(params: {
  tfId: string
  tfCandles: Candle[]
  sourceCandles: Candle[]
  replayHorizonSec: number | null
  tfBucketEndFn: (open: number, tfId: string) => number
}): { candles: Candle[]; formingTime: number | null } {
  const { tfId, tfCandles, sourceCandles, replayHorizonSec, tfBucketEndFn } = params
  if (!tfCandles.length) return { candles: [], formingTime: null }
  if (replayHorizonSec == null) return { candles: tfCandles, formingTime: null }

  const activeOpen = timeframeBucketStart(replayHorizonSec, tfId)
  const activeEnd = tfBucketEndFn(activeOpen, tfId)

  // Binary search for largest index with time <= target
  const findAtOrBefore = (arr: Candle[], target: number): number => {
    let lo = 0
    let hi = arr.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (arr[mid].time <= target) {
        ans = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return ans
  }

  // If the horizon covers the entire bucket close, return complete bar
  if (replayHorizonSec >= activeEnd) {
    const idx = findAtOrBefore(tfCandles, activeOpen)
    return {
      candles: idx >= 0 ? tfCandles.slice(0, idx + 1) : [],
      formingTime: null
    }
  }

  // Otherwise take strictly completed bars before activeOpen
  const completedIdx = findAtOrBefore(tfCandles, activeOpen - 1)
  const completed = completedIdx >= 0 ? tfCandles.slice(0, completedIdx + 1) : []

  // Build active forming candle strictly from source candles in [activeOpen, replayHorizonSec]
  const lastSrcIdx = findAtOrBefore(sourceCandles, replayHorizonSec)
  if (lastSrcIdx < 0) return { candles: completed, formingTime: null }

  const slice: Candle[] = []
  for (let i = lastSrcIdx; i >= 0; i -= 1) {
    const c = sourceCandles[i]
    if (c.time < activeOpen) break
    slice.push(c)
  }
  if (!slice.length) return { candles: completed, formingTime: null }
  slice.reverse()

  const forming = formingCandleForTimeframe(slice, tfId)
  if (!forming) return { candles: completed, formingTime: null }

  return {
    candles: [...completed, forming],
    formingTime: forming.time
  }
}

export type LatestBarUpdate = {
  closedPrevBar: Candle | null
  lastBar: Candle | null
  formingTime: number | null
  barCount: number
  firstTime: number | null
}

function findBarAtOrBefore(arr: Candle[], target: number): number {
  let lo = 0
  let hi = arr.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].time <= target) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/**
 * Zero-allocation point-in-time bar lookup for O(1) incremental replay ticks.
 * Never slices or copies `tfCandles` or `sourceCandles`.
 */
export function getLatestBarUpdateNoLeak(params: {
  tfId: string
  tfCandles: Candle[]
  sourceCandles: Candle[]
  replayHorizonSec: number | null
  tfBucketEndFn: (open: number, tfId: string) => number
}): LatestBarUpdate {
  const { tfId, tfCandles, sourceCandles, replayHorizonSec, tfBucketEndFn } = params
  if (!tfCandles.length) {
    return { closedPrevBar: null, lastBar: null, formingTime: null, barCount: 0, firstTime: null }
  }
  const firstTime = tfCandles[0].time
  if (replayHorizonSec == null) {
    const len = tfCandles.length
    return {
      closedPrevBar: len >= 2 ? tfCandles[len - 2] : null,
      lastBar: tfCandles[len - 1],
      formingTime: null,
      barCount: len,
      firstTime
    }
  }

  const activeOpen = timeframeBucketStart(replayHorizonSec, tfId)
  const activeEnd = tfBucketEndFn(activeOpen, tfId)

  // Fast path: bucket is complete
  if (replayHorizonSec >= activeEnd) {
    const idx = findBarAtOrBefore(tfCandles, activeOpen)
    if (idx < 0) {
      return { closedPrevBar: null, lastBar: null, formingTime: null, barCount: 0, firstTime: null }
    }
    return {
      closedPrevBar: idx >= 1 ? tfCandles[idx - 1] : null,
      lastBar: tfCandles[idx],
      formingTime: null,
      barCount: idx + 1,
      firstTime
    }
  }

  // Forming higher-timeframe bucket: build strictly from [activeOpen, replayHorizonSec] without allocations
  const completedIdx = findBarAtOrBefore(tfCandles, activeOpen - 1)
  const closedPrevBar = completedIdx >= 0 ? tfCandles[completedIdx] : null
  const lastSrcIdx = findBarAtOrBefore(sourceCandles, replayHorizonSec)

  if (lastSrcIdx < 0 || sourceCandles[lastSrcIdx].time < activeOpen) {
    return {
      closedPrevBar: completedIdx >= 1 ? tfCandles[completedIdx - 1] : null,
      lastBar: closedPrevBar,
      formingTime: null,
      barCount: completedIdx + 1,
      firstTime: completedIdx >= 0 ? firstTime : null
    }
  }

  let firstIdx = lastSrcIdx
  let high = sourceCandles[lastSrcIdx].high
  let low = sourceCandles[lastSrcIdx].low
  const close = sourceCandles[lastSrcIdx].close
  let volume = sourceCandles[lastSrcIdx].volume ?? 0
  let hasVolume = sourceCandles[lastSrcIdx].volume != null

  for (let i = lastSrcIdx - 1; i >= 0; i -= 1) {
    const c = sourceCandles[i]
    if (c.time < activeOpen) break
    firstIdx = i
    if (c.high > high) high = c.high
    if (c.low < low) low = c.low
    if (c.volume != null) {
      volume += c.volume
      hasVolume = true
    }
  }

  const forming: Candle = {
    time: activeOpen,
    open: sourceCandles[firstIdx].open,
    high,
    low,
    close
  }
  if (hasVolume) forming.volume = volume

  return {
    closedPrevBar,
    lastBar: forming,
    formingTime: activeOpen,
    barCount: completedIdx + 2,
    firstTime: completedIdx >= 0 ? firstTime : activeOpen
  }
}

