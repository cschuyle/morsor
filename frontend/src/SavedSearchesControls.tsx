import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  deleteSavedQuery,
  fetchSavedQueries,
  saveQueryToAccount,
  type SavedQueryDto,
} from './savedQueriesApi'
import { formatQueryReceivedLocal } from './queryResultTiming'
import { CopyFeedbackFlare, useCopyFeedback } from './CopyFeedback'
import './SavedSearchesControls.css'

export type CurrentSearch = {
  consoleQuery: string
  mode: string
  summary: string
}

const MODE_LABELS: Record<string, string> = {
  search: 'Search',
  duplicates: 'Find duplicates',
  uniques: 'Find uniques',
}

/** Absolute console URL that reopens a saved search. */
export function savedSearchUrl(s: SavedQueryDto, variant: 'desktop' | 'mobile'): string {
  const path = variant === 'mobile' ? '/mobile' : '/'
  return `${window.location.origin}${path}?${s.consoleQuery}`
}

const toCsvCell = (value: string): string => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
const toTsvCell = (value: string): string => value.replace(/[\t\n\r]+/g, ' ')

function savedAtText(s: SavedQueryDto): string {
  const ms = Date.parse(s.createdAt)
  return Number.isFinite(ms) ? formatQueryReceivedLocal(ms) : ''
}

/** Every column of the saved-searches table, header row first. */
export function savedSearchesDelimited(rows: SavedQueryDto[], delimiter: ',' | '\t'): string {
  const encode = delimiter === ',' ? toCsvCell : toTsvCell
  const lines = [['Name', 'Tab', 'Description', 'Saved'].map(encode).join(delimiter)]
  for (const s of rows) {
    lines.push([s.label, MODE_LABELS[s.mode] ?? s.mode, s.summary ?? '', savedAtText(s)].map(encode).join(delimiter))
  }
  return lines.join('\n')
}

function CopyIcon() {
  return (
    <svg className="duplicate-results-copy-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <rect x="4" y="8" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}

function defaultLabel(summary: string): string {
  const t = (summary ?? '').trim()
  if (t.length <= 96) return t
  return `${t.slice(0, 93)}…`
}

/** "Save this search" button and its naming dialog. */
export function SaveSearchButton({
  getCurrent,
  variant = 'desktop',
}: {
  getCurrent: () => CurrentSearch
  variant?: 'desktop' | 'mobile'
}) {
  const [dialog, setDialog] = useState<CurrentSearch | null>(null)
  const [label, setLabel] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!dialog) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDialog(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog])

  function openDialog() {
    const cur = getCurrent()
    setDialog(cur)
    setLabel(defaultLabel(cur.summary))
    setSaveError(null)
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault()
    // The dialog is portaled, but React still bubbles submit to the console's own form.
    e.stopPropagation()
    if (!dialog) return
    setSaving(true)
    setSaveError(null)
    try {
      await saveQueryToAccount({ ...dialog, label: label.trim() })
      setDialog(null)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={`saved-searches-btn saved-searches-btn--${variant}`}
        onClick={openDialog}
        title="Save this search"
      >
        Save this search
      </button>
      {dialog &&
        createPortal(
          <div className="saved-searches-backdrop" onClick={() => setDialog(null)}>
            <form
              className="saved-searches-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Save this search"
              onClick={(e) => e.stopPropagation()}
              onSubmit={onSave}
            >
              <h3 className="saved-searches-dialog-title">Save this search</h3>
              <label className="saved-searches-dialog-label">
                Name
                <input
                  type="text"
                  autoFocus
                  value={label}
                  maxLength={512}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              {saveError && <div className="saved-searches-error">{saveError}</div>}
              <div className="saved-searches-dialog-actions">
                <button type="button" onClick={() => setDialog(null)}>
                  Cancel
                </button>
                <button type="submit" disabled={saving || !label.trim()}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </>
  )
}

/** Contents of the "Saved searches" tab: every saved search, by name. */
export function SavedSearchesTable({
  onApply,
  variant = 'desktop',
}: {
  onApply: (saved: SavedQueryDto) => void
  variant?: 'desktop' | 'mobile'
}) {
  const [list, setList] = useState<SavedQueryDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { copyFeedbackMessage, showCopyFeedback } = useCopyFeedback()

  async function copy(text: string, message: string) {
    if (!navigator?.clipboard?.writeText) return
    try {
      await navigator.clipboard.writeText(text)
      showCopyFeedback(message)
    } catch {
      // Ignore clipboard errors; the buttons are a convenience.
    }
  }

  const reload = useCallback(async () => {
    setError(null)
    try {
      setList(await fetchSavedQueries())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load saved searches')
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  async function onDelete(s: SavedQueryDto) {
    if (!window.confirm(`Remove saved search "${s.label}"?`)) return
    try {
      await deleteSavedQuery(s.id)
      setList((prev) => (prev ? prev.filter((x) => x.id !== s.id) : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed')
    }
  }

  const sorted = list ? [...list].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })) : null

  return (
    <div className={`saved-searches-tab saved-searches-tab--${variant}${variant === 'mobile' ? ' mobile-dup-uniques-results' : ''}`}>
      {error && <p className="saved-searches-error">{error}</p>}
      {sorted == null && !error && <p className="saved-searches-status">Loading…</p>}
      {sorted && sorted.length === 0 && (
        <p className="saved-searches-status">No saved searches yet. Use “Save this search” on any tab.</p>
      )}
      {sorted && sorted.length > 0 && (
        <div className="duplicate-results-actions">
          <button
            type="button"
            className="duplicate-results-copy-btn"
            onClick={() => void copy(sorted.map((s) => savedSearchUrl(s, variant)).join('\n'), 'Copied saved search URLs to the clipboard.')}
          >
            <CopyIcon />
            Copy list
          </button>
          <button
            type="button"
            className="duplicate-results-copy-btn"
            onClick={() => void copy(savedSearchesDelimited(sorted, ','), 'Copied a CSV table to the clipboard.')}
          >
            <CopyIcon />
            CSV
          </button>
          <button
            type="button"
            className="duplicate-results-copy-btn"
            onClick={() => void copy(savedSearchesDelimited(sorted, '\t'), 'Copied a TSV table to the clipboard.')}
          >
            <CopyIcon />
            TSV
          </button>
          <CopyFeedbackFlare message={copyFeedbackMessage} />
        </div>
      )}
      {sorted && sorted.length > 0 && (
        <table className="saved-searches-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Tab</th>
              {variant === 'desktop' && <th scope="col">Description</th>}
              {variant === 'desktop' && <th scope="col">Saved</th>}
              <th scope="col" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => {
              return (
                <tr key={s.id}>
                  <td>
                    <button
                      type="button"
                      className="saved-searches-item"
                      title={s.summary ?? s.label}
                      onClick={() => onApply(s)}
                    >
                      {s.label || '(unnamed)'}
                    </button>
                  </td>
                  <td className="saved-searches-cell-mode">{MODE_LABELS[s.mode] ?? s.mode}</td>
                  {variant === 'desktop' && <td className="saved-searches-cell-summary">{s.summary ?? ''}</td>}
                  {variant === 'desktop' && (
                    <td className="saved-searches-cell-time">{savedAtText(s)}</td>
                  )}
                  <td>
                    <button
                      type="button"
                      className="saved-searches-delete"
                      aria-label={`Remove ${s.label}`}
                      title="Remove"
                      onClick={() => void onDelete(s)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}
