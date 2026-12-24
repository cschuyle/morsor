/** The file type dropdown's label once a type is chosen, on desktop and mobile. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from './App'
import MobileApp from './MobileApp'
import { mockFetchWithCannedData } from './test/mockFetchWithCannedData'

describe.each([
  ['desktop', '/', <App />, 'Only Audio'],
  ['mobile', '/mobile', <MobileApp />, 'Only MP3'],
])('File type filter on %s', (_name, path, app, label) => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.stubGlobal('fetch', mockFetchWithCannedData())
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('names the chosen file type, and opens', async () => {
    render(<MemoryRouter initialEntries={[`${path}?q=Greek&fileTypes=MP3`]}>{app}</MemoryRouter>)

    const trigger = await screen.findByRole('button', { name: /file type/i, expanded: false })
    expect(trigger).toHaveTextContent(label)
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })
})
