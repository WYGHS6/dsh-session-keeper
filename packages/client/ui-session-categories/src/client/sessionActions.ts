/**
 * DSH calls beforeOpen with the exact draft it created or reused. A newer
 * navigation can supersede the request and finish without calling beforeOpen.
 * Never infer its identity from a changing sidebar selection.
 */
export async function openCategoryDraft<Id extends string, Result>(
  open: (beforeOpen: (sessionId: Id) => void) => Promise<void>,
  assign: (sessionId: Id) => Promise<Result>,
): Promise<Result | undefined> {
  let draftId: Id | undefined
  await open(id => { draftId = id })
  if (draftId !== undefined) return assign(draftId)
}

interface FlatRow<Id extends string = string> {
  readonly id: Id
  readonly pinned?: boolean
  readonly archived?: boolean
}

/** Keep the saved order independent of which rows the current view displays. */
export function projectFlatRows<Row extends FlatRow>(
  baseRows: readonly Row[],
  fullOrder: readonly string[],
  filter: 'default' | 'show' | 'only',
): Row[] {
  const byId = new Map(baseRows.map(row => [row.id, row]))
  const pins: Row[] = []
  const rest: Row[] = []
  for (const id of fullOrder) {
    const row = byId.get(id)
    if (!row || (filter !== 'show' && (row.archived === true) !== (filter === 'only'))) continue
    if (row.pinned) pins.push(row)
    else rest.push(row)
  }
  return pins.concat(rest)
}

/**
 * Reorder just the visible slots of the source's pinned/unpinned partition.
 * Hidden sessions and the other partition retain their exact stored positions.
 * A drop across the pin boundary stops at the nearest edge of that partition.
 */
export function reorderFlatRows<Id extends string>(
  fullOrder: readonly Id[],
  visibleRows: readonly FlatRow<Id>[],
  draggedId: Id,
  overId: Id,
  half: 'before' | 'after',
): Id[] | undefined {
  if (draggedId === overId) return
  const source = visibleRows.find(row => row.id === draggedId)
  const target = visibleRows.find(row => row.id === overId)
  if (!source || !target) return
  const pinned = source.pinned === true
  const ids = visibleRows.filter(row => (row.pinned === true) === pinned).map(row => row.id)
  const slots = new Set(ids)
  const from = ids.indexOf(draggedId)
  ids.splice(from, 1)
  const to = slots.has(overId)
    ? ids.indexOf(overId) + (half === 'after' ? 1 : 0)
    : pinned ? ids.length : 0
  if (from === to) return
  ids.splice(to, 0, draggedId)
  let index = 0
  return fullOrder.map(id => slots.has(id) ? ids[index++]! : id)
}
