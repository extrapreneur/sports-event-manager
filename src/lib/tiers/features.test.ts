import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  TIER_ORDER,
  TIER_FEATURES,
  hasFeature,
  isTier,
  tiersWithFeature,
  featuresForTier,
  yearlySmsAllowance,
  maxActiveEvents,
} from './features'

describe('hasFeature', () => {
  it('denies a feature on a tier below its minimum', () => {
    expect(hasFeature('standard', 'colorTheme')).toBe(false)
  })

  it('allows a feature on exactly its minimum tier', () => {
    expect(hasFeature('premium', 'colorTheme')).toBe(true)
  })

  // The gate is cumulative: "available from Premium and up". A tier above the
  // minimum must not lose the feature, which an equality check would do.
  it('allows a feature on a tier above its minimum', () => {
    expect(hasFeature('professional', 'colorTheme')).toBe(true)
  })

  // A value predating a rename, or a hand-edited row, must not be read as the
  // lowest tier — that would silently grant whatever the lowest tier includes.
  it('denies every feature for an unrecognised tier', () => {
    expect(hasFeature('enterprise', 'colorTheme')).toBe(false)
    expect(hasFeature('', 'colorTheme')).toBe(false)
    expect(hasFeature('PREMIUM', 'colorTheme')).toBe(false)
  })
})

describe('participants (N21 / PART-01)', () => {
  // The card is explicit: "Tier: Premium and Professional. No participants
  // in Standard." Asserted by name rather than left to the generic cases
  // above, because this gate decides whether a tenant's participant roster
  // and its Race Results import exist at all — and because the import
  // MUTATES, so the same gate has to hold on the server action, not only
  // on the page.
  it('is locked on standard', () => {
    expect(hasFeature('standard', 'participants')).toBe(false)
  })

  it('is unlocked on premium and professional', () => {
    expect(hasFeature('premium', 'participants')).toBe(true)
    expect(hasFeature('professional', 'participants')).toBe(true)
  })

  it('lists exactly the tiers the card names', () => {
    expect(tiersWithFeature('participants')).toEqual(['premium', 'professional'])
  })
})

describe('TIER_ORDER', () => {
  // The ordering is the thing the gate reasons over, not an incidental
  // detail of the array: reordering it silently changes who gets what.
  it('runs from least to most capable', () => {
    expect(TIER_ORDER).toEqual(['standard', 'premium', 'professional'])
  })

  it('names a tier that exists for every feature minimum', () => {
    for (const minimum of Object.values(TIER_FEATURES)) {
      expect(TIER_ORDER).toContain(minimum)
    }
  })
})

describe('isTier', () => {
  it('accepts every declared tier', () => {
    for (const tier of TIER_ORDER) {
      expect(isTier(tier)).toBe(true)
    }
  })

  it('rejects anything else', () => {
    expect(isTier('enterprise')).toBe(false)
  })
})

describe('tiersWithFeature', () => {
  it('lists the unlocking tiers lowest first', () => {
    expect(tiersWithFeature('colorTheme')).toEqual(['premium', 'professional'])
  })
})

describe('featuresForTier', () => {
  it('omits features the tier does not reach', () => {
    expect(featuresForTier('standard')).toEqual([])
  })

  it('includes features at or below the tier', () => {
    expect(featuresForTier('premium')).toContain('colorTheme')
    expect(featuresForTier('professional')).toContain('colorTheme')
  })
})

// The system admin tenant view builds the label key from the feature name
// (tenant-detail.tsx: `systemAdmin.feature${Capitalised}`), so the string
// never appears in the code and a missing key renders as raw text. This is
// how 'tournaments' (ADR-0005) shipped without a label.
describe('feature labels', () => {
  const labelKey = (feature: string) =>
    `feature${feature.charAt(0).toUpperCase()}${feature.slice(1)}`

  for (const locale of ['en', 'sv']) {
    it(`has a systemAdmin label for every tier feature in ${locale}`, () => {
      const admin = JSON.parse(
        readFileSync(join(process.cwd(), `public/locales/${locale}/admin.json`), 'utf8')
      ) as { systemAdmin: Record<string, unknown> }
      const missing = Object.keys(TIER_FEATURES)
        .map(labelKey)
        .filter((key) => typeof admin.systemAdmin[key] !== 'string')
      expect(missing).toEqual([])
    })
  }
})

describe('yearlySmsAllowance', () => {
  it('returns the N88 allowance for each tier', () => {
    expect(yearlySmsAllowance('standard')).toBe(150)
    expect(yearlySmsAllowance('premium')).toBe(1000)
    expect(yearlySmsAllowance('professional')).toBe(3000)
  })

  it('gives an unrecognised tier the lowest allowance, never an unlimited one', () => {
    // Fails closed the same way maxTenantAdmins does: a renamed or
    // hand-edited tier value restricts sending rather than removing the
    // limit. Returning Infinity here would make a typo in the tiers table
    // silently uncap a tenant.
    expect(yearlySmsAllowance('enterprise')).toBe(150)
    expect(yearlySmsAllowance('')).toBe(150)
  })
})

describe('announcementSms', () => {
  // P6: Standard sends SMS for official invitations only.
  it('is not available on standard', () => {
    expect(hasFeature('standard', 'announcementSms')).toBe(false)
  })

  it('is available from premium up', () => {
    expect(tiersWithFeature('announcementSms')).toEqual(['premium', 'professional'])
  })
})

describe('maxActiveEvents', () => {
  it('returns the cap for each tier', () => {
    expect(maxActiveEvents('standard')).toBe(1)
    expect(maxActiveEvents('premium')).toBe(5)
    expect(maxActiveEvents('professional')).toBe(20)
  })

  it('gives an unrecognised tier the lowest cap, never an unlimited one', () => {
    expect(maxActiveEvents('enterprise')).toBe(1)
    expect(maxActiveEvents('')).toBe(1)
  })
})

describe('publish (N36)', () => {
  it('is Premium and up', () => {
    expect(tiersWithFeature('publish')).toEqual(['premium', 'professional'])
  })

  // publish_event spells the same tiers out in SQL (it cannot import this
  // module). Read the migration that defines it and fail if the two drift —
  // a tier change here that forgets the SQL would let the UI and the
  // database disagree about who may publish.
  it('matches the tier list publish_event checks in SQL', () => {
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261106123522_publish_event_tier_gate.sql'),
      'utf8'
    )
    const match = sql.match(/v_tier NOT IN \(([^)]*)\)/)
    expect(match).not.toBeNull()
    const sqlTiers = match![1].split(',').map((s) => s.trim().replace(/'/g, ''))
    expect(sqlTiers).toEqual(tiersWithFeature('publish'))
  })
})

describe('feedback (N87)', () => {
  it('is Premium and up', () => {
    expect(tiersWithFeature('feedback')).toEqual(['premium', 'professional'])
  })

  // can_insert_feedback spells the same tiers out in SQL. Read the migration
  // that defines it and fail if the two drift — otherwise the menu could offer
  // feedback to a tier whose inserts the database refuses, or the reverse.
  it('matches the tier list can_insert_feedback checks in SQL', () => {
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261209091704_feedback_tier_gate.sql'),
      'utf8'
    )
    const match = sql.match(/t\.tier in \(([^)]*)\)/)
    expect(match).not.toBeNull()
    const sqlTiers = match![1].split(',').map((s) => s.trim().replace(/'/g, ''))
    expect(sqlTiers).toEqual(tiersWithFeature('feedback'))
  })
})
