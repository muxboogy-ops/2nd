import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  Columns2,
  FolderOpen,
  Keyboard,
  Layers,
  Pencil,
  Plus,
  Rows2,
  Settings2,
  Trash2,
  Upload
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { CHART_TYPES, type ChartType } from '@/src/lib/chart/chartTypes'
import { canBuildTimeframeFromSource, formatStepLabel } from '@/src/shared/timeframes'
import { useTerminalStore } from '@/src/store/useTerminalStore'
import { PWAInstallButton } from '@/src/components/PWAInstallButton'

export function TopBar() {
  const {
    datasets,
    activeDataset,
    sessions,
    activeSessionId,
    leftTimeframe,
    rightTimeframe,
    layout,
    chartType,
    showVolume,
    orderTicketOpen,
    selectDataset,
    removeDataset,
    createSession,
    switchSession,
    renameSession,
    deleteSession,
    setTimeframePair,
    setLayout,
    setChartType,
    toggleVolume,
    setOrderTicketOpen,
    setActiveModal
  } = useTerminalStore(
    useShallow((s) => ({
      datasets: s.datasets,
      activeDataset: s.activeDataset,
      sessions: s.sessions,
      activeSessionId: s.activeSessionId,
      leftTimeframe: s.leftTimeframe,
      rightTimeframe: s.rightTimeframe,
      layout: s.layout,
      chartType: s.chartType,
      showVolume: s.showVolume,
      orderTicketOpen: s.orderTicketOpen,
      selectDataset: s.selectDataset,
      removeDataset: s.removeDataset,
      createSession: s.createSession,
      switchSession: s.switchSession,
      renameSession: s.renameSession,
      deleteSession: s.deleteSession,
      setTimeframePair: s.setTimeframePair,
      setLayout: s.setLayout,
      setChartType: s.setChartType,
      toggleVolume: s.toggleVolume,
      setOrderTicketOpen: s.setOrderTicketOpen,
      setActiveModal: s.setActiveModal
    }))
  )

  const [dsOpen, setDsOpen] = useState(false)
  const [sessOpen, setSessOpen] = useState(false)
  const [newSessName, setNewSessName] = useState('')
  const [copyDrawings, setCopyDrawings] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [ctOpen, setCtOpen] = useState(false)
  const dsRef = useRef<HTMLDivElement>(null)
  const sessRef = useRef<HTMLDivElement>(null)
  const ctRef = useRef<HTMLDivElement>(null)

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (dsRef.current && !dsRef.current.contains(target)) setDsOpen(false)
      if (sessRef.current && !sessRef.current.contains(target)) {
        setSessOpen(false)
        setRenamingId(null)
      }
      if (ctRef.current && !ctRef.current.contains(target)) setCtOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [])

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[#182b47] bg-[#091322] px-3 select-none">
      {/* Left: Brand + Dataset selector + Import */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-cyan-500/15 border border-cyan-400/35 text-cyan-300">
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M6 7v10M6 5v2M6 17v2" strokeLinecap="round" />
              <rect x="4.5" y="7" width="3" height="10" rx="0.5" fill="currentColor" fillOpacity="0.3" />
              <path d="M13 5v14" strokeLinecap="round" />
              <rect x="11.5" y="8" width="3" height="7" rx="0.5" fill="currentColor" />
              <path d="M18 8.5l4 3.5-4 3.5V8.5z" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <span className="text-[13.5px] font-semibold tracking-tight text-[#edf4ff] whitespace-nowrap">
            Boogie Replay
          </span>
        </div>

        <span className="h-4 w-px bg-[#182b47] shrink-0" />

        {/* Imported Dataset Switcher */}
        <div className="relative" ref={dsRef}>
          <button
            type="button"
            onClick={() => setDsOpen((o) => !o)}
            className="flex h-7 items-center gap-2 rounded border border-[#1d3559] bg-[#0d1c31] px-2.5 text-[12px] font-medium text-[#e6eefb] hover:border-cyan-400/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-cyan-300/90" />
            <span className="font-mono max-w-[160px] truncate">
              {activeDataset ? activeDataset.instrument : 'No dataset'}
            </span>
            {activeDataset && (
              <span className="text-[10.5px] font-mono text-[#7e98bc]">
                {formatStepLabel(activeDataset.sourceStepSeconds)}
              </span>
            )}
            <ChevronDown className="h-3 w-3 text-[#7592b8]" />
          </button>

          {dsOpen && (
            <div className="absolute left-0 top-8 z-50 w-72 rounded-md border border-[#213b61] bg-[#0b1628] shadow-2xl shadow-black/60 overflow-hidden">
              <div className="border-b border-[#182b47] px-3 py-1.5 text-[11px] font-medium text-[#7e98bc]">
                Saved local datasets ({datasets.length})
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-[#13233c]">
                {datasets.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[12px] text-[#5d7699]">
                    No imported CSV files yet.
                  </div>
                ) : (
                  datasets.map((ds) => {
                    const active = activeDataset?.id === ds.id
                    return (
                      <div
                        key={ds.id}
                        className={`flex items-center justify-between px-3 py-2 hover:bg-[#13253f] ${
                          active ? 'bg-cyan-500/10' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            void selectDataset(ds.id)
                            setDsOpen(false)
                          }}
                          className="flex flex-1 flex-col text-left min-w-0 cursor-pointer"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[12px] font-semibold text-[#e6eefb] truncate">
                              {ds.instrument}
                            </span>
                            <span className="font-mono text-[10px] text-cyan-300">
                              {formatStepLabel(ds.sourceStepSeconds)}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-[#6f8ab0] truncate">
                            {ds.candleCount.toLocaleString()} bars · {ds.fileName}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void removeDataset(ds.id)
                          }}
                          title="Delete local dataset"
                          className="ml-2 p-1 text-[#6f8ab0] hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
              <div className="border-t border-[#182b47] p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setDsOpen(false)
                    setActiveModal('import')
                  }}
                  className="flex h-7 w-full items-center justify-center gap-1.5 rounded bg-cyan-500/15 text-[11.5px] font-semibold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Import CSV File
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setActiveModal('import')}
          className={`flex h-7 items-center gap-1.5 rounded px-2.5 text-[11.5px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
            !activeDataset
              ? 'bg-cyan-500 text-[#04101f] hover:bg-cyan-400'
              : 'border border-[#1d3559] bg-[#0d1c31] text-[#c9d9f0] hover:border-cyan-400/50 hover:text-cyan-200'
          }`}
        >
          <Upload className="h-3.5 w-3.5" />
          <span>Import CSV</span>
        </button>

        {/* Named Replay Sessions Switcher */}
        {activeDataset && (
          <div className="relative" ref={sessRef}>
            <button
              type="button"
              onClick={() => setSessOpen((o) => !o)}
              title="Switch or create named backtest sessions for this dataset"
              className="flex h-7 items-center gap-1.5 rounded border border-[#1d3559] bg-[#0d1c31] px-2 text-[11px] font-medium text-[#d6e4f7] hover:border-cyan-400/50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Layers className="h-3.5 w-3.5 text-cyan-300/85" />
              <span className="max-w-[110px] truncate">{activeSession?.name ?? 'Session 1'}</span>
              <ChevronDown className="h-3 w-3 text-[#7592b8]" />
            </button>

            {sessOpen && (
              <div className="absolute left-0 top-8 z-50 w-64 rounded-md border border-[#213b61] bg-[#0b1628] shadow-2xl shadow-black/65 overflow-hidden">
                <div className="border-b border-[#182b47] px-3 py-1.5 text-[11px] font-medium text-[#7e98bc]">
                  Replay sessions ({sessions.length})
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-[#13233c]">
                  {sessions.map((sess) => {
                    const isAct = sess.id === activeSessionId
                    const isRen = renamingId === sess.id
                    return (
                      <div
                        key={sess.id}
                        className={`flex items-center justify-between gap-1 px-2.5 py-1.5 ${
                          isAct ? 'bg-cyan-500/12' : 'hover:bg-[#13253f]'
                        }`}
                      >
                        {isRen ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault()
                              if (renameDraft.trim()) renameSession(sess.id, renameDraft)
                              setRenamingId(null)
                            }}
                            className="flex flex-1 gap-1"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') setRenamingId(null)
                              }}
                              className="h-6 flex-1 rounded border border-cyan-400/60 bg-[#060d18] px-1.5 text-[11px] text-[#e6eefb] focus:outline-none"
                            />
                            <button
                              type="submit"
                              className="h-6 rounded bg-cyan-500 px-1.5 text-[10px] font-semibold text-[#04101f] cursor-pointer"
                            >
                              Save
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                switchSession(sess.id)
                                setSessOpen(false)
                              }}
                              className="flex-1 text-left text-[11.5px] font-medium text-[#e6eefb] truncate cursor-pointer"
                            >
                              {sess.name}
                              {isAct && <span className="ml-1.5 text-[10px] text-cyan-300">Active</span>}
                            </button>
                            <button
                              type="button"
                              title="Rename session"
                              onClick={(e) => {
                                e.stopPropagation()
                                setRenamingId(sess.id)
                                setRenameDraft(sess.name)
                              }}
                              className="p-1 text-[#6f8ab0] hover:text-cyan-300 cursor-pointer"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            {sessions.length > 1 && (
                              <button
                                type="button"
                                title="Delete session"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  deleteSession(sess.id)
                                }}
                                className="p-1 text-[#6f8ab0] hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    createSession(newSessName, copyDrawings)
                    setNewSessName('')
                    setSessOpen(false)
                  }}
                  className="border-t border-[#182b47] p-2 flex flex-col gap-1.5 bg-[#091322]"
                >
                  <input
                    type="text"
                    placeholder={`New name (e.g. Session ${sessions.length + 1})`}
                    value={newSessName}
                    onChange={(e) => setNewSessName(e.target.value)}
                    className="h-7 rounded border border-[#1d3559] bg-[#060d18] px-2 text-[11px] text-[#e6eefb] placeholder-[#4a6387] focus:border-cyan-400 focus:outline-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[10.5px] text-[#8ea5c7] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={copyDrawings}
                        onChange={(e) => setCopyDrawings(e.target.checked)}
                        className="accent-cyan-500"
                      />
                      Copy drawings
                    </label>
                    <button
                      type="submit"
                      className="flex h-6 items-center gap-1 rounded bg-cyan-500 px-2 text-[10.5px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      New Run
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}

        {activeDataset && (
          <button
            type="button"
            onClick={() => setActiveModal('specs')}
            title="Edit instrument contract specifications"
            className="hidden sm:flex h-7 items-center gap-1 rounded border border-[#182b47] bg-[#0d1c31] px-2 text-[11px] font-medium text-[#9ab2d4] hover:border-cyan-400/40 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span>Specs</span>
          </button>
        )}

        {activeDataset && (
          <div
            className="hidden md:flex items-center gap-0.5 rounded border border-[#182b47] bg-[#060d18] p-0.5 shrink-0"
            title="Quick dual-timeframe pairs derived offline from your imported candles"
          >
            {[
              { left: '15m', right: '1m', label: '15m / 1m' },
              { left: '30m', right: '1m', label: '30m / 1m' }
            ].map((pair) => {
              const supported =
                canBuildTimeframeFromSource(pair.left, activeDataset.sourceStepSeconds) &&
                canBuildTimeframeFromSource(pair.right, activeDataset.sourceStepSeconds)
              const active = leftTimeframe === pair.left && rightTimeframe === pair.right
              return (
                <button
                  key={pair.label}
                  type="button"
                  disabled={!supported}
                  onClick={() => setTimeframePair(pair.left, pair.right)}
                  title={
                    supported
                      ? `Switch charts to ${pair.label}`
                      : `Requires 1-minute or finer CSV data for ${pair.label}`
                  }
                  className={`h-6 rounded px-2 font-mono text-[10.5px] whitespace-nowrap transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                    active
                      ? 'bg-cyan-500/20 text-cyan-200 font-semibold'
                      : 'text-[#7e98bc] hover:text-[#e6eefb]'
                  }`}
                >
                  {pair.label}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Right: Layout, Chart Type, Shortcuts, Order Ticket */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Dual-chart layout toggle */}
        <div className="flex items-center gap-0.5 rounded border border-[#182b47] bg-[#060d18] p-0.5">
          <button
            type="button"
            aria-label="Side-by-side charts"
            title="Side-by-side charts"
            onClick={() => setLayout('split-v')}
            className={`flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer ${
              layout === 'split-v'
                ? 'bg-cyan-500/20 text-cyan-300'
                : 'text-[#7e98bc] hover:text-[#dbe8fb]'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Stacked charts"
            title="Stacked charts"
            onClick={() => setLayout('split-h')}
            className={`flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer ${
              layout === 'split-h'
                ? 'bg-cyan-500/20 text-cyan-300'
                : 'text-[#7e98bc] hover:text-[#dbe8fb]'
            }`}
          >
            <Rows2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Chart Style (Candlestick default) */}
        <div className="relative" ref={ctRef}>
          <button
            type="button"
            onClick={() => setCtOpen((o) => !o)}
            className="flex h-7 items-center gap-1 rounded border border-[#182b47] bg-[#0d1c31] px-2 text-[11px] font-medium text-[#c9d9f0] hover:border-cyan-400/40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>{CHART_TYPES.find((c) => c.id === chartType)?.label ?? 'Candlestick'}</span>
            <ChevronDown className="h-3 w-3 text-[#6f8ab0]" />
          </button>
          {ctOpen && (
            <div className="absolute right-0 top-8 z-50 w-36 rounded-md border border-[#213b61] bg-[#0b1628] py-1 shadow-2xl shadow-black/60">
              {CHART_TYPES.filter((c) => c.id !== 'heikinashi').map((ct) => (
                <button
                  key={ct.id}
                  type="button"
                  onClick={() => {
                    setChartType(ct.id as ChartType)
                    setCtOpen(false)
                  }}
                  className={`flex w-full items-center justify-between px-3 py-1.5 text-[11.5px] cursor-pointer ${
                    chartType === ct.id
                      ? 'bg-cyan-500/15 text-cyan-200 font-medium'
                      : 'text-[#c9d9f0] hover:bg-[#13253f]'
                  }`}
                >
                  <span>{ct.label}</span>
                </button>
              ))}
              <div className="my-1 border-t border-[#182b47]" />
              <button
                type="button"
                onClick={() => {
                  toggleVolume()
                  setCtOpen(false)
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-[11.5px] text-[#c9d9f0] hover:bg-[#13253f] cursor-pointer"
              >
                <span>Volume</span>
                <span className={showVolume ? 'text-cyan-300 font-mono text-[10.5px]' : 'text-[#5d7699] font-mono text-[10.5px]'}>
                  {showVolume ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          )}
        </div>

        <PWAInstallButton />

        <button
          type="button"
          onClick={() => setActiveModal('shortcuts')}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts"
          className="hidden sm:flex h-7 w-7 items-center justify-center rounded border border-[#182b47] bg-[#0d1c31] text-[#9ab2d4] hover:border-cyan-400/40 hover:text-cyan-200 cursor-pointer"
        >
          <Keyboard className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setOrderTicketOpen(!orderTicketOpen)}
          className={`flex h-7 items-center rounded border px-2.5 text-[11.5px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            orderTicketOpen
              ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
              : 'border-[#182b47] bg-[#0d1c31] text-[#c9d9f0] hover:border-cyan-400/40'
          }`}
        >
          Risk & Trade
        </button>
      </div>
    </header>
  )
}
