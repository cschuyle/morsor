/**
 * The main flows in a real browser, frontend, server and database together, on desktop and mobile.
 * Data: fixtures/data, plus the editable "Watch List" trove from dev/seed.
 */
import { expect, test as base, type Page } from '@playwright/test'

const test = base.extend<{ home: string }>({
  home: async ({ isMobile }, provide) => { await provide(isMobile ? '/mobile' : '/') },
  page: async ({ page }, provide) => {
    // Thumbnails are on other sites: leave them out, so that a test never depends on the network.
    await page.route((url) => url.hostname !== 'localhost', (route) => route.abort())
    const crashes: string[] = []
    page.on('pageerror', (error) => crashes.push(error.message))
    await provide(page)
    expect(crashes, 'uncaught errors in the page').toEqual([])
  },
})

async function submitLogin(page: Page, password: string) {
  await page.getByLabel('Username').fill('dev')
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

const queryBox = (page: Page) => page.getByLabel('Query', { exact: true })
const searchButton = (page: Page) => page.getByRole('button', { name: 'Search', exact: true })
const cell = (page: Page, title: string) => page.getByRole('cell', { name: title, exact: true })

test.describe('signed out', () => {
  test('refuses a wrong password, then accepts the right one', async ({ page, home }) => {
    await page.goto('/')
    await submitLogin(page, 'wrong')
    await expect(page.getByRole('alert')).toHaveText('Invalid username or password.')

    await submitLogin(page, 'dev')
    await expect(queryBox(page)).toBeVisible()
    expect(new URL(page.url()).pathname).toBe(home)
  })
})

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/login')
    await submitLogin(page, 'dev')
    await expect(queryBox(page)).toBeVisible()
  })

  test('searches', async ({ page, home }) => {
    // The app wipes text typed while it is still loading (a known bug): wait until it is done.
    await page.goto(home, { waitUntil: 'networkidle' })
    await queryBox(page).fill('Ancient Greek')
    await searchButton(page).click()

    await expect(cell(page, 'The Little Prince, in Ancient Greek').first()).toBeVisible()
  })

  test('filters by file type', async ({ page, home }) => {
    await page.goto(`${home}?q=Greek&trove=little-prince`)
    await expect(page.getByText(/17 items/)).toBeVisible()

    const filter = page.getByRole('button', { name: 'Filter by file type' })
    await filter.click()
    await page.getByRole('listbox', { name: 'File type filter' }).getByRole('checkbox', { name: 'PDF', exact: true }).check()

    await expect(filter).toHaveText(/^Only PDF/i)
    await expect(page.getByRole('row', { name: /The Little Prince in Ancient Greek/ })).toBeVisible()
    await expect(page.getByText(/17 items/)).toBeHidden()
  })

  test('finds duplicates', async ({ page, home }) => {
    await page.goto(`${home}?mode=duplicates&primary=watch-list&compare=dvds&q=*`)
    await searchButton(page).click()

    await expect(cell(page, 'Fight Club').first()).toBeVisible()
    await expect(cell(page, 'Spirited Away')).toHaveCount(0)
  })

  test('finds uniques', async ({ page, home }) => {
    await page.goto(`${home}?mode=uniques&primary=watch-list&compare=dvds&q=*`)
    await searchButton(page).click()

    await expect(cell(page, 'Spirited Away')).toBeVisible()
    await expect(cell(page, 'Fight Club')).toHaveCount(0)
  })

  test('adds, edits and deletes an item', async ({ page, home }, { project, repeatEachIndex }) => {
    // Desktop and mobile share the trove, and run at the same time.
    const title = `Zardoz ${project.name} ${repeatEachIndex}`
    const edited = `Barbarella ${project.name} ${repeatEachIndex}`
    const saved = (method: string) => page.waitForResponse((r) => r.request().method() === method && r.ok())
    const watchList = `${home}?q=*&trove=watch-list`

    await page.goto(watchList)
    await expect(cell(page, 'Animatrix')).toBeVisible()
    await queryBox(page).fill(title)
    page.once('dialog', (dialog) => dialog.accept(dialog.defaultValue()))
    await page.getByRole('button', { name: 'Add title to dynamic trove' }).click()
    await expect(cell(page, title)).toBeVisible()

    page.once('dialog', (dialog) => dialog.accept(edited))
    const patched = saved('PATCH')
    await page.getByRole('row', { name: title }).getByRole('button', { name: 'Edit item' }).click()
    await patched

    // Reload: what counts is what the server kept. (Here the item is gone: it no longer matches the query.)
    await page.goto(watchList)
    await expect(cell(page, edited)).toBeVisible()
    await expect(cell(page, title)).toHaveCount(0)

    page.once('dialog', (dialog) => dialog.accept())
    const deleted = saved('DELETE')
    await page.getByRole('row', { name: edited }).getByRole('button', { name: 'Delete item' }).click()
    await deleted
    await expect(cell(page, edited)).toHaveCount(0)
    await page.goto(watchList)
    await expect(cell(page, 'Animatrix')).toBeVisible()
    await expect(cell(page, edited)).toHaveCount(0)
  })

  // Both have opened off the top of the screen on mobile: see "Known regressions" in AGENTS.md.
  test('opens an image on screen when scrolled down', async ({ page, home }) => {
    await page.goto(`${home}?q=*&trove=little-prince&view=gallery`)
    const card = page.locator('.search-results-gallery > *').nth(40)
    await card.scrollIntoViewIfNeeded()
    await card.click()

    const lightbox = page.getByRole('dialog', { name: 'Image full size' })
    await expect(lightbox).toBeVisible()
    await expect(lightbox.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 })
  })

  test('opens the possible duplicates on screen when scrolled down', async ({ page, home }) => {
    await page.goto(`${home}?mode=uniques&primary=favorites&compare=dvds&q=*`)
    await searchButton(page).click()
    const last = page.getByRole('button', { name: 'Show top possible duplicates' }).last()
    await last.scrollIntoViewIfNeeded()
    await last.click()

    await expect(page.getByRole('dialog', { name: /Possible duplicates/ })).toBeInViewport({ ratio: 1 })
  })
})
