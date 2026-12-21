import type { Candle } from '@/src/shared/candleUtils'
import type { DatasetMeta } from '@/src/lib/csvImporter'

const DB_NAME = 'boogie_replay_offline_db'
const DB_VERSION = 1

export const CANDLE_CHUNK_SIZE = 50_000
const CHUNK_MANIFEST_FORMAT = 'f64_chunks_v1' as const

export type SaveDatasetResult = { ok: true } | { ok: false; error: string }

type ChunkManifestRecord = {
  id: string
  format: typeof CHUNK_MANIFEST_FORMAT
  chunkCount: number
  totalCount: number
  stride: 5 | 6
}

type ChunkDataRecord = {
  id: string
  format: 'f64_v1'
  count: number
  stride: 5 | 6
  buffer: ArrayBuffer
}

type LegacyCandleRecord = {
  id: string
  candles?: Candle[]
}

let dbPromise: Promise<IDBDatabase> | null = null

export function formatIdbError(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name || '') : ''
  const rawMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : ''

  if (name === 'QuotaExceededError') {
    return 'Browser storage is full for this dataset. Remove an older saved dataset, or import a shorter date range.'
  }
  if (name === 'DataCloneError') {
    return 'This dataset is too large for a single browser storage write. Try importing a shorter date range.'
  }
  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return 'Browser storage is blocked in this tab or private window.'
  }
  if (name === 'InvalidStateError') {
    return 'Browser storage closed unexpectedly. Try importing again.'
  }
  if (rawMessage) {
    return `Failed to save dataset locally: ${rawMessage}`
  }
  return 'Failed to save dataset locally in browser IndexedDB.'
}

export function candlesHaveVolume(candles: Candle[]): boolean {
  for (let i = 0; i < candles.length; i += 1) {
    const v = candles[i].volume
    if (v != null && Number.isFinite(v)) return true
  }
  return false
}

export function packCandlesChunk(
  candles: Candle[],
  start: number,
  count: number,
  stride: 5 | 6
): ArrayBuffer {
  const arr = new Float64Array(count * stride)
  const includeVolume = stride === 6
  for (let i = 0; i < count; i += 1) {
    const c = candles[start + i]
    const offset = i * stride
    arr[offset] = c.time
    arr[offset + 1] = c.open
    arr[offset + 2] = c.high
    arr[offset + 3] = c.low
    arr[offset + 4] = c.close
    if (includeVolume) {
      arr[offset + 5] = c.volume != null && Number.isFinite(c.volume) ? c.volume : Number.NaN
    }
  }
  return arr.buffer
}

export function unpackCandlesChunk(
  buffer: ArrayBuffer,
  count: number,
  stride: 5 | 6,
  target: Candle[],
  targetOffset: number
): void {
  const arr = new Float64Array(buffer)
  const maxCount = Math.min(count, Math.floor(arr.length / stride))
  const includeVolume = stride === 6
  for (let i = 0; i < maxCount; i += 1) {
    const offset = i * stride
    const candle: Candle = {
      time: arr[offset],
      open: arr[offset + 1],
      high: arr[offset + 2],
      low: arr[offset + 3],
      close: arr[offset + 4]
    }
    if (includeVolume) {
      const vol = arr[offset + 5]
      if (Number.isFinite(vol)) {
        candle.volume = vol
      }
    }
    target[targetOffset + i] = candle
  }
}

function chunkKey(datasetId: string, index: number): string {
  return `${datasetId}::c${index}`
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null
      reject(new Error('IndexedDB is unavailable in this browser.'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('metas')) {
        db.createObjectStore('metas', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('candles')) {
        db.createObjectStore('candles', { keyPath: 'id' })
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      db.onclose = () => {
        dbPromise = null
      }
      resolve(db)
    }
    req.onblocked = () => {
      dbPromise = null
      reject(new Error('Browser storage is blocked by another open tab. Close other tabs and try again.'))
    }
    req.onerror = () => {
      dbPromise = null
      reject(req.error ?? new Error('Failed to open local database.'))
    }
  })
  return dbPromise
}

function runPut(
  db: IDBDatabase,
  stores: string[],
  write: (tx: IDBTransaction) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite')
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err)
    }
    tx.oncomplete = () => {
      if (settled) return
      settled = true
      resolve()
    }
    tx.onerror = () => fail(tx.error ?? new Error('IndexedDB write failed.'))
    tx.onabort = () => fail(tx.error ?? new Error('IndexedDB write was aborted.'))
    try {
      write(tx)
    } catch (e) {
      fail(e)
    }
  })
}

function runGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const req = tx.objectStore(storeName).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed.'))
  })
}

async function cleanupChunksBestEffort(db: IDBDatabase, datasetId: string, count: number): Promise<void> {
  if (count <= 0) return
  try {
    await runPut(db, ['candles'], (tx) => {
      const store = tx.objectStore('candles')
      for (let i = 0; i < count; i += 1) {
        store.delete(chunkKey(datasetId, i))
      }
    })
  } catch {
    // Ignore cleanup errors
  }
}

