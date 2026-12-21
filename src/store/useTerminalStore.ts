import { create } from 'zustand'
import type { Candle } from '@/src/shared/candleUtils'
import { findIndexAtOrBefore } from '@/src/shared/candleUtils'
import {
  aggregateCandlesForTimeframe,
  getLatestBarUpdateNoLeak,
  sliceVisibleCandlesNoLeak,
  type LatestBarUpdate
} from '@/src/shared/candleAggregate'
import {
  TIMEFRAMES,
  canBuildTimeframeFromSource,
  getTimeframeSeconds,
  nearestSupportedTimeframe,
  timeframeBucketEnd,
  timeframeBucketStart
} from '@/src/shared/timeframes'
import type { ChartType } from '@/src/lib/chart/chartTypes'
import { duplicateDrawing as cloneOffsetDrawing, type DrawTool, type Drawing } from '@/src/lib/chart/drawingGeometry'
import { DEFAULT_CHART_TIMEZONE } from '@/src/lib/chartTimezone'
import type { ContractSpec, DatasetMeta } from '@/src/lib/csvImporter'
import {
  deleteDataset as idbDeleteDataset,
  listDatasetMetas,
  loadDatasetCandles,
  saveDataset as idbSaveDataset,
  updateDatasetMeta,
  type SaveDatasetResult
} from '@/src/lib/importIdb'
import {
  evaluateStopTakeProfit,
  isValidPendingPrice,
  isValidPendingStopLoss,
  isValidTakeProfit,
  rewindTradesAfterStepBack,
  type ExitReason,
  type HistoricOrder,
  type PendingOrder,
  type PendingOrderKind,
  type Position,
  type PositionSide
} from '@/src/lib/paperTrade'
import {
  DEFAULT_ACCOUNT_CONFIG,
  applyEntrySpread,
  applyExitSpread,
  commissionForLots,
  computePartialCloseLots,
  pnlWithCosts,
  pnlWithSpec,
  priceDistanceToMoney,
  type AccountConfig,
  type JournalTrade
} from '@/src/lib/riskMath'

export type PaneId = 'left' | 'right'
export type LayoutMode = 'split-v' | 'split-h'
export type ReplaySpeed = 0.5 | 1 | 2 | 4 | 8

export const REPLAY_SPEEDS: readonly ReplaySpeed[] = [0.5, 1, 2, 4, 8]

export type TradeMarker = {
  id: string
  time: number
  side: PositionSide
  kind: 'entry' | 'exit'
  price: number
  label: string
}

export type OpenPosition = Position & {
  initialRiskCash?: number | null
  tag?: string
  note?: string
}

export type QueuedOrder = PendingOrder & {
  tag?: string
  note?: string
}

export type ReplaySessionMeta = {
  id: string
  name: string
  createdAt: string
}

export type TicketDraft = {
  nonce: number
  side: PositionSide
  orderType: 'market' | PendingOrderKind
  entryPrice: number | null
  stopLoss: number | null
  takeProfit: number | null
}

export type BottomTab = 'positions' | 'pending' | 'closed' | 'history' | 'account'

type PersistedLayoutPrefs = {
  activeDatasetId: string | null
  layout: LayoutMode
  splitPercent: number
  bottomPanelHeight: number
  bottomPanelOpen: boolean
  orderTicketOpen: boolean
  leftTimeframe: string
  rightTimeframe: string
  driverPane: PaneId
  chartType: ChartType
  showVolume: boolean
  timezone: string
  speed: ReplaySpeed
  account: AccountConfig
}

type PersistedDatasetWork = {
  replayHorizonSec: number | null
  replayStartHorizonSec: number | null
  drawings: Drawing[]
  positions: OpenPosition[]
  pendingOrders: QueuedOrder[]
  closedTrades: JournalTrade[]
  orderHistory: HistoricOrder[]
  tradeMarkers: TradeMarker[]
}

type PersistedDatasetSessions = {
  activeSessionId: string
  sessions: ReplaySessionMeta[]
  workBySession: Record<string, PersistedDatasetWork>
}

const PREFS_KEY = 'boogie-replay:offline-prefs:v2'
const LEGACY_WORK_KEY_PREFIX = 'boogie-replay:ds-work:v2:'
const SESSIONS_KEY_PREFIX = 'boogie-replay:ds-sessions:v1:'

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

function emptyWork(horizon: number | null = null): PersistedDatasetWork {
  return {
    replayHorizonSec: horizon,
    replayStartHorizonSec: horizon,
    drawings: [],
    positions: [],
    pendingOrders: [],
    closedTrades: [],
    orderHistory: [],
    tradeMarkers: []
  }
}

function readPrefs(): Partial<PersistedLayoutPrefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Partial<PersistedLayoutPrefs>
  } catch {
    return {}
  }
}

let pendingPrefsTimer: number | null = null
let pendingPrefsPayload: PersistedLayoutPrefs | null = null

function flushPendingPrefs(): void {
  if (pendingPrefsTimer != null) {
    window.clearTimeout(pendingPrefsTimer)
    pendingPrefsTimer = null
  }
  if (!pendingPrefsPayload) return
  const payload = pendingPrefsPayload
  pendingPrefsPayload = null
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage quota errors
  }
}

function writePrefs(prefs: PersistedLayoutPrefs, immediate = true): void {
  if (immediate) {
    if (pendingPrefsTimer != null) {
      window.clearTimeout(pendingPrefsTimer)
      pendingPrefsTimer = null
    }
    pendingPrefsPayload = null
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      // Ignore storage quota errors
    }
    return
  }
  pendingPrefsPayload = prefs
  if (pendingPrefsTimer != null) return
  pendingPrefsTimer = window.setTimeout(() => {
    pendingPrefsTimer = null
    flushPendingPrefs()
  }, 150)
}

// In-memory cache & debounced writer so rapid ticks / drags never block the UI thread
const sessionsCache = new Map<string, PersistedDatasetSessions>()
let pendingPersistDatasetId: string | null = null
let pendingPersistTimer: number | null = null

function flushPendingWork(): void {
  if (pendingPersistTimer != null) {
    window.clearTimeout(pendingPersistTimer)
    pendingPersistTimer = null
  }
  if (!pendingPersistDatasetId) return
  const id = pendingPersistDatasetId
  pendingPersistDatasetId = null
  const data = sessionsCache.get(id)
  if (!data) return
  try {
    localStorage.setItem(`${SESSIONS_KEY_PREFIX}${id}`, JSON.stringify(data))
  } catch {
    // Ignore storage quota errors
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    flushPendingWork()
    flushPendingPrefs()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingWork()
      flushPendingPrefs()
    }
  })
}

function readDatasetSessions(datasetId: string): PersistedDatasetSessions | null {
  const cached = sessionsCache.get(datasetId)
  if (cached) return cached
  try {
    const raw = localStorage.getItem(`${SESSIONS_KEY_PREFIX}${datasetId}`)
    if (raw) {
      const parsed = JSON.parse(raw) as PersistedDatasetSessions
      if (parsed && Array.isArray(parsed.sessions) && parsed.sessions.length > 0 && parsed.workBySession) {
        sessionsCache.set(datasetId, parsed)
        return parsed
      }
    }
    // Migrate legacy single-session work automatically
    const legacyRaw = localStorage.getItem(`${LEGACY_WORK_KEY_PREFIX}${datasetId}`)
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Partial<PersistedDatasetWork>
      const sid = 'sess_default'
      const migrated: PersistedDatasetSessions = {
        activeSessionId: sid,
        sessions: [{ id: sid, name: 'Session 1', createdAt: new Date().toISOString() }],
        workBySession: {
          [sid]: {
            replayHorizonSec: legacy.replayHorizonSec ?? null,
            replayStartHorizonSec: legacy.replayStartHorizonSec ?? null,
            drawings: Array.isArray(legacy.drawings) ? legacy.drawings : [],
            positions: Array.isArray(legacy.positions) ? legacy.positions : [],
            pendingOrders: Array.isArray(legacy.pendingOrders) ? legacy.pendingOrders : [],
            closedTrades: Array.isArray(legacy.closedTrades) ? legacy.closedTrades : [],
            orderHistory: Array.isArray(legacy.orderHistory) ? legacy.orderHistory : [],
            tradeMarkers: Array.isArray(legacy.tradeMarkers) ? legacy.tradeMarkers : []
          }
        }
      }
      writeDatasetSessions(datasetId, migrated)
      return migrated
    }
    return null
  } catch {
    return null
  }
}

