/**
 * Search sort over several columns, sent as the API's sortBy: keys comma-separated, most significant
 * first. The first key's direction is sortDir; each later key (a tie-breaker) carries its own, as
 * key:asc or key:desc. Picking a column makes it the first key and keeps the columns picked before it
 * as tie-breakers, so sorting by Medication and then by Prescription lists prescriptions first, each
 * group still by medication.
 */

/** Most keys kept: the column just picked and the ones picked before it. */
export const MAX_SORT_KEYS = 3

type SortKey = { key: string; dir: 'asc' | 'desc' }

function parse(sortBy: string, firstDir: 'asc' | 'desc'): SortKey[] {
  return sortBy
    .split(',')
    .map((part, i): SortKey | null => {
      const p = part.trim()
      if (i === 0) {
        return p ? { key: p, dir: firstDir } : null
      }
      const colon = p.lastIndexOf(':')
      const dir = colon < 0 ? '' : p.slice(colon + 1)
      if (dir !== 'asc' && dir !== 'desc') {
        return null
      }
      const key = p.slice(0, colon).trim()
      return key ? { key, dir } : null
    })
    .filter((k): k is SortKey => k != null)
}

/** The most significant column of a sortBy (what the grid shows as sorted). */
export function primarySortKey(sortBy: string): string
export function primarySortKey(sortBy: string | null): string | null
export function primarySortKey(sortBy: string | null): string | null {
  if (sortBy == null) {
    return null
  }
  return sortBy.split(',')[0].trim()
}

/**
 * The sortBy after picking a column: {@code key} first in {@code dir}, then the columns of
 * {@code current} (sorted {@code currentDir}) other than it, up to {@link MAX_SORT_KEYS} in all.
 */
export function nextSortChain(
  current: string | null,
  currentDir: 'asc' | 'desc',
  key: string,
  dir: 'asc' | 'desc'
): string {
  const earlier = current ? parse(current, currentDir).filter((k) => k.key !== key) : []
  const chain = [{ key, dir }, ...earlier].slice(0, MAX_SORT_KEYS)
  return chain.map((k, i) => (i === 0 ? k.key : `${k.key}:${k.dir}`)).join(',')
}
