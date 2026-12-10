import { formatCount, formatDay, formatMoney } from '@/lib/i18n/date-locale'
import type { SmsCapStatus } from '@/lib/sms/cap'

/**
 * One tenant's SMS this subscription year, on the system-admin tenant page
 * (N24, N88).
 *
 * Sits directly below the feature tier, because the tier is what sets the
 * allowance: a system admin who has just moved a tenant between tiers sees
 * what that did to it without going anywhere else.
 *
 * Fuller than the tenant-list column, which has to stay scannable across
 * rows. Here there is room for the period the count covers, and for the
 * estimated cost: since N88 no money is shown to the tenant admin, but the
 * operator reconciling against a Twilio invoice still needs it.
 *
 * A server component: nothing here is interactive, and the figures come from
 * the page's own read.
 */

interface Props {
  usage: SmsCapStatus | null
  language: string
  title: string
  usedLabel: string
  allowanceLabel: string
  periodLabel: string
  costLabel: string
  statusLabel: string
  blockedHint: string
  unavailableHint: string
  estimateHint?: string
}

const DAY_MS = 24 * 60 * 60 * 1000

export function TenantSmsSection({
  usage,
  language,
  title,
  usedLabel,
  allowanceLabel,
  periodLabel,
  costLabel,
  statusLabel,
  blockedHint,
  unavailableHint,
  estimateHint,
}: Props) {
  return (
    <div className="p-6">
      <h2 className="section-label mb-4">{title}</h2>

      {/* Usage unreadable: say so rather than render zeroes, which would be
          indistinguishable from a tenant that has sent nothing. */}
      {!usage ? (
        <p className="text-sm text-ink-label">{unavailableHint}</p>
      ) : (
        <>
          <dl className="space-y-2">
            <Row label={usedLabel}>
              <span
                className={
                  usage.exceeded
                    ? 'font-semibold text-destructive'
                    : usage.fraction >= 0.8
                      ? 'font-semibold text-status-pending-text'
                      : 'text-ink'
                }
              >
                {formatCount(usage.used, language)}
              </span>
            </Row>
            <Row label={allowanceLabel}>
              <span className="text-ink">{formatCount(usage.allowance, language)}</span>
            </Row>
            {/* The last day of the period, not the exclusive end the reader
                returns: "9 Dec 2026 – 8 Dec 2027" is a year, "– 9 Dec 2027"
                reads as a year and a day. */}
            <Row label={periodLabel}>
              <span className="text-ink">
                {formatDay(usage.period.start, language)} –{' '}
                {formatDay(new Date(Date.parse(usage.period.end) - DAY_MS).toISOString(), language)}
              </span>
            </Row>
            <Row label={costLabel}>
              <span className="text-ink">{formatMoney(usage.estimatedCost, language)}</span>
            </Row>
          </dl>

          <p className="mt-3 text-sm text-ink-label">
            {usage.exceeded ? blockedHint : statusLabel}
          </p>

          {estimateHint && <p className="mt-2 text-xs text-ink-faint">{estimateHint}</p>}
        </>
      )}
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-sm">
      <dt className="text-ink-label">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  )
}
