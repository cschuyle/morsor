import { act } from '@testing-library/react'

/**
 * The apps re-apply the URL state in an effect that runs shortly after troves load or the tab
 * changes, so a change event fired in between is overwritten. Let pending effects finish first.
 */
export async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
