import type { Candle } from '@/src/shared/candleUtils'
import {
  contractSizeForSymbol,
  inferPrecisionFromCandles,
  precisionForSymbol
} from '@/src/shared/pricePrecision'
import { matchSyntheticPreset } from '@/src/shared/syntheticPresets'

export type TimestampFormat = 'auto' | 'ymd' | 'dmy' | 'mdy' | 'unix_s' | 'unix_ms' | 'iso'

export type ContractSpec = {
  /** Units in 1.0 lot (e.g. FX 100000, Gold 100, Crypto/Stock/Index/SyntX 1). */
  contractSize: number
  /** Smallest price increment / point (e.g. 0.0001, 0.01, 1). */
  tickSize: number
  /** Monetary value (in account currency) of a 1-tick move per 1.0 lot. */
  tickValue: number
  /** Decimal digits for price display. */
  precision: number
  /** Optional full bid-ask spread in price units (e.g. 0.0002 for 2 pips EURUSD). */
  spreadPrice?: number
  /** Optional round-turn commission in account currency per 1.0 lot. */
  commissionPerLot?: number
}

export type DatasetMeta = {
  id: string
  instrument: string
  fileName: string
  candleCount: number
  firstTime: number
  lastTime: number
  sourceStepSeconds: number
  skippedRows: number
  repairedRows: number
  duplicateRows: number
  timestampFormat: TimestampFormat
  contractSpec: ContractSpec
  importedAt: string
}

export type CsvImportResult =
  | {
      ok: true
      instrument: string
      candles: Candle[]
      sourceStepSeconds: number
      firstTime: number
      lastTime: number
      skippedRows: number
      repairedRows: number
      duplicateRows: number
      detectedFormat: TimestampFormat
      contractSpec: ContractSpec
      warnings: string[]
      matchedPresetId: string | null
    }
  | { ok: false; error: string }

/** Suggest an instrument name from a CSV filename (e.g. `EURUSD_M1_2024.csv` -> `EURUSD`, `PainX_400_M1.csv` -> `PainX 400`). */
export function suggestInstrumentFromFilename(fileName: string): string {
  const base = String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.(csv|txt)$/i, '')
    .trim()
  if (!base) return 'CUSTOM'

  const syntx = matchSyntheticPreset(base)
  if (syntx && !syntx.id.endsWith('_generic')) {
    return syntx.label
  }

  const token = base
    .toUpperCase()
    .split(/[_\-\s]+/)[0]
    ?.replace(/(M1|M2|M3|M5|M10|M15|M20|M30|M45|H1|H2|H3|H4|H6|H8|H12|D1|W1|MN1|S5|S10|S15|S30|PERIOD)$/i, '')
    .replace(/[^A-Z0-9./]/g, '')
  return token && token.length >= 2 ? token.slice(0, 16) : 'CUSTOM'
}

/** Suggest sensible contract specs for any instrument (user can always edit). */
export function inferContractSpec(instrument: string, candles: Candle[]): ContractSpec {
  const preset = matchSyntheticPreset(instrument)
  if (preset) {
    return { ...preset.spec }
  }
  const contractSize = contractSizeForSymbol(instrument)
  const precision = precisionForSymbol(instrument) ?? inferPrecisionFromCandles(candles)
  const tickSize = precision > 0 ? Number(`1e-${precision}`) : 1
  const tickValue = contractSize * tickSize
  return {
    contractSize,
    tickSize,
    tickValue: Number(tickValue.toPrecision(8)),
    precision
  }
}

function detectDelimiter(sampleLines: string[]): string {
  const candidates = [',', ';', '\t']
  let best = ','
  let bestScore = -1
  for (const delim of candidates) {
    const counts = sampleLines.map((line) => line.split(delim).length)
    const min = Math.min(...counts)
    const max = Math.max(...counts)
    if (min >= 5 && max === min && min > bestScore) {
      bestScore = min
      best = delim
    }
  }
  if (bestScore >= 5) return best
  // Check whitespace-separated rows
  const wsCounts = sampleLines.map((line) => line.trim().split(/\s+/).length)
  if (Math.min(...wsCounts) >= 5) return 'WS'
  return ','
}

