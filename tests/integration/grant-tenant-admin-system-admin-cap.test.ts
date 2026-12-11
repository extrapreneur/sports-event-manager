import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  serviceClient,
  createTenant,
  createUserWithRole,
  createSystemAdmin,
  deleteAuthUser,
  cleanupTenant,
} from './helpers'

// B47 / migration 20261211133703. A system admin's tenant_admin row is exempt
// from the per-tier admin cap, so support can enter a full Standard tenant.
// Runs the real function body: the cap is enforced in SQL, and a mocked RPC
// would pass whatever the function actually does.
describe('grant_tenant_admin and system admins (B47)', () => {
  let tenantId: string
  const systemAdminIds: string[] = []

  beforeEach(async () => {
    tenantId = (await createTenant('Grant Tenant Admin B47', 'standard')).id
  })

  afterEach(async () => {
    await cleanupTenant(tenantId)
    await Promise.all(systemAdminIds.splice(0).map(deleteAuthUser))
  })

  async function newSystemAdmin() {
    const sa = await createSystemAdmin()
    systemAdminIds.push(sa.userId)
    return sa
  }

  function grant(userId: string) {
    return serviceClient().rpc('grant_tenant_admin', {
      p_tenant_id: tenantId,
      p_user_id: userId,
    })
  }

  it('lets a system admin into a Standard tenant that already has its one admin', async () => {
    await createUserWithRole(tenantId, 'tenant_admin')
    const support = await newSystemAdmin()

    const { data, error } = await grant(support.userId)

    expect(error).toBeNull()
    // Exact keys: grantTenantAdminRole and create_tenant_with_defaults read
    // this jsonb, and gen types cannot see inside it.
    expect(data).toEqual({ granted: true, official_id: expect.any(String), cap: 1 })
  })

  it('does not count a system admin toward the cap for the next customer admin', async () => {
    const support = await newSystemAdmin()
    expect((await grant(support.userId)).error).toBeNull()

    // The tenant's one place is still free.
    const customer = await createUserWithRole(tenantId, 'official')
    const { error } = await grant(customer.userId)
    expect(error).toBeNull()
  })

  it('still refuses a second customer admin on a full Standard tenant', async () => {
    await createUserWithRole(tenantId, 'tenant_admin')
    const second = await createUserWithRole(tenantId, 'official')

    const { error } = await grant(second.userId)

    expect(error?.code).toBe('P0001')
  })
})
