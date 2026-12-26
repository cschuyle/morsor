import { useState, useMemo, useEffect, useCallback, useRef, Fragment, type ReactNode, type MouseEvent, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  useTable,
  tableFeatures,
  columnFilteringFeature,
  columnResizingFeature,
  columnSizingFeature,
  createFilteredRowModel,
  globalFilteringFeature,
  rowSortingFeature,
  flexRender,
} from '@tanstack/react-table'
import type { SearchResultRow, LightboxPayload } from './types'
import { resolveLanguagesFromExtra, type LanguageCodeMap } from './languageCodeLookup'
import { formatVideoExtraFieldValue, formatVideoFileSummaryLine, isVideoMetadataFileEntry, expandableFilesFromRow, urlFileBasename, videoFileBasename, videoFileSourcePath, videoFileSummarySuffix } from './videoMetadataFormat'
import { openLinkedTroveFile } from './troveDirectoryHandles'
import { looksLikeStandaloneHttpUrl, normalizeUrlForHref, trimUrlTrailingPunctuation } from './urlUtils'
import { CopyFeedbackFlare, useCopyFeedback } from './CopyFeedback'
import { troveDefaultThumbnail } from './troveDefaultThumbnails'
import './SearchResultsGrid.css'

/** The react-table features the grid uses. Sorting is manual (server-side), so there is no sorted row model. */
const gridTableFeatures = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  columnSizingFeature,
  columnResizingFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
})

export interface SearchResultsGridProps {
  data?: SearchResultRow[] | null
  sortBy?: string | null
  sortDir?: 'asc' | 'desc'
  onSortChange?: ((columnId: string | null, direction: 'asc' | 'desc') => void) | null
  showScoreColumn?: boolean
  afterFilterSlot?: ReactNode
  viewMode?: 'list' | 'gallery'
  hideTroveInGallery?: boolean
  hideTroveInList?: boolean
  showPdfSashInGallery?: boolean
  showGalleryDecorations?: boolean
  isMobile?: boolean
  /** List view only: extra JSON keys (from {@link extraFields}) as columns; sorting uses API sortBy "extra:" + key. */
  visibleExtraFieldKeys?: string[] | null
  /** Item property the troves use as the title (API {@code titleField}); labels the title column. */
  titleFieldLabel?: string | null
  /**
   * Called by copy buttons to obtain the full result set (all pages) for copying.
   * When provided and resolves non-null, copy operates on all results rather than the current page.
   * Falls back to the current page if null or on error.
   */
  onFetchAllForCopy?: (() => Promise<SearchResultRow[] | null>) | null
  /** 0-based current page index, used to label the prev/next-page floating buttons. */
  currentPage?: number
  /** Total number of pages, used to decide whether to show the prev/next-page floating buttons. */
  totalPages?: number
  /** Called when the floating prev-page button is clicked. */
  onPrevPage?: (() => void) | null
  /** Called when the floating next-page button is clicked. */
  onNextPage?: (() => void) | null
  /** Optional client-side fallback map for subtitle language code display. */
  languageCodeMap?: LanguageCodeMap | null
  /** Trove ids with a connected local folder (File System Access API; see TroveDirLinksPanel). */
  dirLinkedTroveIds?: ReadonlySet<string> | null
  /** When true, show a leading × control to delete a dynamic-trove item. */
  showDeleteItem?: boolean
  /** Called when the user clicks the delete-item control. */
  onDeleteItem?: ((row: SearchResultRow) => void) | null
  /** Called when the user clicks the edit-item (pencil) control; shown alongside delete. */
  onEditItem?: ((row: SearchResultRow) => void) | null
  /** Which rows get the delete/edit controls (e.g. rows from dynamic troves in mixed results). Omitted: all rows. */
  isItemEditable?: ((row: SearchResultRow) => boolean) | null
}

const AMAZON_PLACEHOLDER_THUMB = 'https://m.media-amazon.com/images/I/01RmK+J4pJL._SS135_.gif'

/** Display label for API itemType in lightbox (falls back to a trimmed string). */
function formatItemTypeForLightbox(value: unknown): string {
  if (value == null) return ''
  const s = String(value).trim()
  if (!s) return ''
  const map: Record<string, string> = {
    littlePrinceItem: 'Book',
    domain: 'Domain',
    movie: 'Movie',
  }
  if (map[s]) return map[s]
  const spaced = s.replace(/([a-z])([A-Z])/g, '$1 $2')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** One entry when a field value is an array: comma + space between items; no JSON quotes around strings. */
function formatLittlePrinceListItem(item: unknown): string {
  if (item === null || item === undefined) {
    return ''
  }
  if (typeof item === 'string') {
    return item
  }
  if (typeof item === 'number' || typeof item === 'boolean') {
    return String(item)
  }
  if (typeof item === 'bigint') {
    return String(item)
  }
  if (Array.isArray(item)) {
    return item.map(formatLittlePrinceListItem).filter((s) => s !== '').join(', ')
  }
  if (typeof item === 'object') {
    try {
      return JSON.stringify(item)
    } catch {
      return String(item)
    }
  }
  return String(item)
}

function formatLittlePrinceExtraValue(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  if (Array.isArray(value)) {
    return value.map(formatLittlePrinceListItem).filter((s) => s !== '').join(', ')
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Human-readable label for a JSON key: hyphens → spaces, camelCase split, title case. */
export function formatLittlePrinceFieldLabel(key: string): string {
  const s = key.trim()
  if (!s) {
    return ''
  }
  const lower = s.toLowerCase()
  if (lower === 'isbn13') {
    return 'ISBN13'
  }
  if (lower === 'isbn') {
    return 'ISBN'
  }
  if (lower === 'lpid') {
    return 'LPID'
  }
  if (s === 'count(Subtitles)') {
    return 'Count (Subtitles)'
  }
  if (lower === 'video_count') {
    return 'Count(Video)'
  }
  if (lower === 'file_count') {
    return 'Count(Files)'
  }
  if (lower === 'embedded_count') {
    return 'Count(Embedded Subs)'
  }
  if (lower === 'external_count') {
    return 'Count(External Subs)'
  }
  if (s === 'subtitles(display)') {
    return 'Subtitles'
  }
  if (lower === 'total_duration_seconds') {
    return 'Duration'
  }
  if (lower === 'total_size_bytes') {
    return 'Size'
  }
  if (lower === 'files') {
    return 'Files'
  }
  if (lower === 'scanned_at') {
    return 'Scanned At'
  }
  if (lower === 'asin') {
    return 'ASIN'
  }
  const noHyphens = s.replace(/-/g, ' ')
  const spaced = noHyphens.replace(/([a-z])([A-Z])/g, '$1 $2')
  return spaced
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      if (w.toLowerCase() === 'id') {
        return 'ID'
      }
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
    })
    .join(' ')
}

/** Case-insensitive match on JSON key or formatted label (extra-fields dropdown filter). */
export function extraFieldKeyMatchesFilter(jsonKey: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) {
    return true
  }
  if (jsonKey.toLowerCase().includes(q)) {
    return true
  }
  return formatLittlePrinceFieldLabel(jsonKey).toLowerCase().includes(q)
}

/** One row in the Little Prince extra hover tooltip (includes original JSON key for catalog links). */
type LittlePrinceExtraLine = { label: string; content: string; jsonKey: string }

function formatExtraFieldDisplayValue(
  jsonKey: string,
  value: unknown,
  extra: Record<string, unknown> | null | undefined,
  languageCodeMap: LanguageCodeMap | null | undefined,
): string {
  if (jsonKey === 'subtitles') {
    const resolved = resolveLanguagesFromExtra(extra, languageCodeMap)
    if (resolved) {
      return resolved
    }
  }
  if (jsonKey === DYNAMIC_ITEM_ADDED_ON_KEY && typeof value === 'string') {
    const d = new Date(value)
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString(undefined, { dateStyle: 'medium' })
    }
  }
  const videoFormatted = formatVideoExtraFieldValue(jsonKey, value, languageCodeMap)
  if (videoFormatted != null) {
    return videoFormatted
  }
  return formatLittlePrinceExtraValue(value)
}

function formatLittlePrinceExtraLines(
  extra: Record<string, unknown> | null | undefined,
  languageCodeMap?: LanguageCodeMap | null,
): LittlePrinceExtraLine[] {
  if (extra == null || typeof extra !== 'object') {
    return []
  }
  const out: LittlePrinceExtraLine[] = []
  for (const [key, value] of Object.entries(extra)) {
    if (key === 'subtitles(display)') {
      continue
    }
    const content = formatExtraFieldDisplayValue(key, value, extra, languageCodeMap)
    if (content === '') {
      continue
    }
    out.push({ label: formatLittlePrinceFieldLabel(key), content, jsonKey: key })
  }
  return out
}

/** Digits after the last hyphen (PP-4277 → 4277), else trailing digit run. */
function lpidNumericSuffixForCatalog(lpidRaw: string): string | null {
  const s = lpidRaw.trim()
  const afterHyphen = s.match(/-(\d+)$/)
  if (afterHyphen) {
    return afterHyphen[1]
  }
  const tail = s.match(/(\d+)$/)
  return tail ? tail[1] : null
}

function littlePrinceExtraCatalogLinkHref(jsonKey: string, content: string): string | null {
  if (jsonKey === 'lpid') {
    const n = lpidNumericSuffixForCatalog(content)
    if (!n) {
      return null
    }
    return `https://petit-prince-collection.com/lang/show_livre.php?id=${encodeURIComponent(n)}`
  }
  if (jsonKey === 'tintenfassId') {
    const id = content.trim()
    if (!id) {
      return null
    }
    return `https://editiontintenfass.de/en/catalog/${encodeURIComponent(id)}`
  }
  return null
}

/** Plain "Label: value" lines (e.g. aria-label); use formatLittlePrinceExtraLines + rich tooltip for bold labels. */
function formatLittlePrinceExtraTooltip(
  extra: Record<string, unknown> | null | undefined,
  languageCodeMap?: LanguageCodeMap | null,
): string | null {
  const lines = formatLittlePrinceExtraLines(extra, languageCodeMap)
  return lines.length > 0 ? lines.map((l) => `${l.label}: ${l.content}`).join('\n') : null
}

function combineTooltipParts(...parts: Array<string | null | undefined>): string {
  return parts.filter((p): p is string => Boolean(p && p.trim())).join('\n\n')
}

function linkifyUrlAnchor(display: string, key: string | number): ReactNode {
  const href = normalizeUrlForHref(display.startsWith('http') ? display : `https://${display}`)
  return (
    <a
      key={key}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="search-results-lp-extra-tooltip-catalog-link"
      onClick={(e) => e.stopPropagation()}
    >
      <span className="search-results-lp-extra-tooltip-catalog-link-text">{display}</span>
      <PopOutIcon className="search-results-lp-extra-tooltip-catalog-link-icon" />
    </a>
  )
}

