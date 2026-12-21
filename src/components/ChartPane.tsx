import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BarSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type SeriesType,
  type TickMarkType,
  type Time
} from 'lightweight-charts'
import { Camera, ChevronDown, Maximize2, Target, Upload } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { Candle } from '@/src/shared/candleUtils'
import { findIndexAtOrBefore } from '@/src/shared/candleUtils'
import { formatAssetPrice, toChartPriceFormat } from '@/src/shared/pricePrecision'
import {
  TIMEFRAME_LIST,
  canBuildTimeframeFromSource,
  getTimeframe,
  getTimeframeSeconds
} from '@/src/shared/timeframes'
import { buildSeriesData, type ChartType } from '@/src/lib/chart/chartTypes'
import {
  DEFAULT_FIB_LEVELS,
  type Drawing,
  type FibDrawing,
  type RectDrawing,
  type TrendDrawing
} from '@/src/lib/chart/drawingGeometry'
import {
  formatSessionCandleTime,
  tickMarkLabel,
  unixSecondsFromChartTime
} from '@/src/lib/chartTimezone'
import { DrawingEditBar } from '@/src/components/DrawingEditBar'
import {
  flushReplayPersistence,
  getFullSeriesForTimeframe,
  getLatestBarUpdateForPane,
  getVisibleCandlesForPane,
  useTerminalStore,
  type PaneId
} from '@/src/store/useTerminalStore'