function splitLine(line: string, delim: string): string[] {
  if (delim === 'WS') return line.trim().split(/\s+/)
  return line.split(delim).map((cell) => cell.trim().replace(/^["']|["']$/g, ''))
}

function cleanHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function parseTimePart(part: string | undefined): { hh: number; mm: number; ss: number } {
  if (!part) return { hh: 0, mm: 0, ss: 0 }
  const m = part.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/)
  if (!m) return { hh: 0, mm: 0, ss: 0 }
  return {
    hh: Math.min(23, Math.max(0, Number(m[1]))),
    mm: Math.min(59, Math.max(0, Number(m[2]))),
    ss: Math.min(59, Math.max(0, Number(m[3] ?? 0)))
  }
}

function toUnixUtc(
  y: number,
  mo: number,
  d: number,
  hh: number,
  mm: number,
  ss: number
): number | null {
  if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const ms = Date.UTC(y, mo - 1, d, hh, mm, ss)
  if (!Number.isFinite(ms)) return null
  const check = new Date(ms)
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return null
  }
  return Math.floor(ms / 1000)
}

export function parseTimestampToSeconds(
  rawDate: string,
  rawTime: string | undefined,
  format: TimestampFormat
): { sec: number | null; detected?: TimestampFormat } {
  const s = String(rawDate || '').trim()
  if (!s) return { sec: null }

  // Pure numeric Unix timestamp
  if (format === 'unix_ms' || (format === 'auto' && /^\d{12,14}$/.test(s))) {
    const n = Number(s)
    if (Number.isFinite(n) && n > 0) return { sec: Math.floor(n / 1000), detected: 'unix_ms' }
    return { sec: null }
  }
  if (format === 'unix_s' || (format === 'auto' && /^\d{9,11}$/.test(s))) {
    const n = Number(s)
    if (Number.isFinite(n) && n > 0) return { sec: Math.floor(n), detected: 'unix_s' }
    return { sec: null }
  }

  // Separate date + time OR combined datetime
  let dateToken = s
  let timeToken = rawTime?.trim()
  if (!timeToken) {
    const isoSplit = s.split(/[T\s]+/)
    if (isoSplit.length >= 2) {
      dateToken = isoSplit[0]
      timeToken = isoSplit[1].replace(/Z$/i, '').replace(/[+-]\d{2}:?\d{2}$/, '')
    }
  }

  // Try native ISO Date.parse when format is 'iso' or contains 'T' / 'Z' / timezone offset
  if (format === 'iso' || (format === 'auto' && (s.includes('T') || s.endsWith('Z')))) {
    const ms = Date.parse(s)
    if (Number.isFinite(ms) && ms > 0) return { sec: Math.floor(ms / 1000), detected: 'iso' }
  }

  const tp = parseTimePart(timeToken)

  // Compact YYYYMMDD (e.g. 20240315)
  if (/^\d{8}$/.test(dateToken)) {
    const y = Number(dateToken.slice(0, 4))
    const mo = Number(dateToken.slice(4, 6))
    const d = Number(dateToken.slice(6, 8))
    return { sec: toUnixUtc(y, mo, d, tp.hh, tp.mm, tp.ss), detected: 'ymd' }
  }

  // YYYY-MM-DD / YYYY.MM.DD / YYYY/MM/DD
  const ymd = dateToken.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/)
  if (ymd && (format === 'auto' || format === 'ymd' || format === 'iso')) {
    return {
      sec: toUnixUtc(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), tp.hh, tp.mm, tp.ss),
      detected: 'ymd'
    }
  }

  // DD/MM/YYYY or MM/DD/YYYY (supports `.`, `/`, `-`)
  const dmyOrMdy = dateToken.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/)
  if (dmyOrMdy) {
    const a = Number(dmyOrMdy[1])
    const b = Number(dmyOrMdy[2])
    const y = Number(dmyOrMdy[3])
    if (format === 'dmy') {
      return { sec: toUnixUtc(y, b, a, tp.hh, tp.mm, tp.ss), detected: 'dmy' }
    }
    if (format === 'mdy') {
      return { sec: toUnixUtc(y, a, b, tp.hh, tp.mm, tp.ss), detected: 'mdy' }
    }
    // Auto: prefer DMY if first > 12, MDY if second > 12, default DMY
    if (a > 12) return { sec: toUnixUtc(y, b, a, tp.hh, tp.mm, tp.ss), detected: 'dmy' }
    if (b > 12) return { sec: toUnixUtc(y, a, b, tp.hh, tp.mm, tp.ss), detected: 'mdy' }
    return { sec: toUnixUtc(y, b, a, tp.hh, tp.mm, tp.ss), detected: 'dmy' }
  }

  // Fallback to Date.parse
  const fallback = Date.parse(timeToken ? `${dateToken} ${timeToken} UTC` : s)
  if (Number.isFinite(fallback) && fallback > 0) {
    return { sec: Math.floor(fallback / 1000), detected: 'iso' }
  }

  return { sec: null }
}

