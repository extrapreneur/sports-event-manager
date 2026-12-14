/**
 * Most check-off items one task holds. Not a product limit (the DB has none):
 * a guard-rail so one runaway task cannot blow up the page. Reads cap at it
 * and writes refuse past it, so a save can never delete items the page did
 * not show. One row past it is read so checkReadCeiling can tell a full list
 * from a truncated one.
 */
export const TASK_ITEM_CEILING = 100

/** One row of the task dialog's check-off item editor (N86). */
export interface ItemDraft {
  /** Local React key: a new row has no id, and a moved row can't key on its index. */
  key: string
  /** Null for a row added in this edit; an existing item keeps its id, and so its tick. */
  id: string | null
  label: string
}

export function toDrafts(items: { id: string; label: string }[]): ItemDraft[] {
  return items.map((item) => ({ key: item.id, id: item.id, label: item.label }))
}

export function addDraft(drafts: ItemDraft[], key: string): ItemDraft[] {
  return [...drafts, { key, id: null, label: '' }]
}

export function moveDraft(drafts: ItemDraft[], index: number, delta: -1 | 1): ItemDraft[] {
  const target = index + delta
  if (target < 0 || target >= drafts.length) return drafts
  const next = [...drafts]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

export function updateDraft(drafts: ItemDraft[], index: number, label: string): ItemDraft[] {
  return drafts.map((draft, i) => (i === index ? { ...draft, label } : draft))
}

export function removeDraft(drafts: ItemDraft[], index: number): ItemDraft[] {
  return drafts.filter((_, i) => i !== index)
}

/** Blur on a row: drop it only if nothing was typed, so Enter-then-leave leaves no blank. */
export function dropBlankDraft(drafts: ItemDraft[], index: number): ItemDraft[] {
  return drafts[index]?.label.trim() === '' ? removeDraft(drafts, index) : drafts
}

/** What saveTask sends: ids and labels in display order, blank rows dropped. */
export function toItemsPayload(drafts: ItemDraft[]): { id: string | null; label: string }[] {
  return drafts.filter((draft) => draft.label.trim() !== '').map(({ id, label }) => ({ id, label }))
}
