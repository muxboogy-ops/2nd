import { useEffect, useState } from 'react'
import {
  ArrowLeftRight,
  Copy,
  Lock,
  Plus,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X
} from 'lucide-react'
import {
  DEFAULT_FIB_LEVELS,
  FIB_PRESET_RATIOS,
  flipFibDrawing,
  type Drawing,
  type DrawingLineStyle,
  type FibDrawing,
  type FibLevelConfig,
  type HLineDrawing,
  type PositionDrawing,
  type TextDrawing
} from '@/src/lib/chart/drawingGeometry'

const COLOR_SWATCHES = ['#22d3ee', '#10b981', '#f43f5e', '#f59e0b', '#e2e8f0', '#a78bfa']
const WIDTH_OPTIONS = [1, 1.5, 2, 3]
const FONT_SIZES = [11, 13, 16]

function drawingLabel(d: Drawing): string {
  switch (d.type) {
    case 'hline':
      return 'H-Line'
    case 'trendline':
      return 'Trend'
    case 'ray':
      return 'Ray'
    case 'arrow':
      return 'Arrow'
    case 'fib':
      return 'Fib'
    case 'rect':
      return 'Zone'
    case 'text':
      return 'Text'
    case 'long':
      return 'Long'
    case 'short':
      return 'Short'
    default:
      return 'Draw'
  }
}

function lineStyleLabel(s: DrawingLineStyle): string {
  if (s === 2) return 'Dashed'
  if (s === 1) return 'Dotted'
  return 'Solid'
}

function nextLineStyle(s: DrawingLineStyle): DrawingLineStyle {
  if (s === 0) return 2
  if (s === 2) return 1
  return 0
}

function PriceField({
  label,
  value,
  precision,
  disabled,
  onCommit
}: {
  label: string
  value: number
  precision: number
  disabled?: boolean
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState(value.toFixed(precision))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) {
      setDraft(value.toFixed(precision))
    }
  }, [value, precision, focused])

  const commit = (raw: string) => {
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      onCommit(n)
    } else {
      setDraft(value.toFixed(precision))
    }
  }

  return (
    <label className="flex items-center gap-1">
      <span className="text-[10px] font-medium text-[#7e98bc]">{label}</span>
      <input
        type="number"
        step="any"
        disabled={disabled}
        value={draft}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          commit(draft)
        }}
        onChange={(e) => {
          setDraft(e.target.value)
          const n = Number(e.target.value)
          if (Number.isFinite(n) && n > 0) onCommit(n)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit(draft)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        className="h-6 w-[62px] rounded border border-[#1d3559] bg-[#060d18] px-1 font-mono text-[10.5px] tabular-nums text-[#e6eefb] focus:border-cyan-400 focus:outline-none disabled:opacity-45"
      />
    </label>
  )
}

