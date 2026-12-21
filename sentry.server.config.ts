import * as Sentry from '@sentry/nextjs'

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  // Every deployed image sets its environment explicitly (deploy-dev.yml and
  // deploy-prod.yml: NEXT_PUBLIC_SENTRY_ENVIRONMENT at build, SENTRY_ENVIRONMENT
  // at runtime), so a build without one is a laptop: the e2e suite's
  // `npm run build && npm run start`, or a hand-run build. 'local' is only a
  // label for the case `enabled` below already rules out.
  environment: process.env.SENTRY_ENVIRONMENT ?? 'local',
  // Only images built for Azure report. Two conditions, each closing one leak:
  // - NODE_ENV: `next dev` used to send to the dev project under the same
  //   'development' tag the Azure dev deploy uses, burying real errors under
  //   local compile errors and half-edited files.
  // - SENTRY_ENVIRONMENT: a local production build (the e2e suite builds one) also
  //   has NODE_ENV 'production'. B38 tagged those 'local', but they still
  //   reached the dev project and reopened resolved issues there, because
  //   Sentry groups an issue across environments.
  enabled: process.env.NODE_ENV === 'production' && Boolean(process.env.SENTRY_ENVIRONMENT),
  tracesSampleRate: 0.1,
  // No PII: phone numbers and names pass through this codebase constantly
  // (officials, participants, announcements). Sentry must never become a
  // second place those live.
  sendDefaultPii: false,
  // Keeps the SAS signature in BACKUP_SLOTS_LIST_URL (list-slots.ts
  // listWeeklySlots + readRestoreSlot, check-freshness.ts) out of breadcrumbs
  // and spans. The custom fetch integration replaces the default one (same
  // name); ignoreSpans drops Next.js's own `fetch GET <url>` span
  // (patch-fetch.js names it 'fetch', method, url), anchored to a blob host.
  integrations: [
    Sentry.nativeNodeFetchIntegration({
      ignoreOutgoingRequests: (url) => {
        try {
          return new URL(url).hostname.endsWith('.blob.core.windows.net')
        } catch {
          return false
        }
      },
    }),
  ],
  ignoreSpans: [/^fetch [A-Z]+ https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\//],
})
