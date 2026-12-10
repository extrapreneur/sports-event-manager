import { describe, it, expect, vi, beforeEach } from 'vitest'
import { saveEvent, saveEventStages, uploadEventLogo } from './actions'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { hasAdminAccessToTenant } from '@/lib/auth/tenant'
import { redirect } from 'next/navigation'
import { revalidatePath, updateTag } from 'next/cache'
import { logger } from '@/lib/logger'

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))

vi.mock('@/lib/auth/tenant', () => ({
  hasAdminAccessToTenant: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  }),
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  updateTag: vi.fn(),
}))

// The real logger writes JSON to stderr and reports errors to Sentry, neither
// of which belongs in a unit test run.
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

function chain(result: unknown) {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'update', 'delete', 'insert', 'order']) {
    builder[method] = vi.fn(() => builder)
  }
  builder.single = vi.fn(() => Promise.resolve(result))
  builder.maybeSingle = vi.fn(() => Promise.resolve(result))
  builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject)
  return builder
}

// RPC results are looked up by function name, defaulting to success.
function mockClient(
  fromMock: ReturnType<typeof vi.fn>,
  rpcResults: Partial<Record<'sync_event_stages', unknown>> = {}
) {
  const rpcMock = vi.fn((fn: string) =>
    Promise.resolve(rpcResults[fn as 'sync_event_stages'] ?? { error: null })
  )
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }) },
    from: fromMock,
    rpc: rpcMock,
  } as never)
  return rpcMock
}

const TENANT_ID = '11111111-1111-1111-1111-111111111111'
const EVENT_ID = '22222222-2222-2222-2222-222222222222'

const RACE_STAGE = {
  name: 'Stage 1',
  stage_type: 'race' as const,
  race_type: 'distance' as const,
  start_time: '2026-06-01T08:00:00Z',
  end_time: '2026-06-01T10:00:00Z',
  venue: 'Start line',
  results_url: null,
  position: 0,
  distances: [],
}

const NON_RACE_STAGE = {
  ...RACE_STAGE,
  name: 'Info stage',
  stage_type: 'non_race' as const,
}

const BASE_INPUT = {
  tenantSlug: 'viadal',
  tenantId: TENANT_ID,
  eventId: EVENT_ID,
  name: 'Viadal 2026',
  event_type: 'race',
  description: '',
  location: '',
  logo_url: '',
  scheduling_granularity_min: 60,
  stages: [RACE_STAGE],
}

function statusBuilderFor(status: 'draft' | 'published' | null, errorMessage?: string) {
  return chain({
    data: status === null ? null : { status },
    error: errorMessage ? { message: errorMessage } : null,
  })
}