function writeDatasetSessions(datasetId: string, data: PersistedDatasetSessions, immediate = true): void {
  sessionsCache.set(datasetId, data)
  if (immediate) {
    if (pendingPersistDatasetId === datasetId && pendingPersistTimer != null) {
      window.clearTimeout(pendingPersistTimer)
      pendingPersistTimer = null
      pendingPersistDatasetId = null
    }
    try {
      localStorage.setItem(`${SESSIONS_KEY_PREFIX}${datasetId}`, JSON.stringify(data))
    } catch {
      // Ignore storage quota errors
    }
    return
  }
  pendingPersistDatasetId = datasetId
  if (pendingPersistTimer != null) return
  pendingPersistTimer = window.setTimeout(() => {
    pendingPersistTimer = null
    flushPendingWork()
  }, 450)
}

function removeDatasetSessions(datasetId: string): void {
  sessionsCache.delete(datasetId)
  if (pendingPersistDatasetId === datasetId) {
    if (pendingPersistTimer != null) window.clearTimeout(pendingPersistTimer)
    pendingPersistTimer = null
    pendingPersistDatasetId = null
  }
  try {
    localStorage.removeItem(`${SESSIONS_KEY_PREFIX}${datasetId}`)
    localStorage.removeItem(`${LEGACY_WORK_KEY_PREFIX}${datasetId}`)
  } catch {
    // Ignore
  }
}

function isPendingTriggered(order: QueuedOrder, bar: Candle): boolean {
  if (order.kind === 'limit') {
    return order.side === 'long' ? bar.low <= order.price : bar.high >= order.price
  }
  return order.side === 'long' ? bar.high >= order.price : bar.low <= order.price
}

function evaluateBarsOnTrades(params: {
  bars: Candle[]
  spec: ContractSpec
  positions: OpenPosition[]
  pendingOrders: QueuedOrder[]
  closedTrades: JournalTrade[]
  orderHistory: HistoricOrder[]
  tradeMarkers: TradeMarker[]
}): {
  positions: OpenPosition[]
  pendingOrders: QueuedOrder[]
  closedTrades: JournalTrade[]
  orderHistory: HistoricOrder[]
  tradeMarkers: TradeMarker[]
  changed: boolean
} {
  let positions = [...params.positions]
  let pendingOrders = [...params.pendingOrders]
  let closedTrades = [...params.closedTrades]
  let orderHistory = [...params.orderHistory]
  let tradeMarkers = [...params.tradeMarkers]
  let changed = false

  for (const bar of params.bars) {
    if (pendingOrders.length > 0) {
      const remaining: QueuedOrder[] = []
      for (const order of pendingOrders) {
        if (bar.time >= order.placedTime && isPendingTriggered(order, bar)) {
          changed = true
          const fillPrice = order.price
          const initialRiskCash =
            order.stopLoss != null
              ? Math.abs(pnlWithSpec(order.side, fillPrice, order.stopLoss, order.lots, params.spec)) +
                commissionForLots(order.lots, params.spec)
              : null
          positions.push({
            id: uid('pos'),
            side: order.side,
            entryPrice: fillPrice,
            entryTime: bar.time,
            lots: order.lots,
            takeProfit: order.takeProfit,
            stopLoss: order.stopLoss,
            pendingPlacedTime: order.placedTime,
            pendingKind: order.kind,
            initialRiskCash,
            tag: order.tag,
            note: order.note
          })
          orderHistory.unshift({
            id: order.id,
            side: order.side,
            type: order.kind,
            status: 'filled',
            price: fillPrice,
            lots: order.lots,
            placedTime: order.placedTime,
            updateTime: bar.time,
            takeProfit: order.takeProfit,
            stopLoss: order.stopLoss
          })
          tradeMarkers.push({
            id: uid('mk'),
            time: bar.time,
            side: order.side,
            kind: 'entry',
            price: fillPrice,
            label: `${order.side === 'long' ? 'BUY' : 'SELL'} ${order.kind === 'limit' ? 'LMT' : 'STP'}`
          })
        } else {
          remaining.push(order)
        }
      }
      pendingOrders = remaining
    }

    if (positions.length > 0) {
      const kept: OpenPosition[] = []
      for (const pos of positions) {
        const hit = evaluateStopTakeProfit(pos, bar)
        if (hit) {
          changed = true
          const { commission, netPnl } = pnlWithCosts(
            pos.side,
            pos.entryPrice,
            hit.price,
            pos.lots,
            params.spec
          )
          closedTrades.unshift({
            id: uid('tr'),
            side: pos.side,
            entryPrice: pos.entryPrice,
            entryTime: pos.entryTime,
            exitPrice: hit.price,
            exitTime: bar.time,
            lots: pos.lots,
            pnl: netPnl,
            commission,
            exitReason: hit.hit,
            takeProfit: pos.takeProfit,
            stopLoss: pos.stopLoss,
            pendingPlacedTime: pos.pendingPlacedTime,
            pendingKind: pos.pendingKind,
            initialRiskCash:
              pos.initialRiskCash ??
              (pos.stopLoss != null
                ? (() => {
                    const slRisk = Math.abs(
                      pnlWithSpec(pos.side, pos.entryPrice, pos.stopLoss, pos.lots, params.spec)
                    )
                    return slRisk > 0 ? slRisk + commission : null
                  })()
                : null),
            tag: pos.tag,
            note: pos.note
          })
          tradeMarkers.push({
            id: uid('mk'),
            time: bar.time,
            side: pos.side,
            kind: 'exit',
            price: hit.price,
            label: hit.hit === 'tp' ? 'TP' : 'SL'
          })
        } else {
          kept.push(pos)
        }
      }
      positions = kept
    }
  }

  return { positions, pendingOrders, closedTrades, orderHistory, tradeMarkers, changed }
}

const DEFAULT_SPEC: ContractSpec = {
  contractSize: 1,
  tickSize: 0.01,
  tickValue: 0.01,
  precision: 2,
  spreadPrice: 0,
  commissionPerLot: 0
}

// Per-dataset in-memory cache of aggregated timeframe candles
const aggCache = new Map<string, Candle[]>()
const memoryOnlyCandles = new Map<string, Candle[]>()

function getAggregatedSeries(
  datasetId: string | null,
  sourceCandles: Candle[],
  tfId: string,
  sourceStepSeconds: number
): Candle[] {
  if (!datasetId || !sourceCandles.length) return []
  if (!canBuildTimeframeFromSource(tfId, sourceStepSeconds)) return []
  const key = `${datasetId}:${tfId}`
  const hit = aggCache.get(key)
  if (hit) return hit
  const built =
    tfId === nearestSupportedTimeframe(sourceStepSeconds) &&
    getTimeframeSeconds(tfId) === sourceStepSeconds
      ? sourceCandles
      : aggregateCandlesForTimeframe(sourceCandles, tfId)
  aggCache.set(key, built)
  return built
}

export function getVisibleCandlesForPane(state: {
  activeDataset: DatasetMeta | null
  sourceCandles: Candle[]
  tfId: string
  replayHorizonSec: number | null
}): { candles: Candle[]; formingTime: number | null } {
  const { activeDataset, sourceCandles, tfId, replayHorizonSec } = state
  if (!activeDataset || !sourceCandles.length) return { candles: [], formingTime: null }
  const tfCandles = getAggregatedSeries(
    activeDataset.id,
    sourceCandles,
    tfId,
    activeDataset.sourceStepSeconds
  )
  if (!tfCandles.length) return { candles: [], formingTime: null }
  return sliceVisibleCandlesNoLeak({
    tfId,
    tfCandles,
    sourceCandles,
    replayHorizonSec,
    tfBucketEndFn: timeframeBucketEnd
  })
}

