import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { createTenant, createUserWithRole, signInAsClient, cleanupTenant } from './helpers'

// Migration 20261202140818 (B32): functions in public are no longer
// executable by anon unless they are one of the five RLS helpers that
// policies on anon-readable tables call. The migration itself asserts the
// catalog and that a newly created function is closed; these pin what that
// means through the API.

const PERMISSION_DENIED = '42501'

describe('function EXECUTE defaults (B32)', () => {
  let tenant: { id: string }
  let anon: SupabaseClient<Database>
  let official: SupabaseClient<Database>

  beforeAll(async () => {
    tenant = await createTenant('Tenant Function Defaults')
    const user = await createUserWithRole(tenant.id, 'official')
    anon = createClient<Database>(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!)
    official = await signInAsClient(user.phone, '000000')
  })

  afterAll(async () => {
    await cleanupTenant(tenant.id)
  })

  describe('closed to anon', () => {
    it('is_event_member (SECURITY DEFINER)', async () => {
      const { error } = await anon.rpc('is_event_member', { p_event_id: randomUUID() })
      expect(error?.code).toBe(PERMISSION_DENIED)
    })

    it('publish_event (invoker)', async () => {
      const { error } = await anon.rpc('publish_event', {
        p_event_id: randomUUID(),
        p_tenant_id: tenant.id,
      })
      expect(error?.code).toBe(PERMISSION_DENIED)
    })
  })

  describe('kept for signed-in users', () => {
    it('is_event_member', async () => {
      const { data, error } = await official.rpc('is_event_member', { p_event_id: randomUUID() })
      expect(error).toBeNull()
      expect(data).toBe(false)
    })
  })

  describe('RLS helpers anon still needs', () => {
    it('is_system_admin answers false instead of erroring', async () => {
      const { data, error } = await anon.rpc('is_system_admin')
      expect(error).toBeNull()
      expect(data).toBe(false)
    })

    it.each(['events', 'assignments', 'officials', 'tenants', 'user_roles'] as const)(
      'a logged-out read of %s returns no rows, not a permission error',
      async (table) => {
        const { data, error } = await anon.from(table).select('id').limit(1)
        expect(error).toBeNull()
        expect(data).toEqual([])
      }
    )
  })
})
