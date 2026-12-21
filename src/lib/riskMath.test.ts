import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyEntrySpread,
  applyExitSpread,
  calculateRiskMetrics,
  computeAccountStats,
  computePartialCloseLots,
  pnlWithCosts,
  type AccountConfig,
  type JournalTrade
} from './riskMath'
import type { ContractSpec } from './csvImporter'
import {
  isValidPendingPrice,
  isValidPendingStopLoss,
  isValidTakeProfit,
  tradesToCsv
} from './paperTrade'

const SPEC: ContractSpec = {
  contractSize: 1,
  tickSize: 0.01,
  tickValue: 0.01,
  precision: 2,
  spreadPrice: 0.4,
  commissionPerLot: 2
}

const ACCOUNT: AccountConfig = {
  startingBalance: 1000,
  currency: 'USD',
  riskMode: 'percent',
  riskValue: 2,
  sizeMode: 'auto',
  fixedSize: 1,
  leverage: null
}

test('spread applies adversely on both entry and exit', () => {
  assert.equal(applyEntrySpread('long', 100, SPEC), 100.2)
  assert.equal(applyExitSpread('long', 100, SPEC), 99.8)
  assert.equal(applyEntrySpread('short', 100, SPEC), 99.8)
  assert.equal(applyExitSpread('short', 100, SPEC), 100.2)
})

test('pnlWithCosts deducts round-turn commission accurately', () => {
  const res = pnlWithCosts('long', 100, 110, 2, SPEC)
  assert.equal(res.grossPnl, 20)
  assert.equal(res.commission, 4)
  assert.equal(res.netPnl, 16)
})

test('computePartialCloseLots rounds down without over-closing', () => {
  assert.equal(computePartialCloseLots(2, 0.5), 1)
  assert.equal(computePartialCloseLots(2, 0.25), 0.5)
  assert.equal(computePartialCloseLots(1, 0.75), 0.75)
  assert.equal(computePartialCloseLots(1, 1), 1)
})

test('calculateRiskMetrics includes commission in est loss and profit', () => {
  const calc = calculateRiskMetrics({
    accountBalance: 1000,
    account: ACCOUNT,
    spec: SPEC,
    side: 'long',
    entryPrice: 100,
    stopLoss: 90,
    takeProfit: 120
  })
  // Risk budget = $20, stop distance = 10, $1 per 1.0 price move => 2 lots
  assert.equal(calc.positionSize, 2)
  assert.equal(calc.estimatedCommission, 4)
  assert.equal(calc.estimatedLoss, 24) // 20 + 4 fee
  assert.equal(calc.estimatedProfit, 36) // 40 - 4 fee
})

test('computeAccountStats calculates profit factor, expectancy, R, sides, and time buckets', () => {
  const trades: JournalTrade[] = [
    {
      id: 't1',
      side: 'long',
      entryPrice: 100,
      entryTime: Date.UTC(2025, 0, 6, 10, 0) / 1000, // Mon 10:00
      exitPrice: 120,
      exitTime: Date.UTC(2025, 0, 6, 12, 0) / 1000,
      lots: 1,
      pnl: 20,
      commission: 2,
      initialRiskCash: 10,
      exitReason: 'tp',
      takeProfit: 120,
      stopLoss: 90,
      tag: 'BOS',
      note: 'Clean break'
    },
    {
      id: 't2',
      side: 'short',
      entryPrice: 110,
      entryTime: Date.UTC(2025, 0, 7, 14, 0) / 1000, // Tue 14:00
      exitPrice: 120,
      exitTime: Date.UTC(2025, 0, 7, 15, 0) / 1000,
      lots: 1,
      pnl: -10,
      commission: 2,
      initialRiskCash: 10,
      exitReason: 'sl',
      takeProfit: 90,
      stopLoss: 120,
      tag: 'FVG'
    }
  ]

  const stats = computeAccountStats(1000, trades, [], 110, SPEC)
  assert.equal(stats.totalTrades, 2)
  assert.equal(stats.totalPnl, 10)
  assert.equal(stats.totalCommission, 4)
  assert.equal(stats.profitFactor, 2)
  assert.equal(stats.expectancyCash, 5)
  assert.equal(stats.expectancyR, 0.5)
  assert.equal(stats.avgWin, 20)
  assert.equal(stats.avgLoss, 10)
  assert.equal(stats.avgPayoffRatio, 2)
  assert.equal(stats.longStats.trades, 1)
  assert.equal(stats.shortStats.trades, 1)
  assert.equal(stats.dayBreakdown.length, 2)
  assert.equal(stats.hourBreakdown.length, 2)
  assert.equal(stats.drawdownCurve.length, 3)

  const csv = tradesToCsv(trades)
  assert.ok(csv.includes('commission'))
  assert.ok(csv.includes('tag'))
  assert.ok(csv.includes('BOS'))
  assert.ok(csv.includes('Clean break'))
})

