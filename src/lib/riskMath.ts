import type { ContractSpec } from '@/src/lib/csvImporter'
import type { ClosedTrade, Position, PositionSide } from '@/src/lib/paperTrade'

export type RiskMode = 'percent' | 'fixed'
export type SizeMode = 'auto' | 'fixed'

export type AccountConfig = {
  startingBalance: number
  currency: string
  riskMode: RiskMode
  riskValue: number // percent (e.g. 1 or 2) OR fixed cash amount
  sizeMode: SizeMode
  fixedSize: number // lots / units when sizeMode === 'fixed'
  leverage: number | null // optional, e.g. 30, 100, 500
}

export const DEFAULT_ACCOUNT_CONFIG: AccountConfig = {
  startingBalance: 10000,
  currency: 'USD',
  riskMode: 'percent',
  riskValue: 1,
  sizeMode: 'auto',
  fixedSize: 1,
  leverage: null
}

export const JOURNAL_TAGS = [
  'BOS',
  'FVG',
  'OB',
  'Sweep',
  'Breakout',
  'Trend',
  'Reversal',
  'Scalp'
] as const

export function getEffectiveSpread(spec: ContractSpec): number {
  const s = Number(spec.spreadPrice)
  return Number.isFinite(s) && s > 0 ? s : 0
}

export function getEffectiveCommission(spec: ContractSpec): number {
  const c = Number(spec.commissionPerLot)
  return Number.isFinite(c) && c > 0 ? c : 0
}

/** Market buy fills at Ask (mid + spread/2); market sell fills at Bid (mid - spread/2). */
export function applyEntrySpread(
  side: PositionSide,
  midPrice: number,
  spec: ContractSpec
): number {
  const half = getEffectiveSpread(spec) / 2
  return side === 'long' ? midPrice + half : midPrice - half
}

/** Closing a long sells at Bid (mid - spread/2); closing a short buys at Ask (mid + spread/2). */
export function applyExitSpread(
  side: PositionSide,
  midPrice: number,
  spec: ContractSpec
): number {
  const half = getEffectiveSpread(spec) / 2
  return side === 'long' ? midPrice - half : midPrice + half
}

export function commissionForLots(size: number, spec: ContractSpec): number {
  if (!Number.isFinite(size) || size <= 0) return 0
  return getEffectiveCommission(spec) * size
}

export function priceDistanceToMoney(
  priceDelta: number,
  size: number,
  spec: ContractSpec
): number {
  const tickSize = spec.tickSize > 0 ? spec.tickSize : 0.0001
  const tickValue = spec.tickValue > 0 ? spec.tickValue : spec.contractSize * tickSize
  return (priceDelta / tickSize) * tickValue * size
}

export function pnlWithSpec(
  side: PositionSide,
  entryPrice: number,
  exitPrice: number,
  size: number,
  spec: ContractSpec
): number {
  const delta = side === 'long' ? exitPrice - entryPrice : entryPrice - exitPrice
  return priceDistanceToMoney(delta, size, spec)
}

export function pnlWithCosts(
  side: PositionSide,
  entryPrice: number,
  exitPrice: number,
  size: number,
  spec: ContractSpec,
  commissionOverride?: number
): { grossPnl: number; commission: number; netPnl: number } {
  const grossPnl = pnlWithSpec(side, entryPrice, exitPrice, size, spec)
  const commission =
    commissionOverride != null && Number.isFinite(commissionOverride) && commissionOverride >= 0
      ? commissionOverride
      : commissionForLots(size, spec)
  return {
    grossPnl,
    commission,
    netPnl: grossPnl - commission
  }
}

/** Compute partial-close lot size cleanly without over-closing. */
export function computePartialCloseLots(currentLots: number, fraction: number): number {
  if (!Number.isFinite(currentLots) || currentLots <= 0) return 0
  const frac = Math.min(1, Math.max(0, Number(fraction) || 0))
  if (frac >= 0.999) return currentLots
  const raw = currentLots * frac
  const rounded =
    currentLots >= 10
      ? Math.floor(raw * 100 + 1e-9) / 100
      : Math.floor(raw * 10000 + 1e-9) / 10000
  if (rounded <= 0 || rounded >= currentLots) {
    return currentLots
  }
  return rounded
}

export type RiskCalcResult = {
  riskBudget: number
  positionSize: number
  stopDistancePrice: number | null
  stopDistanceTicks: number | null
  estimatedLoss: number | null
  estimatedProfit: number | null
  estimatedCommission: number
  riskRewardRatio: number | null
  balanceAfterSl: number | null
  balanceAfterTp: number | null
  riskPercentOfBalance: number | null
  marginRequired: number | null
  freeMargin: number | null
}

