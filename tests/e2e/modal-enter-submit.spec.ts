import { test, expect, clickWhenInteractive } from './fixtures/auth'
import { SEED_TENANT_SLUG } from './fixtures/users'

// N89: Enter in a dialog's field runs its primary action, through a real
// <form> (src/components/ui/modal-form.tsx). jsdom does not implement implicit
// submission, so the browser half lives here; modal-form.test.tsx covers the
// wrapper's own guards.
//
// Neither test saves anything: a saved task or tenant would outlive the run.
// The task dialog proves Enter reached the save handler through its own
// validation instead — an empty deadline is reported only by a save attempt.

test.describe('N89 Enter in a dialog', () => {
  test('runs save from a field, and gives a newline in a textarea', async ({
    tenantAdminPage: page,
  }) => {
    // Tasks has no legacy redirect, so take the event's URL from the dashboard.
    await page.goto(`/${SEED_TENANT_SLUG}/admin/dashboard`)
    await page.waitForURL(/\/events\/[0-9a-f-]+\/dashboard/)
    await page.goto(page.url().replace(/\/dashboard.*$/, '/tasks'))

    const modal = page.getByRole('dialog')
    await clickWhenInteractive(page.getByRole('button', { name: '+ Add task' }).first(), modal)

    const deadlineError = modal.getByText('Deadline is required')

    // A textarea keeps Enter for itself: a newline, and no save attempt.
    const notes = modal.getByLabel('Notes')
    await notes.fill('First line')
    await notes.press('Enter')
    await notes.pressSequentially('Second line')
    await expect(notes).toHaveValue('First line\nSecond line')
    await expect(deadlineError).toHaveCount(0)

    // Enter in a single-line field is the same as clicking Save — which,
    // with no deadline, stops at validation and keeps the dialog open.
    const title = modal.getByLabel('Title')
    await title.fill('E2E Enter check')
    await title.press('Enter')
    await expect(deadlineError).toBeVisible()
    await expect(modal).toBeVisible()

    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal).not.toBeVisible()
    await expect(page.getByText('E2E Enter check')).toHaveCount(0)

    // A click on Save still works now that it submits the form rather than
    // calling its own onPress. Fresh dialog, so no error is left over.
    await clickWhenInteractive(page.getByRole('button', { name: '+ Add task' }).first(), modal)
    await expect(deadlineError).toHaveCount(0)
    await modal.getByRole('button', { name: 'Save' }).click()
    await expect(deadlineError).toBeVisible()
    await modal.getByRole('button', { name: 'Cancel' }).click()
  })

  test('does nothing while the primary button is disabled', async ({ systemAdminPage: page }) => {
    await page.goto('/admin')

    const modal = page.getByRole('dialog')
    await clickWhenInteractive(page.getByRole('button', { name: 'Create tenant' }).first(), modal)

    // Admin name left empty, so Create is disabled and Enter must not submit.
    await modal.getByLabel('Race name').fill('E2E Enter Disabled')
    const phone = modal.getByLabel('Phone number')
    await phone.fill('709900125')
    await expect(modal.getByRole('button', { name: 'Create' })).toBeDisabled()
    await phone.press('Enter')

    await expect(modal).toBeVisible()
    await expect(phone).toHaveValue('709900125')

    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('E2E Enter Disabled')).toHaveCount(0)
  })
})
