'use client'

import { useState } from 'react'
import { parseDate, type CalendarDate } from '@internationalized/date'
import { setTenantSmsPeriodStart } from '../../actions'
import { DatePicker } from '@/components/ui/form-fields'
import { SystemButton } from '../../_components/system-button'
import { toastError, toastSuccess } from '@/lib/toast'
import { useTranslation } from '@/lib/i18n/client'

/**
 * N88: when the tenant's SMS subscription year starts, on the system-admin
 * tenant page.
 *
 * Sits under the usage figures it moves. The allowance itself follows the
 * tier and has no field anywhere (the N24 rule); only the start date is per
 * tenant, so it can be lined up with an agreement.
 *
 * No future dates: period.ts would then count from the anniversary before
 * the date, i.e. usage from before it. The action refuses one as well; the
 * picker's maxValue only saves a round trip.
 */

interface Props {
  tenantId: string
  /** tenants.sms_period_start, `YYYY-MM-DD`. */
  smsPeriodStart: string
}

/** Today in UTC, the zone the period boundaries are computed in. */
function todayUtc(): CalendarDate {
  return parseDate(new Date().toISOString().slice(0, 10))
}

export function TenantSmsPeriodForm({ tenantId, smsPeriodStart }: Props) {
  const { t } = useTranslation('admin')
  const [saved, setSaved] = useState(smsPeriodStart)
  const [value, setValue] = useState<CalendarDate | null>(parseDate(smsPeriodStart))
  const [pending, setPending] = useState(false)

  const max = todayUtc()
  const valid = value !== null && value.compare(max) <= 0
  const dirty = value !== null && value.toString() !== saved

  async function handleSave() {
    if (!valid || !dirty || pending) return
    setPending(true)
    const next = value.toString()
    const result = await setTenantSmsPeriodStart(tenantId, next)
    if (result.error) {
      toastError(result.error)
    } else {
      setSaved(next)
      toastSuccess(t('systemAdmin.smsPeriodSaved'))
    }
    setPending(false)
  }

  return (
    <div className="px-6 pb-6">
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-start">
        <DatePicker
          label={t('systemAdmin.smsPeriodStartLabel')}
          className="w-full sm:max-w-xs"
          value={value}
          maxValue={max}
          onChange={(next) => setValue(next as CalendarDate | null)}
          isInvalid={value !== null && !valid}
          errorMessage={t('systemAdmin.smsPeriodStartInvalid')}
        />
        <SystemButton
          onPress={handleSave}
          isDisabled={!valid || !dirty}
          isLoading={pending}
          className="w-full sm:mt-2 sm:w-auto"
        >
          {t('systemAdmin.smsPeriodSave')}
        </SystemButton>
      </div>
      <p className="mt-3 text-sm text-ink-label">{t('systemAdmin.smsPeriodStartHint')}</p>
    </div>
  )
}