function inferSourceStepSeconds(candles: Candle[]): number {
  if (candles.length < 2) return 60
  const counts = new Map<number, number>()
  const limit = Math.min(candles.length, 2500)
  for (let i = 1; i < limit; i += 1) {
    const diff = candles[i].time - candles[i - 1].time
    if (diff > 0 && diff <= 35 * 86400) {
      counts.set(diff, (counts.get(diff) ?? 0) + 1)
    }
  }
  let bestDiff = 60
  let bestCount = -1
  for (const [diff, cnt] of counts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && diff < bestDiff)) {
      bestCount = cnt
      bestDiff = diff
    }
  }
  return Math.max(1, bestDiff)
}

/**
 * Flexible, completely offline CSV candle parser.
 * Accepts MT4/MT5 exports, TradingView CSVs, Binance CSVs, or any generic OHLC(V) file.
 */
export function parseHistoricalCsv(params: {
  text: string
  fileName: string
  instrumentOverride?: string
  timestampFormat?: TimestampFormat
}): CsvImportResult {
  const { text, fileName, instrumentOverride, timestampFormat = 'auto' } = params
  const cleanText = String(text || '').replace(/^\uFEFF/, '')
  const rawLines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  if (rawLines.length < 2) {
    return { ok: false, error: 'CSV file must contain at least 2 candle rows.' }
  }

  const sample = rawLines.slice(0, Math.min(10, rawLines.length))
  const delim = detectDelimiter(sample)
  const firstCols = splitLine(rawLines[0], delim)

  // Detect whether line 0 is a header
  const headerKeys = firstCols.map(cleanHeader)
  const hasHeader = headerKeys.some((k) =>
    ['open', 'high', 'low', 'close', 'date', 'time', 'timestamp', 'datetime'].includes(k)
  )

  let dateIdx = -1
  let timeIdx = -1
  let openIdx = -1
  let highIdx = -1
  let lowIdx = -1
  let closeIdx = -1
  let volIdx = -1

  if (hasHeader) {
    headerKeys.forEach((k, i) => {
      if (dateIdx < 0 && ['timestamp', 'datetime', 'timeutc', 'date', 'utctime'].includes(k)) {
        dateIdx = i
      } else if (timeIdx < 0 && k === 'time') {
        if (dateIdx < 0) dateIdx = i
        else timeIdx = i
      } else if (openIdx < 0 && (k === 'open' || k === 'o')) {
        openIdx = i
      } else if (highIdx < 0 && (k === 'high' || k === 'h')) {
        highIdx = i
      } else if (lowIdx < 0 && (k === 'low' || k === 'l')) {
        lowIdx = i
      } else if (closeIdx < 0 && (k === 'close' || k === 'c')) {
        closeIdx = i
      } else if (volIdx < 0 && ['volume', 'vol', 'tickvol', 'tickvolume'].includes(k)) {
        volIdx = i
      }
    })
  } else {
    // Headerless layout detection: if column 1 looks like HH:MM[:SS], assume MT4/MT5 DATE,TIME,O,H,L,C[,V]
    const looksLikeTime = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(firstCols[1] ?? '')
    if (looksLikeTime && firstCols.length >= 6) {
      dateIdx = 0
      timeIdx = 1
      openIdx = 2
      highIdx = 3
      lowIdx = 4
      closeIdx = 5
      volIdx = firstCols.length >= 7 ? 6 : -1
    } else if (firstCols.length >= 5) {
      dateIdx = 0
      openIdx = 1
      highIdx = 2
      lowIdx = 3
      closeIdx = 4
      volIdx = firstCols.length >= 6 ? 5 : -1
    }
  }

  if (dateIdx < 0 || openIdx < 0 || highIdx < 0 || lowIdx < 0 || closeIdx < 0) {
    return {
      ok: false,
      error:
        'Could not identify required Timestamp, Open, High, Low, and Close columns in the CSV.'
    }
  }

  const startRow = hasHeader ? 1 : 0
  const byTime = new Map<number, Candle>()
  let skippedRows = 0
  let repairedRows = 0
  let duplicateRows = 0
  let detectedFormat: TimestampFormat = timestampFormat === 'auto' ? 'ymd' : timestampFormat

  for (let i = startRow; i < rawLines.length; i += 1) {
    const cols = splitLine(rawLines[i], delim)
    if (cols.length <= Math.max(dateIdx, openIdx, highIdx, lowIdx, closeIdx)) {
      skippedRows += 1
      continue
    }

    const parsedTime = parseTimestampToSeconds(
      cols[dateIdx],
      timeIdx >= 0 ? cols[timeIdx] : undefined,
      timestampFormat
    )
    if (parsedTime.sec == null) {
      skippedRows += 1
      continue
    }
    if (timestampFormat === 'auto' && parsedTime.detected) {
      detectedFormat = parsedTime.detected
    }

    const open = Number(cols[openIdx])
    let high = Number(cols[highIdx])
    let low = Number(cols[lowIdx])
    const close = Number(cols[closeIdx])
    const volRaw = volIdx >= 0 ? Number(cols[volIdx]) : Number.NaN

    if (
      ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)
    ) {
      skippedRows += 1
      continue
    }

    const maxOc = Math.max(open, close)
    const minOc = Math.min(open, close)
    if (high < maxOc || low > minOc || high < low) {
      high = Math.max(high, maxOc)
      low = Math.min(low, minOc)
      repairedRows += 1
    }

    const candle: Candle = {
      time: parsedTime.sec,
      open,
      high,
      low,
      close
    }
    if (Number.isFinite(volRaw) && volRaw >= 0) {
      candle.volume = volRaw
    }

    if (byTime.has(candle.time)) {
      duplicateRows += 1
    }
    byTime.set(candle.time, candle)
  }

  const candles = Array.from(byTime.values()).sort((a, b) => a.time - b.time)
  if (candles.length < 2) {
    return {
      ok: false,
      error:
        'No valid OHLC candles were found. Check the timestamp format and column structure.'
    }
  }

  const sourceStepSeconds = inferSourceStepSeconds(candles)
  const instrument = (instrumentOverride?.trim() || suggestInstrumentFromFilename(fileName))
    .toUpperCase()
    .slice(0, 20)
  const matchedPreset = matchSyntheticPreset(instrument) ?? matchSyntheticPreset(fileName)
  const contractSpec = matchedPreset ? { ...matchedPreset.spec } : inferContractSpec(instrument, candles)
  const warnings: string[] = []
  if (skippedRows > 0) warnings.push(`Skipped ${skippedRows} invalid row(s).`)
  if (repairedRows > 0) warnings.push(`Repaired ${repairedRows} inconsistent high/low wick(s).`)
  if (duplicateRows > 0) warnings.push(`Merged ${duplicateRows} duplicate timestamp(s).`)

  return {
    ok: true,
    instrument: matchedPreset && !matchedPreset.id.endsWith('_generic') && !instrumentOverride?.trim() ? matchedPreset.label : instrument,
    candles,
    sourceStepSeconds,
    firstTime: candles[0].time,
    lastTime: candles[candles.length - 1].time,
    skippedRows,
    repairedRows,
    duplicateRows,
    detectedFormat,
    contractSpec,
    warnings,
    matchedPresetId: matchedPreset && !matchedPreset.id.endsWith('_generic') ? matchedPreset.id : null
  }
}
