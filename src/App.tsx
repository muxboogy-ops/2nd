import { useEffect, useRef, type PointerEvent } from 'react'
import { TopBar } from '@/src/components/TopBar'
import { DrawingToolbar } from '@/src/components/DrawingToolbar'
import { ChartPane } from '@/src/components/ChartPane'
import { ReplayBar } from '@/src/components/ReplayBar'
import { OrderTicket } from '@/src/components/OrderTicket'
import { TradePanel } from '@/src/components/TradePanel'
import { Modals } from '@/src/components/Modals'
import { OfflineIndicator } from '@/src/components/PWAInstallButton'
import { useShallow } from 'zustand/react/shallow'
import { useTerminalStore } from '@/src/store/useTerminalStore'

export default function App() {
  const {
    layout,
    splitPercent,
    bottomPanelOpen,
    orderTicketOpen,
    init,
    setSplitPercent,
    setBottomPanelHeight
  } = useTerminalStore(
    useShallow((s) => ({
      layout: s.layout,
      splitPercent: s.splitPercent,
      bottomPanelOpen: s.bottomPanelOpen,
      orderTicketOpen: s.orderTicketOpen,
      init: s.init,
      setSplitPercent: s.setSplitPercent,
      setBottomPanelHeight: s.setBottomPanelHeight
    }))
  )

  const workspaceRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const dragRef = useRef<'split' | 'panel' | null>(null)

  useEffect(() => {
    void init()
  }, [init])

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)

      const s = useTerminalStore.getState()
      if (e.key === 'Escape') {
        if (s.activeModal) s.setActiveModal(null)
        else {
          s.setDrawTool('select')
          s.selectDrawing(null)
        }
        return
      }
      if (inInput || s.activeModal) return

      if (e.code === 'Space') {
        e.preventDefault()
        s.togglePlay()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        s.stepForward()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        s.stepBackward()
      } else if (e.key === 'Tab') {
        e.preventDefault()
        s.setDriverPane(s.driverPane === 'left' ? 'right' : 'left')
      } else if (e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        s.setDrawTool('select')
      } else if (e.key.toLowerCase() === 'd' && (e.ctrlKey || e.metaKey) && s.selectedDrawingId) {
        e.preventDefault()
        s.duplicateDrawing(s.selectedDrawingId)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedDrawingId) {
        e.preventDefault()
        s.deleteDrawing(s.selectedDrawingId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    if (dragRef.current === 'split' && workspaceRef.current) {
      const r = workspaceRef.current.getBoundingClientRect()
      const pct =
        layout === 'split-h'
          ? ((e.clientY - r.top) / Math.max(1, r.height)) * 100
          : ((e.clientX - r.left) / Math.max(1, r.width)) * 100
      setSplitPercent(pct)
    } else if (dragRef.current === 'panel' && mainRef.current) {
      const r = mainRef.current.getBoundingClientRect()
      const h = r.bottom - e.clientY
      setBottomPanelHeight(Math.max(96, Math.min(r.height * 0.6, h)))
    }
  }

  const stopDrag = () => {
    dragRef.current = null
  }

  const isHorizontal = layout === 'split-h'

  return (
    <div
      onPointerMove={onPointerMove}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      className="flex h-screen w-screen flex-col overflow-hidden bg-[#060d18] text-[#e6eefb]"
    >
      <TopBar />

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <DrawingToolbar />

        <main ref={mainRef} className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
          {/* Resizable Dual Synchronized Candlestick Charts */}
          <div
            ref={workspaceRef}
            className={`flex flex-1 min-h-0 min-w-0 overflow-hidden ${
              isHorizontal ? 'flex-col' : 'flex-row'
            }`}
          >
            <div
              style={isHorizontal ? { height: `${splitPercent}%` } : { width: `${splitPercent}%` }}
              className="flex min-h-0 min-w-0 shrink-0"
            >
              <ChartPane pane="left" />
            </div>

            {/* Draggable Chart Divider */}
            <div
              role="separator"
              aria-orientation={isHorizontal ? 'horizontal' : 'vertical'}
              title="Drag to resize charts"
              onPointerDown={(e) => {
                e.preventDefault()
                dragRef.current = 'split'
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              className={`shrink-0 bg-[#182b47] hover:bg-cyan-400/70 transition-colors ${
                isHorizontal ? 'h-1.5 w-full cursor-row-resize' : 'w-1.5 h-full cursor-col-resize'
              }`}
            />

            <div className="flex flex-1 min-h-0 min-w-0">
              <ChartPane pane="right" />
            </div>
          </div>

          <ReplayBar />

          {/* Draggable Bottom Panel Resizer */}
          {bottomPanelOpen && (
            <div
              role="separator"
              aria-orientation="horizontal"
              title="Drag to resize bottom panel"
              onPointerDown={(e) => {
                e.preventDefault()
                dragRef.current = 'panel'
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              className="h-1.5 w-full shrink-0 cursor-row-resize bg-[#182b47] hover:bg-cyan-400/70 transition-colors"
            />
          )}

          <TradePanel />
        </main>

        {orderTicketOpen && <OrderTicket />}
      </div>

      <Modals />
      <OfflineIndicator />
    </div>
  )
}
