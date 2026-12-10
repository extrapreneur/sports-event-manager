import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from 'react'
import { describe, expect, it, vi } from 'vitest'
import StageList from './stage-list'

// Stand-ins that expose just the callbacks StageList wires up, so a test can
// press "save" or "confirm" without driving HeroUI's modal.
vi.mock('./stage-modal', () => ({
  default: ({
    stage,
    onSave,
    isSaving,
  }: {
    stage: { name: string } | null
    onSave: (s: unknown) => void
    isSaving: boolean
  }) => (
    <div role="dialog" aria-busy={isSaving}>
      <button onClick={() => onSave({ ...stage, name: 'Renamed' })}>modal-save</button>
    </div>
  ),
}))
vi.mock('@/components/confirm-dialog', () => ({
  default: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
    open ? (
      <div role="alertdialog">
        <button onClick={onConfirm}>confirm-delete</button>
      </div>
    ) : null,
}))
vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    onPress,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { onPress?: () => void }) => (
    <button onClick={onPress} {...props}>
      {children}
    </button>
  ),
}))
vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/components/i18n-provider', () => ({
  useLanguage: () => 'sv',
}))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

describe('StageList', () => {
  it('shows the stage explanation and links to the glossary', () => {
    render(
      <StageList
        stages={[]}
        onChange={vi.fn().mockResolvedValue(true)}
        guideHref="/viadal/admin/events/1/dashboard"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'eventConfig.stageHelpToggle' }))

    expect(screen.getByText('eventConfig.stageHelpTitle')).toBeInTheDocument()
    expect(screen.getByText('eventConfig.stageHelpBody')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'eventConfig.stageHelpMore' })).toHaveAttribute(
      'href',
      '/viadal/admin/events/1/dashboard'
    )
  })

  // B51: the modal's Save is the commit for a stage.
  const STAGE = {
    id: 'stage-1',
    name: 'Race',
    stage_type: 'race' as const,
    race_type: 'distance' as const,
    start_time: null,
    end_time: null,
    venue: '',
    results_url: null,
    position: 0,
    distances: [],
  }
  const SETUP = { ...STAGE, id: 'stage-2', name: 'Setup', stage_type: 'non_race' as const }

  it('persists the edited stage and closes the modal once the save lands', async () => {
    const onChange = vi.fn().mockResolvedValue(true)
    render(<StageList stages={[STAGE]} onChange={onChange} guideHref="/x" />)

    fireEvent.click(screen.getByRole('button', { name: 'actions.edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'modal-save' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'stage-1', name: 'Renamed' }),
    ])
  })

  it('keeps the modal open when the save fails, so nothing typed is lost', async () => {
    const onChange = vi.fn().mockResolvedValue(false)
    render(<StageList stages={[STAGE]} onChange={onChange} guideHref="/x" />)

    fireEvent.click(screen.getByRole('button', { name: 'actions.edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'modal-save' }))

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'false'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('persists a confirmed delete and keeps the dialog open if it fails', async () => {
    const onChange = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<StageList stages={[STAGE, SETUP]} onChange={onChange} guideHref="/x" />)

    // Setup has no start time and sorts after Race by position: the 2nd row.
    fireEvent.click(screen.getAllByRole('button', { name: 'actions.delete' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'stage-1' })])
  })
})
