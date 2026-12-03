import { z } from 'zod'

const eventIdSchema = z.string().uuid()

// Whether a URL segment can be an event id at all. A page beneath an
// [eventId] segment (admin, official or participant) must check this itself
// before it queries: Next renders the page alongside the layout, so the
// layout's notFound() does not stop the page from sending 'not-a-uuid' to
// Postgres, and the 22P02 that comes back surfaces in Sentry as an unhandled
// error. event-id-guard.test.ts enforces it for every such page.
export function isEventId(value: string): boolean {
  return eventIdSchema.safeParse(value).success
}
