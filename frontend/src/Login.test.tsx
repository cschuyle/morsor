import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import Login from './Login'

/** Submits the form with POST /login answering `status`; the session endpoint says "not logged in". */
async function loginMessage(login: () => Promise<Partial<Response>>): Promise<string> {
  vi.stubGlobal('fetch', vi.fn((url: string) => (
    url === '/login'
      ? login()
      : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ authenticated: false }) })
  )))
  render(<Login />)
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  return (await screen.findByRole('alert', {}, { timeout: 4000 })).textContent ?? ''
}

describe('Login error messages', () => {
  beforeEach(() => { document.cookie = 'XSRF-TOKEN=t' })
  afterEach(() => { vi.unstubAllGlobals() })

  it('blames the credentials when the server refuses them', async () => {
    expect(await loginMessage(() => Promise.resolve({ status: 0, type: 'opaqueredirect' })))
      .toBe('Invalid username or password.')
  })

  it('does not blame the credentials when the server could not check them', async () => {
    expect(await loginMessage(() => Promise.resolve({ status: 503, type: 'basic' }))).toMatch(/^Server problem/)
  })

  it('does not blame the credentials when the CSRF check fails', async () => {
    expect(await loginMessage(() => Promise.resolve({ status: 403, type: 'basic' }))).toMatch(/Reload the page/)
  })

  it('says so when the server cannot be reached', async () => {
    expect(await loginMessage(() => Promise.reject(new TypeError('network')))).toMatch(/Could not reach the server/)
  })
})
