import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { Link, useSearchParams, useLocation } from 'react-router-dom'
import type { SearchResultData, SearchResultRow, Trove, DuplicatesResultData, UniquesResultData } from './types'
import type { FileTypeQuickModeValue } from './fileTypeQuickMode'
import { getApiAuthHeaders, readApiErrorMessage } from './apiAuth'
import { fetchTroveGroups, type TroveGroup } from './troveGroupsApi'
import { getCsrfToken } from './getCsrfToken'
import { performLogout } from './performLogout'
import {
  dynamicItemRowTitle,
  rowsWithDynamicItemRetitled,
  rowsWithoutDynamicItem,
  withDynamicItemRetitled,
  withoutDynamicItem,
} from './dynamicItemRows'
import { queryCache } from './queryCache'
import { appendQueryHistoryEntry, stripPaginationParams } from './queryHistory'
import { SaveSearchButton, SavedSearchesTable } from './SavedSearchesControls'
import type { SavedQueryDto } from './savedQueriesApi'
import { searchHistoryLabels, duplicatesHistoryLabels, uniquesHistoryLabels, compareSavedSearchSummary } from './queryHistoryLabels'
import type { QueryResultTiming } from './queryResultTiming'
import { QueryTimingText } from './QueryTimingText'
import { DefaultFilterToggle } from './DefaultFilterToggle'
import { formatCount } from './formatCount'
import { stableSet } from './stableSet'
import { groupFileTypes, getGroupNameIfFullySelected, ALL_KNOWN_FILE_TYPES } from './fileTypeGroups'
import { FileTypeQuickMode, normalizeFileTypeQuickMode } from './fileTypeQuickMode'
import { fileTypeSetHas, normalizeFileTypeToken, pruneRequiredFileTypes } from './fileTypeRequireUtils'
import {
  SearchResultsGrid,
  collectExtraFieldKeysFromRows,
  gridExtraFieldKeys,
  pickableExtraFieldKeys,
  extraFieldKeyMatchesFilter,
  formatLittlePrinceFieldLabel,
  gallerySortSelectValue,
  defaultGallerySortDirForSortBy,
  mergeGalleryExtraSortKeys,
  buildSortedGallerySortOptions,
} from './SearchResultsGrid'
import { nextSortChain, primarySortKey } from './sortChain'
import { DuplicateResultsView } from './DuplicateResultsView'
import { UniquesResultsView } from './UniquesResultsView'
import { isCompareToSelfVisible } from './compareToSelfVisible'
import {
  deserializeActiveTabFromUrl,
  parseFileTypesQueryValues,
  serializeActiveTabToUrl,
  serializeUrlFromTabSessions,
  type TabMode,
} from './tabUrlParams'
import {
  loadSearchTabSession,
  loadDuplicatesTabSession,
  loadUniquesTabSession,
  saveSearchTabSession,
  saveDuplicatesTabSession,
  saveUniquesTabSession,
  type SearchTabSession,
  type DuplicatesTabSession,
  type UniquesTabSession,
} from './sessionTabState'
import { fetchTroveSyncState } from './troveSyncStateApi'
import { parseTroveIds, getDismissedTroveIds, setDismissedTroveIds, clearDismissedTroveIds, shouldShowStaleBanner } from './troveStaleDismissal'
import { TrovesStaleTrovesPopover } from './TrovesStaleTrovesPopover'
import {
  addDynamicTroveItem,
  createDynamicTrove,
  deleteDynamicTrove,
  deleteDynamicTroveItem,
  editDynamicTroveItem,
} from './dynamicTrovesApi'
import { listConnectedTroveIds } from './troveDirectoryHandles'
import { TroveDirLinksPanel } from './TroveDirLinksPanel'
import { clearLanguageCodeMapCache, ensureLanguageCodeMap, type LanguageCodeMap } from './languageCodeLookup'
import { SearchQueryHelpButton, SearchQueryHelpPopover } from './SearchQueryHelpPopover'
import { CopyFeedbackFlare, useCopyFeedback } from './CopyFeedback'
import { DupPrimaryMatchesFlare } from './DupPrimaryMatchesFlare'
import { useDupPrimaryTitleExists } from './useDupPrimaryTitleExists'
import './MobileApp.css'

function flareQuote(text: string, max = 42): string {
  const t = text.trim()
  if (t.length <= max) {
    return `"${t}"`
  }
  return `"${t.slice(0, max - 1)}…"`
}

/**
 * Display label for a trove name. Keeps real display names as-is; title-cases
 * legacy slug-only names (when id and name were both stored as the slug).
 */
function formatTroveDisplayName(name: string): string {
  const t = (name || '').trim()
  if (!t) {
    return t
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t)) {
    return t
  }
  return t
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

const MOBILE_PAGE_SIZE = 100
const MOBILE_PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 250, 500]
const DUP_UNIQUES_PAGE_SIZE = 50

const DEFAULT_DUP_SESSION: DuplicatesTabSession = {
  dupQuery: '',
  dupPrimaryTroveId: '',
  dupCompareTroveIds: [],
  dupPageSize: DUP_UNIQUES_PAGE_SIZE,
  duplicatesSortBy: 'rerank',
  duplicatesSortDir: 'asc',
}
const DEFAULT_UNIQ_SESSION: UniquesTabSession = {
  uniqQuery: '',
  uniqPrimaryTroveId: '',
  uniqCompareTroveIds: [],
  uniqPageSize: DUP_UNIQUES_PAGE_SIZE,
  uniquesSortBy: null,
  uniquesSortDir: 'asc',
}
const AMAZON_PLACEHOLDER_THUMB = 'https://m.media-amazon.com/images/I/01RmK+J4pJL._SS135_.gif'

interface FileTypePanelRect {
  top: number
  left: number
  width: number
}

function hasUsableThumbnail(row: SearchResultRow | undefined | null): boolean {
  if (row?.hasThumbnail === true) return true
  const thumbnailUrl = row?.thumbnailUrl
  if (!thumbnailUrl || !String(thumbnailUrl).trim()) return false
  const normalized = String(thumbnailUrl).trim()
  return normalized !== AMAZON_PLACEHOLDER_THUMB && !normalized.includes('/no_image')
}

