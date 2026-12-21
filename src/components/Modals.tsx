import { useRef, useState } from 'react'
import { Upload, X } from 'lucide-react'
import { decodeMtTextBytes } from '@/src/shared/mtTextDecode'
import { formatStepLabel } from '@/src/shared/timeframes'
import { SYNTHETIC_PRESETS, matchSyntheticPreset } from '@/src/shared/syntheticPresets'
import {
  defaultSessionParts,
  parseSessionParts,
  sessionUtcOffsetLabel,
  toSessionParts
} from '@/src/lib/chartTimezone'
import {
  parseHistoricalCsv,
  suggestInstrumentFromFilename,
  type CsvImportResult,
  type DatasetMeta,
  type TimestampFormat
} from '@/src/lib/csvImporter'
import { useTerminalStore } from '@/src/store/useTerminalStore'

function ModalShell({
  title,
  onClose,
  children,
  width = 'max-w-lg'
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  width?: string
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={`w-full ${width} rounded-lg border border-[#223d66] bg-[#0b1628] shadow-2xl shadow-black/70 overflow-hidden`}>
        <div className="flex items-center justify-between border-b border-[#182b47] px-4 py-3">
          <h2 className="text-[13.5px] font-semibold text-[#edf4ff]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded p-1 text-[#7e98bc] hover:bg-[#13253f] hover:text-white cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  )
}

export function Modals() {
  const { activeModal, setActiveModal } = useTerminalStore()
  if (!activeModal) return null
  const close = () => setActiveModal(null)

  if (activeModal === 'import') return <ImportCsvModal onClose={close} />
  if (activeModal === 'jump') return <StartDateModal onClose={close} />
  if (activeModal === 'specs') return <ContractSpecsModal onClose={close} />
  if (activeModal === 'shortcuts') return <ShortcutsModal onClose={close} />
  return null
}

function ImportCsvModal({ onClose }: { onClose: () => void }) {
  const { importAndActivateDataset, activateDatasetInMemory } = useTerminalStore()
  const fileRef = useRef<HTMLInputElement>(null)
  const [rawText, setRawText] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [instrument, setInstrument] = useState('')
  const [tsFormat, setTsFormat] = useState<TimestampFormat>('auto')
  const [parsed, setParsed] = useState<Extract<CsvImportResult, { ok: true }> | null>(null)
  const [contractSize, setContractSize] = useState('1')
  const [tickSize, setTickSize] = useState('0.01')
  const [tickValue, setTickValue] = useState('0.01')
  const [precision, setPrecision] = useState('2')
  const [spreadPrice, setSpreadPrice] = useState('0')
  const [commissionPerLot, setCommissionPerLot] = useState('0')
  const [presetId, setPresetId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  const applyPreset = (id: string) => {
    setPresetId(id)
    const found = SYNTHETIC_PRESETS.find((p) => p.id === id)
    if (!found) return
    setInstrument(found.label)
    setContractSize(String(found.spec.contractSize))
    setTickSize(String(found.spec.tickSize))
    setTickValue(String(found.spec.tickValue))
    setPrecision(String(found.spec.precision))
  }

  const runParse = (text: string, fName: string, inst: string, fmt: TimestampFormat) => {
    setError(null)
    setSaveFailed(false)
    const res = parseHistoricalCsv({
      text,
      fileName: fName,
      instrumentOverride: inst,
      timestampFormat: fmt
    })
    if (!res.ok) {
      setParsed(null)
      setError(res.error)
      return
    }
    setParsed(res)
    setInstrument(res.instrument)
    setPresetId(res.matchedPresetId ?? '')
    setContractSize(String(res.contractSpec.contractSize))
    setTickSize(String(res.contractSpec.tickSize))
    setTickValue(String(res.contractSpec.tickValue))
    setPrecision(String(res.contractSpec.precision))
  }

  const handleFile = async (file: File) => {
    setBusy(true)
    try {
      const buf = new Uint8Array(await file.arrayBuffer())
      const text = decodeMtTextBytes(buf)
      const suggested = suggestInstrumentFromFilename(file.name)
      setRawText(text)
      setFileName(file.name)
      setInstrument(suggested)
      runParse(text, file.name, suggested, tsFormat)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to read CSV file.')
    } finally {
      setBusy(false)
    }
  }

  const buildMeta = (): DatasetMeta | null => {
    if (!parsed) return null
    const cs = Number(contractSize)
    const ts = Number(tickSize)
    const tv = Number(tickValue)
    const prec = Math.max(0, Math.min(8, Math.round(Number(precision) || 2)))

    return {
      id: `ds_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      instrument: (instrument.trim() || parsed.instrument || 'CUSTOM').toUpperCase(),
      fileName,
      candleCount: parsed.candles.length,
      firstTime: parsed.firstTime,
      lastTime: parsed.lastTime,
      sourceStepSeconds: parsed.sourceStepSeconds,
      skippedRows: parsed.skippedRows,
      repairedRows: parsed.repairedRows,
      duplicateRows: parsed.duplicateRows,
      timestampFormat: parsed.detectedFormat,
      contractSpec: {
        contractSize: Number.isFinite(cs) && cs > 0 ? cs : 1,
        tickSize: Number.isFinite(ts) && ts > 0 ? ts : 0.01,
        tickValue: Number.isFinite(tv) && tv > 0 ? tv : 0.01,
        precision: prec,
        spreadPrice: Math.max(0, Number(spreadPrice) || 0),
        commissionPerLot: Math.max(0, Number(commissionPerLot) || 0)
      },
      importedAt: new Date().toISOString()
    }
  }

  const openWithoutSaving = () => {
    const meta = buildMeta()
    if (!meta || !parsed) return
    activateDatasetInMemory(meta, parsed.candles)
    onClose()
  }

  const save = async () => {
    const meta = buildMeta()
    if (!meta || !parsed) return
    setBusy(true)
    setError(null)
    setSaveFailed(false)

    try {
      const res = await importAndActivateDataset(meta, parsed.candles)
      if (!res.ok) {
        setSaveFailed(true)
        setError(res.error)
        return
      }
      onClose()
    } catch (e) {
      setSaveFailed(true)
      setError(e instanceof Error ? e.message : 'Failed to save dataset locally.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell title="Import Historical CSV Data (Offline)" onClose={onClose} width="max-w-xl">
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-3 gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">SyntX preset</span>
            <select
              value={presetId}
              onChange={(e) => applyPreset(e.target.value)}
              className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2 font-mono text-[11.5px] text-[#e6eefb] focus:border-cyan-400 focus:outline-none"
            >
              <option value="">Auto / Custom</option>
              <optgroup label="PainX Indices">
                {SYNTHETIC_PRESETS.filter((p) => p.group === 'PainX').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="GainX Indices">
                {SYNTHETIC_PRESETS.filter((p) => p.group === 'GainX').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Instrument name</span>
            <input
              type="text"
              placeholder="e.g. PainX 400, EURUSD"
              value={instrument}
              onChange={(e) => {
                setInstrument(e.target.value)
                const match = matchSyntheticPreset(e.target.value)
                if (match && !match.id.endsWith('_generic')) setPresetId(match.id)
                if (rawText) runParse(rawText, fileName, e.target.value, tsFormat)
              }}
              className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb] placeholder-[#4a6387] focus:border-cyan-400 focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Timestamp format</span>
            <select
              value={tsFormat}
              onChange={(e) => {
                const next = e.target.value as TimestampFormat
                setTsFormat(next)
                if (rawText) runParse(rawText, fileName, instrument, next)
              }}
              className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2 font-mono text-[11.5px] text-[#e6eefb] focus:border-cyan-400 focus:outline-none"
            >
              <option value="auto">Auto-detect</option>
              <option value="ymd">YYYY-MM-DD / YYYY.MM.DD</option>
              <option value="dmy">DD/MM/YYYY</option>
              <option value="mdy">MM/DD/YYYY</option>
              <option value="iso">ISO 8601</option>
              <option value="unix_s">Unix Seconds</option>
              <option value="unix_ms">Unix Milliseconds</option>
            </select>
          </label>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleFile(file)
          }}
        />

        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const file = e.dataTransfer.files?.[0]
            if (file) void handleFile(file)
          }}
          className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#2b4c7d] bg-[#060d18] py-6 px-4 text-center hover:border-cyan-400/70 cursor-pointer"
        >
          <Upload className="h-5 w-5 text-cyan-300" />
          <div className="text-[12.5px] font-medium text-[#e6eefb]">
            {fileName ? `Loaded: ${fileName} (click to replace)` : 'Choose CSV file or drop it here'}
          </div>
          <div className="text-[10.5px] text-[#6f8ab0]">
            Timestamp/Date, Open, High, Low, Close, optional Volume (comma, semicolon, or tab)
          </div>
        </button>

        {parsed && (
          <div className="rounded border border-[#1d3559] bg-[#060d18] p-3 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono">
              <span className="text-emerald-400">
                {parsed.candles.length.toLocaleString()} valid candles
              </span>
              <span className="text-cyan-300">
                Source TF: {formatStepLabel(parsed.sourceStepSeconds)}
              </span>
            </div>
            <div className="text-[10.5px] font-mono text-[#7e98bc]">
              {new Date(parsed.firstTime * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC →{' '}
              {new Date(parsed.lastTime * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC
            </div>
            {parsed.warnings.length > 0 && (
              <div className="text-[11px] text-amber-300/90">
                {parsed.warnings.join(' ')}
              </div>
            )}

            <div className="border-t border-[#182b47] pt-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#9ab2d4]">Contract Specifications (editable)</span>
                {presetId && (
                  <span className="font-mono text-[10px] text-cyan-300/90">
                    SyntX · Min lot 0.01 · Step 0.01
                  </span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-2">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Contract size</span>
                  <input type="number" step="any" value={contractSize} onChange={(e) => setContractSize(e.target.value)} className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Tick/point size</span>
                  <input type="number" step="any" value={tickSize} onChange={(e) => setTickSize(e.target.value)} className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Tick value / lot</span>
                  <input type="number" step="any" value={tickValue} onChange={(e) => setTickValue(e.target.value)} className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Decimals</span>
                  <input type="number" min="0" max="8" step="1" value={precision} onChange={(e) => setPrecision(e.target.value)} className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Spread (price units, opt)</span>
                  <input type="number" min="0" step="any" value={spreadPrice} onChange={(e) => setSpreadPrice(e.target.value)} placeholder="e.g. 0.0002" className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[#6f8ab0]">Commission / lot round-turn</span>
                  <input type="number" min="0" step="any" value={commissionPerLot} onChange={(e) => setCommissionPerLot(e.target.value)} placeholder="e.g. 7" className="h-7 rounded border border-[#1d3559] bg-[#091322] px-2 font-mono text-[11px] text-[#e6eefb]" />
                </label>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="h-8 rounded border border-[#1d3559] px-3 text-[12px] text-[#a8c2e6] hover:text-white cursor-pointer">
            Cancel
          </button>
          {saveFailed && parsed && (
            <button
              type="button"
              disabled={busy}
              onClick={openWithoutSaving}
              className="h-8 rounded border border-amber-400/50 bg-amber-500/15 px-3 text-[12px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-35 cursor-pointer"
            >
              Open for this session
            </button>
          )}
          <button
            type="button"
            disabled={!parsed || busy}
            onClick={() => void save()}
            className="h-8 rounded bg-cyan-500 px-3.5 text-[12px] font-semibold text-[#04101f] hover:bg-cyan-400 disabled:opacity-35 cursor-pointer"
          >
            {busy ? 'Saving...' : 'Save & Open Dataset'}
          </button>
        </div>
      </div>
    </ModalShell>
  )
}

function StartDateModal({ onClose }: { onClose: () => void }) {
  const { activeDataset, replayHorizonSec, timezone, jumpToTimestamp } = useTerminalStore()
  const fallback = defaultSessionParts(14, timezone)
  const initialParts = activeDataset
    ? toSessionParts(replayHorizonSec ?? activeDataset.firstTime, timezone)
    : fallback
  const [date, setDate] = useState(initialParts.date || fallback.date)
  const [time, setTime] = useState(initialParts.time || '00:00')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const ts = parseSessionParts(date, time, timezone)
    if (ts == null) return
    jumpToTimestamp(ts)
    onClose()
  }

  return (
    <ModalShell title="Select Historical Starting Date" onClose={onClose} width="max-w-md">
      <form onSubmit={submit} className="flex flex-col gap-3.5">
        {activeDataset && (
          <div className="text-[11px] font-mono text-[#7e98bc]">
            Dataset range: {new Date(activeDataset.firstTime * 1000).toISOString().slice(0, 10)} →{' '}
            {new Date(activeDataset.lastTime * 1000).toISOString().slice(0, 10)} ({sessionUtcOffsetLabel(timezone)})
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-9 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Time</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="h-9 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 rounded border border-[#1d3559] px-3 text-[12px] text-[#a8c2e6] cursor-pointer">
            Cancel
          </button>
          <button type="submit" className="h-8 rounded bg-cyan-500 px-3.5 text-[12px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer">
            Set Start Date
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

function ContractSpecsModal({ onClose }: { onClose: () => void }) {
  const { activeDataset, updateContractSpec } = useTerminalStore()
  const spec = activeDataset?.contractSpec ?? {
    contractSize: 1,
    tickSize: 0.01,
    tickValue: 0.01,
    precision: 2,
    spreadPrice: 0,
    commissionPerLot: 0
  }
  const [contractSize, setContractSize] = useState(String(spec.contractSize))
  const [tickSize, setTickSize] = useState(String(spec.tickSize))
  const [tickValue, setTickValue] = useState(String(spec.tickValue))
  const [precision, setPrecision] = useState(String(spec.precision))
  const [spreadPrice, setSpreadPrice] = useState(String(spec.spreadPrice ?? 0))
  const [commissionPerLot, setCommissionPerLot] = useState(String(spec.commissionPerLot ?? 0))
  const [presetId, setPresetId] = useState(
    () => (activeDataset ? matchSyntheticPreset(activeDataset.instrument)?.id ?? '' : '')
  )

  const applyPreset = (id: string) => {
    setPresetId(id)
    const found = SYNTHETIC_PRESETS.find((p) => p.id === id)
    if (!found) return
    setContractSize(String(found.spec.contractSize))
    setTickSize(String(found.spec.tickSize))
    setTickValue(String(found.spec.tickValue))
    setPrecision(String(found.spec.precision))
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    await updateContractSpec({
      contractSize: Math.max(0.000001, Number(contractSize) || 1),
      tickSize: Math.max(0.00000001, Number(tickSize) || 0.01),
      tickValue: Math.max(0.00000001, Number(tickValue) || 0.01),
      precision: Math.max(0, Math.min(8, Math.round(Number(precision) || 2))),
      spreadPrice: Math.max(0, Number(spreadPrice) || 0),
      commissionPerLot: Math.max(0, Number(commissionPerLot) || 0)
    })
    onClose()
  }

  return (
    <ModalShell title={`Contract Specifications — ${activeDataset?.instrument ?? ''}`} onClose={onClose} width="max-w-md">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3.5">
        <p className="text-[12px] text-[#8ea5c7]">
          Risk, position sizing, and P&L calculations use these instrument-specific values. Adjust to match your MT5 Specification window if needed.
        </p>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#8ea5c7]">Apply PainX / GainX preset</span>
          <select
            value={presetId}
            onChange={(e) => applyPreset(e.target.value)}
            className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb] focus:border-cyan-400 focus:outline-none"
          >
            <option value="">Custom values</option>
            <optgroup label="PainX Indices">
              {SYNTHETIC_PRESETS.filter((p) => p.group === 'PainX').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} (1 unit/lot · 0.01 tick)
                </option>
              ))}
            </optgroup>
            <optgroup label="GainX Indices">
              {SYNTHETIC_PRESETS.filter((p) => p.group === 'GainX').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} (1 unit/lot · 0.01 tick)
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Contract size (units/lot)</span>
            <input type="number" step="any" value={contractSize} onChange={(e) => setContractSize(e.target.value)} className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Point / tick size</span>
            <input type="number" step="any" value={tickSize} onChange={(e) => setTickSize(e.target.value)} className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Value per tick (per 1.0 lot)</span>
            <input type="number" step="any" value={tickValue} onChange={(e) => setTickValue(e.target.value)} className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Price decimals</span>
            <input type="number" min="0" max="8" step="1" value={precision} onChange={(e) => setPrecision(e.target.value)} className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Spread (price units)</span>
            <input type="number" min="0" step="any" value={spreadPrice} onChange={(e) => setSpreadPrice(e.target.value)} placeholder="0" className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#8ea5c7]">Commission / lot (round-turn)</span>
            <input type="number" min="0" step="any" value={commissionPerLot} onChange={(e) => setCommissionPerLot(e.target.value)} placeholder="0" className="h-8 rounded border border-[#1d3559] bg-[#060d18] px-2.5 font-mono text-[12px] text-[#e6eefb]" />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 rounded border border-[#1d3559] px-3 text-[12px] text-[#a8c2e6] cursor-pointer">
            Cancel
          </button>
          <button type="submit" className="h-8 rounded bg-cyan-500 px-3.5 text-[12px] font-semibold text-[#04101f] hover:bg-cyan-400 cursor-pointer">
            Save Specs
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const rows = [
    ['Space', 'Play / Pause replay'],
    ['Right Arrow', 'Step forward 1 candle'],
    ['Left Arrow', 'Step backward 1 candle (rewinds trades)'],
    ['Tab', 'Switch active driver chart'],
    ['Double-click', 'Exit drawing tool back to Select'],
    ['V / Escape', 'Return to Select tool / close dialog'],
    ['Shift + drag', 'Snap trendline, ray, or arrow angle'],
    ['Ctrl / Cmd + D', 'Duplicate selected drawing'],
    ['Delete', 'Delete selected unlocked drawing']
  ]
  return (
    <ModalShell title="Keyboard Shortcuts" onClose={onClose} width="max-w-sm">
      <div className="divide-y divide-[#13233c]">
        {rows.map(([k, desc]) => (
          <div key={k} className="flex items-center justify-between py-2 text-[12px]">
            <span className="text-[#a8c2e6]">{desc}</span>
            <kbd className="rounded border border-[#24406b] bg-[#060d18] px-2 py-0.5 font-mono text-[10.5px] text-cyan-200">
              {k}
            </kbd>
          </div>
        ))}
      </div>
    </ModalShell>
  )
}
