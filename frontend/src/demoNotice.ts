/**
 * On the demo, the server refuses a guest's changes with 403 {"error": "not_in_demo"}. Rather than each caller
 * handling that, every such response shows one short notice.
 */

export const NOT_IN_DEMO = 'not_in_demo'
export const NOT_IN_DEMO_MESSAGE = 'Not available in the demo, sorry!'
const NOTICE_ID = 'demo-notice'
const SHOW_MS = 4000

let hideTimer: ReturnType<typeof setTimeout> | undefined

export async function isNotInDemo(res: Response): Promise<boolean> {
  if (res.status !== 403) return false
  try {
    const body = (await res.clone().json()) as { error?: unknown }
    return body?.error === NOT_IN_DEMO
  } catch {
    return false
  }
}

/** Shows the notice, or keeps it up a little longer if it is showing. */
export function showNotInDemo(doc: Document = document): void {
  let el = doc.getElementById(NOTICE_ID)
  if (!el) {
    el = doc.createElement('div')
    el.id = NOTICE_ID
    el.className = 'demo-notice'
    el.setAttribute('role', 'status')
    doc.body.appendChild(el)
  }
  el.textContent = NOT_IN_DEMO_MESSAGE
  el.hidden = false
  clearTimeout(hideTimer)
  const shown = el
  hideTimer = setTimeout(() => { shown.hidden = true }, SHOW_MS)
}

/** Wraps fetch so that any "not in the demo" refusal shows the notice; responses are passed on unchanged. */
export function installNotInDemoNotice(win: Window & typeof globalThis = window): void {
  const original = win.fetch.bind(win)
  win.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await original(...args)
    if (await isNotInDemo(res)) showNotInDemo(win.document)
    return res
  }
}