export function calculateRiskMetrics(params: {
  accountBalance: number
  account: AccountConfig
  spec: ContractSpec
  side: PositionSide
  entryPrice: number | null
  stopLoss: number | null
  takeProfit: number | null
}): RiskCalcResult {
  const { accountBalance, account, spec, side, entryPrice, stopLoss, takeProfit } = params
  const safeBalance = Math.max(0, Number.isFinite(accountBalance) ? accountBalance : 0)
  const riskBudget =
    account.riskMode === 'percent'
      ? (safeBalance * Math.max(0, account.riskValue)) / 100
      : Math.max(0, account.riskValue)

  const tickSize = spec.tickSize > 0 ? spec.tickSize : 0.0001
  const tickValue = spec.tickValue > 0 ? spec.tickValue : spec.contractSize * tickSize
  const moneyPerUnitPrice = tickValue / tickSize

  let stopDistancePrice: number | null = null
  let stopDistanceTicks: number | null = null
  if (entryPrice != null && stopLoss != null && Number.isFinite(entryPrice) && Number.isFinite(stopLoss)) {
    const validSl = side === 'long' ? stopLoss < entryPrice : stopLoss > entryPrice
    if (validSl) {
      stopDistancePrice = Math.abs(entryPrice - stopLoss)
      stopDistanceTicks = stopDistancePrice / tickSize
    }
  }

  let positionSize = Math.max(0, account.fixedSize)
  if (account.sizeMode === 'auto') {
    if (stopDistancePrice != null && stopDistancePrice > 0 && moneyPerUnitPrice > 0) {
      const raw = riskBudget / (stopDistancePrice * moneyPerUnitPrice)
      positionSize =
        raw >= 10
          ? Math.floor(raw * 100 + 1e-9) / 100
          : Math.floor(raw * 10000 + 1e-9) / 10000
    } else {
      positionSize = 0
    }
  }

  const estimatedCommission = commissionForLots(positionSize, spec)
  const rawLoss =
    stopDistancePrice != null && positionSize > 0
      ? stopDistancePrice * moneyPerUnitPrice * positionSize
      : null
  const estimatedLoss = rawLoss != null ? rawLoss + estimatedCommission : null

  let estimatedProfit: number | null = null
  if (entryPrice != null && takeProfit != null && Number.isFinite(entryPrice) && Number.isFinite(takeProfit) && positionSize > 0) {
    const validTp = side === 'long' ? takeProfit > entryPrice : takeProfit < entryPrice
    if (validTp) {
      estimatedProfit =
        Math.abs(takeProfit - entryPrice) * moneyPerUnitPrice * positionSize - estimatedCommission
    }
  }

  const riskRewardRatio =
    estimatedLoss != null && estimatedLoss > 0 && estimatedProfit != null
      ? estimatedProfit / estimatedLoss
      : null

  const balanceAfterSl = estimatedLoss != null ? safeBalance - estimatedLoss : null
  const balanceAfterTp = estimatedProfit != null ? safeBalance + estimatedProfit : null
  const riskPercentOfBalance =
    estimatedLoss != null && safeBalance > 0 ? (estimatedLoss / safeBalance) * 100 : null

  let marginRequired: number | null = null
  let freeMargin: number | null = null
  if (
    account.leverage != null &&
    account.leverage > 0 &&
    entryPrice != null &&
    entryPrice > 0 &&
    positionSize > 0
  ) {
    const notional = entryPrice * spec.contractSize * positionSize
    marginRequired = notional / account.leverage
    freeMargin = safeBalance - marginRequired
  }

  return {
    riskBudget,
    positionSize,
    stopDistancePrice,
    stopDistanceTicks,
    estimatedLoss,
    estimatedProfit,
    estimatedCommission,
    riskRewardRatio,
    balanceAfterSl,
    balanceAfterTp,
    riskPercentOfBalance,
    marginRequired,
    freeMargin
  }
}

export type SideAnalytics = {
  trades: number
  wins: number
  losses: number
  breakeven: number
  winRate: number | null
  grossProfit: number
  grossLoss: number
  profitFactor: number | null
  netPnl: number
  avgWin: number | null
  avgLoss: number | null
}

export type TimeBucketStat = {
  key: string
  label: string
  trades: number
  wins: number
  netPnl: number
}

export type AccountStats = {
  startingBalance: number
  currentBalance: number
  equity: number
  totalPnl: number
  totalReturnPct: number
  totalCommission: number
  grossProfit: number
  grossLoss: number
  profitFactor: number | null
  expectancyCash: number | null
  expectancyR: number | null
  avgWin: number | null
  avgLoss: number | null
  avgPayoffRatio: number | null
  maxDrawdownCash: number
  maxDrawdownPct: number
  largestWin: number | null
  largestLoss: number | null
  totalTrades: number
  wins: number
  losses: number
  breakeven: number
  winRate: number | null
  currentConsecutiveWins: number
  maxConsecutiveWins: number
  currentConsecutiveLosses: number
  maxConsecutiveLosses: number
  totalRiskTaken: number
  equityCurve: number[]
  drawdownCurve: number[]
  longStats: SideAnalytics
  shortStats: SideAnalytics
  dayBreakdown: TimeBucketStat[]
  hourBreakdown: TimeBucketStat[]
}