export async function saveDataset(
  meta: DatasetMeta,
  candles: Candle[]
): Promise<SaveDatasetResult> {
  let db: IDBDatabase | null = null
  let chunksWritten = 0
  try {
    db = await openDb()
    const totalCount = candles.length
    const stride: 5 | 6 = candlesHaveVolume(candles) ? 6 : 5
    const chunkCount = Math.ceil(totalCount / CANDLE_CHUNK_SIZE)

    for (let i = 0; i < chunkCount; i += 1) {
      const start = i * CANDLE_CHUNK_SIZE
      const count = Math.min(CANDLE_CHUNK_SIZE, totalCount - start)
      const chunkRecord: ChunkDataRecord = {
        id: chunkKey(meta.id, i),
        format: 'f64_v1',
        count,
        stride,
        buffer: packCandlesChunk(candles, start, count, stride)
      }
      await runPut(db, ['candles'], (tx) => {
        tx.objectStore('candles').put(chunkRecord)
      })
      chunksWritten += 1
    }

    const manifest: ChunkManifestRecord = {
      id: meta.id,
      format: CHUNK_MANIFEST_FORMAT,
      chunkCount,
      totalCount,
      stride
    }
    await runPut(db, ['metas', 'candles'], (tx) => {
      tx.objectStore('candles').put(manifest)
      tx.objectStore('metas').put(meta)
    })
    return { ok: true }
  } catch (err) {
    if (db && chunksWritten > 0) {
      await cleanupChunksBestEffort(db, meta.id, chunksWritten)
    }
    return { ok: false, error: formatIdbError(err) }
  }
}

export async function updateDatasetMeta(meta: DatasetMeta): Promise<boolean> {
  try {
    const db = await openDb()
    await runPut(db, ['metas'], (tx) => {
      tx.objectStore('metas').put(meta)
    })
    return true
  } catch {
    return false
  }
}

export async function listDatasetMetas(): Promise<DatasetMeta[]> {
  try {
    const db = await openDb()
    return await new Promise((resolve) => {
      const tx = db.transaction('metas', 'readonly')
      const req = tx.objectStore('metas').getAll()
      req.onsuccess = () => {
        const list = (req.result as DatasetMeta[]) || []
        list.sort((a, b) => Date.parse(b.importedAt || '') - Date.parse(a.importedAt || ''))
        resolve(list)
      }
      req.onerror = () => resolve([])
    })
  } catch {
    return []
  }
}

export async function loadDatasetCandles(id: string): Promise<Candle[]> {
  try {
    const db = await openDb()
    const rec = await runGet<ChunkManifestRecord | LegacyCandleRecord>(db, 'candles', id)
    if (!rec) return []

    if ('format' in rec && rec.format === CHUNK_MANIFEST_FORMAT) {
      const { chunkCount, totalCount, stride } = rec
      if (
        !Number.isInteger(chunkCount) ||
        chunkCount < 0 ||
        !Number.isInteger(totalCount) ||
        totalCount < 0 ||
        (stride !== 5 && stride !== 6)
      ) {
        return []
      }
      const out: Candle[] = new Array(totalCount)
      let offset = 0
      for (let i = 0; i < chunkCount; i += 1) {
        const chunk = await runGet<ChunkDataRecord>(db, 'candles', chunkKey(id, i))
        if (!chunk || !(chunk.buffer instanceof ArrayBuffer)) {
          return []
        }
        const chunkStride: 5 | 6 = chunk.stride === 6 ? 6 : 5
        const safeCount = Math.min(chunk.count, totalCount - offset)
        if (safeCount > 0) {
          unpackCandlesChunk(chunk.buffer, safeCount, chunkStride, out, offset)
          offset += safeCount
        }
      }
      return offset === totalCount ? out : out.slice(0, offset)
    }

    return Array.isArray((rec as LegacyCandleRecord).candles)
      ? (rec as LegacyCandleRecord).candles!
      : []
  } catch {
    return []
  }
}

export async function deleteDataset(id: string): Promise<boolean> {
  try {
    const db = await openDb()
    let chunkCount = 0
    try {
      const rec = await runGet<ChunkManifestRecord | LegacyCandleRecord>(db, 'candles', id)
      if (rec && 'format' in rec && rec.format === CHUNK_MANIFEST_FORMAT && rec.chunkCount > 0) {
        chunkCount = rec.chunkCount
      }
    } catch {
      // Proceed to delete primary keys even if manifest read fails
    }

    await runPut(db, ['metas', 'candles'], (tx) => {
      tx.objectStore('metas').delete(id)
      const candleStore = tx.objectStore('candles')
      candleStore.delete(id)
      for (let i = 0; i < chunkCount; i += 1) {
        candleStore.delete(chunkKey(id, i))
      }
    })
    return true
  } catch {
    return false
  }
}
