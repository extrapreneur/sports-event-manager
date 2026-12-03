import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

// B38: Next renders a page alongside its layouts, so the [eventId] layout's
// notFound() for a malformed id does not stop the page below it from sending
// that id to Postgres. The 22P02 that comes back is an unhandled error in
// Sentry. Every page under this segment therefore checks the id itself,
// before it queries. This scan keeps a new page from forgetting it.

const ROOT = __dirname

function findPages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return findPages(path)
    return name === 'page.tsx' ? [path] : []
  })
}

const pages = findPages(ROOT)

describe('admin/events/[eventId] pages check the event id before querying (B38)', () => {
  it('finds the pages to check', () => {
    expect(pages.length).toBeGreaterThan(5)
  })

  it.each(pages.map((p) => [relative(ROOT, p), p]))('%s', (_name, path) => {
    const source = readFileSync(path, 'utf8')

    expect(source).toMatch(/if \(!isEventId\(eventId\)\) notFound\(\)/)

    // The check has to come before the page's first query, not merely exist.
    // Measured from the page component on: helpers above it may query too.
    const body = source.slice(source.indexOf('export default'))
    const check = body.indexOf('isEventId(eventId)')
    const firstQuery = body.search(/\.from\(|\.rpc\(|getAdminDashboardCached\(/)
    expect(check).toBeGreaterThan(-1)
    if (firstQuery !== -1) expect(check).toBeLessThan(firstQuery)
  })
})
