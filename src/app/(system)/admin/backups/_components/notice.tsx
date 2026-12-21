// Same notice treatment as the privacy page's (pending tint) for warnings, so
// "read this before restoring" looks like it does elsewhere in the app.
export function Notice({
  tone,
  children,
}: {
  tone: 'warning' | 'error'
  children: React.ReactNode
}) {
  return (
    <div
      className={`rounded-card border-1 px-5 py-4 text-sm leading-relaxed ${
        tone === 'error'
          ? 'border-destructive/30 bg-destructive/5 text-destructive'
          : 'border-status-pending-text/20 bg-status-pending-bg/60 text-ink'
      }`}
    >
      {children}
    </div>
  )
}
