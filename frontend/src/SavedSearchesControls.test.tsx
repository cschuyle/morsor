import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SaveSearchButton, SavedSearchesTable, savedSearchesDelimited } from './SavedSearchesControls'
import { stripPaginationParams } from './queryHistory'
import { compareSavedSearchSummary } from './queryHistoryLabels'

vi.mock('./savedQueriesApi', () => ({
  fetchSavedQueries: vi.fn(),
  saveQueryToAccount: vi.fn(),
  deleteSavedQuery: vi.fn(),
}))

import { deleteSavedQuery, fetchSavedQueries, saveQueryToAccount } from './savedQueriesApi'

const rows = [
  { id: 2, label: 'Zebra films', consoleQuery: 'q=zebra&trove=films', mode: 'search', summary: 's2', createdAt: '' },
  { id: 1, label: 'Apollo dups', consoleQuery: 'mode=duplicates&primary=a', mode: 'duplicates', summary: 's1', createdAt: '' },
]

const current = { consoleQuery: 'q=kitten&trove=pets', mode: 'search', summary: 'Search · list · kitten' }

describe('Saved searches', () => {
  beforeEach(() => {
    vi.mocked(fetchSavedQueries).mockResolvedValue(rows)
    vi.mocked(saveQueryToAccount).mockResolvedValue({ ...rows[0], id: 3 })
    vi.mocked(deleteSavedQuery).mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('saves the current search under the entered name', async () => {
    render(<SaveSearchButton getCurrent={() => current} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save this search' }))
    const input = screen.getByRole('textbox')
    expect(input).toHaveValue('Search · list · kitten')
    fireEvent.change(input, { target: { value: '  Kittens  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(saveQueryToAccount).toHaveBeenCalledWith({ ...current, label: 'Kittens' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('does not submit an enclosing form when saving', async () => {
    const outerSubmit = vi.fn((e) => e.preventDefault())
    render(
      <form onSubmit={outerSubmit}>
        <SaveSearchButton getCurrent={() => current} />
      </form>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save this search' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveQueryToAccount).toHaveBeenCalled())
    expect(outerSubmit).not.toHaveBeenCalled()
  })

  it('lists all saved searches by name and applies the clicked one', async () => {
    const onApply = vi.fn()
    render(<SavedSearchesTable onApply={onApply} />)
    const apollo = await screen.findByRole('button', { name: 'Apollo dups' })
    const zebra = screen.getByRole('button', { name: 'Zebra films' })
    expect(apollo.compareDocumentPosition(zebra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('Find duplicates')).toBeInTheDocument()
    fireEvent.click(zebra)
    expect(onApply).toHaveBeenCalledWith(rows[0])
  })

  it('removes a saved search after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SavedSearchesTable onApply={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Zebra films' }))
    await waitFor(() => expect(deleteSavedQuery).toHaveBeenCalledWith(2))
    await waitFor(() => expect(screen.queryByText('Zebra films')).not.toBeInTheDocument())
    expect(screen.getByText('Apollo dups')).toBeInTheDocument()
  })
})

describe('saved searches copy', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('Copy list copies the console URLs one per line, in table order', async () => {
    vi.mocked(fetchSavedQueries).mockResolvedValue(rows)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<SavedSearchesTable onApply={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Copy list' }))
    const o = window.location.origin
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${o}/?mode=duplicates&primary=a\n${o}/?q=zebra&trove=films`)
    )
  })

  it('builds CSV and TSV of the whole table', () => {
    const r = [{ id: 1, label: 'A, "b"', consoleQuery: 'q=x', mode: 'uniques', summary: 'tab\there', createdAt: '' }]
    expect(savedSearchesDelimited(r, ',')).toBe('Name,Tab,Description,Saved\n"A, ""b""",Find uniques,tab\there,')
    expect(savedSearchesDelimited(r, '\t')).toBe('Name\tTab\tDescription\tSaved\nA, "b"\tFind uniques\ttab here\t')
  })
})

describe('stripPaginationParams', () => {
  it('drops page params for every tab', () => {
    expect(stripPaginationParams('q=x&page=3&size=50&dpage=2&upage=4&trove=a')).toBe('q=x&trove=a')
  })
})

describe('compareSavedSearchSummary', () => {
  const troves = [
    { id: 'wl', name: 'Watch List' },
    { id: 'km', name: 'Kai Movies' },
  ] as Parameters<typeof compareSavedSearchSummary>[1]

  it('names primary and compare troves and shows * as all', () => {
    expect(compareSavedSearchSummary('Duplicates', troves, '*', 'wl', ['km'])).toBe(
      'Duplicates · Primary: Watch List · Compare: Kai Movies · all'
    )
  })

  it('shows the query text when there is one', () => {
    expect(compareSavedSearchSummary('Uniques', troves, 'alien', 'wl', ['km', 'x'])).toBe(
      'Uniques · Primary: Watch List · Compare: Kai Movies, x · alien'
    )
  })
})