/**
 * Split plain text into fragments; substring that look like http(s) or www. URLs become links.
 * Whole-string http(s) values (common for S3 image URLs with spaces in the path) link in full.
 */
function linkifyTextWithUrls(text: string): ReactNode {
  const trimmed = text.trim()
  if (looksLikeStandaloneHttpUrl(trimmed)) {
    const display = trimUrlTrailingPunctuation(trimmed)
    if (display.length > 0) {
      return linkifyUrlAnchor(display, 'lp-url-whole')
    }
  }

  const re = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi
  const out: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let key = 0
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      out.push(text.slice(last, m.index))
    }
    const display = trimUrlTrailingPunctuation(m[0])
    if (display.length > 0) {
      out.push(linkifyUrlAnchor(display, `lp-url-${key++}`))
    }
    last = m.index + m[0].length
  }
  if (last < text.length) {
    out.push(text.slice(last))
  }
  return out.length === 0 ? text : <>{out}</>
}

function isPlaceholderThumb(url: unknown): boolean {
  if (!url || !String(url).trim()) return false
  const u = String(url).trim()
  return u === AMAZON_PLACEHOLDER_THUMB || u.includes('/no_image')
}

/** List view URL tooltip: place near pointer like a default OS/browser hint (offset from cursor, clamped to viewport). */
function listUrlTooltipPositionFromPointer(clientX: number, clientY: number): { left: number; top: number } {
  const offsetX = 10
  const offsetY = 18
  const margin = 8
  const estHeight = 72
  const maxWidth = 480
  let left = clientX + offsetX
  let top = clientY + offsetY
  if (typeof window === 'undefined') {
    return { left, top }
  }
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (left + maxWidth > vw - margin) {
    left = Math.max(margin, vw - margin - maxWidth)
  } else {
    left = Math.max(margin, left)
  }
  if (top + estHeight > vh - margin) {
    top = Math.max(margin, clientY - estHeight - 8)
  }
  top = Math.max(margin, Math.min(top, vh - margin - estHeight))
  return { left, top }
}

/** Viewport / grid-relative anchor for gallery URL tooltips (hover). */
function getUrlTooltipAnchor(
  cardEl: HTMLElement,
  gridEl: HTMLElement | null,
  isMobile: boolean
): { startX: number; startY: number; endX: number; endY: number; above: boolean } {
  const cardRect = cardEl.getBoundingClientRect()
  const startX = cardRect.left + cardRect.width / 2
  const startY = cardRect.top + cardRect.height / 2
  const tooltipApproxHalfHeight = 24
  let clampedEndX = startX
  let endY: number
  let above: boolean

  const vv = typeof window !== 'undefined' && window.visualViewport ? window.visualViewport : null
  const viewportHeight = vv ? vv.height : (window.innerHeight || document.documentElement.clientHeight || 0)
  const viewportTopOffset = vv ? vv.offsetTop : 0

  if (gridEl) {
    const gridRect = gridEl.getBoundingClientRect()
    const containerWidth = gridRect.width
    if (containerWidth > 0) {
      const maxTooltipFraction = 2 / 3
      const halfMaxWidth = (maxTooltipFraction * containerWidth) / 2
      const edgeMargin = 8
      const minCenter = gridRect.left + halfMaxWidth + edgeMargin
      const maxCenter = gridRect.right - halfMaxWidth - edgeMargin
      clampedEndX = Math.min(Math.max(startX, minCenter), maxCenter)
    }

    if (isMobile) {
      const marginAbove = 60
      const gapBelow = 4
      const viewportTopMargin = 8
      const viewportBottomMargin = 8

      let endYCandidate: number
      let useAbove = false

      if (viewportHeight > 0) {
        const preferredAboveCenterY = cardRect.top - tooltipApproxHalfHeight - marginAbove
        const tooltipTopIfAbove = preferredAboveCenterY - tooltipApproxHalfHeight

        if (tooltipTopIfAbove >= viewportTopMargin) {
          endYCandidate = preferredAboveCenterY
          useAbove = true
        } else {
          const preferredBelowCenterY = cardRect.bottom + tooltipApproxHalfHeight + gapBelow
          endYCandidate = preferredBelowCenterY
        }

        const minCenterY = viewportTopOffset + tooltipApproxHalfHeight + viewportTopMargin
        const maxCenterY = viewportTopOffset + viewportHeight - tooltipApproxHalfHeight - viewportBottomMargin
        endY = Math.min(Math.max(endYCandidate, minCenterY), maxCenterY)
        above = useAbove
      } else {
        const preferredBelowCenterY = cardRect.bottom + tooltipApproxHalfHeight + gapBelow
        endY = preferredBelowCenterY
        above = false
      }
    } else {
      const spaceAbove = cardRect.top - gridRect.top
      const showAbove = spaceAbove > 120
      const margin = 6
      if (showAbove) {
        endY = cardRect.top - tooltipApproxHalfHeight - margin
      } else {
        endY = cardRect.bottom + tooltipApproxHalfHeight + margin
      }
      above = showAbove
    }
  } else {
    const viewportTopMargin = 8
    const viewportBottomMargin = 8
    const marginAbove = 60
    const gapBelow = 4

    const preferredAboveCenterY = cardRect.top - tooltipApproxHalfHeight - marginAbove
    const tooltipTopIfAbove = preferredAboveCenterY - tooltipApproxHalfHeight

    let endYCandidate: number
    let useAbove = false

    if (tooltipTopIfAbove >= viewportTopMargin) {
      endYCandidate = preferredAboveCenterY
      useAbove = true
    } else {
      const preferredBelowCenterY = cardRect.bottom + tooltipApproxHalfHeight + gapBelow
      endYCandidate = preferredBelowCenterY
    }

    if (viewportHeight > 0) {
      const minCenterY = tooltipApproxHalfHeight + viewportTopMargin
      const maxCenterY = viewportHeight - tooltipApproxHalfHeight - viewportBottomMargin
      endY = Math.min(Math.max(endYCandidate, minCenterY), maxCenterY)
    } else {
      endY = endYCandidate
    }
    above = useAbove
  }

  return { startX, startY, endX: clampedEndX, endY, above }
}

function PopOutIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="currentColor" aria-hidden="true">
      <path d="M27,33H5a2,2,0,0,1-2-2V9A2,2,0,0,1,5,7H15V9H5V31H27V21h2V31A2,2,0,0,1,27,33Z" />
      <path d="M18,3a1,1,0,0,0,0,2H29.59L15.74,18.85a1,1,0,1,0,1.41,1.41L31,6.41V18a1,1,0,0,0,2,0V3Z" />
    </svg>
  )
}

/** Rich LP extra lines (bold labels, linkified URLs, catalog links)—shared by hover tooltip and lightbox. */
function LittlePrinceExtraLinesRich({ lines }: { lines: LittlePrinceExtraLine[] }) {
  return (
    <>
      {lines.map((line, i) => {
        const catalogHref = littlePrinceExtraCatalogLinkHref(line.jsonKey, line.content)
        return (
          <div key={i} className="search-results-lp-extra-tooltip-line">
            <strong className="search-results-lp-extra-tooltip-line-label">{`${line.label}:`}</strong>
            {/* NBSP: keep field name + value on the same line when the line wraps (no break right after ":"). */}
            {'\u00A0'}
            <span className="search-results-lp-extra-tooltip-line-value">
              <span className="search-results-lp-extra-tooltip-content">{linkifyTextWithUrls(line.content)}</span>
              {catalogHref ? (
                <>
                  {' '}
                  (
                  <a
                    href={catalogHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="search-results-lp-extra-tooltip-catalog-link"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="search-results-lp-extra-tooltip-catalog-link-text">Link</span>
                    <PopOutIcon className="search-results-lp-extra-tooltip-catalog-link-icon" />
                  </a>
                  )
                </>
              ) : null}
            </span>
          </div>
        )
      })}
    </>
  )
}

/** What the grid's cell and header renderers use of react-table's context. */
type CellInfo = { getValue: () => unknown; row: { original: SearchResultRow } }
type SortableColumn = { getIsSorted: () => false | 'asc' | 'desc' }

const textColumns = [
  {
    id: 'title',
    accessorKey: 'title',
    header: 'Title',
    cell: (info: CellInfo) => info.getValue() as ReactNode,
    size: 320,
    minSize: 48,
    maxSize: 1200,
  },
  {
    id: 'trove',
    accessorKey: 'trove',
    header: 'Trove',
    cell: (info: CellInfo) => info.getValue() as ReactNode,
    size: 64,
    minSize: 40,
    maxSize: 400,
  },
]

/**
 * Extra field map from a search row: {@link SearchResultRow.extraFields} (current API) or legacy
 * {@code littlePrinceItemExtra} so older responses and the lightbox/tooltips stay in sync.
 */
export function extraFieldsFromRow(row: SearchResultRow | undefined | null): Record<string, unknown> | null {
  if (!row) {
    return null
  }
  const asRecord = (v: unknown): Record<string, unknown> | null =>
    v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  const raw = row as Record<string, unknown>
  const base = asRecord(row.extraFields) ?? asRecord(raw.littlePrinceItemExtra)
  const merged: Record<string, unknown> = base ? { ...base } : {}
  if (merged.subtitles == null && raw.subtitles != null) {
    merged.subtitles = raw.subtitles
  }
  if (merged['subtitles(display)'] == null && raw['subtitles(display)'] != null) {
    merged['subtitles(display)'] = raw['subtitles(display)']
  }
  return Object.keys(merged).length > 0 ? merged : null
}

/** LP vendor ids: always listed in the extra-fields picker when any row is a Little Prince item. */
const LITTLE_PRINCE_EXTRA_FIELD_KEYS_ALWAYS_OFFERED = ['lpid', 'tintenfassId'] as const

/** Computed display fields — not offered as separate picker columns (see {@link formatLittlePrinceExtraLines}). */
const HIDDEN_EXTRA_FIELD_KEYS = new Set(['subtitles(display)'])

function isOfferedExtraFieldKey(key: string): boolean {
  return !HIDDEN_EXTRA_FIELD_KEYS.has(key)
}

/** Distinct extra-field JSON keys on the current rows, sorted for stable column order. */
export function collectExtraFieldKeysFromRows(rows: SearchResultRow[] | null | undefined): string[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    return []
  }
  const keys = new Set<string>()
  let hasLittlePrinceItem = false
  for (const row of rows) {
    if (row?.itemType === 'littlePrinceItem') {
      hasLittlePrinceItem = true
    }
    const ex = extraFieldsFromRow(row)
    if (!ex) {
      continue
    }
    for (const k of Object.keys(ex)) {
      if (isOfferedExtraFieldKey(k)) {
        keys.add(k)
      }
    }
  }
  if (hasLittlePrinceItem) {
    for (const k of LITTLE_PRINCE_EXTRA_FIELD_KEYS_ALWAYS_OFFERED) {
      keys.add(k)
    }
  }
  return [...keys].sort((a, b) => a.localeCompare(b))
}