type DragState = {
  drawingId: string
  handle: 'body' | 'p1' | 'p2' | 'nw' | 'ne' | 'sw' | 'se'
  startTime: number
  startPrice: number
  original: Drawing
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

function addMainSeries(
  chart: IChartApi,
  type: ChartType,
  precision: number
): ISeriesApi<SeriesType> {
  const priceFormat = toChartPriceFormat(precision)
  switch (type) {
    case 'line':
      return chart.addSeries(LineSeries, {
        color: '#22d3ee',
        lineWidth: 2,
        priceLineVisible: true,
        lastValueVisible: true,
        priceFormat
      })
    case 'bar':
      return chart.addSeries(BarSeries, {
        upColor: '#10b981',
        downColor: '#f43f5e',
        thinBars: false,
        priceFormat
      })
    case 'candlestick':
    default:
      return chart.addSeries(CandlestickSeries, {
        upColor: '#10b981',
        downColor: '#f43f5e',
        borderUpColor: '#10b981',
        borderDownColor: '#f43f5e',
        wickUpColor: '#10b981',
        wickDownColor: '#f43f5e',
        priceFormat
      })
  }
}

function resolveTimeToX(
  chart: IChartApi,
  candles: Candle[],
  visibleCount: number,
  unixSec: number,
  stepFallback: number
): number | null {
  const count = Math.min(candles.length, visibleCount)
  if (count <= 0) return null
  const ts = chart.timeScale()
  const direct = ts.timeToCoordinate(unixSec as Time)
  if (direct != null && Number.isFinite(direct)) return direct

  const idx = findIndexAtOrBefore(candles, unixSec)
  if (idx >= 0 && idx < count) {
    const c = ts.timeToCoordinate(candles[idx].time as Time)
    if (c != null && Number.isFinite(c)) return c
  }

  const first = candles[0]
  const last = candles[count - 1]
  const barPx = ts.options().barSpacing || 7
  if (unixSec < first.time) {
    const fc = ts.timeToCoordinate(first.time as Time)
    if (fc != null) return fc - ((first.time - unixSec) / Math.max(1, stepFallback)) * barPx
  }
  if (unixSec > last.time) {
    const lc = ts.timeToCoordinate(last.time as Time)
    if (lc != null) return lc + ((unixSec - last.time) / Math.max(1, stepFallback)) * barPx
  }
  return null
}

function resolveXToTime(
  chart: IChartApi,
  candles: Candle[],
  visibleCount: number,
  x: number,
  stepFallback: number
): number | null {
  const count = Math.min(candles.length, visibleCount)
  if (count <= 0) return null
  const ts = chart.timeScale()
  const direct = unixSecondsFromChartTime(ts.coordinateToTime(x))
  if (direct != null) return direct
  const logical = ts.coordinateToLogical(x)
  if (logical == null) return candles[count - 1].time
  const idx = Math.round(logical)
  if (idx >= 0 && idx < count) return candles[idx].time
  if (idx < 0) return candles[0].time + idx * stepFallback
  return candles[count - 1].time + (idx - (count - 1)) * stepFallback
}

export function ChartPane({ pane }: { pane: PaneId }) {
  const {
    activeDataset,
    sourceCandles,
    timeframe,
    isDriver,
    chartType,
    showVolume,
    timezone,
    replayHorizonSec,
    drawTool,
    drawings,
    selectedDrawingId,
    positions,
    pendingOrders,
    tradeMarkers,
    setPaneTimeframe,
    setDriverPane,
    setDrawTool,
    addDrawing,
    updateDrawing,
    duplicateDrawing,
    toggleDrawingLock,
    deleteDrawing,
    selectDrawing,
    updatePositionLevels,
    updatePendingOrder,
    setActiveModal
  } = useTerminalStore(
    useShallow((s) => ({
      activeDataset: s.activeDataset,
      sourceCandles: s.sourceCandles,
      timeframe: pane === 'left' ? s.leftTimeframe : s.rightTimeframe,
      isDriver: s.driverPane === pane,
      chartType: s.chartType,
      showVolume: s.showVolume,
      timezone: s.timezone,
      replayHorizonSec: s.replayHorizonSec,
      drawTool: s.drawTool,
      drawings: s.drawings,
      selectedDrawingId: s.selectedDrawingId,
      positions: s.positions,
      pendingOrders: s.pendingOrders,
      tradeMarkers: s.tradeMarkers,
      setPaneTimeframe: s.setPaneTimeframe,
      setDriverPane: s.setDriverPane,
      setDrawTool: s.setDrawTool,
      addDrawing: s.addDrawing,
      updateDrawing: s.updateDrawing,
      duplicateDrawing: s.duplicateDrawing,
      toggleDrawingLock: s.toggleDrawingLock,
      deleteDrawing: s.deleteDrawing,
      selectDrawing: s.selectDrawing,
      updatePositionLevels: s.updatePositionLevels,
      updatePendingOrder: s.updatePendingOrder,
      setActiveModal: s.setActiveModal
    }))
  )

  const tfMeta = getTimeframe(timeframe)
  const tfStepSec = getTimeframeSeconds(timeframe)
  const precision = activeDataset?.contractSpec.precision ?? 2

  // Cached full series (ZERO copy during replay)
  const fullSeries = useMemo(
    () =>
      getFullSeriesForTimeframe({
        activeDataset,
        sourceCandles,
        tfId: timeframe
      }),
    [activeDataset, sourceCandles, timeframe]
  )

  // Zero-allocation O(log N) latest bar lookup on every replay tick
  const barUpdate = useMemo(
    () =>
      getLatestBarUpdateForPane({
        activeDataset,
        sourceCandles,
        tfId: timeframe,
        replayHorizonSec
      }),
    [activeDataset, sourceCandles, timeframe, replayHorizonSec]
  )

  const containerRef = useRef<HTMLDivElement>(null)
  const tfMenuRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const mainSeriesRef = useRef<ISeriesApi<SeriesType> | null>(null)
  const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const priceLinesRef = useRef<IPriceLine[]>([])
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)

  const fullSeriesRef = useRef<Candle[]>(fullSeries)
  fullSeriesRef.current = fullSeries
  const visibleCountRef = useRef<number>(barUpdate.barCount)
  visibleCountRef.current = barUpdate.barCount

  const mountedSeriesRef = useRef<boolean>(false)
  const lastSeriesKeyRef = useRef<string>('')
  const prevLenRef = useRef<number>(0)
  const prevFirstTimeRef = useRef<number | null>(null)
  const prevLastTimeRef = useRef<number | null>(null)
  const prevShowVolRef = useRef<boolean>(showVolume)
  const rafOverlayRef = useRef<number | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const orderDragRef = useRef<{
    kind: 'pos-sl' | 'pos-tp' | 'pending-price'
    id: string
  } | null>(null)

  const [tfOpen, setTfOpen] = useState(false)
  const [hoveredBar, setHoveredBar] = useState<Candle | null>(null)
  const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null)
  const [isDraggingDrawing, setIsDraggingDrawing] = useState(false)
  const [draggingOrderKey, setDraggingOrderKey] = useState<string | null>(null)
  const [overlayTick, setOverlayTick] = useState(0)
  const [paneSize, setPaneSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [draftAnchor, setDraftAnchor] = useState<{ time: number; price: number } | null>(null)
  const [draftCursor, setDraftCursor] = useState<{ time: number; price: number } | null>(null)
  const [seriesResetVersion, setSeriesResetVersion] = useState(0)

  const bumpOverlay = useCallback(() => {
    if (rafOverlayRef.current != null) return
    rafOverlayRef.current = window.requestAnimationFrame(() => {
      rafOverlayRef.current = null
      setOverlayTick((n) => (n + 1) % 1_000_000)
    })
  }, [])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (tfMenuRef.current && !tfMenuRef.current.contains(e.target as Node)) {
        setTfOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [])

  useEffect(() => {
    setDraftAnchor(null)
    setDraftCursor(null)
  }, [drawTool])

  // Initialize lightweight-charts
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const chart = createChart(el, {
      width: el.clientWidth || 500,
      height: el.clientHeight || 360,
      layout: {
        background: { type: ColorType.Solid, color: '#060d18' },
        textColor: '#8ba4c7',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
        attributionLogo: false
      },
      grid: {
        vertLines: { color: 'rgba(28, 49, 79, 0.35)' },
        horzLines: { color: 'rgba(28, 49, 79, 0.35)' }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: 'rgba(34, 211, 238, 0.45)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0e2845'
        },
        horzLine: {
          color: 'rgba(34, 211, 238, 0.45)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0e2845'
        }
      },
      rightPriceScale: {
        borderColor: '#182b47',
        scaleMargins: { top: 0.1, bottom: 0.15 }
      },
      timeScale: {
        borderColor: '#182b47',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 7,
        minBarSpacing: 1.5,
        shiftVisibleRangeOnNewBar: true
      }
    })

    chartRef.current = chart
    const main = addMainSeries(chart, chartType, precision)
    mainSeriesRef.current = main
    markersPluginRef.current = createSeriesMarkers(main, [])

    const vol = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false
    })
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } })
    volSeriesRef.current = vol

    // Local-only OHLC hover (deduped so moving inside the same bar causes zero re-renders)
    chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time) {
        setHoveredBar((prev) => (prev == null ? prev : null))
        return
      }
      const sec = unixSecondsFromChartTime(param.time)
      if (sec == null) return
      const list = fullSeriesRef.current
      const count = visibleCountRef.current
      if (!list.length || count <= 0) return
      const idx = findIndexAtOrBefore(list, sec)
      if (idx >= 0 && idx < count) {
        const next = list[idx]
        setHoveredBar((prev) =>
          prev &&
          prev.time === next.time &&
          prev.open === next.open &&
          prev.high === next.high &&
          prev.low === next.low &&
          prev.close === next.close
            ? prev
            : next
        )
      }
    })

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => bumpOverlay())

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        if (width > 10 && height > 10) {
          chart.applyOptions({ width: Math.floor(width), height: Math.floor(height) })
          setPaneSize({ w: Math.floor(width), h: Math.floor(height) })
          bumpOverlay()
        }
      }
    })
    ro.observe(el)

    // Clicking/panning empty chart space dismisses the drawing edit bar
    const onCanvasPointerDown = () => {
      const s = useTerminalStore.getState()
      if (s.drawTool === 'select' && s.selectedDrawingId != null) {
        s.selectDrawing(null)
      }
    }
    el.addEventListener('pointerdown', onCanvasPointerDown)

    return () => {
      if (rafOverlayRef.current != null) {
        window.cancelAnimationFrame(rafOverlayRef.current)
        rafOverlayRef.current = null
      }
      el.removeEventListener('pointerdown', onCanvasPointerDown)
      ro.disconnect()
      priceLinesRef.current = []
      markersPluginRef.current = null
      chartRef.current = null
      mainSeriesRef.current = null
      volSeriesRef.current = null
      mountedSeriesRef.current = false
      chart.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane])

  // Rebuild series when chartType or precision changes (skip duplicate build on initial mount)
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    if (!mountedSeriesRef.current) {
      mountedSeriesRef.current = true
      return
    }
    const prev = mainSeriesRef.current
    if (prev) {
      markersPluginRef.current?.detach()
      chart.removeSeries(prev)
    }
    const next = addMainSeries(chart, chartType, precision)
    mainSeriesRef.current = next
    markersPluginRef.current = createSeriesMarkers(next, [])
    priceLinesRef.current = []
    lastSeriesKeyRef.current = ''
    setSeriesResetVersion((v) => v + 1)
  }, [chartType, precision])

  // Update timezone formatting
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    chart.applyOptions({
      localization: {
        timeFormatter: (time: Time) =>
          formatSessionCandleTime(unixSecondsFromChartTime(time), timezone, {
            seconds: false,
            offset: false
          })
      },
      timeScale: {
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const sec = unixSecondsFromChartTime(time)
          if (sec == null) return ''
          return tickMarkLabel(sec, tickMarkType, timezone)
        }
      }
    })
  }, [timezone])

  // Feed visible candles with TRUE O(1) zero-allocation incremental updates during replay
  useEffect(() => {
    const chart = chartRef.current
    const main = mainSeriesRef.current
    const vol = volSeriesRef.current
    if (!chart || !main || !vol) return

    const key = `${activeDataset?.id ?? 'none'}|${timeframe}|${chartType}|${precision}`
    const isFresh = lastSeriesKeyRef.current !== key
    const volChanged = prevShowVolRef.current !== showVolume

    const toMainPoint = (c: Candle) =>
      chartType === 'line'
        ? { time: c.time as Time, value: c.close }
        : { time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close }
    const toVolPoint = (c: Candle) => ({
      time: c.time as Time,
      value: c.volume ?? 0,
      color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)'
    })

    if (!barUpdate.lastBar || barUpdate.barCount <= 0) {
      main.setData([])
      vol.setData([])
      lastSeriesKeyRef.current = key
      prevLenRef.current = 0
      prevFirstTimeRef.current = null
      prevLastTimeRef.current = null
      prevShowVolRef.current = showVolume
      setSeriesResetVersion((v) => v + 1)
      return
    }

    const prevLen = prevLenRef.current
    const delta = barUpdate.barCount - prevLen
    const canIncremental =
      !isFresh &&
      !volChanged &&
      prevLen > 0 &&
      prevFirstTimeRef.current === barUpdate.firstTime &&
      prevLastTimeRef.current != null &&
      barUpdate.lastBar.time >= prevLastTimeRef.current &&
      (delta === 0 || delta === 1)

    if (canIncremental) {
      try {
        if (delta === 0) {
          main.update(toMainPoint(barUpdate.lastBar))
          if (showVolume) vol.update(toVolPoint(barUpdate.lastBar))
        } else {
          if (
            barUpdate.closedPrevBar &&
            prevLastTimeRef.current != null &&
            barUpdate.closedPrevBar.time >= prevLastTimeRef.current
          ) {
            main.update(toMainPoint(barUpdate.closedPrevBar))
            if (showVolume) vol.update(toVolPoint(barUpdate.closedPrevBar))
          }
          main.update(toMainPoint(barUpdate.lastBar))
          if (showVolume) vol.update(toVolPoint(barUpdate.lastBar))
        }
        prevLenRef.current = barUpdate.barCount
        prevLastTimeRef.current = barUpdate.lastBar.time
        // Keep drawings and draggable SL/TP/pending handles locked to auto-scaling Y axis
        bumpOverlay()
        return
      } catch {
        // Fall through to safe full series sync if lightweight-charts rejects an out-of-order update
      }
    }

    // Full load only on dataset switch, timeframe switch, volume toggle, step-back, or date jump
    const { candles } = getVisibleCandlesForPane({
      activeDataset,
      sourceCandles,
      tfId: timeframe,
      replayHorizonSec
    })
    main.setData(buildSeriesData(chartType, candles))
    if (showVolume) vol.setData(candles.map(toVolPoint))
    else vol.setData([])

    // Recenter visible range on dataset/TF switch, restart, or jump-to-date (>2 bars jumped)
    if (isFresh || prevLen === 0 || Math.abs(delta) > 2) {
      lastSeriesKeyRef.current = key
      const last = candles.length - 1
      const span = Math.min(80, Math.max(20, last))
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, last - span), to: last + 10 })
    }
    prevLenRef.current = candles.length
    prevFirstTimeRef.current = barUpdate.firstTime
    prevLastTimeRef.current = barUpdate.lastBar.time
    prevShowVolRef.current = showVolume
    setSeriesResetVersion((v) => v + 1)
    bumpOverlay()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barUpdate, activeDataset?.id, timeframe, chartType, precision, showVolume])

  // Open position & pending order price lines
  useEffect(() => {
    const series = mainSeriesRef.current
    if (!series) return
    for (const pl of priceLinesRef.current) {
      try {
        series.removePriceLine(pl)
      } catch {
        // Ignore
      }
    }
    priceLinesRef.current = []

    for (const pos of positions) {
      const isLong = pos.side === 'long'
      priceLinesRef.current.push(
        series.createPriceLine({
          price: pos.entryPrice,
          color: isLong ? '#10b981' : '#f43f5e',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: ''
        })
      )
      if (pos.stopLoss != null && Number.isFinite(pos.stopLoss)) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: pos.stopLoss,
            color: '#f59e0b',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: ''
          })
        )
      }
      if (pos.takeProfit != null && Number.isFinite(pos.takeProfit)) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: pos.takeProfit,
            color: '#22d3ee',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: ''
          })
        )
      }
    }

    for (const order of pendingOrders) {
      const isLong = order.side === 'long'
      priceLinesRef.current.push(
        series.createPriceLine({
          price: order.price,
          color: isLong ? '#34d399' : '#fb7185',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: ''
        })
      )
    }
    bumpOverlay()
  }, [positions, pendingOrders, seriesResetVersion, bumpOverlay])

  // Trade markers — only updated when tradeMarkers changes or series resets (never every tick!)
  useEffect(() => {
    const plugin = markersPluginRef.current
    if (!plugin) return
    const list = fullSeriesRef.current
    const count = visibleCountRef.current
    if (!list.length || count <= 0 || !tradeMarkers.length) {
      plugin.setMarkers([])
      return
    }
    const maxTime = useTerminalStore.getState().replayHorizonSec ?? list[count - 1].time
    const mapped: SeriesMarker<Time>[] = []
    for (const mk of tradeMarkers) {
      if (mk.time > maxTime) continue
      const idx = findIndexAtOrBefore(list, mk.time)
      if (idx < 0 || idx >= count) continue
      const isBuy = mk.kind === 'entry' ? mk.side === 'long' : mk.side === 'short'
      mapped.push({
        time: list[idx].time as Time,
        position: isBuy ? 'belowBar' : 'aboveBar',
        color:
          mk.kind === 'exit'
            ? mk.label === 'TP'
              ? '#22d3ee'
              : mk.label === 'SL'
                ? '#f59e0b'
                : '#94a3b8'
            : mk.side === 'long'
              ? '#10b981'
              : '#f43f5e',
        shape: isBuy ? 'arrowUp' : 'arrowDown',
        text: mk.label
      })
    }
    mapped.sort((a, b) => Number(a.time) - Number(b.time))
    plugin.setMarkers(mapped)
  }, [tradeMarkers, seriesResetVersion])

  // Drawing coordinate helpers
  const chart = chartRef.current
  const series = mainSeriesRef.current
  const measuredScaleW = chart ? chart.priceScale('right').width() : 0
  const plotW = Math.max(0, paneSize.w - Math.max(64, measuredScaleW))
  const toX = (t: number) =>
    chart ? resolveTimeToX(chart, fullSeriesRef.current, visibleCountRef.current, t, tfStepSec) : null
  const toY = (p: number) => (series ? series.priceToCoordinate(p) : null)

  const pointFromClient = useCallback(
    (clientX: number, clientY: number): { time: number; price: number } | null => {
      const ch = chartRef.current
      const sr = mainSeriesRef.current
      const el = containerRef.current
      if (!ch || !sr || !el || visibleCountRef.current <= 0) return null
      const rect = el.getBoundingClientRect()
      const price = sr.coordinateToPrice(clientY - rect.top)
      const time = resolveXToTime(
        ch,
        fullSeriesRef.current,
        visibleCountRef.current,
        clientX - rect.left,
        tfStepSec
      )
      if (price == null || !Number.isFinite(price) || time == null) return null
      return { time, price }
    },
    [tfStepSec]
  )

  const pointFromEvent = (e: React.PointerEvent<SVGSVGElement>) =>
    pointFromClient(e.clientX, e.clientY)

  // Window-level drag listeners for drawings
  useEffect(() => {
    if (!isDraggingDrawing) return

    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const pt = pointFromClient(e.clientX, e.clientY)
      if (!pt) return
      const dt = pt.time - drag.startTime
      const dp = pt.price - drag.startPrice
      const orig = drag.original

      if (orig.type === 'trendline' || orig.type === 'fib' || orig.type === 'rect') {
        if (drag.handle === 'body') {
          updateDrawing(orig.id, {
            t1: orig.t1 + dt,
            p1: orig.p1 + dp,
            t2: orig.t2 + dt,
            p2: orig.p2 + dp
          })
          return
        }
        if (drag.handle === 'p1' || drag.handle === 'nw') {
          updateDrawing(orig.id, { t1: pt.time, p1: pt.price })
        } else if (drag.handle === 'p2' || drag.handle === 'se') {
          updateDrawing(orig.id, { t2: pt.time, p2: pt.price })
        } else if (drag.handle === 'ne') {
          updateDrawing(orig.id, { t2: pt.time, p1: pt.price })
        } else if (drag.handle === 'sw') {
          updateDrawing(orig.id, { t1: pt.time, p2: pt.price })
        }
      }
    }

    const onUp = () => {
      dragRef.current = null
      setIsDraggingDrawing(false)
      flushReplayPersistence()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [isDraggingDrawing, pointFromClient, updateDrawing])

  // Window-level drag listeners for SL / TP / Pending lines
  useEffect(() => {
    if (!draggingOrderKey) return
    const onMove = (e: PointerEvent) => {
      const drag = orderDragRef.current
      if (!drag) return
      const pt = pointFromClient(e.clientX, e.clientY)
      if (!pt || !Number.isFinite(pt.price) || pt.price <= 0) return
      const factor = 10 ** precision
      const snapped = Math.round(pt.price * factor) / factor
      if (drag.kind === 'pos-sl') updatePositionLevels(drag.id, { stopLoss: snapped })
      else if (drag.kind === 'pos-tp') updatePositionLevels(drag.id, { takeProfit: snapped })
      else updatePendingOrder(drag.id, { price: snapped })
    }
    const onUp = () => {
      orderDragRef.current = null
      setDraggingOrderKey(null)
      flushReplayPersistence()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [draggingOrderKey, pointFromClient, precision, updatePositionLevels, updatePendingOrder])

  const startOrderDrag = (
    e: React.PointerEvent,
    kind: 'pos-sl' | 'pos-tp' | 'pending-price',
    id: string
  ) => {
    e.stopPropagation()
    e.preventDefault()
    setDriverPane(pane)
    orderDragRef.current = { kind, id }
    setDraggingOrderKey(`${kind}:${id}`)
  }

  // Place Trendline, Fib, or Rectangle (2 clicks)
  const handleOverlayPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    setDriverPane(pane)
    if (drawTool === 'select' || e.detail >= 2) return
    const pt = pointFromEvent(e)
    if (!pt) return

    if (!draftAnchor) {
      setDraftAnchor(pt)
      setDraftCursor(pt)
      return
    }

    if (drawTool === 'trendline') {
      const tl: TrendDrawing = {
        id: uid('tl'),
        type: 'trendline',
        t1: draftAnchor.time,
        p1: draftAnchor.price,
        t2: pt.time,
        p2: pt.price,
        style: { color: '#22d3ee', lineWidth: 1.5, lineStyle: 0 }
      }
      addDrawing(tl)
    } else if (drawTool === 'fib') {
      const fb: FibDrawing = {
        id: uid('fb'),
        type: 'fib',
        t1: draftAnchor.time,
        p1: draftAnchor.price,
        t2: pt.time,
        p2: pt.price,
        levels: [...DEFAULT_FIB_LEVELS],
        style: { color: '#38bdf8', lineWidth: 1, lineStyle: 2 }
      }
      addDrawing(fb)
    } else if (drawTool === 'rect') {
      const rc: RectDrawing = {
        id: uid('rc'),
        type: 'rect',
        t1: draftAnchor.time,
        p1: draftAnchor.price,
        t2: pt.time,
        p2: pt.price,
        style: {
          color: '#22d3ee',
          lineWidth: 1,
          lineStyle: 0,
          fillColor: 'rgba(6, 182, 212, 0.14)'
        }
      }
      addDrawing(rc)
    }
    setDraftAnchor(null)
    setDraftCursor(null)
  }

  const handleCanvasDoubleClick = () => {
    if (drawTool !== 'select') {
      setDraftAnchor(null)
      setDraftCursor(null)
      setDrawTool('select')
    }
  }

  const startDrag = (
    e: React.PointerEvent,
    drawing: Drawing,
    handle: DragState['handle']
  ) => {
    e.stopPropagation()
    e.preventDefault()
    selectDrawing(drawing.id)
    setDriverPane(pane)
    if (drawing.locked) return
    const pt = pointFromClient(e.clientX, e.clientY)
    if (!pt) return
    dragRef.current = {
      drawingId: drawing.id,
      handle,
      startTime: pt.time,
      startPrice: pt.price,
      original: structuredClone(drawing)
    }
    setIsDraggingDrawing(true)
  }

  const handleOverlayPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draftAnchor) return
    const pt = pointFromEvent(e)
    if (pt) setDraftCursor(pt)
  }

  const handleFitView = () => {
    if (!chart || visibleCountRef.current <= 0) return
    const last = visibleCountRef.current - 1
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, last - Math.min(80, Math.max(20, last))),
      to: last + 10
    })
  }

  const handleSnapshot = () => {
    if (!chart) return
    try {
      const url = chart.takeScreenshot().toDataURL('image/png')
      const a = document.createElement('a')
      a.href = url
      a.download = `boogie-replay-${activeDataset?.instrument ?? 'chart'}-${tfMeta.shortLabel}.png`
      a.click()
    } catch {
      // Ignore
    }
  }

  const visibleDrawings = useMemo(
    () => drawings.filter((d) => d.type === 'trendline' || d.type === 'fib' || d.type === 'rect'),
    [drawings]
  )
  const displayBar =
    hoveredBar && hoveredBar.time !== barUpdate.lastBar?.time
      ? hoveredBar
      : barUpdate.lastBar ?? hoveredBar
  const isUp = displayBar ? displayBar.close >= displayBar.open : true
  const selectedDrawing = isDriver
    ? visibleDrawings.find((d) => d.id === selectedDrawingId) ?? null
    : null

  return (
    <div
      data-testid={`chart-pane-${pane}`}
      data-timeframe={timeframe}
      data-bar-count={barUpdate.barCount}
      onMouseDown={() => setDriverPane(pane)}
      className={`relative flex flex-1 min-h-0 min-w-0 flex-col bg-[#060d18] overflow-hidden ${
        isDriver ? 'ring-1 ring-inset ring-cyan-500/55' : 'ring-1 ring-inset ring-[#182b47]'
      }`}
    >
      {/* Compact Pane Header */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[#182b47] bg-[#091322] px-2.5 select-none">
        <div className="flex items-center gap-2 min-w-0">
          {/* 7-Timeframe Dropdown: M1, M5, M15, M30, H1, H4, D1 */}
          <div className="relative" ref={tfMenuRef}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setTfOpen((o) => !o)
              }}
              className="flex h-6 items-center gap-1 rounded border border-[#1d3559] bg-[#060d18] px-2 font-mono text-[11px] font-semibold text-cyan-200 hover:border-cyan-400/60 cursor-pointer whitespace-nowrap"
            >
              <span>{tfMeta.shortLabel}</span>
              <ChevronDown className="h-3 w-3 text-[#6f8ab0]" />
            </button>

            {tfOpen && (
              <div
                className="absolute left-0 top-7 z-40 flex items-center gap-1 rounded-md border border-[#223d66] bg-[#0b1628] p-1.5 shadow-2xl shadow-black/70"
                onMouseDown={(e) => e.stopPropagation()}
              >
                {TIMEFRAME_LIST.map((item) => {
                  const supported = activeDataset
                    ? canBuildTimeframeFromSource(item.id, activeDataset.sourceStepSeconds)
                    : true
                  const active = timeframe === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!supported}
                      title={supported ? item.label : `Requires source data <= ${item.shortLabel}`}
                      onClick={() => {
                        setPaneTimeframe(pane, item.id)
                        setTfOpen(false)
                      }}
                      className={`h-6 min-w-[36px] rounded px-1.5 font-mono text-[10.5px] font-medium transition-colors ${
                        active
                          ? 'bg-cyan-500 text-[#04101f] font-semibold cursor-pointer'
                          : supported
                            ? 'border border-[#1d3559] bg-[#060d18] text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200 cursor-pointer'
                            : 'border border-[#13233c] bg-[#070f1c] text-[#3a5275] cursor-not-allowed'
                      }`}
                    >
                      {item.shortLabel}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              setDriverPane(pane)
            }}
            className={`flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap cursor-pointer ${
              isDriver ? 'text-cyan-300' : 'text-[#5d7699] hover:text-[#a8c2e6]'
            }`}
          >
            <Target className="h-3 w-3" />
            <span>{isDriver ? 'Driving' : 'Set driver'}</span>
          </button>

          {barUpdate.formingTime != null && activeDataset && (
            <span className="hidden sm:inline font-mono text-[10.5px] text-amber-300/90 whitespace-nowrap">
              · Forming
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              handleFitView()
            }}
            aria-label={`Reset zoom on ${pane} chart`}
            title="Reset zoom"
            className="flex h-6 w-6 items-center justify-center rounded text-[#6f8ab0] hover:bg-[#13253f] hover:text-cyan-200 cursor-pointer"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              handleSnapshot()
            }}
            aria-label={`Save PNG snapshot of ${pane} chart`}
            title="Save PNG snapshot"
            className="flex h-6 w-6 items-center justify-center rounded text-[#6f8ab0] hover:bg-[#13253f] hover:text-cyan-200 cursor-pointer"
          >
            <Camera className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Chart Canvas Area */}
      <div
        onDoubleClick={handleCanvasDoubleClick}
        className="relative flex-1 min-h-0 w-full overflow-hidden"
      >
        <div ref={containerRef} className="absolute inset-0" />

        {/* OHLC readout */}
        {displayBar && activeDataset && (
          <div className="pointer-events-none absolute left-2.5 top-1.5 z-20 flex flex-wrap items-center gap-x-2.5 font-mono text-[11px] tabular-nums select-none">
            <span className="font-semibold text-[#e6eefb]">
              {activeDataset.instrument} · {tfMeta.shortLabel}
            </span>
            <span className="text-[#7e98bc]">
              O <span className={isUp ? 'text-emerald-400' : 'text-rose-400'}>{formatAssetPrice(displayBar.open, precision)}</span>
            </span>
            <span className="text-[#7e98bc]">
              H <span className={isUp ? 'text-emerald-400' : 'text-rose-400'}>{formatAssetPrice(displayBar.high, precision)}</span>
            </span>
            <span className="text-[#7e98bc]">
              L <span className={isUp ? 'text-emerald-400' : 'text-rose-400'}>{formatAssetPrice(displayBar.low, precision)}</span>
            </span>
            <span className="text-[#7e98bc]">
              C <span className={isUp ? 'text-emerald-400' : 'text-rose-400'}>{formatAssetPrice(displayBar.close, precision)}</span>
            </span>
          </div>
        )}

        {/* Active drawing mode hint */}
        {drawTool !== 'select' && isDriver && (
          <div className="pointer-events-none absolute bottom-8 left-2.5 z-20 rounded border border-cyan-500/35 bg-[#091322]/90 px-2 py-0.5 text-[10.5px] text-cyan-200 select-none">
            Drawing: <span className="font-semibold uppercase">{drawTool}</span> · Double-click chart or press Esc to edit
          </div>
        )}

        {/* Floating Property & Edit Bar when a drawing is selected */}
        {selectedDrawing && (
          <div className="absolute right-14 top-7 z-30 max-w-[calc(100%-4rem)]">
            <DrawingEditBar
              drawing={selectedDrawing}
              precision={precision}
              onUpdate={updateDrawing}
              onDuplicate={duplicateDrawing}
              onToggleLock={toggleDrawingLock}
              onDelete={deleteDrawing}
              onClose={() => {
                selectDrawing(null)
                if (drawTool !== 'select') setDrawTool('select')
              }}
            />
          </div>
        )}

        {/* Minimal SVG Overlay: Trendline, Fib, Rectangle + draggable SL/TP/Pending */}
        <svg
          data-overlay-tick={overlayTick}
          onPointerDown={handleOverlayPointerDown}
          onPointerMove={handleOverlayPointerMove}
          onDoubleClick={handleCanvasDoubleClick}
          className={`absolute inset-0 z-10 h-full w-full ${
            drawTool !== 'select' ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
          }`}
        >
          {visibleDrawings.map((d) => (
            <EditableDrawingItem
              key={d.id}
              drawing={d}
              selected={d.id === selectedDrawingId}
              hovered={d.id === hoveredDrawingId}
              precision={precision}
              toX={toX}
              toY={toY}
              onHoverChange={(over) => setHoveredDrawingId(over ? d.id : null)}
              onStartDrag={(e, handle) => startDrag(e, d, handle)}
            />
          ))}

          {positions.map((pos) => {
            const isLong = pos.side === 'long'
            const yEntry = toY(pos.entryPrice)
            const ySl = pos.stopLoss != null ? toY(pos.stopLoss) : null
            const yTp = pos.takeProfit != null ? toY(pos.takeProfit) : null
            const entryText = `${isLong ? 'BUY' : 'SELL'} ${pos.lots}`
            const entryW = Math.max(64, entryText.length * 6.2 + 12)
            const slText = pos.stopLoss != null ? `SL ↕ ${formatAssetPrice(pos.stopLoss, precision)}` : ''
            const tpText = pos.takeProfit != null ? `TP ↕ ${formatAssetPrice(pos.takeProfit, precision)}` : ''
            const slW = Math.max(92, slText.length * 6.1 + 12)
            const tpW = Math.max(92, tpText.length * 6.1 + 12)
            return (
              <g key={`ord-drag-${pos.id}`}>
                {yEntry != null && yEntry >= 22 && yEntry <= paneSize.h - 24 && (
                  <g className="pointer-events-none">
                    <rect
                      x={8}
                      y={yEntry - 9}
                      width={entryW}
                      height={18}
                      rx={3}
                      fill={isLong ? '#10b981' : '#f43f5e'}
                      opacity={0.92}
                    />
                    <text
                      x={8 + entryW / 2}
                      y={yEntry + 3.5}
                      textAnchor="middle"
                      fill={isLong ? '#03150e' : '#ffffff'}
                      fontSize={9.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, monospace"
                    >
                      {entryText}
                    </text>
                  </g>
                )}
                {ySl != null && ySl >= 0 && ySl <= paneSize.h && (
                  <g
                    className="pointer-events-auto cursor-ns-resize"
                    onPointerDown={(e) => startOrderDrag(e, 'pos-sl', pos.id)}
                  >
                    <line x1={0} x2={plotW} y1={ySl} y2={ySl} stroke="transparent" strokeWidth={12} />
                    <rect
                      x={Math.max(4, plotW - slW - 8)}
                      y={ySl - 9}
                      width={slW}
                      height={18}
                      rx={3}
                      fill="#f59e0b"
                      opacity={draggingOrderKey === `pos-sl:${pos.id}` ? 1 : 0.92}
                    />
                    <text
                      x={Math.max(4 + slW / 2, plotW - slW / 2 - 8)}
                      y={ySl + 3.5}
                      textAnchor="middle"
                      fill="#060d18"
                      fontSize={9.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, monospace"
                    >
                      {slText}
                    </text>
                  </g>
                )}
                {yTp != null && yTp >= 0 && yTp <= paneSize.h && (
                  <g
                    className="pointer-events-auto cursor-ns-resize"
                    onPointerDown={(e) => startOrderDrag(e, 'pos-tp', pos.id)}
                  >
                    <line x1={0} x2={plotW} y1={yTp} y2={yTp} stroke="transparent" strokeWidth={12} />
                    <rect
                      x={Math.max(4, plotW - tpW - 8)}
                      y={yTp - 9}
                      width={tpW}
                      height={18}
                      rx={3}
                      fill="#22d3ee"
                      opacity={draggingOrderKey === `pos-tp:${pos.id}` ? 1 : 0.92}
                    />
                    <text
                      x={Math.max(4 + tpW / 2, plotW - tpW / 2 - 8)}
                      y={yTp + 3.5}
                      textAnchor="middle"
                      fill="#04101f"
                      fontSize={9.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, monospace"
                    >
                      {tpText}
                    </text>
                  </g>
                )}
              </g>
            )
          })}

          {pendingOrders.map((ord) => {
            const yP = toY(ord.price)
            if (yP == null || yP < 0 || yP > paneSize.h) return null
            const isLong = ord.side === 'long'
            const ordText = `${ord.kind === 'limit' ? 'LMT' : 'STP'} ↕ ${formatAssetPrice(ord.price, precision)}`
            const ordW = Math.max(100, ordText.length * 6.1 + 12)
            return (
              <g
                key={`pnd-drag-${ord.id}`}
                className="pointer-events-auto cursor-ns-resize"
                onPointerDown={(e) => startOrderDrag(e, 'pending-price', ord.id)}
              >
                <line x1={0} x2={plotW} y1={yP} y2={yP} stroke="transparent" strokeWidth={12} />
                <rect
                  x={Math.max(4, plotW - ordW - 8)}
                  y={yP - 9}
                  width={ordW}
                  height={18}
                  rx={3}
                  fill={isLong ? '#10b981' : '#f43f5e'}
                  opacity={draggingOrderKey === `pending-price:${ord.id}` ? 1 : 0.92}
                />
                <text
                  x={Math.max(4 + ordW / 2, plotW - ordW / 2 - 8)}
                  y={yP + 3.5}
                  textAnchor="middle"
                  fill={isLong ? '#03150e' : '#ffffff'}
                  fontSize={9.5}
                  fontWeight={700}
                  fontFamily="ui-monospace, monospace"
                >
                  {ordText}
                </text>
              </g>
            )
          })}

          {/* Placement Preview */}
          {draftAnchor && draftCursor && (() => {
            const x1 = toX(draftAnchor.time)
            const y1 = toY(draftAnchor.price)
            const x2 = toX(draftCursor.time)
            const y2 = toY(draftCursor.price)
            if (x1 == null || y1 == null || x2 == null || y2 == null) return null
            if (drawTool === 'rect') {
              return (
                <rect
                  x={Math.min(x1, x2)}
                  y={Math.min(y1, y2)}
                  width={Math.max(2, Math.abs(x2 - x1))}
                  height={Math.max(2, Math.abs(y2 - y1))}
                  fill="rgba(6, 182, 212, 0.14)"
                  stroke="#22d3ee"
                  strokeWidth={1}
                  strokeDasharray="4 3"
                />
              )
            }
            return (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#22d3ee"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            )
          })()}
        </svg>

        {/* Empty State */}
        {!activeDataset && pane === 'left' && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#060d18]/90 p-6 text-center">
            <div className="text-[14px] font-semibold text-[#edf4ff]">
              No historical dataset loaded
            </div>
            <p className="max-w-xs text-[12px] text-[#7e98bc]">
              Import a local CSV candle file to start offline multi-timeframe replay.
            </p>
            <button
              type="button"
              onClick={() => setActiveModal('import')}
              className="flex h-8 items-center gap-1.5 rounded bg-cyan-500 px-3.5 text-[12px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Import CSV File
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function strokeDashForStyle(lineStyle: number | undefined, fallback?: string): string | undefined {
  if (lineStyle === 2) return '6 4'
  if (lineStyle === 1) return '2 3'
  if (lineStyle === 0) return undefined
  return fallback
}

function EditableDrawingItem({
  drawing,
  selected,
  hovered,
  precision,
  toX,
  toY,
  onHoverChange,
  onStartDrag
}: {
  drawing: Drawing
  selected: boolean
  hovered: boolean
  precision: number
  toX: (t: number) => number | null
  toY: (p: number) => number | null
  onHoverChange: (over: boolean) => void
  onStartDrag: (e: React.PointerEvent, handle: DragState['handle']) => void
}) {
  const locked = Boolean(drawing.locked)
  const active = selected || hovered
  const baseColor = drawing.style?.color ?? '#22d3ee'
  const stroke = selected ? '#67e8f9' : baseColor
  const baseWidth = drawing.style?.lineWidth ?? 1.5
  const strokeWidth = selected ? Math.max(baseWidth, 2) : hovered ? baseWidth + 0.5 : baseWidth
  const dash = strokeDashForStyle(drawing.style?.lineStyle)
  const handleFill = locked ? '#f59e0b' : '#67e8f9'
  const moveCursor = locked ? 'cursor-pointer' : 'cursor-move'
  const grabCursor = locked ? 'cursor-pointer' : 'cursor-grab'

  const hoverProps = {
    onPointerEnter: () => onHoverChange(true),
    onPointerLeave: () => onHoverChange(false)
  }

  if (drawing.type === 'trendline') {
    const x1 = toX(drawing.t1)
    const y1 = toY(drawing.p1)
    const x2 = toX(drawing.t2)
    const y2 = toY(drawing.p2)
    if (x1 == null || y1 == null || x2 == null || y2 == null) return null
    return (
      <g {...hoverProps}>
        <line
          className={`pointer-events-auto ${moveCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'body')}
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke="transparent"
          strokeWidth={14}
        />
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
        />
        <circle
          cx={x1}
          cy={y1}
          r={active ? 5.5 : 3}
          fill={handleFill}
          stroke="#060d18"
          strokeWidth={1}
          className={`pointer-events-auto ${grabCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'p1')}
        />
        <circle
          cx={x2}
          cy={y2}
          r={active ? 5.5 : 3}
          fill={handleFill}
          stroke="#060d18"
          strokeWidth={1}
          className={`pointer-events-auto ${grabCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'p2')}
        />
      </g>
    )
  }

  if (drawing.type === 'rect') {
    const x1 = toX(drawing.t1)
    const y1 = toY(drawing.p1)
    const x2 = toX(drawing.t2)
    const y2 = toY(drawing.p2)
    if (x1 == null || y1 == null || x2 == null || y2 == null) return null
    return (
      <g {...hoverProps}>
        <rect
          className={`pointer-events-auto ${moveCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'body')}
          x={Math.min(x1, x2)}
          y={Math.min(y1, y2)}
          width={Math.max(4, Math.abs(x2 - x1))}
          height={Math.max(4, Math.abs(y2 - y1))}
          fill={drawing.style?.fillColor ?? 'rgba(6, 182, 212, 0.14)'}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
        />
        {active && (
          <>
            <circle cx={x1} cy={y1} r={5} fill={handleFill} stroke="#060d18" strokeWidth={1} className={`pointer-events-auto ${locked ? 'cursor-pointer' : 'cursor-nwse-resize'}`} onPointerDown={(e) => onStartDrag(e, 'nw')} />
            <circle cx={x2} cy={y1} r={5} fill={handleFill} stroke="#060d18" strokeWidth={1} className={`pointer-events-auto ${locked ? 'cursor-pointer' : 'cursor-nesw-resize'}`} onPointerDown={(e) => onStartDrag(e, 'ne')} />
            <circle cx={x1} cy={y2} r={5} fill={handleFill} stroke="#060d18" strokeWidth={1} className={`pointer-events-auto ${locked ? 'cursor-pointer' : 'cursor-nesw-resize'}`} onPointerDown={(e) => onStartDrag(e, 'sw')} />
            <circle cx={x2} cy={y2} r={5} fill={handleFill} stroke="#060d18" strokeWidth={1} className={`pointer-events-auto ${locked ? 'cursor-pointer' : 'cursor-nwse-resize'}`} onPointerDown={(e) => onStartDrag(e, 'se')} />
          </>
        )}
      </g>
    )
  }

  if (drawing.type === 'fib') {
    const x1 = toX(drawing.t1)
    const x2 = toX(drawing.t2)
    const y1 = toY(drawing.p1)
    const y2 = toY(drawing.p2)
    if (x1 == null || x2 == null || y1 == null || y2 == null) return null
    const left = Math.min(x1, x2)
    const right = Math.max(x1, x2, left + 70)
    const diff = drawing.p2 - drawing.p1
    const levels = drawing.levels && drawing.levels.length > 0 ? drawing.levels : DEFAULT_FIB_LEVELS
    const ys = levels
      .map((l) => toY(drawing.p2 - diff * l.ratio))
      .filter((v): v is number => v != null)
    const minY = ys.length ? Math.min(...ys) : Math.min(y1, y2)
    const maxY = ys.length ? Math.max(...ys) : Math.max(y1, y2)

    return (
      <g {...hoverProps}>
        <rect
          x={left}
          y={minY - 6}
          width={right - left}
          height={Math.max(16, maxY - minY + 12)}
          fill={active ? 'rgba(34, 211, 238, 0.04)' : 'transparent'}
          className={`pointer-events-auto ${moveCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'body')}
        />
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={stroke}
          strokeWidth={0.9}
          strokeDasharray="3 3"
          opacity={active ? 0.85 : 0.45}
        />
        {levels.map((lvlObj) => {
          const lvl = lvlObj.ratio
          const price = drawing.p2 - diff * lvl
          const y = toY(price)
          if (y == null) return null
          const isKey = lvl === 0.618 || lvl === 0.5 || lvl === 0.705
          return (
            <g
              key={lvl}
              className={`pointer-events-auto ${moveCursor}`}
              onPointerDown={(e) => onStartDrag(e, 'body')}
            >
              <line x1={left} x2={right} y1={y} y2={y} stroke="transparent" strokeWidth={10} />
              <line
                x1={left}
                x2={right}
                y1={y}
                y2={y}
                stroke={lvlObj.color ?? (isKey ? stroke : baseColor)}
                strokeOpacity={isKey || lvl === 0 || lvl === 1 ? 0.95 : 0.6}
                strokeWidth={isKey || lvl === 0 || lvl === 1 ? Math.max(baseWidth, 1.25) : 0.95}
                strokeDasharray={lvl === 0 || lvl === 1 ? undefined : dash ?? '4 3'}
              />
              <text
                x={left + 4}
                y={y - 3}
                fill={isKey ? '#67e8f9' : '#9ab2d4'}
                fontSize={9.5}
                fontFamily="ui-monospace, monospace"
              >
                {lvl} ({formatAssetPrice(price, precision)})
              </text>
            </g>
          )
        })}
        <circle
          cx={x1}
          cy={y1}
          r={active ? 5.5 : 3.5}
          fill={handleFill}
          stroke="#060d18"
          strokeWidth={1}
          className={`pointer-events-auto ${grabCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'p1')}
        />
        <circle
          cx={x2}
          cy={y2}
          r={active ? 5.5 : 3.5}
          fill={handleFill}
          stroke="#060d18"
          strokeWidth={1}
          className={`pointer-events-auto ${grabCursor}`}
          onPointerDown={(e) => onStartDrag(e, 'p2')}
        />
      </g>
    )
  }

  return null
}
