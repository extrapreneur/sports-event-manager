import { describe, it, expect } from 'vitest'
import {
  addDraft,
  dropBlankDraft,
  moveDraft,
  removeDraft,
  toDrafts,
  toItemsPayload,
  updateDraft,
} from './item-drafts'

const A = { id: 'item-a', label: 'Count bibs' }
const B = { id: 'item-b', label: 'Hand out bibs' }
const C = { id: 'item-c', label: 'Collect bibs' }

describe('toDrafts', () => {
  it('keeps each item’s id and the list order, keyed on the id', () => {
    expect(toDrafts([A, B])).toEqual([
      { key: 'item-a', id: 'item-a', label: 'Count bibs' },
      { key: 'item-b', id: 'item-b', label: 'Hand out bibs' },
    ])
  })
})

describe('addDraft', () => {
  it('appends a blank row with no id under the given key, leaving the rest alone', () => {
    const before = toDrafts([A])
    expect(addDraft(before, 'new-1')).toEqual([...before, { key: 'new-1', id: null, label: '' }])
    expect(before).toHaveLength(1)
  })
})

describe('moveDraft', () => {
  it('swaps a row with the one above or below, its id travelling with it', () => {
    const drafts = toDrafts([A, B, C])
    expect(moveDraft(drafts, 2, -1).map((d) => d.id)).toEqual(['item-a', 'item-c', 'item-b'])
    expect(moveDraft(drafts, 0, 1).map((d) => d.id)).toEqual(['item-b', 'item-a', 'item-c'])
  })

  it('leaves the list as it is when the first row moves up or the last moves down', () => {
    const drafts = toDrafts([A, B])
    expect(moveDraft(drafts, 0, -1)).toEqual(drafts)
    expect(moveDraft(drafts, 1, 1)).toEqual(drafts)
  })
})

describe('updateDraft', () => {
  it('changes only that row’s label and keeps its id', () => {
    expect(updateDraft(toDrafts([A, B]), 1, 'Hand out vests')).toEqual([
      { key: 'item-a', id: 'item-a', label: 'Count bibs' },
      { key: 'item-b', id: 'item-b', label: 'Hand out vests' },
    ])
  })
})

describe('removeDraft', () => {
  it('removes only that row', () => {
    expect(removeDraft(toDrafts([A, B, C]), 1).map((d) => d.id)).toEqual(['item-a', 'item-c'])
  })
})

describe('dropBlankDraft', () => {
  it('drops a row left blank or whitespace-only', () => {
    const drafts = updateDraft(addDraft(toDrafts([A]), 'new-1'), 1, '   ')
    expect(dropBlankDraft(drafts, 1).map((d) => d.key)).toEqual(['item-a'])
  })

  it('keeps a row with text', () => {
    const drafts = toDrafts([A, B])
    expect(dropBlankDraft(drafts, 0)).toEqual(drafts)
  })
})

describe('toItemsPayload', () => {
  it('sends ids and labels in display order, new rows with a null id, blank rows dropped', () => {
    let drafts = moveDraft(toDrafts([A, B]), 1, -1)
    drafts = addDraft(drafts, 'new-1')
    drafts = updateDraft(drafts, 2, 'Collect bibs')
    drafts = addDraft(drafts, 'new-2')
    drafts = updateDraft(drafts, 3, '  ')

    expect(toItemsPayload(drafts)).toEqual([
      { id: 'item-b', label: 'Hand out bibs' },
      { id: 'item-a', label: 'Count bibs' },
      { id: null, label: 'Collect bibs' },
    ])
  })
})