/** API / server sort parameter for an extra JSON key (see {@link collectExtraFieldKeysFromRows}). */
export const GALLERY_EXTRA_SORT_PREFIX = 'extra:'

export function extraSortByParam(jsonKey: string): string {
  return `${GALLERY_EXTRA_SORT_PREFIX}${jsonKey}`
}

export function extraSortJsonKey(sortBy: string | null | undefined): string | null {
  if (!sortBy) {
    return null
  }
  if (!sortBy.toLowerCase().startsWith(GALLERY_EXTRA_SORT_PREFIX.toLowerCase())) {
    return null
  }
  const k = sortBy.slice(GALLERY_EXTRA_SORT_PREFIX.length).trim()
  return k || null
}

/** Maps persisted {@code sortBy} to the gallery sort control value (built-in or {@code extra:…}). */
export function gallerySortSelectValue(sortBy: string): string {
  if (sortBy === 'score' || sortBy === 'trove') {
    return sortBy
  }
  if (extraSortJsonKey(sortBy)) {
    return sortBy
  }
  return 'title'
}

export function defaultGallerySortDirForSortBy(sortBy: string): 'asc' | 'desc' {
  return sortBy === 'score' ? 'desc' : 'asc'
}

/** Full-set keys from the API, with current page fallback; includes the JSON key of the active extra sort if missing. */
export function mergeGalleryExtraSortKeys(
  availableFromApi: string[] | null | undefined,
  fallbackRows: SearchResultRow[] | null | undefined,
  effectiveSortBy: string
): string[] {
  const base = (Array.isArray(availableFromApi)
    ? [...availableFromApi]
    : collectExtraFieldKeysFromRows(fallbackRows)
  ).filter(isOfferedExtraFieldKey)
  const fromSort = extraSortJsonKey(effectiveSortBy)
  if (fromSort && !base.includes(fromSort)) {
    base.push(fromSort)
    base.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }
  return base
}

/** Extra-field key the server sets on dynamic trove items: when the item was added (ISO-8601 instant). */
export const DYNAMIC_ITEM_ADDED_ON_KEY = 'addedOn'

/** Extra-field columns shown automatically whenever present, so they are not offered in the picker. */
const AUTO_EXTRA_FIELD_KEYS: readonly string[] = [DYNAMIC_ITEM_ADDED_ON_KEY]

/** Extra-field keys to offer in the column picker (auto columns and the troves' default columns removed). */
export function pickableExtraFieldKeys(keys: string[], defaultColumns?: string[] | null): string[] {
  const shown = defaultColumns ?? []
  return keys.filter((k) => !AUTO_EXTRA_FIELD_KEYS.includes(k) && !shown.includes(k))
}

/**
 * List-view extra columns: the troves' declared default columns (API {@code defaultColumns}, in order), then auto
 * columns present anywhere in the full result set (API {@code availableExtraFieldKeys}, so they show on every page),
 * then the user's picks.
 */
export function gridExtraFieldKeys(
  selected: Iterable<string>,
  availableFromApi: string[] | null | undefined,
  fallbackRows: SearchResultRow[] | null | undefined,
  defaultColumns?: string[] | null
): string[] {
  const available = Array.isArray(availableFromApi) ? availableFromApi : collectExtraFieldKeysFromRows(fallbackRows)
  const declared = defaultColumns ?? []
  const auto = AUTO_EXTRA_FIELD_KEYS.filter((k) => available.includes(k) && !declared.includes(k))
  const shown = [...declared, ...auto]
  return [...shown, ...[...selected].filter((k) => !shown.includes(k))]
}

/** Built-in (title, score, trove) and extra-field sorts merged and ordered by display label. */
export function buildSortedGallerySortOptions(extraKeys: string[]): Array<{ value: string; label: string }> {
  const builtIn = [
    { value: 'title', label: 'Title' },
    { value: 'score', label: 'Score' },
    { value: 'trove', label: 'Trove' },
  ]
  const extra = extraKeys.map((k) => ({
    value: extraSortByParam(k),
    label: formatLittlePrinceFieldLabel(k),
  }))
  return [...builtIn, ...extra].sort((a, b) => {
    const c = a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    if (c !== 0) {
      return c
    }
    return a.value.localeCompare(b.value, undefined, { sensitivity: 'base' })
  })
}

