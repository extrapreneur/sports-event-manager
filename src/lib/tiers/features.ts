// Feature tiers (SYS-02).
//
// `tenants.tier` is set per tenant in the system-admin UI and was, until this
// module, a label nothing read. Everything that makes a feature tier-specific
// goes through here.

export const TIER_ORDER = ['standard', 'premium', 'professional'] as const

export type Tier = (typeof TIER_ORDER)[number]

// The minimum tier that unlocks each feature. To make a NEW feature
// tier-specific, add a line here rather than comparing `tenant.tier` out in
// the app code: TIER_ORDER is then the only place that knows professional
// outranks premium outranks standard, and a feature's tier can be changed in
// one edit.
//
// `satisfies` rather than a plain annotation so a misspelled tier is a type
// error here instead of a silent `false` at runtime, while the keys stay
// literal for TierFeature below.
export const TIER_FEATURES = {
  // EVT-01's colour theme picker. Standard tenants render DEFAULT_TENANT_PALETTE.
  colorTheme: 'premium',
  // N87: N71's in-app feedback (send, and see your own and its status).
  // Standard gets a mailto to SUPPORT_EMAIL in the same places instead. The
  // SQL half is can_insert_feedback (migration 20261209091704), which spells
  // out the same tiers — features.test.ts keeps the two in step.
  feedback: 'premium',
  // N18's read-only mobile schedule, for checking coverage on site. SCHED-01's
  // editable grid is not gated — this is the phone-shaped companion to it.
  mobileSchedule: 'premium',
  // N21's participants admin (PART-01), including the Race Results import.
  // "Premium and Professional. No participants in Standard" — which the
  // cumulative rule expresses exactly.
  participants: 'premium',
  // N88 (P6): announcements sent as SMS. Standard includes SMS only for
  // official invitations; its officials still get every announcement in the
  // app (ANN-01) and as push, just not as SMS. Checked where an announcement
  // is enqueued (POST /api/announcements), so a Standard announcement never
  // reaches sms_queue and never counts against the allowance.
  announcementSms: 'premium',
  // N36: publishing an event, which opens its participant side (claim list
  // and participant pages). Standard events stay Draft. The SQL half of this
  // gate is in publish_event (migration 20261106123522), which spells out the
  // same tiers — features.test.ts keeps the two in step.
  publish: 'premium',
  // N13's alphanumeric SMS sender name ("Viadal" instead of the platform
  // number). Lower tiers send from the platform number; see
  // resolveSmsSender in src/lib/sms/sender.ts.
  smsSenderId: 'professional',
  // ADR-0005: tournaments between an event's officials, run by the separate
  // tournament engine. /api/tournament-token refuses a token below this tier,
  // which is what keeps the engine closed to standard tenants.
  tournaments: 'premium',
} as const satisfies Record<string, Tier>

export type TierFeature = keyof typeof TIER_FEATURES

// N20: the maximum number of tenant_admins a tenant may have, by tier.
//
// Separate from TIER_FEATURES because this is a limit, not a capability:
// hasFeature's "premium and up" cumulative rule is meaningless for a number,
// and reading a count through a boolean gate would mean one lookup per
// possible value. A tenant on an unrecognised tier gets the lowest cap rather
// than no cap at all — failing closed, matching hasFeature's reasoning, but
// without locking an existing admin out of a tenant whose tier was renamed.
export const MAX_TENANT_ADMINS: Record<Tier, number> = {
  standard: 1,
  premium: 3,
  professional: 10,
}

export function maxTenantAdmins(tier: string): number {
  if (!isTier(tier)) return MAX_TENANT_ADMINS[TIER_ORDER[0]]

  return MAX_TENANT_ADMINS[tier]
}

// N88: the number of SMS a tenant may send per subscription year, by tier.
// Replaces N24's monthly cap in SEK (Peter 2026-12-09, P7): customers think in
// messages, not kronor, and the price page shows a number per tier.
//
// The unit is the billable SEGMENT — 160 characters of plain text — not the
// message, so a long announcement counts as several. That is what Twilio
// charges for and what sms_usage records; customer-facing text says what one
// SMS is. Login and claim codes are never counted (Supabase Auth sends them,
// see src/lib/sms/cap.ts), and unused SMS are not carried over to the next
// period (P8).
//
// The year is the tenant's subscription year, starting on the most recent
// anniversary of tenants.sms_period_start (src/lib/sms/period.ts).
//
// THESE FIGURES ARE STARTING VALUES. Peter chose them to be tuned from real
// data after a larger event. For comparison, N24's caps were about 143, 286
// and 429 SMS per MONTH at 0.70 SEK a segment.
//
// In code rather than in the system-admin UI on purpose (the N24 rule stays):
// the allowance follows the TIER and cannot be set per tenant. A form field
// would eventually be used to make an exception for one tenant, which is
// exactly the rule being broken. Changing a number here is a one-line PR.
//
// Unrecognised tier gets the lowest allowance, matching maxTenantAdmins: a
// renamed or hand-edited tier value restricts sending rather than removing
// the limit.
export const YEARLY_SMS_ALLOWANCE: Record<Tier, number> = {
  standard: 150,
  premium: 1000,
  professional: 3000,
}

export function yearlySmsAllowance(tier: string): number {
  if (!isTier(tier)) return YEARLY_SMS_ALLOWANCE[TIER_ORDER[0]]

  return YEARLY_SMS_ALLOWANCE[tier]
}

// N23: how many events a tenant may have that are not archived, by tier.
// Archiving an event frees its slot; un-archiving needs a free one. "Limits
// may be adjusted later" (the N23 card), which is why they live here next to
// the other per-tier limits rather than in the system-admin UI.
//
// Unrecognised tier gets the lowest cap, matching maxTenantAdmins.
export const MAX_ACTIVE_EVENTS: Record<Tier, number> = {
  standard: 1,
  premium: 5,
  professional: 20,
}

export function maxActiveEvents(tier: string): number {
  if (!isTier(tier)) return MAX_ACTIVE_EVENTS[TIER_ORDER[0]]

  return MAX_ACTIVE_EVENTS[tier]
}

export function isTier(value: string): value is Tier {
  return (TIER_ORDER as readonly string[]).includes(value)
}

// Whether `tier` unlocks `feature`. Cumulative: a feature listed at 'premium'
// is also available on 'professional', matching how the tiers were described
// ("available from Premium and up"). A feature that belonged to exactly one
// tier would not fit this model — that is not how the tiers are sold, so it
// is deliberately not built for.
//
// An unrecognised tier (a value predating a rename, or a hand-edited row)
// fails closed to no features rather than defaulting to the lowest tier's
// set, so a typo cannot silently grant access.
export function hasFeature(tier: string, feature: TierFeature): boolean {
  if (!isTier(tier)) return false

  return TIER_ORDER.indexOf(tier) >= TIER_ORDER.indexOf(TIER_FEATURES[feature])
}

// The tiers that unlock `feature`, lowest first. Drives SYS-02's per-tier
// description lists so they are generated from the same table that governs
// behaviour and cannot drift from it.
export function tiersWithFeature(feature: TierFeature): Tier[] {
  return TIER_ORDER.filter((tier) => hasFeature(tier, feature))
}

// The features unlocked at `tier`, in TIER_FEATURES declaration order.
export function featuresForTier(tier: Tier): TierFeature[] {
  return (Object.keys(TIER_FEATURES) as TierFeature[]).filter((feature) =>
    hasFeature(tier, feature)
  )
}
