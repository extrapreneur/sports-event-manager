'use client'

import { useOptimistic, useState, useTransition } from 'react'
import { SelectItem } from '@heroui/react'
import { Select } from '@/components/ui/form-fields'
import { useTranslation } from '@/lib/i18n/client'
import { setSelectedParticipantEvent } from '../actions'

interface Props {
  tenantSlug: string
  selectedEventId: string
  events: ReadonlyArray<{ id: string; name: string }>
}

// N85: the one place a participant entered in several events picks which one
// the participant view shows. The choice moves on the tap (optimistic); the
// action's cookie then re-renders Home and the Event info tab together.
export function ParticipantEventSelect({ tenantSlug, selectedEventId, events }: Props) {
  const { t } = useTranslation('official')
  const [pending, startTransition] = useTransition()
  const [shownId, setShownId] = useOptimistic(selectedEventId)
  const [error, setError] = useState<string | null>(null)

  return (
    <Select
      label={t('participant.home.chooseEvent')}
      selectedKeys={[shownId]}
      disallowEmptySelection
      isDisabled={pending}
      isInvalid={error !== null}
      errorMessage={error ?? undefined}
      onSelectionChange={(keys) => {
        const next = Array.from(keys)[0] as string | undefined
        if (!next || next === shownId) return
        setError(null)
        startTransition(async () => {
          setShownId(next)
          const result = await setSelectedParticipantEvent({ tenantSlug, eventId: next })
          if (result.error) setError(result.error)
        })
      }}
    >
      {events.map((event) => (
        <SelectItem key={event.id} textValue={event.name}>
          {event.name}
        </SelectItem>
      ))}
    </Select>
  )
}
