import {
  Copy,
  Eraser,
  Lock,
  MousePointer2,
  Sliders,
  Square,
  Trash2,
  TrendingUp,
  Unlock
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { DrawTool } from '@/src/lib/chart/drawingGeometry'
import { useTerminalStore } from '@/src/store/useTerminalStore'

const TOOLS: Array<{ id: DrawTool; label: string; icon: typeof MousePointer2 }> = [
  { id: 'select', label: 'Select / Move (V · Esc)', icon: MousePointer2 },
  { id: 'trendline', label: 'Trendline (double-click chart to stop)', icon: TrendingUp },
  { id: 'fib', label: 'Fibonacci Retracement', icon: Sliders },
  { id: 'rect', label: 'Rectangle / Zone', icon: Square }
]

export function DrawingToolbar() {
  const {
    drawTool,
    drawings,
    selectedDrawingId,
    setDrawTool,
    duplicateDrawing,
    toggleDrawingLock,
    deleteDrawing,
    clearDrawings
  } = useTerminalStore(
    useShallow((s) => ({
      drawTool: s.drawTool,
      drawings: s.drawings,
      selectedDrawingId: s.selectedDrawingId,
      setDrawTool: s.setDrawTool,
      duplicateDrawing: s.duplicateDrawing,
      toggleDrawingLock: s.toggleDrawingLock,
      deleteDrawing: s.deleteDrawing,
      clearDrawings: s.clearDrawings
    }))
  )

  const selected = selectedDrawingId
    ? drawings.find((d) => d.id === selectedDrawingId) ?? null
    : null
  const unlockedCount = drawings.filter((d) => !d.locked).length

  return (
    <aside className="flex w-10 shrink-0 flex-col items-center justify-between border-r border-[#182b47] bg-[#08111f] py-2 select-none">
      <div className="flex flex-col items-center gap-1">
        {TOOLS.map((tool) => {
          const Icon = tool.icon
          const active = drawTool === tool.id
          return (
            <button
              key={tool.id}
              type="button"
              aria-label={tool.label}
              title={tool.label}
              onClick={() => setDrawTool(tool.id)}
              className={`flex h-7 w-7 items-center justify-center rounded transition-colors cursor-pointer ${
                active
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/45'
                  : 'text-[#6f8ab0] border border-transparent hover:bg-[#101f36] hover:text-[#e6eefb]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          )
        })}
      </div>

      <div className="flex flex-col items-center gap-1 border-t border-[#182b47] pt-2">
        <button
          type="button"
          disabled={!selected}
          aria-label="Duplicate selected drawing"
          title="Duplicate selected drawing (Ctrl+D)"
          onClick={() => {
            if (selected) duplicateDrawing(selected.id)
          }}
          className="flex h-7 w-7 items-center justify-center rounded text-[#6f8ab0] hover:bg-[#101f36] hover:text-cyan-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!selected}
          aria-label={selected?.locked ? 'Unlock selected drawing' : 'Lock selected drawing'}
          title={selected?.locked ? 'Unlock selected drawing' : 'Lock selected drawing'}
          onClick={() => {
            if (selected) toggleDrawingLock(selected.id)
          }}
          className={`flex h-7 w-7 items-center justify-center rounded disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
            selected?.locked
              ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
              : 'text-[#6f8ab0] hover:bg-[#101f36] hover:text-[#e6eefb]'
          }`}
        >
          {selected?.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          disabled={!selected || !!selected.locked}
          aria-label={selected?.locked ? 'Unlock drawing to delete' : 'Delete selected drawing'}
          title={selected?.locked ? 'Unlock drawing to delete' : 'Delete selected drawing (Del)'}
          onClick={() => {
            if (selected && !selected.locked) deleteDrawing(selected.id)
          }}
          className="flex h-7 w-7 items-center justify-center rounded text-[#6f8ab0] hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={unlockedCount === 0}
          aria-label="Clear unlocked drawings"
          title="Clear unlocked drawings"
          onClick={clearDrawings}
          className="flex h-7 w-7 items-center justify-center rounded text-[#6f8ab0] hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
        >
          <Eraser className="h-3.5 w-3.5" />
        </button>
      </div>
    </aside>
  )
}
