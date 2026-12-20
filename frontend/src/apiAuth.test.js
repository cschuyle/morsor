import { describe, it, expect } from 'vitest'
import { getApiAuthHeaders, getDevApiToken } from './apiAuth'

describe('apiAuth', () => {
  it('does not use the dev token outside Vite dev', () => {
    expect(getDevApiToken({ DEV: false })).toBeNull()
    expect(getApiAuthHeaders({ DEV: false })).toEqual({})
  })

  it('sends no token in Vite dev unless one is configured', () => {
    expect(getDevApiToken({ DEV: true })).toBeNull()
    expect(getApiAuthHeaders({ DEV: true })).toEqual({})
  })

  it('uses the configured token in Vite dev', () => {
    expect(getDevApiToken({ DEV: true, VITE_DEV_API_TOKEN: 'custom-token' })).toBe('custom-token')
    expect(getApiAuthHeaders({ DEV: true, VITE_DEV_API_TOKEN: 'custom-token' })).toEqual({
      Authorization: 'Bearer custom-token',
    })
  })
})
