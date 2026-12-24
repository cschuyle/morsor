/**
 * The main API calls as plain HTTP requests against the real server, without a browser:
 * what the web app and morsor-cli rely on.
 */
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test'

/** Signs in as the web app does; the session cookie stays in `request`. Returns the CSRF header. */
async function login(request: APIRequestContext, password = 'dev'): Promise<{ 'X-XSRF-TOKEN': string }> {
  const csrf = async () => ({
    'X-XSRF-TOKEN': (await request.get('/api/auth/csrf-prime')).headers()['x-xsrf-token'],
  })
  await request.post('/login', { headers: await csrf(), form: { username: 'dev', password }, maxRedirects: 0 })
  return csrf()
}

async function json(response: APIResponse) {
  expect(response.status(), response.url()).toBe(200)
  return response.json()
}

// Not the Watch List: the browser tests edit it at the same time.
const compare = 'primaryTrove=favorites&compareTrove=dvds&query=*&size=500'

test('refuses requests that are not signed in', async ({ request }) => {
  expect(await json(await request.get('/api/auth/session'))).toEqual({ authenticated: false })
  for (const path of ['/api/troves', '/api/search?query=*', `/api/search/duplicates?${compare}`, '/api/saved-queries']) {
    expect((await request.get(path)).status(), path).toBe(401)
  }
})

test('signs in only with the right password', async ({ request }) => {
  await login(request, 'wrong')
  expect(await json(await request.get('/api/auth/session'))).toEqual({ authenticated: false })

  await login(request)
  expect(await json(await request.get('/api/auth/session'))).toEqual({ authenticated: true })
})

test('refuses a change without the CSRF token', async ({ request }) => {
  await login(request)
  const response = await request.post('/api/dynamic-troves', { data: { name: 'No token' } })
  expect(response.status()).toBe(403)
})

test('lists troves and searches one', async ({ request }) => {
  await login(request)
  const troves: { id: string }[] = await json(await request.get('/api/troves'))
  expect(troves.map((t) => t.id)).toEqual(expect.arrayContaining(['little-prince', 'dvds', 'watch-list']))

  const found = await json(await request.get('/api/search?trove=little-prince&query=Ancient+Greek'))
  expect(found.count).toBeGreaterThan(0)
  expect(JSON.stringify(found.results)).toContain('The Little Prince, in Ancient Greek')
})

test('finds duplicates and uniques, plain and streamed', async ({ request }) => {
  await login(request)
  const duplicates = await json(await request.get(`/api/search/duplicates?${compare}`))
  const uniques = await json(await request.get(`/api/search/uniques?${compare}`))
  const duplicateTitles = duplicates.rows.map((r: { primary: { title: string } }) => r.primary.title)
  const uniqueTitles = uniques.results.map((r: { item: { title: string } }) => r.item.title)
  expect(duplicateTitles).toContain('Fight Club (1999)')
  expect(uniqueTitles).toContain('Magnolia (1999)')
  expect(uniqueTitles).not.toContain('Fight Club (1999)')

  for (const [kind, total] of [['duplicates', duplicates.total], ['uniques', uniques.total]]) {
    const response = await request.get(`/api/search/${kind}/stream?${compare}`)
    expect(response.status()).toBe(200)
    const last = JSON.parse((await response.text()).trim().split('\n').at(-1)!)
    expect(last).toMatchObject({ type: 'done', result: { total } })
  }
})

test('edits a trove with an API token, until the token is revoked', async ({ request, playwright, baseURL }, { repeatEachIndex }) => {
  const csrf = await login(request)
  const { token } = await json(await request.post('/api/tokens', { headers: csrf, data: { name: 'smoke test' } }))

  // As morsor-cli does: only the token, no cookies.
  const cli = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
  const created = await cli.post('/api/dynamic-troves', { data: { name: `API smoke test ${repeatEachIndex}` } })
  expect(created.status()).toBe(201)
  const { troveId } = await created.json()
  const items = `/api/dynamic-troves/${troveId}/items`
  const count = async (query: string) =>
    (await json(await cli.get('/api/search', { params: { trove: troveId, query } }))).count

  expect((await cli.post(items, { data: { title: 'Zardoz' } })).status()).toBe(201)
  expect((await cli.post(items, { data: { title: 'Zardoz' } })).status(), 'the same title again').toBe(409)
  expect(await count('Zardoz')).toBe(1)

  expect((await cli.patch(items, { data: { title: 'Zardoz', newTitle: 'Barbarella' } })).status()).toBe(200)
  expect(await count('Zardoz')).toBe(0)
  expect(await count('Barbarella')).toBe(1)

  expect((await cli.delete(items, { params: { title: 'Barbarella' } })).status()).toBe(204)
  expect(await count('*')).toBe(0)
  expect((await cli.delete(`/api/dynamic-troves/${troveId}`)).status()).toBe(204)

  expect((await cli.delete('/api/tokens/current')).status()).toBe(204)
  expect((await cli.get('/api/troves')).status()).toBe(401)
  await cli.dispose()
})
