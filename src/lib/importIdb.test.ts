import test from 'node:test'
import assert from 'node:assert/strict'
import type { Candle } from '../shared/candleUtils'
import {
  CANDLE_CHUNK_SIZE,
  candlesHaveVolume,
  formatIdbError,
  packCandlesChunk,
  unpackCandlesChunk
} from './importIdb'

test('packCandlesChunk and unpackCandlesChunk round-trip volume=0 and missing volume', () => {
  const input: Candle[] = [
    { time: 1735689600, open: 14500.12, high: 14510.34, low: 14495.56, close: 14505.78, volume: 0 },
    { time: 1735689660, open: 14505.78, high: 14520.0, low: 14500.0, close: 14515.25 },
    { time: 1735689720, open: 14515.25, high: 14518.5, low: 14480.0, close: 14482.1, volume: 42 }
  ]

  assert.equal(candlesHaveVolume(input), true)
  const buf = packCandlesChunk(input, 0, input.length, 6)
  assert.equal(buf.byteLength, input.length * 6 * 8)

  const out: Candle[] = new Array(input.length)
  unpackCandlesChunk(buf, input.length, 6, out, 0)

  assert.deepEqual(out, input)
  assert.equal(out[0].volume, 0)
  assert.equal('volume' in out[1], false)
  assert.equal(out[2].volume, 42)
})

test('packCandlesChunk uses compact 5-float stride when no candles have volume', () => {
  const input: Candle[] = [
    { time: 1735689600, open: 100.1, high: 101.2, low: 99.8, close: 100.9 },
    { time: 1735689660, open: 100.9, high: 102.0, low: 100.5, close: 101.7 }
  ]

  assert.equal(candlesHaveVolume(input), false)
  const buf = packCandlesChunk(input, 0, input.length, 5)
  assert.equal(buf.byteLength, input.length * 5 * 8)

  const out: Candle[] = new Array(input.length)
  unpackCandlesChunk(buf, input.length, 5, out, 0)
  assert.deepEqual(out, input)
})

test('multi-chunk round-trip handles >100k M1 candles cleanly', () => {
  const total = CANDLE_CHUNK_SIZE * 2 + 123
  const input: Candle[] = new Array(total)
  const baseTime = 1704067200
  for (let i = 0; i < total; i += 1) {
    const o = 14000 + (i % 100) * 0.25
    input[i] = {
      time: baseTime + i * 60,
      open: o,
      high: o + 1.5,
      low: o - 1.25,
      close: o + 0.5,
      volume: i % 5 === 0 ? 0 : i % 17
    }
  }

  const stride: 5 | 6 = 6
  const chunkCount = Math.ceil(total / CANDLE_CHUNK_SIZE)
  assert.equal(chunkCount, 3)

  const out: Candle[] = new Array(total)
  let offset = 0
  for (let i = 0; i < chunkCount; i += 1) {
    const start = i * CANDLE_CHUNK_SIZE
    const count = Math.min(CANDLE_CHUNK_SIZE, total - start)
    const buf = packCandlesChunk(input, start, count, stride)
    unpackCandlesChunk(buf, count, stride, out, offset)
    offset += count
  }

  assert.equal(offset, total)
  assert.deepEqual(out[0], input[0])
  assert.deepEqual(out[CANDLE_CHUNK_SIZE - 1], input[CANDLE_CHUNK_SIZE - 1])
  assert.deepEqual(out[CANDLE_CHUNK_SIZE], input[CANDLE_CHUNK_SIZE])
  assert.deepEqual(out[total - 1], input[total - 1])
})

test('formatIdbError translates common DOMException names into actionable copy', () => {
  assert.match(formatIdbError({ name: 'QuotaExceededError', message: 'quota' }), /storage is full/i)
  assert.match(formatIdbError({ name: 'DataCloneError', message: 'too large' }), /too large/i)
  assert.match(formatIdbError({ name: 'SecurityError', message: 'blocked' }), /blocked/i)
  assert.match(formatIdbError({ name: 'InvalidStateError', message: 'closed' }), /closed unexpectedly/i)
  assert.match(formatIdbError(new Error('disk I/O failed')), /disk I\/O failed/i)
  assert.equal(formatIdbError(null), 'Failed to save dataset locally in browser IndexedDB.')
})
