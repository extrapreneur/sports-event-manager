import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { ButtonHTMLAttributes } from 'react'
import EventConfigForm from './event-config-form'
import { saveEvent, saveEventStages, type StageInput } from '../actions'

const markDirty = vi.fn()

vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/components/i18n-provider', () => ({ useLanguage: () => 'en' }))
vi.mock('../actions', () => ({
  saveEvent: vi.fn(),
  saveEventStages: vi.fn(),
  uploadEventLogo: vi.fn(),
  removeEventLogo: vi.fn(),
}))
vi.mock('@/lib/actions/publish-event', () => ({ publishEvent: vi.fn(), unpublishEvent: vi.fn() }))
vi.mock('@/lib/toast', () => ({ toastError: vi.fn() }))
vi.mock('@/lib/hooks/use-unsaved-changes', () => ({
  useUnsavedChanges: () => ({
    markDirty,
    markClean: vi.fn(),
    dialogProps: { open: false, onLeave: vi.fn(), onStay: vi.fn() },
  }),
  saveInTransition: vi.fn(),
}))
vi.mock('@/components/unsaved-changes-dialog', () => ({ default: () => null }))
vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    onPress,
    isDisabled,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { onPress?: () => void; isDisabled?: boolean }) => (
    <button onClick={onPress} disabled={isDisabled} {...props}>
      {children}
    </button>
  ),
}))
vi.mock('./logo-upload-field', () => ({ LogoUploadField: () => null }))
vi.mock('./info-sections-editor', () => ({ InfoSectionsEditor: () => null }))
vi.mock('./dates-and-granularity-section', () => ({ DatesAndGranularitySection: () => null }))
// Stands in for the stage list: one button that adds a stage without an id,
// the way the stage modal hands a new stage over.
vi.mock('./stage-list', () => ({
  default: ({
    stages,
    onChange,
  }: {
    stages: StageInput[]
    onChange: (s: StageInput[]) => Promise<boolean>
  }) => (
    <button
      onClick={() =>
        onChange([...stages, { ...stages[0], id: undefined, name: 'New', position: 1 }])
      }
    >
      add-stage
    </button>
  ),
}))

const TENANT_ID = '11111111-1111-1111-1111-111111111111'
const EVENT_ID = '22222222-2222-2222-2222-222222222222'
const RACE: StageInput = {
  id: 'stage-1',
  name: 'Race',
  stage_type: 'race',
  race_type: 'distance',
  start_time: null,
  end_time: null,
  venue: '',
  results_url: null,
  position: 0,
  distances: [],
}

function renderForm() {
  return render(
    <EventConfigForm
      tenantSlug="viadal"
      tenantId={TENANT_ID}
      eventId={EVENT_ID}
      initialName="Viadal"
      initialEventType=""
      initialDescription=""
      initialLocation=""
      initialLogoUrl=""
      initialGranularity={60}
      initialStages={[RACE]}
      initialInfoSections={[]}
      isPublished={false}
      tierAllowsPublish
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('EventConfigForm stages (B51)', () => {
  it('saves a stage on its own, without marking the form dirty', async () => {
    vi.mocked(saveEventStages).mockResolvedValue({ stages: [RACE] })
    renderForm()

    fireEvent.click(screen.getByRole('button', { name: 'add-stage' }))

    await waitFor(() => expect(saveEventStages).toHaveBeenCalledTimes(1))
    expect(saveEventStages).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      eventId: EVENT_ID,
      stages: [RACE, expect.objectContaining({ id: undefined, name: 'New' })],
    })
    expect(markDirty).not.toHaveBeenCalled()
    expect(saveEvent).not.toHaveBeenCalled()
  })

  it('carries the id the database gave a new stage into the next page Save', async () => {
    const stored = { ...RACE, id: 'stage-new', name: 'New', position: 1 }
    vi.mocked(saveEventStages).mockResolvedValue({ stages: [RACE, stored] })
    vi.mocked(saveEvent).mockResolvedValue({})
    renderForm()

    fireEvent.click(screen.getByRole('button', { name: 'add-stage' }))
    await waitFor(() => expect(saveEventStages).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'eventConfig.save' }))

    // Without the id, sync_event_stages would delete the stage and insert it
    // again under a new id, cascading to its work areas.
    await waitFor(() =>
      expect(saveEvent).toHaveBeenCalledWith(expect.objectContaining({ stages: [RACE, stored] }))
    )
  })

  it('keeps the previous stages when the stage save fails', async () => {
    vi.mocked(saveEventStages).mockResolvedValue({ error: 'nope' })
    vi.mocked(saveEvent).mockResolvedValue({})
    renderForm()

    fireEvent.click(screen.getByRole('button', { name: 'add-stage' }))
    await waitFor(() => expect(saveEventStages).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'eventConfig.save' }))
    await waitFor(() =>
      expect(saveEvent).toHaveBeenCalledWith(expect.objectContaining({ stages: [RACE] }))
    )
  })
})