/** Extra map for lightbox / tooltips (supports legacy field on the payload). */
function extraFieldsFromLightboxPayload(lb: LightboxPayload): Record<string, unknown> | null {
  const asRecord = (v: unknown): Record<string, unknown> | null =>
    v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  const rawExtra: unknown = lb.extraFields
  const fromPrimary = asRecord(rawExtra)
  if (fromPrimary) {
    return fromPrimary
  }
  const legacy = asRecord((lb as Record<string, unknown>).littlePrinceItemExtra)
  if (legacy) {
    return legacy
  }
  if (typeof rawExtra === 'string') {
    const t = rawExtra.trim()
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(t)
        return asRecord(parsed)
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * Build lightbox payload for any result row. Center image prefers {@link SearchResultRow.largeImageUrl}, then a non-placeholder {@link SearchResultRow.thumbnailUrl}.
 * Always returns a payload when the row is present so the lightbox can open even with no media.
 */
function rowToLightboxPayload(row: SearchResultRow | undefined | null): LightboxPayload | null {
  if (!row) return null
  const files = Array.isArray(row.files) ? row.files : []
  const pdfs = files.filter((u) => typeof u === 'string' && /\.pdf(\?|$)/i.test(u))
  const imageUrls = files.filter((u) => typeof u === 'string' && /\.(jpe?g|png|gif|webp|tiff?|bmp|svg)(\?|$)/i.test(u))
  const ebooks = files.filter((u) => typeof u === 'string' && /\.(mobi|epub)(\?|$)/i.test(u))
  const videos = files.filter((u) => typeof u === 'string' && /\.(mp4|m4v|avi|mov|mkv|webm|wmv|flv)(\?|$)/i.test(u))
  const audios = files.filter((u) => typeof u === 'string' && /\.(mp3|m4a|wav|ogg|flac|aac|wma)(\?|$)/i.test(u))
  const known = new Set([...pdfs, ...imageUrls, ...ebooks, ...videos, ...audios])
  const otherFiles = files.filter((u) => typeof u === 'string' && !known.has(u))
  const largeUrl =
    row.largeImageUrl && String(row.largeImageUrl).trim() ? String(row.largeImageUrl).trim() : null
  const thumbCandidate =
    row.thumbnailUrl && String(row.thumbnailUrl).trim() ? String(row.thumbnailUrl).trim() : null
  const imageUrl: string | null =
    largeUrl != null
      ? largeUrl
      : thumbCandidate != null && !isPlaceholderThumb(thumbCandidate)
        ? thumbCandidate
        : null

  const itemUrl = row.itemUrl && String(row.itemUrl).trim() ? row.itemUrl.trim() : null

  const troveName = row.trove != null && String(row.trove).trim() ? String(row.trove).trim() : null
  const itemType = row.itemType != null && String(row.itemType).trim() ? String(row.itemType).trim() : null

  return {
    id: row.id ?? null,
    troveId: row.troveId ?? null,
    imageUrl,
    pdfs,
    imageUrls,
    ebooks,
    videos,
    audios,
    otherFiles,
    itemUrl,
    rawSourceItem: row.rawSourceItem,
    itemType,
    trove: troveName,
    title: row.title ?? '',
    extraFields: extraFieldsFromRow(row),
  }
}

function getLightboxPayload(row: SearchResultRow | undefined | null) {
  return rowToLightboxPayload(row)
}

function getFileTypeTooltip(pdfs: string[], imageUrls: string[], ebooks: string[], videos: string[], audios: string[], otherFiles: string[], itemUrl: string | null, hasLargeImage: boolean): string | null {
  const labels = new Set()
  if (itemUrl && hasLargeImage) labels.add('Link')
  if (pdfs.length > 0) labels.add('PDF')
  imageUrls.forEach((u) => {
    const m = u.match(/\.(jpe?g|png|gif|webp|tiff?|bmp|svg)(\?|$)/i)
    if (m) labels.add(m[1].toUpperCase())
  })
  ebooks.forEach((u) => {
    const m = u.match(/\.(mobi|epub)(\?|$)/i)
    if (m) labels.add(m[1].toUpperCase())
  })
  videos.forEach((u) => {
    const m = u.match(/\.(mp4|m4v|avi|mov|mkv|webm|wmv|flv)(\?|$)/i)
    if (m) labels.add(m[1].toUpperCase())
  })
  audios.forEach((u) => {
    const m = u.match(/\.(mp3|m4a|wav|ogg|flac|aac|wma)(\?|$)/i)
    if (m) labels.add(m[1].toUpperCase())
  })
  otherFiles.forEach((u) => {
    const m = u.match(/\.([a-z0-9]+)(\?|$)/i)
    labels.add(m ? m[1].toUpperCase() : 'Other')
  })
  const list = [...labels].sort()
  if (itemUrl && !hasLargeImage) {
    const mediaPart = list.length > 0 ? ` · Media: ${list.join(', ')}` : ''
    return `Link: ${itemUrl}${mediaPart}`
  }
  return list.length > 0 ? `Media: ${list.join(', ')}` : null
}

function ThumbColumnHeader({ column }: { column: SortableColumn }) {
  const sorted = column.getIsSorted()
  return (
    <span className="grid-thumb-header-icons">
      <img src="/icons/tabler/hand-finger.svg" alt="" aria-hidden="true" className="grid-thumb-header-thumbs" />
      <img src={sorted === 'asc' ? '/icons/tabler/arrow-bar-to-up.svg' : '/icons/tabler/arrow-bar-to-down.svg'} alt="" aria-hidden="true" className="grid-thumb-header-direction" />
    </span>
  )
}

type LpExtraHoverHandlers = {
  onEnter: (lines: LittlePrinceExtraLine[], e: MouseEvent<HTMLElement>) => void
  onMove: (e: MouseEvent<HTMLElement>) => void
  onLeave: () => void
}

function thumbnailColumnDef(
  onThumbnailClick: (payload: LightboxPayload) => void,
  hasThumbnails = true,
  lpExtraHover: LpExtraHoverHandlers | null = null,
  languageCodeMap: LanguageCodeMap | null = null,
) {
  return {
    id: 'thumb',
    accessorKey: 'thumbnailUrl',
    header: ({ column }: { column: SortableColumn }) => <ThumbColumnHeader column={column} />,
    size: hasThumbnails ? 64 : 40,
    minSize: 32,
    maxSize: hasThumbnails ? 200 : 48,
    enableResizing: false,
    cell: (info: CellInfo) => {
      const row = info.row.original
      const url = info.getValue() as string | null | undefined
      const itemType = row?.itemType
      const largeUrl = row?.largeImageUrl
      const itemUrl = row?.itemUrl && String(row.itemUrl).trim() ? row.itemUrl.trim() : null
      const files = Array.isArray(row?.files) ? row.files : []
      const pdfs = files.filter((u) => typeof u === 'string' && /\.pdf(\?|$)/i.test(u))
      const imageUrls = files.filter((u) => typeof u === 'string' && /\.(jpe?g|png|gif|webp|tiff?|bmp|svg)(\?|$)/i.test(u))
      const ebooks = files.filter((u) => typeof u === 'string' && /\.(mobi|epub)(\?|$)/i.test(u))
      const videos = files.filter((u) => typeof u === 'string' && /\.(mp4|m4v|avi|mov|mkv|webm|wmv|flv)(\?|$)/i.test(u))
      const audios = files.filter((u) => typeof u === 'string' && /\.(mp3|m4a|wav|ogg|flac|aac|wma)(\?|$)/i.test(u))
      const known = new Set([...pdfs, ...imageUrls, ...ebooks, ...videos, ...audios])
      const otherFiles = files.filter((u) => typeof u === 'string' && !known.has(u))
      const isLittlePrince = itemType === 'littlePrinceItem'
      const thumbIsPlaceholder = isPlaceholderThumb(url)
      const showLinkIconInsteadOfThumb = isLittlePrince && (!url || thumbIsPlaceholder)
      const showLinkIconOnly = isLittlePrince && !url && itemUrl
      const hasThumbnailImage = isLittlePrince && url && !showLinkIconInsteadOfThumb
      const showNonLpThumb = !isLittlePrince && url && String(url).trim() && !thumbIsPlaceholder
      const fileTypeTooltip = getFileTypeTooltip(pdfs, imageUrls, ebooks, videos, audios, otherFiles, itemUrl, !!largeUrl)
      const rowExtras = extraFieldsFromRow(row)
      const lpLines = formatLittlePrinceExtraLines(rowExtras ?? undefined, languageCodeMap)
      const lpExtraPlain = formatLittlePrinceExtraTooltip(rowExtras ?? undefined, languageCodeMap)
      const payload = rowToLightboxPayload(row)
      const troveDefaultThumb = row?.troveId ? troveDefaultThumbnail(row.troveId) : undefined
      const linkIcon = troveDefaultThumb ? (
        <img src={troveDefaultThumb} alt="" className="search-thumb search-thumb-default" loading="lazy" />
      ) : (
        <span className="search-thumb-link-icon" aria-hidden="true">
          <PopOutIcon className="search-thumb-link-icon-img" />
        </span>
      )
      const defaultTitle = hasThumbnailImage || showNonLpThumb || showLinkIconOnly ? 'View full size' : 'View details'
      const thumbTitle =
        lpLines.length > 0
          ? fileTypeTooltip ?? defaultTitle
          : combineTooltipParts(lpExtraPlain, fileTypeTooltip) || defaultTitle
      const thumbAriaLabel = showLinkIconOnly
        ? 'Open link'
        : combineTooltipParts(lpExtraPlain, fileTypeTooltip) || defaultTitle
      return (
        <button
          type="button"
          className="search-thumb-btn"
          title={thumbTitle}
          onClick={() => payload && onThumbnailClick(payload)}
          onMouseEnter={lpLines.length > 0 && lpExtraHover ? (e) => lpExtraHover.onEnter(lpLines, e) : undefined}
          onMouseMove={lpLines.length > 0 && lpExtraHover ? (e) => lpExtraHover.onMove(e) : undefined}
          onMouseLeave={lpLines.length > 0 && lpExtraHover ? lpExtraHover.onLeave : undefined}
          aria-label={thumbAriaLabel}
        >
          {largeUrl && url && !thumbIsPlaceholder && isLittlePrince && (
            <span className="search-thumb-pop-icon" aria-hidden="true">↗</span>
          )}
          {isLittlePrince ? (
            showLinkIconInsteadOfThumb ? (
              linkIcon
            ) : url ? (
              <img
                src={normalizeUrlForHref(url)}
                alt=""
                className="search-thumb"
                loading="lazy"
              />
            ) : null
          ) : showNonLpThumb ? (
            <img
              src={normalizeUrlForHref(url)}
              alt=""
              className="search-thumb"
              loading="lazy"
            />
          ) : (
            linkIcon
          )}
        </button>
      )
    },
  }
}
const scoreColumn = {
  id: 'score',
  accessorKey: 'score',
  header: 'Score',
  cell: (info: CellInfo) => {
    const v = info.getValue()
    return typeof v === 'number' ? v.toFixed(2) : '—'
  },
  size: 84,
  minSize: 52,
  maxSize: 260,
  enableResizing: true,
}

const RAW_SOURCE_NOT_AVAILABLE = 'Raw Source Not Available'

export function rawSourceDisplay(rawSourceItem: unknown): string {
  return (rawSourceItem != null && rawSourceItem !== '') ? String(rawSourceItem) : RAW_SOURCE_NOT_AVAILABLE
}

function PencilIcon() {
  return (
    <svg className="search-results-delete-item-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function SearchResultsGrid({ data, sortBy = null, sortDir = 'asc', onSortChange, showScoreColumn = false, afterFilterSlot = null, viewMode = 'list', hideTroveInGallery = false, hideTroveInList = false, showPdfSashInGallery = false, showGalleryDecorations = true, isMobile = false, visibleExtraFieldKeys = null, titleFieldLabel = null, onFetchAllForCopy = null, currentPage, totalPages, onPrevPage = null, onNextPage = null, languageCodeMap = null, dirLinkedTroveIds = null, showDeleteItem = false, onDeleteItem = null, onEditItem = null, isItemEditable = null }: SearchResultsGridProps) {
  const [globalFilter, setGlobalFilter] = useState('')
  const [expandedFileRowIds, setExpandedFileRowIds] = useState<Set<string>>(() => new Set())
  const toggleFileRowExpanded = useCallback((rowKey: string) => {
    setExpandedFileRowIds((prev) => {
      const next = new Set(prev)
      if (next.has(rowKey)) {
        next.delete(rowKey)
      } else {
        next.add(rowKey)
      }
      return next
    })
  }, [])
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null)
  const [rawSourceLightbox, setRawSourceLightbox] = useState<{ title: string; rawSourceItem: string } | null>(null)
  const { copyFeedbackMessage, showCopyFeedback } = useCopyFeedback()
  const galleryClickTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const galleryLastClickRef = useRef<{ rowId: string | number | null; time: number }>({ rowId: null, time: 0 })
  const tableRowLastClickRef = useRef<{ rowId: string | number | null; time: number }>({ rowId: null, time: 0 })
  const [urlTooltipState, setUrlTooltipState] = useState<{ startX: number; startY: number; endX: number; endY: number; above: boolean; url: string } | null>(null)
  const urlTooltipLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const urlTooltipShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [listUrlTooltipState, setListUrlTooltipState] = useState<{
    left: number
    top: number
    url: string
  } | null>(null)
  const listUrlTooltipLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const listUrlTooltipShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const listUrlPointerRef = useRef({ x: 0, y: 0 })
  const [lpExtraRichTooltipState, setLpExtraRichTooltipState] = useState<{
    left: number
    top: number
    lines: LittlePrinceExtraLine[]
  } | null>(null)
  const lpExtraTooltipLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lpExtraTooltipShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lpExtraPointerRef = useRef({ x: 0, y: 0 })

  const handleLpExtraMouseEnter = useCallback(
    (lines: LittlePrinceExtraLine[], e: MouseEvent<HTMLElement>) => {
      if (lines.length === 0) {
        return
      }
      setListUrlTooltipState(null)
      lpExtraPointerRef.current = { x: e.clientX, y: e.clientY }
      if (lpExtraTooltipLeaveTimerRef.current) {
        clearTimeout(lpExtraTooltipLeaveTimerRef.current)
        lpExtraTooltipLeaveTimerRef.current = null
      }
      if (lpExtraTooltipShowTimerRef.current) {
        clearTimeout(lpExtraTooltipShowTimerRef.current)
        lpExtraTooltipShowTimerRef.current = null
      }
      lpExtraTooltipShowTimerRef.current = setTimeout(() => {
        const { x, y } = lpExtraPointerRef.current
        const { left, top } = listUrlTooltipPositionFromPointer(x, y)
        setLpExtraRichTooltipState({ left, top, lines })
      }, 500)
    },
    []
  )

  const handleLpExtraMouseMove = useCallback((e: MouseEvent<HTMLElement>) => {
    lpExtraPointerRef.current = { x: e.clientX, y: e.clientY }
  }, [])

  const handleLpExtraMouseLeave = useCallback(() => {
    if (lpExtraTooltipShowTimerRef.current) {
      clearTimeout(lpExtraTooltipShowTimerRef.current)
      lpExtraTooltipShowTimerRef.current = null
    }
    lpExtraTooltipLeaveTimerRef.current = setTimeout(() => {
      setLpExtraRichTooltipState(null)
    }, 150)
  }, [])

  const lpExtraHoverHandlers = useMemo<LpExtraHoverHandlers>(
    () => ({
      onEnter: handleLpExtraMouseEnter,
      onMove: handleLpExtraMouseMove,
      onLeave: handleLpExtraMouseLeave,
    }),
    [handleLpExtraMouseEnter, handleLpExtraMouseMove, handleLpExtraMouseLeave]
  )

  const closeLightbox = useCallback(() => setLightbox(null), [])
  const closeRawSourceLightbox = useCallback(() => setRawSourceLightbox(null), [])
  useEffect(() => {
    const active = lightbox || rawSourceLightbox
    if (!active) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { closeLightbox(); closeRawSourceLightbox() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, rawSourceLightbox, closeLightbox, closeRawSourceLightbox])

  useEffect(() => {
    if (lightbox || rawSourceLightbox) {
      setListUrlTooltipState(null)
      setLpExtraRichTooltipState(null)
    }
  }, [lightbox, rawSourceLightbox])

  useEffect(() => () => {
    if (listUrlTooltipShowTimerRef.current) clearTimeout(listUrlTooltipShowTimerRef.current)
    if (listUrlTooltipLeaveTimerRef.current) clearTimeout(listUrlTooltipLeaveTimerRef.current)
    if (lpExtraTooltipShowTimerRef.current) clearTimeout(lpExtraTooltipShowTimerRef.current)
    if (lpExtraTooltipLeaveTimerRef.current) clearTimeout(lpExtraTooltipLeaveTimerRef.current)
  }, [])

  useEffect(() => () => {
    if (galleryClickTimeoutRef.current) clearTimeout(galleryClickTimeoutRef.current)
  }, [])

  const hasThumbnails = useMemo(
    () => Array.isArray(data) && data.some((row) => row && row.itemType === 'littlePrinceItem' && (row.thumbnailUrl || (row.itemUrl && String(row.itemUrl).trim()))),
    [data]
  )
  // Hide the thumb column entirely in list mode when no row has an actual thumbnail image
  // or a per-trove default icon to fall back to.
  const hasAnyThumbnail = useMemo(
    () => Array.isArray(data) && data.some((row) => {
      if (!row) return false
      const url = row.thumbnailUrl
      if (url && String(url).trim() && !isPlaceholderThumb(url)) return true
      return Boolean(row.troveId && troveDefaultThumbnail(row.troveId))
    }),
    [data]
  )
  const hasResults = Array.isArray(data) && data.length > 0
  useEffect(() => {
    setExpandedFileRowIds(new Set())
  }, [data])

  const titleHeader = titleFieldLabel ? formatLittlePrinceFieldLabel(titleFieldLabel) : 'Title'
  const listTextColumns = useMemo(() => {
    const withTroveCol = hideTroveInList ? textColumns.filter((c) => c.id !== 'trove') : textColumns
    const base = withTroveCol.map((c) => (c.id === 'title' ? { ...c, header: titleHeader } : c))
    if (viewMode !== 'list') {
      return base
    }
    return base.map((col) => {
      if (col.id !== 'title') {
        return col
      }
      return {
        ...col,
        cell: (info: { getValue: () => unknown; row: { id: string; original: SearchResultRow } }) => {
          const row = info.row.original
          const expandableFiles = expandableFilesFromRow(row, extraFieldsFromRow(row))
          const rowKey = String(row.id ?? info.row.id)
          const canExpand = expandableFiles.length > 0
          const expanded = expandedFileRowIds.has(rowKey)
          return (
            <span className="grid-title-cell">
              {canExpand ? (
                <button
                  type="button"
                  className="grid-file-expand-btn"
                  aria-expanded={expanded}
                  aria-label={expanded ? 'Collapse files' : 'Expand files'}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleFileRowExpanded(rowKey)
                  }}
                >
                  <span className="grid-file-expand-icon" aria-hidden="true">{expanded ? '▼' : '▶'}</span>
                </button>
              ) : null}
              <span className="grid-title-text">{String(info.getValue() ?? '')}</span>
            </span>
          )
        },
      }
    })
  }, [hideTroveInList, viewMode, expandedFileRowIds, toggleFileRowExpanded, titleHeader])
  const extraFieldColumns = useMemo(() => {
    if (viewMode !== 'list' || !visibleExtraFieldKeys || visibleExtraFieldKeys.length === 0) {
      return []
    }
    return visibleExtraFieldKeys.map((jsonKey) => ({
      id: `extra:${jsonKey}`,
      accessorFn: (row: SearchResultRow) => {
        const ex = extraFieldsFromRow(row)
        return ex?.[jsonKey]
      },
      header: formatLittlePrinceFieldLabel(jsonKey),
      enableSorting: !!onSortChange,
      cell: (info: { getValue: () => unknown; row: { original: SearchResultRow } }) => {
        const v = info.getValue()
        const ex = extraFieldsFromRow(info.row.original)
        const text = formatExtraFieldDisplayValue(jsonKey, v, ex, languageCodeMap)
        if (!text) {
          return ''
        }
        return <span className="search-grid-extra-cell" title={text}>{text}</span>
      },
      size: 140,
      minSize: 36,
      maxSize: 520,
    }))
  }, [viewMode, visibleExtraFieldKeys, onSortChange, languageCodeMap])
  const rowHasItemActions = useCallback(
    (row: SearchResultRow) => showDeleteItem && onDeleteItem != null && (!isItemEditable || isItemEditable(row)),
    [showDeleteItem, onDeleteItem, isItemEditable],
  )
  const anyRowHasItemActions = useMemo(
    () => Array.isArray(data) && data.some((row) => row && rowHasItemActions(row)),
    [data, rowHasItemActions],
  )
  const deleteItemColumn = useMemo(() => {
    if (!anyRowHasItemActions || !onDeleteItem) {
      return null
    }
    return {
      id: 'deleteItem',
      header: '',
      enableSorting: false,
      size: onEditItem ? 64 : 36,
      minSize: onEditItem ? 60 : 32,
      maxSize: onEditItem ? 72 : 40,
      cell: (info: { row: { original: SearchResultRow } }) => !rowHasItemActions(info.row.original) ? null : (
        <span className="search-results-item-actions">
          <button
            type="button"
            className="search-results-delete-item-btn"
            title="Delete item"
            aria-label="Delete item"
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onDeleteItem(info.row.original)
            }}
          >
            <img src="/icons/tabler/trash.svg" alt="" className="search-results-delete-item-icon" />
          </button>
          {onEditItem && (
            <button
              type="button"
              className="search-results-delete-item-btn"
              title="Edit item"
              aria-label="Edit item"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onEditItem(info.row.original)
              }}
            >
              <PencilIcon />
            </button>
          )}
        </span>
      ),
    }
  }, [anyRowHasItemActions, rowHasItemActions, onDeleteItem, onEditItem])

  const baseColumns = useMemo(
    () => [
      ...(deleteItemColumn ? [deleteItemColumn] : []),
      ...(hasAnyThumbnail ? [thumbnailColumnDef((payload) => {
        setLightbox(payload)
      }, hasThumbnails, lpExtraHoverHandlers, languageCodeMap)] : []),
      ...listTextColumns,
      ...extraFieldColumns,
    ],
    [deleteItemColumn, hasAnyThumbnail, hasThumbnails, listTextColumns, lpExtraHoverHandlers, extraFieldColumns, languageCodeMap]
  )
  const columns = useMemo(
    () => (showScoreColumn ? [...baseColumns, scoreColumn] : baseColumns),
    [baseColumns, showScoreColumn]
  )
  const sorting = useMemo(
    () => (sortBy ? [{ id: sortBy, desc: sortDir === 'desc' }] : []),
    [sortBy, sortDir]
  )

  const table = useTable({
    features: gridTableFeatures,
    data: data ?? [],
    columns,
    state: {
      sorting,
      globalFilter,
    },
    onSortingChange: (updater) => {
      if (typeof updater !== 'function' || !onSortChange) return
      const next = updater(sorting)
      if (next.length > 0) {
        onSortChange(next[0].id, next[0].desc ? 'desc' : 'asc')
      } else {
        onSortChange(null, 'asc')
      }
    },
    onGlobalFilterChange: setGlobalFilter,
    manualSorting: true,
    enableSortingRemoval: false,
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    defaultColumn: { minSize: 40, maxSize: 1200 },
  })

  const columnSizeVars = useMemo(() => {
    const headers = table.getFlatHeaders()
    const vars: Record<string, string> = {}
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i]
      vars[`--header-${header.id}-size`] = `${header.getSize()}px`
      vars[`--col-${header.column.id}-size`] = `${header.column.getSize()}px`
    }
    return vars
    // `columns` must stay a dependency: its defs (e.g. the thumb column's size/maxSize,
    // which change with `hasThumbnails`) can change between searches without touching
    // columnSizing state, and these vars are what actually size the rendered <col>/<th>.
  }, [table.state.columnResizing, table.state.columnSizing, columns])

  const filteredRowsForGallery = useMemo(() => {
    const rows = data ?? []
    const q = (globalFilter || '').trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) => {
      const title = (row?.title ?? '').toLowerCase()
      const trove = (row?.trove ?? '').toLowerCase()
      return title.includes(q) || trove.includes(q)
    })
  }, [data, globalFilter])

  const showGallery = viewMode === 'gallery'

  const rowsForCopy = useMemo(
    () => (showGallery
      ? filteredRowsForGallery
      : table.getFilteredRowModel().rows.map((row) => row.original)),
    [showGallery, filteredRowsForGallery, table],
  )

  const copyText = async (text: string): Promise<boolean> => {
    if (!text || !navigator?.clipboard?.writeText) {
      return false
    }
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Ignore clipboard errors; button is a convenience action.
      return false
    }
  }

  const toCsvCell = (value: unknown): string => {
    const s = String(value ?? '')
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }

  const toTsvCell = (value: unknown): string => String(value ?? '').replace(/[\t\n\r]+/g, ' ')

  /** Returns the full result set when available via onFetchAllForCopy; falls back to the current page. */
  const resolveRowsForCopy = async (): Promise<SearchResultRow[]> => {
    if (onFetchAllForCopy) {
      try {
        const all = await onFetchAllForCopy()
        if (all) return all
      } catch {
        // fall through to current page
      }
    }
    return rowsForCopy
  }

  const buildDelimitedTable = (rows: SearchResultRow[], delimiter: ',' | '\t'): string => {
    const extraKeys = viewMode === 'list' ? (visibleExtraFieldKeys ?? []) : []
    const headers = [titleHeader, 'Trove', ...(showScoreColumn ? ['Score'] : []), ...extraKeys.map((k) => formatLittlePrinceFieldLabel(k))]
    const encode = delimiter === ',' ? toCsvCell : toTsvCell
    const lines = [headers.map(encode).join(delimiter)]
    for (const row of rows) {
      const baseCells: Array<string | number> = [
        (row?.title ?? '').trim(),
        row?.trove ?? row?.troveId ?? '',
      ]
      if (showScoreColumn) {
        baseCells.push(typeof row?.score === 'number' ? row.score.toFixed(2) : '')
      }
      const rowExtra = extraFieldsFromRow(row)
      const extras = extraKeys.map((k) => formatExtraFieldDisplayValue(k, rowExtra?.[k], rowExtra, languageCodeMap))
      lines.push([...baseCells, ...extras].map(encode).join(delimiter))
    }
    return lines.join('\n')
  }

  const handleCopyTitles = async () => {
    const rows = await resolveRowsForCopy()
    const text = rows
      .map((row) => (row?.title ?? '').trim())
      .filter((title) => title.length > 0)
      .join('\n')
    if (await copyText(text)) {
      showCopyFeedback('Copied titles to the clipboard.')
    }
  }

  const handleCopyCsv = async () => {
    if (await copyText(buildDelimitedTable(await resolveRowsForCopy(), ','))) {
      showCopyFeedback('Copied a CSV table to the clipboard.')
    }
  }

  const handleCopyTsv = async () => {
    if (await copyText(buildDelimitedTable(await resolveRowsForCopy(), '\t'))) {
      showCopyFeedback('Copied a TSV table to the clipboard.')
    }
  }

  const [showBackToTop, setShowBackToTop] = useState(false)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const [backToTopCenterX, setBackToTopCenterX] = useState<number | null>(null)
  const scrollContainerRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = gridRef.current
    const scrollContainer = (el?.closest('.main') ?? null) as HTMLElement | null
    scrollContainerRef.current = scrollContainer
    const threshold = 200
    const getScrollTop = () => (scrollContainer ? scrollContainer.scrollTop : window.scrollY)
    const onScroll = () => setShowBackToTop(getScrollTop() > threshold)
    onScroll()
    if (scrollContainer) {
      scrollContainer.addEventListener('scroll', onScroll, { passive: true })
      return () => scrollContainer.removeEventListener('scroll', onScroll)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const updateCenter = () => {
      const rect = el.getBoundingClientRect()
      setBackToTopCenterX(rect.left + rect.width / 2)
    }
    updateCenter()
    const ro = new ResizeObserver(updateCenter)
    ro.observe(el)
    window.addEventListener('resize', updateCenter)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updateCenter)
    }
  }, [showGallery])

  return (
    <div className="search-results-grid" ref={gridRef}>
      {urlTooltipState && showGallery && (
        <div
          className={`search-results-gallery-url-tooltip search-results-gallery-url-tooltip--centered${urlTooltipState.above ? ' search-results-gallery-url-tooltip--above' : ' search-results-gallery-url-tooltip--below'}`}
          style={{
            ['--tooltip-start-x' as string]: `${urlTooltipState.startX}px`,
            ['--tooltip-start-y' as string]: `${urlTooltipState.startY}px`,
            ['--tooltip-end-x' as string]: `${urlTooltipState.endX}px`,
            ['--tooltip-end-y' as string]: `${urlTooltipState.endY}px`,
          }}
          onMouseEnter={() => {
            if (urlTooltipLeaveTimerRef.current) {
              clearTimeout(urlTooltipLeaveTimerRef.current)
              urlTooltipLeaveTimerRef.current = null
            }
          }}
          onMouseLeave={() => setUrlTooltipState(null)}
        >
          Open{' '}
          <a
            href={normalizeUrlForHref(urlTooltipState.url)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {urlTooltipState.url}
          </a>
        </div>
      )}
      {listUrlTooltipState && !showGallery && (
        <div
          className="search-results-list-url-tooltip"
          style={{
            left: listUrlTooltipState.left,
            top: listUrlTooltipState.top,
          }}
          onMouseEnter={() => {
            if (listUrlTooltipLeaveTimerRef.current) {
              clearTimeout(listUrlTooltipLeaveTimerRef.current)
              listUrlTooltipLeaveTimerRef.current = null
            }
          }}
          onMouseLeave={() => setListUrlTooltipState(null)}
        >
          <a
            href={normalizeUrlForHref(listUrlTooltipState.url)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {listUrlTooltipState.url}
          </a>
        </div>
      )}
      {lpExtraRichTooltipState && (
        <div
          className="search-results-lp-extra-tooltip"
          style={{
            left: lpExtraRichTooltipState.left,
            top: lpExtraRichTooltipState.top,
          }}
          onMouseEnter={() => {
            if (lpExtraTooltipLeaveTimerRef.current) {
              clearTimeout(lpExtraTooltipLeaveTimerRef.current)
              lpExtraTooltipLeaveTimerRef.current = null
            }
          }}
          onMouseLeave={() => setLpExtraRichTooltipState(null)}
        >
          <LittlePrinceExtraLinesRich lines={lpExtraRichTooltipState.lines} />
        </div>
      )}
      {rawSourceLightbox && (() => {
        const rawSourceContent = (
          <div
            className="search-raw-source-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label="Raw source"
            onClick={closeRawSourceLightbox}
          >
            <button type="button" className="search-thumb-lightbox-close" onClick={closeRawSourceLightbox} aria-label="Close">×</button>
            <div className="search-raw-source-lightbox-content" onClick={(e) => e.stopPropagation()}>
              {rawSourceLightbox.title && (
                <div className="search-thumb-lightbox-title">
                  {rawSourceLightbox.title}
                </div>
              )}
              <pre className="search-raw-source-lightbox-pre">{rawSourceDisplay(rawSourceLightbox.rawSourceItem)}</pre>
            </div>
            <div className="search-raw-source-lightbox-footer" onClick={(e) => e.stopPropagation()}>
              <div className="search-thumb-lightbox-raw-wrap">
                <span className="search-thumb-lightbox-raw-btn search-thumb-lightbox-raw-btn--label" aria-hidden="true">RAW</span>
              </div>
            </div>
          </div>
        )
        return isMobile && typeof document !== 'undefined'
          ? createPortal(rawSourceContent, document.body)
          : rawSourceContent
      })()}
      {lightbox && (() => {
        const lpExtraLines = formatLittlePrinceExtraLines(extraFieldsFromLightboxPayload(lightbox) ?? undefined, languageCodeMap)
        const hasLpExtra = lpExtraLines.length > 0
        const hasLightboxImage = Boolean(lightbox.imageUrl && String(lightbox.imageUrl).trim())
        const desktopLpExtraBesideImage = !isMobile && hasLpExtra && hasLightboxImage

        const lightboxContent = (
          <div
            className="search-thumb-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label="Image full size"
            onClick={closeLightbox}
          >
            <button type="button" className="search-thumb-lightbox-close" onClick={closeLightbox} aria-label="Close">×</button>
            <div
              className={
                desktopLpExtraBesideImage
                  ? 'search-thumb-lightbox-content search-thumb-lightbox-content--lp-extra-beside-image'
                  : 'search-thumb-lightbox-content'
              }
              onClick={(e) => e.stopPropagation()}
            >
              {lightbox.title && (
                <div className="search-thumb-lightbox-title">
                  {lightbox.title}
                </div>
              )}
              {(() => {
                const typeLabel = formatItemTypeForLightbox(lightbox.itemType)
                const troveLabel = lightbox.trove != null ? String(lightbox.trove).trim() : ''
                if (!typeLabel && !troveLabel) return null
                return (
                  <div className="search-thumb-lightbox-description">
                    {typeLabel && troveLabel ? (
                      <>
                        {'A '}
                        <strong>{typeLabel}</strong>
                        {" from the '"}
                        <strong>{troveLabel}</strong>
                        {"' trove"}
                      </>
                    ) : typeLabel ? (
                      <strong>{typeLabel}</strong>
                    ) : (
                      <>
                        <strong>{troveLabel}</strong>
                        {' trove'}
                      </>
                    )}
                  </div>
                )
              })()}
              <div className="search-thumb-lightbox-source-info">
                  {lightbox.id && (
                    <div className="search-thumb-lightbox-source-info-row">
                      <span className="search-thumb-lightbox-source-info-label">ID</span>
                      <span className="search-thumb-lightbox-source-info-value">{lightbox.id}</span>
                    </div>
                  )}
                  {lightbox.troveId && (
                    <div className="search-thumb-lightbox-source-info-row">
                      <span className="search-thumb-lightbox-source-info-label">Trove ID</span>
                      <span className="search-thumb-lightbox-source-info-value">{lightbox.troveId}</span>
                    </div>
                  )}
                  {lightbox.itemUrl && (
                    <div className="search-thumb-lightbox-source-info-row">
                      <span className="search-thumb-lightbox-source-info-label">URL</span>
                      <a
                        className="search-thumb-lightbox-source-info-value search-thumb-lightbox-source-info-link"
                        href={normalizeUrlForHref(lightbox.itemUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {lightbox.itemUrl}
                      </a>
                    </div>
                  )}
                  {!lightbox.id && !lightbox.troveId && !lightbox.itemUrl && !hasLpExtra && (
                    <div className="search-thumb-lightbox-source-info-row search-thumb-lightbox-source-info-empty">
                      No further source information available for this item.
                    </div>
                  )}
              </div>
              {desktopLpExtraBesideImage ? (
                <div className="search-thumb-lightbox-media-panel">
                  <div className="search-thumb-lightbox-media-panel-image">
                    <img src={normalizeUrlForHref(lightbox.imageUrl!)} alt="" />
                  </div>
                  <div className="search-thumb-lightbox-media-panel-extra">
                    <div className="search-results-lp-extra-tooltip search-results-lp-extra-tooltip--in-lightbox search-results-lp-extra-tooltip--in-lightbox--beside-image">
                      <LittlePrinceExtraLinesRich lines={lpExtraLines} />
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {hasLpExtra ? (
                    <div className="search-results-lp-extra-tooltip search-results-lp-extra-tooltip--in-lightbox">
                      <LittlePrinceExtraLinesRich lines={lpExtraLines} />
                    </div>
                  ) : null}
                  {hasLightboxImage ? <img src={normalizeUrlForHref(lightbox.imageUrl!)} alt="" /> : null}
                </>
              )}
            </div>
            <div className="search-thumb-lightbox-footer" onClick={(e) => e.stopPropagation()}>
              <div className="search-thumb-lightbox-footer-main">
                {Array.isArray(lightbox.imageUrls) &&
                  lightbox.imageUrls.map((imgUrl) => (
                    <a
                      key={imgUrl}
                      href={normalizeUrlForHref(imgUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="search-thumb-lightbox-thumb"
                      aria-label="Open image"
                    >
                      <img src={normalizeUrlForHref(imgUrl)} alt="" />
                    </a>
                  ))}
                {Array.isArray(lightbox.pdfs) &&
                  (lightbox.pdfs ?? []).map((url, idx) => (
                    <a key={url} href={normalizeUrlForHref(url)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                      {(lightbox.pdfs?.length ?? 0) > 1 ? `PDF ${idx + 1}` : 'PDF'}
                    </a>
                  ))}
                {Array.isArray(lightbox.ebooks) &&
                  lightbox.ebooks.map((url) => (
                    <a key={url} href={normalizeUrlForHref(url)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                      {(/\.epub(\?|$)/i.test(url) ? 'EPUB' : 'MOBI')}
                    </a>
                  ))}
                {Array.isArray(lightbox.videos) &&
                  lightbox.videos.map((url) => {
                    const ext = (url.match(/\.([a-z0-9]+)(\?|$)/i) || [])[1] || 'video'
                    return (
                      <a key={url} href={normalizeUrlForHref(url)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                        {ext.toUpperCase()}
                      </a>
                    )
                  })}
                {Array.isArray(lightbox.audios) &&
                  lightbox.audios.map((url) => {
                    const ext = (url.match(/\.([a-z0-9]+)(\?|$)/i) || [])[1] || 'audio'
                    return (
                      <a key={url} href={normalizeUrlForHref(url)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                        {ext.toUpperCase()}
                      </a>
                    )
                  })}
                {Array.isArray(lightbox.otherFiles) &&
                  lightbox.otherFiles.map((url) => {
                    const ext = (url.match(/\.([a-z0-9]+)(\?|$)/i) || [])[1] || 'file'
                    return (
                      <a key={url} href={normalizeUrlForHref(url)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                        {ext.toUpperCase()}
                      </a>
                    )
                  })}
                {lightbox.itemUrl && (
                  <a href={normalizeUrlForHref(lightbox.itemUrl)} target="_blank" rel="noopener noreferrer" className="search-thumb-file-link">
                    Link
                  </a>
                )}
              </div>
              <div className="search-thumb-lightbox-raw-wrap">
                {(lightbox.rawSourceItem != null && lightbox.rawSourceItem !== '') && (
                  <button
                    type="button"
                    className="search-thumb-lightbox-raw-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      closeLightbox()
                      setRawSourceLightbox({ title: lightbox.title ?? '', rawSourceItem: rawSourceDisplay(lightbox.rawSourceItem) })
                    }}
                    aria-label="View raw source"
                  >
                    RAW
                  </button>
                )}
              </div>
            </div>
          </div>
        )
        return isMobile && typeof document !== 'undefined'
          ? createPortal(lightboxContent, document.body)
          : lightboxContent
      })()}
      {hasResults && (
        <div className="grid-toolbar">
          <div className="search-results-copy-actions">
            <button
              type="button"
              className="search-results-copy-btn"
              onClick={() => {
                void handleCopyTitles()
              }}
            >
              <svg
                className="search-results-copy-icon"
                viewBox="0 0 24 24"
                width="16"
                height="16"
                aria-hidden="true"
                focusable="false"
              >
                <rect x="9" y="3" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
                <rect x="4" y="8" width="11" height="13" rx="2" ry="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
              </svg>
              Copy Titles
            </button>
            <button
              type="button"
              className="search-results-copy-btn"
              onClick={() => {
                void handleCopyCsv()
              }}
            >
              <svg
                className="search-results-copy-icon"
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
              className="search-results-copy-btn"
              onClick={() => {
                void handleCopyTsv()
              }}
            >
              <svg
                className="search-results-copy-icon"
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
          <div className="grid-filter-wrap">
            <input
              type="search"
              placeholder="Filter this page"
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setGlobalFilter('') } }}
              className="grid-filter-input"
            />
            {globalFilter && (
              <button
                type="button"
                className="grid-filter-clear"
                onClick={() => setGlobalFilter('')}
                aria-label="Clear filter"
              >
                ×
              </button>
            )}
          </div>
          {afterFilterSlot}
        </div>
      )}
      {showGallery ? (
        <div className="search-results-gallery">
          {filteredRowsForGallery.length === 0 ? (
            <p className="search-results-gallery-empty">{globalFilter ? 'No rows match the filter.' : 'No items.'}</p>
          ) : (
            filteredRowsForGallery.map((row, idx) => {
              const payload = getLightboxPayload(row)
              const thumbUrl = row?.thumbnailUrl
              const thumbIsPlaceholder = isPlaceholderThumb(thumbUrl)
              const hasImage = thumbUrl && !thumbIsPlaceholder && row?.itemType === 'littlePrinceItem'
              const showLinkIcon = row?.itemType === 'littlePrinceItem' && (!thumbUrl || thumbIsPlaceholder)
              const troveDefaultThumb = row?.troveId ? troveDefaultThumbnail(row.troveId) : undefined
              const title = row?.title ?? ''
              const trove = row?.trove ?? ''
              const files = Array.isArray(row?.files) ? row.files : []
              const pdfs = files.filter((u) => typeof u === 'string' && /\.pdf(\?|$)/i.test(u))
              const audios = files.filter((u) => typeof u === 'string' && /\.(mp3|m4a|wav|ogg|flac|aac|wma)(\?|$)/i.test(u))
              const videos = files.filter((u) => typeof u === 'string' && /\.(mp4|webm|mov|avi|mkv|m4v|ogv|wmv)(\?|$)/i.test(u))
              const hasPdf = pdfs.length > 0
              const textFiles = files.filter((u) => typeof u === 'string' && /\.(mobi|epub|txt|doc|docx|rtf|odt)(\?|$)/i.test(u))
              const hasTextNotPdf = textFiles.length > 0
              const hasAudio = audios.length > 0
              const hasVideo = videos.length > 0
              const openSashFile = (e: SyntheticEvent, url: string | undefined) => {
                e.preventDefault()
                e.stopPropagation()
                if (url) window.open(normalizeUrlForHref(url), '_blank', 'noopener,noreferrer')
              }
              const isPdf = (u: string) => typeof u === 'string' && /\.pdf(\?|$)/i.test(u)
              const isAudio = (u: string) => typeof u === 'string' && /\.(mp3|m4a|wav|ogg|flac|aac|wma)(\?|$)/i.test(u)
              const isVideo = (u: string) => typeof u === 'string' && /\.(mp4|webm|mov|avi|mkv|m4v|ogv|wmv)(\?|$)/i.test(u)
              const otherFileExts = new Set()
              files.forEach((u) => {
                if (typeof u !== 'string' || isPdf(u) || isAudio(u) || isVideo(u)) return
                const m = u.match(/\.([a-z0-9]+)(\?|$)/i)
                if (m) otherFileExts.add(m[1].toUpperCase())
              })
              const otherFileTypesList = [...otherFileExts].sort()
              const galleryLinkIcon = (
                <span className="search-results-gallery-card-link-icon" aria-hidden="true">
                  <PopOutIcon className="search-results-gallery-card-link-icon-img" />
                </span>
              )
              const rawSourceItem = row?.rawSourceItem
              const openRawSource = (e: MouseEvent<HTMLElement>) => {
                e.preventDefault()
                e.stopPropagation()
                if (galleryClickTimeoutRef.current) {
                  clearTimeout(galleryClickTimeoutRef.current)
                  galleryClickTimeoutRef.current = null
                }
                setLightbox(null)
                setRawSourceLightbox({ title, rawSourceItem: rawSourceDisplay(rawSourceItem) })
              }
              const showUrlTooltip = payload?.itemUrl && !payload?.imageUrl
              const rowExtras = extraFieldsFromRow(row)
              const lpLines = formatLittlePrinceExtraLines(rowExtras ?? undefined, languageCodeMap)
              const lpExtraPlain = formatLittlePrinceExtraTooltip(rowExtras ?? undefined, languageCodeMap)
              const galleryCardTitle =
                showUrlTooltip
                  ? undefined
                  : lpLines.length > 0
                    ? undefined
                    : payload
                      ? 'View full size'
                      : undefined
              const galleryAriaLabel = payload
                ? showUrlTooltip
                  ? `Open ${payload.itemUrl}`
                  : lpExtraPlain || 'View full size'
                : undefined
              const handleUrlTooltipEnter = (e: MouseEvent<HTMLElement>) => {
                if (!showUrlTooltip) return
                setLpExtraRichTooltipState(null)
                if (urlTooltipLeaveTimerRef.current) {
                  clearTimeout(urlTooltipLeaveTimerRef.current)
                  urlTooltipLeaveTimerRef.current = null
                }
                if (urlTooltipShowTimerRef.current) {
                  clearTimeout(urlTooltipShowTimerRef.current)
                  urlTooltipShowTimerRef.current = null
                }
                const cardEl = e.currentTarget
                urlTooltipShowTimerRef.current = setTimeout(() => {
                  const anchor = getUrlTooltipAnchor(cardEl, gridRef.current, isMobile)
                  setUrlTooltipState({
                    url: payload.itemUrl ?? '',
                    ...anchor,
                  })
                }, 500)
              }
              const handleUrlTooltipLeave = () => {
                if (urlTooltipShowTimerRef.current) {
                  clearTimeout(urlTooltipShowTimerRef.current)
                  urlTooltipShowTimerRef.current = null
                }
                urlTooltipLeaveTimerRef.current = setTimeout(() => setUrlTooltipState(null), 150)
              }
              return (
                <div
                  key={row.id ?? idx}
                  className="search-results-gallery-card-wrap"
                  onMouseEnter={
                    showUrlTooltip
                      ? handleUrlTooltipEnter
                      : lpLines.length > 0
                        ? (e) => handleLpExtraMouseEnter(lpLines, e)
                        : undefined
                  }
                  onMouseMove={showUrlTooltip ? undefined : lpLines.length > 0 ? handleLpExtraMouseMove : undefined}
                  onMouseLeave={showUrlTooltip ? handleUrlTooltipLeave : lpLines.length > 0 ? handleLpExtraMouseLeave : undefined}
                >
                  {rowHasItemActions(row) && onDeleteItem && (
                    <button
                      type="button"
                      className="search-results-delete-item-btn search-results-delete-item-btn--gallery"
                      title="Delete item"
                      aria-label="Delete item"
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        onDeleteItem(row)
                      }}
                    >
                      <img src="/icons/tabler/trash.svg" alt="" className="search-results-delete-item-icon" />
                    </button>
                  )}
                  {rowHasItemActions(row) && onEditItem && (
                    <button
                      type="button"
                      className="search-results-delete-item-btn search-results-delete-item-btn--gallery search-results-edit-item-btn--gallery"
                      title="Edit item"
                      aria-label="Edit item"
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        onEditItem(row)
                      }}
                    >
                      <PencilIcon />
                    </button>
                  )}
                  <div
                    role="button"
                    tabIndex={0}
                    className={`search-results-gallery-card${hideTroveInGallery ? ' search-results-gallery-card--title-wraps' : ''}`}
                    onClick={() => {
                      const now = Date.now()
                      const rowId = row.id ?? idx
                      const last = galleryLastClickRef.current
                      const isDoubleClick = last.rowId === rowId && (now - last.time) < 400
                      galleryLastClickRef.current = { rowId, time: now }

                      if (isDoubleClick) {
                        if (galleryClickTimeoutRef.current) {
                          clearTimeout(galleryClickTimeoutRef.current)
                          galleryClickTimeoutRef.current = null
                        }
                        setLightbox(null)
                        setRawSourceLightbox({ title: title ?? '', rawSourceItem: rawSourceDisplay(rawSourceItem) })
                        return
                      }

                      if (galleryClickTimeoutRef.current) {
                        clearTimeout(galleryClickTimeoutRef.current)
                        galleryClickTimeoutRef.current = null
                      }
                      const next = { ...payload, title }
                      galleryClickTimeoutRef.current = setTimeout(() => {
                        galleryClickTimeoutRef.current = null
                        setLightbox(next)
                      }, 400)
                    }}
                    onDoubleClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      openRawSource(e)
                    }}
                    title={galleryCardTitle}
                    aria-label={galleryAriaLabel}
                  >
                  <span className="search-results-gallery-card-image">
                    {hasImage ? (
                      <img src={typeof thumbUrl === 'string' ? normalizeUrlForHref(thumbUrl) : ''} alt="" loading="lazy" />
                    ) : troveDefaultThumb ? (
                      <span className="search-results-gallery-card-default-icon" aria-hidden="true">
                        <img src={troveDefaultThumb} alt="" loading="lazy" className="search-results-gallery-card-default-icon-img" />
                      </span>
                    ) : showLinkIcon ? (
                      galleryLinkIcon
                    ) : (
                      <span className="search-results-gallery-card-placeholder" aria-hidden="true">
                        {typeof title === 'string' && title ? title.charAt(0).toUpperCase() : '?'}
                      </span>
                    )}
                    {showGalleryDecorations && showPdfSashInGallery && hasPdf && (
                      <span
                        className="search-results-gallery-card-pdf-sash"
                        role="button"
                        tabIndex={0}
                        aria-label="Open PDF"
                        onClick={(e) => openSashFile(e, pdfs[0])}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSashFile(e, pdfs[0]) } }}
                      >
                        <img src="/icons/tabler/file-type-pdf.svg" alt="" />
                      </span>
                    )}
                    {showGalleryDecorations && showPdfSashInGallery && hasTextNotPdf && !hasPdf && (
                      <span
                        className="search-results-gallery-card-pdf-sash"
                        role="button"
                        tabIndex={0}
                        aria-label="Open file"
                        onClick={(e) => openSashFile(e, textFiles[0])}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSashFile(e, textFiles[0]) } }}
                      >
                        <img src="/icons/tabler/book.svg" alt="" />
                      </span>
                    )}
                    {showGalleryDecorations && showPdfSashInGallery && hasAudio && (
                      <span
                        className="search-results-gallery-card-audio-sash"
                        role="button"
                        tabIndex={0}
                        aria-label="Open audio"
                        onClick={(e) => openSashFile(e, audios[0])}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSashFile(e, audios[0]) } }}
                      >
                        <img src="/icons/tabler/volume.svg" alt="" />
                      </span>
                    )}
                    {showGalleryDecorations && showPdfSashInGallery && hasVideo && (
                      <span
                        className="search-results-gallery-card-video-sash"
                        role="button"
                        tabIndex={0}
                        aria-label="Open video"
                        onClick={(e) => openSashFile(e, videos[0])}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSashFile(e, videos[0]) } }}
                      >
                        <img src="/icons/tabler/circle-play-filled.svg" alt="" />
                      </span>
                    )}
                  </span>
                  {showGalleryDecorations && otherFileTypesList.length > 0 && (
                    <span className="search-results-gallery-card-other-filetypes" aria-hidden="true">
                      {otherFileTypesList.join(', ')}
                    </span>
                  )}
                  <span className="search-results-gallery-card-title">{title || '\u00A0'}</span>
                  {!hideTroveInGallery && <span className="search-results-gallery-card-trove">{trove || '\u00A0'}</span>}
                  <button
                    type="button"
                    className="search-results-gallery-card-raw-btn"
                    onClick={(e) => { e.stopPropagation(); openRawSource(e) }}
                    title="View raw source"
                    aria-label="View raw source"
                  >
                    {'{…}'}
                  </button>
                </div>
                </div>
              )
            })
          )}
        </div>
      ) : (
      <div className="grid-wrapper">
        <table
          className={`grid-table${isMobile ? ' grid-table--mobile' : ''}`}
          style={{
            ...columnSizeVars,
            // Never force the table wider than the sum of its own column widths: under
            // table-layout:fixed, stretching past that sum makes browsers proportionally
            // inflate every column (including narrow fixed-size ones like thumb) to fill
            // the gap, rather than leaving the extra space unused.
            width: isMobile ? '100%' : (table.getTotalSize() + 'px'),
          }}
        >
          <colgroup>
            {table.getFlatHeaders().map((header) => (
              <col
                key={header.id}
                style={{ width: `var(--header-${header.id}-size)` }}
              />
            ))}
          </colgroup>
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    className={`col-${header.column.id} ${header.column.getCanSort() ? 'sortable' : ''}`}
                    style={{ width: `var(--header-${header.id}-size)` }}
                    onClick={header.column.getToggleSortingHandler()}
                  >
                    <span className="grid-th-content">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {header.column.id !== 'thumb' && (
                        <span className="sort-indicator">
                          {({ asc: ' ↑', desc: ' ↓' } as Record<string, string>)[String(header.column.getIsSorted())] ?? ''}
                        </span>
                      )}
                    </span>
                    {header.column.getCanResize() && (
                      <div
                        className={`grid-col-resizer ${header.column.getIsResizing() ? 'is-resizing' : ''}`}
                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); header.getResizeHandler()(e) }}
                        onTouchStart={(e) => { e.preventDefault(); header.getResizeHandler()(e) }}
                        onDoubleClick={() => header.column.resetSize()}
                        onClick={(e) => e.stopPropagation()}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label="Resize column"
                      />
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="grid-empty">
                  {globalFilter ? 'No rows match the filter.' : 'No items.'}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => {
                const rowData = row.original
                const listItemUrl =
                  rowData?.itemUrl && String(rowData.itemUrl).trim() ? String(rowData.itemUrl).trim() : null
                const listRowLpLines =
                  !listItemUrl
                    ? formatLittlePrinceExtraLines(extraFieldsFromRow(rowData) ?? undefined, languageCodeMap)
                    : []
                const handleRowClick = () => {
                  const now = Date.now()
                  const rowId = row.id
                  const last = tableRowLastClickRef.current
                  const isDoubleClick = last.rowId === rowId && (now - last.time) < 300
                  tableRowLastClickRef.current = { rowId, time: now }
                  if (isDoubleClick) {
                    if (galleryClickTimeoutRef.current) {
                      clearTimeout(galleryClickTimeoutRef.current)
                      galleryClickTimeoutRef.current = null
                    }
                    const lb = rowToLightboxPayload(rowData)
                    if (lb) setLightbox(lb)
                  }
                }
                const handleListUrlTooltipMove = listItemUrl
                  ? (e: MouseEvent<HTMLTableRowElement>) => {
                    listUrlPointerRef.current = { x: e.clientX, y: e.clientY }
                  }
                  : undefined
                const handleListUrlTooltipEnter = listItemUrl
                  ? (e: MouseEvent<HTMLTableRowElement>) => {
                    setLpExtraRichTooltipState(null)
                    listUrlPointerRef.current = { x: e.clientX, y: e.clientY }
                    if (listUrlTooltipLeaveTimerRef.current) {
                      clearTimeout(listUrlTooltipLeaveTimerRef.current)
                      listUrlTooltipLeaveTimerRef.current = null
                    }
                    if (listUrlTooltipShowTimerRef.current) {
                      clearTimeout(listUrlTooltipShowTimerRef.current)
                      listUrlTooltipShowTimerRef.current = null
                    }
                    listUrlTooltipShowTimerRef.current = setTimeout(() => {
                      const { x, y } = listUrlPointerRef.current
                      const { left, top } = listUrlTooltipPositionFromPointer(x, y)
                      setListUrlTooltipState({
                        url: listItemUrl,
                        left,
                        top,
                      })
                    }, 500)
                  }
                  : undefined
                const handleListUrlTooltipLeave = listItemUrl
                  ? () => {
                    if (listUrlTooltipShowTimerRef.current) {
                      clearTimeout(listUrlTooltipShowTimerRef.current)
                      listUrlTooltipShowTimerRef.current = null
                    }
                    listUrlTooltipLeaveTimerRef.current = setTimeout(() => {
                      setListUrlTooltipState(null)
                    }, 150)
                  }
                  : undefined
                const expandableFiles = expandableFilesFromRow(rowData, extraFieldsFromRow(rowData))
                const fileRowKey = String(rowData.id ?? row.id)
                const filesExpanded = expandedFileRowIds.has(fileRowKey)
                return (
                  <Fragment key={row.id}>
                  <tr
                    className="grid-row-double-clickable"
                    onClick={handleRowClick}
                    onMouseEnter={
                      listItemUrl
                        ? handleListUrlTooltipEnter
                        : listRowLpLines.length > 0
                          ? (e) => handleLpExtraMouseEnter(listRowLpLines, e)
                          : undefined
                    }
                    onMouseMove={
                      listItemUrl
                        ? handleListUrlTooltipMove
                        : listRowLpLines.length > 0
                          ? handleLpExtraMouseMove
                          : undefined
                    }
                    onMouseLeave={
                      listItemUrl
                        ? handleListUrlTooltipLeave
                        : listRowLpLines.length > 0
                          ? handleLpExtraMouseLeave
                          : undefined
                    }
                  >
                    {row.getAllCells().map((cell) => (
                      <td key={cell.id} className={`col-${cell.column.id}`}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                  {filesExpanded &&
                    expandableFiles.map((entry, fileIndex) => {
                      if (entry.kind === 'url') {
                        const filename = urlFileBasename(entry.url)
                        return (
                          <tr key={`${row.id}-file-${fileIndex}`} className="grid-file-child-row">
                            <td colSpan={columns.length}>
                              <div className="grid-file-child-line">
                                <a
                                  href={normalizeUrlForHref(entry.url)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="grid-file-child-link"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {filename}
                                </a>
                              </div>
                            </td>
                          </tr>
                        )
                      }
                      const file = entry.file
                      const sourcePath = videoFileSourcePath(file)
                      const troveId = rowData.troveId != null ? String(rowData.troveId) : ''
                      const canOpenLinkedFile =
                        troveId && sourcePath && dirLinkedTroveIds?.has(troveId)
                      const filename = videoFileBasename(isVideoMetadataFileEntry(file) ? file.source : null)
                      const suffix = videoFileSummarySuffix(file)
                      const handleOpenLinkedFile = canOpenLinkedFile
                        ? async (e: MouseEvent<HTMLButtonElement>) => {
                          e.stopPropagation()
                          e.preventDefault()
                          try {
                            await openLinkedTroveFile(troveId, sourcePath)
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : 'Could not open local file.'
                            showCopyFeedback(msg)
                          }
                        }
                        : undefined
                      return (
                      <tr key={`${row.id}-file-${fileIndex}`} className="grid-file-child-row">
                        <td colSpan={columns.length}>
                          <div className="grid-file-child-line">
                            {canOpenLinkedFile ? (
                              <>
                                <button
                                  type="button"
                                  className="grid-file-child-link"
                                  onClick={handleOpenLinkedFile}
                                >
                                  {filename}
                                </button>
                                {suffix}
                              </>
                            ) : (
                              formatVideoFileSummaryLine(file)
                            )}
                          </div>
                        </td>
                      </tr>
                      )
                    })}
                  </Fragment>
                )
              })
            )}
          </tbody>
        </table>
      </div>
      )}
      {showBackToTop && (
        <div
          className="floating-nav-group"
          style={backToTopCenterX != null ? { left: backToTopCenterX } : undefined}
        >
          {onPrevPage != null && currentPage != null && currentPage > 0 && (
            <button
              type="button"
              className="prev-page-btn"
              onClick={onPrevPage}
              aria-label={`Go to page ${currentPage}`}
              title={`Go to page ${currentPage}`}
            >
              <span aria-hidden="true">◀</span> Page {currentPage}
            </button>
          )}
          <button
            type="button"
            className="back-to-top-btn"
            onClick={() => {
              const sc = scrollContainerRef.current
              if (sc && 'scrollTo' in sc) sc.scrollTo({ top: 0, behavior: 'smooth' })
              else window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
            aria-label="Back to top"
            title="Back to top"
          >
            <span aria-hidden="true">▲</span>
          </button>
          {onNextPage != null && currentPage != null && totalPages != null && currentPage < totalPages - 1 && (
            <button
              type="button"
              className="next-page-btn"
              onClick={onNextPage}
              aria-label={`Go to page ${currentPage + 2}`}
              title={`Go to page ${currentPage + 2}`}
            >
              Page {currentPage + 2} <span aria-hidden="true">▶</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
