import type { NextConfig } from 'next'
import path from 'path'
import { withSentryConfig } from '@sentry/nextjs'
import { buildSecurityHeaders } from './src/lib/security/headers'

const nextConfig: NextConfig = {
  output: 'standalone', // required for Docker
  // X-Powered-By only advertises the framework and version to scanners.
  poweredByHeader: false,
  // B33: the static security headers on every response, including static
  // files, sw.js and the manifest, which src/proxy.ts never sees. The static
  // CSP here is the fallback for the proxy's early returns, static files,
  // sw.js and the manifest; on pages the proxy's enforced nonce policy
  // replaces it. See the module for what each header is for.
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: buildSecurityHeaders({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
          sentryEnvironment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
          isDev: process.env.NODE_ENV === 'development',
        }),
      },
    ]
  },
  // Pin the workspace root — an unrelated package-lock.json in a parent
  // directory (outside this repo) otherwise makes Next.js infer the wrong root.
  turbopack: {
    root: path.join(__dirname),
  },
  // Next 16 blocks requests for /_next/* dev resources whose Host header is not
  // localhost, so opening the dev server from another device on the LAN (a real
  // phone, for testing touch behaviour) serves the HTML and CSS but blocks every
  // JS chunk — the page renders unstyled-by-JS and nothing interactive works.
  //
  // Scoped to the private LAN ranges rather than '*': these addresses are not
  // routable from the internet, so this cannot expose the dev server beyond the
  // local network. It has no effect on `next build` / production, where the dev
  // resource handler does not exist at all.
  allowedDevOrigins: ['192.168.*.*', '10.*.*.*', '172.16.*.*'],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
      // The local Supabase stack serves Storage over plain http on
      // 127.0.0.1:54321, which matches neither the protocol nor the hostname
      // above — so tenant logos and avatars throw "Invalid src prop" and take
      // the whole page down via the error boundary. Dev and prod are unaffected
      // (they use *.supabase.co over https); this entry only ever matches when
      // NEXT_PUBLIC_SUPABASE_URL points at the local stack.
      {
        protocol: 'http',
        hostname: '127.0.0.1',
        port: '54321',
        pathname: '/storage/v1/object/public/**',
      },
    ],
    // Next 16 added an SSRF guard that rejects any upstream image whose
    // hostname resolves to a private IP — a second, independent check after
    // remotePatterns, with the same '"url" parameter is not allowed' 400. The
    // local Supabase stack is on 127.0.0.1, so local logos and avatars are
    // blocked by it even though the pattern above matches them.
    //
    // Gated on the Supabase URL actually being local rather than on NODE_ENV:
    // `next build` runs with NODE_ENV=production, so an env check would leave
    // this on in the Docker image. Dev and prod point at https://*.supabase.co,
    // so this evaluates to false there and the SSRF guard stays armed.
    dangerouslyAllowLocalIP: /\/\/(127\.0\.0\.1|localhost)[:/]/.test(
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
    ),
  },
}

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  // Only meaningful with SENTRY_AUTH_TOKEN set (CI); silently no-ops locally.
  silent: true,
  widenClientFileUpload: true,
  // Routes browser Sentry requests through our own domain, avoiding ad-blockers.
  // src/proxy.ts excludes this exact path in its matcher (B50). Renaming it, or
  // setting it to true (a random path per build), silently undoes that.
  tunnelRoute: '/monitoring',
})
