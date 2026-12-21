import { useEffect, useMemo } from 'react'
import {
  CalendarClock,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { formatSessionCandleTime } from '@/src/lib/chartTimezone'
import { findIndexAtOrBefore } from '@/src/shared/candleUtils'
import { getTimeframe, timeframeBucketStart } from '@/src/shared/timeframes'
import {
  REPLAY_SPEEDS,
  getFullSeriesForTimeframe,
  useTerminalStore
} from '@/src/store/useTerminalStore'

export function ReplayBar() {
  const {
    activeDataset,
    sourceCandles,
    isPlaying,
    speed,
    driverPane,
    leftTimeframe,
    rightTimeframe,
    replayHorizonSec,
    timezone,
    togglePlay,
    pause,
    setSpeed,
    stepForward,
    stepBackward,
    restartReplay,
    setActiveModal
  } = useTerminalStore(
    useShallow((s) => ({
      activeDataset: s.activeDataset,
      sourceCandles: s.sourceCandles,
      isPlaying: s.isPlaying,
      speed: s.speed,
      driverPane: s.driverPane,
      leftTimeframe: s.leftTimeframe,
      rightTimeframe: s.rightTimeframe,
      replayHorizonSec: s.replayHorizonSec,
      timezone: s.timezone,
      togglePlay: s.togglePlay,
      pause: s.pause,
      setSpeed: s.setSpeed,
      stepForward: s.stepForward,
      stepBackward: s.stepBackward,
      restartReplay: s.restartReplay,
      setActiveModal: s.setActiveModal
    }))
  )

  const activeDatasetId = activeDataset?.id ?? null

  useEffect(() => {
    if (!isPlaying || !activeDatasetId) return
    let cancelled = false
    let rafId: number | null = null
    let lastFrameMs = performance.now()
    let accumulatorMs = 0
    // Smooth fixed-cadence playback intervals (vsync-aligned via rAF accumulator)
    const intervalMs = Math.max(60, Math.round(650 / speed))

    const frame = (nowMs: number) => {
      if (cancelled) return
      const store = useTerminalStore.getState()
      if (!store.isPlaying || store.activeDataset?.id !== activeDatasetId) return

      // Clamp delta so background tab pauses never cause a giant burst of candles
      const dt = Math.min(100, Math.max(0, nowMs - lastFrameMs))
      lastFrameMs = nowMs
      accumulatorMs += dt

      if (accumulatorMs >= intervalMs) {
        // Advance exactly 1 bar per frame max so charts always animate visibly and smoothly
        accumulatorMs = accumulatorMs % intervalMs
        store.stepForward()
      }

      if (useTerminalStore.getState().isPlaying) {
        rafId = window.requestAnimationFrame(frame)
      } else {
        rafId = null
      }
    }

    rafId = window.requestAnimationFrame(frame)
    return () => {
      cancelled = true
      if (rafId != null) window.cancelAnimationFrame(rafId)
    }
  }, [isPlaying, speed, activeDatasetId])

  const driverTf = driverPane === 'left' ? leftTimeframe : rightTimeframe
  const driverMeta = getTimeframe(driverTf)
  const driverSeries = useMemo(
    () =>
      getFullSeriesForTimeframe({
        activeDataset,
        sourceCandles,
        tfId: driverTf
      }),
    [activeDataset, sourceCandles, driverTf]
  )

  const currentIdx = useMemo(() => {
    if (!activeDataset || replayHorizonSec == null || !driverSeries.length) return 0
    return Math.max(
      0,
      findIndexAtOrBefore(driverSeries, timeframeBucketStart(replayHorizonSec, driverTf))
    )
  }, [activeDataset, replayHorizonSec, driverSeries, driverTf])

  const total = driverSeries.length
  const progressPct = total > 0 ? Math.min(100, Math.max(0, ((currentIdx + 1) / total) * 100)) : 0

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-[#182b47] bg-[#0b1628] px-3 select-none">
      {/* Left: Driver timeframe & current replay timestamp */}
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="font-mono text-[11px] font-semibold text-cyan-300 whitespace-nowrap shrink-0">
          {driverMeta.shortLabel}
        </span>
        <span className="h-3.5 w-px bg-[#182b47] shrink-0" />
        <span className="font-mono text-[11px] tabular-nums text-[#d6e4f7] whitespace-nowrap truncate">
          {activeDataset && replayHorizonSec != null
            ? formatSessionCandleTime(replayHorizonSec, timezone, {
                seconds: false,
                offset: true
              })
            : 'Import CSV to replay'}
        </span>
      </div>

      {/* Center: Playback controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={stepBackward}
          disabled={!activeDataset || currentIdx <= 0}
          aria-label="Step backward 1 candle"
          title="Step backward 1 candle (Left Arrow)"
          className="flex h-7 w-7 items-center justify-center rounded border border-[#1d3559] bg-[#0f1f37] text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <SkipBack className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={togglePlay}
          disabled={!activeDataset || total === 0}
          title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          className="flex h-7 items-center gap-1.5 rounded bg-cyan-500 px-3 text-[11.5px] font-semibold text-[#04101f] hover:bg-cyan-400 transition-colors disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          <span>{isPlaying ? 'Pause' : 'Play'}</span>
        </button>

        <button
          type="button"
          onClick={stepForward}
          disabled={!activeDataset || currentIdx >= total - 1}
          aria-label="Step forward 1 candle"
          title="Step forward 1 candle (Right Arrow)"
          className="flex h-7 w-7 items-center justify-center rounded border border-[#1d3559] bg-[#0f1f37] text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <SkipForward className="h-3.5 w-3.5" />
        </button>

        <div className="mx-0.5 h-4 w-px bg-[#182b47]" />

        <div className="flex items-center rounded border border-[#182b47] bg-[#060d18] p-0.5">
          {REPLAY_SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSpeed(s)}
              className={`h-5 rounded px-1.5 font-mono text-[10.5px] font-medium transition-colors cursor-pointer ${
                speed === s
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-[#6f8ab0] hover:text-[#d6e4f7]'
              }`}
            >
              {s}x
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={!activeDataset}
          onClick={() => {
            pause()
            setActiveModal('jump')
          }}
          title="Select historical starting date"
          className="hidden sm:flex h-7 items-center gap-1 rounded border border-[#1d3559] bg-[#0f1f37] px-2 text-[11px] font-medium text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-35 cursor-pointer"
        >
          <CalendarClock className="h-3.5 w-3.5 text-cyan-300" />
          <span>Start Date</span>
        </button>

        <button
          type="button"
          onClick={restartReplay}
          disabled={!activeDataset}
          aria-label="Restart replay"
          title="Restart replay"
          className="flex h-7 w-7 items-center justify-center rounded border border-[#1d3559] bg-[#0f1f37] text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-35 cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right: Progress bar */}
      <div className="hidden md:flex items-center gap-2 w-44 shrink-0">
        <div className="h-1.5 flex-1 rounded-full bg-[#152845] overflow-hidden">
          <div
            className="h-full bg-cyan-400 origin-left"
            style={{ transform: `scaleX(${progressPct / 100})` }}
          />
        </div>
        <span className="font-mono text-[10.5px] tabular-nums text-[#7e98bc] whitespace-nowrap">
          {total > 0 ? `${currentIdx + 1}/${total}` : '0/0'}
        </span>
      </div>
    </div>
  )
}