// F-REL-22: never forward a raw DB error.message to the client — assert
// the translated fallback string, not the raw message the mock returns.
const GENERIC_SAVE_ERROR = 'Something went wrong while saving. Please try again.'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('saveEvent', () => {
  it('redirects to /login when there is no authenticated user', async () => {
    vi.mocked(createSupabaseServerClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
      from: vi.fn(),
      rpc: vi.fn(),
    } as never)

    await expect(saveEvent(BASE_INPUT)).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith('/login')
    expect(hasAdminAccessToTenant).not.toHaveBeenCalled()
  })

  it('returns an authorization error and never touches events when access is denied', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(false)
    const fromMock = vi.fn()
    mockClient(fromMock)

    const result = await saveEvent(BASE_INPUT)

    expect(result).toEqual({ error: 'Not authorized' })
    expect(hasAdminAccessToTenant).toHaveBeenCalledWith('user-1', TENANT_ID)
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('rejects a scheduling granularity other than 60 min and never touches events', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const fromMock = vi.fn()
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, scheduling_granularity_min: 90 })

    expect(result).toEqual({ error: 'Scheduling granularity is fixed at 60 minutes.' })
    // The guard runs before the current-event lookup, so nothing is read or written.
    expect(fromMock).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(updateTag).not.toHaveBeenCalled()
  })

  it('blocks removing the last Race stage from a published event, before writing anything', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('published')
    const eventUpdateBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilder)
      .mockReturnValueOnce(eventUpdateBuilder)
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, stages: [NON_RACE_STAGE] })

    expect(result).toEqual({
      error: 'Cannot remove the last Race stage from a published event.',
    })
    expect(statusBuilder.eq).toHaveBeenCalledWith('id', EVENT_ID)
    expect(statusBuilder.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
    // The events row update must never run once the guard rejects the save.
    expect(eventUpdateBuilder.update).not.toHaveBeenCalled()
    expect(fromMock).toHaveBeenCalledTimes(1)
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(updateTag).not.toHaveBeenCalled()
  })

  it('blocks emptying all stages from a published event', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('published')
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder)
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, stages: [] })

    expect(result).toEqual({
      error: 'Cannot remove the last Race stage from a published event.',
    })
  })

  it('fails closed when the event status cannot be read', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor(null, 'connection reset')
    const eventUpdateBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilder)
      .mockReturnValueOnce(eventUpdateBuilder)
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, stages: [NON_RACE_STAGE] })

    expect(result).toEqual({ error: GENERIC_SAVE_ERROR })
    expect(eventUpdateBuilder.update).not.toHaveBeenCalled()
  })

  // The regression this pair guards: an empty logo_url used to be coerced to
  // null and wipe the column, so a form that had gone stale destroyed the
  // event's logo on an unrelated save. The file stayed in the bucket while
  // the row went null, and INFO-01 fell back to its placeholder.
  it('leaves logo_url untouched when the input carries an empty one', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('draft')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    mockClient(fromMock)

    await saveEvent({ ...BASE_INPUT, logo_url: '' })

    const patch = vi.mocked(eventsBuilder.update as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(patch).not.toHaveProperty('logo_url')
  })

  it('writes logo_url when the input carries one', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('draft')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    mockClient(fromMock)

    await saveEvent({ ...BASE_INPUT, logo_url: 'https://cdn.example.test/logo.webp' })

    const patch = vi.mocked(eventsBuilder.update as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(patch).toMatchObject({ logo_url: 'https://cdn.example.test/logo.webp' })
  })

  it('translates the db error and skips sync_event_stages when the events update fails', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('draft')
    const eventsBuilder = chain({ error: { message: 'events update failed' } })
    const rpcMock = vi.fn()
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }) },
      from: fromMock,
      rpc: rpcMock,
    } as never)

    const result = await saveEvent(BASE_INPUT)

    expect(result).toEqual({ error: GENERIC_SAVE_ERROR })
    expect(rpcMock).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(updateTag).not.toHaveBeenCalled()
  })

  it('translates the rpc error and skips revalidation when sync_event_stages fails', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('draft')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    const rpcMock = mockClient(fromMock, {
      sync_event_stages: { error: { message: 'stage sync failed' } },
    })

    const result = await saveEvent(BASE_INPUT)

    expect(result).toEqual({ error: GENERIC_SAVE_ERROR })
    expect(fromMock).toHaveBeenCalledTimes(2)
    expect(rpcMock).toHaveBeenCalledTimes(1)
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(updateTag).not.toHaveBeenCalled()
  })

  it('translates P0003 to the Race-stage-specific message from sync_event_stages', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('published')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    mockClient(fromMock, {
      sync_event_stages: { error: { code: 'P0003', message: 'raw pg message' } },
    })

    const result = await saveEvent({ ...BASE_INPUT, stages: [RACE_STAGE] })

    expect(result).toEqual({
      error: 'Cannot remove the last Race stage from a published event.',
    })
  })

  it('allows removing the Race stage from a draft event, revalidates, and invalidates the cached event-info and dashboard tags', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('draft')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, stages: [NON_RACE_STAGE] })

    expect(result).toEqual({})
    expect(fromMock).toHaveBeenCalledTimes(2)
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/event',
      'page'
    )
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/dashboard',
      'page'
    )
    expect(updateTag).toHaveBeenCalledWith(`tenant-${TENANT_ID}-event-info`)
    // PERF-06 / F-PERF-04 Phase 3
    expect(updateTag).toHaveBeenCalledWith(`tenant-${TENANT_ID}-admin-dashboard`)
  })

  it('allows editing a published event when a Race stage remains', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const statusBuilder = statusBuilderFor('published')
    const eventsBuilder = chain({ error: null })
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilder).mockReturnValueOnce(eventsBuilder)
    mockClient(fromMock)

    const result = await saveEvent({ ...BASE_INPUT, stages: [RACE_STAGE, NON_RACE_STAGE] })

    expect(result).toEqual({})
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/event',
      'page'
    )
  })
})