function MobileApp() {
  const [troves, setTroves] = useState<Trove[]>([])
  const [troveGroups, setTroveGroups] = useState<TroveGroup[]>([])
  // Stable across background refreshes that don't add/remove/rename a trove, unlike `troves`
  // itself (refreshTroves always produces a new array reference). Lets effects that only need to
  // react to a trove's identity/existence — not its live metadata — avoid re-running on every poll.
  const troveIdentityKey = useMemo(() => troves.map((t) => `${t.id}:${t.name}`).join('|'), [troves])
  const [dirLinkedTroveIds, setDirLinkedTroveIds] = useState<Set<string>>(() => new Set())
  const refreshDirLinkedTroves = useCallback(async () => {
    setDirLinkedTroveIds(new Set(await listConnectedTroveIds()))
  }, [])

  useEffect(() => {
    void refreshDirLinkedTroves()
  }, [refreshDirLinkedTroves])

  const [languageCodeMap, setLanguageCodeMap] = useState<LanguageCodeMap | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const searchMode = (() => {
    const m = searchParams.get('mode')
    return (m === 'duplicates' || m === 'uniques' ? m : 'search') as 'search' | 'duplicates' | 'uniques'
  })()
  const [selectedTroveIds, setSelectedTroveIds] = useState<Set<string>>(() => new Set())
  const [dupPrimaryTroveId, setDupPrimaryTroveId] = useState('')
  const [dupCompareTroveIds, setDupCompareTroveIds] = useState<Set<string>>(() => new Set())
  const [uniqPrimaryTroveId, setUniqPrimaryTroveId] = useState('')
  const [uniqCompareTroveIds, setUniqCompareTroveIds] = useState<Set<string>>(() => new Set())
  const [trovePickerSubTab, setTrovePickerSubTab] = useState<'primary' | 'compare'>('primary')
  const [freezeTroveListOrder, setFreezeTroveListOrder] = useState(false)
  const [boostTroveId, setBoostTroveId] = useState<string | null>(null)
  const primaryTroveId = searchMode === 'duplicates' ? dupPrimaryTroveId : uniqPrimaryTroveId
  const compareTroveIds = searchMode === 'duplicates' ? dupCompareTroveIds : uniqCompareTroveIds
  const setPrimaryTroveId = searchMode === 'duplicates' ? setDupPrimaryTroveId : setUniqPrimaryTroveId
  const setCompareTroveIds = searchMode === 'duplicates' ? setDupCompareTroveIds : setUniqCompareTroveIds
  const [searchQuery, setSearchQuery] = useState('')
  const [dupQuery, setDupQuery] = useState('')
  const [uniqQuery, setUniqQuery] = useState('')
  const [urlSearchTroveIds, setUrlSearchTroveIds] = useState<Set<string>>(() => new Set())
  const [searchResult, setSearchResult] = useState<SearchResultData | null>(null)
  const [starSortBy, setStarSortBy] = useState<string | null>(null)
  const [starSortDir, setStarSortDir] = useState<'asc' | 'desc' | null>(null)
  const [otherSortBy, setOtherSortBy] = useState<string | null>(null)
  const [otherSortDir, setOtherSortDir] = useState<'asc' | 'desc' | null>(null)
  const [searching, setSearching] = useState(false)
  const [page, setPage] = useState(0)
  const [duplicatesResult, setDuplicatesResult] = useState<DuplicatesResultData | null>(null)
  const [duplicatesSortBy, setDuplicatesSortBy] = useState<string | null>('rerank')
  const [duplicatesSortDir, setDuplicatesSortDir] = useState<'asc' | 'desc'>('asc')
  const [duplicatesPage, setDuplicatesPage] = useState(0)
  const [dupPageSize, setDupPageSize] = useState(DUP_UNIQUES_PAGE_SIZE)
  const [uniquesResult, setUniquesResult] = useState<UniquesResultData | null>(null)
  const [uniquesPage, setUniquesPage] = useState(0)
  const [uniqPageSize, setUniqPageSize] = useState(DUP_UNIQUES_PAGE_SIZE)
  const [uniquesSortBy, setUniquesSortBy] = useState<string | null>(null)
  const [uniquesSortDir, setUniquesSortDir] = useState<'asc' | 'desc'>('asc')
  const [comparePageSizeDropdownOpen, setComparePageSizeDropdownOpen] = useState(false)
  const [mobileSearchPageInput, setMobileSearchPageInput] = useState('')
  const [showTrovePicker, setShowTrovePicker] = useState(false)
  const [trovePickerFilter, setTrovePickerFilter] = useState('')
  const [searchError, setSearchError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTooltip, setStatusTooltip] = useState('')
  const [cacheEntries, setCacheEntries] = useState(0)
  const [cacheLabel, setCacheLabel] = useState('')
  const [compareProgress, setCompareProgress] = useState({ current: 0, total: 0 })
  const [compareElapsedSec, setCompareElapsedSec] = useState(0)
  const [compareQueryTiming, setCompareQueryTiming] = useState<QueryResultTiming | null>(null)
  const [searchQueryTiming, setSearchQueryTiming] = useState<QueryResultTiming | null>(null)
  const [compareRawSourceLightbox, setCompareRawSourceLightbox] = useState<{ title: string; rawSourceItem: string } | null>(null)
  const [reloadTrovesInProgress, setReloadTrovesInProgress] = useState(false)
  const [reloadTrovesProgress, setReloadTrovesProgress] = useState({ current: 0, total: 0 })
  const [trovesStale, setTrovesStale] = useState(false)
  const [trovesDataStale, setTrovesDataStale] = useState(false)
  const [staleTroveIds, setStaleTroveIds] = useState<string>('')
  const [staleTrovesPopoverOpen, setStaleTrovesPopoverOpen] = useState(false)
  const staleEllipsisRef = useRef<HTMLButtonElement>(null)
  const [staleIndicatorPopoverOpen, setStaleIndicatorPopoverOpen] = useState(false)
  const staleIndicatorRef = useRef<HTMLButtonElement>(null)
  const [fileTypeFilters, setFileTypeFilters] = useState<Set<string>>(() => {
    const ftAll = new URLSearchParams(window.location.search).getAll('fileTypes')
    return new Set(parseFileTypesQueryValues(ftAll))
  })
  const [requiredFileTypes, setRequiredFileTypes] = useState<Set<string>>(() => {
    const p = new URLSearchParams(window.location.search)
    return new Set(parseFileTypesQueryValues(p.getAll('requireFileTypes')))
  })
  const [fileTypeQuickMode, setFileTypeQuickMode] = useState<FileTypeQuickModeValue>(() => normalizeFileTypeQuickMode(new URLSearchParams(window.location.search).get('ftq')))
  const [thumbnailOnly, setThumbnailOnly] = useState(() => new URLSearchParams(window.location.search).get('thumbs') === '1')
  /** Show rows a trove's default filter hides (e.g. inactive meds). Ref mirrors state so a toggle refetches with the new value. */
  const [showAllRows, setShowAllRows] = useState(() => new URLSearchParams(window.location.search).get('all') === '1')
  const showAllRowsRef = useRef(showAllRows)
  showAllRowsRef.current = showAllRows
  const [allAvailableFileTypes, setAllAvailableFileTypes] = useState<string[]>([])
  const [fileTypeDropdownOpen, setFileTypeDropdownOpen] = useState(false)
  const [fileTypePanelRect, setFileTypePanelRect] = useState<FileTypePanelRect | null>(null)
  const [pageSizeDropdownOpen, setPageSizeDropdownOpen] = useState(false)
  const [gallerySortDropdownOpen, setGallerySortDropdownOpen] = useState(false)
  const [searchResultsViewMode, setSearchResultsViewMode] = useState<'list' | 'gallery'>('list')
  const [extraGridFieldsSelected, setExtraGridFieldsSelected] = useState<Set<string>>(() => new Set())
  const [extraFieldDropdownOpen, setExtraFieldDropdownOpen] = useState(false)
  const [extraFieldDropdownFilter, setExtraFieldDropdownFilter] = useState('')
  const [galleryDecorate, setGalleryDecorate] = useState(true)
  const [copiedUrlFlare, setCopiedUrlFlare] = useState(false)
  const [shareIconFlash, setShareIconFlash] = useState(false)
  const [pageSize, setPageSize] = useState(() => {
    const p = new URLSearchParams(window.location.search)
    const s = Number(p.get('size'))
    return Number.isFinite(s) && s > 0 ? s : MOBILE_PAGE_SIZE
  })
  const queryRef = useRef('')
  /** Set when a saved search changes the URL: run it once the URL has been applied to state. */
  const pendingSavedRunRef = useRef(false)
  /** Skip the state→URL sync for the commit where a saved search's URL has not yet been applied to state. */
  const skipUrlPersistOnceRef = useRef(false)
  /** When a saved search last ran; the debounced auto-search defers to it. */
  const savedSearchRunAtRef = useRef(0)
  const [savedRunTick, setSavedRunTick] = useState(0)
  /** The Saved searches tab is a view over the console, not a URL mode; it lasts only for the page. */
  const [savedTabOpen, setSavedTabOpen] = useState(false)
  const troveUpdateTimestampsRef = useRef<Map<string, string>>(new Map())
  const skipSearchRef = useRef(true)
  const skipFileTypeSearchRef = useRef(false)
  const skipViewModeSearchRef = useRef(false)
  const skipPageNavSearchRef = useRef(false)
  const lastFileTypeOrViewSearchRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const searchRequestIdRef = useRef(0)
  /** Holds the full (unpaged) search result rows from the most recent fetchSearch. Used by onFetchAllForCopy. */
  const fullSearchResultsRef = useRef<import('./types').SearchResultRow[] | null>(null)
  /** Holds all duplicate rows from the most recent fetchDuplicates stream. Used by onFetchAllRowsForCopy. */
  const fullDuplicatesRowsRef = useRef<import('./types').DuplicateRow[] | null>(null)
  /** Holds all unique result rows from the most recent fetchUniques stream. Used by onFetchAllResultsForCopy. */
  const fullUniquesResultsRef = useRef<import('./types').UniqueResultRow[] | null>(null)
  const reloadAbortControllerRef = useRef<AbortController | null>(null)
  const reloadRunIdRef = useRef(0)
  const reloadInProgressRef = useRef(false)
  const skipNextStalePollRef = useRef(false)
  const partialReloadIdsRef = useRef<string>('')
  const compareTimerStartRef = useRef<number | null>(null)
  const compareIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const compareEtaHistoryRef = useRef<number[]>([])
  const fileTypeDropdownRef = useRef<HTMLDivElement | null>(null)
  const extraFieldDropdownRef = useRef<HTMLDivElement | null>(null)
  const searchQueryWrapRef = useRef<HTMLDivElement | null>(null)
  const [searchHelpOpen, setSearchHelpOpen] = useState(false)
  const pageSizeDropdownRef = useRef<HTMLDivElement | null>(null)
  const comparePageSizeDropdownRef = useRef<HTMLDivElement | null>(null)
  const gallerySortDropdownRef = useRef<HTMLDivElement | null>(null)
  const copyFlareTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mobileMainRef = useRef<HTMLElement | null>(null)
  const [mobileMainGapTopOpen, setMobileMainGapTopOpen] = useState(true)
  const [mobileMainGapBottomOpen, setMobileMainGapBottomOpen] = useState(false)
  const location = useLocation()
  useLayoutEffect(() => {
    queryRef.current = searchMode === 'search' ? searchQuery : searchMode === 'duplicates' ? dupQuery : uniqQuery
  }, [searchMode, searchQuery, dupQuery, uniqQuery])
  const isStarQuery = (searchQuery ?? '').trim() === '*'
  const effectiveSortBy = isStarQuery ? (starSortBy ?? 'title') : (otherSortBy ?? 'score')
  const effectiveSortDir = isStarQuery ? (starSortDir ?? 'asc') : (otherSortDir ?? 'desc')
  /** True once the user picked a sort for this kind of query; otherwise a trove-declared default sort may apply. */
  const searchSortPicked = isStarQuery ? starSortBy != null : otherSortBy != null
  /** Grid sort indicator: none while the server shows a trove's default order. */
  // The grid sorts by a chain of columns (see sortChain.ts); its arrow shows the first.
  const gridSortChain = searchResult?.defaultSortApplied && !searchSortPicked ? null : effectiveSortBy
  const gridSortBy = primarySortKey(gridSortChain)

  const isDupOrUniques = searchMode === 'duplicates' || searchMode === 'uniques'

  const extraFieldKeysOnPage = useMemo(() => {
    if (searchMode !== 'search' || !Array.isArray(searchResult?.results)) {
      return [] as string[]
    }
    return pickableExtraFieldKeys(collectExtraFieldKeysFromRows(searchResult.results), searchResult.defaultColumns)
  }, [searchMode, searchResult?.results, searchResult?.defaultColumns])

  const visibleExtraFieldKeysForGrid = useMemo(
    () => searchMode === 'search'
      ? gridExtraFieldKeys(extraGridFieldsSelected, searchResult?.availableExtraFieldKeys, searchResult?.results, searchResult?.defaultColumns)
      : [...extraGridFieldsSelected],
    [searchMode, extraGridFieldsSelected, searchResult?.availableExtraFieldKeys, searchResult?.results, searchResult?.defaultColumns]
  )

  const mobileOverflowDropdownOpen = fileTypeDropdownOpen || extraFieldDropdownOpen

  useLayoutEffect(() => {
    if (!fileTypeDropdownOpen) {
      setFileTypePanelRect(null)
      return
    }
    const el = fileTypeDropdownRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || rect.width
    const edgePadding = 8
    const minPanelWidth = 176
    const panelWidth = Math.min(
      Math.max(rect.width, minPanelWidth),
      Math.max(minPanelWidth, viewportWidth - edgePadding * 2)
    )
    const maxLeft = Math.max(edgePadding, viewportWidth - panelWidth - edgePadding)
    const left = Math.min(Math.max(edgePadding, rect.left), maxLeft)
    setFileTypePanelRect({ top: rect.bottom + 4, left, width: panelWidth })
  }, [fileTypeDropdownOpen])

  function urlTroveId(value: string | null | undefined, troveList: Trove[] | undefined | null): string | null {
    if (!value || !troveList?.length) return value || null
    const t = troveList.find((x) => x.id === value || (x.name && x.name === value))
    return t ? t.id : value
  }

  function saveActiveTabSnapshot() {
    if (searchMode === 'search') {
      saveSearchTabSession({
        searchQuery,
        searchSelectedTroveIds: [...urlSearchTroveIds],
        pageSize,
        fileTypeFilters: [...fileTypeFilters],
        requiredFileTypes: [...requiredFileTypes],
        fileTypeQuickMode,
        thumbnailOnly,
        boostTroveId,
        searchResultsViewMode,
        extraGridFields: [...extraGridFieldsSelected],
        starSortBy,
        starSortDir,
        otherSortBy,
        otherSortDir,
        searchPage0Based: typeof searchResult?.page === 'number' ? searchResult.page : page,
      })
    } else if (searchMode === 'duplicates') {
      saveDuplicatesTabSession({
        dupQuery,
        dupPrimaryTroveId,
        dupCompareTroveIds: [...dupCompareTroveIds],
        dupPageSize,
        duplicatesSortBy,
        duplicatesSortDir,
        duplicatesPage0Based: typeof duplicatesResult?.page === 'number' ? duplicatesResult.page : duplicatesPage,
      })
    } else {
      saveUniquesTabSession({
        uniqQuery,
        uniqPrimaryTroveId,
        uniqCompareTroveIds: [...uniqCompareTroveIds],
        uniqPageSize,
        uniquesSortBy,
        uniquesSortDir,
        uniquesPage0Based: typeof uniquesResult?.page === 'number' ? uniquesResult.page : uniquesPage,
      })
    }
  }

  function mergeSearchFromSession(s: SearchTabSession | null) {
    if (!s) return
    setSearchQuery(s.searchQuery)
    const ids = new Set(s.searchSelectedTroveIds)
    setUrlSearchTroveIds((prev) => stableSet(prev, ids))
    setSelectedTroveIds((prev) => stableSet(prev, ids))
    setPageSize(s.pageSize)
    setFileTypeFilters((prev) => stableSet(prev, new Set(s.fileTypeFilters.map(normalizeFileTypeToken))))
    setRequiredFileTypes((prev) => stableSet(prev, new Set((s.requiredFileTypes ?? []).map(normalizeFileTypeToken))))
    setFileTypeQuickMode(s.fileTypeQuickMode)
    setThumbnailOnly(s.thumbnailOnly)
    setBoostTroveId(s.boostTroveId)
    setSearchResultsViewMode(s.searchResultsViewMode)
    setExtraGridFieldsSelected((prev) => stableSet(prev, new Set(s.extraGridFields)))
    setStarSortBy(s.starSortBy)
    setStarSortDir(s.starSortDir)
    setOtherSortBy(s.otherSortBy)
    setOtherSortDir(s.otherSortDir)
  }

  function mergeDupFromSession(s: DuplicatesTabSession | null) {
    const x = s ?? DEFAULT_DUP_SESSION
    setDupQuery(x.dupQuery)
    setDupPrimaryTroveId(x.dupPrimaryTroveId)
    setDupCompareTroveIds((prev) => stableSet(prev, new Set(x.dupCompareTroveIds)))
    setDupPageSize(x.dupPageSize)
    setDuplicatesSortBy(x.duplicatesSortBy)
    setDuplicatesSortDir(x.duplicatesSortDir)
  }

  function mergeUniqFromSession(s: UniquesTabSession | null) {
    const x = s ?? DEFAULT_UNIQ_SESSION
    setUniqQuery(x.uniqQuery)
    setUniqPrimaryTroveId(x.uniqPrimaryTroveId)
    setUniqCompareTroveIds((prev) => stableSet(prev, new Set(x.uniqCompareTroveIds)))
    setUniqPageSize(x.uniqPageSize)
    setUniquesSortBy(x.uniquesSortBy)
    setUniquesSortDir(x.uniquesSortDir)
  }

  /** Active tab from URL; inactive tabs from session. */
  useEffect(() => {
    const u = deserializeActiveTabFromUrl(searchParams, troves, urlTroveId)
    const sSearch = loadSearchTabSession()
    const sDup = loadDuplicatesTabSession()
    const sUniq = loadUniquesTabSession()

    if (u.mode === 'search') {
      setSearchQuery(u.searchQuery)
      const st = new Set(u.searchTroveIds)
      setUrlSearchTroveIds((prev) => stableSet(prev, st))
      setSelectedTroveIds((prev) => stableSet(prev, st))
      if (u.pageSize != null) setPageSize(u.pageSize)
      if (u.searchPageOneBased != null) setPage(u.searchPageOneBased - 1)
      setFileTypeFilters((prev) => stableSet(prev, new Set(u.fileTypeFilters.map(normalizeFileTypeToken))))
      setRequiredFileTypes((prev) => stableSet(prev, new Set(u.requireFileTypes.map(normalizeFileTypeToken))))
      setFileTypeQuickMode(u.fileTypeQuickMode)
      setThumbnailOnly(u.thumbnailOnly)
      setShowAllRows(u.showAllRows)
      showAllRowsRef.current = u.showAllRows
      setBoostTroveId(u.boostTroveId)
      setSearchResultsViewMode(u.searchView)
      setExtraGridFieldsSelected((prev) => stableSet(prev, new Set(u.extraGridFields)))
      const sq = u.searchQuery.trim()
      const isStar = sq === '*'
      if (u.searchSortBy) {
        if (isStar) {
          setStarSortBy(u.searchSortBy)
          setStarSortDir(u.searchSortDir === 'desc' ? 'desc' : 'asc')
        } else {
          setOtherSortBy(u.searchSortBy)
          setOtherSortDir(u.searchSortDir === 'asc' ? 'asc' : 'desc')
        }
      } else if (u.searchView === 'gallery') {
        if (isStar) {
          setStarSortBy('title')
          setStarSortDir('asc')
        } else if (sq) {
          setOtherSortBy('score')
          setOtherSortDir('desc')
        }
      }
      mergeDupFromSession(sDup)
      mergeUniqFromSession(sUniq)
    } else if (u.mode === 'duplicates') {
      setDupQuery(u.dupQuery)
      setDupPrimaryTroveId(u.dupPrimary)
      setDupCompareTroveIds((prev) => stableSet(prev, new Set(u.dupCompare)))
      if (u.dupPageSize != null) setDupPageSize(u.dupPageSize)
      if (u.dupPageOneBased != null) setDuplicatesPage(u.dupPageOneBased - 1)
      setDuplicatesSortBy(u.duplicatesSortBy)
      setDuplicatesSortDir(u.duplicatesSortDir)
      mergeSearchFromSession(sSearch)
      mergeUniqFromSession(sUniq)
    } else {
      setUniqQuery(u.uniqQuery)
      setUniqPrimaryTroveId(u.uniqPrimary)
      setUniqCompareTroveIds((prev) => stableSet(prev, new Set(u.uniqCompare)))
      if (u.uniqPageSize != null) setUniqPageSize(u.uniqPageSize)
      if (u.uniqPageOneBased != null) setUniquesPage(u.uniqPageOneBased - 1)
      setUniquesSortBy(u.uniquesSortBy)
      setUniquesSortDir(u.uniquesSortDir)
      mergeSearchFromSession(sSearch)
      mergeDupFromSession(sDup)
    }
    if (pendingSavedRunRef.current) {
      pendingSavedRunRef.current = false
      setSavedRunTick((n) => n + 1)
    }
    // Deliberately keyed on troveIdentityKey, not troves: the background poll (see refreshTroves)
    // gives troves a new array reference every ~15s even when nothing relevant changed, which was
    // re-running this hydration effect and stomping in-flight local selection changes with a URL
    // that hadn't caught up yet. troveIdentityKey only changes when a trove is actually
    // added/removed/renamed, which is what urlTroveId's id/name resolution actually depends on.
  }, [searchParams, troveIdentityKey])

  function buildAppUrlParams(
    overrides: {
      mode?: TabMode
      searchTroveIds?: Set<string>
      fileTypeFilters?: Set<string> | null
      requiredFileTypes?: Set<string>
      boostTroveId?: string | null
      searchView?: 'list' | 'gallery'
      thumbnailOnly?: boolean
      showAllRows?: boolean
      fileTypeQuickMode?: FileTypeQuickModeValue
      dupQuery?: string
      dupPrimary?: string
      dupCompare?: Set<string>
      dupPageSize?: number
      uniqQuery?: string
      uniqPrimary?: string
      uniqCompare?: Set<string>
      uniqPageSize?: number
      searchPage0BasedOverride?: number | null
      dupPage0BasedOverride?: number | null
      uniqPage0BasedOverride?: number | null
    } = {}
  ): URLSearchParams {
    const mode = overrides.mode ?? searchMode
    const ft =
      overrides.fileTypeFilters !== undefined && overrides.fileTypeFilters !== null
        ? overrides.fileTypeFilters
        : fileTypeFilters
    const rft = overrides.requiredFileTypes !== undefined ? overrides.requiredFileTypes : requiredFileTypes
    const sq = (searchQuery ?? '').trim()
    const isStar = sq === '*'
    // Search: only a sort the user picked goes in the URL, so a trove-declared default sort survives a reload.
    const effBy = mode === 'search' ? (isStar ? starSortBy : otherSortBy) : effectiveSortBy
    const effDir = mode === 'search' ? (isStar ? (starSortDir ?? 'asc') : (otherSortDir ?? 'desc')) : effectiveSortDir
    return serializeActiveTabToUrl({
      mode,
      searchQuery,
      searchTroveIds: overrides.searchTroveIds ?? urlSearchTroveIds,
      pageSize,
      searchPage0Based: searchResult?.page ?? page,
      fileTypeFilters: ft,
      requiredFileTypes: rft,
      fileTypeQuickMode: overrides.fileTypeQuickMode ?? fileTypeQuickMode,
      thumbnailOnly: overrides.thumbnailOnly ?? thumbnailOnly,
      showAllRows: overrides.showAllRows ?? showAllRowsRef.current,
      boostTroveId: overrides.boostTroveId !== undefined ? overrides.boostTroveId : boostTroveId,
      searchView: overrides.searchView ?? searchResultsViewMode,
      extraGridFields: extraGridFieldsSelected,
      dupQuery: overrides.dupQuery ?? dupQuery,
      dupPrimary: overrides.dupPrimary ?? dupPrimaryTroveId,
      dupCompare: overrides.dupCompare ?? dupCompareTroveIds,
      dupPageSize: overrides.dupPageSize ?? dupPageSize,
      dupPage0Based:
        overrides.dupPage0BasedOverride !== undefined
          ? overrides.dupPage0BasedOverride
          : duplicatesResult?.page ?? duplicatesPage,
      duplicatesSortBy,
      duplicatesSortDir,
      uniqQuery: overrides.uniqQuery ?? uniqQuery,
      uniqPrimary: overrides.uniqPrimary ?? uniqPrimaryTroveId,
      uniqCompare: overrides.uniqCompare ?? uniqCompareTroveIds,
      uniqPageSize: overrides.uniqPageSize ?? uniqPageSize,
      uniqPage0Based:
        overrides.uniqPage0BasedOverride !== undefined
          ? overrides.uniqPage0BasedOverride
          : uniquesResult?.page ?? uniquesPage,
      uniquesSortBy,
      uniquesSortDir,
      effectiveSearchSortBy: effBy,
      effectiveSearchSortDir: effDir,
      troves,
      urlTroveId,
    })
  }

  function buildSearchParams(
    fileTypesSet: Set<string> | null = null,
    searchTrovesOverride: Set<string> | null = null,
    boostOverride: string | null | undefined = undefined,
    thumbnailOnlyOverride?: boolean,
    quickModeOverride?: FileTypeQuickModeValue,
    requiredFileTypesOverride?: Set<string>
  ): URLSearchParams {
    const searchTroves = searchTrovesOverride !== null ? searchTrovesOverride : urlSearchTroveIds
    return buildAppUrlParams({
      searchTroveIds: searchTroves,
      fileTypeFilters: fileTypesSet,
      ...(requiredFileTypesOverride !== undefined ? { requiredFileTypes: requiredFileTypesOverride } : {}),
      boostTroveId: boostOverride,
      thumbnailOnly: thumbnailOnlyOverride,
      fileTypeQuickMode: quickModeOverride,
    })
  }

  function buildSearchParamsForMode(mode: 'search' | 'duplicates' | 'uniques', primary: string, compare: Set<string>): URLSearchParams {
    const dp = mode === 'duplicates' ? primary : dupPrimaryTroveId
    const dc = mode === 'duplicates' ? compare : dupCompareTroveIds
    const up = mode === 'uniques' ? primary : uniqPrimaryTroveId
    const uc = mode === 'uniques' ? compare : uniqCompareTroveIds
    return buildAppUrlParams({
      mode,
      dupPrimary: dp,
      dupCompare: dc,
      uniqPrimary: up,
      uniqCompare: uc,
    })
  }

  useEffect(() => {
    let cancelled = false
    function pollSyncState() {
      fetchTroveSyncState(undefined, getApiAuthHeaders())
        .then((state) => {
          if (cancelled) return
          // Suppress results while a reload is in flight (however long it takes).
          if (reloadInProgressRef.current) return
          // Suppress the one tick immediately after the reload finishes to avoid
          // re-showing the banner before the backend clears the stale flag.
          if (skipNextStalePollRef.current) {
            skipNextStalePollRef.current = false
            return
          }
          setTrovesDataStale(state.stale)
          setStaleTroveIds(state.stale && state.staleTroveIds ? state.staleTroveIds : '')
          if (!state.stale) {
            setTrovesStale(false)
            clearDismissedTroveIds()
          } else {
            const currentIds = parseTroveIds(state.staleTroveIds ?? '')
            setTrovesStale(shouldShowStaleBanner(currentIds, getDismissedTroveIds()))
          }
        })
        .catch(() => { /* ignore */ })
    }
    pollSyncState()
    const id = setInterval(pollSyncState, 15000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

  // Persist **active tab only** to the URL.
  useEffect(() => {
    if (skipUrlPersistOnceRef.current) {
      skipUrlPersistOnceRef.current = false
      return
    }
    const mode = searchParams.get('mode')
    const urlMode: TabMode = mode === 'duplicates' || mode === 'uniques' ? mode : 'search'
    if (urlMode !== searchMode) return
    const urlHasPrimaryOrCompare =
      (searchParams.get('mode') === 'duplicates' || searchParams.get('mode') === 'uniques') &&
      (searchParams.get('primary') || searchParams.getAll('compare').length > 0)
    const primaryTroveIdLocal = searchMode === 'duplicates' ? dupPrimaryTroveId : uniqPrimaryTroveId
    const stateHasNone =
      !primaryTroveIdLocal && (searchMode === 'duplicates' ? !dupCompareTroveIds.size : !uniqCompareTroveIds.size)
    if (urlHasPrimaryOrCompare && stateHasNone) return

    const urlHasQuery = searchParams.get('q') != null && searchParams.get('q') !== ''
    const urlHasTrove = searchParams.getAll('trove').length > 0
    const urlHasFileTypes = parseFileTypesQueryValues(searchParams.getAll('fileTypes')).length > 0
    const urlHasRequireFileTypes = parseFileTypesQueryValues(searchParams.getAll('requireFileTypes')).length > 0
    const urlQuickMode = normalizeFileTypeQuickMode(searchParams.get('ftq'))
    const urlHasThumbs = searchParams.get('thumbs') === '1'
    const urlHasExtraFields = searchParams.getAll('extraFields').length > 0
    const searchStateNotSynced =
      searchMode === 'search' &&
      ((urlHasQuery && (!searchQuery || (searchQuery ?? '').trim() === '')) ||
        (urlHasTrove && urlSearchTroveIds.size === 0) ||
        (urlHasFileTypes && fileTypeFilters.size === 0) ||
        (urlHasRequireFileTypes && requiredFileTypes.size === 0) ||
        (urlQuickMode !== fileTypeQuickMode) ||
        (urlHasThumbs && !thumbnailOnly) ||
        (urlHasExtraFields && extraGridFieldsSelected.size === 0))
    if (searchStateNotSynced) return
    const next = buildAppUrlParams()
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true })
    }
  }, [
    searchQuery,
    dupQuery,
    uniqQuery,
    searchMode,
    urlSearchTroveIds,
    dupPrimaryTroveId,
    dupCompareTroveIds,
    uniqPrimaryTroveId,
    uniqCompareTroveIds,
    fileTypeFilters,
    requiredFileTypes,
    fileTypeQuickMode,
    thumbnailOnly,
    boostTroveId,
    searchResultsViewMode,
    extraGridFieldsSelected,
    searchResult?.page,
    searchResult?.size,
    duplicatesResult?.page,
    uniquesResult?.page,
    page,
    pageSize,
    dupPageSize,
    uniqPageSize,
    duplicatesPage,
    uniquesPage,
    duplicatesSortBy,
    duplicatesSortDir,
    uniquesSortBy,
    uniquesSortDir,
    starSortBy,
    starSortDir,
    otherSortBy,
    otherSortDir,
    searchParams,
  ])

  // Keep mobile search page input in sync with the current page (1-based)
  useEffect(() => {
    if (searchMode !== 'search') return
    setMobileSearchPageInput(String(page + 1))
  }, [searchMode, page])

  useEffect(() => {
    if (!fileTypeDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (fileTypeDropdownRef.current && !fileTypeDropdownRef.current.contains(e.target as Node)) {
        setFileTypeDropdownOpen(false)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [fileTypeDropdownOpen])

  useEffect(() => {
    if (!pageSizeDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (pageSizeDropdownRef.current && !pageSizeDropdownRef.current.contains(e.target as Node)) {
        setPageSizeDropdownOpen(false)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [pageSizeDropdownOpen])

  useEffect(() => {
    if (!fileTypeDropdownOpen) return
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setFileTypeDropdownOpen(false)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [fileTypeDropdownOpen])

  useEffect(() => {
    if (!extraFieldDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (extraFieldDropdownRef.current && !extraFieldDropdownRef.current.contains(e.target as Node)) {
        setExtraFieldDropdownOpen(false)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [extraFieldDropdownOpen])

  useEffect(() => {
    if (!extraFieldDropdownOpen) return
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setExtraFieldDropdownOpen(false)
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [extraFieldDropdownOpen])

  useEffect(() => {
    if (!extraFieldDropdownOpen) {
      setExtraFieldDropdownFilter('')
    }
  }, [extraFieldDropdownOpen])

  useEffect(() => {
    if (!pageSizeDropdownOpen) return
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setPageSizeDropdownOpen(false)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [pageSizeDropdownOpen])

  useEffect(() => {
    if (!comparePageSizeDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (comparePageSizeDropdownRef.current && !comparePageSizeDropdownRef.current.contains(e.target as Node)) {
        setComparePageSizeDropdownOpen(false)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [comparePageSizeDropdownOpen])

  useEffect(() => {
    if (!comparePageSizeDropdownOpen) return
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setComparePageSizeDropdownOpen(false)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [comparePageSizeDropdownOpen])

  useEffect(() => {
    if (!gallerySortDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (gallerySortDropdownRef.current && !gallerySortDropdownRef.current.contains(e.target as Node)) {
        setGallerySortDropdownOpen(false)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [gallerySortDropdownOpen])

  useEffect(() => {
    if (!gallerySortDropdownOpen) return
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setGallerySortDropdownOpen(false)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [gallerySortDropdownOpen])

  useEffect(() => {
    if (!compareRawSourceLightbox) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCompareRawSourceLightbox(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compareRawSourceLightbox])

  function refreshStatusMessage() {
    fetch('/api/status', { credentials: 'include', headers: { ...getApiAuthHeaders() } })
      .then((res) => { if (res.status === 401) { window.location.href = '/login'; return }; return res.json() })
      .then((data) => {
        if (!data) return
        const base = data.status === 'UP' ? 'Server OK' : `Server: ${data.status}`
        const cache = data.cache
        const cacheMsg = (() => {
          if (cache == null || typeof cache.estimatedBytes !== 'number' || !Number.isFinite(cache.estimatedBytes)) return ''
          const b = cache.estimatedBytes
          if (b === 0) return ' · cache empty'
          const mb = 1024 * 1024
          const gb = 1024 * mb
          const rounded = b >= gb ? `${Math.round(b / gb)}gb` : b >= mb ? `${Math.round(b / mb)}mb` : `${Math.round(b / 1024)}kb`
          return ` · cache ${rounded}`
        })()
        setStatusMessage(base)
        setStatusTooltip(data.status ?? '')
        setCacheLabel(cacheMsg ? cacheMsg.replace(/^ · /, '') : '')
        setCacheEntries(cache != null && typeof cache.entries === 'number' ? cache.entries : 0)
      })
      .catch(() => {
        setStatusMessage('Server AWOL')
        setStatusTooltip('AWOL')
        setCacheLabel('')
      })
  }

  function toggleShowAllRows() {
    const next = !showAllRowsRef.current
    showAllRowsRef.current = next
    setShowAllRows(next)
    setPage(0)
    setSearchParams(buildAppUrlParams({ showAllRows: next, searchPage0BasedOverride: 0 }), { replace: true })
    if (queryRef.current.trim()) fetchSearch(0)
  }

  function fetchSearch(
    pageNum: number,
    sortByOverride: string | null = null,
    sortDirOverride: 'asc' | 'desc' | null = null,
    fileTypesOverride?: Set<string> | null,
    sizeOverride?: number | null,
    requiredFileTypesOverride?: Set<string>,
    /** quiet: refresh the shown results in the background, without the searching spinner. */
    options: { quiet?: boolean } = {},
  ): void {
    const size = sizeOverride ?? pageSize
    const q = queryRef.current.trim()
    if (!q) {
      setSearchResult({ count: 0, results: [], page: 0, size })
      setSearchQueryTiming(null)
      fullSearchResultsRef.current = null
      return
    }
    const fetchIsStarQuery = q === '*'
    const sortBy =
      sortByOverride != null
        ? sortByOverride
        : fetchIsStarQuery
          ? starSortBy ?? 'title'
          : otherSortBy ?? 'score'
    const sortDir =
      sortDirOverride != null
        ? sortDirOverride
        : fetchIsStarQuery
          ? starSortDir ?? 'asc'
          : otherSortDir ?? 'desc'
    const fileTypesToUseRaw =
      fileTypesOverride !== undefined && fileTypesOverride !== null ? fileTypesOverride : fileTypeFilters
    const fileTypesToUse = new Set([...fileTypesToUseRaw].map(normalizeFileTypeToken))
    const requiredToUse = requiredFileTypesOverride !== undefined ? requiredFileTypesOverride : requiredFileTypes
    const requiredEffective = new Set(
      [...requiredToUse].map(normalizeFileTypeToken).filter((t) => fileTypesToUse.has(t))
    )
    if (sortByOverride != null || sortDirOverride != null) {
      if (fetchIsStarQuery) {
        setStarSortBy(sortBy || null)
        setStarSortDir(sortDir)
      } else {
        setOtherSortBy(sortBy || null)
        setOtherSortDir(sortDir)
      }
    }

    // Build the full-result cache key (no page/size) so all pages of the same query share one cache entry.
    const fullKeyParams = new URLSearchParams({ query: q })
    selectedTroveIds.forEach((id) => fullKeyParams.append('trove', id))
    if (boostTroveId) fullKeyParams.set('boostTrove', boostTroveId)
    if (fileTypesToUse.size > 0) fullKeyParams.set('fileTypes', [...fileTypesToUse].sort().join(','))
    if (requiredEffective.size > 0) fullKeyParams.set('requireFileTypes', [...requiredEffective].sort().join(','))
    if (thumbnailOnly) fullKeyParams.set('thumbs', '1')
    if (showAllRowsRef.current) fullKeyParams.set('showAll', 'true')
    if (sortBy) { fullKeyParams.set('sortBy', sortBy); fullKeyParams.set('sortDir', sortDir) }
    // Our own default sort (user picked none) may give way to a trove-declared default sort on the server.
    const storedSortBy = fetchIsStarQuery ? starSortBy : otherSortBy
    if (sortByOverride == null && storedSortBy == null) fullKeyParams.set('sortIsDefault', 'true')
    const fullCacheKey = `full:/api/search?${fullKeyParams}`

    abortRef.current?.abort()

    const fullHit = queryCache.get(fullCacheKey)
    if (fullHit) {
      const allData = fullHit.data as SearchResultData
      const pageResults = allData.results.slice(pageNum * size, (pageNum + 1) * size)
      const pagedData: SearchResultData = { ...allData, results: pageResults, page: pageNum, size }
      fullSearchResultsRef.current = allData.results
      setSearchResult(pagedData)
      setSearchQueryTiming({ durationMs: fullHit.durationMs, receivedAtMs: fullHit.receivedAtMs })
      if (Array.isArray(allData?.availableFileTypes) && allData.availableFileTypes.length > 0) {
        setAllAvailableFileTypes((prev) => {
          const next = new Set<string>(prev)
          allData.availableFileTypes!.forEach((t) => next.add(normalizeFileTypeToken(t)))
          return [...next].sort()
        })
      }
      const sl = searchHistoryLabels(
        troves, q, searchResultsViewMode, [...selectedTroveIds], sortBy || null, sortDir,
        fileTypesToUse, thumbnailOnly, boostTroveId
      )
      appendQueryHistoryEntry({
        mode: 'search',
        ranAtMs: fullHit.receivedAtMs,
        durationMs: fullHit.durationMs,
        consoleQuery: buildAppUrlParams({ searchPage0BasedOverride: pageNum }).toString(),
        apiCacheKey: fullCacheKey,
        resultCount: allData.count,
        summary: sl.summary,
        detail: sl.detail,
      })
      return
    }

    // Cache miss: fetch the full result set in one request (page=0, large size).
    if (!options.quiet) {
      setSearchQueryTiming(null)
    }
    const searchStartedAt = Date.now()
    const controller = new AbortController()
    abortRef.current = controller
    const requestId = ++searchRequestIdRef.current
    if (!options.quiet) {
      setSearching(true)
    }
    const fullFetchParams = new URLSearchParams(fullKeyParams)
    fullFetchParams.set('page', '0')
    fullFetchParams.set('size', '10000')
    const fullFetchUrl = `/api/search?${fullFetchParams}`
    fetch(fullFetchUrl, { credentials: 'include', headers: { ...getApiAuthHeaders() }, signal: controller.signal })
      .then(async (res) => {
        if (res.status === 401) { window.location.href = '/login'; return Promise.reject() }
        if (!res.ok) throw new Error(await readApiErrorMessage(res))
        return res.json()
      })
      .then((allData: SearchResultData) => {
        if (searchRequestIdRef.current !== requestId) return
        const receivedAtMs = Date.now()
        const durationMs = receivedAtMs - searchStartedAt
        queryCache.set(fullCacheKey, allData, { durationMs, receivedAtMs })
        fullSearchResultsRef.current = allData.results
        const pageResults = allData.results.slice(pageNum * size, (pageNum + 1) * size)
        const pagedData: SearchResultData = { ...allData, results: pageResults, page: pageNum, size }
        setSearchQueryTiming({ durationMs, receivedAtMs })
        setSearchResult(pagedData)
        if (Array.isArray(allData?.availableFileTypes) && allData.availableFileTypes.length > 0) {
          setAllAvailableFileTypes((prev) => {
            const next = new Set<string>(prev)
            allData.availableFileTypes!.forEach((t) => next.add(normalizeFileTypeToken(t)))
            return [...next].sort()
          })
        }
        const sl = searchHistoryLabels(
          troves, q, searchResultsViewMode, [...selectedTroveIds], sortBy || null, sortDir,
          fileTypesToUse, thumbnailOnly, boostTroveId
        )
        appendQueryHistoryEntry({
          mode: 'search',
          ranAtMs: receivedAtMs,
          durationMs,
          consoleQuery: buildAppUrlParams({ searchPage0BasedOverride: pageNum }).toString(),
          apiCacheKey: fullCacheKey,
          resultCount: allData.count,
          summary: sl.summary,
          detail: sl.detail,
        })
        refreshStatusMessage()
      })
      .catch((err: { name?: string }) => {
        if (err.name !== 'AbortError' && searchRequestIdRef.current === requestId) {
          setSearchResult({ count: 0, results: [], page: 0, size })
        }
      })
      .finally(() => {
        if (searchRequestIdRef.current === requestId) setSearching(false)
      })
  }

  async function readCompareStream(
    url: string,
    signal: AbortSignal,
    onProgress: (current: number, total: number) => void,
    onDone: (result: unknown) => void
  ): Promise<void> {
    const res = await fetch(url, { credentials: 'include', headers: { ...getApiAuthHeaders() }, signal })
    if (res.status === 401) { window.location.href = '/login'; throw new Error('Unauthorized') }
    if (!res.ok) throw new Error(res.statusText)
    if (!res.body) throw new Error('No response body')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const data = JSON.parse(line)
          if (data.type === 'progress') onProgress(data.current, data.total)
          else if (data.type === 'done') onDone(data.result)
        } catch (_) {}
      }
    }
    if (buffer.trim()) {
      try {
        const data = JSON.parse(buffer)
        if (data.type === 'progress') onProgress(data.current, data.total)
        else if (data.type === 'done') onDone(data.result)
      } catch (_) {}
    }
  }

  function fetchDuplicates(
    pageNum: number,
    sizeOverride: number | null = null,
    sortByOverride: string | null = null,
    sortDirOverride: 'asc' | 'desc' | null = null
  ): void {
    const q = queryRef.current.trim() || '*'
    const size = sizeOverride ?? dupPageSize
    if (!primaryTroveId.trim()) {
      setDuplicatesResult({ total: 0, page: 0, size, rows: [] })
      return
    }
    const sortBy = sortByOverride !== undefined && sortByOverride !== null ? sortByOverride : duplicatesSortBy
    const sortDir = sortDirOverride !== undefined && sortDirOverride !== null ? sortDirOverride : duplicatesSortDir
    if (sortByOverride != null || sortDirOverride != null) {
      setDuplicatesSortBy(sortBy || null)
      setDuplicatesSortDir(sortDir)
    }
    const compareIdsToSend = compareTroveIds.size > 0 ? compareTroveIds : new Set([primaryTroveId.trim()])

    // Build the full-result cache key (no page/size) so all pages of the same query share one cache entry.
    const fullKeyParams = new URLSearchParams({ primaryTrove: primaryTroveId.trim(), query: q, maxMatches: '20' })
    if (sortBy) { fullKeyParams.set('sortBy', sortBy); fullKeyParams.set('sortDir', sortDir) }
    compareIdsToSend.forEach((id) => fullKeyParams.append('compareTrove', id))
    const fullCacheKey = `full:/api/search/duplicates?${fullKeyParams}`

    const dupHit = queryCache.get(fullCacheKey)
    if (dupHit) {
      const allData = dupHit.data as DuplicatesResultData
      fullDuplicatesRowsRef.current = allData.rows
      const pageRows = allData.rows.slice(pageNum * size, (pageNum + 1) * size)
      const pagedData: DuplicatesResultData = { ...allData, rows: pageRows, page: pageNum, size }
      setDuplicatesResult(pagedData)
      setDuplicatesPage(pageNum)
      setCompareQueryTiming({ durationMs: dupHit.durationMs, receivedAtMs: dupHit.receivedAtMs })
      const dl = duplicatesHistoryLabels(
        troves, q, primaryTroveId.trim(), [...compareIdsToSend], sortBy || null, sortDir
      )
      appendQueryHistoryEntry({
        mode: 'duplicates',
        ranAtMs: dupHit.receivedAtMs,
        durationMs: dupHit.durationMs,
        consoleQuery: buildAppUrlParams({ dupPage0BasedOverride: pageNum }).toString(),
        apiCacheKey: fullCacheKey,
        resultCount: allData.total,
        summary: dl.summary,
        detail: dl.detail,
      })
      return
    }

    // Cache miss: stream the full result set (page=0, large size) and cache it.
    setCompareQueryTiming(null)
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSearching(true)
    setSearchError(null)
    setCompareProgress({ current: 0, total: 0 })
    if (compareIntervalRef.current) clearInterval(compareIntervalRef.current)
    compareTimerStartRef.current = Date.now()
    setCompareElapsedSec(0)
    compareIntervalRef.current = setInterval(() => {
      setCompareElapsedSec(Math.floor((Date.now() - (compareTimerStartRef.current ?? 0)) / 1000))
    }, 1000)
    const fullStreamParams = new URLSearchParams(fullKeyParams)
    fullStreamParams.set('page', '0')
    fullStreamParams.set('size', '10000')
    const fullStreamUrl = `/api/search/duplicates/stream?${fullStreamParams}`
    readCompareStream(fullStreamUrl, controller.signal, (current, total) => setCompareProgress({ current, total }), (result) => {
      const allDup = result as DuplicatesResultData
      const receivedAtMs = Date.now()
      const durationMs = compareTimerStartRef.current != null ? receivedAtMs - compareTimerStartRef.current : 0
      queryCache.set(fullCacheKey, allDup, { durationMs, receivedAtMs })
      fullDuplicatesRowsRef.current = allDup.rows
      setCompareQueryTiming({ durationMs, receivedAtMs })
      const pageRows = allDup.rows.slice(pageNum * size, (pageNum + 1) * size)
      const pagedDup: DuplicatesResultData = { ...allDup, rows: pageRows, page: pageNum, size }
      setDuplicatesResult(pagedDup)
      setDuplicatesPage(pageNum)
      setCompareProgress({ current: 0, total: 0 })
      const dl = duplicatesHistoryLabels(
        troves, q, primaryTroveId.trim(), [...compareIdsToSend], sortBy || null, sortDir
      )
      appendQueryHistoryEntry({
        mode: 'duplicates',
        ranAtMs: receivedAtMs,
        durationMs,
        consoleQuery: buildAppUrlParams({ dupPage0BasedOverride: pageNum }).toString(),
        apiCacheKey: fullCacheKey,
        resultCount: allDup.total,
        summary: dl.summary,
        detail: dl.detail,
      })
      refreshStatusMessage()
    }).catch((err) => { if (err.name !== 'AbortError') setSearchError(err.message) }).finally(() => {
      if (compareIntervalRef.current) {
        clearInterval(compareIntervalRef.current)
        compareIntervalRef.current = null
      }
      if (compareTimerStartRef.current != null) {
        compareTimerStartRef.current = null
      }
      setCompareElapsedSec(0)
      setSearching(false)
      setCompareProgress({ current: 0, total: 0 })
    })
  }

  function fetchUniques(pageNum: number, sortByOverride: string | null = null, sortDirOverride: 'asc' | 'desc' | null = null, sizeOverride: number | null = null): void {
    const q = queryRef.current.trim() || '*'
    const size = sizeOverride ?? uniqPageSize
    if (!primaryTroveId.trim()) {
      setUniquesResult({ total: 0, page: 0, size, results: [] })
      return
    }
    if (compareTroveIds.size === 0) {
      setUniquesResult({ total: 0, page: 0, size, results: [] })
      return
    }
    const sortBy = sortByOverride ?? uniquesSortBy
    const sortDir = sortDirOverride ?? uniquesSortDir
    if (sortByOverride != null || sortDirOverride != null) {
      setUniquesSortBy(sortBy || null)
      setUniquesSortDir(sortDir)
    }

    // Build the full-result cache key (no page/size) so all pages of the same query share one cache entry.
    const fullKeyParams = new URLSearchParams({ primaryTrove: primaryTroveId.trim(), query: q })
    if (sortBy) { fullKeyParams.set('sortBy', sortBy); fullKeyParams.set('sortDir', sortDir) }
    compareTroveIds.forEach((id) => fullKeyParams.append('compareTrove', id))
    const fullCacheKey = `full:/api/search/uniques?${fullKeyParams}`

    const uniqHit = queryCache.get(fullCacheKey)
    if (uniqHit) {
      const allData = uniqHit.data as UniquesResultData
      fullUniquesResultsRef.current = allData.results
      const pageResults = allData.results.slice(pageNum * size, (pageNum + 1) * size)
      const pagedData: UniquesResultData = { ...allData, results: pageResults, page: pageNum, size }
      setUniquesResult(pagedData)
      setUniquesPage(pageNum)
      setCompareQueryTiming({ durationMs: uniqHit.durationMs, receivedAtMs: uniqHit.receivedAtMs })
      const ul = uniquesHistoryLabels(
        troves, q, primaryTroveId.trim(), [...compareTroveIds], sortBy || null, sortDir
      )
      appendQueryHistoryEntry({
        mode: 'uniques',
        ranAtMs: uniqHit.receivedAtMs,
        durationMs: uniqHit.durationMs,
        consoleQuery: buildAppUrlParams({ uniqPage0BasedOverride: pageNum }).toString(),
        apiCacheKey: fullCacheKey,
        resultCount: allData.total,
        summary: ul.summary,
        detail: ul.detail,
      })
      return
    }

    // Cache miss: stream the full result set (page=0, large size) and cache it.
    setCompareQueryTiming(null)
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSearching(true)
    setSearchError(null)
    setCompareProgress({ current: 0, total: 0 })
    if (compareIntervalRef.current) clearInterval(compareIntervalRef.current)
    compareTimerStartRef.current = Date.now()
    setCompareElapsedSec(0)
    compareIntervalRef.current = setInterval(() => {
      setCompareElapsedSec(Math.floor((Date.now() - (compareTimerStartRef.current ?? 0)) / 1000))
    }, 1000)
    const fullStreamParams = new URLSearchParams(fullKeyParams)
    fullStreamParams.set('page', '0')
    fullStreamParams.set('size', '10000')
    const fullStreamUrl = `/api/search/uniques/stream?${fullStreamParams}`
    readCompareStream(fullStreamUrl, controller.signal, (current, total) => setCompareProgress({ current, total }), (result) => {
      const allUniq = result as UniquesResultData
      const receivedAtMs = Date.now()
      const durationMs = compareTimerStartRef.current != null ? receivedAtMs - compareTimerStartRef.current : 0
      queryCache.set(fullCacheKey, allUniq, { durationMs, receivedAtMs })
      fullUniquesResultsRef.current = allUniq.results
      setCompareQueryTiming({ durationMs, receivedAtMs })
      const pageResults = allUniq.results.slice(pageNum * size, (pageNum + 1) * size)
      const pagedUniq: UniquesResultData = { ...allUniq, results: pageResults, page: pageNum, size }
      setUniquesResult(pagedUniq)
      setUniquesPage(pageNum)
      setCompareProgress({ current: 0, total: 0 })
      const ul = uniquesHistoryLabels(
        troves, q, primaryTroveId.trim(), [...compareTroveIds], sortBy || null, sortDir
      )
      appendQueryHistoryEntry({
        mode: 'uniques',
        ranAtMs: receivedAtMs,
        durationMs,
        consoleQuery: buildAppUrlParams({ uniqPage0BasedOverride: pageNum }).toString(),
        apiCacheKey: fullCacheKey,
        resultCount: allUniq.total,
        summary: ul.summary,
        detail: ul.detail,
      })
      refreshStatusMessage()
    }).catch((err) => { if (err.name !== 'AbortError') setSearchError(err.message) }).finally(() => {
      if (compareIntervalRef.current) {
        clearInterval(compareIntervalRef.current)
        compareIntervalRef.current = null
      }
      if (compareTimerStartRef.current != null) {
        compareTimerStartRef.current = null
      }
      setCompareElapsedSec(0)
      setSearching(false)
      setCompareProgress({ current: 0, total: 0 })
    })
  }

  function cancelSearch() {
    abortRef.current?.abort()
  }

  useEffect(() => {
    refreshStatusMessage()
  }, [])

  useEffect(() => {
    return () => {
      if (copyFlareTimeoutRef.current) clearTimeout(copyFlareTimeoutRef.current)
    }
  }, [])
  useEffect(() => {
    if ((searchResult?.results?.length ?? 0) > 0) {
      setShareIconFlash(true)
      const t = setTimeout(() => setShareIconFlash(false), 280)
      return () => clearTimeout(t)
    }
  }, [searchResult])
  useEffect(() => {
    if (!showTrovePicker) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowTrovePicker(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showTrovePicker])

  const refreshTroves = useCallback(async () => {
    try {
      const res = await fetch('/api/troves', { credentials: 'include', headers: { ...getApiAuthHeaders() } })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      const data = res.ok ? await res.json() : []
      const list: Trove[] = Array.isArray(data) ? data : []
      // A dynamic trove's updateTimestamp changing since we last saw it means its contents
      // changed out-of-band (e.g. via the CLI, or another tab) — this tab's own action handlers
      // already clear the cache for changes made from right here, but have no way to know about
      // those. Diff against what we last saw and drop this trove's cached search results.
      const changedIds: string[] = []
      for (const t of list) {
        if (!t.id) continue
        const prev = troveUpdateTimestampsRef.current.get(t.id)
        const next = typeof t.updateTimestamp === 'string' ? t.updateTimestamp : null
        if (prev != null && next != null && prev !== next) {
          changedIds.push(t.id)
        }
        if (next != null) {
          troveUpdateTimestampsRef.current.set(t.id, next)
        } else {
          troveUpdateTimestampsRef.current.delete(t.id)
        }
      }
      if (changedIds.length > 0) {
        queryCache.clearForTroves(changedIds)
      }
      setTroves(list)
    } catch {
      setTroves([])
    }
  }, [])

  const refreshTroveGroups = useCallback(async () => {
    try {
      setTroveGroups(await fetchTroveGroups())
    } catch {
      setTroveGroups([])
    }
  }, [])

  useEffect(() => {
    void refreshTroves()
    void refreshTroveGroups()
    ensureLanguageCodeMap(getApiAuthHeaders())
      .then(setLanguageCodeMap)
      .catch(() => setLanguageCodeMap(null))
  }, [refreshTroves, refreshTroveGroups])

  // Background heartbeat so an already-open tab notices dynamic-trove edits made elsewhere
  // (CLI, another tab) and drops its stale cached search results for that trove. Also picks up
  // trove group edits made from the Trove Groups screen or another tab.
  useEffect(() => {
    const id = setInterval(() => { void refreshTroves(); void refreshTroveGroups() }, 15000)
    return () => clearInterval(id)
  }, [refreshTroves, refreshTroveGroups])

  const soleDynamicTroveId = useMemo(() => {
    if (searchMode !== 'search' || selectedTroveIds.size !== 1) {
      return null
    }
    const id = [...selectedTroveIds][0]
    const t = troves.find((x) => x.id === id)
    return t?.dynamic === true ? id : null
  }, [searchMode, selectedTroveIds, troves])

  const dynamicTroveIds = useMemo(
    () => new Set(troves.filter((t) => t.dynamic === true).map((t) => t.id)),
    [troves],
  )

  /** Dynamic trove a result row belongs to, or null when the row's trove is not dynamic. */
  const dynamicItemTroveId = useCallback(
    (row: { troveId?: string | null }) =>
      row?.troveId != null && dynamicTroveIds.has(row.troveId) ? row.troveId : null,
    [dynamicTroveIds],
  )

  const isDynamicItemRow = useCallback(
    (row: { troveId?: string | null }) => dynamicItemTroveId(row) != null,
    [dynamicItemTroveId],
  )

  /** Dups/Uniques smart mode: primary trove is dynamic. */
  const primaryDynamicTroveId = useMemo(() => {
    if (
      (searchMode !== 'duplicates' && searchMode !== 'uniques') ||
      !primaryTroveId.trim()
    ) {
      return null
    }
    const t = troves.find((x) => x.id === primaryTroveId)
    return t?.dynamic === true ? primaryTroveId : null
  }, [searchMode, primaryTroveId, troves])

  /** Trove id(s) for the debounced matches dropdown (dynamic smart mode). */
  const dynamicLookupTroveIds = useMemo(() => {
    if (searchMode === 'search' && soleDynamicTroveId) {
      return [soleDynamicTroveId]
    }
    if (searchMode === 'duplicates' && primaryDynamicTroveId) {
      const ids = new Set<string>([primaryDynamicTroveId])
      for (const id of dupCompareTroveIds) {
        if (id.trim()) {
          ids.add(id.trim())
        }
      }
      return [...ids]
    }
    return [] as string[]
  }, [searchMode, soleDynamicTroveId, primaryDynamicTroveId, dupCompareTroveIds])

  const {
    matches: dupPrimaryMatches,
    open: dupPrimaryMatchesOpen,
    dismiss: dismissDupPrimaryMatches,
    reopen: reopenDupPrimaryMatches,
  } = useDupPrimaryTitleExists(
    dynamicLookupTroveIds.length > 0,
    dynamicLookupTroveIds,
    searchMode === 'search' ? searchQuery : dupQuery,
  )
  const dupPrimaryTitleExists = dupPrimaryMatches.length > 0

  const { copyFeedbackMessage: actionFlareMessage, showCopyFeedback: showActionFlare } = useCopyFeedback()

  const handleCreateDynamicTrove = useCallback(async () => {
    const suggested = (() => {
      const fromFilter = trovePickerFilter.trim()
      if (fromFilter) {
        return fromFilter
      }
      const fromQuery = searchQuery.trim()
      return fromQuery && fromQuery !== '*' ? fromQuery : ''
    })()
    const raw = window.prompt('Name for the new dynamic trove', suggested)
    if (raw == null) {
      return
    }
    const name = raw.trim()
    if (!name) {
      return
    }
    try {
      const reg = await createDynamicTrove(name)
      await refreshTroves()
      setSelectedTroveIds(new Set([reg.troveId]))
      showActionFlare(`Created trove ${flareQuote(reg.name || reg.troveId)}`)
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }, [refreshTroves, searchQuery, showActionFlare, trovePickerFilter])

  const handleDeleteDynamicTrove = useCallback(async (
    troveId: string,
    troveName: string,
    itemCount: number,
  ) => {
    const countLabel = formatCount(itemCount)
    if (!window.confirm(
      `ARE YOU SURE you want to delete dynamic trove "${troveName}", which has ${countLabel} items?`,
    )) {
      return
    }
    try {
      await deleteDynamicTrove(troveId)
      setSelectedTroveIds((prev) => {
        const next = new Set(prev)
        next.delete(troveId)
        return next
      })
      setDupCompareTroveIds((prev) => {
        const next = new Set(prev)
        next.delete(troveId)
        return next
      })
      setUniqCompareTroveIds((prev) => {
        const next = new Set(prev)
        next.delete(troveId)
        return next
      })
      await refreshTroves()
      showActionFlare(`Deleted trove ${flareQuote(troveName || troveId)}`)
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }, [refreshTroves, showActionFlare])

  async function handleAddDynamicItem() {
    const troveId =
      searchMode === 'duplicates' || searchMode === 'uniques'
        ? primaryDynamicTroveId
        : soleDynamicTroveId
    if (!troveId) {
      return
    }
    const troveName = troves.find((t) => t.id === troveId)?.name ?? troveId
    const currentQuery =
      searchMode === 'duplicates' ? dupQuery : searchMode === 'uniques' ? uniqQuery : searchQuery
    const suggested = currentQuery.trim() === '*' ? '' : currentQuery
    const raw = window.prompt(
      `Add <title> to ${formatTroveDisplayName(troveName)} trove`,
      suggested,
    )
    if (raw == null) {
      return
    }
    const title = raw.trim()
    if (!title || title === '*') {
      return
    }
    try {
      await addDynamicTroveItem(troveId, title)
      setFreezeTroveListOrder(false)
      // Keep local trove metadata in sync immediately; refresh confirms from the server.
      setTroves((prev) =>
        prev.map((t) =>
          t.id === troveId
            ? { ...t, count: typeof t.count === 'number' ? t.count + 1 : 1 }
            : t,
        ),
      )
      queryCache.clearForTroves([troveId])
      if (searchMode === 'duplicates') {
        // Clear the query box but leave results as-is; don't re-run the dups search.
        // Also clear the URL's q param synchronously: refreshTroves() below changes the
        // troves identity, which re-fires the URL-hydration effect before the URL-persist
        // effect can catch up, and a stale q param would resurrect the just-cleared query.
        queryRef.current = ''
        setDupQuery('')
        setSearchParams(buildAppUrlParams({ dupQuery: '' }), { replace: true })
        await refreshTroves()
      } else if (searchMode === 'uniques') {
        queryRef.current = '*'
        setUniqQuery('*')
        await refreshTroves()
        queryCache.clear()
        fetchUniques(0)
      } else {
        // Keep the query as-is and re-run the search so the newly added item shows up.
        await refreshTroves()
        fetchSearch(0)
      }
      showActionFlare(`Added item ${flareQuote(title)}`)
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }

  async function handleDeleteDynamicItem(row: SearchResultRow) {
    const title = dynamicItemRowTitle(row)
    const troveId = dynamicItemTroveId(row)
    if (!troveId || !title) {
      return
    }
    const currentPage = page
    // Drop the row at once; the search re-run after the server confirms repaints the same rows.
    setSearchResult((prev) => (prev ? withoutDynamicItem(prev, troveId, title) : prev))
    if (fullSearchResultsRef.current) {
      fullSearchResultsRef.current = rowsWithoutDynamicItem(fullSearchResultsRef.current, troveId, title)
    }
    try {
      await deleteDynamicTroveItem(troveId, title)
    } catch (e) {
      fetchSearch(currentPage)
      window.alert(e instanceof Error ? e.message : String(e))
      return
    }
    showActionFlare(`Deleted item ${flareQuote(title)}`)
    // Only cached queries that can include this trove are stale.
    queryCache.clearForTroves([troveId])
    void refreshTroves()
    fetchSearch(currentPage, null, null, null, null, undefined, { quiet: true })
  }


  async function handleEditDynamicItem(row: SearchResultRow) {
    const title = dynamicItemRowTitle(row)
    const troveId = dynamicItemTroveId(row)
    if (!troveId || !title) {
      return
    }
    const raw = window.prompt('Edit item', title)
    if (raw == null) {
      return
    }
    const newTitle = raw.trim()
    if (!newTitle || newTitle === title) {
      return
    }
    const currentPage = page
    // Show the new title at once; the search re-run after the server confirms repaints the same rows.
    setSearchResult((prev) => (prev ? withDynamicItemRetitled(prev, troveId, title, newTitle) : prev))
    if (fullSearchResultsRef.current) {
      fullSearchResultsRef.current = rowsWithDynamicItemRetitled(fullSearchResultsRef.current, troveId, title, newTitle)
    }
    try {
      await editDynamicTroveItem(troveId, title, newTitle)
    } catch (e) {
      fetchSearch(currentPage)
      window.alert(e instanceof Error ? e.message : String(e))
      return
    }
    showActionFlare(`Changed item to ${flareQuote(newTitle)}`)
    // Only cached queries that can include this trove are stale.
    queryCache.clearForTroves([troveId])
    void refreshTroves()
    fetchSearch(currentPage, null, null, null, null, undefined, { quiet: true })
  }


  async function handleDeleteDupPrimary(primary: SearchResultRow) {
    const title = (primary?.title ?? primary?.id ?? '').toString().trim()
    if (!primaryDynamicTroveId || !title) {
      return
    }
    try {
      await deleteDynamicTroveItem(primaryDynamicTroveId, title)
      const primaryTitle = (row: { primary?: { id?: string; title?: string } | null }) =>
        (row.primary?.title ?? row.primary?.id ?? '').toString().trim()
      setDuplicatesResult((prev) => {
        if (!prev) {
          return prev
        }
        const nextRows = prev.rows.filter((r) => primaryTitle(r) !== title)
        if (nextRows.length === prev.rows.length) {
          return prev
        }
        const removed = prev.rows.length - nextRows.length
        const prevTotal = typeof prev.total === 'number' ? prev.total : prev.rows.length
        return {
          ...prev,
          rows: nextRows,
          total: Math.max(0, prevTotal - removed),
        }
      })
      if (fullDuplicatesRowsRef.current) {
        fullDuplicatesRowsRef.current = fullDuplicatesRowsRef.current.filter(
          (r) => primaryTitle(r) !== title,
        )
      }
      // Invalidate client cache so a later page change cannot restore the deleted
      // group from a stale full-result hit. Do not refetch — that remounts the table.
      queryCache.clear()
      void refreshTroves()
      showActionFlare(`Deleted item ${flareQuote(title)}`)
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    if (searchMode !== 'search') return
    if (skipSearchRef.current) {
      skipSearchRef.current = false
      return
    }
    if (skipFileTypeSearchRef.current) {
      skipFileTypeSearchRef.current = false
      return
    }
    if (skipViewModeSearchRef.current) {
      skipViewModeSearchRef.current = false
      return
    }
    if (skipPageNavSearchRef.current) {
      skipPageNavSearchRef.current = false
      return
    }
    if (Date.now() - lastFileTypeOrViewSearchRef.current < 600) return
    const t = setTimeout(() => {
      if (Date.now() - savedSearchRunAtRef.current < 1000) return
      const pageParam = Number(searchParams.get('page'))
      const initialPage = Number.isFinite(pageParam) && pageParam > 0 ? pageParam - 1 : 0
      setPage(initialPage)
      const urlFileTypes = new Set(parseFileTypesQueryValues(searchParams.getAll('fileTypes')))
      const fileTypesToUse = fileTypeFilters.size > 0 ? undefined : (urlFileTypes.size > 0 ? urlFileTypes : undefined)
      fetchSearch(initialPage, null, null, fileTypesToUse)
    }, 300)
    return () => clearTimeout(t)
  }, [searchMode, selectedTroveIds, searchParams])

  useEffect(() => {
    setSearchHelpOpen(false)
  }, [searchMode])

  useEffect(() => {
    setFreezeTroveListOrder(false)
  }, [searchMode])

  const prevBoostTroveIdRef = useRef<string | null | undefined>(undefined)

  function updateMobileMainGapState() {
    const el = mobileMainRef.current
    if (!el) return
    const epsilon = 8
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (maxScroll <= epsilon) {
      setMobileMainGapTopOpen(true)
      setMobileMainGapBottomOpen(true)
      return
    }
    const atTop = el.scrollTop <= epsilon
    const atBottom = (el.scrollTop + el.clientHeight) >= (el.scrollHeight - epsilon)
    setMobileMainGapTopOpen(atTop)
    setMobileMainGapBottomOpen(atBottom)
  }

  useEffect(() => {
    const id = window.requestAnimationFrame(updateMobileMainGapState)
    return () => window.cancelAnimationFrame(id)
  }, [
    searchMode,
    showTrovePicker,
    fileTypeDropdownOpen,
    extraFieldDropdownOpen,
    searching,
    page,
    duplicatesPage,
    uniquesPage,
    searchResult?.results?.length ?? 0,
    duplicatesResult?.total,
    uniquesResult?.total,
  ])
  useEffect(() => {
    if (searchMode !== 'search') return
    if (prevBoostTroveIdRef.current === undefined) {
      prevBoostTroveIdRef.current = boostTroveId
      return
    }
    if (prevBoostTroveIdRef.current === boostTroveId) return
    prevBoostTroveIdRef.current = boostTroveId
    if (queryRef.current.trim()) fetchSearch(0)
  }, [boostTroveId, searchMode])

  function toggleTrove(id) {
    if (searchMode === 'search') setFreezeTroveListOrder(true)
    const next = new Set(selectedTroveIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedTroveIds(next)
    if (searchMode === 'search') setUrlSearchTroveIds(next)
    // Keep URL trove params in lockstep with picker changes.
    setSearchParams(buildSearchParams(null, next), { replace: true })
  }

  function setPrimary(id) {
    setPrimaryTroveId(id)
    setCompareTroveIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  function toggleCompare(id) {
    if (searchMode === 'uniques' && id === primaryTroveId && !compareTroveIds.has(id)) return
    setCompareTroveIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // A group's member ids that are both known to still exist and eligible for the current tab
  // (in the compare tab, the primary trove can't also be a compare target).
  function eligibleTroveGroupMemberIds(group: TroveGroup): string[] {
    const knownTroveIds = new Set(troves.map((t) => t.id))
    return group.troveIds.filter(
      (id) => knownTroveIds.has(id) && (!isDupOrUniques || id !== primaryTroveId)
    )
  }

  function toggleTroveGroup(groupId: string) {
    const group = troveGroups.find((g) => g.id === groupId)
    if (!group) return
    const memberIds = eligibleTroveGroupMemberIds(group)
    if (memberIds.length === 0) return
    if (isDupOrUniques) {
      const allSelected = memberIds.every((id) => compareTroveIds.has(id))
      setCompareTroveIds((prev) => {
        const next = new Set(prev)
        for (const id of memberIds) {
          if (allSelected) next.delete(id)
          else next.add(id)
        }
        return next
      })
      return
    }
    const allSelected = memberIds.every((id) => selectedTroveIds.has(id))
    if (searchMode === 'search') setFreezeTroveListOrder(true)
    const next = new Set(selectedTroveIds)
    for (const id of memberIds) {
      if (allSelected) next.delete(id)
      else next.add(id)
    }
    setSelectedTroveIds(next)
    if (searchMode === 'search') setUrlSearchTroveIds(next)
    setSearchParams(buildSearchParams(null, next), { replace: true })
  }

  function renderTroveGroupsSection(filterText: string) {
    if (troveGroups.length === 0) return null
    if (isDupOrUniques && trovePickerSubTab === 'primary') return null
    const filterLower = filterText.trim().toLowerCase()
    const visibleGroups = troveGroups
      .filter((g) => eligibleTroveGroupMemberIds(g).length > 0)
      .filter((g) => !filterLower || g.name.toLowerCase().includes(filterLower))
      .sort((a, b) => a.name.localeCompare(b.name))
    if (visibleGroups.length === 0) return null
    const activeSet = isDupOrUniques ? compareTroveIds : selectedTroveIds
    return (
      <>
        <p className="mobile-trove-groups-section-label">Groups</p>
        <ul className="mobile-trove-list mobile-trove-group-list" aria-label="Trove groups">
          {visibleGroups.map((g) => {
            const memberIds = eligibleTroveGroupMemberIds(g)
            const selectedCount = memberIds.filter((id) => activeSet.has(id)).length
            const allSelected = selectedCount === memberIds.length
            const someSelected = selectedCount > 0 && !allSelected
            return (
              <li key={g.id} className={`mobile-trove-item${allSelected ? ' mobile-trove-item--selected' : ''}`}>
                <label className="mobile-trove-label">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => { if (el) el.indeterminate = someSelected }}
                    onChange={() => toggleTroveGroup(g.id)}
                  />
                  <span>{g.name} ({memberIds.length})</span>
                </label>
              </li>
            )
          })}
        </ul>
      </>
    )
  }

  function clearTroves() {
    if (isDupOrUniques) {
      setPrimaryTroveId('')
      setCompareTroveIds(new Set())
      setSearchParams(buildSearchParamsForMode(searchMode, '', new Set()), { replace: true })
    } else {
      setSelectedTroveIds(new Set())
      setUrlSearchTroveIds(new Set())
      setBoostTroveId(null)
      setSearchParams(buildSearchParams(null, new Set(), null), { replace: true })
    }
  }

  function clearPrimaryTroves() {
    if (!isDupOrUniques) return
    setPrimaryTroveId('')
    setSearchParams(buildSearchParamsForMode(searchMode, '', compareTroveIds), { replace: true })
  }

  function clearCompareTroves() {
    if (!isDupOrUniques) return
    setCompareTroveIds(new Set())
    setSearchParams(buildSearchParamsForMode(searchMode, primaryTroveId, new Set()), { replace: true })
  }

  function handleBoostClick(troveId) {
    if (!isDupOrUniques) {
      setFreezeTroveListOrder(true)
      setBoostTroveId((prev) => (prev === troveId ? null : troveId))
      if (!searchQuery.trim()) {
        queryRef.current = '*'
        setSearchQuery('*')
      }
      setPage(0)
    }
  }

  function handleCompareTargetClick(troveId) {
    if (!isDupOrUniques) return
    if (searchMode === 'uniques' && troveId === primaryTroveId) {
      setCompareTroveIds(new Set())
    } else {
      setCompareTroveIds(new Set([troveId]))
    }
    setShowTrovePicker(false)
  }

  function handleTargetClick(troveId) {
    if (isDupOrUniques) {
      if (searchMode === 'duplicates' && !dupQuery.trim()) {
        queryRef.current = '*'
        setDupQuery('*')
      } else if (searchMode === 'uniques' && !uniqQuery.trim()) {
        queryRef.current = '*'
        setUniqQuery('*')
      }
      setPrimaryTroveId(troveId)
      setCompareTroveIds(new Set())
      setShowTrovePicker(false)
    } else {
      setFreezeTroveListOrder(true)
      const only = new Set([troveId])
      setSelectedTroveIds(only)
      setUrlSearchTroveIds(only)
      setSearchParams(buildSearchParams(null, only), { replace: true })
      if (!searchQuery.trim()) {
        queryRef.current = '*'
        setSearchQuery('*')
      }
      setPage(0)
      fetchSearch(0)
    }
  }

  function handleSearch(e) {
    e?.preventDefault()
    setSearchError(null)
    if (searchMode === 'duplicates') {
      if (!primaryTroveId.trim()) return
      setUniquesResult(null)
      fetchDuplicates(0)
      setDuplicatesPage(0)
      return
    }
    if (searchMode === 'uniques') {
      if (!primaryTroveId.trim()) return
      if (compareTroveIds.size === 0) return
      if (compareTroveIds.has(primaryTroveId)) {
        setSearchError('Primary trove cannot be in compare list.')
        return
      }
      setDuplicatesResult(null)
      fetchUniques(0)
      setUniquesPage(0)
      return
    }
    if (!searchQuery.trim()) return
    setDuplicatesResult(null)
    setUniquesResult(null)
    setFreezeTroveListOrder(false)
    setPage(0)
    const nextParams = buildSearchParams()
    nextParams.set('page', '1')
    nextParams.set('size', String(pageSize))
    setSearchParams(nextParams, { replace: true })
    fetchSearch(0)
  }

  // Run a saved search once its URL has been applied to state (this render has the fresh closures).
  useEffect(() => {
    if (savedRunTick === 0) return
    savedSearchRunAtRef.current = Date.now()
    handleSearch(undefined)
  }, [savedRunTick])

  function currentSavedSearch() {
    const consoleQuery = stripPaginationParams(buildAppUrlParams().toString())
    let summary: string
    if (searchMode === 'duplicates') {
      summary = compareSavedSearchSummary('Duplicates', troves, dupQuery, dupPrimaryTroveId, [...dupCompareTroveIds])
    } else if (searchMode === 'uniques') {
      summary = compareSavedSearchSummary('Uniques', troves, uniqQuery, uniqPrimaryTroveId, [...uniqCompareTroveIds])
    } else {
      summary = searchHistoryLabels(
        troves, searchQuery, searchResultsViewMode, [...selectedTroveIds], effectiveSortBy, effectiveSortDir,
        fileTypeFilters, thumbnailOnly, boostTroveId
      ).summary
    }
    return { consoleQuery, mode: searchMode, summary }
  }

  function applySavedSearch(saved: SavedQueryDto) {
    setSavedTabOpen(false)
    const next = new URLSearchParams(saved.consoleQuery)
    if (next.toString() === searchParams.toString()) {
      savedSearchRunAtRef.current = Date.now()
      handleSearch(undefined)
      return
    }
    saveActiveTabSnapshot()
    pendingSavedRunRef.current = true
    skipUrlPersistOnceRef.current = true
    setSearchParams(next)
  }

  function applyQueryExample(q: string) {
    setSearchHelpOpen(false)
    queryRef.current = q
    setFreezeTroveListOrder(false)
    setSearchError(null)
    if (searchMode === 'search') {
      setSearchQuery(q)
      setPage(0)
      if (!q.trim()) {
        setSearchResult({ count: 0, results: [], page: 0, size: pageSize })
        return
      }
      setDuplicatesResult(null)
      setUniquesResult(null)
      const nextParams = buildSearchParams()
      nextParams.set('page', '1')
      setSearchParams(nextParams, { replace: true })
      fetchSearch(0)
      return
    }
    if (searchMode === 'duplicates') {
      setDupQuery(q)
      if (!primaryTroveId.trim()) {
        return
      }
      setSearchResult(null)
      setUniquesResult(null)
      setDuplicatesPage(0)
      fetchDuplicates(0)
      return
    }
    setUniqQuery(q)
    if (!primaryTroveId.trim()) {
      return
    }
    if (compareTroveIds.size === 0) {
      return
    }
    if (compareTroveIds.has(primaryTroveId)) {
      return
    }
    setSearchResult(null)
    setDuplicatesResult(null)
    setUniquesPage(0)
    fetchUniques(0)
  }

  function goToPage(nextPage) {
    fetchSearch(nextPage)
    setPage(nextPage)
    skipPageNavSearchRef.current = true
    const nextParams = buildSearchParams()
    nextParams.set('page', String(nextPage + 1))
    nextParams.set('size', String(pageSize))
    setSearchParams(nextParams, { replace: true })
  }

  function applyPageSizeChange(newSize) {
    setPageSize(newSize)
    if (searchResult != null && searchQuery.trim()) fetchSearch(0, null, null, undefined, newSize)
    const nextParams = buildSearchParams()
    nextParams.set('size', String(newSize))
    nextParams.set('page', '1')
    setSearchParams(nextParams, { replace: true })
    setPage(0)
  }

  function handleGalleryDecorateToggle() {
    setGalleryDecorate((v) => !v)
    // Preserve current pagination while toggling gallery decorations.
    const nextParams = buildSearchParams()
    nextParams.set('page', String(page + 1))
    nextParams.set('size', String(pageSize))
    setSearchParams(nextParams, { replace: true })
    setMobileSearchPageInput(String(page + 1))
  }

  function handleMobileSearchPageInputKeyDown(e, totalPages, currentPage) {
    if (e.key !== 'Enter') return
    const raw = e.currentTarget.value.trim()
    const num = Number(raw)
    if (!Number.isFinite(num)) {
      setMobileSearchPageInput(String(currentPage + 1))
      return
    }
    const clamped = Math.min(Math.max(1, num), totalPages || 1)
    setMobileSearchPageInput(String(clamped))
    if (clamped - 1 !== currentPage) {
      goToPage(clamped - 1)
    }
  }

  function applyGallerySortChange(nextSortBy) {
    const nextSortDir = defaultGallerySortDirForSortBy(nextSortBy)
    if (isStarQuery) {
      setStarSortBy(nextSortBy)
      setStarSortDir(nextSortDir)
    } else {
      setOtherSortBy(nextSortBy)
      setOtherSortDir(nextSortDir)
    }
    const q = queryRef.current.trim()
    if (q) fetchSearch(page, nextSortBy, nextSortDir)
  }

  function toggleGallerySortDir() {
    const nextDir = effectiveSortDir === 'asc' ? 'desc' : 'asc'
    if (isStarQuery) {
      setStarSortDir(nextDir)
    } else {
      setOtherSortDir(nextDir)
    }
    const q = queryRef.current.trim()
    if (q) fetchSearch(page, effectiveSortBy, nextDir)
  }

  const results = searchResult?.results ?? []
  const count = searchResult?.count ?? 0
  const searchSize = typeof searchResult?.size === 'number' ? searchResult.size : pageSize
  const totalPages = Math.ceil(count / searchSize) || 0
  const hasSisterResults =
    searchResult?.troveCounts != null && typeof searchResult.troveCounts === 'object'
      ? Object.keys(searchResult.troveCounts).some((id) => !selectedTroveIds.has(id) && ((searchResult.troveCounts as Record<string, number>)[id] ?? 0) > 0)
      : results.some((r) => r.troveId != null && !selectedTroveIds.has(r.troveId))
  const showMobileViewModeToggle = useMemo(
    () => Array.isArray(results) && results.some((row) => row?.itemType === 'littlePrinceItem' && hasUsableThumbnail(row)),
    [results]
  )
  const showMobileFileTypePicker = useMemo(
    () => (
      galleryDecorate || (
        Array.isArray(results) && (
        results.length === 0 ||
        results.some((row) => Array.isArray(row?.files) && row.files.some((f) => typeof f === 'string' && f.trim() !== ''))
        )
      )
    ),
    [results, galleryDecorate]
  )
  const effectiveSearchResultsViewMode = showMobileViewModeToggle ? searchResultsViewMode : 'list'
  const mobileGallerySortOptions = useMemo(() => {
    if (searchMode !== 'search') {
      return buildSortedGallerySortOptions([])
    }
    return buildSortedGallerySortOptions(
      mergeGalleryExtraSortKeys(
        searchResult?.availableExtraFieldKeys,
        searchResult?.results,
        primarySortKey(effectiveSortBy)
      )
    )
  }, [searchMode, searchResult?.availableExtraFieldKeys, searchResult?.results, effectiveSortBy])
  const mobileGallerySortValue = gallerySortSelectValue(primarySortKey(effectiveSortBy))
  const mobileGallerySortAfterFilterSlot = effectiveSearchResultsViewMode === 'gallery'
    ? (
      <div className="mobile-gallery-sort-dropdown-wrap" ref={gallerySortDropdownRef}>
        <div className="mobile-gallery-sort-trigger-wrap" role="group" aria-label="Gallery sort">
          <span className="mobile-gallery-sort-by-prefix">Sort</span>
          <button
            type="button"
            className="mobile-gallery-sort-dir-btn"
            onClick={(e) => { e.stopPropagation(); toggleGallerySortDir() }}
            aria-label={effectiveSortDir === 'asc' ? 'Sort ascending, click to sort descending' : 'Sort descending, click to sort ascending'}
            title={effectiveSortDir === 'asc' ? 'Sort ascending (click to toggle)' : 'Sort descending (click to toggle)'}
          >
            {effectiveSortDir === 'asc' ? '↑' : '↓'}
          </button>
          <span className="mobile-gallery-sort-divider" aria-hidden="true" />
          <button
            type="button"
            className="mobile-gallery-sort-trigger"
            onClick={() => setGallerySortDropdownOpen((o) => !o)}
            aria-expanded={gallerySortDropdownOpen}
            aria-haspopup="listbox"
            aria-label="Sort field"
          >
            {mobileGallerySortOptions.find((o) => o.value === mobileGallerySortValue)?.label ?? mobileGallerySortValue}
          </button>
        </div>
        {gallerySortDropdownOpen && (
          <div className="mobile-gallery-sort-panel" role="listbox" aria-label="Gallery sort">
            {mobileGallerySortOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={mobileGallerySortValue === opt.value}
                className={`mobile-gallery-sort-option${mobileGallerySortValue === opt.value ? ' mobile-gallery-sort-option--selected' : ''}`}
                onClick={() => {
                  applyGallerySortChange(opt.value)
                  setGallerySortDropdownOpen(false)
                }}
              >
                {mobileGallerySortValue === opt.value ? '✓ ' : ''}{opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    )
    : null
  const wouldProduceMultiplePages = count > Math.min(...MOBILE_PAGE_SIZE_OPTIONS)
  const showSearchPaginationControls = totalPages > 1 || wouldProduceMultiplePages
  const displayFileTypes = useMemo(() => {
    const upper = (s) => (s || '').toUpperCase()
    const seen = new Set(ALL_KNOWN_FILE_TYPES.map(upper))
    const out = [...ALL_KNOWN_FILE_TYPES]
    ;(allAvailableFileTypes || []).forEach((t) => {
      if (!seen.has(upper(t))) {
        seen.add(upper(t))
        out.push(t)
      }
    })
    return out.sort((a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base' }))
  }, [allAvailableFileTypes])
  const displaySelectedTroveIds = useMemo(() => {
    if (searchMode !== 'search' || selectedTroveIds.size > 0) return selectedTroveIds
    if (!Array.isArray(results) || results.length === 0) return selectedTroveIds
    const troveCounts = searchResult?.troveCounts
    if (troveCounts != null && typeof troveCounts === 'object') {
      return new Set(Object.keys(troveCounts).filter((id) => (troveCounts[id] ?? 0) > 0))
    }
    return new Set(results.map((r) => r?.troveId).filter(Boolean))
  }, [searchMode, selectedTroveIds, searchResult?.troveCounts, results])

  useEffect(() => {
    if (!showMobileFileTypePicker && fileTypeDropdownOpen) setFileTypeDropdownOpen(false)
  }, [showMobileFileTypePicker, fileTypeDropdownOpen])

  useEffect(() => {
    if (extraFieldKeysOnPage.length === 0 && extraFieldDropdownOpen) {
      setExtraFieldDropdownOpen(false)
    }
  }, [extraFieldKeysOnPage.length, extraFieldDropdownOpen])

  useEffect(() => {
    if (effectiveSearchResultsViewMode === 'gallery' && extraFieldDropdownOpen) {
      setExtraFieldDropdownOpen(false)
    }
  }, [effectiveSearchResultsViewMode, extraFieldDropdownOpen])

  const troveLabel = isDupOrUniques
    ? (primaryTroveId
        ? <><strong>Primary:</strong> {troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId} · {(compareTroveIds.size === 0 || (compareTroveIds.size === 1 && compareTroveIds.has(primaryTroveId))) ? <strong>Self-compare</strong> : <><strong>Compare:</strong> {formatCount(compareTroveIds.size)}</>}</>
        : 'Set primary & compare troves')
    : (selectedTroveIds.size === 0 ? 'All troves' : `${formatCount(selectedTroveIds.size)} trove${selectedTroveIds.size !== 1 ? 's' : ''}`)
  const invalidCompareHint = <>Select <strong>Primary</strong> & <strong>Comparison</strong> troves</>
  const invalidCompareSelection = (searchMode === 'duplicates' && !dupPrimaryTroveId) ||
    (searchMode === 'uniques' && (!uniqPrimaryTroveId || uniqCompareTroveIds.size === 0 || uniqCompareTroveIds.has(uniqPrimaryTroveId)))
  const mobileTroveDropdownLabel = (() => {
    if (searchMode === 'search') {
      const trovePart = selectedTroveIds.size === 0 ? 'All troves. Click to change' : `${formatCount(selectedTroveIds.size)} trove${selectedTroveIds.size !== 1 ? 's' : ''}`
      if (searchResult != null && count > 0) {
        return (
          <>
            {formatCount(count)} item{count !== 1 ? 's' : ''}
            <QueryTimingText timing={searchQueryTiming} />
            {' · '}
            {trovePart}
          </>
        )
      }
      return trovePart.trim() || 'All troves. Click to change'
    }
    if (searchMode === 'duplicates' && duplicatesResult != null) {
      const total = duplicatesResult.total ?? 0
      const selfCompare = compareTroveIds.size === 1 && compareTroveIds.has(primaryTroveId)
      const name = troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId
      const durationPart = <QueryTimingText timing={compareQueryTiming} />
      if (selfCompare && total > 0) return <>{name} · Self-compare.{durationPart} {formatCount(total)} item{total !== 1 ? 's' : ''} with possible duplicates.</>
      if (total > 0) return <>{formatCount(total)} dups · {primaryTroveId ? <>{name} · {compareTroveIds.size === 0 ? 'Self-compare' : <>Compare: {formatCount(compareTroveIds.size)}</>}.{durationPart}</> : invalidCompareHint}</>
      return primaryTroveId ? <>{name} · {compareTroveIds.size === 0 ? 'Self-compare' : <>Compare: {formatCount(compareTroveIds.size)}</>}.{durationPart}</> : invalidCompareHint
    }
    if (searchMode === 'uniques' && uniquesResult != null) {
      const total = uniquesResult.total ?? 0
      if (compareTroveIds.size === 1 && compareTroveIds.has(primaryTroveId)) return 'Primary trove cannot be in compare list.'
      const durationPart = <QueryTimingText timing={compareQueryTiming} />
      const uniqPart = total > 0 ? `${formatCount(total)} uniques · ` : ''
      const troveName = primaryTroveId ? troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId : ''
      const trovePart = primaryTroveId ? <>{troveName} · Compare: {formatCount(compareTroveIds.size)}.{durationPart}</> : invalidCompareHint
      return (uniqPart ? <>{uniqPart}{trovePart}</> : trovePart) as React.ReactNode
    }
    if (searchMode === 'duplicates') {
      const name = troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId
      return primaryTroveId ? <>{name} · {compareTroveIds.size === 0 ? 'Self-compare' : <>Compare: {formatCount(compareTroveIds.size)}</>}</> : invalidCompareHint
    }
    if (searchMode === 'uniques') {
      if (compareTroveIds.size === 1 && compareTroveIds.has(primaryTroveId)) return 'Primary trove cannot be in compare list.'
      const troveName = primaryTroveId ? troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId : ''
      return primaryTroveId && compareTroveIds.size > 0 ? <>{troveName} · Compare: {formatCount(compareTroveIds.size)}</> : invalidCompareHint
    }
    return 'All troves. Click to change'
  })()
  const filteredTroves = troves.filter((t) => {
    const q = trovePickerFilter.trim().toLowerCase()
    return !q || (t.name && t.name.toLowerCase().includes(q)) || (t.id && t.id.toLowerCase().includes(q))
  })
  const sortByName = (a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })
  const mobileSearchTrovesWithResults = useMemo(() => {
    if (searchMode !== 'search') return { selected: [], notSelected: [...filteredTroves].sort(sortByName) }
    const troveCounts = searchResult?.troveCounts != null && typeof searchResult.troveCounts === 'object' ? searchResult.troveCounts : null
    const hasResults = searchResult?.results != null && Array.isArray(searchResult.results) && searchResult.results.length > 0
    const sortByHitsDesc =
      troveCounts != null
        ? (a, b) => {
            if (searchMode === 'search' && boostTroveId && a.id === boostTroveId && b.id !== boostTroveId) return -1
            if (searchMode === 'search' && boostTroveId && b.id === boostTroveId && a.id !== boostTroveId) return 1
            const c = (troveCounts[b.id] ?? 0) - (troveCounts[a.id] ?? 0)
            return c !== 0 ? c : sortByName(a, b)
          }
        : sortByName
    if (!hasResults || freezeTroveListOrder) {
      const topSectionIds = new Set([...displaySelectedTroveIds, ...(boostTroveId != null ? [boostTroveId] : [])])
      const sortTopSection = (a, b) => {
        if (boostTroveId != null && a.id === boostTroveId && b.id !== boostTroveId) return -1
        if (boostTroveId != null && b.id === boostTroveId && a.id !== boostTroveId) return 1
        return sortByName(a, b)
      }
      const selected = [...troves.filter((t) => topSectionIds.has(t.id))].sort(sortTopSection)
      const notSelected = [...filteredTroves.filter((t) => !topSectionIds.has(t.id))].sort(sortByName)
      return { selected, notSelected }
    }
    const hitCount = (t) => troveCounts?.[t.id] ?? 0
    const withHits = troves.filter((t) => hitCount(t) > 0)
    const selectedWithNoHits = troves.filter((t) => hitCount(t) === 0 && (selectedTroveIds.has(t.id) || (boostTroveId != null && t.id === boostTroveId)))
    const sortByHitsDescThenBoostThenName = (a, b) => {
      const diff = hitCount(b) - hitCount(a)
      if (diff !== 0) return diff
      if (boostTroveId != null && a.id === boostTroveId && b.id !== boostTroveId) return -1
      if (boostTroveId != null && b.id === boostTroveId && a.id !== boostTroveId) return 1
      return sortByName(a, b)
    }
    const selected = [...withHits, ...selectedWithNoHits].sort(sortByHitsDescThenBoostThenName)
    const notSelected = filteredTroves.filter((t) => hitCount(t) === 0 && !selectedTroveIds.has(t.id) && t.id !== boostTroveId).sort(sortByName)
    return { selected, notSelected }
  }, [searchMode, troves, filteredTroves, displaySelectedTroveIds, selectedTroveIds, freezeTroveListOrder, boostTroveId, searchResult?.troveCounts, searchResult?.results])

  function renderCacheLabel() {
    const label = cacheLabel || 'cache'
    const m = /^cache (\d+)(kb|mb|gb)$/.exec(label)
    if (!m) return ` ${label}`
    return (
      <>
        {' cache '}
        {m[1]}
        <span className="mobile-cache-unit">{m[2]}</span>
      </>
    )
  }

  return (
    <div className="mobile-app">
      <div className="app-action-flare-host">
        <CopyFeedbackFlare message={actionFlareMessage} />
      </div>
      <DupPrimaryMatchesFlare
        open={dupPrimaryMatchesOpen}
        matches={dupPrimaryMatches}
        anchorRef={searchQueryWrapRef}
        onClose={dismissDupPrimaryMatches}
      />
      <header className="mobile-header">
        <Link to="/mobile" className="mobile-brand">Morsor</Link>
        <nav className="mobile-header-nav" aria-label="Header links">
          {searchMode === 'search' && searchResult != null && results.length > 0 && (
            <button
              type="button"
              className={`mobile-share-btn${shareIconFlash ? ' mobile-share-btn--flash' : ''}`}
              onClick={async () => {
                try {
                  const { origin, pathname, search } = window.location
                  const pathWithoutMobile = pathname.replace(/^\/mobile\/?/, '/') || '/'
                  const params = new URLSearchParams(search)
                  params.delete('page')
                  params.delete('size')
                  const query = params.toString()
                  const urlToCopy = `${origin}${pathWithoutMobile}${query ? `?${query}` : ''}`
                  await navigator.clipboard.writeText(urlToCopy)
                  if (copyFlareTimeoutRef.current) clearTimeout(copyFlareTimeoutRef.current)
                  setCopiedUrlFlare(true)
                  copyFlareTimeoutRef.current = setTimeout(() => setCopiedUrlFlare(false), 2000)
                } catch (_) {}
              }}
              aria-label="Copy URL to clipboard"
              title="Copy URL"
            >
              <img src="/share-ios.svg" alt="" aria-hidden="true" className="mobile-share-icon" />
            </button>
          )}
          <Link to="/mobile/about" className="mobile-nav-link">About</Link>
          <Link to="/history" className="mobile-nav-link">History</Link>
          <Link to="/trove-groups" className="mobile-nav-link">Trove Groups</Link>
        </nav>
      </header>
      {copiedUrlFlare && (
        <div className="mobile-copied-flare" role="status" aria-live="polite">
          Copied URL
        </div>
      )}

      <main
        ref={mobileMainRef}
        onScroll={updateMobileMainGapState}
        className={`mobile-main${mobileOverflowDropdownOpen ? ' mobile-filetype-dropdown-open' : ''}${mobileMainGapTopOpen ? ' mobile-main-gap-top-open' : ''}${mobileMainGapBottomOpen ? ' mobile-main-gap-bottom-open' : ''}`}
      >
        <div className="mobile-main-inner">
        <div className="mobile-mode-tabs" role="tablist" aria-label="Search mode">
          <button
            type="button"
            role="tab"
            aria-selected={!savedTabOpen && searchMode === 'search'}
            className={`mobile-mode-tab ${!savedTabOpen && searchMode === 'search' ? 'mobile-mode-tab--active' : ''}`}
            onClick={() => {
              setSavedTabOpen(false)
              saveActiveTabSnapshot()
              setSearchParams(
                serializeUrlFromTabSessions(
                  'search',
                  {
                    search: loadSearchTabSession(),
                    duplicates: loadDuplicatesTabSession(),
                    uniques: loadUniquesTabSession(),
                  },
                  troves,
                  urlTroveId
                ),
                { replace: true }
              )
              setSearchResult(null)
              setDuplicatesResult(null)
              setUniquesResult(null)
            }}
          >
            Search
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!savedTabOpen && searchMode === 'duplicates'}
            className={`mobile-mode-tab ${!savedTabOpen && searchMode === 'duplicates' ? 'mobile-mode-tab--active' : ''}`}
onClick={() => {
              setSavedTabOpen(false)
              saveActiveTabSnapshot()
              let dup = loadDuplicatesTabSession() ?? DEFAULT_DUP_SESSION
              const uniq = loadUniquesTabSession()
              const dupEmpty = !dup.dupPrimaryTroveId && dup.dupCompareTroveIds.length === 0
              if (dupEmpty && uniq && (uniq.uniqPrimaryTroveId || uniq.uniqCompareTroveIds.length > 0)) {
                dup = {
                  ...dup,
                  dupPrimaryTroveId: uniq.uniqPrimaryTroveId,
                  dupCompareTroveIds: [...uniq.uniqCompareTroveIds],
                }
              }
              setSearchParams(
                serializeUrlFromTabSessions(
                  'duplicates',
                  {
                    search: loadSearchTabSession(),
                    duplicates: dup,
                    uniques: loadUniquesTabSession(),
                  },
                  troves,
                  urlTroveId
                ),
                { replace: true }
              )
              setSearchResult(null)
              setUniquesResult(null)
            }}
          >
          Duplicates
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!savedTabOpen && searchMode === 'uniques'}
            className={`mobile-mode-tab ${!savedTabOpen && searchMode === 'uniques' ? 'mobile-mode-tab--active' : ''}`}
onClick={() => {
              setSavedTabOpen(false)
              saveActiveTabSnapshot()
              let uniq = loadUniquesTabSession() ?? DEFAULT_UNIQ_SESSION
              const dup = loadDuplicatesTabSession()
              const uniqEmpty = !uniq.uniqPrimaryTroveId && uniq.uniqCompareTroveIds.length === 0
              const dupSelfCompare =
                !!dup &&
                dup.dupCompareTroveIds.length === 1 &&
                dup.dupCompareTroveIds[0] === dup.dupPrimaryTroveId
              if (uniqEmpty && dup && (dup.dupPrimaryTroveId || dup.dupCompareTroveIds.length > 0) && !dupSelfCompare) {
                uniq = {
                  ...uniq,
                  uniqPrimaryTroveId: dup.dupPrimaryTroveId,
                  uniqCompareTroveIds: [...dup.dupCompareTroveIds],
                }
              }
              setSearchParams(
                serializeUrlFromTabSessions(
                  'uniques',
                  {
                    search: loadSearchTabSession(),
                    duplicates: loadDuplicatesTabSession(),
                    uniques: uniq,
                  },
                  troves,
                  urlTroveId
                ),
                { replace: true }
              )
              setSearchResult(null)
              setDuplicatesResult(null)
            }}
          >
          Uniques
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={savedTabOpen}
            className={`mobile-mode-tab ${savedTabOpen ? 'mobile-mode-tab--active' : ''}`}
            onClick={() => setSavedTabOpen(true)}
          >
          Saved
          </button>
        </div>

        {savedTabOpen && <SavedSearchesTable onApply={applySavedSearch} variant="mobile" />}
        <div hidden={savedTabOpen}>
        <form onSubmit={handleSearch} className="mobile-search-form">
          <div className="mobile-search-query-wrap" ref={searchQueryWrapRef}>
            {((soleDynamicTroveId && searchMode === 'search') ||
              (primaryDynamicTroveId &&
                (searchMode === 'duplicates' || searchMode === 'uniques'))) && (
              <button
                type="button"
                className="mobile-search-add-item-btn"
                title={
                  searchMode === 'duplicates' || searchMode === 'uniques'
                    ? 'Add title to primary dynamic trove'
                    : 'Add title to dynamic trove'
                }
                aria-label={
                  searchMode === 'duplicates' || searchMode === 'uniques'
                    ? 'Add title to primary dynamic trove'
                    : 'Add title to dynamic trove'
                }
                disabled={
                  searchMode === 'duplicates'
                    ? !dupQuery.trim() || dupQuery.trim() === '*'
                    : searchMode === 'uniques'
                      ? !uniqQuery.trim() || uniqQuery.trim() === '*'
                      : !searchQuery.trim() || searchQuery.trim() === '*'
                }
                onClick={() => { void handleAddDynamicItem() }}
              >
                +
              </button>
            )}
            <div className="mobile-search-input-wrap">
              <input
                type="search"
                value={searchMode === 'search' ? searchQuery : searchMode === 'duplicates' ? dupQuery : uniqQuery}
                onChange={(e) => {
                  const v = e.target.value
                  if (searchMode === 'search') setSearchQuery(v)
                  else if (searchMode === 'duplicates') setDupQuery(v)
                  else setUniqQuery(v)
                  setFreezeTroveListOrder(false)
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  e.preventDefault()
                  e.stopPropagation()
                  queryRef.current = ''
                  if (searchMode === 'search') {
                    setSearchQuery('')
                    setSearchResult({ count: 0, results: [], page: 0, size: pageSize })
                  } else if (searchMode === 'duplicates') {
                    setDupQuery('')
                    setDuplicatesResult({ total: 0, page: 0, size: dupPageSize, rows: [] })
                  } else {
                    setUniqQuery('')
                    setUniquesResult({ total: 0, page: 0, size: uniqPageSize, results: [] })
                  }
                }}
                placeholder="e.g. Greek, Prince, Albanian, Alien — or * for all"
                className={
                  'mobile-search-input' +
                  (dupPrimaryTitleExists ? ' mobile-search-input--exists' : '')
                }
                autoCapitalize="off"
                autoCorrect="off"
                aria-label="Query"
              />
              {dupPrimaryTitleExists && (
                <button
                  type="button"
                  className="mobile-search-exists-check"
                  title="Show matches in trove"
                  aria-label="Show matches in trove"
                  onClick={() => reopenDupPrimaryMatches()}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" focusable="false" aria-hidden="true">
                    <path
                      d="M5 10.2 8.2 13.5 15.2 6.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
              {(searchMode === 'search' ? searchQuery : searchMode === 'duplicates' ? dupQuery : uniqQuery) && (
                <button
                  type="button"
                  className="mobile-search-query-clear"
                  onClick={() => {
                    queryRef.current = ''
                    setFreezeTroveListOrder(false)
                    if (searchMode === 'search') {
                      setSearchQuery('')
                      setSearchResult({ count: 0, results: [], page: 0, size: pageSize })
                      setDuplicatesResult(null)
                      setUniquesResult(null)
                    } else if (searchMode === 'duplicates') {
                      setDupQuery('')
                      setDuplicatesResult({ total: 0, page: 0, size: dupPageSize, rows: [] })
                    } else {
                      setUniqQuery('')
                      setUniquesResult({ total: 0, page: 0, size: uniqPageSize, results: [] })
                    }
                  }}
                  aria-label="Clear query"
                >
                  ×
                </button>
              )}
            </div>
            <span className="mobile-search-query-actions">
              <button
                type="button"
                className="mobile-search-query-btn"
                title="Search all (*)"
                onClick={() => {
                  queryRef.current = '*'
                  if (searchMode === 'search') setSearchQuery('*')
                  else if (searchMode === 'duplicates') setDupQuery('*')
                  else setUniqQuery('*')
                  setFreezeTroveListOrder(false)
                  setPage(0)
                  if (searchMode === 'duplicates') {
                    if (primaryTroveId.trim()) {
                      setUniquesResult(null)
                      fetchDuplicates(0)
                    }
                  } else if (searchMode === 'uniques') {
                    if (primaryTroveId.trim() && compareTroveIds.size > 0 && !compareTroveIds.has(primaryTroveId)) {
                      setDuplicatesResult(null)
                      fetchUniques(0)
                    }
                  } else {
                    fetchSearch(0)
                  }
                }}
              >
                <span className="mobile-search-query-asterisk" aria-hidden="true">*</span>
              </button>
              <SearchQueryHelpButton
                open={searchHelpOpen}
                onToggle={() => setSearchHelpOpen((open) => !open)}
                className="mobile-search-query-btn"
              />
            </span>
          </div>
          <SearchQueryHelpPopover
            open={searchHelpOpen}
            onClose={() => setSearchHelpOpen(false)}
            anchorRef={searchQueryWrapRef}
            mode={searchMode}
            onTryExample={applyQueryExample}
          />
          <button type="submit" className="mobile-search-btn" disabled={searching || (searchMode === 'duplicates' ? !primaryTroveId : (searchMode === 'uniques' && (!primaryTroveId || compareTroveIds.size === 0)))} aria-label="Search">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
          </button>
          {searchMode === 'search' && showMobileFileTypePicker && (displayFileTypes.length >= 1 || fileTypeFilters.size > 0) && (() => {
            const urlFileTypes = new Set(parseFileTypesQueryValues(searchParams.getAll('fileTypes')))
            const fileTypesForLabel = fileTypeFilters.size > 0 ? fileTypeFilters : urlFileTypes
            const upper = (s) => (s || '').toUpperCase()
            const availableUpper = new Set(displayFileTypes.map(upper))
            const selectedUpper = new Set([...fileTypesForLabel].map(upper))
            const allSelected = availableUpper.size > 0 && availableUpper.size === selectedUpper.size && [...availableUpper].every((t) => selectedUpper.has(t))
            const hasFileTypeFilter = fileTypesForLabel.size > 0 && !allSelected
            const anyQuickSelected = fileTypeQuickMode === FileTypeQuickMode.Any
            const mehQuickSelected = fileTypeQuickMode === FileTypeQuickMode.Meh
            const mehQuickActiveStyle = mehQuickSelected && fileTypesForLabel.size === 0
            const hasThumbFilter = thumbnailOnly
            const mediaPickerHasSelection =
              hasThumbFilter || fileTypesForLabel.size > 0 || anyQuickSelected
            return (
              <div className="mobile-filetype-dropdown-wrap mobile-filetype-dropdown-wrap--form" ref={fileTypeDropdownRef}>
              <div className={`mobile-filetype-trigger-wrap${mediaPickerHasSelection ? ' mobile-filetype-trigger-wrap--filtered' : ''}`}>
                <button
                  type="button"
                  className="mobile-filetype-trigger"
                  onClick={() => setFileTypeDropdownOpen((o) => !o)}
                  aria-haspopup="listbox"
                  aria-expanded={fileTypeDropdownOpen}
                  aria-label="Filter by file type"
                >
                  {fileTypesForLabel.size === 0
                    ? (
                        <span className="mobile-filetype-trigger-icons" aria-hidden="true">
                          <img src="/pdf.svg" alt="" />
                          <img src="/video.svg" alt="" />
                          <img src="/audio.png" alt="" />
                        </span>
                      )
                    : allSelected
                      ? 'Any media'
                      : (() => {
                          if (fileTypesForLabel.size === 1) return `Only ${[...fileTypesForLabel][0]}`
                          const groupName = getGroupNameIfFullySelected(fileTypesForLabel, displayFileTypes)
                          return groupName ? `Only ${groupName}` : `${fileTypesForLabel.size} filetypes`
                        })()}
                </button>
              </div>
              {fileTypeDropdownOpen && fileTypePanelRect && (
                <div
                  className="mobile-filetype-panel mobile-filetype-panel--fixed"
                  role="listbox"
                  aria-label="File type filter"
                  style={{ position: 'fixed', top: fileTypePanelRect.top, left: fileTypePanelRect.left, width: fileTypePanelRect.width, zIndex: 1100 }}
                >
                  <div className="mobile-filetype-quick-actions">
                    <button
                      type="button"
                      className={`mobile-filetype-quick-btn mobile-filetype-quick-btn--thumb ${hasThumbFilter ? 'mobile-filetype-quick-btn--active' : ''}`}
                      onClick={(e) => {
                        e.preventDefault()
                        const nextThumbs = !thumbnailOnly
                        setThumbnailOnly(nextThumbs)
                        setSearchParams(buildSearchParams(null, null, undefined, nextThumbs, fileTypeQuickMode), { replace: true })
                      }}
                      title="Only items with thumbnails"
                      aria-label="Only items with thumbnails"
                    >
                      <img src="/thumb-thumbnail.png" alt="" className="mobile-filetype-quick-icon" />
                    </button>
                    <button
                      type="button"
                      className={`mobile-filetype-quick-btn ${anyQuickSelected ? 'mobile-filetype-quick-btn--active' : ''}`}
                      onClick={(e) => {
                        e.preventDefault()
                        if (anyQuickSelected) return
                        skipFileTypeSearchRef.current = true
                        lastFileTypeOrViewSearchRef.current = Date.now()
                        const next = new Set<string>(displayFileTypes.map(normalizeFileTypeToken))
                        const nextReq = pruneRequiredFileTypes(next, requiredFileTypes)
                        setFileTypeQuickMode(FileTypeQuickMode.Any)
                        setFileTypeFilters(next)
                        setRequiredFileTypes(nextReq)
                        setSearchParams(buildSearchParams(next, null, undefined, undefined, FileTypeQuickMode.Any, nextReq), { replace: true })
                        fetchSearch(0, null, null, next, null, nextReq)
                      }}
                    >
                      <span className="mobile-filetype-quick-prefix mobile-filetype-quick-prefix--asterisk" aria-hidden="true">*</span> Any
                    </button>
                    <button
                      type="button"
                      className={`mobile-filetype-quick-btn ${mehQuickActiveStyle ? 'mobile-filetype-quick-btn--active' : ''}`}
                      onClick={(e) => {
                        e.preventDefault()
                        if (mehQuickSelected && fileTypesForLabel.size === 0) return
                        skipFileTypeSearchRef.current = true
                        lastFileTypeOrViewSearchRef.current = Date.now()
                        const next = new Set<string>()
                        setFileTypeQuickMode(FileTypeQuickMode.Meh)
                        setFileTypeFilters(next)
                        setRequiredFileTypes(new Set())
                        setSearchParams(buildSearchParams(next, null, undefined, undefined, FileTypeQuickMode.Meh, new Set()), { replace: true })
                        fetchSearch(0, null, null, next, null, new Set())
                      }}
                    >
                      <span className="mobile-filetype-quick-prefix" aria-hidden="true">×</span> Meh
                    </button>
                  </div>
                  <div className="mobile-filetype-dropdown-require-header" aria-hidden="true">
                    <span className="mobile-filetype-dropdown-require-header-label">Must include</span>
                    <span className="mobile-filetype-dropdown-require-header-mark">!</span>
                  </div>
                  {groupFileTypes(displayFileTypes).map(({ group, types }) => {
                    const allSelectedGroup = types.every((ft) => fileTypeSetHas(fileTypeFilters, ft))
                    const someSelected = types.some((ft) => fileTypeSetHas(fileTypeFilters, ft))
                    return (
                      <div key={group ?? 'other'} className="mobile-filetype-group">
                        {group != null && (
                          <div className="mobile-filetype-group-header-row">
                            <label className="mobile-filetype-group-header">
                              <input
                                type="checkbox"
                                ref={(el) => { if (el) el.indeterminate = someSelected && !allSelectedGroup }}
                                checked={allSelectedGroup}
                                onChange={() => {
                                  skipFileTypeSearchRef.current = true
                                  lastFileTypeOrViewSearchRef.current = Date.now()
                                  const next = new Set([...fileTypeFilters].map(normalizeFileTypeToken))
                                  if (allSelectedGroup) types.forEach((t) => next.delete(normalizeFileTypeToken(t)))
                                  else types.forEach((t) => next.add(normalizeFileTypeToken(t)))
                                  const nextReq = pruneRequiredFileTypes(next, requiredFileTypes)
                                  if (anyQuickSelected) setFileTypeQuickMode(FileTypeQuickMode.Meh)
                                  setFileTypeFilters(next)
                                  setRequiredFileTypes(nextReq)
                                  setSearchParams(buildSearchParams(next, null, undefined, undefined, anyQuickSelected ? FileTypeQuickMode.Meh : fileTypeQuickMode, nextReq), { replace: true })
                                  fetchSearch(0, null, null, next, null, nextReq)
                                }}
                              />
                              {group}
                            </label>
                            <button
                              type="button"
                              className="mobile-filetype-group-complement"
                              title={`Complement selection in ${group}`}
                              aria-label={`Complement selection in ${group}`}
                              disabled={!someSelected || allSelectedGroup}
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                skipFileTypeSearchRef.current = true
                                lastFileTypeOrViewSearchRef.current = Date.now()
                                const next = new Set([...fileTypeFilters].map(normalizeFileTypeToken))
                                types.forEach((t) => {
                                  const nt = normalizeFileTypeToken(t)
                                  if (next.has(nt)) next.delete(nt)
                                  else next.add(nt)
                                })
                                const nextReq = pruneRequiredFileTypes(next, requiredFileTypes)
                                if (anyQuickSelected) setFileTypeQuickMode(FileTypeQuickMode.Meh)
                                setFileTypeFilters(next)
                                setRequiredFileTypes(nextReq)
                                setSearchParams(buildSearchParams(next, null, undefined, undefined, anyQuickSelected ? FileTypeQuickMode.Meh : fileTypeQuickMode, nextReq), { replace: true })
                                fetchSearch(0, null, null, next, null, nextReq)
                              }}
                            >
                              <img src="/complement.png" alt="" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                        {types.map((ft) => (
                          <div key={ft} className="mobile-filetype-option-row">
                            <label className="mobile-filetype-option">
                              <input
                                type="checkbox"
                                checked={fileTypeSetHas(fileTypeFilters, ft)}
                                onChange={() => {
                                  skipFileTypeSearchRef.current = true
                                  lastFileTypeOrViewSearchRef.current = Date.now()
                                  const nft = normalizeFileTypeToken(ft)
                                  const next = new Set([...fileTypeFilters].map(normalizeFileTypeToken))
                                  if (next.has(nft)) next.delete(nft)
                                  else next.add(nft)
                                  const nextReq = pruneRequiredFileTypes(next, requiredFileTypes)
                                  if (anyQuickSelected) setFileTypeQuickMode(FileTypeQuickMode.Meh)
                                  setFileTypeFilters(next)
                                  setRequiredFileTypes(nextReq)
                                  setSearchParams(buildSearchParams(next, null, undefined, undefined, anyQuickSelected ? FileTypeQuickMode.Meh : fileTypeQuickMode, nextReq), { replace: true })
                                  fetchSearch(0, null, null, next, null, nextReq)
                                }}
                              />
                              {ft}
                              {searchResult?.fileTypeCounts != null && typeof searchResult.fileTypeCounts[ft] === 'number' && (
                                <span className="mobile-filetype-option-count" aria-hidden="true"> ({formatCount(searchResult.fileTypeCounts[ft])})</span>
                              )}
                              {ft === 'Link' && <img src="/link.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {ft === 'PDF' && <img src="/pdf.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {['JPG', 'JPEG', 'GIF', 'WEBP', 'TIFF', 'PNG'].includes(ft) && <img src="/image.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {['RDF', 'TXT', 'DOC', 'DOCX'].includes(ft) && <img src="/document.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {['MP4', 'M4V', 'AVI', 'MOV', 'MKV'].includes(ft) && <img src="/video.svg" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {ft === 'MP3' && <img src="/audio.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {['EPUB', 'MOBI'].includes(ft) && <img src="/book.svg" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                              {ft === 'ZIP' && <img src="/zip.png" alt="" className="mobile-filetype-option-icon" aria-hidden="true" />}
                            </label>
                            <button
                              type="button"
                              className={`mobile-filetype-require-btn${fileTypeSetHas(requiredFileTypes, ft) ? ' mobile-filetype-require-btn--active' : ''}`}
                              title={
                                fileTypeSetHas(requiredFileTypes, ft)
                                  ? 'Must include this type (on)'
                                  : fileTypeSetHas(fileTypeFilters, ft)
                                    ? 'Require this type: result must include it'
                                    : 'Require this type (adds it to the filter if needed)'
                              }
                              aria-label={fileTypeSetHas(requiredFileTypes, ft) ? `Required: ${ft}` : `Require ${ft}`}
                              aria-pressed={fileTypeSetHas(requiredFileTypes, ft)}
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                skipFileTypeSearchRef.current = true
                                lastFileTypeOrViewSearchRef.current = Date.now()
                                const nft = normalizeFileTypeToken(ft)
                                const nextFt = new Set([...fileTypeFilters].map(normalizeFileTypeToken))
                                const nextReq = new Set([...requiredFileTypes].map(normalizeFileTypeToken))
                                if (nextReq.has(nft)) {
                                  nextReq.delete(nft)
                                } else {
                                  nextReq.add(nft)
                                  nextFt.add(nft)
                                }
                                if (anyQuickSelected) setFileTypeQuickMode(FileTypeQuickMode.Meh)
                                setFileTypeFilters(nextFt)
                                setRequiredFileTypes(nextReq)
                                setSearchParams(
                                  buildSearchParams(
                                    nextFt,
                                    null,
                                    undefined,
                                    undefined,
                                    anyQuickSelected ? FileTypeQuickMode.Meh : fileTypeQuickMode,
                                    nextReq
                                  ),
                                  { replace: true }
                                )
                                fetchSearch(0, null, null, nextFt, null, nextReq)
                              }}
                            >
                              !
                            </button>
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            );
          })()}
        </form>
        <SaveSearchButton getCurrent={currentSavedSearch} variant="mobile" />

        {searchError && <p className="mobile-search-error" role="alert">{searchError}</p>}
        {((searchMode === 'search' && searchResult?.warning) || (searchMode === 'duplicates' && duplicatesResult?.warning) || (searchMode === 'uniques' && uniquesResult?.warning)) && (
          <p className="search-cache-warning" role="status">
            {(searchMode === 'search' && searchResult?.warning) || (searchMode === 'duplicates' && duplicatesResult?.warning) || (searchMode === 'uniques' && uniquesResult?.warning)}
          </p>
        )}

        {isDupOrUniques && searching && (() => {
          const hasTotal = compareProgress.total > 0
          const hasProgress = hasTotal && compareProgress.current > 0 && compareElapsedSec > 0
          let etaSec: number | null = null
          if (hasProgress) {
            const rate = compareProgress.current / compareElapsedSec
            if (rate > 0) {
              const remaining = (compareProgress.total - compareProgress.current) / rate
              etaSec = Math.max(0, Math.round(remaining))
            }
          }
          // Smooth ETA using a moving average of the most recent 5 measurements
          let smoothedEtaSec: number | null = null
          if (etaSec != null) {
            const history = compareEtaHistoryRef.current
            history.push(etaSec)
            if (history.length > 5) history.splice(0, history.length - 5)
            const sum = history.reduce((acc, v) => acc + v, 0)
            smoothedEtaSec = Math.round(sum / history.length)
          } else {
            smoothedEtaSec = null
          }
          const etaLabel = smoothedEtaSec != null ? `${smoothedEtaSec}s` : '—'
          return (
            <div className="mobile-search-loading" aria-live="polite" aria-busy="true">
              <span className="mobile-search-spinner" aria-hidden="true" />
              <div
                className="search-compare-progress-wrap"
                role="progressbar"
                aria-valuenow={hasTotal ? compareProgress.current : undefined}
                aria-valuemin={0}
                aria-valuemax={hasTotal ? compareProgress.total : undefined}
                aria-label="Analysis progress"
              >
                <div className="search-compare-progress-track">
                  <div
                    className={`search-compare-progress-bar ${!hasTotal ? 'search-compare-progress-indeterminate' : ''}`}
                    style={hasTotal ? { width: `${(compareProgress.current / compareProgress.total) * 100}%` } : undefined}
                  />
                  {hasTotal && (() => {
                    const pct = Math.round((compareProgress.current / compareProgress.total) * 100)
                    return (
                      <span className={`search-compare-progress-percent ${pct < 50 ? 'search-compare-progress-percent-over-track' : ''}`}>{pct}%</span>
                    )
                  })()}
                </div>
                <span className="search-compare-progress-stats">
                  <span className="search-compare-progress-timer" aria-label="Estimated time remaining">
                    {etaLabel}
                  </span>
                  {hasTotal && <span className="search-compare-progress-stats-sep" aria-hidden="true">·</span>}
                  {hasTotal && (
                    <span className="search-compare-progress-count">{compareProgress.current}/{compareProgress.total}</span>
                  )}
                </span>
                <button type="button" className="mobile-search-cancel" onClick={cancelSearch} aria-label="Cancel search">
                  Cancel
                </button>
                <span className="search-compare-progress-spacer" aria-hidden="true" />
              </div>
            </div>
          )
        })()}

        <div className="mobile-troves-row">
          <button
            type="button"
            className="mobile-troves-btn"
            onClick={() => setShowTrovePicker((v) => !v)}
            aria-expanded={showTrovePicker}
            aria-label="Select troves"
          >
            <span className="mobile-troves-btn-label">{mobileTroveDropdownLabel}</span>
            <span className="mobile-troves-btn-change" aria-hidden="true" />
          </button>
          {searchMode === 'search' && searchResult != null && (showMobileViewModeToggle || (effectiveSearchResultsViewMode === 'list' && extraFieldKeysOnPage.length > 0)) && (
            <span className="mobile-view-and-size-wrap mobile-troves-row-right">
              {showMobileViewModeToggle && (
              <span className="mobile-view-mode-toggle" role="group" aria-label="Results view">
                <button
                  type="button"
                  className={`mobile-view-mode-btn ${effectiveSearchResultsViewMode === 'list' ? 'mobile-view-mode-btn--active' : ''}`}
                  onClick={() => {
                    skipViewModeSearchRef.current = true
                    lastFileTypeOrViewSearchRef.current = Date.now()
                    setSearchResultsViewMode('list')
                  }}
                  aria-pressed={effectiveSearchResultsViewMode === 'list'}
                  aria-label="List view"
                >
                  <img src="/list.png" alt="" aria-hidden="true" className="mobile-view-mode-btn-icon" />
                </button>
                <button
                  type="button"
                  className={`mobile-view-mode-btn ${effectiveSearchResultsViewMode === 'gallery' ? 'mobile-view-mode-btn--active' : ''}`}
                  onClick={() => {
                    skipViewModeSearchRef.current = true
                    lastFileTypeOrViewSearchRef.current = Date.now()
                    setSearchResultsViewMode('gallery')
                    const q = queryRef.current.trim()
                    if (q) fetchSearch(page, searchSortPicked ? effectiveSortBy : null, searchSortPicked ? effectiveSortDir : null)
                  }}
                  aria-pressed={effectiveSearchResultsViewMode === 'gallery'}
                  aria-label="Gallery view"
                >
                  <img src="/gallery.png" alt="" aria-hidden="true" className="mobile-view-mode-btn-icon" />
                </button>
              </span>
              )}
              {effectiveSearchResultsViewMode === 'list' && extraFieldKeysOnPage.length > 0 && (() => {
                const extraFieldKeysSelectedInPanel = extraFieldKeysOnPage.filter((k) => extraGridFieldsSelected.has(k))
                const extraFieldKeysNotSelectedInPanel = extraFieldKeysOnPage.filter((k) => !extraGridFieldsSelected.has(k))
                const extraFieldKeysSelectedFiltered = extraFieldKeysSelectedInPanel.filter((k) =>
                  extraFieldKeyMatchesFilter(k, extraFieldDropdownFilter)
                )
                const extraFieldKeysNotSelectedFiltered = extraFieldKeysNotSelectedInPanel.filter((k) =>
                  extraFieldKeyMatchesFilter(k, extraFieldDropdownFilter)
                )
                const renderExtraFieldOption = (jsonKey: string) => (
                  <label key={jsonKey} className="search-extra-fields-option" title={jsonKey}>
                    <input
                      type="checkbox"
                      checked={extraGridFieldsSelected.has(jsonKey)}
                      onChange={() => {
                        setExtraGridFieldsSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(jsonKey)) {
                            next.delete(jsonKey)
                          } else {
                            next.add(jsonKey)
                          }
                          return next
                        })
                      }}
                    />
                    {formatLittlePrinceFieldLabel(jsonKey)}
                  </label>
                )
                return (
                  <div
                    className="search-extra-fields-dropdown-wrap mobile-extra-fields-dropdown-wrap--toolbar"
                    ref={extraFieldDropdownRef}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className={`search-extra-fields-trigger-wrap${extraGridFieldsSelected.size > 0 ? ' search-extra-fields-trigger-wrap--active' : ''}`}>
                      <button
                        type="button"
                        className="search-extra-fields-dropdown-trigger"
                        onClick={() => setExtraFieldDropdownOpen((o) => !o)}
                        aria-haspopup="listbox"
                        aria-expanded={extraFieldDropdownOpen}
                        aria-label={
                          extraGridFieldsSelected.size === 0
                            ? 'Choose extra fields to show in the list'
                            : `Extra fields, ${extraGridFieldsSelected.size} selected`
                        }
                      >
                        <img
                          src="/add-column.png"
                          alt=""
                          className="mobile-extra-fields-trigger-icon"
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                    {extraFieldDropdownOpen && (
                      <div
                        className="search-extra-fields-dropdown-panel"
                        role="listbox"
                        aria-label="Extra fields to show as columns"
                      >
                        <div className="search-extra-fields-panel-header">
                          <div className="search-extra-fields-panel-filter-wrap">
                            <input
                              type="search"
                              className="search-extra-fields-panel-filter"
                              value={extraFieldDropdownFilter}
                              onChange={(e) => setExtraFieldDropdownFilter(e.target.value)}
                              onKeyDown={(e) => e.stopPropagation()}
                              placeholder="Filter…"
                              aria-label="Filter extra fields list"
                            />
                            {extraFieldDropdownFilter.trim() !== '' && (
                              <button
                                type="button"
                                className="search-extra-fields-panel-filter-clear"
                                title="Clear filter"
                                aria-label="Clear filter"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setExtraFieldDropdownFilter('')
                                }}
                              >
                                ×
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            className="search-extra-fields-panel-clear-btn"
                            disabled={extraGridFieldsSelected.size === 0}
                            onClick={() => {
                              if (extraGridFieldsSelected.size === 0) {
                                return
                              }
                              setExtraGridFieldsSelected(new Set())
                            }}
                            aria-label="Clear all selected extra field columns"
                          >
                            Clear
                          </button>
                        </div>
                        {extraFieldKeysSelectedFiltered.map(renderExtraFieldOption)}
                        {extraFieldKeysSelectedFiltered.length > 0 && extraFieldKeysNotSelectedFiltered.length > 0 && (
                          <div className="search-extra-fields-separator" aria-hidden="true">
                            <hr className="sidebar-separator" />
                          </div>
                        )}
                        {extraFieldKeysNotSelectedFiltered.map(renderExtraFieldOption)}
                      </div>
                    )}
                  </div>
                )
              })()}
              {showMobileViewModeToggle && effectiveSearchResultsViewMode === 'gallery' && (
                <span className="mobile-gallery-decorate-wrap">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={galleryDecorate}
                    aria-label={galleryDecorate ? 'Hide decorations' : 'Show decorations'}
                    title={galleryDecorate ? 'Hide decorations' : 'Show decorations'}
                    className="mobile-gallery-decorate-toggle"
                    onClick={handleGalleryDecorateToggle}
                  >
                    <img
                      src={galleryDecorate ? '/decorated-picture.png' : '/undecorated-picture.png'}
                      alt=""
                      aria-hidden="true"
                      className="mobile-gallery-decorate-toggle-icon"
                    />
                  </button>
                </span>
              )}
            </span>
          )}
        </div>
        {(searchMode === 'duplicates' && duplicatesResult != null) || (searchMode === 'uniques' && uniquesResult != null) ? (
          <div className="mobile-compare-options-row">
            {searchMode === 'duplicates' && duplicatesResult != null && (() => {
              const total = duplicatesResult.total ?? 0
              const size = duplicatesResult.size ?? dupPageSize
              const totalDupPages = size > 0 ? Math.ceil(total / size) : 0
              return (
                <>
                  {totalDupPages > 1 && (
                    <nav className="mobile-pagination mobile-troves-row-right" aria-label="Duplicate pages">
                      <button type="button" className="mobile-page-btn" disabled={duplicatesPage <= 0 || searching} onClick={() => fetchDuplicates(0)} aria-label="First page">«</button>
                      <button type="button" className="mobile-page-btn" disabled={duplicatesPage <= 0 || searching} onClick={() => fetchDuplicates(duplicatesPage - 1)} aria-label="Previous">‹</button>
                      <span className="mobile-page-info">{formatCount(duplicatesPage + 1)} / {formatCount(totalDupPages)}</span>
                      <button type="button" className="mobile-page-btn" disabled={duplicatesPage >= totalDupPages - 1 || searching} onClick={() => fetchDuplicates(duplicatesPage + 1)} aria-label="Next">›</button>
                      <button type="button" className="mobile-page-btn" disabled={duplicatesPage >= totalDupPages - 1 || searching} onClick={() => fetchDuplicates(totalDupPages - 1)} aria-label="Last page">»</button>
                    </nav>
                  )}
                  <div className="mobile-page-size-dropdown-wrap mobile-page-size-label mobile-page-size-label--end" ref={comparePageSizeDropdownRef}>
                    Size
                    <div className="mobile-page-size-trigger-wrap">
                      <button
                        type="button"
                        className="mobile-page-size-trigger"
                        onClick={() => setComparePageSizeDropdownOpen((o) => !o)}
                        disabled={searching}
                        aria-expanded={comparePageSizeDropdownOpen}
                        aria-haspopup="listbox"
                        aria-label="Page size"
                      >
                        {formatCount(dupPageSize)}
                      </button>
                    </div>
                    {comparePageSizeDropdownOpen && (
                      <div className="mobile-page-size-panel" role="listbox" aria-label="Page size">
                        {MOBILE_PAGE_SIZE_OPTIONS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            role="option"
                            aria-selected={dupPageSize === n}
                            className={`mobile-page-size-option${dupPageSize === n ? ' mobile-page-size-option--selected' : ''}`}
                            onClick={() => {
                              setDupPageSize(n)
                              if (primaryTroveId.trim()) fetchDuplicates(0, n)
                              const nextParams = buildSearchParams()
                              nextParams.set('size', String(n))
                              setSearchParams(nextParams, { replace: true })
                              setComparePageSizeDropdownOpen(false)
                            }}
                          >
                            {dupPageSize === n ? '✓ ' : ''}{formatCount(n)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )
            })()}
            {searchMode === 'uniques' && uniquesResult != null && (() => {
              const total = uniquesResult.total ?? 0
              const size = uniquesResult.size ?? uniqPageSize
              const totalUniqPages = size > 0 ? Math.ceil(total / size) : 0
              return (
                <>
                  {totalUniqPages > 1 && (
                    <nav className="mobile-pagination mobile-troves-row-right" aria-label="Uniques pages">
                      <button type="button" className="mobile-page-btn" disabled={uniquesPage <= 0 || searching} onClick={() => fetchUniques(0)} aria-label="First page">«</button>
                      <button type="button" className="mobile-page-btn" disabled={uniquesPage <= 0 || searching} onClick={() => fetchUniques(uniquesPage - 1)} aria-label="Previous">‹</button>
                      <span className="mobile-page-info">{formatCount(uniquesPage + 1)} / {formatCount(totalUniqPages)}</span>
                      <button type="button" className="mobile-page-btn" disabled={uniquesPage >= totalUniqPages - 1 || searching} onClick={() => fetchUniques(uniquesPage + 1)} aria-label="Next">›</button>
                      <button type="button" className="mobile-page-btn" disabled={uniquesPage >= totalUniqPages - 1 || searching} onClick={() => fetchUniques(totalUniqPages - 1)} aria-label="Last page">»</button>
                    </nav>
                  )}
                  <div className="mobile-page-size-dropdown-wrap mobile-page-size-label mobile-page-size-label--end" ref={comparePageSizeDropdownRef}>
                    Size
                    <div className="mobile-page-size-trigger-wrap">
                      <button
                        type="button"
                        className="mobile-page-size-trigger"
                        onClick={() => setComparePageSizeDropdownOpen((o) => !o)}
                        disabled={searching}
                        aria-expanded={comparePageSizeDropdownOpen}
                        aria-haspopup="listbox"
                        aria-label="Page size"
                      >
                        {formatCount(uniqPageSize)}
                      </button>
                    </div>
                    {comparePageSizeDropdownOpen && (
                      <div className="mobile-page-size-panel" role="listbox" aria-label="Page size">
                        {MOBILE_PAGE_SIZE_OPTIONS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            role="option"
                            aria-selected={uniqPageSize === n}
                            className={`mobile-page-size-option${uniqPageSize === n ? ' mobile-page-size-option--selected' : ''}`}
                            onClick={() => {
                              setUniqPageSize(n)
                              if (primaryTroveId.trim() && compareTroveIds.size > 0) fetchUniques(0, null, null, n)
                              const nextParams = buildSearchParams()
                              nextParams.set('size', String(n))
                              setSearchParams(nextParams, { replace: true })
                              setComparePageSizeDropdownOpen(false)
                            }}
                          >
                            {uniqPageSize === n ? '✓ ' : ''}{formatCount(n)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )
            })()}
          </div>
        ) : null}

        {showTrovePicker && (
          <div className={`mobile-trove-picker${isDupOrUniques ? ' mobile-trove-picker--with-tabs' : ''}`}>
            {isDupOrUniques && (() => {
              const primaryTabInvalid = searchMode === 'duplicates' ? !dupPrimaryTroveId : !uniqPrimaryTroveId
              const compareTabInvalid = searchMode === 'duplicates'
                ? false
                : (uniqCompareTroveIds.size === 0 || uniqCompareTroveIds.has(uniqPrimaryTroveId))
              return (
                <div className="mobile-primary-compare-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={trovePickerSubTab === 'primary'}
                    className={`mobile-primary-compare-tab ${trovePickerSubTab === 'primary' ? 'mobile-primary-compare-tab--active' : ''}`}
                    onClick={() => setTrovePickerSubTab('primary')}
                  >
                    <span>Primary</span>
                    {primaryTabInvalid && <img src="/exclamation.png" alt="" className="mobile-primary-compare-tab-invalid-icon" aria-hidden="true" />}
                  </button>
                  {primaryTroveId && compareTroveIds.size === 1 && (
                    <button
                      type="button"
                      className="mobile-primary-compare-swap-btn"
                      onClick={() => {
                        const compareId = [...compareTroveIds][0]
                        const oldPrimary = primaryTroveId
                        setPrimaryTroveId(compareId)
                        setCompareTroveIds(new Set([oldPrimary]))
                      }}
                      aria-label="Swap primary and compare troves"
                      title="Swap primary and compare troves"
                    >
                      <span className="mobile-primary-compare-swap-icon" aria-hidden="true">⇄</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={trovePickerSubTab === 'compare'}
                    className={`mobile-primary-compare-tab ${trovePickerSubTab === 'compare' ? 'mobile-primary-compare-tab--active' : ''}`}
                    onClick={() => setTrovePickerSubTab('compare')}
                  >
                    <span>Compare</span>
                    {compareTabInvalid && <img src="/exclamation.png" alt="" className="mobile-primary-compare-tab-invalid-icon" aria-hidden="true" />}
                  </button>
                </div>
              )
            })()}
            {(searchMode === 'duplicates' || searchMode === 'uniques') && primaryTroveId && (() => {
              const primaryName = troves.find((t) => t.id === primaryTroveId)?.name ?? primaryTroveId
              const compareIdsList = [...compareTroveIds]
              const secondaries = compareTroveIds.size === 1
                ? (troves.find((t) => t.id === compareIdsList[0])?.name ?? compareIdsList[0])
                : `${formatCount(compareTroveIds.size)} other troves`
              const boldSecondaries = trovePickerSubTab === 'compare'
              if (searchMode === 'duplicates') {
                const isSelfCompare = compareTroveIds.size === 0 || (compareTroveIds.size === 1 && compareTroveIds.has(primaryTroveId))
                if (isSelfCompare) {
                  return (
                    <p className="trove-picker-summary mobile-trove-picker-summary" aria-live="polite">
                      If self-compare, Duplicates in {primaryName}
                    </p>
                  )
                }
              }
              return (
                <p className="trove-picker-summary mobile-trove-picker-summary" aria-live="polite">
                  {searchMode === 'duplicates'
                    ? (boldSecondaries
                      ? <>In {primaryName} and <strong>{secondaries}</strong></>
                      : <><strong>In {primaryName}</strong> and {secondaries}</>)
                    : (boldSecondaries
                      ? <>In {primaryName} <strong>but NOT in {secondaries}</strong></>
                      : <><strong>In {primaryName}</strong> but NOT in {secondaries}</>)}
                </p>
              )
            })()}
            <div className="mobile-trove-filter-row">
              <div className="mobile-trove-filter-wrap">
                {!isDupOrUniques && (
                  <button
                    type="button"
                    className="mobile-trove-create-btn"
                    title="Create dynamic trove"
                    aria-label="Create dynamic trove"
                    onClick={() => { void handleCreateDynamicTrove() }}
                  >
                    +
                  </button>
                )}
                <input
                  type="text"
                  value={trovePickerFilter}
                  onChange={(e) => setTrovePickerFilter(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setTrovePickerFilter('') } }}
                  placeholder="Filter by trove name"
                  className="mobile-trove-picker-filter"
                  aria-label="Filter troves by name"
                />
                {trovePickerFilter && (
                  <button
                    type="button"
                    className="mobile-trove-filter-clear"
                    onClick={() => setTrovePickerFilter('')}
                    aria-label="Clear filter"
                  >
                    ×
                  </button>
                )}
              </div>
              <button type="button" onClick={() => setShowTrovePicker(false)} className="mobile-trove-picker-done">
                Done
              </button>
            </div>
            {!isDupOrUniques && (
              <p className="trove-picker-summary mobile-trove-picker-summary" aria-live="polite">
                {selectedTroveIds.size === 0
                  ? 'All troves will be searched.'
                  : `${formatCount(selectedTroveIds.size)} of ${formatCount(troves.length)} selected.`}
                {boostTroveId && (() => {
                  const name = troves.find((t) => t.id === boostTroveId)?.name ?? boostTroveId
                  return name ? ` ${name} will be boosted.` : null
                })()}
              </p>
            )}
            <div className="mobile-trove-clear-row">
              {isDupOrUniques ? (
                <>
                  {trovePickerSubTab === 'primary' && primaryTroveId && (
                    <button type="button" onClick={clearPrimaryTroves} className="mobile-trove-clear" aria-label="Clear primary trove">
                      Clear
                    </button>
                  )}
                  {trovePickerSubTab === 'compare' && compareTroveIds.size > 0 && (
                    <button type="button" onClick={clearCompareTroves} className="mobile-trove-clear" aria-label="Clear compare troves">
                      Clear
                    </button>
                  )}
                </>
              ) : (
                <button type="button" onClick={clearTroves} className="mobile-trove-clear" aria-label="Clear selection">
                  Clear
                </button>
              )}
              {searchMode === 'duplicates' && primaryTroveId && (
                <span
                  className={`mobile-compare-to-self-text ${isCompareToSelfVisible(primaryTroveId, compareTroveIds) ? '' : 'mobile-compare-to-self--invisible'}`}
                  aria-hidden="true"
                >
                  Comparing to self
                </span>
              )}
            </div>
            <TroveDirLinksPanel
              troves={troves}
              onConnectionChange={refreshDirLinkedTroves}
              troveFilter={trovePickerFilter}
            />
            {renderTroveGroupsSection(trovePickerFilter)}
            <ul className="mobile-trove-list">
              {isDupOrUniques && trovePickerSubTab === 'primary'
                ? (() => {
                    const primaryRow = primaryTroveId ? troves.find((t) => t.id === primaryTroveId) : undefined
                    const rest = filteredTroves.filter((t) => t.id !== primaryTroveId)
                    const primaryLi = (t: (typeof troves)[number]) => (
                      <li key={t.id} className="mobile-trove-item">
                        <label className="mobile-trove-label">
                          <input
                            type="radio"
                            name="mobile-primary-trove"
                            checked={primaryTroveId === t.id}
                            onChange={() => setPrimary(t.id)}
                          />
                          <span className={t.id.startsWith('sister-1-of-') ? 'mobile-trove-name--sister' : undefined}>{t.name}</span>
                        </label>
                        <button type="button" className="mobile-trove-only-link" onClick={(e) => { e.preventDefault(); setPrimary(t.id); setShowTrovePicker(false) }} aria-label={`Set primary: ${t.name}`} title="Only this trove"><img src="/target.png" alt="" className="mobile-trove-only-icon" /><span className="trove-booster" aria-hidden="true">↑</span></button>
                      </li>
                    )
                    return (
                      <>
                        {primaryRow ? primaryLi(primaryRow) : null}
                        {primaryRow && rest.length > 0 ? (
                          <li className="mobile-trove-list-separator" aria-hidden="true">
                            <hr className="mobile-trove-separator" />
                          </li>
                        ) : null}
                        {rest.map((t) => primaryLi(t))}
                      </>
                    )
                  })()
                : isDupOrUniques && trovePickerSubTab === 'compare'
                  ? (() => {
                      const compareTop = [...compareTroveIds]
                        .map((id) => troves.find((tr) => tr.id === id))
                        .filter((tr): tr is NonNullable<typeof tr> => tr != null)
                      const compareRest = filteredTroves.filter((t) => !compareTroveIds.has(t.id))
                      const compareLi = (t: (typeof troves)[number]) => {
                        // The primary can't be checked as a compare target here, but can always be unchecked.
                        const isPrimaryDisabled = t.id === primaryTroveId && !compareTroveIds.has(t.id)
                        return (
                          <li key={t.id} className={`mobile-trove-item ${compareTroveIds.has(t.id) ? ' mobile-trove-item--selected' : ''}${isPrimaryDisabled ? ' mobile-trove-item--disabled' : ''}`}>
                            <label className="mobile-trove-label">
                              <input
                                type="checkbox"
                                checked={compareTroveIds.has(t.id)}
                                disabled={isPrimaryDisabled}
                                onChange={() => !isPrimaryDisabled && toggleCompare(t.id)}
                              />
                              <span className={t.id.startsWith('sister-1-of-') ? 'mobile-trove-name--sister' : undefined}>{t.name}</span>
                            </label>
                            {(compareTroveIds.size !== 1 || !compareTroveIds.has(t.id) || t.id === primaryTroveId) && (
                              <span className="mobile-trove-only-actions">
                                <button type="button" className="mobile-trove-only-link mobile-trove-only-link--target" onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleCompareTargetClick(t.id) }} aria-label={`Compare only ${t.name}`} title="Only this trove"><img src="/target.png" alt="" className="mobile-trove-only-icon" /></button>
                              </span>
                            )}
                          </li>
                        )
                      }
                      return (
                        <>
                          {compareTop.map((t) => compareLi(t))}
                          {compareTop.length > 0 && compareRest.length > 0 ? (
                            <li className="mobile-trove-list-separator" aria-hidden="true">
                              <hr className="mobile-trove-separator" />
                            </li>
                          ) : null}
                          {compareRest.map((t) => compareLi(t))}
                        </>
                      )
                    })()
                  : (() => {
                      const { selected, notSelected } = mobileSearchTrovesWithResults
                      const renderTrove = (t) => {
                        const resultCount =
                          searchResult != null
                            ? (searchResult.troveCounts != null && typeof searchResult.troveCounts === 'object'
                              ? (searchResult.troveCounts[t.id] ?? 0)
                              : (Array.isArray(results) ? results.filter((r) => r.troveId === t.id).length : 0))
                            : 0
                        return (
                          <li key={t.id} className={`mobile-trove-item${selectedTroveIds.has(t.id) ? ' mobile-trove-item--selected' : ''}${searchResult != null && resultCount > 0 ? ' mobile-trove-item--has-results' : ''}`}>
                            {t.dynamic === true && (
                              <button
                                type="button"
                                className="mobile-trove-delete-btn"
                                title={`Delete dynamic trove ${t.name}`}
                                aria-label={`Delete dynamic trove ${t.name}`}
                                onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  void handleDeleteDynamicTrove(t.id, t.name, t.count ?? 0)
                                }}
                              >
                                ×
                              </button>
                            )}
                            <label className="mobile-trove-label">
                              <input type="checkbox" checked={selectedTroveIds.has(t.id)} onChange={() => toggleTrove(t.id)} />
                              <span className={t.id.startsWith('sister-1-of-') ? 'mobile-trove-name--sister' : undefined}>
                                {t.name}{' '}
                                {searchResult != null
                                  ? (resultCount > 0
                                    ? <span className="mobile-trove-count-suffix">({formatCount(resultCount)}/{formatCount(t.count ?? 0)})</span>
                                    : `(${formatCount(resultCount)}/${formatCount(t.count ?? 0)})`)
                                  : `(${formatCount(t.count ?? 0)})`}
                              </span>
                            </label>
                            {(selectedTroveIds.size !== 1 || !selectedTroveIds.has(t.id)) && (
                              <span className="mobile-trove-only-actions">
                                <button type="button" className="mobile-trove-only-link mobile-trove-only-link--target" disabled={selectedTroveIds.size === 1 && !selectedTroveIds.has(t.id)} onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleTargetClick(t.id) }} aria-label={`Search only ${t.name}`} title="Only this trove"><img src="/target.png" alt="" className="mobile-trove-only-icon" /></button>
                                <button type="button" className={`mobile-trove-only-link mobile-trove-only-link--boost${boostTroveId === t.id ? ' mobile-trove-only-link--boost-active' : ''}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleBoostClick(t.id) }} aria-label={boostTroveId === t.id ? `Boost on for ${t.name}` : `Boost ${t.name} in search results`} title={boostTroveId === t.id ? 'Boost on — results from this trove rank higher' : 'Boost this trove in search results'}><span className="trove-booster" aria-hidden="true">↑</span></button>
                              </span>
                            )}
                          </li>
                        )
                      }
                      return (
                        <>
                          {selected.map(renderTrove)}
                          {selected.length > 0 && notSelected.length > 0 && (
                            <li className="mobile-trove-list-separator" aria-hidden="true">
                              <hr className="mobile-trove-separator" />
                            </li>
                          )}
                          {notSelected.map(renderTrove)}
                        </>
                      )
                    })()
              }
            </ul>
          </div>
        )}

        {searchMode === 'search' && searchResult != null && (
          <>
            {results.length === 0 && searchQuery.trim() && !searching && (
              <p className="mobile-no-results">No items.</p>
            )}
            {results.length > 0 && (
              <div className={`mobile-search-results-grid${mobileOverflowDropdownOpen ? ' mobile-filetype-dropdown-open' : ''}${!showSearchPaginationControls ? ' mobile-search-results-grid--no-pager' : ''}`}>
                {showSearchPaginationControls && (
                  <div className="mobile-view-mode-row">
                    <nav className="mobile-pagination" aria-label="Pages">
                      <button
                        type="button"
                        className="mobile-page-btn"
                        disabled={page <= 0 || searching}
                        onClick={() => goToPage(0)}
                        aria-label="First page"
                      >
                        «
                      </button>
                      <button
                        type="button"
                        className="mobile-page-btn"
                        disabled={page <= 0 || searching}
                        onClick={() => goToPage(page - 1)}
                        aria-label="Previous page"
                      >
                        ‹
                      </button>
                      <span className="mobile-page-info">
                        Page{' '}
                        <input
                          type="text"
                          className="mobile-page-input"
                          value={mobileSearchPageInput}
                          onChange={(e) => setMobileSearchPageInput(e.target.value)}
                          onKeyDown={(e) => handleMobileSearchPageInputKeyDown(e, totalPages, page)}
                          aria-label="Current page"
                        />{' '}
                        / {formatCount(totalPages)}
                      </span>
                      <button
                        type="button"
                        className="mobile-page-btn"
                        disabled={page >= totalPages - 1 || searching}
                        onClick={() => goToPage(page + 1)}
                        aria-label="Next page"
                      >
                        ›
                      </button>
                      <button
                        type="button"
                        className="mobile-page-btn"
                        disabled={page >= totalPages - 1 || searching}
                        onClick={() => goToPage(totalPages - 1)}
                        aria-label="Last page"
                      >
                        »
                      </button>
                    </nav>
                    <div className="mobile-page-size-dropdown-wrap mobile-page-size-label mobile-page-size-label--end" ref={pageSizeDropdownRef}>
                      Size
                      <div className="mobile-page-size-trigger-wrap">
                        <button
                          type="button"
                          className="mobile-page-size-trigger"
                          onClick={() => setPageSizeDropdownOpen((o) => !o)}
                          disabled={searching}
                          aria-expanded={pageSizeDropdownOpen}
                          aria-haspopup="listbox"
                          aria-label="Page size"
                        >
                          {formatCount(pageSize)}
                        </button>
                      </div>
                      {pageSizeDropdownOpen && (
                        <div className="mobile-page-size-panel" role="listbox" aria-label="Page size">
                          {MOBILE_PAGE_SIZE_OPTIONS.map((n) => (
                            <button
                              key={n}
                              type="button"
                              role="option"
                              aria-selected={pageSize === n}
                              className={`mobile-page-size-option${pageSize === n ? ' mobile-page-size-option--selected' : ''}`}
                              onClick={() => {
                                applyPageSizeChange(n)
                                setPageSizeDropdownOpen(false)
                              }}
                            >
                              {pageSize === n ? '✓ ' : ''}{formatCount(n)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {searchResult?.hiddenByDefaultFilter != null && (
                  <p className="mobile-default-filter-note">
                    <DefaultFilterToggle
                      hidden={searchResult.hiddenByDefaultFilter}
                      showingAll={showAllRows}
                      onToggle={toggleShowAllRows}
                    />
                  </p>
                )}
                <SearchResultsGrid
                  data={results}
                  sortBy={gridSortBy}
                  sortDir={effectiveSortDir}
                  titleFieldLabel={searchResult?.titleField ?? null}
                  onSortChange={(col, dir) =>
                    fetchSearch(0, col ? nextSortChain(gridSortChain, effectiveSortDir, col, dir) : col, dir)
                  }
                  showScoreColumn={searchQuery.trim() !== '*'}
                  viewMode={effectiveSearchResultsViewMode}
                  afterFilterSlot={mobileGallerySortAfterFilterSlot}
                  hideTroveInGallery={selectedTroveIds.size === 1 && !hasSisterResults}
                  hideTroveInList={selectedTroveIds.size === 1 && !hasSisterResults}
                  showPdfSashInGallery
                  showGalleryDecorations={galleryDecorate}
                  isMobile
                  visibleExtraFieldKeys={visibleExtraFieldKeysForGrid}
                  onFetchAllForCopy={async () => fullSearchResultsRef.current}
                  languageCodeMap={languageCodeMap}
                  dirLinkedTroveIds={dirLinkedTroveIds}
                  currentPage={page}
                  totalPages={totalPages}
                  onPrevPage={() => goToPage(page - 1)}
                  onNextPage={() => goToPage(page + 1)}
                  showDeleteItem={searchMode === 'search' && dynamicTroveIds.size > 0}
                  onDeleteItem={handleDeleteDynamicItem}
                  onEditItem={handleEditDynamicItem}
                  isItemEditable={isDynamicItemRow}
                />
              </div>
            )}
          </>
        )}

        {searchMode === 'duplicates' && duplicatesResult != null && !searching && (
          <div className="mobile-dup-uniques-results">
            <DuplicateResultsView
              rows={Array.isArray(duplicatesResult.rows) ? duplicatesResult.rows : []}
              sortBy={duplicatesSortBy}
              sortDir={duplicatesSortDir}
              onSortChange={(col, dir) => fetchDuplicates(0, null, col, dir)}
              onOpenRawSource={(payload) => setCompareRawSourceLightbox(payload)}
              onFetchAllRowsForCopy={async () => fullDuplicatesRowsRef.current}
              showDeletePrimary={primaryDynamicTroveId != null}
              onDeletePrimary={primaryDynamicTroveId != null ? handleDeleteDupPrimary : null}
            />
          </div>
        )}

        {searchMode === 'uniques' && uniquesResult != null && !searching && (
          <div className="mobile-dup-uniques-results">
            <UniquesResultsView
              results={Array.isArray(uniquesResult.results) ? uniquesResult.results : []}
              sortBy={uniquesSortBy}
              sortDir={uniquesSortDir}
              onSortChange={(col, dir) => fetchUniques(0, col, dir)}
              onOpenRawSource={(payload) => setCompareRawSourceLightbox(payload)}
              onFetchAllResultsForCopy={async () => fullUniquesResultsRef.current}
            />
          </div>
        )}
        </div>
        </div>
      </main>
      {compareRawSourceLightbox && typeof document !== 'undefined' && createPortal(
        <div
          className="search-raw-source-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Raw source"
          onClick={() => setCompareRawSourceLightbox(null)}
        >
          <button type="button" className="search-thumb-lightbox-close" onClick={() => setCompareRawSourceLightbox(null)} aria-label="Close">×</button>
          <div className="search-raw-source-lightbox-content" onClick={(e) => e.stopPropagation()}>
            {compareRawSourceLightbox.title && (
              <div className="search-thumb-lightbox-title">
                {compareRawSourceLightbox.title}
              </div>
            )}
            <pre className="search-raw-source-lightbox-pre">{compareRawSourceLightbox.rawSourceItem}</pre>
          </div>
          <div className="search-raw-source-lightbox-footer" onClick={(e) => e.stopPropagation()}>
            <div className="search-thumb-lightbox-raw-wrap">
              <span className="search-thumb-lightbox-raw-btn search-thumb-lightbox-raw-btn--label" aria-hidden="true">RAW</span>
            </div>
          </div>
        </div>,
        document.body
      )}
      <footer className="mobile-footer">
        <div className="mobile-footer-row mobile-footer-row--singleline">
          <Link to={location.search ? `/?${location.search.slice(1)}` : '/'} className="mobile-footer-link" onClick={() => sessionStorage.setItem('morsorPreferDesktop', 'true')}>Desktop</Link>
          <span className="mobile-footer-middle">
            {statusMessage && (
              <>
                <span className="mobile-status-message" role="status">
                  <span
                    className="mobile-status-icon-wrap"
                    title={`Status: ${statusTooltip || statusMessage}`}
                    aria-label={`Status: ${statusTooltip || statusMessage}`}
                  >
                    <img
                      src={statusMessage === 'Server OK' ? '/data_ok.png' : '/data_error.png'}
                      alt={statusMessage === 'Server OK' ? 'Server OK' : 'Server not OK'}
                      className="mobile-status-icon"
                    />
                  </span>
                </span>
                <span className="mobile-footer-sep" aria-hidden="true">·</span>
              </>
            )}
            {cacheEntries > 0 && (
              <>
                <button
                  type="button"
                  className="mobile-footer-link mobile-clear-cache-btn"
                  aria-label="Clear cache"
                  onClick={() => {
                    const headers = { ...getApiAuthHeaders() }
                    const token = getCsrfToken()
                    if (token) headers['X-XSRF-TOKEN'] = token
                    fetch('/api/cache/clear', { method: 'POST', credentials: 'include', headers })
                      .then((res) => { if (res.status === 401) { window.location.href = '/login'; return }; if (res.ok) refreshStatusMessage() })
                      .catch(() => {})
                  }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    <line x1="10" y1="11" x2="10" y2="17" />
                    <line x1="14" y1="11" x2="14" y2="17" />
                  </svg>
                  <span>{renderCacheLabel()}</span>
                </button>
                <span className="mobile-footer-sep" aria-hidden="true">·</span>
              </>
            )}
            {trovesDataStale && !reloadTrovesInProgress && (
              <>
                <button
                  type="button"
                  ref={staleIndicatorRef}
                  className="app-footer-stale-indicator"
                  title={staleTroveIds ? `Trove data has changed: ${staleTroveIds}` : 'Trove data has changed'}
                  aria-label={staleTroveIds ? `Trove data has changed: ${staleTroveIds}` : 'Trove data has changed'}
                  aria-haspopup="dialog"
                  aria-expanded={staleIndicatorPopoverOpen}
                  onClick={() => setStaleIndicatorPopoverOpen((o) => !o)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                  <TrovesStaleTrovesPopover
                    open={staleIndicatorPopoverOpen}
                    troveIds={parseTroveIds(staleTroveIds)}
                    anchorRef={staleIndicatorRef}
                    onClose={() => setStaleIndicatorPopoverOpen(false)}
                  />
                </button>
                <span className="mobile-footer-sep" aria-hidden="true">·</span>
              </>
            )}
            <button
              type="button"
              className="mobile-footer-link mobile-clear-cache-btn mobile-reload-troves-btn"
              aria-label="Reload troves"
              onClick={async () => {
                if (reloadInProgressRef.current) return
                setTrovesStale(false)
                setTrovesDataStale(false)
                clearDismissedTroveIds()
                reloadInProgressRef.current = true
                const runId = ++reloadRunIdRef.current
                setReloadTrovesInProgress(true)
                setReloadTrovesProgress({ current: 0, total: 0 })
                const controller = new AbortController()
                reloadAbortControllerRef.current = controller
                const partialIds = partialReloadIdsRef.current
                partialReloadIdsRef.current = ''
                const reloadUrl = partialIds
                  ? `/api/troves/reload/stream?ids=${encodeURIComponent(partialIds)}`
                  : '/api/troves/reload/stream'
                const makeReloadHeaders = () => {
                  const h = { ...getApiAuthHeaders() }
                  const t = getCsrfToken()
                  if (t) h['X-XSRF-TOKEN'] = t
                  return h
                }
                try {
                  let res = await fetch(reloadUrl, { method: 'POST', credentials: 'include', headers: makeReloadHeaders(), signal: controller.signal })
                  if (res.status === 401) { window.location.href = '/login'; return }
                  // 403 usually means the XSRF-TOKEN cookie was absent; the 403 response sets it — retry once
                  if (res.status === 403) {
                    res = await fetch(reloadUrl, { method: 'POST', credentials: 'include', headers: makeReloadHeaders(), signal: controller.signal })
                    if (res.status === 401) { window.location.href = '/login'; return }
                  }
                  if (!res.ok || !res.body) {
                    if (runId === reloadRunIdRef.current) {
                      reloadInProgressRef.current = false
                      setReloadTrovesInProgress(false)
                    }
                    return
                  }
                  const reader = res.body.getReader()
                  const decoder = new TextDecoder()
                  let buffer = ''
                  while (true) {
                    const { value, done } = await reader.read()
                    if (done) break
                    buffer += decoder.decode(value, { stream: true })
                    const lines = buffer.split('\n')
                    buffer = lines.pop() ?? ''
                    for (const line of lines) {
                      if (!line.trim()) continue
                      try {
                        const data = JSON.parse(line)
                        if (data.type === 'progress') setReloadTrovesProgress({ current: data.current ?? 0, total: data.total ?? 0 })
                        else if (data.type === 'done') {
                          queryCache.clear()
                          clearLanguageCodeMapCache()
                          const r = await fetch('/api/troves', { credentials: 'include', headers: { ...getApiAuthHeaders() } })
                          if (r.ok) { const arr = await r.json(); if (Array.isArray(arr)) setTroves(arr) }
                          ensureLanguageCodeMap(getApiAuthHeaders())
                            .then(setLanguageCodeMap)
                            .catch(() => setLanguageCodeMap(null))
                          refreshStatusMessage()
                        }
                      } catch (_) {}
                    }
                  }
                } catch (_) {}
                setReloadTrovesProgress({ current: 0, total: 0 })
                if (runId === reloadRunIdRef.current) {
                  reloadInProgressRef.current = false
                  setReloadTrovesInProgress(false)
                }
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M17.661 18.993A9 9 0 1 1 16.361 4.13" />
                <path
                  d="M14.108 0.528 L12.709 5.98 L18.21 4.181 Z"
                  fill="currentColor"
                  stroke="currentColor"
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </svg>
              <span className="mobile-reload-label">troves</span>
            </button>
          </span>
          <span className="mobile-footer-sep" aria-hidden="true">·</span>
          <Link to="/history" className="mobile-footer-link">
            History
          </Link>
          <button
            type="button"
            className="mobile-footer-link mobile-footer-logout-btn"
            onClick={() => {
              performLogout()
                .then(() => { window.location.href = '/login' })
                .catch(() => { window.alert('Logout failed. Please try again.') })
            }}
          >
            Logout
          </button>
        </div>
      {trovesStale && !reloadTrovesInProgress && createPortal(
        <div className="troves-stale-banner mobile-troves-stale-banner" role="alert">
          <span className="troves-stale-message">
            {(() => {
              const troveIdsList = parseTroveIds(staleTroveIds)
              const inlineIds = troveIdsList.slice(0, 2)
              const hasMore = troveIdsList.length > inlineIds.length
              return (
                <>
                  {troveIdsList.length} {troveIdsList.length === 1 ? 'trove' : 'troves'} updated
                  {inlineIds.length > 0 ? `: ${inlineIds.join(', ')}` : ''}
                  {hasMore && (
                    <>
                      {', '}
                      <button
                        type="button"
                        ref={staleEllipsisRef}
                        className="troves-stale-ellipsis-btn"
                        aria-haspopup="dialog"
                        aria-expanded={staleTrovesPopoverOpen}
                        aria-label="Show all updated troves"
                        onClick={() => setStaleTrovesPopoverOpen((o) => !o)}
                      >
                        …
                      </button>
                    </>
                  )}
                  .
                  <TrovesStaleTrovesPopover
                    open={staleTrovesPopoverOpen}
                    troveIds={troveIdsList}
                    anchorRef={staleEllipsisRef}
                    onClose={() => setStaleTrovesPopoverOpen(false)}
                  />
                </>
              )
            })()}
          </span>
          <button
            type="button"
            className="troves-stale-reload-btn"
            onClick={() => {
              setTrovesStale(false)
              setStaleTrovesPopoverOpen(false)
              clearDismissedTroveIds()
              skipNextStalePollRef.current = true
              partialReloadIdsRef.current = staleTroveIds
              document.querySelector<HTMLButtonElement>('.mobile-reload-troves-btn')?.click()
            }}
          >
            Reload
          </button>
          <button
            type="button"
            className="troves-stale-dismiss-btn"
            aria-label="Dismiss"
            onClick={() => {
              setTrovesStale(false)
              setStaleTrovesPopoverOpen(false)
              setDismissedTroveIds(parseTroveIds(staleTroveIds))
            }}
          >
            ✕
          </button>
        </div>,
        document.body
      )}
      {reloadTrovesInProgress && (
        <div className="reload-troves-overlay" role="dialog" aria-modal="true" aria-label="Reloading troves">
          <div className="reload-troves-popup">
            <p className="reload-troves-title">
              {reloadTrovesProgress.total > 0
                ? `Reloading ${reloadTrovesProgress.total} troves`
                : 'Reloading troves'}
            </p>
            {reloadTrovesProgress.total > 0 && (
              <div className="reload-troves-progress-wrap">
                <div className="reload-troves-progress-track">
                  <div
                    className="reload-troves-progress-fill"
                    style={{ width: `${Math.round((reloadTrovesProgress.current / reloadTrovesProgress.total) * 100)}%` }}
                  />
                  <span className="reload-troves-progress-percent">
                    {Math.round((reloadTrovesProgress.current / reloadTrovesProgress.total) * 100)}%
                  </span>
                </div>
              </div>
            )}
            <div className="reload-troves-actions">
              <button
                type="button"
                className="reload-troves-cancel-btn"
                onClick={() => reloadAbortControllerRef.current?.abort()}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      </footer>
    </div>
  )
}

export default MobileApp
