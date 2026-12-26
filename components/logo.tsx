/** A stack of boxes with a lit lamp. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <rect x="3" y="22" width="16" height="15" rx="4" fill="currentColor" />
      <rect x="21" y="22" width="16" height="15" rx="4" fill="currentColor" opacity=".55" />
      <rect x="12" y="4" width="16" height="15" rx="4" fill="currentColor" opacity=".8" />
      <circle cx="33" cy="9" r="4" fill="var(--color-lamp)" />
    </svg>
  )
}