export type JournalTrade = ClosedTrade & {
  initialRiskCash?: number | null
  commission?: number
  tag?: string
  note?: string
}

function summarizeSide(trades: JournalTrade[]): SideAnalytics {
  let wins = 0
  let losses = 0
  let breakeven = 0
  let grossProfit = 0
  let grossLoss = 0
  let netPnl = 0

  for (const t of trades) {
    netPnl += t.pnl
    if (t.pnl > 0) {
      wins += 1
      grossProfit += t.pnl
    } else if (t.pnl < 0) {
      losses += 1
      grossLoss += Math.abs(t.pnl)
    } else {
      breakeven += 1
    }
  }

  return {
    trades: trades.length,
    wins,
    losses,
    breakeven,
    winRate: trades.length > 0 ? wins / trades.length : null,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : null,
    netPnl,
    avgWin: wins > 0 ? grossProfit / wins : null,
    avgLoss: losses > 0 ? grossLoss / losses : null
  }
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function computeAccountStats(
  startingBalance: number,
  closedTrades: JournalTrade[],
  positions: Position[],
  markPrice: number | null,
  spec: ContractSpec
): AccountStats {
  const start = Math.max(0, Number.isFinite(startingBalance) ? startingBalance : 0)
  const chronological = [...closedTrades].reverse().sort((a, b) => a.exitTime - b.exitTime)

  let balance = start
  let peak = start
  let maxDdCash = 0
  let maxDdPct = 0
  let largestWin: number | null = null
  let largestLoss: number | null = null
  let wins = 0
  let losses = 0
  let breakeven = 0
  let grossProfit = 0
  let grossLoss = 0
  let totalCommission = 0
  let rSum = 0
  let rCount = 0
  let curWins = 0
  let maxWins = 0
  let curLosses = 0
  let maxLosses = 0
  let totalRiskTaken = 0
  const equityCurve: number[] = [start]
  const drawdownCurve: number[] = [0]

  const dayMap = new Map<number, TimeBucketStat>()
  const hourMap = new Map<number, TimeBucketStat>()

  for (const t of chronological) {
    balance += t.pnl
    equityCurve.push(balance)
    if (balance > peak) peak = balance
    const ddCash = peak - balance
    const ddPct = peak > 0 ? (ddCash / peak) * 100 : 0
    drawdownCurve.push(ddPct)
    if (ddCash > maxDdCash) maxDdCash = ddCash
    if (ddPct > maxDdPct) maxDdPct = ddPct

    if (t.commission != null && Number.isFinite(t.commission)) {
      totalCommission += t.commission
    }

    if (t.pnl > 0) {
      wins += 1
      grossProfit += t.pnl
      curWins += 1
      curLosses = 0
      if (curWins > maxWins) maxWins = curWins
      if (largestWin == null || t.pnl > largestWin) largestWin = t.pnl
    } else if (t.pnl < 0) {
      losses += 1
      grossLoss += Math.abs(t.pnl)
      curLosses += 1
      curWins = 0
      if (curLosses > maxLosses) maxLosses = curLosses
      if (largestLoss == null || t.pnl < largestLoss) largestLoss = t.pnl
    } else {
      breakeven += 1
      curWins = 0
      curLosses = 0
    }

    const riskCash =
      t.initialRiskCash != null && Number.isFinite(t.initialRiskCash) && t.initialRiskCash > 0
        ? t.initialRiskCash
        : t.stopLoss != null && Number.isFinite(t.stopLoss)
          ? Math.abs(pnlWithSpec(t.side, t.entryPrice, t.stopLoss, t.lots, spec))
          : 0

    if (riskCash > 0) {
      totalRiskTaken += riskCash
      rSum += t.pnl / riskCash
      rCount += 1
    }

    // Time-of-entry buckets (UTC)
    if (Number.isFinite(t.entryTime)) {
      const dt = new Date(t.entryTime * 1000)
      const d = dt.getUTCDay()
      const h = dt.getUTCHours()
      const dEntry = dayMap.get(d) ?? { key: String(d), label: DAY_LABELS[d], trades: 0, wins: 0, netPnl: 0 }
      dEntry.trades += 1
      if (t.pnl > 0) dEntry.wins += 1
      dEntry.netPnl += t.pnl
      dayMap.set(d, dEntry)

      const hEntry = hourMap.get(h) ?? {
        key: String(h),
        label: `${String(h).padStart(2, '0')}:00`,
        trades: 0,
        wins: 0,
        netPnl: 0
      }
      hEntry.trades += 1
      if (t.pnl > 0) hEntry.wins += 1
      hEntry.netPnl += t.pnl
      hourMap.set(h, hEntry)
    }
  }

  let unrealized = 0
  if (markPrice != null && Number.isFinite(markPrice)) {
    for (const p of positions) {
      const exitMark = applyExitSpread(p.side, markPrice, spec)
      unrealized += pnlWithSpec(p.side, p.entryPrice, exitMark, p.lots, spec)
    }
  }

  const totalPnl = balance - start
  const totalReturnPct = start > 0 ? (totalPnl / start) * 100 : 0
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : null
  const avgWin = wins > 0 ? grossProfit / wins : null
  const avgLoss = losses > 0 ? grossLoss / losses : null
  const avgPayoffRatio = avgWin != null && avgLoss != null && avgLoss > 0 ? avgWin / avgLoss : null
  const expectancyCash = chronological.length > 0 ? totalPnl / chronological.length : null
  const expectancyR = rCount > 0 ? rSum / rCount : null

  const dayBreakdown = Array.from(dayMap.values()).sort((a, b) => Number(a.key) - Number(b.key))
  const hourBreakdown = Array.from(hourMap.values()).sort((a, b) => Number(a.key) - Number(b.key))

  return {
    startingBalance: start,
    currentBalance: balance,
    equity: balance + unrealized,
    totalPnl,
    totalReturnPct,
    totalCommission,
    grossProfit,
    grossLoss,
    profitFactor,
    expectancyCash,
    expectancyR,
    avgWin,
    avgLoss,
    avgPayoffRatio,
    maxDrawdownCash: maxDdCash,
    maxDrawdownPct: maxDdPct,
    largestWin,
    largestLoss,
    totalTrades: chronological.length,
    wins,
    losses,
    breakeven,
    winRate: chronological.length > 0 ? wins / chronological.length : null,
    currentConsecutiveWins: curWins,
    maxConsecutiveWins: maxWins,
    currentConsecutiveLosses: curLosses,
    maxConsecutiveLosses: maxLosses,
    totalRiskTaken,
    equityCurve,
    drawdownCurve,
    longStats: summarizeSide(chronological.filter((t) => t.side === 'long')),
    shortStats: summarizeSide(chronological.filter((t) => t.side === 'short')),
    dayBreakdown,
    hourBreakdown
  }
}

export type LosingStreakRow = {
  lossNumber: number
  pctRiskAmount: number
  pctRemaining: number
  pctDrawdown: number
  fixedRiskAmount: number
  fixedRemaining: number
  fixedDrawdown: number
}

export function computeLosingStreak(params: {
  startingBalance: number
  riskPercent: number
  fixedRiskCash: number
  streakCount: number
}): {
  rows: LosingStreakRow[]
  finalPctBalance: number
  finalFixedBalance: number
  finalPctDrawdown: number
  finalFixedDrawdown: number
  fixedWipeoutAt: number | null
} {
  const start = Math.max(0, Number(params.startingBalance) || 0)
  const pct = Math.min(100, Math.max(0, Number(params.riskPercent) || 0))
  const fixed = Math.max(0, Number(params.fixedRiskCash) || 0)
  const count = Math.min(100, Math.max(1, Math.floor(Number(params.streakCount) || 1)))

  let balPct = start
  let balFixed = start
  let fixedWipeoutAt: number | null = null
  const rows: LosingStreakRow[] = []

  for (let i = 1; i <= count; i += 1) {
    const pctLoss = balPct * (pct / 100)
    balPct = Math.max(0, balPct - pctLoss)

    const fixedLoss = Math.min(balFixed, fixed)
    balFixed = Math.max(0, balFixed - fixed)
    if (balFixed === 0 && fixedWipeoutAt == null && fixed > 0) {
      fixedWipeoutAt = i
    }

    rows.push({
      lossNumber: i,
      pctRiskAmount: pctLoss,
      pctRemaining: balPct,
      pctDrawdown: start > 0 ? ((start - balPct) / start) * 100 : 0,
      fixedRiskAmount: fixedLoss,
      fixedRemaining: balFixed,
      fixedDrawdown: start > 0 ? ((start - balFixed) / start) * 100 : 0
    })
  }

  return {
    rows,
    finalPctBalance: balPct,
    finalFixedBalance: balFixed,
    finalPctDrawdown: start > 0 ? ((start - balPct) / start) * 100 : 0,
    finalFixedDrawdown: start > 0 ? ((start - balFixed) / start) * 100 : 0,
    fixedWipeoutAt
  }
}

export function formatMoney(value: number | null | undefined, currency = 'USD'): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  const prefix = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : `${currency} `
  return `${sign}${prefix}${formatted}`
}
