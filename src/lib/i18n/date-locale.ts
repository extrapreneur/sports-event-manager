import type { Locale } from './config'
import { SMS_COST_CURRENCY } from '@/lib/sms/cost'

// Dates and calendar conventions are regional, not linguistic: the users are
// at a Swedish event and expect Monday-first weeks, YYYY-MM-DD and 24-hour
// clocks whichever language they read the UI in. What IS linguistic is the
// weekday and month names — an English reader got "tors 8 okt." before this,
// which is what Peter reacted to on 2026-10-08.
//
// So the regional half is pinned and only the language half follows i18next:
// 'sv-SE' and 'en-SE' agree on 2026-10-08, 14:30 and Monday-first, and differ
// only in that one renders "tors 8 okt." and the other "Thu, 8 Oct".
//
// Deliberately NOT en-GB or en-US. en-GB would render 08/10/2026 instead of
// the ISO date used everywhere else, and en-US additionally brings 10/8/2026,
// 02:30 PM and Sunday-first weeks — which would silently reshape the
// scheduling grid, whose columns are built off this locale's week.
//
// Every toLocale*String call in the app resolves through here rather than
// passing a literal. Before the constant existed the codebase had 'en-GB' in
// 19 places and 'sv-SE' in two, which is how officials' schedules ended up
// showing "Thu" while the admin scheduling grid showed "torsdag".
const DATE_LOCALES: Record<Locale, string> = {
  sv: 'sv-SE',
  en: 'en-SE',
}

// The regional fallback, for the few call sites that format a date with no
// user language in reach — see dateLocaleFor() below.
export const DEFAULT_DATE_LOCALE = DATE_LOCALES.sv

/**
 * The date-formatting locale for a UI language. Pass the language the current
 * render resolved — `useLanguage()` in a client component, `getUserLanguage()`
 * in a server one. An unrecognised or absent value falls back to the regional
 * default, which keeps the format right even when the language is not known.
 */
export function dateLocaleFor(language?: string | null): string {
  if (!language) return DEFAULT_DATE_LOCALE
  return DATE_LOCALES[language as Locale] ?? DEFAULT_DATE_LOCALE
}

/**
 * A money amount formatted for display (N24's spend figures).
 *
 * Money is regional for the same reason dates are: the billing currency is
 * the platform's, not the reader's, so this resolves through the same pinned
 * Swedish locales — "56 kr" in both sv and en-SE, which agree on separator
 * and placement.
 *
 * The currency itself comes from SMS_COST_CURRENCY rather than a literal, so
 * changing what the platform bills in is one edit there rather than a search
 * through every call site. Takes an explicit `currency` only where a caller
 * genuinely needs a different one — nothing does today.
 *
 * Whole units, no decimals. These are spend-against-a-cap figures where
 * "56 kr of 300 kr" is the useful reading and "56,25 kr" is noise implying a
 * precision the underlying rate does not have.
 */
export function formatMoney(
  amount: number,
  language?: string | null,
  currency: string = SMS_COST_CURRENCY
): string {
  return new Intl.NumberFormat(dateLocaleFor(language), {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount)
}

/**
 * The event's wall-clock zone, for formatting timestamps that record a real
 * instant — `published_at` on an announcement, `created_at` on an audit row —
 * as opposed to the wall-clock-UTC timestamps the scheduling side stores and
 * renders with `timeZone: 'UTC'`.
 *
 * It has to be stated rather than left to the runtime default. Formatting on
 * the server picks up the container's zone, and the Azure Container Apps image
 * sets no TZ, so it runs UTC: an announcement published at 15:46 Swedish time
 * rendered as "13:46" for every official. Leaving it off is only invisible in
 * local dev, where the laptop already is in Stockholm.
 *
 * A single zone is correct for this product — one Swedish event, everyone
 * physically at it — and it is the same assumption the wall-clock-UTC
 * convention already bakes in. If the platform ever runs an event in another
 * country, this becomes a tenant setting rather than a constant.
 */
export const EVENT_TIME_ZONE = 'Europe/Stockholm'

/**
 * A whole count for display (N88's "1 000 SMS"), grouped the regional way —
 * "3 000" rather than "3000" or "3,000" — through the same pinned locales as
 * money and dates.
 */
export function formatCount(count: number, language?: string | null): string {
  return new Intl.NumberFormat(dateLocaleFor(language), { maximumFractionDigits: 0 }).format(count)
}

/**
 * One calendar day from an ISO instant at UTC midnight (N88's period
 * boundaries), e.g. "9 december 2027". Read in UTC so a boundary stored as
 * midnight UTC is not shown as the day before west of Greenwich.
 */
export function formatDay(iso: string, language?: string | null): string {
  return new Date(iso).toLocaleDateString(dateLocaleFor(language), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}
