import * as Sentry from '@sentry/nextjs'
import { z } from 'zod'

// Zod probes for eval with `Function("")` the first time a schema parses. The
// CSP has blocked eval since B33, so the probe throws; Zod catches it and
// validates without JIT either way, but the browser still files a CSP
// violation report, which reached Sentry as "Blocked unsafe eval()" from
// ordinary admin pages. jitless skips the probe. Browser only: the server has
// no CSP and keeps the faster JIT path.
z.config({ jitless: true })

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  // Every deployed image sets its environment explicitly (deploy-dev.yml and
  // deploy-prod.yml: NEXT_PUBLIC_SENTRY_ENVIRONMENT at build, SENTRY_ENVIRONMENT
  // at runtime), so a build without one is a laptop: the e2e suite's
  // `npm run build && npm run start`, or a hand-run build. 'local' is only a
  // label for the case `enabled` below already rules out.
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? 'local',
  // Only images built for Azure report. Two conditions, each closing one leak:
  // - NODE_ENV: `next dev` used to send to the dev project under the same
  //   'development' tag the Azure dev deploy uses, burying real errors under
  //   local compile errors and half-edited files.
  // - NEXT_PUBLIC_SENTRY_ENVIRONMENT: a local production build (the e2e suite builds one) also
  //   has NODE_ENV 'production'. B38 tagged those 'local', but they still
  //   reached the dev project and reopened resolved issues there, because
  //   Sentry groups an issue across environments.
  enabled:
    process.env.NODE_ENV === 'production' && Boolean(process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT),
  tracesSampleRate: 0.1,
  // No PII: phone numbers and names pass through this codebase constantly
  // (officials, participants, announcements). Sentry must never become a
  // second place those live.
  sendDefaultPii: false,
})

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
