import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('@sentry/nextjs', () => ({
  init: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}))

describe('instrumentation-client', () => {
  it("turns off Zod's eval probe in the browser, which the enforced CSP reports", async () => {
    await import('./instrumentation-client')

    expect(z.config().jitless).toBe(true)
  })
})
