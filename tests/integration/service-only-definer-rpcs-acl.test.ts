import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import {
  serviceClient,
  createTenant,
  createUserWithRole,
  signInAsClient,
  cleanupTenant,
} from './helpers'

// Migration 20261202133514: get_user_id_by_phone and confirm_official_invite
// are SECURITY DEFINER and only meant for the service client, but Supabase's
// default privileges had left anon and authenticated with EXECUTE. These pin
// that neither API role can call them, that a real invite is left untouched
// by the attempt, and that the service client still can.

const PERMISSION_DENIED = '42501'

describe('service-only SECURITY DEFINER RPCs are closed to anon and authenticated', () => {
  let tenant: { id: string }
  let official: { userId: string; phone: string }
  let anon: SupabaseClient<Database>
  let signedIn: SupabaseClient<Database>
  let invite: { id: string; token: string }

  beforeAll(async () => {
    tenant = await createTenant('Tenant Definer ACL')
    official = await createUserWithRole(tenant.id, 'official')
    anon = createClient<Database>(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!)
    signedIn = await signInAsClient(official.phone, '000000')

    const token = randomUUID()
    const { data, error } = await serviceClient()
      .from('officials')
      .insert({
        tenant_id: tenant.id,
        name: 'Pending Official',
        phone: '46700009901',
        invite_status: 'invited',
        invite_token: token,
        invite_token_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      })
      .select('id')
      .single()
    if (error) throw error
    invite = { id: data.id, token }
  })

  afterAll(async () => {
    await cleanupTenant(tenant.id)
  })

  async function inviteStatus() {
    const { data, error } = await serviceClient()
      .from('officials')
      .select('invite_status, user_id')
      .eq('id', invite.id)
      .single()
    if (error) throw error
    return data
  }

  function confirmArgs() {
    return {
      p_token: invite.token,
      p_user_id: official.userId,
      p_user_phone: '46700009901',
      p_name: 'Hijacker',
      p_privacy_accepted: true,
    }
  }

  describe('get_user_id_by_phone', () => {
    it('denies anon', async () => {
      const { data, error } = await anon.rpc('get_user_id_by_phone', { p_phone: official.phone })
      expect(data).toBeNull()
      expect(error?.code).toBe(PERMISSION_DENIED)
    })

    it('denies a signed-in user', async () => {
      const { data, error } = await signedIn.rpc('get_user_id_by_phone', {
        p_phone: official.phone,
      })
      expect(data).toBeNull()
      expect(error?.code).toBe(PERMISSION_DENIED)
    })

    it('still works for the service client', async () => {
      const { data, error } = await serviceClient().rpc('get_user_id_by_phone', {
        p_phone: official.phone,
      })
      expect(error).toBeNull()
      expect(data).toBe(official.userId)
    })
  })

  describe('confirm_official_invite', () => {
    it('denies anon and leaves the invite untouched', async () => {
      const { data, error } = await anon.rpc('confirm_official_invite', confirmArgs())
      expect(data).toBeNull()
      expect(error?.code).toBe(PERMISSION_DENIED)
      expect(await inviteStatus()).toEqual({ invite_status: 'invited', user_id: null })
    })

    it('denies a signed-in user and leaves the invite untouched', async () => {
      const { data, error } = await signedIn.rpc('confirm_official_invite', confirmArgs())
      expect(data).toBeNull()
      expect(error?.code).toBe(PERMISSION_DENIED)
      expect(await inviteStatus()).toEqual({ invite_status: 'invited', user_id: null })
    })
  })
})
