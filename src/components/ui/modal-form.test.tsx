import { describe, it, expect, vi } from 'vitest'
import { createPortal } from 'react-dom'
import { render, screen, fireEvent } from '@testing-library/react'
import { ModalForm } from './modal-form'

// jsdom does not implement implicit submission (Enter in a field submitting
// its form), so these tests drive the submit event directly and cover the
// wrapper's own logic. The browser behaviour — Enter submits, Enter in a
// textarea does not — is covered by tests/e2e/modal-enter-submit.spec.ts.

function renderForm(props: { onSubmit: () => void; isDisabled?: boolean }) {
  render(
    <ModalForm {...props}>
      <input aria-label="Name" />
      <textarea aria-label="Note" />
      <button type="button">Cancel</button>
      <button type="submit">Save</button>
    </ModalForm>
  )
  return screen.getByRole('button', { name: 'Save' }).closest('form')!
}

describe('ModalForm', () => {
  it('runs the primary action when the form is submitted', () => {
    const onSubmit = vi.fn()
    const form = renderForm({ onSubmit })
    fireEvent.submit(form)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('does nothing while disabled, as the disabled button would', () => {
    const onSubmit = vi.fn()
    const form = renderForm({ onSubmit, isDisabled: true })
    fireEvent.submit(form)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('never submits from the cancel button', () => {
    const onSubmit = vi.fn()
    renderForm({ onSubmit })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('stops the page from navigating and keeps the submit out of outer forms', () => {
    const outer = vi.fn()
    const onSubmit = vi.fn()
    render(
      // HeroUI portals the modal out of the page's DOM, but React events
      // still bubble through the portal to the page's own form.
      <form onSubmit={outer}>
        {createPortal(
          <ModalForm onSubmit={onSubmit}>
            <button type="submit">Save</button>
          </ModalForm>,
          document.body
        )}
      </form>
    )
    const inner = screen.getByRole('button', { name: 'Save' }).closest('form')!
    const event = new Event('submit', { bubbles: true, cancelable: true })
    inner.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })
})