test('short P&L and risk metrics apply spread and commission accurately', () => {
  // Short market entry at mid 100 fills at Bid 99.8; exit at mid 90 buys back at Ask 90.2
  const entry = applyEntrySpread('short', 100, SPEC)
  const exit = applyExitSpread('short', 90, SPEC)
  assert.equal(entry, 99.8)
  assert.equal(exit, 90.2)
  const res = pnlWithCosts('short', entry, exit, 2, SPEC)
  assert.equal(Math.round(res.grossPnl * 100) / 100, 19.2)
  assert.equal(res.commission, 4)
  assert.equal(Math.round(res.netPnl * 100) / 100, 15.2)

  // Risk metrics for short with entry 99.8, SL 109.8 (dist 10), TP 79.8 (dist 20)
  const calc = calculateRiskMetrics({
    accountBalance: 1000,
    account: ACCOUNT,
    spec: SPEC,
    side: 'short',
    entryPrice: entry,
    stopLoss: 109.8,
    takeProfit: 79.8
  })
  assert.equal(calc.positionSize, 2)
  assert.equal(calc.estimatedCommission, 4)
  assert.equal(Math.round((calc.estimatedLoss ?? 0) * 100) / 100, 24)
  assert.equal(Math.round((calc.estimatedProfit ?? 0) * 100) / 100, 36)
  assert.equal(Math.round((calc.balanceAfterSl ?? 0) * 100) / 100, 976)
  assert.equal(Math.round((calc.balanceAfterTp ?? 0) * 100) / 100, 1036)
})

test('computeAccountStats keeps same-timestamp closes in exact execution order', () => {
  const ts = Date.UTC(2025, 0, 8, 12, 0) / 1000
  // Stored newest-first (like useTerminalStore.closedTrades):
  // Execution order was: t1 (-100) then t2 (+200) -> balance 1000 -> 900 -> 1100 (max DD = 100, 10%)
  const newestFirst: JournalTrade[] = [
    {
      id: 't2',
      side: 'short',
      entryPrice: 100,
      entryTime: ts - 60,
      exitPrice: 80,
      exitTime: ts,
      lots: 1,
      pnl: 200,
      commission: 0,
      exitReason: 'tp',
      takeProfit: 80,
      stopLoss: 110
    },
    {
      id: 't1',
      side: 'long',
      entryPrice: 100,
      entryTime: ts - 120,
      exitPrice: 90,
      exitTime: ts,
      lots: 1,
      pnl: -100,
      commission: 0,
      exitReason: 'sl',
      takeProfit: 120,
      stopLoss: 90
    }
  ]

  const stats = computeAccountStats(1000, newestFirst, [], null, SPEC)
  assert.deepEqual(stats.equityCurve, [1000, 900, 1100])
  assert.equal(stats.maxDrawdownCash, 100)
  assert.equal(stats.maxDrawdownPct, 10)
  assert.equal(stats.currentBalance, 1100)
})

test('calculateRiskMetrics in fixed mode without SL still computes profit and commission', () => {
  const calc = calculateRiskMetrics({
    accountBalance: 1000,
    account: { ...ACCOUNT, sizeMode: 'fixed', fixedSize: 3 },
    spec: SPEC,
    side: 'short',
    entryPrice: 100,
    stopLoss: null,
    takeProfit: 90
  })
  assert.equal(calc.positionSize, 3)
  assert.equal(calc.estimatedLoss, null)
  assert.equal(calc.estimatedCommission, 6)
  assert.equal(calc.estimatedProfit, 24) // (100 - 90) * 3 - 6
  assert.equal(calc.balanceAfterTp, 1024)
  assert.equal(calc.riskRewardRatio, null)
})

test('pending limit/stop and SL/TP validators enforce correct sides for long and short', () => {
  // Limit orders
  assert.equal(isValidPendingPrice('limit', 'long', 100, 95), true)
  assert.equal(isValidPendingPrice('limit', 'long', 100, 105), false)
  assert.equal(isValidPendingPrice('limit', 'short', 100, 105), true)
  assert.equal(isValidPendingPrice('limit', 'short', 100, 95), false)

  // Stop orders
  assert.equal(isValidPendingPrice('stopLimit', 'long', 100, 105), true)
  assert.equal(isValidPendingPrice('stopLimit', 'long', 100, 95), false)
  assert.equal(isValidPendingPrice('stopLimit', 'short', 100, 95), true)
  assert.equal(isValidPendingPrice('stopLimit', 'short', 100, 105), false)

  // SL & TP sides relative to entry
  assert.equal(isValidPendingStopLoss('long', 100, 90), true)
  assert.equal(isValidPendingStopLoss('long', 100, 110), false)
  assert.equal(isValidPendingStopLoss('short', 100, 110), true)
  assert.equal(isValidPendingStopLoss('short', 100, 90), false)
  assert.equal(isValidTakeProfit('long', 100, 110), true)
  assert.equal(isValidTakeProfit('long', 100, 90), false)
  assert.equal(isValidTakeProfit('short', 100, 90), true)
  assert.equal(isValidTakeProfit('short', 100, 110), false)
})

