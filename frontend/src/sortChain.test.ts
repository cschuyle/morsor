import { describe, expect, it } from 'vitest'
import { nextSortChain, primarySortKey } from './sortChain'

describe('nextSortChain', () => {
  it('starts a chain from nothing', () => {
    expect(nextSortChain(null, 'asc', 'title', 'asc')).toBe('title')
  })

  it('keeps the previously picked column as a tie-breaker', () => {
    expect(nextSortChain('title', 'asc', 'extra:prescription', 'desc')).toBe('extra:prescription,title:asc')
  })

  it('moves a re-picked column to the front instead of repeating it', () => {
    expect(nextSortChain('extra:prescription,title:asc', 'desc', 'title', 'desc')).toBe(
      'title,extra:prescription:desc'
    )
  })

  it('toggling the first column keeps its tie-breakers', () => {
    expect(nextSortChain('extra:prescription,title:asc', 'desc', 'extra:prescription', 'asc')).toBe(
      'extra:prescription,title:asc'
    )
  })

  it('keeps at most three columns', () => {
    expect(nextSortChain('c,b:asc,a:desc', 'asc', 'd', 'desc')).toBe('d,c:asc,b:asc')
  })
})

describe('primarySortKey', () => {
  it('is the first key', () => {
    expect(primarySortKey('extra:prescription,title:asc')).toBe('extra:prescription')
    expect(primarySortKey('score')).toBe('score')
    expect(primarySortKey(null)).toBeNull()
  })
})