export function getLatestBarUpdateForPane(state: {
  activeDataset: DatasetMeta | null
  sourceCandles: Candle[]
  tfId: string
  replayHorizonSec: number | null
}): LatestBarUpdate {
  const { activeDataset, sourceCandles, tfId, replayHorizonSec } = state
  if (!activeDataset || !sourceCandles.length) {
    return { closedPrevBar: null, lastBar: null, formingTime: null, barCount: 0, firstTime: null }
  }
  const tfCandles = getAggregatedSeries(
    activeDataset.id,
    sourceCandles,
    tfId,
    activeDataset.sourceStepSeconds
  )
  return getLatestBarUpdateNoLeak({
    tfId,
    tfCandles,
    sourceCandles,
    replayHorizonSec,
    tfBucketEndFn: timeframeBucketEnd
  })
}

export function getFullSeriesForTimeframe(state: {
  activeDataset: DatasetMeta | null
  sourceCandles: Candle[]
  tfId: string
}): Candle[] {
  if (!state.activeDataset || !state.sourceCandles.length) return []
  return getAggregatedSeries(
    state.activeDataset.id,
    state.sourceCandles,
    state.tfId,
    state.activeDataset.sourceStepSeconds
  )
}

export function getMarkPrice(state: {
  activeDataset: DatasetMeta | null
  sourceCandles: Candle[]
  replayHorizonSec: number | null
}): number | null {
  const { sourceCandles, replayHorizonSec } = state
  if (!sourceCandles.length) return null
  if (replayHorizonSec == null) return sourceCandles[sourceCandles.length - 1].close
  const idx = findIndexAtOrBefore(sourceCandles, replayHorizonSec)
  return idx >= 0 ? sourceCandles[idx].close : sourceCandles[0].close
}

const initPrefs = readPrefs()

export type TerminalState = {
  // Datasets (100% offline IndexedDB)
  datasets: DatasetMeta[]
  activeDataset: DatasetMeta | null
  sourceCandles: Candle[]
  loading: boolean
  bootstrapped: boolean

  // Named Replay Sessions per dataset (100% local)
  sessions: ReplaySessionMeta[]
  activeSessionId: string | null

  // Workspace & resizable layout (persisted)
  layout: LayoutMode
  splitPercent: number
  bottomPanelHeight: number
  bottomPanelOpen: boolean
  bottomTab: BottomTab
  orderTicketOpen: boolean
  ticketDraft: TicketDraft | null
  leftTimeframe: string
  rightTimeframe: string
  driverPane: PaneId
  chartType: ChartType
  showVolume: boolean
  timezone: string

  // Replay
  replayHorizonSec: number | null
  replayStartHorizonSec: number | null
  isPlaying: boolean
  speed: ReplaySpeed

  // Drawing tools (shared across both panes, persisted per session)
  drawTool: DrawTool
  drawings: Drawing[]
  selectedDrawingId: string | null

  // Account & Paper trading (persisted)
  account: AccountConfig
  positions: OpenPosition[]
  pendingOrders: QueuedOrder[]
  closedTrades: JournalTrade[]
  orderHistory: HistoricOrder[]
  tradeMarkers: TradeMarker[]

  // Modals
  activeModal: null | 'import' | 'jump' | 'specs' | 'shortcuts'

  // Actions
  init: () => Promise<void>
  importAndActivateDataset: (meta: DatasetMeta, candles: Candle[]) => Promise<SaveDatasetResult>
  activateDatasetInMemory: (meta: DatasetMeta, candles: Candle[]) => void
  selectDataset: (id: string) => Promise<void>
  removeDataset: (id: string) => Promise<void>
  updateContractSpec: (patch: Partial<ContractSpec>) => Promise<void>

  // Session actions
  createSession: (name: string, copyDrawings?: boolean) => void
  switchSession: (sessionId: string) => void
  renameSession: (sessionId: string, name: string) => void
  deleteSession: (sessionId: string) => void

  setLayout: (layout: LayoutMode) => void
  setSplitPercent: (pct: number) => void
  setBottomPanelHeight: (h: number) => void
  setBottomPanelOpen: (open: boolean) => void
  setBottomTab: (tab: BottomTab) => void
  setOrderTicketOpen: (open: boolean) => void
  loadTicketFromDrawing: (draft: Omit<TicketDraft, 'nonce'>) => void
  setPaneTimeframe: (pane: PaneId, tfId: string) => void
  setTimeframePair: (leftTf: string, rightTf: string) => void
  setDriverPane: (pane: PaneId) => void
  setChartType: (t: ChartType) => void
  toggleVolume: () => void
  setTimezone: (tz: string) => void

  play: () => void
  pause: () => void
  togglePlay: () => void
  setSpeed: (s: ReplaySpeed) => void
  stepForward: () => void
  stepBackward: () => void
  restartReplay: () => void
  jumpToTimestamp: (unixSec: number) => void

  setDrawTool: (tool: DrawTool) => void
  addDrawing: (d: Drawing) => void
  updateDrawing: (id: string, patch: Partial<Drawing>) => void
  duplicateDrawing: (id: string) => void
  toggleDrawingLock: (id: string) => void
  deleteDrawing: (id: string) => void
  selectDrawing: (id: string | null) => void
  clearDrawings: () => void

  updateAccountConfig: (patch: Partial<AccountConfig>) => void
  placeOrder: (params: {
    side: PositionSide
    type: 'market' | PendingOrderKind
    entryPrice?: number
    lots: number
    stopLoss: number | null
    takeProfit: number | null
    tag?: string
    note?: string
  }) => { ok: boolean; error?: string }
  closePosition: (id: string, reason?: ExitReason) => void
  partialClosePosition: (id: string, fraction: number) => void
  movePositionToBreakeven: (id: string) => void
  updatePositionLevels: (id: string, patch: { stopLoss?: number | null; takeProfit?: number | null }) => void
  updatePositionJournal: (id: string, patch: { tag?: string; note?: string }) => void
  updateTradeJournal: (id: string, patch: { tag?: string; note?: string }) => void
  updatePendingOrder: (
    id: string,
    patch: { price?: number; stopLoss?: number | null; takeProfit?: number | null }
  ) => void
  closeAllPositions: () => void
  cancelPendingOrder: (id: string) => void
  clearJournal: () => void

  setActiveModal: (m: TerminalState['activeModal']) => void
}

function persistCurrentPrefs(s: TerminalState, immediate = true): void {
  writePrefs(
    {
      activeDatasetId: s.activeDataset?.id ?? null,
      layout: s.layout,
      splitPercent: s.splitPercent,
      bottomPanelHeight: s.bottomPanelHeight,
      bottomPanelOpen: s.bottomPanelOpen,
      orderTicketOpen: s.orderTicketOpen,
      leftTimeframe: s.leftTimeframe,
      rightTimeframe: s.rightTimeframe,
      driverPane: s.driverPane,
      chartType: s.chartType,
      showVolume: s.showVolume,
      timezone: s.timezone,
      speed: s.speed,
      account: s.account
    },
    immediate
  )
}

function snapshotCurrentWork(s: TerminalState): PersistedDatasetWork {
  return {
    replayHorizonSec: s.replayHorizonSec,
    replayStartHorizonSec: s.replayStartHorizonSec,
    drawings: s.drawings,
    positions: s.positions,
    pendingOrders: s.pendingOrders,
    closedTrades: s.closedTrades,
    orderHistory: s.orderHistory,
    tradeMarkers: s.tradeMarkers
  }
}

function persistCurrentWork(s: TerminalState, immediate = true): void {
  if (!s.activeDataset || !s.activeSessionId) return
  const existing = readDatasetSessions(s.activeDataset.id) ?? {
    activeSessionId: s.activeSessionId,
    sessions: s.sessions.length
      ? s.sessions
      : [{ id: s.activeSessionId, name: 'Session 1', createdAt: new Date().toISOString() }],
    workBySession: {}
  }
  existing.activeSessionId = s.activeSessionId
  existing.sessions = s.sessions.length ? s.sessions : existing.sessions
  existing.workBySession[s.activeSessionId] = snapshotCurrentWork(s)
  writeDatasetSessions(s.activeDataset.id, existing, immediate)
}

