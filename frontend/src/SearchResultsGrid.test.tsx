import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SearchResultsGrid, collectExtraFieldKeysFromRows, gridExtraFieldKeys, pickableExtraFieldKeys } from './SearchResultsGrid'

describe('SearchResultsGrid copy titles', () => {
  const originalClipboard = navigator.clipboard

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    })
  })

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
  })

  it('copies search result titles one per line', async () => {
    render(
      <SearchResultsGrid
        data={[
          { id: '1', title: "Wayne's World", trove: 'Movies', score: 1.2 },
          { id: '2', title: 'Face-Off (1997)', trove: 'Movies', score: 1.1 },
          { id: '3', title: '   ', trove: 'Movies', score: 1.0 },
        ]}
        showScoreColumn
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy Titles' }))

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("Wayne's World\nFace-Off (1997)")
    })
    expect(screen.getByRole('status')).toHaveTextContent('Copied titles to the clipboard.')
  })

  it('copies filtered table as CSV and TSV', async () => {
    render(
      <SearchResultsGrid
        data={[
          { id: '1', title: "Wayne's World", trove: 'Movies', score: 1.2 },
          { id: '2', title: 'Face-Off (1997)', trove: 'Movies', score: 1.1 },
        ]}
        showScoreColumn
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "Title,Trove,Score\nWayne's World,Movies,1.20\nFace-Off (1997),Movies,1.10",
      )
    })
    expect(screen.getByRole('status')).toHaveTextContent('Copied a CSV table to the clipboard.')

    fireEvent.click(screen.getByRole('button', { name: 'TSV' }))
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "Title\tTrove\tScore\nWayne's World\tMovies\t1.20\nFace-Off (1997)\tMovies\t1.10",
      )
    })
  })
})

describe('collectExtraFieldKeysFromRows', () => {
  it('excludes subtitles(display) from extra field picker keys', () => {
    expect(
      collectExtraFieldKeysFromRows([
        {
          id: '1',
          title: 'Movie',
          extraFields: { subtitles: ['de'], 'subtitles(display)': ['German'] },
        },
      ]),
    ).toEqual(['subtitles'])
  })
})

describe('gridExtraFieldKeys', () => {
  it('adds addedOn when the full result set has it, even if the current page does not', () => {
    const pageRows = [{ id: '1', title: 'Static item', extraFields: { isbn: 'x' } }]
    expect(gridExtraFieldKeys(new Set(['isbn']), ['addedOn', 'isbn'], pageRows)).toEqual(['addedOn', 'isbn'])
  })

  it('omits addedOn when no dynamic trove item is in the result set', () => {
    expect(gridExtraFieldKeys(new Set(['isbn']), ['isbn'], [])).toEqual(['isbn'])
  })

  it('falls back to page rows when the API omits availableExtraFieldKeys', () => {
    const rows = [{ id: 'a', title: 'a', extraFields: { addedOn: '2026-11-03T12:00:00Z' } }]
    expect(gridExtraFieldKeys([], undefined, rows)).toEqual(['addedOn'])
  })

  it('puts the troves\' default columns first, in declared order, then picks', () => {
    expect(gridExtraFieldKeys(new Set(['isbn', 'dosage']), ['active', 'dosage', 'isbn'], [], ['dosage', 'active']))
      .toEqual(['dosage', 'active', 'isbn'])
  })
})

describe('pickableExtraFieldKeys', () => {
  it('keeps auto columns out of the picker', () => {
    expect(pickableExtraFieldKeys(['addedOn', 'isbn'])).toEqual(['isbn'])
  })

  it('keeps the troves\' default columns out of the picker', () => {
    expect(pickableExtraFieldKeys(['active', 'dosage', 'isbn'], ['dosage', 'active'])).toEqual(['isbn'])
  })
})

describe('SearchResultsGrid title column label', () => {
  it('labels the title column with the troves\' title field', () => {
    render(
      <SearchResultsGrid
        data={[{ id: '1', title: 'escitalopram', trove: 'meds', extraFields: { 'brand-name': 'Lexapro' } }]}
        titleFieldLabel="medication"
        visibleExtraFieldKeys={['brand-name']}
      />,
    )
    expect(screen.getByRole('columnheader', { name: /Medication/ })).toBeTruthy()
    expect(screen.queryByRole('columnheader', { name: /^Title/ })).toBeNull()
    expect(screen.getByRole('columnheader', { name: /Brand Name/ })).toBeTruthy()
  })

  it('keeps "Title" without a title field', () => {
    render(<SearchResultsGrid data={[{ id: '1', title: 'x', trove: 't' }]} />)
    expect(screen.getByRole('columnheader', { name: /^Title/ })).toBeTruthy()
  })
})
