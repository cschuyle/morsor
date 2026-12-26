import { Fragment } from 'react'
import type { DuplicateRow, SearchResultRow } from './types'
import { CopyFeedbackFlare, useCopyFeedback } from './CopyFeedback'
import { rawSourceDisplay } from './SearchResultsGrid'

const WORD_RE = /\b[\w'\u2019]+\b/g

function stripApostrophes(s: string): string {
  return s.replace(/['\u2019]/g, '')
}

function getPrimaryWords(primaryTitle: string): Set<string> {
  const lower = (primaryTitle ?? '').toLowerCase()
  const words = lower.match(WORD_RE) ?? []
  return new Set(words.map(stripApostrophes))
}

// Merges consecutive same-colored word highlights (and the non-alnum text between them, e.g. a
// space or hyphen) into a single span, so runs of matching/non-matching words read as one block
// instead of one highlighted chip per word.
function titleWithExtraHighlight(matchTitle: string, primaryWords: Set<string>): React.ReactNode {
  if (!matchTitle) return '—'
  const tokens = matchTitle.split(/(\b[\w'\u2019]+\b)/g)
  const nodes: React.ReactNode[] = []
  let runClassName: string | null = null
  let runText = ''
  let pendingSep = ''

  const flushRun = () => {
    if (runClassName && runText) {
      nodes.push(<span key={nodes.length} className={runClassName}>{runText}</span>)
    } else if (runText) {
      nodes.push(runText)
    }
    runClassName = null
    runText = ''
  }

  for (const tok of tokens) {
    const isWord = tok.length > 0 && /^[\w'\u2019]+$/.test(tok)
    if (!isWord) {
      pendingSep += tok
      continue
    }
    const normalized = stripApostrophes(tok.toLowerCase())
    const className = primaryWords.has(normalized) ? 'dup-match-word-in-primary' : 'dup-match-word-not-in-primary'
    if (runClassName === className) {
      runText += pendingSep + tok
    } else {
      flushRun()
      if (pendingSep) {
        nodes.push(pendingSep)
      }
      runClassName = className
      runText = tok
    }
    pendingSep = ''
  }
  flushRun()
  if (pendingSep) {
    nodes.push(pendingSep)
  }
  return nodes
}

interface DuplicateResultsViewProps {
  rows?: DuplicateRow[]
  sortBy?: string | null
  sortDir?: 'asc' | 'desc'
  onSortChange?: ((columnId: string, direction: 'asc' | 'desc') => void) | null
  onOpenRawSource?: (payload: { title: string; rawSourceItem: string }) => void
  /** Returns the full result set (all pages) for copy. Falls back to current page rows if null. */
  onFetchAllRowsForCopy?: (() => Promise<DuplicateRow[] | null>) | null
  /** When true, show × on primary rows (smart mode: primary is a dynamic trove). */
  showDeletePrimary?: boolean
  /** Called when the user clicks × on a primary row. */
  onDeletePrimary?: ((primary: SearchResultRow) => void) | null
}

/**
 * Renders duplicate-finder results: each row has one primary item and N match rows (different style).
 * sortBy / sortDir / onSortChange: optional column sort (title, trove, score). Sorting uses primary row only.
 */
export function DuplicateResultsView({
  rows = [],
  sortBy = null,
  sortDir = 'asc',
  onSortChange,
  onOpenRawSource,
  onFetchAllRowsForCopy = null,
  showDeletePrimary = false,
  onDeletePrimary = null,
}: DuplicateResultsViewProps) {
  const { copyFeedbackMessage, showCopyFeedback } = useCopyFeedback()

  const handleSort = (columnId: string) => {
    if (!onSortChange) return
    const nextDir = sortBy === columnId && sortDir === 'asc' ? 'desc' as const : 'asc' as const
    onSortChange(columnId, nextDir)
  }

  const resolveRowsForCopy = async (): Promise<DuplicateRow[]> => {
    if (onFetchAllRowsForCopy) {
      try {
        const all = await onFetchAllRowsForCopy()
        if (all) return all
      } catch {
        // fall through to current page
      }
    }
    return rows
  }

  const handleCopyPrimaryTitles = async () => {
    const allRows = await resolveRowsForCopy()
    const text = allRows
      .map((row) => (row.primary?.title ?? '').trim())
      .filter((title) => title.length > 0)
      .join('\n')
    if (!text || !navigator?.clipboard?.writeText) {
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      showCopyFeedback('Copied primary titles to the clipboard.')
    } catch {
      // Ignore clipboard errors; button is a convenience action.
    }
  }

  const toCsvCell = (value: unknown): string => {
    const s = String(value ?? '')
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }

  const toTsvCell = (value: unknown): string => String(value ?? '').replace(/[\t\n\r]+/g, ' ')

  const buildDelimitedTable = (allRows: DuplicateRow[], delimiter: ',' | '\t'): string => {
    const encode = delimiter === ',' ? toCsvCell : toTsvCell
    const lines = [['Result Type', 'Rerank', 'Title', 'Trove', 'Score'].map(encode).join(delimiter)]
    for (const row of allRows) {
      const primaryScore = (row.matches ?? []).reduce((best, m) => {
        const s = typeof m?.score === 'number' ? m.score : -Infinity
        return s > best ? s : best
      }, -Infinity)
      lines.push([
        'primary',
        typeof row.rerank === 'string' ? row.rerank : '',
        row.primary?.title ?? '',
        row.primary?.trove ?? row.primary?.troveId ?? '',
        primaryScore === -Infinity ? '' : primaryScore.toFixed(2),
      ].map(encode).join(delimiter))

      for (const m of (row.matches ?? []).filter((match) => String(match.result?.id ?? '') !== String(row.primary?.id ?? ''))) {
        lines.push([
          'compare',
          '',
          m.result?.title ?? '',
          m.result?.trove ?? m.result?.troveId ?? '',
          typeof m.score === 'number' ? m.score.toFixed(2) : '',
        ].map(encode).join(delimiter))
      }
    }
    return lines.join('\n')
  }

  const copyText = async (text: string): Promise<boolean> => {
    if (!text || !navigator?.clipboard?.writeText) {
      return false
    }
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }

  const handleCopyCsv = async () => {
    const allRows = await resolveRowsForCopy()
    if (await copyText(buildDelimitedTable(allRows, ','))) {
      showCopyFeedback('Copied a CSV table to the clipboard.')
    }
  }

  const handleCopyTsv = async () => {
    const allRows = await resolveRowsForCopy()
    if (await copyText(buildDelimitedTable(allRows, '\t'))) {
      showCopyFeedback('Copied a TSV table to the clipboard.')
    }
  }

  if (!rows.length) {
    return (
      <p className="duplicate-results-empty">No duplicate rows. Try a different query or trove selection.</p>
    )
  }
  return (
    <div className="duplicate-results">
      <div className="duplicate-results-actions">
        <button
          type="button"
          className="duplicate-results-copy-btn"
          onClick={() => {
            void handleCopyPrimaryTitles()
          }}
        >
          <svg
            className="duplicate-results-copy-icon"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            aria-hidden="true"
            focusable="false"
          >
            <rect x="9" y="3" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <rect x="4" y="8" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
          Copy Primary Titles
        </button>
        <button
          type="button"
          className="duplicate-results-copy-btn"
          onClick={() => {
            void handleCopyCsv()
          }}
        >
          <svg
            className="duplicate-results-copy-icon"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            aria-hidden="true"
            focusable="false"
          >
            <rect x="9" y="3" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <rect x="4" y="8" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
          CSV
        </button>
        <button
          type="button"
          className="duplicate-results-copy-btn"
          onClick={() => {
            void handleCopyTsv()
          }}
        >
          <svg
            className="duplicate-results-copy-icon"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            aria-hidden="true"
            focusable="false"
          >
            <rect x="9" y="3" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <rect x="4" y="8" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
          TSV
        </button>
        <CopyFeedbackFlare message={copyFeedbackMessage} />
      </div>
      <table className="duplicate-results-table">
        <thead>
          <tr>
            {showDeletePrimary && onDeletePrimary && (
              <th className="col-primary-action" scope="col" aria-label="Delete primary item" />
            )}
            <th className="col-thumb" scope="col">
              {/* Thumbnail */}
            </th>
            <th
              className={`col-title ${onSortChange ? 'sortable' : ''}`}
              onClick={onSortChange ? () => handleSort('title') : undefined}
            >
              Title
              {sortBy === 'title' && <span className="sort-indicator">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>}
            </th>
            <th
              className={`col-rerank ${onSortChange ? 'sortable' : ''}`}
              onClick={onSortChange ? () => handleSort('rerank') : undefined}
              scope="col"
            >
              Rerank
              {sortBy === 'rerank' && <span className="sort-indicator">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>}
            </th>
            <th
              className={`col-trove ${onSortChange ? 'sortable' : ''}`}
              onClick={onSortChange ? () => handleSort('trove') : undefined}
            >
              Trove
              {sortBy === 'trove' && <span className="sort-indicator">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>}
            </th>
            <th
              className={`col-score ${onSortChange ? 'sortable' : ''}`}
              onClick={onSortChange ? () => handleSort('score') : undefined}
            >
              Score
              {sortBy === 'score' && <span className="sort-indicator">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => {
            const maxScore = (row.matches ?? []).reduce((best, m) => {
              const s = typeof m?.score === 'number' ? m.score : -Infinity
              return s > best ? s : best
            }, -Infinity)
            const primaryScore = maxScore === -Infinity ? '—' : maxScore.toFixed(2)
            const primaryThumb = typeof row.primary?.thumbnailUrl === 'string' ? row.primary.thumbnailUrl : null
            const primary = row.primary
            return (
            <Fragment key={rowIdx}>
              <tr
                className="duplicate-row-primary"
                onClick={onOpenRawSource ? () => {
                  const item = row.primary
                  onOpenRawSource({ title: item?.title ?? '', rawSourceItem: rawSourceDisplay(item?.rawSourceItem) })
                } : undefined}
                title={onOpenRawSource ? 'Click to view raw source' : undefined}
              >
                {showDeletePrimary && onDeletePrimary && (
                  <td className="col-primary-action">
                    <button
                      type="button"
                      className="search-results-delete-item-btn"
                      title="Delete item from primary dynamic trove"
                      aria-label="Delete item from primary dynamic trove"
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        if (primary) {
                          onDeletePrimary(primary)
                        }
                      }}
                    >
                      <img src="/icons/tabler/trash.svg" alt="" className="search-results-delete-item-icon" />
                    </button>
                  </td>
                )}
                <td className="col-thumb">
                  {primaryThumb ? (
                    <img src={primaryThumb} alt="" className="dup-thumb" loading="lazy" />
                  ) : null}
                </td>
                <td className="col-title">{row.primary?.title ?? '—'}</td>
                <td className="col-rerank">{typeof row.rerank === 'string' ? row.rerank : '—'}</td>
                <td className="col-trove">{row.primary?.trove ?? row.primary?.troveId ?? ''}</td>
                <td className="col-score" aria-label="Primary item (max match score)">{primaryScore}</td>
              </tr>
              {(row.matches ?? []).filter((m) => String(m.result?.id ?? '') !== String(row.primary?.id ?? '')).map((m, matchIdx) => {
                const primaryWords = getPrimaryWords(row.primary?.title ?? '')
                const matchItem = m.result
                const matchThumb = typeof matchItem?.thumbnailUrl === 'string' ? matchItem.thumbnailUrl : null
                return (
                <tr
                  key={matchIdx}
                  className="duplicate-row-match"
                  onClick={onOpenRawSource ? () => {
                    onOpenRawSource({ title: matchItem?.title ?? '', rawSourceItem: rawSourceDisplay(matchItem?.rawSourceItem) })
                  } : undefined}
                  title={onOpenRawSource ? 'Click to view raw source' : undefined}
                >
                  {showDeletePrimary && onDeletePrimary && (
                    <td className="col-primary-action" />
                  )}
                  <td className="col-thumb">
                    {matchThumb ? (
                      <img src={matchThumb} alt="" className="dup-thumb" loading="lazy" />
                    ) : null}
                  </td>
                  <td className="col-title">{titleWithExtraHighlight(matchItem?.title ?? '—', primaryWords)}</td>
                  <td className="col-rerank">—</td>
                  <td className="col-trove">{matchItem?.trove ?? matchItem?.troveId ?? ''}</td>
                  <td className="col-score">{typeof m.score === 'number' ? m.score.toFixed(2) : '—'}</td>
                </tr>
              )
              })}
            </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
