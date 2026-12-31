import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openCategoryDraft, projectFlatRows, reorderFlatRows } from '../packages/client/ui-session-categories/src/client/sessionActions.ts'

test('category creation waits for successful open, even when the old session is still selected', async () => {
  const assignments = []
  const { promise, resolve } = Promise.withResolvers()
  const pending = openCategoryDraft(async beforeOpen => {
    await promise
    beforeOpen('new-draft')
    assert.deepEqual(assignments, [])
  }, async id => { assignments.push(id); return { ok: true } })
  assert.deepEqual(assignments, [])
  resolve()
  assert.deepEqual(await pending, { ok: true })
  assert.deepEqual(assignments, ['new-draft'])
})

test('overlapping category requests ignore superseded navigation and accept a reused blank draft', async () => {
  const assignments = []
  const { promise, resolve } = Promise.withResolvers()
  const first = openCategoryDraft(() => promise, async id => assignments.push(['first', id]))
  await openCategoryDraft(async beforeOpen => beforeOpen('existing-blank'),
    async id => assignments.push(['second', id]))
  resolve()
  assert.equal(await first, undefined)
  assert.deepEqual(assignments, [['second', 'existing-blank']])
})

test('a rejected open never moves a session, and assignment errors reach the caller', async () => {
  await assert.rejects(openCategoryDraft(async beforeOpen => {
    beforeOpen('draft')
    throw new Error('cannot open')
  }, async () => assert.fail('unexpected move')), /cannot open/)
  const failure = { ok: false, error: { code: 'revision-conflict' } }
  assert.equal(await openCategoryDraft(async beforeOpen => beforeOpen('draft'), async () => failure), failure)
})

const base = [
  { id: 'p', pinned: true }, { id: 'q', pinned: true },
  { id: 'a' }, { id: 'b' }, { id: 'c' },
  { id: 'x', archived: true }, { id: 'y', archived: true },
]
const order = Object.freeze(['c', 'y', 'q', 'a', 'x', 'b', 'p'])
const visible = (filter, ids = order) => projectFlatRows(base, ids, filter)
const ids = rows => rows.map(row => row.id)

test('switching archive filters preserves the complete order, with pins always leading', () => {
  assert.deepEqual(ids(visible('default')), ['q', 'p', 'c', 'a', 'b'])
  assert.deepEqual(ids(visible('only')), ['y', 'x'])
  assert.deepEqual(ids(visible('show')), ['q', 'p', 'c', 'y', 'a', 'x', 'b'])
  const unpinned = base.map(row => ({ ...row, pinned: false }))
  assert.deepEqual(ids(projectFlatRows(unpinned, order, 'show')), order)
})

test('dragging a visible row retains hidden and pinned slots, even at the end', () => {
  const moved = reorderFlatRows(order, visible('default'), 'c', 'b', 'after')
  assert.deepEqual(moved, ['a', 'y', 'q', 'b', 'x', 'c', 'p'])
  assert.deepEqual(ids(visible('only', moved)), ['y', 'x'])
  assert.deepEqual(ids(visible('default', moved)), ['q', 'p', 'a', 'b', 'c'])
})

test('archive-only drag and pinned drag change only their own slots', () => {
  assert.deepEqual(reorderFlatRows(order, visible('only'), 'x', 'y', 'before'), ['c', 'x', 'q', 'a', 'y', 'b', 'p'])
  assert.deepEqual(reorderFlatRows(order, visible('default'), 'q', 'p', 'after'), ['c', 'y', 'p', 'a', 'x', 'b', 'q'])
})

test('cross-boundary drags clamp to the edge, stale and no-op drops are ignored', () => {
  const rows = visible('default')
  assert.deepEqual(reorderFlatRows(order, rows, 'b', 'q', 'before'), ['b', 'y', 'q', 'c', 'x', 'a', 'p'])
  assert.deepEqual(reorderFlatRows(order, rows, 'q', 'b', 'after'), ['c', 'y', 'p', 'a', 'x', 'b', 'q'])
  for (const [source, target] of [['c', 'a'], ['c', 'c'], ['gone', 'a'], ['b', 'x']]) {
    assert.equal(reorderFlatRows(order, rows, source, target, 'before'), undefined)
  }
})
