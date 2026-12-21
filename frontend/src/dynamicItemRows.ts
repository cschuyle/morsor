import type { SearchResultRow } from './types'

/**
 * In-place updates to loaded search rows after a dynamic-trove item is deleted or retitled, so the
 * screen changes at once; the search that runs afterwards then repaints the same rows.
 * Rows match by trove and title: mixed-trove results can hold the same title in other troves.
 */

type Rows = { results: SearchResultRow[]; count?: number }

export function dynamicItemRowTitle(r: { id?: string; title?: string }): string {
  return (r?.title ?? r?.id ?? '').toString().trim()
}

function isItem(r: SearchResultRow, troveId: string, title: string): boolean {
  return r?.troveId === troveId && dynamicItemRowTitle(r) === title
}

export function withoutDynamicItem<T extends Rows>(prev: T, troveId: string, title: string): T {
  const results = prev.results.filter((r) => !isItem(r, troveId, title))
  if (results.length === prev.results.length) {
    return prev
  }
  const removed = prev.results.length - results.length
  const prevCount = typeof prev.count === 'number' ? prev.count : prev.results.length
  return { ...prev, results, count: Math.max(0, prevCount - removed) }
}

export function withDynamicItemRetitled<T extends Rows>(
  prev: T,
  troveId: string,
  title: string,
  newTitle: string,
): T {
  let changed = false
  const results = prev.results.map((r) => {
    if (!isItem(r, troveId, title)) {
      return r
    }
    changed = true
    // A dynamic item's id and snippet are its title.
    return {
      ...r,
      id: newTitle,
      title: newTitle,
      ...(r.snippet === title ? { snippet: newTitle } : {}),
    }
  })
  return changed ? { ...prev, results } : prev
}

export function rowsWithoutDynamicItem(rows: SearchResultRow[], troveId: string, title: string): SearchResultRow[] {
  return withoutDynamicItem({ results: rows }, troveId, title).results
}

export function rowsWithDynamicItemRetitled(
  rows: SearchResultRow[],
  troveId: string,
  title: string,
  newTitle: string,
): SearchResultRow[] {
  return withDynamicItemRetitled({ results: rows }, troveId, title, newTitle).results
}
