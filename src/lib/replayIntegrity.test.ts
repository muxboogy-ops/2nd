import test from 'node:test'
import assert from 'node:assert/strict'
import type { Candle } from '../shared/candleUtils'
import {
  aggregateCandlesForTimeframe,
  getLatestBarUpdateNoLeak,
  sliceVisibleCandlesNoLeak
} from '../shared/candleAggregate'
import { timeframeBucketEnd } from '../shared/timeframes'
import { parseHistoricalCsv } from './csvImporter'
import { evaluateStopTakeProfit, rewindTradesAfterStepBack } from './paperTrade'

function makeM1Series(startSec: number, count: number): Candle[] {
  const out: Candle[] = []
  let price = 100
  for (let i = 0; i < count; i += 1) {
    const open = price
    const close = price + ((i % 3) - 1) * 0.5 + 0.25
    const high = Math.max(open, close) + 1.0
    const low = Math.min(open, close) - 0.8
    out.push({
      time: startSec + i * 60,
      open,
      high,
      low,
      close,
      volume: 10 + i
    })
    price = close
  }
  return out
}

test('getLatestBarUpdateNoLeak matches sliceVisibleCandlesNoLeak with zero future leakage', () => {
  // Start cleanly at 2025-01-01 00:00:00 UTC
  const start = 1735689600
  const m1 = makeM1Series(start, 120) // 2 full hours of M1
  const h1 = aggregateCandlesForTimeframe(m1, '1h')

  // Check halfway through the 2nd hour (01:29:59 UTC => 30 bars into hour 2)
  const horizon = start + 60 * 89 + 59
  const sliced = sliceVisibleCandlesNoLeak({
    tfId: '1h',
    tfCandles: h1,
    sourceCandles: m1,
    replayHorizonSec: horizon,
    tfBucketEndFn: timeframeBucketEnd
  })
  const latest = getLatestBarUpdateNoLeak({
    tfId: '1h',
    tfCandles: h1,
    sourceCandles: m1,
    replayHorizonSec: horizon,
    tfBucketEndFn: timeframeBucketEnd
  })

  assert.equal(latest.barCount, sliced.candles.length)
  assert.equal(latest.formingTime, start + 3600)
  assert.deepEqual(latest.lastBar, sliced.candles[sliced.candles.length - 1])
  assert.deepEqual(latest.closedPrevBar, h1[0])

  // Verify forming bar high/low only reflects m1[60..89], never m1[90..119]
  const allowed = m1.slice(60, 90)
  const expectedHigh = Math.max(...allowed.map((c) => c.high))
  const expectedLow = Math.min(...allowed.map((c) => c.low))
  assert.equal(latest.lastBar?.high, expectedHigh)
  assert.equal(latest.lastBar?.low, expectedLow)
  assert.equal(latest.lastBar?.close, allowed[allowed.length - 1].close)
})

test('incremental replay bar counts step smoothly by 0 inside bucket and 1 on bucket rollover', () => {
  const start = 1735689600
  const m1 = makeM1Series(start, 60)
  const m15 = aggregateCandlesForTimeframe(m1, '15m')

  let prevCount = 0
  let prevLastTime = -1
  for (let i = 0; i < m1.length; i += 1) {
    const horizon = timeframeBucketEnd(m1[i].time, '1m')
    const upd = getLatestBarUpdateNoLeak({
      tfId: '15m',
      tfCandles: m15,
      sourceCandles: m1,
      replayHorizonSec: horizon,
      tfBucketEndFn: timeframeBucketEnd
    })
    assert.ok(upd.lastBar != null)
    if (prevCount > 0) {
      const delta = upd.barCount - prevCount
      assert.ok(delta === 0 || delta === 1, `unexpected delta=${delta} at i=${i}`)
      assert.ok(
        upd.lastBar.time >= prevLastTime,
        `timestamp regressed at i=${i}: ${upd.lastBar.time} < ${prevLastTime}`
      )
    }
    prevCount = upd.barCount
    prevLastTime = upd.lastBar.time
  }
  assert.equal(prevCount, m15.length)
})

test('evaluateStopTakeProfit uses SL conservatively when both hit on same bar', () => {
  const hit = evaluateStopTakeProfit(
    {
      id: 'p1',
      side: 'long',
      entryPrice: 100,
      entryTime: 1000,
      lots: 1,
      stopLoss: 95,
      takeProfit: 110
    },
    { high: 112, low: 94, close: 105 }
  )
  assert.deepEqual(hit, { hit: 'sl', price: 95 })
})

test('rewindTradesAfterStepBack reopens closed trade when stepping back across exit candle', () => {
  const res = rewindTradesAfterStepBack({
    positions: [],
    pendingOrders: [],
    closedTrades: [
      {
        id: 't1',
        side: 'long',
        entryPrice: 100,
        entryTime: 1000,
        exitPrice: 110,
        exitTime: 1900,
        lots: 1,
        pnl: 10,
        exitReason: 'tp',
        takeProfit: 110,
        stopLoss: 95
      }
    ],
    orderHistory: [],
    leftCandleTime: 1800,
    leftCoverEnd: 2699,
    currentCandleTime: 1799
  })

  assert.equal(res.closedTrades.length, 0)
  assert.equal(res.positions.length, 1)
  assert.equal(res.positions[0].id, 't1')
  assert.equal(res.positions[0].entryPrice, 100)
})

test('parseHistoricalCsv parses MT5 rows and repairs inconsistent wicks', () => {
  const csv = [
    'DATE\tTIME\tOPEN\tHIGH\tLOW\tCLOSE\tTICKVOL',
    '2025.01.02\t00:00:00\t100.00\t99.50\t101.00\t100.50\t25',
    '2025.01.02\t00:01:00\t100.50\t101.20\t100.10\t100.90\t30',
    '2025.01.02\t00:02:00\t100.90\t101.40\t100.40\t101.10\t28'
  ].join('\n')

  const res = parseHistoricalCsv({ text: csv, fileName: 'PainX_400_M1.csv' })
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.candles.length, 3)
  assert.equal(res.sourceStepSeconds, 60)
  assert.equal(res.repairedRows, 1)
  assert.equal(res.candles[0].high, 100.5)
  assert.equal(res.candles[0].low, 100.0)
  assert.equal(res.instrument, 'PainX 400')
})
