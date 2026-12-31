/** Cache the displayed time and its calendar day when the bin snapshot changes. */
export function binDate(deletedAt: string) {
  const date = new Date(deletedAt)
  if (!Number.isFinite(date.getTime())) return { displayTime: deletedAt, localDay: '' }
  const pad = (value: number) => String(value).padStart(2, '0')
  const localDay = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return { displayTime: date.toLocaleString(), localDay }
}

interface SearchableBatch {
  batchId: string
  displayTime: string
  localDay: string
  rows: readonly { sessionId: string }[]
}

/** Filtering is a view only. Keep every member of a visible batch, in the original order. */
export function filterBinBatches<T extends SearchableBatch>(groups: readonly T[], query: string) {
  const term = query.trim().toLowerCase()
  const matchingIds = new Set<string>()
  if (!term) return { visibleGroups: groups, matchingIds, filtering: false }

  // Batch IDs start with a UTC timestamp. A calendar date should match the day
  // shown to the user, even when the UTC prefix is one day earlier or later.
  const date = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(term)
  const day = date && `${date[1]}-${date[2]!.padStart(2, '0')}-${date[3]!.padStart(2, '0')}`
  const visibleGroups = groups.filter(group => {
    let matched = day !== null
      ? group.localDay === day
      : group.batchId.toLowerCase().includes(term) || group.displayTime.toLowerCase().includes(term)
        || group.localDay.includes(term)
    for (const row of group.rows) {
      if (!row.sessionId.toLowerCase().includes(term)) continue
      matchingIds.add(row.sessionId)
      matched = true
    }
    return matched
  })
  return { visibleGroups, matchingIds, filtering: true }
}
