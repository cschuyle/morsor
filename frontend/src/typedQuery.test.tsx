/** The query box belongs to whoever is typing in it: re-applying the URL must not overwrite it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import App from './App'
import MobileApp from './MobileApp'
import { settle } from './test/settle'

let sendTroves: () => void

beforeEach(() => {
  sessionStorage.clear()
  const troves = new Promise<void>((resolve) => { sendTroves = resolve })
    .then(() => [{ id: 'favorites', name: 'Favorites', count: 100 }])
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
    ok: true,
    json: () => (url === '/api/troves' ? troves : Promise.resolve({ status: 'UP' })),
  })))
})

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

function GoTo({ url }: { url: string }) {
  const navigate = useNavigate()
  return <button type="button" onClick={() => { void navigate(url) }}>go to {url}</button>
}

describe.each([['desktop', App, '/'], ['mobile', MobileApp, '/mobile']] as const)('%s', (_name, Page, path) => {
  const queryBox = () => screen.getByLabelText('Query')
  const type = (value: string) => fireEvent.change(queryBox(), { target: { value } })
  const show = (search: string, ...links: string[]) => render(
    <MemoryRouter initialEntries={[path + search]}>
      <Page />
      {links.map((url) => <GoTo key={url} url={url} />)}
    </MemoryRouter>,
  )
  const follow = (url: string) => fireEvent.click(screen.getByRole('button', { name: `go to ${url}` }))

  it('keeps text typed just as the troves arrive', async () => {
    show('?q=old')
    await settle()
    // One batch: the troves' arrival re-applies the URL before the typed text has reached it.
    await act(async () => {
      type('new')
      sendTroves()
      await Promise.resolve()
    })
    await settle()
    expect(queryBox()).toHaveValue('new')
  })

  it('keeps every character when typing faster than the URL updates', async () => {
    show('')
    sendTroves()
    await settle()
    await act(async () => {
      for (const text of ['a', 'ab', 'abc']) {
        type(text)
        await Promise.resolve()
      }
    })
    await settle()
    expect(queryBox()).toHaveValue('abc')
  })

  it('still follows the URL when it changes from outside', async () => {
    const other = `${path}?q=other`
    const typed = `${path}?q=typed`
    show('?q=first', other, typed)
    sendTroves()
    await settle()
    type('typed')
    await settle()

    follow(other)
    await waitFor(() => expect(queryBox()).toHaveValue('other'))
    await settle()
    // Back to a query that was typed here before: now it comes from outside.
    follow(typed)
    await waitFor(() => expect(queryBox()).toHaveValue('typed'))
  })
})
