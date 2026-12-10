// Shared with AppCard (app-card.tsx). Use this constant instead of retyping
// HeroUI's border/shadow/radius tokens whenever a raw element needs the same
// "white panel on the gray admin background" look but can't use AppCard
// itself — e.g. a scrollable grid container that needs its own overflow and
// height rules on the same element.
// The 16px radius comes from docs/design_handoff_admin_dashboard/README.md.
// The ring and drop shadow live in `.card-surface` in globals.css, because
// they are built from the tenant colour with color-mix() and need a fallback
// for pages without a tenant theme — more than a utility class can express.
export const CARD_SURFACE = 'card-surface rounded-card bg-white'