describe('saveEventStages (B51)', () => {
  const STAGES_INPUT = { tenantId: TENANT_ID, eventId: EVENT_ID, stages: [RACE_STAGE] }
  const NEW_STAGE_ID = '33333333-3333-3333-3333-333333333333'
  const STORED_STAGE = {
    id: NEW_STAGE_ID,
    name: 'Stage 1',
    stage_type: 'race',
    race_type: 'distance',
    start_time: '2026-06-01T08:00:00+00:00',
    end_time: '2026-06-01T10:00:00+00:00',
    venue: 'Start line',
    results_url: null,
    position: 0,
  }

  function readBackBuilders(
    stagesResult: unknown = { data: [STORED_STAGE], error: null },
    distancesResult: unknown = {
      data: [{ label: '10 km', position: 0, stage_id: NEW_STAGE_ID }],
      error: null,
    }
  ) {
    return [chain(stagesResult), chain(distancesResult)] as const
  }

  it('redirects to /login when there is no authenticated user', async () => {
    vi.mocked(createSupabaseServerClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
      from: vi.fn(),
      rpc: vi.fn(),
    } as never)

    await expect(saveEventStages(STAGES_INPUT)).rejects.toThrow('NEXT_REDIRECT')
  })

  it('rejects ids that are not uuids before checking access', async () => {
    const fromMock = vi.fn()
    mockClient(fromMock)

    const result = await saveEventStages({ ...STAGES_INPUT, eventId: 'not-a-uuid' })

    expect(result).toEqual({ error: 'Not authorized' })
    expect(hasAdminAccessToTenant).not.toHaveBeenCalled()
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('returns an authorization error and writes nothing when access is denied', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(false)
    const fromMock = vi.fn()
    const rpcMock = mockClient(fromMock)

    const result = await saveEventStages(STAGES_INPUT)

    expect(result).toEqual({ error: 'Not authorized' })
    expect(fromMock).not.toHaveBeenCalled()
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it('blocks removing the last Race stage from a published event, before writing anything', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const fromMock = vi.fn().mockReturnValueOnce(statusBuilderFor('published'))
    const rpcMock = mockClient(fromMock)

    const result = await saveEventStages({ ...STAGES_INPUT, stages: [NON_RACE_STAGE] })

    expect(result).toEqual({
      error: 'Cannot remove the last Race stage from a published event.',
    })
    expect(fromMock).toHaveBeenCalledTimes(1)
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it('writes only the derived dates to events, leaving name, description and logo alone', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const eventsBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilderFor('draft'))
      .mockReturnValueOnce(eventsBuilder)
      .mockReturnValueOnce(readBackBuilders()[0])
      .mockReturnValueOnce(readBackBuilders()[1])
    mockClient(fromMock)

    await saveEventStages(STAGES_INPUT)

    expect(eventsBuilder.update).toHaveBeenCalledWith({
      start_date: '2026-06-01',
      end_date: '2026-06-01',
    })
  })

  it('syncs the stages and returns them as stored, with the id the database gave a new stage', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const [stagesBuilder, distancesBuilder] = readBackBuilders()
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilderFor('draft'))
      .mockReturnValueOnce(chain({ error: null }))
      .mockReturnValueOnce(stagesBuilder)
      .mockReturnValueOnce(distancesBuilder)
    const rpcMock = mockClient(fromMock)

    const result = await saveEventStages(STAGES_INPUT)

    expect(rpcMock).toHaveBeenCalledWith(
      'sync_event_stages',
      expect.objectContaining({ p_event_id: EVENT_ID, p_tenant_id: TENANT_ID })
    )
    expect(stagesBuilder.eq).toHaveBeenCalledWith('event_id', EVENT_ID)
    expect(stagesBuilder.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
    expect(result).toEqual({
      stages: [
        {
          id: NEW_STAGE_ID,
          name: 'Stage 1',
          stage_type: 'race',
          race_type: 'distance',
          start_time: '2026-06-01T08:00',
          end_time: '2026-06-01T10:00',
          venue: 'Start line',
          results_url: null,
          position: 0,
          distances: [{ label: '10 km', position: 0 }],
        },
      ],
    })
    expect(updateTag).toHaveBeenCalledWith(`tenant-${TENANT_ID}-event-info`)
    expect(updateTag).toHaveBeenCalledWith(`tenant-${TENANT_ID}-admin-dashboard`)
  })

  it('translates the rpc error and does not read back or revalidate', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilderFor('draft'))
      .mockReturnValueOnce(chain({ error: null }))
    mockClient(fromMock, { sync_event_stages: { error: { message: 'stage sync failed' } } })

    const result = await saveEventStages(STAGES_INPUT)

    expect(result).toEqual({ error: GENERIC_SAVE_ERROR })
    expect(fromMock).toHaveBeenCalledTimes(2)
    expect(updateTag).not.toHaveBeenCalled()
  })

  it('returns an error, never an empty list, when the read-back fails (F-REL-10)', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const [stagesBuilder, distancesBuilder] = readBackBuilders({
      data: null,
      error: { message: 'read failed' },
    })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(statusBuilderFor('draft'))
      .mockReturnValueOnce(chain({ error: null }))
      .mockReturnValueOnce(stagesBuilder)
      .mockReturnValueOnce(distancesBuilder)
    mockClient(fromMock)

    const result = await saveEventStages(STAGES_INPUT)

    expect(result).toEqual({ error: GENERIC_SAVE_ERROR })
    expect(result).not.toHaveProperty('stages')
  })
})

