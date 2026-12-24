import { act } from '@testing-library/react'

/**
 * Let pending effects finish, such as the one that applies the URL to the page after the tab changes:
 * a change event fired before it, sooner than anyone can type, would be overwritten.
 */
export async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
