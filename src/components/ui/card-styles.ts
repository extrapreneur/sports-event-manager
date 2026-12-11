// Shared with AppCard (app-card.tsx). Use this constant instead of retyping
// HeroUI's border/shadow/radius tokens whenever a raw element needs the same
// "white panel on the gray admin background" look but can't use AppCard
// itself — e.g. a scrollable grid container that needs its own overflow and
// height rules on the same element.
// The 16px radius comes from docs/design_handoff_admin_dashboard/README.md.
// The drop shadow lives in `.card-surface` in globals.css rather than in a
// utility class, because it has to beat the `shadow-none` AppCard passes to
// HeroUI — see the comment there.
export const CARD_SURFACE = 'card-surface rounded-card bg-white'