// Builds the storage half of the mocked Supabase client. uploadEventLogo is
// the only action here that touches Storage, so this stays separate from
// mockClient rather than widening it for the saveEvent cases.
function mockStorageClient({
  uploadError = null,
  removeError = null,
  publicUrl = 'https://cdn.example.test/storage/v1/object/public/logos/new.webp',
  user = { id: 'user-1' } as { id: string } | null,
  updateError = null,
}: {
  uploadError?: { message: string } | null
  removeError?: { message: string } | null
  publicUrl?: string
  user?: { id: string } | null
  updateError?: { message: string } | null
} = {}) {
  const upload = vi.fn().mockResolvedValue({ error: uploadError })
  const remove = vi.fn().mockResolvedValue({ error: removeError })
  const getPublicUrl = vi.fn(() => ({ data: { publicUrl } }))
  const from = vi.fn(() => ({ upload, remove, getPublicUrl }))

  // uploadEventLogo writes events.logo_url itself, so the client needs the
  // table half too — the upload is only half the action now.
  const eq2 = vi.fn().mockResolvedValue({ error: updateError })
  const eq1 = vi.fn(() => ({ eq: eq2 }))
  const update = vi.fn(() => ({ eq: eq1 }))
  const tableFrom = vi.fn(() => ({ update }))

  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    storage: { from },
    from: tableFrom,
  } as never)

  return { from, upload, remove, getPublicUrl, tableFrom, update }
}

function logoFormData({
  file = new File(['x'], 'logo.webp', { type: 'image/webp' }) as unknown,
  tenantId = TENANT_ID,
  eventId = EVENT_ID,
  tenantSlug = 'viadal',
  oldLogoUrl,
}: {
  file?: unknown
  tenantId?: string | null
  eventId?: string | null
  tenantSlug?: string | null
  oldLogoUrl?: string
} = {}) {
  const fd = new FormData()
  if (file !== undefined && file !== null) fd.append('file', file as string | Blob)
  if (tenantId !== null) fd.append('tenantId', tenantId)
  if (eventId !== null) fd.append('eventId', eventId)
  if (tenantSlug !== null) fd.append('tenantSlug', tenantSlug)
  if (oldLogoUrl !== undefined) fd.append('oldLogoUrl', oldLogoUrl)
  return fd
}

