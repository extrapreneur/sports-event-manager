'use client'

import { useState } from 'react'
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  SelectItem,
} from '@heroui/react'
import { Button } from '@/components/ui/button'
import { ModalForm } from '@/components/ui/modal-form'
import { SystemButton } from '../../_components/system-button'
import { Input, Select, LISTBOX_ITEM } from '@/components/ui/form-fields'
import ConfirmDialog from '@/components/confirm-dialog'
import { toastError } from '@/lib/toast'
import { useTranslation } from '@/lib/i18n/client'
import {
  isValidPhoneForCountry,
  DEFAULT_PHONE_COUNTRY,
  PHONE_COUNTRIES,
  formatPhoneForDisplay,
} from '@/lib/phone'
import { grantSystemAdmin, revokeSystemAdmin, updateOwnSystemAdminName } from '../../actions'
import type { SystemAdmin } from '@/lib/auth/system-admins'

interface Props {
  admins: SystemAdmin[]
  // The signed-in admin, whose own row gets no remove button — the action
  // refuses self-removal too.
  currentUserId: string
  // Formatted server-side, as on SYS-02 (B7).
  formattedDates: Record<string, string>
}

// Deliberately the same shape as SYS-02's TenantAdminsSection, so the two
// admin lists read as one pattern. What differs: no tier cap, and the
// signed-in admin cannot remove themselves.
export function SystemAdminsSection({ admins, currentUserId, formattedDates }: Props) {
  const { t } = useTranslation('admin')
  const [addOpen, setAddOpen] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [phoneCountry, setPhoneCountry] = useState(DEFAULT_PHONE_COUNTRY)
  const [pending, setPending] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<SystemAdmin | null>(null)
  const [removePending, setRemovePending] = useState(false)
  // Own-name edit. Seeded from the stored name when the dialog opens, so an
  // unnamed admin starts from an empty field rather than the placeholder text.
  const [editingName, setEditingName] = useState<string | null>(null)
  const [renamePending, setRenamePending] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

  const phoneIsValid = phone.trim() !== '' && isValidPhoneForCountry(phone, phoneCountry)
  const canSubmit = name.trim() !== '' && phoneIsValid
  // The RPC refuses this too; disabling explains it before the click.
  const isLastAdmin = admins.length <= 1

  async function handleAdd() {
    if (!canSubmit || pending) return
    setPending(true)
    setAddError(null)
    const result = await grantSystemAdmin(name.trim(), phone.trim(), phoneCountry)
    if (result.error) {
      setAddError(result.error)
      toastError(result.error)
    } else {
      setName('')
      setPhone('')
      setPhoneCountry(DEFAULT_PHONE_COUNTRY)
      setAddOpen(false)
    }
    setPending(false)
  }

  async function handleRemove() {
    if (!removing || removePending) return
    setRemovePending(true)
    const result = await revokeSystemAdmin(removing.userId)
    if (result.error) toastError(result.error)
    setRemovePending(false)
    setRemoving(null)
  }

  async function handleRename() {
    if (editingName === null || editingName.trim() === '' || renamePending) return
    setRenamePending(true)
    setRenameError(null)
    const result = await updateOwnSystemAdminName(editingName.trim())
    if (result.error) {
      setRenameError(result.error)
      toastError(result.error)
    } else {
      setEditingName(null)
    }
    setRenamePending(false)
  }

  function closeRename() {
    if (renamePending) return
    setEditingName(null)
    setRenameError(null)
  }

  function closeAdd() {
    if (pending) return
    setAddOpen(false)
    setName('')
    setPhone('')
    setPhoneCountry(DEFAULT_PHONE_COUNTRY)
    setAddError(null)
  }

  return (
    <div className="p-6">
      {/* No section heading: the page's h1 already says "System admins", and
          this card is the page's only content. */}
      <p className="mb-4 text-sm text-ink-label">{t('systemAdmin.systemAdminsHint')}</p>

      <ul className="divide-y divide-edge-soft">
        {admins.map((admin) => {
          const isSelf = admin.userId === currentUserId
          // Why removing is unavailable, if it is. Self first: for the last admin
          // that is also the signed-in one, "you cannot remove yourself" is
          // the reason that applies regardless of the count.
          const disabledReason = isSelf
            ? t('systemAdmin.cannotRemoveSelfHint')
            : isLastAdmin
              ? t('systemAdmin.lastSystemAdminHint')
              : undefined

          return (
            <li key={admin.userId} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ink">
                  <span className="truncate">
                    {admin.name ?? (
                      <span className="font-normal italic text-ink-label">
                        {t('systemAdmin.adminUnknownName')}
                      </span>
                    )}
                  </span>
                  {isSelf && (
                    <span className="shrink-0 rounded-full bg-status-neutral-bg px-2 py-0.5 text-xs font-semibold text-ink-soft">
                      {t('systemAdmin.systemAdminYou')}
                    </span>
                  )}
                </p>
                <p className="mt-0.5 truncate text-xs text-ink-label">
                  {/* Compared raw, formatted for display: a name that is
                      just the stored number would otherwise repeat it. */}
                  {admin.phone && admin.phone !== admin.name
                    ? `${formatPhoneForDisplay(admin.phone)} · `
                    : ''}
                  {t('systemAdmin.adminAddedOn', { date: formattedDates[admin.userId] ?? '' })}
                </p>
              </div>
              {/* Behind a ⋯ rather than two bordered buttons: on a phone the
                  buttons squeezed the name and number down to "Frid…", and
                  they are rare actions next to the list itself. The reason
                  Remove is unavailable shows as the item's description — the
                  old `title` tooltip never appears on a touch screen. */}
              {/* The popover sizes to its content, so the one-line reason
                  under Remove would stretch it past the screen edge on a
                  phone. Cap the width and let the reason wrap instead. */}
              <Dropdown
                placement="bottom-end"
                classNames={{ content: 'max-w-[min(16rem,calc(100vw-2rem))]' }}
              >
                <DropdownTrigger>
                  <Button
                    isIconOnly
                    variant="light"
                    size="sm"
                    className="shrink-0"
                    aria-label={t('systemAdmin.actionsFor', {
                      name: admin.name ?? formatPhoneForDisplay(admin.phone ?? ''),
                    })}
                  >
                    <MoreHorizontal className="size-5 text-ink-soft" aria-hidden="true" />
                  </Button>
                </DropdownTrigger>
                <DropdownMenu
                  aria-label={t('systemAdmin.actionsFor', {
                    name: admin.name ?? formatPhoneForDisplay(admin.phone ?? ''),
                  })}
                  itemClasses={{
                    base: `${LISTBOX_ITEM} items-start`,
                    description: 'mt-0.5 whitespace-normal leading-snug',
                  }}
                  disabledKeys={disabledReason !== undefined ? ['remove'] : []}
                  onAction={(key) => {
                    if (key === 'edit') setEditingName(admin.name ?? '')
                    else if (key === 'remove') setRemoving(admin)
                  }}
                >
                  {[
                    ...(isSelf
                      ? [
                          <DropdownItem
                            key="edit"
                            startContent={
                              <Pencil className="size-4" strokeWidth={1.75} aria-hidden="true" />
                            }
                          >
                            {t('systemAdmin.editOwnName')}
                          </DropdownItem>,
                        ]
                      : []),
                    <DropdownItem
                      key="remove"
                      // The repo's `destructive` token, as on SYS-02.
                      className="text-destructive"
                      color="danger"
                      description={disabledReason}
                      startContent={
                        <Trash2 className="mt-0.5 size-4" strokeWidth={1.75} aria-hidden="true" />
                      }
                    >
                      {t('systemAdmin.removeAdmin')}
                    </DropdownItem>,
                  ]}
                </DropdownMenu>
              </Dropdown>
            </li>
          )
        })}
      </ul>

      <div className="mt-4 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
        <SystemButton onPress={() => setAddOpen(true)} className="w-full sm:w-auto">
          {t('systemAdmin.addSystemAdmin')}
        </SystemButton>
      </div>

      <Modal isOpen={addOpen} onOpenChange={closeAdd} size="lg">
        <ModalContent>
          <ModalForm onSubmit={handleAdd} isDisabled={!canSubmit || pending}>
            <ModalHeader>{t('systemAdmin.addSystemAdmin')}</ModalHeader>
            <ModalBody>
              <Input
                label={t('systemAdmin.addAdminName')}
                value={name}
                onValueChange={(value) => {
                  setName(value)
                  setAddError(null)
                }}
                placeholder={t('systemAdmin.addAdminNamePlaceholder')}
                autoFocus
              />
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select
                  label={t('systemAdmin.addAdminCountry')}
                  className="w-full sm:w-52 sm:shrink-0"
                  selectedKeys={[phoneCountry]}
                  onSelectionChange={(keys) => {
                    const next = Array.from(keys)[0] as string
                    setPhoneCountry(next as typeof phoneCountry)
                    setAddError(null)
                  }}
                >
                  {PHONE_COUNTRIES.map((c) => (
                    <SelectItem key={c.code} textValue={c.label}>
                      {c.label}
                    </SelectItem>
                  ))}
                </Select>
                <Input
                  label={t('systemAdmin.addAdminPhone')}
                  className="flex-1"
                  type="tel"
                  value={phone}
                  onValueChange={(value) => {
                    setPhone(value)
                    setAddError(null)
                  }}
                />
              </div>
              <p className="text-sm text-ink-label">{t('systemAdmin.addSystemAdminHint')}</p>
              {addError && <p className="text-sm text-destructive">{addError}</p>}
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={closeAdd} isDisabled={pending}>
                {t('systemAdmin.cancel')}
              </Button>
              <SystemButton type="submit" isDisabled={!canSubmit} isLoading={pending}>
                {t('systemAdmin.addSystemAdmin')}
              </SystemButton>
            </ModalFooter>
          </ModalForm>
        </ModalContent>
      </Modal>

      <Modal isOpen={editingName !== null} onOpenChange={closeRename} size="lg">
        <ModalContent>
          <ModalForm
            onSubmit={handleRename}
            isDisabled={(editingName ?? '').trim() === '' || renamePending}
          >
            <ModalHeader>{t('systemAdmin.editOwnNameTitle')}</ModalHeader>
            <ModalBody>
              <Input
                label={t('systemAdmin.addAdminName')}
                value={editingName ?? ''}
                onValueChange={(value) => {
                  setEditingName(value)
                  setRenameError(null)
                }}
                placeholder={t('systemAdmin.addAdminNamePlaceholder')}
                autoFocus
              />
              <p className="text-sm text-ink-label">{t('systemAdmin.editOwnNameHint')}</p>
              {renameError && <p className="text-sm text-destructive">{renameError}</p>}
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={closeRename} isDisabled={renamePending}>
                {t('systemAdmin.cancel')}
              </Button>
              <SystemButton
                type="submit"
                isDisabled={(editingName ?? '').trim() === ''}
                isLoading={renamePending}
              >
                {t('systemAdmin.save')}
              </SystemButton>
            </ModalFooter>
          </ModalForm>
        </ModalContent>
      </Modal>

      <ConfirmDialog
        open={removing !== null}
        onCancel={() => setRemoving(null)}
        onConfirm={handleRemove}
        title={t('systemAdmin.removeSystemAdminConfirmTitle')}
        body={
          removing?.name || removing?.phone
            ? t('systemAdmin.removeSystemAdminConfirmBody', {
                name: removing.name ?? formatPhoneForDisplay(removing.phone!),
              })
            : t('systemAdmin.removeSystemAdminConfirmBodyUnnamed')
        }
        confirmLabel={t('systemAdmin.removeAdmin')}
        cancelLabel={t('systemAdmin.cancel')}
        destructive
      />
    </div>
  )
}