export function DrawingEditBar({
  drawing,
  precision,
  onUpdate,
  onDuplicate,
  onToggleLock,
  onDelete,
  onSendToTicket,
  onClose
}: {
  drawing: Drawing
  precision: number
  onUpdate: (id: string, patch: Partial<Drawing>) => void
  onDuplicate: (id: string) => void
  onToggleLock: (id: string) => void
  onDelete: (id: string) => void
  onSendToTicket?: (drawing: PositionDrawing) => void
  onClose?: () => void
}) {
  const [fibMenuOpen, setFibMenuOpen] = useState(false)
  const [customRatio, setCustomRatio] = useState('')
  const [textDraft, setTextDraft] = useState(drawing.type === 'text' ? drawing.text : '')

  useEffect(() => {
    setFibMenuOpen(false)
    if (drawing.type === 'text') setTextDraft(drawing.text)
  }, [drawing.id, drawing.type, drawing.type === 'text' ? drawing.text : ''])

  const locked = Boolean(drawing.locked)
  const curColor = drawing.style?.color ?? '#22d3ee'
  const curStyle: DrawingLineStyle = drawing.style?.lineStyle ?? 0
  const curWidth = drawing.style?.lineWidth ?? 1.5
  const curFontSize = drawing.style?.fontSize ?? 13

  const updateStyle = (patch: Partial<NonNullable<Drawing['style']>>) => {
    if (locked) return
    onUpdate(drawing.id, {
      style: {
        color: curColor,
        lineWidth: curWidth,
        lineStyle: curStyle,
        fillColor: drawing.style?.fillColor,
        fontSize: drawing.style?.fontSize,
        ...patch
      }
    })
  }

  const activeFibLevels: FibLevelConfig[] =
    drawing.type === 'fib'
      ? drawing.levels && drawing.levels.length > 0
        ? drawing.levels
        : [...DEFAULT_FIB_LEVELS]
      : []

  const hasFibRatio = (ratio: number) =>
    activeFibLevels.some((l) => Math.abs(l.ratio - ratio) < 1e-6)

  const toggleFibRatio = (ratio: number) => {
    if (drawing.type !== 'fib' || locked) return
    let next: FibLevelConfig[]
    if (hasFibRatio(ratio)) {
      if (activeFibLevels.length <= 1) return
      next = activeFibLevels.filter((l) => Math.abs(l.ratio - ratio) >= 1e-6)
    } else {
      next = [...activeFibLevels, { ratio }].sort((a, b) => a.ratio - b.ratio)
    }
    onUpdate(drawing.id, { levels: next } as Partial<FibDrawing>)
  }

  const addCustomFibRatio = () => {
    if (drawing.type !== 'fib' || locked) return
    const n = Number(customRatio)
    if (!Number.isFinite(n) || n < -5 || n > 10) return
    const rounded = Math.round(n * 10000) / 10000
    if (!hasFibRatio(rounded)) {
      const next = [...activeFibLevels, { ratio: rounded }].sort((a, b) => a.ratio - b.ratio)
      onUpdate(drawing.id, { levels: next } as Partial<FibDrawing>)
    }
    setCustomRatio('')
  }

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="relative"
    >
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#24406b] bg-[#0b1628]/95 px-1.5 py-1 shadow-xl shadow-black/60 backdrop-blur-sm">
        <span className="text-[10.5px] font-semibold text-cyan-300 pr-1 border-r border-[#182b47]">
          {drawingLabel(drawing)}
          {locked ? ' · Locked' : ''}
        </span>

        {/* Color swatches */}
        <div className={`flex items-center gap-1 ${locked ? 'opacity-45 pointer-events-none' : ''}`}>
          {COLOR_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              title={`Color ${c}`}
              onClick={() =>
                updateStyle({
                  color: c,
                  ...(drawing.type === 'rect' ? { fillColor: `${c}26` } : {})
                })
              }
              className={`h-3.5 w-3.5 rounded-sm cursor-pointer transition-transform hover:scale-110 ${
                curColor === c ? 'ring-1 ring-white ring-offset-1 ring-offset-[#0b1628]' : ''
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>

        {/* Style & Width (hidden for text labels) */}
        {drawing.type !== 'text' && (
          <>
            <button
              type="button"
              disabled={locked}
              title="Cycle line style (Solid / Dashed / Dotted)"
              onClick={() => updateStyle({ lineStyle: nextLineStyle(curStyle) })}
              className="h-6 rounded border border-[#1d3559] px-1.5 font-mono text-[10px] text-[#c9d9f0] hover:border-cyan-400/50 disabled:opacity-45 cursor-pointer"
            >
              {lineStyleLabel(curStyle)}
            </button>
            <button
              type="button"
              disabled={locked}
              title="Cycle stroke width"
              onClick={() => {
                const idx = WIDTH_OPTIONS.indexOf(curWidth)
                const next = WIDTH_OPTIONS[(idx + 1) % WIDTH_OPTIONS.length]
                updateStyle({ lineWidth: next })
              }}
              className="h-6 rounded border border-[#1d3559] px-1.5 font-mono text-[10px] tabular-nums text-[#c9d9f0] hover:border-cyan-400/50 disabled:opacity-45 cursor-pointer"
            >
              {curWidth}px
            </button>
          </>
        )}

        {/* Exact Price Inputs */}
        {drawing.type === 'hline' && (
          <PriceField
            label="Price"
            value={drawing.price}
            precision={precision}
            disabled={locked}
            onCommit={(price) => onUpdate(drawing.id, { price } as Partial<HLineDrawing>)}
          />
        )}

        {(drawing.type === 'trendline' ||
          drawing.type === 'ray' ||
          drawing.type === 'arrow' ||
          drawing.type === 'rect' ||
          drawing.type === 'fib') && (
          <div className="flex items-center gap-1.5 border-l border-[#182b47] pl-1.5">
            <PriceField
              label={drawing.type === 'fib' ? '1.0' : 'P1'}
              value={drawing.p1}
              precision={precision}
              disabled={locked}
              onCommit={(p1) => onUpdate(drawing.id, { p1 })}
            />
            <PriceField
              label={drawing.type === 'fib' ? '0.0' : 'P2'}
              value={drawing.p2}
              precision={precision}
              disabled={locked}
              onCommit={(p2) => onUpdate(drawing.id, { p2 })}
            />
          </div>
        )}

        {(drawing.type === 'long' || drawing.type === 'short') && (
          <div className="flex items-center gap-1.5 border-l border-[#182b47] pl-1.5">
            <PriceField
              label="Entry"
              value={drawing.entry}
              precision={precision}
              disabled={locked}
              onCommit={(entry) => onUpdate(drawing.id, { entry } as Partial<PositionDrawing>)}
            />
            {drawing.stop != null && (
              <PriceField
                label="SL"
                value={drawing.stop}
                precision={precision}
                disabled={locked}
                onCommit={(stop) => onUpdate(drawing.id, { stop } as Partial<PositionDrawing>)}
              />
            )}
            {drawing.target != null && (
              <PriceField
                label="TP"
                value={drawing.target}
                precision={precision}
                disabled={locked}
                onCommit={(target) => onUpdate(drawing.id, { target } as Partial<PositionDrawing>)}
              />
            )}
            {onSendToTicket && (
              <button
                type="button"
                title="Load Entry, SL, and TP into Risk & Trade Ticket"
                onClick={() => onSendToTicket(drawing)}
                className="flex h-6 items-center gap-1 rounded bg-cyan-500 px-2 text-[10.5px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer whitespace-nowrap"
              >
                <Send className="h-3 w-3" />
                <span>To Ticket</span>
              </button>
            )}
          </div>
        )}

        {/* Text Label Controls */}
        {drawing.type === 'text' && (
          <div className="flex items-center gap-1.5 border-l border-[#182b47] pl-1.5">
            <input
              type="text"
              disabled={locked}
              value={textDraft}
              placeholder="Label text..."
              onChange={(e) => {
                setTextDraft(e.target.value)
                onUpdate(drawing.id, { text: e.target.value } as Partial<TextDrawing>)
              }}
              className="h-6 w-36 rounded border border-[#1d3559] bg-[#060d18] px-2 text-[11px] text-[#e6eefb] focus:border-cyan-400 focus:outline-none disabled:opacity-45"
            />
            <button
              type="button"
              disabled={locked}
              title="Cycle text size"
              onClick={() => {
                const idx = FONT_SIZES.indexOf(curFontSize)
                const next = FONT_SIZES[(idx + 1) % FONT_SIZES.length]
                updateStyle({ fontSize: next })
              }}
              className="h-6 rounded border border-[#1d3559] px-1.5 font-mono text-[10px] text-[#c9d9f0] hover:border-cyan-400/50 disabled:opacity-45 cursor-pointer"
            >
              {curFontSize}px
            </button>
          </div>
        )}

        {/* Fib Flip + Custom Levels */}
        {drawing.type === 'fib' && (
          <div className="flex items-center gap-1 border-l border-[#182b47] pl-1.5">
            <button
              type="button"
              disabled={locked}
              title="Flip Fibonacci direction (swap 0 and 1)"
              onClick={() => {
                const flipped = flipFibDrawing(drawing)
                onUpdate(drawing.id, { p1: flipped.p1, p2: flipped.p2 } as Partial<FibDrawing>)
              }}
              className="flex h-6 items-center gap-1 rounded border border-[#1d3559] px-1.5 text-[10.5px] font-medium text-cyan-200 hover:border-cyan-400/60 disabled:opacity-45 cursor-pointer"
            >
              <ArrowLeftRight className="h-3 w-3" />
              <span>Flip</span>
            </button>
            <button
              type="button"
              disabled={locked}
              title="Customize Fibonacci ratios"
              onClick={() => setFibMenuOpen((o) => !o)}
              className={`flex h-6 items-center gap-1 rounded border px-1.5 text-[10.5px] font-medium cursor-pointer disabled:opacity-45 ${
                fibMenuOpen
                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                  : 'border-[#1d3559] text-[#c9d9f0] hover:border-cyan-400/50'
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>Levels</span>
            </button>
          </div>
        )}

        {/* Duplicate / Lock / Delete */}
        <div className="flex items-center gap-0.5 border-l border-[#182b47] pl-1">
          <button
            type="button"
            onClick={() => onDuplicate(drawing.id)}
            title="Duplicate drawing (Ctrl+D)"
            className="flex h-6 w-6 items-center justify-center rounded text-[#9ab2d4] hover:bg-[#13253f] hover:text-cyan-300 cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onToggleLock(drawing.id)}
            title={locked ? 'Unlock drawing' : 'Lock drawing'}
            className={`flex h-6 w-6 items-center justify-center rounded cursor-pointer ${
              locked
                ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                : 'text-[#9ab2d4] hover:bg-[#13253f] hover:text-[#e6eefb]'
            }`}
          >
            {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => onDelete(drawing.id)}
            title={locked ? 'Unlock drawing to delete' : 'Delete drawing (Del)'}
            className="flex h-6 w-6 items-center justify-center rounded text-[#9ab2d4] hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Done / close toolbar (Esc or click chart)"
              aria-label="Close drawing toolbar"
              className="ml-0.5 flex h-6 w-6 items-center justify-center rounded border border-[#1d3559] bg-[#060d18] text-[#c9d9f0] hover:border-cyan-400/60 hover:bg-[#13253f] hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Fib Levels Customizer Popover */}
      {drawing.type === 'fib' && fibMenuOpen && (
        <div className="mt-1.5 w-72 rounded-md border border-[#24406b] bg-[#0b1628] p-2.5 shadow-2xl shadow-black/75">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#e6eefb]">Fibonacci Levels</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Reset to default ratios"
                onClick={() =>
                  onUpdate(drawing.id, { levels: [...DEFAULT_FIB_LEVELS] } as Partial<FibDrawing>)
                }
                className="flex h-5 items-center gap-1 rounded px-1.5 text-[10px] text-[#8ea5c7] hover:bg-[#13253f] hover:text-cyan-200 cursor-pointer"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                Reset
              </button>
              <button
                type="button"
                onClick={() => setFibMenuOpen(false)}
                className="rounded p-0.5 text-[#7e98bc] hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1 mb-2">
            {FIB_PRESET_RATIOS.map((r) => {
              const active = hasFibRatio(r)
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => toggleFibRatio(r)}
                  className={`h-6 rounded border font-mono text-[10.5px] tabular-nums cursor-pointer transition-colors ${
                    active
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                      : 'border-[#1d3559] bg-[#060d18] text-[#7e98bc] hover:border-[#2e5285]'
                  }`}
                >
                  {r}
                </button>
              )
            })}
          </div>

          {/* Active custom ratios not in presets */}
          {activeFibLevels.some((l) => !FIB_PRESET_RATIOS.some((p) => Math.abs(p - l.ratio) < 1e-6)) && (
            <div className="mb-2 flex flex-wrap gap-1 border-t border-[#182b47] pt-2">
              {activeFibLevels
                .filter((l) => !FIB_PRESET_RATIOS.some((p) => Math.abs(p - l.ratio) < 1e-6))
                .map((l) => (
                  <button
                    key={l.ratio}
                    type="button"
                    onClick={() => toggleFibRatio(l.ratio)}
                    title="Click to remove ratio"
                    className="flex h-5 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 font-mono text-[10px] text-cyan-200 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
                  >
                    {l.ratio}
                    <X className="h-2.5 w-2.5" />
                  </button>
                ))}
            </div>
          )}

          <div className="flex items-center gap-1.5 border-t border-[#182b47] pt-2">
            <input
              type="number"
              step="any"
              placeholder="Custom ratio e.g. 1.414"
              value={customRatio}
              onChange={(e) => setCustomRatio(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addCustomFibRatio()
                }
              }}
              className="h-6 flex-1 rounded border border-[#1d3559] bg-[#060d18] px-2 font-mono text-[10.5px] text-[#e6eefb] focus:border-cyan-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={addCustomFibRatio}
              className="flex h-6 items-center gap-0.5 rounded bg-cyan-500 px-2 text-[10.5px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
