import { formatCount } from './formatCount'

/**
 * Results-header note when the troves' default filter hides rows (e.g. inactive meds), with a toggle to show them.
 * Renders nothing when no default filter applies.
 */
export function DefaultFilterToggle({
  hidden,
  showingAll,
  onToggle,
}: {
  /** API {@code hiddenByDefaultFilter}: null/undefined when no default filter applies. */
  hidden: number | null | undefined
  showingAll: boolean
  onToggle: () => void
}) {
  if (hidden == null) {
    return null
  }
  if (showingAll) {
    return (
      <>
        {' '}
        <button type="button" className="default-filter-toggle" onClick={onToggle}>
          Hide filtered-out items
        </button>
      </>
    )
  }
  if (hidden === 0) {
    return null
  }
  return (
    <>
      {' '}
      {formatCount(hidden)} hidden by default.{' '}
      <button type="button" className="default-filter-toggle" onClick={onToggle}>
        Show all
      </button>
    </>
  )
}