// A File whose size clears MAX_LOGO_BYTES (900 kB) without allocating a real
// megabyte buffer in every run.
function oversizedFile() {
  const file = new File(['x'], 'big.webp', { type: 'image/webp' })
  Object.defineProperty(file, 'size', { value: 900 * 1024 + 1 })
  return file
}

describe('uploadEventLogo', () => {
  it('redirects to /login when there is no authenticated user', async () => {
    mockStorageClient({ user: null })

    await expect(uploadEventLogo(logoFormData())).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith('/login')
  })

  it('rejects a non-File value in formData', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData({ file: 'not-a-file' }))

    expect(result).toEqual({ error: 'No file provided' })
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('rejects a non-image content type', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(
      logoFormData({ file: new File(['%PDF'], 'logo.pdf', { type: 'application/pdf' }) })
    )

    expect(result).toEqual({ error: 'Please choose an image file' })
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('rejects a file over the 900 kB Server Action body cap', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData({ file: oversizedFile() }))

    expect(result).toEqual({ error: 'Image must be smaller than 900 kB' })
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('rejects a missing tenantId', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData({ tenantId: null }))

    expect(result).toEqual({ error: 'Missing tenant or event ID' })
    expect(hasAdminAccessToTenant).not.toHaveBeenCalled()
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('rejects a missing eventId', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData({ eventId: null }))

    expect(result).toEqual({ error: 'Missing tenant or event ID' })
    expect(hasAdminAccessToTenant).not.toHaveBeenCalled()
    expect(storage.upload).not.toHaveBeenCalled()
  })

  // A non-UUID tenantId is a malformed request rather than an ordinary miss,
  // so it must be logged as well as rejected — the client never sends one
  // through the normal flow.
  it('rejects a tenantId that fails tenantIdSchema and logs the attempt', async () => {
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData({ tenantId: 'not-a-uuid' }))

    expect(result).toEqual({ error: 'Missing tenant or event ID' })
    expect(logger.warn).toHaveBeenCalledWith('uploadEventLogo: invalid tenantId', {
      tenantId: 'not-a-uuid',
    })
    expect(hasAdminAccessToTenant).not.toHaveBeenCalled()
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('returns Not authorized and never uploads when the user has no admin access', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(false)
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData())

    expect(result).toEqual({ error: 'Not authorized' })
    expect(hasAdminAccessToTenant).toHaveBeenCalledWith('user-1', TENANT_ID)
    expect(storage.upload).not.toHaveBeenCalled()
  })

  // F-REL-22: the raw Storage error.message must not reach the client.
  it('translates a storage upload error instead of forwarding it', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient({ uploadError: { message: 'bucket quota exceeded' } })

    const result = await uploadEventLogo(logoFormData())

    expect(result).toEqual({
      error: 'Something went wrong while uploading the logo. Please try again.',
    })
    expect(storage.remove).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith('uploadEventLogo: storage upload failed', undefined, {
      message: 'bucket quota exceeded',
    })
  })

  it('returns the public URL and uploads under tenant/event with the file content type', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData())

    expect(result).toEqual({
      publicUrl: 'https://cdn.example.test/storage/v1/object/public/logos/new.webp',
    })
    expect(storage.from).toHaveBeenCalledWith('logos')
    const [path, file, options] = storage.upload.mock.calls[0]
    expect(path).toMatch(new RegExp(`^${TENANT_ID}/${EVENT_ID}/\\d+\\.webp$`))
    expect(file).toBeInstanceOf(File)
    expect(options).toEqual({ contentType: 'image/webp' })
    // No previous logo was supplied, so there is nothing to clean up.
    expect(storage.remove).not.toHaveBeenCalled()
  })

  it('falls back to a jpg extension when the filename has none', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient()

    await uploadEventLogo(logoFormData({ file: new File(['x'], 'logo', { type: 'image/jpeg' }) }))

    expect(storage.upload.mock.calls[0][0]).toMatch(
      new RegExp(`^${TENANT_ID}/${EVENT_ID}/\\d+\\.jpg$`)
    )
  })

  // The core of the fix: the upload owns the column. Before this, the action
  // only returned a URL and left persistence to a later saveEvent, so an
  // admin who uploaded and then navigated away kept the file but not the row.
  it('writes the public URL to events.logo_url', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient()

    const result = await uploadEventLogo(logoFormData())

    expect(result.publicUrl).toBe(
      'https://cdn.example.test/storage/v1/object/public/logos/new.webp'
    )
    expect(storage.tableFrom).toHaveBeenCalledWith('events')
    expect(storage.update).toHaveBeenCalledWith({
      logo_url: 'https://cdn.example.test/storage/v1/object/public/logos/new.webp',
    })
  })

  // An object in the bucket that no row points at is pure litter, and
  // returning a URL the form would display as saved would be a lie.
  it('deletes the just-uploaded object and errors when the row update fails', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient({ updateError: { message: 'update failed' } })

    const result = await uploadEventLogo(logoFormData())

    expect(result.publicUrl).toBeUndefined()
    expect(result.error).toBeDefined()
    expect(storage.remove).toHaveBeenCalledTimes(1)
  })

  it('removes the old logo path on success', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient()

    const result = await uploadEventLogo(
      logoFormData({
        oldLogoUrl: `https://cdn.example.test/storage/v1/object/public/logos/${TENANT_ID}/${EVENT_ID}/old.webp`,
      })
    )

    expect(result.publicUrl).toBeDefined()
    expect(storage.remove).toHaveBeenCalledWith([`${TENANT_ID}/${EVENT_ID}/old.webp`])
  })

  // Cleanup is best-effort: a failed removal leaves an orphaned object but
  // must never turn a successful upload into an error for the admin.
  it('still returns the public URL when removing the old logo fails', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
    const storage = mockStorageClient({ removeError: { message: 'object not found' } })

    const result = await uploadEventLogo(
      logoFormData({
        oldLogoUrl: `https://cdn.example.test/storage/v1/object/public/logos/${TENANT_ID}/${EVENT_ID}/old.webp`,
      })
    )

    expect(result).toEqual({
      publicUrl: 'https://cdn.example.test/storage/v1/object/public/logos/new.webp',
    })
    expect(storage.remove).toHaveBeenCalled()
  })

  // extractStoragePath is module-private, so it is exercised through the
  // cleanup branch it feeds: no bucket marker => null => no remove call.
  describe('extractStoragePath (via old-logo cleanup)', () => {
    it('skips cleanup for a URL without the bucket marker', async () => {
      vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
      const storage = mockStorageClient()

      const result = await uploadEventLogo(
        logoFormData({ oldLogoUrl: 'https://example.test/some/other/logo.webp' })
      )

      expect(result.publicUrl).toBeDefined()
      expect(storage.remove).not.toHaveBeenCalled()
    })

    it('skips cleanup for a URL in a different bucket', async () => {
      vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
      const storage = mockStorageClient()

      await uploadEventLogo(
        logoFormData({
          oldLogoUrl: 'https://cdn.example.test/storage/v1/object/public/avatars/tenant/old.webp',
        })
      )

      expect(storage.remove).not.toHaveBeenCalled()
    })

    it('decodes a percent-encoded path before removing it', async () => {
      vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
      const storage = mockStorageClient()

      await uploadEventLogo(
        logoFormData({
          oldLogoUrl:
            'https://cdn.example.test/storage/v1/object/public/logos/tenant/event/my%20logo%20%281%29.webp',
        })
      )

      expect(storage.remove).toHaveBeenCalledWith(['tenant/event/my logo (1).webp'])
    })
  })
})
