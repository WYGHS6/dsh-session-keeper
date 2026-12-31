import assert from 'node:assert/strict'
import { test } from 'node:test'
import { binDate, filterBinBatches } from '../packages/client/ui-session-categories/src/client/binSearch.ts'

const batches = [
  { batchId: 'Batch-New', ...binDate('2026-08-03T08:30:00'), rows: [{ sessionId: 'First' }, { sessionId: 'Both' }] },
  { batchId: 'Batch-Old', ...binDate('2026-07-07T10:05:00'), rows: [{ sessionId: 'Both' }, { sessionId: 'Last' }] },
]

test('blank filters preserve the complete snapshot and allow global actions', () => {
  const { visibleGroups, filtering, matchingIds } = filterBinBatches(batches, ' \t ')
  assert.equal(visibleGroups, batches)
  assert.equal(filtering, false)
  assert.equal(matchingIds.size, 0)
})

test('matching a session keeps all siblings but marks only the matching ID', () => {
  const { visibleGroups, matchingIds, filtering } = filterBinBatches(batches, ' firST ')
  assert.equal(filtering, true)
  assert.equal(visibleGroups.length, 1)
  assert.equal(visibleGroups[0], batches[0])
  assert.deepEqual(visibleGroups[0].rows.map(row => row.sessionId), ['First', 'Both'])
  assert.deepEqual([...matchingIds], ['First'])
})

test('repeated session IDs show every containing batch in original order', () => {
  const result = filterBinBatches(batches, 'oth')
  assert.deepEqual(result.visibleGroups, batches)
  assert.equal(result.filtering, true)
  assert.deepEqual([...result.matchingIds], ['Both'])
})

test('a batch ID can match even when none of its session IDs do', () => {
  const { visibleGroups, matchingIds } = filterBinBatches(batches, 'CH-oLD')
  assert.deepEqual(visibleGroups, [batches[1]])
  assert.equal(matchingIds.size, 0)
})

test('dates use the displayed local calendar day, not the UTC batch ID prefix', () => {
  const snapshot = [{ ...batches[0], batchId: '2026-08-02T23-30-00-000Z-unique' }]
  for (const query of ['2026-08-03', '2026/8/3', '2026.8.3', snapshot[0].displayTime, snapshot[0].batchId]) {
    assert.deepEqual(filterBinBatches(snapshot, query).visibleGroups, snapshot)
  }
  assert.deepEqual(filterBinBatches(snapshot, '2026-08-02').visibleGroups, [])
})

test('no matches keep global operations blocked and invalid timestamps never throw', () => {
  const snapshot = [{ ...batches[0], ...binDate('invalid') }]
  const result = filterBinBatches(snapshot, '[missing].*')
  assert.deepEqual(result.visibleGroups, [])
  assert.equal(result.filtering, true)
  assert.deepEqual(filterBinBatches(snapshot, 'invalid').visibleGroups, snapshot)
})
