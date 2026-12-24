/**
 * Tells whether the query in the URL is news to the page, or one it already has.
 *
 * What is typed goes to the URL, and the URL is applied to the page, also when something other than
 * the query changes (e.g. the troves arrive). The URL lags behind the typing, so applying its query
 * every time would overwrite newer text, or have the two chase each other forever.
 */
export interface UrlQueryTracker {
  /** The page is about to write these params to the URL. */
  wrote: (params: URLSearchParams) => void
  /** The page is applying these params: should it take over their query too? */
  isNews: (params: URLSearchParams) => boolean
}

/** The query together with its tab: each tab has its own. */
const queryOf = (params: URLSearchParams) => JSON.stringify([params.get('mode') ?? 'search', params.get('q') ?? ''])

export function createUrlQueryTracker(): UrlQueryTracker {
  let seen: string | null = null
  /** Written by the page and not seen in the URL yet, oldest first. */
  let written: string[] = []

  return {
    wrote(params) {
      written.push(queryOf(params))
    },
    isNews(params) {
      const query = queryOf(params)
      const index = written.indexOf(query)
      // Navigations can be merged: those written before this one will not be seen anymore.
      written = written.slice(index + 1)
      const isNews = query !== seen && index === -1
      if (isNews) written = []
      seen = query
      return isNews
    },
  }
}