export function flushReplayPersistence(): void {
  flushPendingWork()
}

function canAdvanceReplay(s: TerminalState): boolean {
  if (!s.activeDataset || !s.sourceCandles.length) return false
  const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
  const driverSeries = getAggregatedSeries(
    s.activeDataset.id,
    s.sourceCandles,
    driverTf,
    s.activeDataset.sourceStepSeconds
  )
  if (!driverSeries.length) return false
  const prevHorizon = s.replayHorizonSec ?? timeframeBucketEnd(driverSeries[0].time, driverTf)
  const driverOpen = timeframeBucketStart(prevHorizon, driverTf)
  const curIdx = findIndexAtOrBefore(driverSeries, driverOpen)
  return curIdx + 1 < driverSeries.length
}

function sliceBarsBetween(candles: Candle[], afterExclusiveSec: number, upToInclusiveSec: number): Candle[] {
  if (!candles.length) return []
  const startIdx = Math.max(0, findIndexAtOrBefore(candles, afterExclusiveSec) + 1)
  const out: Candle[] = []
  for (let i = startIdx; i < candles.length; i += 1) {
    const c = candles[i]
    if (c.time > upToInclusiveSec) break
    out.push(c)
  }
  return out
}

function defaultStartHorizon(
  dataset: DatasetMeta,
  sourceCandles: Candle[],
  driverTf: string
): number | null {
  if (!sourceCandles.length) return null
  const tfCandles = getAggregatedSeries(dataset.id, sourceCandles, driverTf, dataset.sourceStepSeconds)
  const ref = tfCandles.length ? tfCandles : sourceCandles
  const refTf = tfCandles.length ? driverTf : nearestSupportedTimeframe(dataset.sourceStepSeconds)
  const startIdx = Math.min(ref.length - 1, Math.max(0, Math.floor(ref.length * 0.25)))
  return timeframeBucketEnd(ref[startIdx].time, refTf)
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  datasets: [],
  activeDataset: null,
  sourceCandles: [],
  loading: false,
  bootstrapped: false,

  sessions: [],
  activeSessionId: null,

  layout: initPrefs.layout ?? 'split-v',
  splitPercent: typeof initPrefs.splitPercent === 'number' ? Math.max(20, Math.min(80, initPrefs.splitPercent)) : 50,
  bottomPanelHeight:
    typeof initPrefs.bottomPanelHeight === 'number'
      ? Math.max(100, Math.min(540, initPrefs.bottomPanelHeight))
      : 220,
  bottomPanelOpen: initPrefs.bottomPanelOpen ?? true,
  bottomTab: 'positions',
  orderTicketOpen: initPrefs.orderTicketOpen ?? true,
  ticketDraft: null,
  leftTimeframe:
    initPrefs.leftTimeframe && TIMEFRAMES[initPrefs.leftTimeframe] ? initPrefs.leftTimeframe : '4h',
  rightTimeframe:
    initPrefs.rightTimeframe && TIMEFRAMES[initPrefs.rightTimeframe] ? initPrefs.rightTimeframe : '15m',
  driverPane: initPrefs.driverPane ?? 'right',
  chartType: initPrefs.chartType ?? 'candlestick',
  showVolume: initPrefs.showVolume ?? false,
  timezone: initPrefs.timezone ?? DEFAULT_CHART_TIMEZONE,

  replayHorizonSec: null,
  replayStartHorizonSec: null,
  isPlaying: false,
  speed: initPrefs.speed ?? 1,

  drawTool: 'select',
  drawings: [],
  selectedDrawingId: null,

  account: { ...DEFAULT_ACCOUNT_CONFIG, ...(initPrefs.account ?? {}) },
  positions: [],
  pendingOrders: [],
  closedTrades: [],
  orderHistory: [],
  tradeMarkers: [],

  activeModal: null,

  init: async () => {
    const metas = await listDatasetMetas()
    set({ datasets: metas })
    const targetId =
      initPrefs.activeDatasetId && metas.some((m) => m.id === initPrefs.activeDatasetId)
        ? initPrefs.activeDatasetId
        : metas[0]?.id ?? null
    if (targetId) {
      await get().selectDataset(targetId)
    }
    set({ bootstrapped: true })
  },

  importAndActivateDataset: async (meta, candles) => {
    const saveRes = await idbSaveDataset(meta, candles)
    if (!saveRes.ok) return saveRes
    aggCache.clear()
    const idbMetas = await listDatasetMetas()
    const inMemOnly = get().datasets.filter((d) => memoryOnlyCandles.has(d.id) && !idbMetas.some((m) => m.id === d.id))
    const metas = [...inMemOnly, ...idbMetas]
    const srcTf = nearestSupportedTimeframe(meta.sourceStepSeconds)
    const leftTf = canBuildTimeframeFromSource(get().leftTimeframe, meta.sourceStepSeconds)
      ? get().leftTimeframe
      : canBuildTimeframeFromSource('4h', meta.sourceStepSeconds)
        ? '4h'
        : srcTf
    const rightTf = canBuildTimeframeFromSource(get().rightTimeframe, meta.sourceStepSeconds)
      ? get().rightTimeframe
      : canBuildTimeframeFromSource('15m', meta.sourceStepSeconds)
        ? '15m'
        : srcTf
    const driverTf = get().driverPane === 'left' ? leftTf : rightTf
    const horizon = defaultStartHorizon(meta, candles, driverTf)
    const initialSession: ReplaySessionMeta = {
      id: uid('sess'),
      name: 'Session 1',
      createdAt: new Date().toISOString()
    }

    set({
      datasets: metas,
      activeDataset: meta,
      sourceCandles: candles,
      sessions: [initialSession],
      activeSessionId: initialSession.id,
      leftTimeframe: leftTf,
      rightTimeframe: rightTf,
      isPlaying: false,
      replayHorizonSec: horizon,
      replayStartHorizonSec: horizon,
      drawings: [],
      selectedDrawingId: null,
      positions: [],
      pendingOrders: [],
      closedTrades: [],
      orderHistory: [],
      tradeMarkers: []
    })
    persistCurrentPrefs(get())
    writeDatasetSessions(meta.id, {
      activeSessionId: initialSession.id,
      sessions: [initialSession],
      workBySession: {
        [initialSession.id]: emptyWork(horizon)
      }
    })
    return { ok: true }
  },

  activateDatasetInMemory: (meta, candles) => {
    aggCache.clear()
    memoryOnlyCandles.set(meta.id, candles)
    const existing = get().datasets.filter((d) => d.id !== meta.id)
    const srcTf = nearestSupportedTimeframe(meta.sourceStepSeconds)
    const leftTf = canBuildTimeframeFromSource(get().leftTimeframe, meta.sourceStepSeconds)
      ? get().leftTimeframe
      : canBuildTimeframeFromSource('4h', meta.sourceStepSeconds)
        ? '4h'
        : srcTf
    const rightTf = canBuildTimeframeFromSource(get().rightTimeframe, meta.sourceStepSeconds)
      ? get().rightTimeframe
      : canBuildTimeframeFromSource('15m', meta.sourceStepSeconds)
        ? '15m'
        : srcTf
    const driverTf = get().driverPane === 'left' ? leftTf : rightTf
    const horizon = defaultStartHorizon(meta, candles, driverTf)
    const initialSession: ReplaySessionMeta = {
      id: uid('sess'),
      name: 'Session 1',
      createdAt: new Date().toISOString()
    }

    set({
      datasets: [meta, ...existing],
      activeDataset: meta,
      sourceCandles: candles,
      sessions: [initialSession],
      activeSessionId: initialSession.id,
      leftTimeframe: leftTf,
      rightTimeframe: rightTf,
      isPlaying: false,
      replayHorizonSec: horizon,
      replayStartHorizonSec: horizon,
      drawings: [],
      selectedDrawingId: null,
      positions: [],
      pendingOrders: [],
      closedTrades: [],
      orderHistory: [],
      tradeMarkers: []
    })
  },

  selectDataset: async (id) => {
    const meta = get().datasets.find((d) => d.id === id)
    if (!meta) return
    set({ loading: true, isPlaying: false })
    const candles = memoryOnlyCandles.get(id) ?? (await loadDatasetCandles(id))
    if (!candles.length) {
      set({ loading: false })
      return
    }
    const srcTf = nearestSupportedTimeframe(meta.sourceStepSeconds)
    const leftTf = canBuildTimeframeFromSource(get().leftTimeframe, meta.sourceStepSeconds)
      ? get().leftTimeframe
      : canBuildTimeframeFromSource('4h', meta.sourceStepSeconds)
        ? '4h'
        : srcTf
    const rightTf = canBuildTimeframeFromSource(get().rightTimeframe, meta.sourceStepSeconds)
      ? get().rightTimeframe
      : canBuildTimeframeFromSource('15m', meta.sourceStepSeconds)
        ? '15m'
        : srcTf
    const driverTf = get().driverPane === 'left' ? leftTf : rightTf
    const fallbackHorizon = defaultStartHorizon(meta, candles, driverTf)

    let store = readDatasetSessions(id)
    if (!store) {
      const sid = uid('sess')
      store = {
        activeSessionId: sid,
        sessions: [{ id: sid, name: 'Session 1', createdAt: new Date().toISOString() }],
        workBySession: { [sid]: emptyWork(fallbackHorizon) }
      }
      writeDatasetSessions(id, store)
    }

    const activeSid =
      store.sessions.some((s) => s.id === store!.activeSessionId)
        ? store.activeSessionId
        : store.sessions[0].id
    const work = store.workBySession[activeSid] ?? emptyWork(fallbackHorizon)

    const horizon =
      work.replayHorizonSec != null &&
      work.replayHorizonSec >= candles[0].time &&
      work.replayHorizonSec <= timeframeBucketEnd(candles[candles.length - 1].time, '1d')
        ? work.replayHorizonSec
        : fallbackHorizon

    set({
      activeDataset: meta,
      sourceCandles: candles,
      sessions: store.sessions,
      activeSessionId: activeSid,
      leftTimeframe: leftTf,
      rightTimeframe: rightTf,
      replayHorizonSec: horizon,
      replayStartHorizonSec: work.replayStartHorizonSec ?? fallbackHorizon,
      drawings: Array.isArray(work.drawings) ? work.drawings : [],
      selectedDrawingId: null,
      positions: Array.isArray(work.positions) ? work.positions : [],
      pendingOrders: Array.isArray(work.pendingOrders) ? work.pendingOrders : [],
      closedTrades: Array.isArray(work.closedTrades) ? work.closedTrades : [],
      orderHistory: Array.isArray(work.orderHistory) ? work.orderHistory : [],
      tradeMarkers: Array.isArray(work.tradeMarkers) ? work.tradeMarkers : [],
      loading: false
    })
    persistCurrentPrefs(get())
  },

  removeDataset: async (id) => {
    memoryOnlyCandles.delete(id)
    await idbDeleteDataset(id)
    removeDatasetSessions(id)
    for (const key of Array.from(aggCache.keys())) {
      if (key.startsWith(`${id}:`)) aggCache.delete(key)
    }
    const idbMetas = await listDatasetMetas()
    const inMemOnly = get().datasets.filter((d) => memoryOnlyCandles.has(d.id) && !idbMetas.some((m) => m.id === d.id))
    const metas = [...inMemOnly, ...idbMetas]
    const wasActive = get().activeDataset?.id === id
    set({ datasets: metas })
    if (wasActive) {
      if (metas[0]) {
        await get().selectDataset(metas[0].id)
      } else {
        set({
          activeDataset: null,
          sourceCandles: [],
          sessions: [],
          activeSessionId: null,
          replayHorizonSec: null,
          replayStartHorizonSec: null,
          isPlaying: false,
          drawings: [],
          positions: [],
          pendingOrders: [],
          closedTrades: [],
          orderHistory: [],
          tradeMarkers: []
        })
        persistCurrentPrefs(get())
      }
    }
  },

  updateContractSpec: async (patch) => {
    const active = get().activeDataset
    if (!active) return
    const nextSpec: ContractSpec = {
      ...active.contractSpec,
      ...patch
    }
    const nextMeta: DatasetMeta = {
      ...active,
      contractSpec: nextSpec
    }
    await updateDatasetMeta(nextMeta)
    set((s) => ({
      activeDataset: nextMeta,
      datasets: s.datasets.map((d) => (d.id === nextMeta.id ? nextMeta : d))
    }))
  },

  // Named Replay Sessions
  createSession: (name, copyDrawings = false) => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) return
    persistCurrentWork(s)
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const horizon = defaultStartHorizon(s.activeDataset, s.sourceCandles, driverTf)
    const cleanName = name.trim() || `Session ${s.sessions.length + 1}`
    const newMeta: ReplaySessionMeta = {
      id: uid('sess'),
      name: cleanName.slice(0, 32),
      createdAt: new Date().toISOString()
    }
    const nextDrawings = copyDrawings ? structuredClone(s.drawings) : []
    const nextSessions = [...s.sessions, newMeta]

    set({
      isPlaying: false,
      sessions: nextSessions,
      activeSessionId: newMeta.id,
      replayHorizonSec: horizon,
      replayStartHorizonSec: horizon,
      drawings: nextDrawings,
      selectedDrawingId: null,
      positions: [],
      pendingOrders: [],
      closedTrades: [],
      orderHistory: [],
      tradeMarkers: []
    })
    persistCurrentWork(get())
  },

  switchSession: (sessionId) => {
    const s = get()
    if (!s.activeDataset || sessionId === s.activeSessionId) return
    if (!s.sessions.some((sess) => sess.id === sessionId)) return
    persistCurrentWork(s)
    const store = readDatasetSessions(s.activeDataset.id)
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const fallbackHorizon = defaultStartHorizon(s.activeDataset, s.sourceCandles, driverTf)
    const work = store?.workBySession[sessionId] ?? emptyWork(fallbackHorizon)

    const horizon =
      work.replayHorizonSec != null &&
      work.replayHorizonSec >= s.sourceCandles[0].time &&
      work.replayHorizonSec <= timeframeBucketEnd(s.sourceCandles[s.sourceCandles.length - 1].time, '1d')
        ? work.replayHorizonSec
        : fallbackHorizon

    set({
      isPlaying: false,
      activeSessionId: sessionId,
      replayHorizonSec: horizon,
      replayStartHorizonSec: work.replayStartHorizonSec ?? fallbackHorizon,
      drawings: Array.isArray(work.drawings) ? work.drawings : [],
      selectedDrawingId: null,
      positions: Array.isArray(work.positions) ? work.positions : [],
      pendingOrders: Array.isArray(work.pendingOrders) ? work.pendingOrders : [],
      closedTrades: Array.isArray(work.closedTrades) ? work.closedTrades : [],
      orderHistory: Array.isArray(work.orderHistory) ? work.orderHistory : [],
      tradeMarkers: Array.isArray(work.tradeMarkers) ? work.tradeMarkers : []
    })
    if (store) {
      store.activeSessionId = sessionId
      writeDatasetSessions(s.activeDataset.id, store)
    }
  },

  renameSession: (sessionId, name) => {
    const s = get()
    const clean = name.trim().slice(0, 32)
    if (!s.activeDataset || !clean) return
    const nextSessions = s.sessions.map((sess) =>
      sess.id === sessionId ? { ...sess, name: clean } : sess
    )
    set({ sessions: nextSessions })
    persistCurrentWork(get())
  },

  deleteSession: (sessionId) => {
    const s = get()
    if (!s.activeDataset || s.sessions.length <= 1) return
    const remaining = s.sessions.filter((sess) => sess.id !== sessionId)
    if (remaining.length === s.sessions.length) return
    const store = readDatasetSessions(s.activeDataset.id)
    if (store) {
      delete store.workBySession[sessionId]
      store.sessions = remaining
      const nextActive = sessionId === s.activeSessionId ? remaining[0].id : s.activeSessionId!
      store.activeSessionId = nextActive
      writeDatasetSessions(s.activeDataset.id, store)
      set({ sessions: remaining })
      if (sessionId === s.activeSessionId) {
        const work = store.workBySession[nextActive] ?? emptyWork(s.replayStartHorizonSec)
        set({
          isPlaying: false,
          activeSessionId: nextActive,
          replayHorizonSec: work.replayHorizonSec ?? s.replayStartHorizonSec,
          replayStartHorizonSec: work.replayStartHorizonSec ?? s.replayStartHorizonSec,
          drawings: Array.isArray(work.drawings) ? work.drawings : [],
          selectedDrawingId: null,
          positions: Array.isArray(work.positions) ? work.positions : [],
          pendingOrders: Array.isArray(work.pendingOrders) ? work.pendingOrders : [],
          closedTrades: Array.isArray(work.closedTrades) ? work.closedTrades : [],
          orderHistory: Array.isArray(work.orderHistory) ? work.orderHistory : [],
          tradeMarkers: Array.isArray(work.tradeMarkers) ? work.tradeMarkers : []
        })
      }
    }
  },

  setLayout: (layout) => {
    set({ layout })
    persistCurrentPrefs(get())
  },
  setSplitPercent: (splitPercent) => {
    const clamped = Math.max(20, Math.min(80, splitPercent))
    set({ splitPercent: clamped })
    persistCurrentPrefs(get(), false)
  },
  setBottomPanelHeight: (bottomPanelHeight) => {
    const clamped = Math.max(96, Math.min(540, Math.round(bottomPanelHeight)))
    set({ bottomPanelHeight: clamped })
    persistCurrentPrefs(get(), false)
  },
  setBottomPanelOpen: (bottomPanelOpen) => {
    set({ bottomPanelOpen })
    persistCurrentPrefs(get())
  },
  setBottomTab: (bottomTab) => {
    set({ bottomTab, bottomPanelOpen: true })
    persistCurrentPrefs(get())
  },
  setOrderTicketOpen: (orderTicketOpen) => {
    set({ orderTicketOpen })
    persistCurrentPrefs(get())
  },
  loadTicketFromDrawing: (draft) => {
    set({
      orderTicketOpen: true,
      ticketDraft: { ...draft, nonce: Date.now() }
    })
    persistCurrentPrefs(get())
  },
  setPaneTimeframe: (pane, tfId) => {
    const active = get().activeDataset
    if (active && !canBuildTimeframeFromSource(tfId, active.sourceStepSeconds)) return
    set(pane === 'left' ? { leftTimeframe: tfId } : { rightTimeframe: tfId })
    persistCurrentPrefs(get())
  },
  setTimeframePair: (leftTf, rightTf) => {
    const active = get().activeDataset
    const nextLeft =
      active && !canBuildTimeframeFromSource(leftTf, active.sourceStepSeconds)
        ? nearestSupportedTimeframe(active.sourceStepSeconds)
        : leftTf
    const nextRight =
      active && !canBuildTimeframeFromSource(rightTf, active.sourceStepSeconds)
        ? nearestSupportedTimeframe(active.sourceStepSeconds)
        : rightTf
    set({ leftTimeframe: nextLeft, rightTimeframe: nextRight })
    persistCurrentPrefs(get())
  },
  setDriverPane: (driverPane) => {
    set({ driverPane })
    persistCurrentPrefs(get())
  },
  setChartType: (chartType) => {
    set({ chartType })
    persistCurrentPrefs(get())
  },
  toggleVolume: () => {
    set((s) => ({ showVolume: !s.showVolume }))
    persistCurrentPrefs(get())
  },
  setTimezone: (timezone) => {
    set({ timezone })
    persistCurrentPrefs(get())
  },

  play: () => {
    if (!canAdvanceReplay(get())) {
      if (get().isPlaying) set({ isPlaying: false })
      return
    }
    set({ isPlaying: true })
  },
  pause: () => {
    set({ isPlaying: false })
    flushPendingWork()
  },
  togglePlay: () => {
    const s = get()
    if (s.isPlaying) {
      set({ isPlaying: false })
      flushPendingWork()
      return
    }
    if (!canAdvanceReplay(s)) return
    set({ isPlaying: true })
  },
  setSpeed: (speed) => {
    set({ speed })
    persistCurrentPrefs(get())
  },

  stepForward: () => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) return
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const driverSeries = getAggregatedSeries(
      s.activeDataset.id,
      s.sourceCandles,
      driverTf,
      s.activeDataset.sourceStepSeconds
    )
    if (!driverSeries.length) return

    const prevHorizon =
      s.replayHorizonSec ?? timeframeBucketEnd(driverSeries[0].time, driverTf)
    const driverOpen = timeframeBucketStart(prevHorizon, driverTf)
    const curIdx = findIndexAtOrBefore(driverSeries, driverOpen)
    const nextIdx = curIdx + 1

    if (nextIdx >= driverSeries.length) {
      set({ isPlaying: false })
      flushPendingWork()
      return
    }

    const nextBar = driverSeries[nextIdx]
    const nextHorizon = timeframeBucketEnd(nextBar.time, driverTf)

    // Evaluate fills & TP/SL strictly against finest imported source bars in (prevHorizon, nextHorizon]
    const needsTradeEval = s.pendingOrders.length > 0 || s.positions.length > 0
    let resChanged = false
    let resPositions = s.positions
    let resPending = s.pendingOrders
    let resClosed = s.closedTrades
    let resHistory = s.orderHistory
    let resMarkers = s.tradeMarkers

    if (needsTradeEval) {
      const evalBars = sliceBarsBetween(s.sourceCandles, prevHorizon, nextHorizon)
      const res = evaluateBarsOnTrades({
        bars: evalBars.length ? evalBars : [nextBar],
        spec: s.activeDataset.contractSpec,
        positions: s.positions,
        pendingOrders: s.pendingOrders,
        closedTrades: s.closedTrades,
        orderHistory: s.orderHistory,
        tradeMarkers: s.tradeMarkers
      })
      resChanged = res.changed
      resPositions = res.positions
      resPending = res.pendingOrders
      resClosed = res.closedTrades
      resHistory = res.orderHistory
      resMarkers = res.tradeMarkers
    }

    set({
      replayHorizonSec: nextHorizon,
      ...(resChanged
        ? {
            positions: resPositions,
            pendingOrders: resPending,
            closedTrades: resClosed,
            orderHistory: resHistory,
            tradeMarkers: resMarkers
          }
        : {})
    })
    // Avoid JSON serialization stalls during active playback; flush on pause / unload / trade events.
    if (resChanged || !s.isPlaying) {
      persistCurrentWork(get(), resChanged)
    }
  },

  stepBackward: () => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) return
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const driverSeries = getAggregatedSeries(
      s.activeDataset.id,
      s.sourceCandles,
      driverTf,
      s.activeDataset.sourceStepSeconds
    )
    if (!driverSeries.length) return

    const prevHorizon =
      s.replayHorizonSec ?? timeframeBucketEnd(driverSeries[0].time, driverTf)
    const driverOpen = timeframeBucketStart(prevHorizon, driverTf)
    const curIdx = findIndexAtOrBefore(driverSeries, driverOpen)
    if (curIdx <= 0) {
      set({ isPlaying: false })
      return
    }

    const leftBar = driverSeries[curIdx]
    const prevBar = driverSeries[curIdx - 1]
    const nextHorizon = timeframeBucketEnd(prevBar.time, driverTf)

    const rewound = rewindTradesAfterStepBack({
      positions: s.positions,
      pendingOrders: s.pendingOrders,
      closedTrades: s.closedTrades,
      orderHistory: s.orderHistory,
      leftCandleTime: leftBar.time,
      leftCoverEnd: prevHorizon,
      currentCandleTime: nextHorizon
    })

    set({
      isPlaying: false,
      replayHorizonSec: nextHorizon,
      positions: rewound.positions as OpenPosition[],
      pendingOrders: rewound.pendingOrders as QueuedOrder[],
      closedTrades: rewound.closedTrades as JournalTrade[],
      orderHistory: rewound.orderHistory,
      tradeMarkers: s.tradeMarkers.filter((m) => m.time <= nextHorizon)
    })
    persistCurrentWork(get())
  },

  restartReplay: () => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) return
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const start =
      s.replayStartHorizonSec ??
      defaultStartHorizon(s.activeDataset, s.sourceCandles, driverTf)
    set({
      isPlaying: false,
      replayHorizonSec: start,
      positions: [],
      pendingOrders: [],
      closedTrades: [],
      orderHistory: [],
      tradeMarkers: []
    })
    persistCurrentWork(get())
  },

  jumpToTimestamp: (unixSec) => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) return
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const driverSeries = getAggregatedSeries(
      s.activeDataset.id,
      s.sourceCandles,
      driverTf,
      s.activeDataset.sourceStepSeconds
    )
    if (!driverSeries.length) return
    const idx = Math.max(0, findIndexAtOrBefore(driverSeries, unixSec))
    const horizon = timeframeBucketEnd(driverSeries[idx].time, driverTf)
    set({
      isPlaying: false,
      replayHorizonSec: horizon,
      replayStartHorizonSec: horizon,
      positions: [],
      pendingOrders: [],
      closedTrades: [],
      orderHistory: [],
      tradeMarkers: []
    })
    persistCurrentWork(get())
  },

  // Drawings (persisted per session).
  setDrawTool: (drawTool) => set({ drawTool }),
  addDrawing: (d) => {
    set((s) => ({
      drawings: [...s.drawings, d],
      selectedDrawingId: d.id
    }))
    persistCurrentWork(get())
  },
  updateDrawing: (id, patch) => {
    set((s) => ({
      drawings: s.drawings.map((d) => (d.id === id ? ({ ...d, ...patch } as Drawing) : d))
    }))
    persistCurrentWork(get(), false)
  },
  duplicateDrawing: (id) => {
    const s = get()
    const orig = s.drawings.find((d) => d.id === id)
    if (!orig) return
    const driverTf = s.driverPane === 'left' ? s.leftTimeframe : s.rightTimeframe
    const step = getTimeframeSeconds(driverTf)
    const series = getVisibleCandlesForPane({
      activeDataset: s.activeDataset,
      sourceCandles: s.sourceCandles,
      tfId: driverTf,
      replayHorizonSec: s.replayHorizonSec
    }).candles
    let priceOffset = 0
    if (series.length > 0) {
      const slice = series.slice(-60)
      const hi = Math.max(...slice.map((c) => c.high))
      const lo = Math.min(...slice.map((c) => c.low))
      priceOffset = (hi - lo) * 0.04
    }
    const copy = cloneOffsetDrawing(orig, uid(orig.type), step * 2, priceOffset)
    set((curr) => ({
      drawings: [...curr.drawings, copy],
      selectedDrawingId: copy.id
    }))
    persistCurrentWork(get())
  },
  toggleDrawingLock: (id) => {
    set((s) => ({
      drawings: s.drawings.map((d) =>
        d.id === id ? ({ ...d, locked: !d.locked } as Drawing) : d
      )
    }))
    persistCurrentWork(get())
  },
  deleteDrawing: (id) => {
    const target = get().drawings.find((d) => d.id === id)
    if (!target || target.locked) return
    set((s) => ({
      drawings: s.drawings.filter((d) => d.id !== id),
      selectedDrawingId: s.selectedDrawingId === id ? null : s.selectedDrawingId
    }))
    persistCurrentWork(get())
  },
  selectDrawing: (selectedDrawingId) => set({ selectedDrawingId }),
  clearDrawings: () => {
    set((s) => {
      const remaining = s.drawings.filter((d) => d.locked)
      return {
        drawings: remaining,
        selectedDrawingId:
          s.selectedDrawingId && remaining.some((d) => d.id === s.selectedDrawingId)
            ? s.selectedDrawingId
            : null
      }
    })
    persistCurrentWork(get())
  },

  // Account & Paper Trading
  updateAccountConfig: (patch) => {
    set((s) => ({ account: { ...s.account, ...patch } }))
    persistCurrentPrefs(get())
  },

  placeOrder: ({ side, type, entryPrice, lots, stopLoss, takeProfit, tag, note }) => {
    const s = get()
    if (!s.activeDataset || !s.sourceCandles.length) {
      return { ok: false, error: 'Import a CSV dataset first.' }
    }
    const mark = getMarkPrice(s)
    if (mark == null || !Number.isFinite(mark)) {
      return { ok: false, error: 'No visible replay price.' }
    }
    const cleanLots = Number(lots)
    if (!Number.isFinite(cleanLots) || cleanLots <= 0) {
      return { ok: false, error: 'Position size must be greater than zero.' }
    }
    const spec = s.activeDataset.contractSpec ?? DEFAULT_SPEC
    const execPrice =
      type === 'market' ? applyEntrySpread(side, mark, spec) : Number(entryPrice)
    if (!Number.isFinite(execPrice) || execPrice <= 0) {
      return { ok: false, error: 'Enter a valid order price.' }
    }

    if (type !== 'market' && !isValidPendingPrice(type, side, mark, execPrice)) {
      if (type === 'limit') {
        return {
          ok: false,
          error:
            side === 'long'
              ? 'Buy Limit must be below current price.'
              : 'Sell Limit must be above current price.'
        }
      }
      return {
        ok: false,
        error:
          side === 'long'
            ? 'Buy Stop must be above current price.'
            : 'Sell Stop must be below current price.'
      }
    }

    if (stopLoss != null) {
      if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
        return { ok: false, error: 'Enter a valid stop-loss price.' }
      }
      if (!isValidPendingStopLoss(side, execPrice, stopLoss)) {
        return {
          ok: false,
          error:
            side === 'long'
              ? 'Buy stop-loss must be below entry price.'
              : 'Sell stop-loss must be above entry price.'
        }
      }
    }

    if (takeProfit != null) {
      if (!Number.isFinite(takeProfit) || takeProfit <= 0) {
        return { ok: false, error: 'Enter a valid take-profit price.' }
      }
      if (!isValidTakeProfit(side, execPrice, takeProfit)) {
        return {
          ok: false,
          error:
            side === 'long'
              ? 'Buy take-profit must be above entry price.'
              : 'Sell take-profit must be below entry price.'
        }
      }
    }

    const time = s.replayHorizonSec ?? s.sourceCandles[0].time
    const cleanTag = tag?.trim() || undefined
    const cleanNote = note?.trim() || undefined
    const initialRiskCash =
      stopLoss != null && Number.isFinite(stopLoss)
        ? Math.abs(priceDistanceToMoney(execPrice - stopLoss, cleanLots, spec)) +
          commissionForLots(cleanLots, spec)
        : null

    if (type === 'market') {
      const pos: OpenPosition = {
        id: uid('pos'),
        side,
        entryPrice: execPrice,
        entryTime: time,
        lots: cleanLots,
        takeProfit,
        stopLoss,
        initialRiskCash,
        tag: cleanTag,
        note: cleanNote
      }
      const hist: HistoricOrder = {
        id: uid('ord'),
        side,
        type: 'market',
        status: 'filled',
        price: execPrice,
        lots: cleanLots,
        placedTime: time,
        updateTime: time,
        takeProfit,
        stopLoss
      }
      set((curr) => ({
        positions: [...curr.positions, pos],
        orderHistory: [hist, ...curr.orderHistory],
        tradeMarkers: [
          ...curr.tradeMarkers,
          {
            id: uid('mk'),
            time,
            side,
            kind: 'entry',
            price: execPrice,
            label: side === 'long' ? 'BUY' : 'SELL'
          }
        ],
        bottomPanelOpen: true,
        bottomTab: 'positions'
      }))
      persistCurrentWork(get())
      return { ok: true }
    }

    const pending: QueuedOrder = {
      id: uid('pnd'),
      side,
      kind: type,
      price: execPrice,
      placedTime: time,
      lots: cleanLots,
      takeProfit,
      stopLoss,
      tag: cleanTag,
      note: cleanNote
    }
    set((curr) => ({
      pendingOrders: [...curr.pendingOrders, pending],
      bottomPanelOpen: true,
      bottomTab: 'pending'
    }))
    persistCurrentWork(get())
    return { ok: true }
  },

  closePosition: (id, reason = 'manual') => {
    const s = get()
    const pos = s.positions.find((p) => p.id === id)
    if (!pos || !s.activeDataset) return
    const spec = s.activeDataset.contractSpec
    const mark = getMarkPrice(s) ?? pos.entryPrice
    const exitPrice = reason === 'manual' ? applyExitSpread(pos.side, mark, spec) : mark
    const time = s.replayHorizonSec ?? s.sourceCandles[0]?.time ?? 0
    const { commission, netPnl } = pnlWithCosts(pos.side, pos.entryPrice, exitPrice, pos.lots, spec)
    const closed: JournalTrade = {
      id: uid('tr'),
      side: pos.side,
      entryPrice: pos.entryPrice,
      entryTime: pos.entryTime,
      exitPrice,
      exitTime: time,
      lots: pos.lots,
      pnl: netPnl,
      commission,
      exitReason: reason,
      takeProfit: pos.takeProfit,
      stopLoss: pos.stopLoss,
      pendingPlacedTime: pos.pendingPlacedTime,
      pendingKind: pos.pendingKind,
      initialRiskCash:
        pos.initialRiskCash ??
        (pos.stopLoss != null
          ? (() => {
              const slRisk = Math.abs(
                pnlWithSpec(pos.side, pos.entryPrice, pos.stopLoss, pos.lots, spec)
              )
              return slRisk > 0 ? slRisk + commission : null
            })()
          : null),
      tag: pos.tag,
      note: pos.note
    }
    set((curr) => ({
      positions: curr.positions.filter((p) => p.id !== id),
      closedTrades: [closed, ...curr.closedTrades],
      tradeMarkers: [
        ...curr.tradeMarkers,
        {
          id: uid('mk'),
          time,
          side: pos.side,
          kind: 'exit',
          price: exitPrice,
          label: reason === 'manual' ? 'CLOSE' : reason.toUpperCase()
        }
      ]
    }))
    persistCurrentWork(get())
  },

  partialClosePosition: (id, fraction) => {
    const s = get()
    const pos = s.positions.find((p) => p.id === id)
    if (!pos || !s.activeDataset) return
    const closeLots = computePartialCloseLots(pos.lots, fraction)
    if (closeLots <= 0 || closeLots >= pos.lots) {
      get().closePosition(id, 'manual')
      return
    }
    const spec = s.activeDataset.contractSpec
    const mark = getMarkPrice(s) ?? pos.entryPrice
    const exitPrice = applyExitSpread(pos.side, mark, spec)
    const time = s.replayHorizonSec ?? s.sourceCandles[0]?.time ?? 0
    const { commission, netPnl } = pnlWithCosts(pos.side, pos.entryPrice, exitPrice, closeLots, spec)
    const closedRatio = closeLots / pos.lots
    const closedRisk =
      pos.initialRiskCash != null && Number.isFinite(pos.initialRiskCash)
        ? pos.initialRiskCash * closedRatio
        : pos.stopLoss != null
          ? (() => {
              const slRisk = Math.abs(
                pnlWithSpec(pos.side, pos.entryPrice, pos.stopLoss, closeLots, spec)
              )
              return slRisk > 0 ? slRisk + commission : null
            })()
          : null
    const remainingLots = Number((pos.lots - closeLots).toFixed(6))
    const remainingRisk =
      pos.initialRiskCash != null && Number.isFinite(pos.initialRiskCash)
        ? Math.max(0, pos.initialRiskCash * (1 - closedRatio))
        : null

    const closed: JournalTrade = {
      id: uid('tr'),
      side: pos.side,
      entryPrice: pos.entryPrice,
      entryTime: pos.entryTime,
      exitPrice,
      exitTime: time,
      lots: closeLots,
      pnl: netPnl,
      commission,
      exitReason: 'manual',
      takeProfit: pos.takeProfit,
      stopLoss: pos.stopLoss,
      initialRiskCash: closedRisk,
      tag: pos.tag,
      note: pos.note ? `${pos.note} (partial ${Math.round(fraction * 100)}%)` : `Partial ${Math.round(fraction * 100)}%`
    }

    set((curr) => ({
      positions: curr.positions.map((p) =>
        p.id === id
          ? { ...p, lots: remainingLots, initialRiskCash: remainingRisk }
          : p
      ),
      closedTrades: [closed, ...curr.closedTrades],
      tradeMarkers: [
        ...curr.tradeMarkers,
        {
          id: uid('mk'),
          time,
          side: pos.side,
          kind: 'exit',
          price: exitPrice,
          label: `${Math.round(fraction * 100)}%`
        }
      ]
    }))
    persistCurrentWork(get())
  },

  movePositionToBreakeven: (id) => {
    const s = get()
    const pos = s.positions.find((p) => p.id === id)
    if (!pos) return
    const mark = getMarkPrice(s)
    if (mark != null && Number.isFinite(mark)) {
      const inProfit = pos.side === 'long' ? mark > pos.entryPrice : mark < pos.entryPrice
      if (!inProfit) return
    }
    set((curr) => ({
      positions: curr.positions.map((p) =>
        p.id === id ? { ...p, stopLoss: p.entryPrice } : p
      )
    }))
    persistCurrentWork(get())
  },

  updatePositionLevels: (id, patch) => {
    set((curr) => ({
      positions: curr.positions.map((p) =>
        p.id === id
          ? {
              ...p,
              ...(patch.stopLoss !== undefined ? { stopLoss: patch.stopLoss } : {}),
              ...(patch.takeProfit !== undefined ? { takeProfit: patch.takeProfit } : {})
            }
          : p
      )
    }))
    persistCurrentWork(get(), false)
  },

  updatePositionJournal: (id, patch) => {
    set((curr) => ({
      positions: curr.positions.map((p) =>
        p.id === id ? { ...p, ...patch } : p
      )
    }))
    persistCurrentWork(get(), false)
  },

  updateTradeJournal: (id, patch) => {
    set((curr) => ({
      closedTrades: curr.closedTrades.map((t) =>
        t.id === id ? { ...t, ...patch } : t
      )
    }))
    persistCurrentWork(get(), false)
  },

  updatePendingOrder: (id, patch) => {
    set((curr) => ({
      pendingOrders: curr.pendingOrders.map((o) =>
        o.id === id ? { ...o, ...patch } : o
      )
    }))
    persistCurrentWork(get(), false)
  },

  closeAllPositions: () => {
    const ids = get().positions.map((p) => p.id)
    for (const id of ids) get().closePosition(id, 'manual')
  },

  cancelPendingOrder: (id) => {
    const s = get()
    const order = s.pendingOrders.find((p) => p.id === id)
    if (!order) return
    const time = s.replayHorizonSec ?? 0
    set((curr) => ({
      pendingOrders: curr.pendingOrders.filter((p) => p.id !== id),
      orderHistory: [
        {
          id: order.id,
          side: order.side,
          type: order.kind,
          status: 'canceled',
          price: order.price,
          lots: order.lots,
          placedTime: order.placedTime,
          updateTime: time,
          takeProfit: order.takeProfit,
          stopLoss: order.stopLoss
        },
        ...curr.orderHistory
      ]
    }))
    persistCurrentWork(get())
  },

  clearJournal: () => {
    set({ closedTrades: [], orderHistory: [], tradeMarkers: [] })
    persistCurrentWork(get())
  },

  setActiveModal: (activeModal) => set({ activeModal })
}))
