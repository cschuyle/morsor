import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installNotInDemoNotice, isNotInDemo, NOT_IN_DEMO_MESSAGE } from './demoNotice'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('demo notice', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('recognizes only a 403 saying not_in_demo', async () => {
    expect(await isNotInDemo(json(403, { error: 'not_in_demo' }))).toBe(true)
    expect(await isNotInDemo(json(403, { error: 'forbidden' }))).toBe(false)
    expect(await isNotInDemo(json(200, { error: 'not_in_demo' }))).toBe(false)
    expect(await isNotInDemo(new Response('nope', { status: 403 }))).toBe(false)
  })

  it('shows the notice on a refusal and passes the response on unread', async () => {
    const win = { fetch: vi.fn(async () => json(403, { error: 'not_in_demo' })), document } as unknown as Window & typeof globalThis
    installNotInDemoNotice(win)
    const res = await win.fetch('/api/cache/clear', { method: 'POST' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'not_in_demo' })
    const el = document.getElementById('demo-notice')
    expect(el?.textContent).toBe(NOT_IN_DEMO_MESSAGE)
    expect(el?.hidden).toBe(false)
  })

  it('shows nothing for other responses', async () => {
    const win = { fetch: vi.fn(async () => json(200, [])), document } as unknown as Window & typeof globalThis
    installNotInDemoNotice(win)
    await win.fetch('/api/troves')
    expect(document.getElementById('demo-notice')).toBeNull()
  })
})
