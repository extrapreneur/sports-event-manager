import { ChevronDown, ChevronLeft, ChevronRight, Printer } from 'lucide-react'
import { Dropdown, DropdownTrigger, DropdownMenu, DropdownItem } from '@heroui/react'
import { Button } from '@/components/ui/button'
import { LISTBOX_ITEM } from '@/components/ui/form-fields'
import { formatDayLabel } from '@/lib/scheduling/grid-logic'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import type { Stage } from './scheduling-types'

export function SchedulingToolbar({
  stages,
  selectedStage,
  selectedStageId,
  onSelectStage,
  availableDays,
  selectedDay,
  onSelectDay,
  dragSaving,
}: {
  stages: Stage[]
  selectedStage: Stage | undefined
  selectedStageId: string
  onSelectStage: (stageId: string) => void
  availableDays: string[]
  selectedDay: string
  onSelectDay: (day: string) => void
  dragSaving: boolean
}) {
  const { t } = useTranslation('admin')
  const language = useLanguage()
  const dayIndex = availableDays.indexOf(selectedDay)

  return (
    <div className="no-print flex items-center gap-4 mb-6">
      <h1 className="page-title">{t('scheduling.title')}</h1>

      <div className="flex-1" />

      {/* Stage + day selector — grouped together since they're one connected control */}
      <Dropdown>
        <DropdownTrigger>
          <Button
            variant="bordered"
            size="sm"
            endContent={<ChevronDown className="w-4 h-4 text-gray-400" />}
          >
            {selectedStage?.name ?? t('scheduling.selectStage')}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          selectionMode="single"
          // Shared with the Select fields so hover and the selected row
          // pick up the tenant palette instead of HeroUI's grey.
          itemClasses={{ base: LISTBOX_ITEM }}
          selectedKeys={new Set([selectedStageId])}
          onAction={(key) => onSelectStage(String(key))}
        >
          {stages.map((stage) => (
            <DropdownItem key={stage.id}>{stage.name}</DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>

      {/* Day stepper — one control, so it is drawn as one: a single bordered
          segment with the arrows inside it, rather than three boxes side by
          side. The outer border matches the bordered buttons beside it; the
          inner dividers use the lighter edge tone so the segment reads as a
          whole. */}
      {availableDays.length > 0 && (
        <div className="flex h-8 items-center overflow-hidden rounded-control border border-edge-field bg-white">
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="none"
            className="h-full"
            onPress={() => onSelectDay(availableDays[dayIndex - 1])}
            isDisabled={dayIndex <= 0}
            aria-label={t('scheduling.prevDay')}
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="flex h-full min-w-[180px] items-center justify-center border-x border-edge px-3 text-sm text-ink-soft">
            {selectedDay ? formatDayLabel(selectedDay, language) : ''}
          </span>
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="none"
            className="h-full"
            onPress={() => onSelectDay(availableDays[dayIndex + 1])}
            isDisabled={dayIndex >= availableDays.length - 1}
            aria-label={t('scheduling.nextDay')}
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      )}

      {dragSaving && (
        <span className="text-xs text-gray-400">{t('scheduling.dragPaintSaving')}</span>
      )}

      {/* Print is a utility, not a step in scheduling, so it is a quiet
          borderless button rather than a fourth outlined box in the row. */}
      <Button
        variant="light"
        size="sm"
        className="text-ink-soft"
        startContent={<Printer className="w-4 h-4" />}
        onPress={() => window.print()}
      >
        {t('scheduling.print')}
      </Button>
    </div>
  )
}
