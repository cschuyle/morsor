import { describe, expect, it } from 'vitest'
import { createUrlQueryTracker } from './urlQueryTracker'

const url = (search: string) => new URLSearchParams(search)

describe('createUrlQueryTracker', () => {
  it('takes the query of the first URL, and not again while it stays the same', () => {
    const tracker = createUrlQueryTracker()
    expect(tracker.isNews(url('q=a'))).toBe(true)
    expect(tracker.isNews(url('q=a&trove=t'))).toBe(false)
  })

  it('does not take back what the page wrote, also when some of it was skipped', () => {
    const tracker = createUrlQueryTracker()
    tracker.isNews(url(''))
    for (const q of ['a', 'ab', 'abc', 'abcd']) tracker.wrote(url(`q=${q}`))
    expect(tracker.isNews(url('')), 'the URL is not there yet').toBe(false)
    expect(tracker.isNews(url('q=ab'))).toBe(false)
    expect(tracker.isNews(url('q=abcd'))).toBe(false)
  })

  it('takes a query from outside, also one the page wrote earlier', () => {
    const tracker = createUrlQueryTracker()
    tracker.isNews(url(''))
    tracker.wrote(url('q=a'))
    tracker.isNews(url('q=a'))
    expect(tracker.isNews(url('q=other'))).toBe(true)
    expect(tracker.isNews(url('q=a'))).toBe(true)
  })

  it('takes the same query for another tab', () => {
    const tracker = createUrlQueryTracker()
    tracker.isNews(url('q=a'))
    expect(tracker.isNews(url('mode=duplicates&q=a'))).toBe(true)
  })
})
