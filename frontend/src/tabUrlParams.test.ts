import { describe, expect, it } from 'vitest'
import { deserializeActiveTabFromUrl, parseFileTypesQueryValues, serializeActiveTabToUrl } from './tabUrlParams'
import type { Trove } from './types'

describe('parseFileTypesQueryValues', () => {
  it('splits comma-separated values like /api/search', () => {
    expect(parseFileTypesQueryValues(['MP4', 'PDF'])).toEqual(['MP4', 'PDF'])
    expect(parseFileTypesQueryValues(['MP4,MOV', 'PDF'])).toEqual(['MP4', 'MOV', 'PDF'])
    expect(parseFileTypesQueryValues(['MP4, PDF '])).toEqual(['MP4', 'PDF'])
  })

  it('maps URL to Link', () => {
    expect(parseFileTypesQueryValues(['URL', 'PDF,URL'])).toEqual(['Link', 'PDF', 'Link'])
  })

  it('uppercases extensions to match dropdown / backend', () => {
    expect(parseFileTypesQueryValues(['mp4'])).toEqual(['MP4'])
    expect(parseFileTypesQueryValues(['Mp4,pdf'])).toEqual(['MP4', 'PDF'])
  })

  it('ignores empty segments', () => {
    expect(parseFileTypesQueryValues(['MP4,,PDF', ''])).toEqual(['MP4', 'PDF'])
  })
})

describe('deserializeActiveTabFromUrl fileTypes', () => {
  const troves: Trove[] = []
  const urlTroveId = () => null

  it('parses comma-separated fileTypes in one query value', () => {
    const params = new URLSearchParams()
    params.set('q', 'x')
    params.set('fileTypes', 'MP4,MOV')
    const u = deserializeActiveTabFromUrl(params, troves, urlTroveId)
    expect(u.mode).toBe('search')
    expect(u.fileTypeFilters).toEqual(['MP4', 'MOV'])
  })
})

describe('show-all-rows flag', () => {
  const troves: Trove[] = []
  const urlTroveId = () => null

  it('reads all=1 and defaults to off', () => {
    const on = new URLSearchParams({ q: 'x', all: '1' })
    expect(deserializeActiveTabFromUrl(on, troves, urlTroveId).showAllRows).toBe(true)
    expect(deserializeActiveTabFromUrl(new URLSearchParams({ q: 'x' }), troves, urlTroveId).showAllRows).toBe(false)
  })

  it('writes all=1 only when on', () => {
    const base = {
      mode: 'search' as const,
      searchQuery: 'x',
      searchTroveIds: new Set<string>(),
      pageSize: 500,
      searchPage0Based: 0,
      fileTypeFilters: new Set<string>(),
      requiredFileTypes: new Set<string>(),
      fileTypeQuickMode: deserializeActiveTabFromUrl(new URLSearchParams(), troves, urlTroveId).fileTypeQuickMode,
      thumbnailOnly: false,
      boostTroveId: null,
      searchView: 'list' as const,
      extraGridFields: new Set<string>(),
      dupQuery: '',
      dupPrimary: '',
      dupCompare: new Set<string>(),
      dupPageSize: 50,
      dupPage0Based: null,
      duplicatesSortBy: null,
      duplicatesSortDir: 'asc' as const,
      uniqQuery: '',
      uniqPrimary: '',
      uniqCompare: new Set<string>(),
      uniqPageSize: 50,
      uniqPage0Based: null,
      uniquesSortBy: null,
      uniquesSortDir: 'asc' as const,
      effectiveSearchSortBy: null,
      effectiveSearchSortDir: null,
      troves,
      urlTroveId,
    }
    expect(serializeActiveTabToUrl({ ...base, showAllRows: true }).get('all')).toBe('1')
    expect(serializeActiveTabToUrl({ ...base, showAllRows: false }).has('all')).toBe(false)
  })
})
