import type { ContractSpec } from '@/src/lib/csvImporter'

export type SyntheticPreset = {
  id: string
  label: string
  group: 'PainX' | 'GainX'
  /** Tokens matched case-insensitively after stripping punctuation/spaces. */
  matchTokens: string[]
  spec: ContractSpec
  minLot: number
  lotStep: number
  note: string
}

const DEFAULT_SYNTX_SPEC: ContractSpec = {
  contractSize: 1,
  tickSize: 0.01,
  tickValue: 0.01,
  precision: 2
}

const PAIN_GAIN_VARIANTS = [400, 600, 800, 999, 1200, 1800] as const

export const SYNTHETIC_PRESETS: readonly SyntheticPreset[] = [
  ...PAIN_GAIN_VARIANTS.map((num): SyntheticPreset => ({
    id: `painx_${num}`,
    label: `PainX ${num}`,
    group: 'PainX',
    matchTokens: [`PAINX${num}`, `PAIN${num}`],
    spec: { ...DEFAULT_SYNTX_SPEC },
    minLot: 0.01,
    lotStep: 0.01,
    note: 'Weltrade SyntX · 1 unit/lot · Min lot 0.01 · Step 0.01'
  })),
  ...PAIN_GAIN_VARIANTS.map((num): SyntheticPreset => ({
    id: `gainx_${num}`,
    label: `GainX ${num}`,
    group: 'GainX',
    matchTokens: [`GAINX${num}`, `GAIN${num}`],
    spec: { ...DEFAULT_SYNTX_SPEC },
    minLot: 0.01,
    lotStep: 0.01,
    note: 'Weltrade SyntX · 1 unit/lot · Min lot 0.01 · Step 0.01'
  }))
]

/** Generic fallback when someone names a file `PainX_Custom.csv` or `GainX.csv`. */
const GENERIC_PAIN_SPEC: SyntheticPreset = {
  id: 'painx_generic',
  label: 'PainX (SyntX)',
  group: 'PainX',
  matchTokens: ['PAINX'],
  spec: { ...DEFAULT_SYNTX_SPEC },
  minLot: 0.01,
  lotStep: 0.01,
  note: 'Weltrade SyntX · 1 unit/lot · Min lot 0.01 · Step 0.01'
}

const GENERIC_GAIN_SPEC: SyntheticPreset = {
  id: 'gainx_generic',
  label: 'GainX (SyntX)',
  group: 'GainX',
  matchTokens: ['GAINX'],
  spec: { ...DEFAULT_SYNTX_SPEC },
  minLot: 0.01,
  lotStep: 0.01,
  note: 'Weltrade SyntX · 1 unit/lot · Min lot 0.01 · Step 0.01'
}

function normalizeToken(value: string): string {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/**
 * Match a PainX / GainX synthetic index preset from an instrument name or CSV filename.
 * Returns `null` for FX, metals, crypto, or unrecognized symbols.
 */
export function matchSyntheticPreset(symbolOrFilename: string): SyntheticPreset | null {
  const key = normalizeToken(symbolOrFilename)
  if (!key) return null

  for (const preset of SYNTHETIC_PRESETS) {
    if (preset.matchTokens.some((tok) => key.includes(tok))) {
      return preset
    }
  }
  if (key.includes('PAINX')) return GENERIC_PAIN_SPEC
  if (key.includes('GAINX')) return GENERIC_GAIN_SPEC
  return null
}
