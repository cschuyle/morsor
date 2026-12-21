import { describe, it, expect } from 'vitest'
import { withoutDynamicItem, withDynamicItemRetitled } from './dynamicItemRows'
import { queryCache } from './queryCache'

const rows = () => ({
  count: 3,
  results: [
    { id: 'Fight Club', title: 'Fight Club', snippet: 'Fight Club', troveId: 'watch-list' },
    { id: 'Fight Club', title: 'Fight Club', troveId: 'dvds' },
    { id: 'Alien', title: 'Alien', troveId: 'watch-list' },
  ],
})

describe('dynamic item row updates', () => {
  it('removes only the row from that trove and lowers the count', () => {
    const next = withoutDynamicItem(rows(), 'watch-list', 'Fight Club')
    expect(next.results.map((r) => `${r.troveId}/${r.title}`)).toEqual(['dvds/Fight Club', 'watch-list/Alien'])
    expect(next.count).toBe(2)
  })

  it('retitles only the row from that trove, including id and snippet', () => {
    const next = withDynamicItemRetitled(rows(), 'watch-list', 'Fight Club', 'Fight Club (1999)')
    expect(next.results[0]).toMatchObject({ id: 'Fight Club (1999)', title: 'Fight Club (1999)', snippet: 'Fight Club (1999)' })
    expect(next.results[1].title).toBe('Fight Club')
    expect(next.count).toBe(3)
  })

  it('returns the same object when nothing matches', () => {
    const prev = rows()
    expect(withoutDynamicItem(prev, 'watch-list', 'Nope')).toBe(prev)
    expect(withDynamicItemRetitled(prev, 'dvds', 'Alien', 'X')).toBe(prev)
  })
})

describe('queryCache.clearForTroves', () => {
  it('drops entries for that trove and all-trove entries, keeps other troves', () => {
    queryCache.clear()
    const meta = { durationMs: 1 }
    queryCache.set('full:/api/search?query=x&trove=watch-list', 1, meta)
    queryCache.set('full:/api/search?query=x', 2, meta)
    queryCache.set('full:/api/search?query=x&trove=dvds', 3, meta)
    queryCache.set('full:/api/search?query=x&boostTrove=dvds', 4, meta)
    queryCache.clearForTroves(['watch-list'])
    expect(queryCache.get('full:/api/search?query=x&trove=watch-list')).toBeNull()
    expect(queryCache.get('full:/api/search?query=x')).toBeNull()
    expect(queryCache.get('full:/api/search?query=x&boostTrove=dvds')).toBeNull()
    expect(queryCache.get('full:/api/search?query=x&trove=dvds')?.data).toBe(3)
  })
})
