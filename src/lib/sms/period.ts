/**
 * A tenant's SMS period: its subscription year (N88).
 *
 * The allowance in YEARLY_SMS_ALLOWANCE is counted per subscription year, and
 * until payment exists (release 3.0) the year is anchored on
 * tenants.sms_period_start — a date per tenant, set by the system admin in
 * SYS-02 and defaulting to the day the tenant was created (existing tenants:
 * the day N88's migration ran). The current period begins on
 * the most recent anniversary of that date and ends the day before the next.
 *
 * Nothing resets at the boundary. Usage is summed from sms_usage rows since
 * the period start, so a new period simply starts counting from zero, and
 * unused SMS are not carried over (P8).
 *
 * Whole UTC days, matching the wall-clock-UTC convention timestamps are stored
 * in (the same reasoning N24's calendar month used): a boundary that moved
 * with daylight saving would make a usage total shift by an hour twice a year.
 */

export interface SmsPeriod {
  /** First instant of the period, ISO (UTC midnight). Inclusive. */
  start: string
  /** First instant of the NEXT period, ISO (UTC midnight). Exclusive. */
  end: string
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Midnight UTC on `month`/`day` in `year`. 29 February falls back to the 28th
 * in a year without it, rather than rolling into March, so a tenant created
 * on a leap day still gets exactly one period per year.
 */
function anniversary(year: number, month: number, day: number): Date {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(day, lastDay)))
}

/**
 * The period that `now` falls in, for a tenant whose subscription year is
 * anchored on `periodStart` (a `YYYY-MM-DD` date, as Postgres returns a
 * `date` column).
 *
 * A periodStart in the future is treated as an anchor like any other: the
 * period is the one ending on it. That errs towards counting more usage rather
 * than none, and is why SYS-02 (setTenantSmsPeriodStart) refuses a future
 * date; only a hand-edited row can have one.
 *
 * Throws on a malformed date. The column is `date not null`, so that is a
 * programming error (a timestamp passed by mistake), not bad data.
 */
export function currentSmsPeriod(periodStart: string, now: Date = new Date()): SmsPeriod {
  const match = DATE_RE.exec(periodStart)
  if (!match) throw new Error(`sms_period_start is not a YYYY-MM-DD date: ${periodStart}`)

  const month = Number(match[2]) - 1
  const day = Number(match[3])

  let year = now.getUTCFullYear()
  if (anniversary(year, month, day) > now) year -= 1

  return {
    start: anniversary(year, month, day).toISOString(),
    end: anniversary(year + 1, month, day).toISOString(),
  }
}
