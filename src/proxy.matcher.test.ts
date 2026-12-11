import { describe, it, expect } from 'vitest'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { config } from './proxy'

// Own file rather than a block in proxy.test.ts: importing Next's testing
// helpers pulls in server internals that break that file's request-level
// tests (AsyncLocalStorage invariant).
describe('proxy — matcher', () => {
  // N31: browsers fetch the web app manifest without cookies. If the proxy ran
  // on it, a signed-out fetch would be redirected to /login and installing the
  // app to the home screen would silently lose its name and icons.
  it('does not run on /manifest.webmanifest', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/manifest.webmanifest' })).toBe(false)
  })

  // A redirect on the service worker script fetch makes registration fail.
  it('does not run on /sw.js', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/sw.js' })).toBe(false)
  })

  it.each([
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable-512.png',
    '/apple-icon.png',
    '/icon.svg',
    '/favicon.ico',
  ])('does not run on the static file %s', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false)
  })

  // Page URLs that merely end in an image extension must still get the nonce
  // and the session check; src/app/claim/[token] and invite/[token] take any
  // token, and not-found renders for anything else.
  it.each([
    '/claim/abc.png',
    '/invite/abc.png',
    '/foo.svg',
    '/sw.js.map',
    '/robots.txtx',
    '/monitoringx',
    '/monitoring/foo',
  ])('runs on %s', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true)
  })

  // N64: crawlers fetch robots.txt without cookies. Through the proxy it
  // would be redirected to /login, and a crawler that gets HTML instead of
  // rules treats the site as having none.
  it('does not run on /robots.txt', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/robots.txt' })).toBe(false)
  })

  // B50: /monitoring is the Sentry tunnel (tunnelRoute in next.config.ts).
  // Through the proxy a signed-out browser's error report would be redirected
  // to /login and never reach Sentry. Sentry's rewrite also accepts a
  // trailing slash.
  it.each(['/monitoring', '/monitoring/'])('does not run on the Sentry tunnel %s', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false)
  })

  // Control: proves the helper sees the matcher at all, so the two cases above
  // cannot pass on a config that matches nothing.
  it('control: runs on an app page', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/dashboard' })).toBe(true)
  })
})
