import { useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Download, Trash2, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { formatAssetPrice } from '@/src/shared/pricePrecision'
import { formatSessionCandleTime } from '@/src/lib/chartTimezone'
import {
  formatExitReason,
  formatOrderSideLabel,
  formatOrderStatus,
  tradesToCsv
} from '@/src/lib/paperTrade'
import {
  JOURNAL_TAGS,
  applyExitSpread,
  computeAccountStats,
  computeLosingStreak,
  formatMoney,
  pnlWithSpec
} from '@/src/lib/riskMath'
import {
  getMarkPrice,
  useTerminalStore,
  type BottomTab
} from '@/src/store/useTerminalStore'

function formatPf(pf: number | null): string {
  if (pf == null) return '—'
  if (!Number.isFinite(pf)) return '∞'
  return pf.toFixed(2)
}

export function TradePanel() {
  const {
    activeDataset,
    sourceCandles,
    replayHorizonSec,
    timezone,
    account,
    positions,
    pendingOrders,
    closedTrades,
    orderHistory,
    bottomPanelOpen,
    bottomPanelHeight,
    bottomTab,
    setBottomPanelOpen,
    setBottomTab,
    closePosition,
    partialClosePosition,
    movePositionToBreakeven,
    updateTradeJournal,
    closeAllPositions,
    cancelPendingOrder,
    clearJournal
  } = useTerminalStore(
    useShallow((s) => ({
      activeDataset: s.activeDataset,
      sourceCandles: s.sourceCandles,
      replayHorizonSec: s.replayHorizonSec,
      timezone: s.timezone,
      account: s.account,
      positions: s.positions,
      pendingOrders: s.pendingOrders,
      closedTrades: s.closedTrades,
      orderHistory: s.orderHistory,
      bottomPanelOpen: s.bottomPanelOpen,
      bottomPanelHeight: s.bottomPanelHeight,
      bottomTab: s.bottomTab,
      setBottomPanelOpen: s.setBottomPanelOpen,
      setBottomTab: s.setBottomTab,
      closePosition: s.closePosition,
      partialClosePosition: s.partialClosePosition,
      movePositionToBreakeven: s.movePositionToBreakeven,
      updateTradeJournal: s.updateTradeJournal,
      closeAllPositions: s.closeAllPositions,
      cancelPendingOrder: s.cancelPendingOrder,
      clearJournal: s.clearJournal
    }))
  )

  // Losing-streak calculator state
  const [lsBalance, setLsBalance] = useState('100')
  const [lsRiskPct, setLsRiskPct] = useState('2')
  const [lsFixedCash, setLsFixedCash] = useState('2')
  const [lsCount, setLsCount] = useState('10')

  const spec = activeDataset?.contractSpec ?? {
    contractSize: 1,
    tickSize: 0.01,
    tickValue: 0.01,
    precision: 2
  }
  const markPrice = useMemo(
    () => getMarkPrice({ activeDataset, sourceCandles, replayHorizonSec }),
    [activeDataset, sourceCandles, replayHorizonSec]
  )
  const realizedStats = useMemo(
    () =>
      computeAccountStats(
        account.startingBalance,
        closedTrades,
        [],
        null,
        spec
      ),
    [account.startingBalance, closedTrades, spec]
  )
  const needsLiveStats = bottomPanelOpen && (bottomTab === 'account' || bottomTab === 'positions')
  const liveUnrealized = useMemo(() => {
    if (!needsLiveStats || markPrice == null || !Number.isFinite(markPrice) || positions.length === 0) {
      return 0
    }
    let total = 0
    for (const p of positions) {
      const exitMark = applyExitSpread(p.side, markPrice, spec)
      total += pnlWithSpec(p.side, p.entryPrice, exitMark, p.lots, spec)
    }
    return total
  }, [needsLiveStats, markPrice, positions, spec])
  const stats = useMemo(
    () => ({
      ...realizedStats,
      equity: realizedStats.currentBalance + liveUnrealized
    }),
    [realizedStats, liveUnrealized]
  )
  const streak = useMemo(
    () =>
      bottomPanelOpen && bottomTab === 'account'
        ? computeLosingStreak({
            startingBalance: Number(lsBalance) || 0,
            riskPercent: Number(lsRiskPct) || 0,
            fixedRiskCash: Number(lsFixedCash) || 0,
            streakCount: Number(lsCount) || 10
          })
        : {
            rows: [],
            finalPctBalance: 0,
            finalFixedBalance: 0,
            finalPctDrawdown: 0,
            finalFixedDrawdown: 0,
            fixedWipeoutAt: null
          },
    [bottomPanelOpen, bottomTab, lsBalance, lsRiskPct, lsFixedCash, lsCount]
  )

  const exportCsv = () => {
    const csv = tradesToCsv(closedTrades)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `boogie-replay-journal-${activeDataset?.instrument ?? 'trades'}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  // Equity + drawdown curve SVG paths (only computed when Analytics tab is visible)
  const curve = stats.equityCurve
  const curveW = 460
  const curveH = 88
  const { curvePts, ddArea } = useMemo(() => {
    if (!bottomPanelOpen || bottomTab !== 'account') return { curvePts: '', ddArea: '' }
    const ddCurve = stats.drawdownCurve
    const minEq = Math.min(...curve)
    const maxEq = Math.max(...curve, minEq + 1)
    const spanEq = Math.max(1e-6, maxEq - minEq)
    const pts = curve
      .map((v, i) => {
        const x = curve.length <= 1 ? 0 : (i / (curve.length - 1)) * curveW
        const y = curveH - ((v - minEq) / spanEq) * (curveH - 12) - 6
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
    const maxDdGraph = Math.max(...ddCurve, 1)
    const area =
      ddCurve.length <= 1
        ? ''
        : [
            `0,${curveH}`,
            ...ddCurve.map((d, i) => {
              const x = (i / (ddCurve.length - 1)) * curveW
              const y = curveH - (d / maxDdGraph) * 26
              return `${x.toFixed(1)},${y.toFixed(1)}`
            }),
            `${curveW},${curveH}`
          ].join(' ')
    return { curvePts: pts, ddArea: area }
  }, [bottomPanelOpen, bottomTab, curve, stats.drawdownCurve])

  const tabs: Array<[BottomTab, string]> = [
    ['positions', `Positions (${positions.length})`],
    ['pending', `Pending (${pendingOrders.length})`],
    ['closed', `Closed Trades (${closedTrades.length})`],
    ['history', `Orders (${orderHistory.length})`],
    ['account', 'Analytics & Survival']
  ]

  return (
    <section
      style={{ height: bottomPanelOpen ? bottomPanelHeight : 32 }}
      className="flex shrink-0 flex-col border-t border-[#182b47] bg-[#08111f] select-none overflow-hidden"
    >
      {/* Tab Header */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[#182b47] px-2.5">
        <div className="flex items-center gap-1 overflow-x-auto">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setBottomTab(id)}
              className={`h-6 rounded px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                bottomPanelOpen && bottomTab === id
                  ? 'bg-cyan-500/15 text-cyan-200'
                  : 'text-[#6f8ab0] hover:text-[#dbe8fb]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {bottomPanelOpen && bottomTab === 'positions' && positions.length > 0 && (
            <button
              type="button"
              onClick={closeAllPositions}
              className="text-[10.5px] text-rose-300 hover:underline cursor-pointer"
            >
              Close all
            </button>
          )}
          {bottomPanelOpen && bottomTab === 'closed' && closedTrades.length > 0 && (
            <>
              <button
                type="button"
                onClick={exportCsv}
                className="flex items-center gap-1 text-[10.5px] text-cyan-300 hover:underline cursor-pointer"
              >
                <Download className="h-3 w-3" />
                CSV
              </button>
              <button
                type="button"
                onClick={clearJournal}
                title="Clear trade journal"
                className="text-[#6f8ab0] hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setBottomPanelOpen(!bottomPanelOpen)}
            aria-label={bottomPanelOpen ? 'Collapse panel' : 'Expand panel'}
            title={bottomPanelOpen ? 'Collapse panel' : 'Expand panel'}
            className="p-1 text-[#6f8ab0] hover:text-[#e6eefb] cursor-pointer"
          >
            {bottomPanelOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Body */}
      {bottomPanelOpen && (
        <div className="flex-1 min-h-0 overflow-auto">
          {bottomTab === 'positions' &&
            (positions.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[11.5px] text-[#5d7699]">
                No open positions.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-[#0b1628] text-[#6f8ab0] font-sans text-[10.5px]">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Side</th>
                    <th className="px-2 py-1.5 font-medium">Tag</th>
                    <th className="px-2 py-1.5 font-medium text-right">Size</th>
                    <th className="px-2 py-1.5 font-medium text-right">Entry</th>
                    <th className="px-2 py-1.5 font-medium text-right">SL</th>
                    <th className="px-2 py-1.5 font-medium text-right">TP</th>
                    <th className="px-2 py-1.5 font-medium text-right">Unrealized</th>
                    <th className="px-3 py-1.5 font-medium text-right">Manage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#13233c]">
                  {positions.map((pos) => {
                    const exitMark =
                      markPrice != null ? applyExitSpread(pos.side, markPrice, spec) : null
                    const uPnl =
                      exitMark != null
                        ? pnlWithSpec(pos.side, pos.entryPrice, exitMark, pos.lots, spec)
                        : null
                    const atBe =
                      pos.stopLoss != null && Math.abs(pos.stopLoss - pos.entryPrice) < spec.tickSize * 0.5
                    const inProfit =
                      markPrice != null &&
                      (pos.side === 'long' ? markPrice > pos.entryPrice : markPrice < pos.entryPrice)
                    return (
                      <tr key={pos.id} className="hover:bg-[#0e1c31]">
                        <td
                          className={`px-3 py-1.5 font-semibold ${
                            pos.side === 'long' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {pos.side === 'long' ? 'BUY' : 'SELL'}
                        </td>
                        <td className="px-2 py-1.5 font-sans text-[10px] text-cyan-200/90">
                          {pos.tag || '—'}
                        </td>
                        <td className="px-2 py-1.5 text-right text-[#d6e4f7]">{pos.lots}</td>
                        <td className="px-2 py-1.5 text-right text-[#d6e4f7]">
                          {formatAssetPrice(pos.entryPrice, spec.precision)}
                        </td>
                        <td className="px-2 py-1.5 text-right text-amber-300/90">
                          {pos.stopLoss != null
                            ? formatAssetPrice(pos.stopLoss, spec.precision)
                            : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-right text-cyan-300/90">
                          {pos.takeProfit != null
                            ? formatAssetPrice(pos.takeProfit, spec.precision)
                            : '—'}
                        </td>
                        <td
                          className={`px-2 py-1.5 text-right font-semibold ${
                            (uPnl ?? 0) > 0
                              ? 'text-emerald-400'
                              : (uPnl ?? 0) < 0
                                ? 'text-rose-400'
                                : 'text-[#c9d9f0]'
                          }`}
                        >
                          {formatMoney(uPnl, account.currency)}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => movePositionToBreakeven(pos.id)}
                              disabled={atBe || !inProfit}
                              title={
                                atBe
                                  ? 'Already at breakeven'
                                  : !inProfit
                                    ? 'Position must be in profit to move SL to breakeven'
                                    : 'Move Stop-Loss to entry price (Breakeven)'
                              }
                              className="rounded border border-amber-400/40 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-300 hover:bg-amber-500/15 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                            >
                              BE
                            </button>
                            {[0.25, 0.5, 0.75].map((frac) => (
                              <button
                                key={frac}
                                type="button"
                                onClick={() => partialClosePosition(pos.id, frac)}
                                title={`Partial close ${Math.round(frac * 100)}%`}
                                className="rounded border border-[#24406b] px-1.5 py-0.5 font-mono text-[9.5px] text-[#9ab2d4] hover:border-cyan-400/50 hover:text-cyan-200 cursor-pointer"
                              >
                                {Math.round(frac * 100)}%
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => closePosition(pos.id)}
                              className="rounded border border-rose-500/35 px-2 py-0.5 font-sans text-[10px] text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                            >
                              Close
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ))}

          {bottomTab === 'pending' &&
            (pendingOrders.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[11.5px] text-[#5d7699]">
                No pending limit or stop orders.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-[#0b1628] text-[#6f8ab0] font-sans text-[10.5px]">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Order</th>
                    <th className="px-2 py-1.5 font-medium">Tag</th>
                    <th className="px-3 py-1.5 font-medium text-right">Size</th>
                    <th className="px-3 py-1.5 font-medium text-right">Trigger</th>
                    <th className="px-3 py-1.5 font-medium text-right">SL</th>
                    <th className="px-3 py-1.5 font-medium text-right">TP</th>
                    <th className="px-3 py-1.5 font-medium text-right">Placed</th>
                    <th className="px-3 py-1.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#13233c]">
                  {pendingOrders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-[#0e1c31]">
                      <td
                        className={`px-3 py-1.5 font-semibold ${
                          ord.side === 'long' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatOrderSideLabel(ord.side, ord.kind)}
                      </td>
                      <td className="px-2 py-1.5 font-sans text-[10px] text-cyan-200/90">
                        {ord.tag || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[#d6e4f7]">{ord.lots}</td>
                      <td className="px-3 py-1.5 text-right text-[#d6e4f7]">
                        {formatAssetPrice(ord.price, spec.precision)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-amber-300/90">
                        {ord.stopLoss != null
                          ? formatAssetPrice(ord.stopLoss, spec.precision)
                          : '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right text-cyan-300/90">
                        {ord.takeProfit != null
                          ? formatAssetPrice(ord.takeProfit, spec.precision)
                          : '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[#7e98bc]">
                        {formatSessionCandleTime(ord.placedTime, timezone, {
                          seconds: false,
                          offset: false
                        })}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => cancelPendingOrder(ord.id)}
                          className="inline-flex items-center gap-0.5 rounded border border-[#25406b] px-1.5 py-0.5 font-sans text-[10.5px] text-[#9ab2d4] hover:text-rose-300 cursor-pointer"
                        >
                          <X className="h-3 w-3" /> Cancel
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {bottomTab === 'closed' &&
            (closedTrades.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[11.5px] text-[#5d7699]">
                Closed trades will be recorded here automatically.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-[#0b1628] text-[#6f8ab0] font-sans text-[10.5px]">
                  <tr>
                    <th className="px-2.5 py-1.5 font-medium">Side</th>
                    <th className="px-2 py-1.5 font-medium text-right">Size</th>
                    <th className="px-2 py-1.5 font-medium text-right">Entry</th>
                    <th className="px-2 py-1.5 font-medium text-right">Exit</th>
                    <th className="px-2 py-1.5 font-medium">Reason</th>
                    <th className="px-2 py-1.5 font-medium">Tag</th>
                    <th className="px-2 py-1.5 font-medium">Note</th>
                    <th className="px-2 py-1.5 font-medium text-right">Fee</th>
                    <th className="px-2.5 py-1.5 font-medium text-right">Net P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#13233c]">
                  {closedTrades.map((tr) => (
                    <tr key={tr.id} className="hover:bg-[#0e1c31]">
                      <td
                        className={`px-2.5 py-1 font-semibold ${
                          tr.side === 'long' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {tr.side === 'long' ? 'BUY' : 'SELL'}
                      </td>
                      <td className="px-2 py-1 text-right text-[#d6e4f7]">{tr.lots}</td>
                      <td className="px-2 py-1 text-right text-[#d6e4f7]">
                        {formatAssetPrice(tr.entryPrice, spec.precision)}
                      </td>
                      <td className="px-2 py-1 text-right text-[#d6e4f7]">
                        {formatAssetPrice(tr.exitPrice, spec.precision)}
                      </td>
                      <td className="px-2 py-1 text-[#a8c2e6]">{formatExitReason(tr.exitReason)}</td>
                      <td className="px-2 py-1 font-sans">
                        <select
                          aria-label={`Setup tag for trade ${tr.id}`}
                          value={tr.tag ?? ''}
                          onChange={(e) =>
                            updateTradeJournal(tr.id, { tag: e.target.value || undefined })
                          }
                          className="h-5 rounded border border-[#1d3559] bg-[#060d18] px-1 text-[10px] text-cyan-200 focus:border-cyan-400 focus:outline-none"
                        >
                          <option value="">—</option>
                          {JOURNAL_TAGS.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1 font-sans">
                        <input
                          type="text"
                          aria-label={`Note for trade ${tr.id}`}
                          value={tr.note ?? ''}
                          placeholder="Add note..."
                          onChange={(e) => updateTradeJournal(tr.id, { note: e.target.value })}
                          className="h-5 w-36 rounded border border-transparent bg-transparent px-1 text-[10.5px] text-[#c9d9f0] placeholder-[#4a6387] hover:border-[#1d3559] focus:border-cyan-400 focus:bg-[#060d18] focus:outline-none"
                        />
                      </td>
                      <td className="px-2 py-1 text-right text-[#7e98bc]">
                        {tr.commission && tr.commission > 0
                          ? formatMoney(tr.commission, account.currency)
                          : '—'}
                      </td>
                      <td
                        className={`px-2.5 py-1 text-right font-semibold ${
                          tr.pnl > 0
                            ? 'text-emerald-400'
                            : tr.pnl < 0
                              ? 'text-rose-400'
                              : 'text-[#c9d9f0]'
                        }`}
                      >
                        {formatMoney(tr.pnl, account.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {bottomTab === 'history' &&
            (orderHistory.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[11.5px] text-[#5d7699]">
                No filled or canceled orders yet.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-[#0b1628] text-[#6f8ab0] font-sans text-[10.5px]">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Order</th>
                    <th className="px-3 py-1.5 font-medium">Status</th>
                    <th className="px-3 py-1.5 font-medium text-right">Size</th>
                    <th className="px-3 py-1.5 font-medium text-right">Price</th>
                    <th className="px-3 py-1.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#13233c]">
                  {orderHistory.map((ord) => (
                    <tr key={`${ord.id}-${ord.updateTime}`} className="hover:bg-[#0e1c31]">
                      <td
                        className={`px-3 py-1.5 font-semibold ${
                          ord.side === 'long' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatOrderSideLabel(ord.side, ord.type)}
                      </td>
                      <td className="px-3 py-1.5 text-[#a8c2e6]">{formatOrderStatus(ord.status)}</td>
                      <td className="px-3 py-1.5 text-right text-[#d6e4f7]">{ord.lots}</td>
                      <td className="px-3 py-1.5 text-right text-[#d6e4f7]">
                        {formatAssetPrice(ord.price, spec.precision)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[#7e98bc]">
                        {formatSessionCandleTime(ord.updateTime, timezone, {
                          seconds: false,
                          offset: false
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {bottomTab === 'account' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 p-3">
              {/* Left: Performance Analytics + Equity/Drawdown Curve + Long/Short + Time Breakdown */}
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums">
                  {[
                    ['Balance', formatMoney(stats.currentBalance, account.currency), 'text-[#edf4ff]'],
                    ['Equity', formatMoney(stats.equity, account.currency), 'text-cyan-300'],
                    [
                      'Net P&L',
                      `${formatMoney(stats.totalPnl, account.currency)} (${stats.totalReturnPct >= 0 ? '+' : ''}${stats.totalReturnPct.toFixed(1)}%)`,
                      stats.totalPnl > 0 ? 'text-emerald-400' : stats.totalPnl < 0 ? 'text-rose-400' : 'text-[#d6e4f7]'
                    ],
                    [
                      'Profit Factor',
                      formatPf(stats.profitFactor),
                      stats.profitFactor != null && stats.profitFactor >= 1.5
                        ? 'text-emerald-400'
                        : stats.profitFactor != null && stats.profitFactor < 1
                          ? 'text-rose-400'
                          : 'text-cyan-300'
                    ],
                    [
                      'Expectancy',
                      stats.expectancyCash != null
                        ? formatMoney(stats.expectancyCash, account.currency)
                        : '—',
                      (stats.expectancyCash ?? 0) > 0
                        ? 'text-emerald-400'
                        : (stats.expectancyCash ?? 0) < 0
                          ? 'text-rose-400'
                          : 'text-[#d6e4f7]'
                    ],
                    [
                      'Avg R / Trade',
                      stats.expectancyR != null
                        ? `${stats.expectancyR >= 0 ? '+' : ''}${stats.expectancyR.toFixed(2)}R`
                        : '—',
                      (stats.expectancyR ?? 0) > 0
                        ? 'text-emerald-400'
                        : (stats.expectancyR ?? 0) < 0
                          ? 'text-rose-400'
                          : 'text-[#d6e4f7]'
                    ],
                    [
                      'Win Rate',
                      stats.winRate != null
                        ? `${(stats.winRate * 100).toFixed(1)}% (${stats.wins}W/${stats.losses}L)`
                        : '—',
                      'text-cyan-300'
                    ],
                    [
                      'Max Drawdown',
                      `${formatMoney(stats.maxDrawdownCash, account.currency)} (${stats.maxDrawdownPct.toFixed(2)}%)`,
                      'text-rose-400'
                    ],
                    ['Avg Win', formatMoney(stats.avgWin, account.currency), 'text-emerald-400'],
                    ['Avg Loss', formatMoney(stats.avgLoss, account.currency), 'text-rose-400'],
                    [
                      'Avg Payoff',
                      stats.avgPayoffRatio != null ? `1:${stats.avgPayoffRatio.toFixed(2)}` : '—',
                      'text-[#d6e4f7]'
                    ],
                    ['Total Fees', formatMoney(stats.totalCommission, account.currency), 'text-amber-300']
                  ].map(([label, val, color]) => (
                    <div key={label} className="rounded border border-[#182b47] bg-[#060d18] px-2.5 py-1.5">
                      <div className="font-sans text-[10px] text-[#6f8ab0]">{label}</div>
                      <div className={`mt-0.5 text-[11px] font-semibold truncate ${color}`}>{val}</div>
                    </div>
                  ))}
                </div>

                {/* Equity + Drawdown Curve */}
                <div className="rounded border border-[#182b47] bg-[#060d18] p-2.5">
                  <div className="mb-1 flex items-center justify-between text-[10.5px]">
                    <span className="text-[#6f8ab0]">Balance & Drawdown Curve</span>
                    <span className="font-mono text-[10px] text-rose-400/80">
                      Max DD {stats.maxDrawdownPct.toFixed(2)}%
                    </span>
                  </div>
                  {curve.length <= 1 ? (
                    <div className="flex h-20 items-center justify-center text-[11px] text-[#5d7699]">
                      Close trades during replay to plot equity growth and drawdown.
                    </div>
                  ) : (
                    <svg viewBox={`0 0 ${curveW} ${curveH}`} className="h-20 w-full">
                      {ddArea && (
                        <polygon points={ddArea} fill="rgba(244, 63, 94, 0.16)" />
                      )}
                      <polyline fill="none" stroke="#22d3ee" strokeWidth={2} points={curvePts} />
                    </svg>
                  )}
                </div>

                {/* Long vs Short Breakdown */}
                <div className="rounded border border-[#182b47] bg-[#060d18] overflow-hidden">
                  <table className="w-full text-right font-mono text-[10.5px] tabular-nums">
                    <thead className="bg-[#0b1628] text-[#6f8ab0] font-sans text-[10px]">
                      <tr>
                        <th className="px-2.5 py-1 text-left">Direction</th>
                        <th className="px-2 py-1">Trades</th>
                        <th className="px-2 py-1">Win %</th>
                        <th className="px-2 py-1">PF</th>
                        <th className="px-2.5 py-1">Net P&L</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#13233c]">
                      {[
                        ['Longs', stats.longStats, 'text-emerald-400'],
                        ['Shorts', stats.shortStats, 'text-rose-400']
                      ].map(([label, side, clr]) => {
                        const s = side as typeof stats.longStats
                        return (
                          <tr key={label as string}>
                            <td className={`px-2.5 py-1 text-left font-sans font-medium ${clr as string}`}>
                              {label as string}
                            </td>
                            <td className="px-2 py-1 text-[#c9d9f0]">{s.trades}</td>
                            <td className="px-2 py-1 text-[#c9d9f0]">
                              {s.winRate != null ? `${(s.winRate * 100).toFixed(0)}%` : '—'}
                            </td>
                            <td className="px-2 py-1 text-cyan-300">{formatPf(s.profitFactor)}</td>
                            <td
                              className={`px-2.5 py-1 font-semibold ${
                                s.netPnl > 0 ? 'text-emerald-400' : s.netPnl < 0 ? 'text-rose-400' : 'text-[#c9d9f0]'
                              }`}
                            >
                              {formatMoney(s.netPnl, account.currency)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Day & Hour Breakdown */}
                {(stats.dayBreakdown.length > 0 || stats.hourBreakdown.length > 0) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="rounded border border-[#182b47] bg-[#060d18] p-2">
                      <div className="mb-1 text-[10px] text-[#6f8ab0]">By Day (UTC)</div>
                      <div className="flex flex-wrap gap-1.5">
                        {stats.dayBreakdown.map((b) => (
                          <div
                            key={b.key}
                            className="rounded border border-[#182b47] bg-[#091322] px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            <span className="text-[#9ab2d4]">{b.label}</span>{' '}
                            <span className={b.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                              {formatMoney(b.netPnl, account.currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="rounded border border-[#182b47] bg-[#060d18] p-2">
                      <div className="mb-1 text-[10px] text-[#6f8ab0]">By Hour (UTC)</div>
                      <div className="flex flex-wrap gap-1.5">
                        {stats.hourBreakdown.map((b) => (
                          <div
                            key={b.key}
                            className="rounded border border-[#182b47] bg-[#091322] px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            <span className="text-[#9ab2d4]">{b.label}</span>{' '}
                            <span className={b.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                              {formatMoney(b.netPnl, account.currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Losing-Streak Calculator (% Compounding vs Fixed $) */}
              <div className="flex flex-col gap-2.5 rounded border border-[#182b47] bg-[#060d18] p-3">
                <div className="text-[11.5px] font-semibold text-[#e6eefb]">
                  Losing-Streak Calculator (% Risk vs Fixed {account.currency})
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#7e98bc]">Balance</span>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={lsBalance}
                      onChange={(e) => setLsBalance(e.target.value)}
                      className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#7e98bc]">Risk %</span>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={lsRiskPct}
                      onChange={(e) => setLsRiskPct(e.target.value)}
                      className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#7e98bc]">Fixed {account.currency}</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={lsFixedCash}
                      onChange={(e) => setLsFixedCash(e.target.value)}
                      className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-[#7e98bc]">Losses</span>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      value={lsCount}
                      onChange={(e) => setLsCount(e.target.value)}
                      className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="rounded border border-[#182b47] bg-[#091322] p-2">
                    <div className="font-sans text-[10px] text-cyan-300">
                      After {streak.rows.length} losses ({lsRiskPct}% compounding)
                    </div>
                    <div className="mt-0.5 text-[13px] font-semibold text-[#edf4ff]">
                      {formatMoney(streak.finalPctBalance, account.currency)}
                    </div>
                    <div className="text-[10px] text-rose-400">
                      -{streak.finalPctDrawdown.toFixed(2)}% drawdown
                    </div>
                  </div>
                  <div className="rounded border border-[#182b47] bg-[#091322] p-2">
                    <div className="font-sans text-[10px] text-amber-300">
                      After {streak.rows.length} losses (Fixed{' '}
                      {formatMoney(Number(lsFixedCash) || 0, account.currency)})
                    </div>
                    <div className="mt-0.5 text-[13px] font-semibold text-[#edf4ff]">
                      {formatMoney(streak.finalFixedBalance, account.currency)}
                    </div>
                    <div className="text-[10px] text-rose-400">
                      -{streak.finalFixedDrawdown.toFixed(2)}% drawdown
                      {streak.fixedWipeoutAt != null ? ` (0 at #${streak.fixedWipeoutAt})` : ''}
                    </div>
                  </div>
                </div>

                <div className="max-h-40 overflow-y-auto rounded border border-[#182b47]">
                  <table className="w-full text-right font-mono text-[10.5px] tabular-nums">
                    <thead className="sticky top-0 bg-[#0b1628] text-[#6f8ab0] font-sans text-[10px]">
                      <tr>
                        <th className="px-2 py-1 text-left">Loss #</th>
                        <th className="px-2 py-1">% Risk Amt</th>
                        <th className="px-2 py-1">% Remaining</th>
                        <th className="px-2 py-1">Fixed Remaining</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#13233c]">
                      {streak.rows.map((r) => (
                        <tr key={r.lossNumber}>
                          <td className="px-2 py-0.5 text-left text-[#8ea5c7]">#{r.lossNumber}</td>
                          <td className="px-2 py-0.5 text-rose-400/90">
                            -{formatMoney(r.pctRiskAmount, account.currency)}
                          </td>
                          <td className="px-2 py-0.5 text-[#d6e4f7]">
                            {formatMoney(r.pctRemaining, account.currency)}
                          </td>
                          <td className="px-2 py-0.5 text-[#a8c2e6]">
                            {formatMoney(r.fixedRemaining, account.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
