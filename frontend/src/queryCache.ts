/**
 * In-memory cache for search/duplicates/uniques API responses.
 * Cache key = request URL (one page per request). Revisiting a page within 5 min is instant.
 * TTL 5 minutes. Each entry stores original fetch duration and receive time for the UI.
 */
const TTL_MS = 5 * 60 * 1000

interface CacheEntry {
  data: unknown
  /** Used for TTL eviction */
  storedAt: number
  durationMs: number
  receivedAtMs: number
}

const cache = new Map<string, CacheEntry>()

export type QueryCacheHit<T = unknown> = {
  data: T
  durationMs: number
  receivedAtMs: number
}

function get(key: string): QueryCacheHit | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.storedAt > TTL_MS) {
    cache.delete(key)
    return null
  }
  return {
    data: entry.data,
    durationMs: entry.durationMs,
    receivedAtMs: entry.receivedAtMs,
  }
}

function set(key: string, data: unknown, meta: { durationMs: number; receivedAtMs?: number }): void {
  const receivedAtMs = meta.receivedAtMs ?? Date.now()
  cache.set(key, {
    data,
    storedAt: receivedAtMs,
    durationMs: meta.durationMs,
    receivedAtMs,
  })
}

function clear(): void {
  cache.clear()
}

/**
 * Drop cache entries whose key mentions any of the given trove ids (as query params), and entries
 * that name no trove at all: those searched every trove, so they can include these.
 */
function clearForTroves(troveIds: string[]): void {
  const ids = troveIds.map((id) => id.trim()).filter(Boolean)
  if (ids.length === 0) {
    return
  }
  for (const key of [...cache.keys()]) {
    // Keys look like: full:/api/search?query=...&trove=foo or ...&primaryTrove=foo&compareTrove=bar
    const params = new URLSearchParams(key.slice(key.indexOf('?') + 1))
    const allTroves = !params.has('trove') && !params.has('primaryTrove') && !params.has('compareTrove')
    const hit = allTroves || ids.some(
      (id) =>
        key.includes(`trove=${encodeURIComponent(id)}`) ||
        key.includes(`trove=${id}`) ||
        key.includes(`primaryTrove=${encodeURIComponent(id)}`) ||
        key.includes(`primaryTrove=${id}`) ||
        key.includes(`compareTrove=${encodeURIComponent(id)}`) ||
        key.includes(`compareTrove=${id}`),
    )
    if (hit) {
      cache.delete(key)
    }
  }
}

export const queryCache = { get, set, clear, clearForTroves }
