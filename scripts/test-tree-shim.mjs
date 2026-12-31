/**
 * Regression test for `indexSubagentDescendants`.
 *
 * The first version took an array, but every call site passes the Session
 * snapshot's keyed `byId` (or an equivalent map). The mismatch threw
 * "sessions is not iterable" inside `sidebar.workspaces`, which took the whole
 * slot entry down: the sidebar silently fell back to the shipped browser and
 * none of the plugin's rows appeared. This test pins the accepted shapes so a
 * later edit cannot reintroduce the crash — a wrong shape must degrade to an
 * empty index, never to a throw.
 *
 * Run: node scripts/test-tree-shim.mjs
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Bundle the actual module in memory. A regex-translated copy silently misses
// behavior implemented in helper functions or imported store constants.
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['packages/client/ui-session-categories/src/client/tree.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  plugins: [{
    name: 'stub-client-store',
    setup(b) {
      b.onResolve({ filter: /^@deepseek-ai\/dsh-client-store$/ }, () => ({ path: 'store', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const defineStore = s => s' }))
    },
  }],
})
const {
  ARCHIVED_KEY, buildCategoryTree, deriveFlat, deriveGroups, deriveSearchResults,
  indexSubagentDescendants, runningChildren,
} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

let passed = 0
const failures = []
function check(name, body) {
  try {
    body()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

/** Build one Session summary carrying subagent children. */
function session(id, children = []) {
  return { id, subagents: children }
}

console.log('accepted shapes')
check('a keyed object (the snapshot byId) is accepted', () => {
  const byId = {
    's-1': session('s-1', [{ parentId: 's-1', running: true }]),
    's-2': session('s-2', []),
  }
  const result = indexSubagentDescendants(byId)
  assert.equal(result.get('s-1').runningCount, 1)
})
check('an array is still accepted', () => {
  const result = indexSubagentDescendants([session('s-1', [{ parentId: 's-1', running: true }, { parentId: 's-1', running: true }])])
  assert.equal(result.get('s-1').runningCount, 2)
})
check('undefined degrades to an empty index instead of throwing', () => {
  assert.equal(indexSubagentDescendants(undefined).size, 0)
})
check('an empty object is fine', () => {
  assert.equal(indexSubagentDescendants({}).size, 0)
})

console.log('\ncounting')
check('only running children are counted', () => {
  const result = indexSubagentDescendants({
    's-1': session('s-1', [
      { parentId: 's-1', running: true },
      { parentId: 's-1', running: false },
      { parentId: 's-1' },
    ]),
  })
  assert.equal(result.get('s-1').runningCount, 1)
})
check('children without a parentId are ignored', () => {
  const result = indexSubagentDescendants({
    's-1': session('s-1', [{ running: true }, { parentId: 's-1', running: true }]),
  })
  assert.equal(result.get('s-1').runningCount, 1)
})
check('children with no subagents at all are skipped', () => {
  const result = indexSubagentDescendants({ 's-1': { id: 's-1' }, 's-2': session('s-2', []) })
  assert.equal(result.size, 0)
})
check('a parent with no running children is absent, not zero', () => {
  const result = indexSubagentDescendants({ 's-1': session('s-1', [{ parentId: 's-1', running: false }]) })
  assert.equal(result.has('s-1'), false)
})
check('two parents are tallied independently', () => {
  const result = indexSubagentDescendants({
    'p-1': session('p-1', [{ parentId: 'p-1', running: true }]),
    'p-2': session('p-2', [
      { parentId: 'p-2', running: true },
      { parentId: 'p-2', running: true },
    ]),
  })
  assert.equal(result.get('p-1').runningCount, 1)
  assert.equal(result.get('p-2').runningCount, 2)
})

console.log('\nrobustness')
check('null entries in a keyed map are skipped', () => {
  const result = indexSubagentDescendants({ 's-1': undefined, 's-2': session('s-2', [{ parentId: 's-2', running: true }]) })
  assert.equal(result.get('s-2').runningCount, 1)
})
check('a null snapshot degrades to an empty index', () => {
  assert.equal(indexSubagentDescendants(null).size, 0)
})

console.log('\nDSH controller projections')
const parent = { id: 'p', displayTitle: 'Parent', running: false, blank: false, updatedAt: 1 }
const child = { id: 'c', origin: 'subagent', parentId: 'p', running: true }
const list = {
  ids: ['p'],
  byId: {
    p: parent,
    c: child,
    fork: { id: 'fork', parentId: 'p', running: true },
    idle: { ...child, id: 'idle', running: false },
  },
}
const withCatalog = subagentCatalog => ({
  ...list, projectionsBySession: { p: { values: { subagentCatalog } } },
})
check('a running fork is not a subagent and a stopped child adds nothing', () => {
  assert.deepEqual([...runningChildren(list)], [['p', { runningCount: 1 }]])
})
check('a stopped live child supersedes a stale nested tally', () => {
  const old = session('p', [{ parentId: 'p', running: true }])
  assert.equal(indexSubagentDescendants([old, { ...child, running: false }]).size, 0)
})
check('an empty catalog clears a stale byId relationship', () => {
  assert.equal(runningChildren(withCatalog([])).size, 0)
})
check('catalog membership resolves by id and counts each live local child once', () => {
  const snapshot = withCatalog([
    { id: 'c' }, { id: 'c' }, { id: 'idle' }, { id: 'fork', mode: 'external' }, { id: 'gone' },
  ])
  snapshot.byId = { ...snapshot.byId, c: { id: 'c', running: true } }
  assert.deepEqual([...runningChildren(snapshot)], [['p', { runningCount: 1 }]])
})
check('flat, grouped, categorized and search rows include children missing from ids', () => {
  const snapshot = withCatalog([{ id: 'c' }])
  const workspaces = [{ workspaceId: 'w', sessionIds: ['p'], title: 'Example' }]
  const groups = deriveGroups(snapshot, workspaces, [], { expandedGroups: ['w'] })
  const categories = buildCategoryTree({
    categories: [{ id: 'cat', title: 'Cat', parentId: null, order: 0 }],
    assignments: [{ sessionId: 'p', categoryId: 'cat' }],
  }, [parent], { expandedCategories: ['cat'], descendants: runningChildren(snapshot) })
  const search = deriveSearchResults(snapshot, workspaces, 'par', [], { items: [], hasMore: false }, 5)
  for (const rows of [deriveFlat(snapshot, []), groups[0].sessions, categories.categories[0].sessions, search.items]) {
    assert.deepEqual(rows.map(row => [row.id, row.runningSubagentCount]), [['p', 1]])
  }
})
check('a selected archived session highlights the archive, not its original workspace', () => {
  const selected = { ...list, byId: { p: { ...parent, retainedBy: { mainView: 1 } } } }
  const groups = deriveGroups(selected, [{ workspaceId: 'w', sessionIds: ['p'], title: 'Example' }], ['p'], {
    expandedGroups: ['w'], showArchiveSection: true,
  })
  assert.deepEqual(groups.filter(group => group.containsCurrent).map(group => group.key), [ARCHIVED_KEY])
})

console.log('\ncategory order')
check('the drag account retains archived, filtered and hoisted rows without displaying duplicates', () => {
  const sessions = ['first', 'pinned', 'archived', 'hidden'].map(id => ({ ...parent, id, displayTitle: id }))
  const snapshot = {
    categories: [{ id: 'cat', title: 'Cat', parentId: null, order: 0 }],
    assignments: sessions.map(item => ({ sessionId: item.id, categoryId: 'cat' })),
  }
  const stored = ['hidden', 'first', 'archived', 'pinned']
  const view = { expandedCategories: ['cat'], categoryOrder: { 'category:cat': stored } }
  const filtered = buildCategoryTree(snapshot, sessions, { ...view, query: 'first' }, ['pinned'], ['archived'])
  assert.deepEqual(filtered.categories[0].orderedSessionIds, stored)
  assert.deepEqual(filtered.categories[0].sessions.map(item => item.id), ['first'])
  assert.equal(filtered.categories[0].sessionCount, 3)
  assert.deepEqual(filtered.pinnedSessions, [])
  const restored = buildCategoryTree(snapshot, sessions, view)
  assert.deepEqual(restored.categories[0].sessions.map(item => item.id), stored)
})
check('with hoisting off, a pin leads the unclassified tail', () => {
  const rows = [parent, { ...parent, id: 'pinned' }, { ...parent, id: 'last' }]
  const result = buildCategoryTree({ categories: [], assignments: [] }, rows,
    { expandedCategories: [] }, ['pinned'], [], false)
  assert.deepEqual(result.unclassifiedSessions.map(item => item.id), ['pinned', 'p', 'last'])
  assert.deepEqual(result.pinnedSessions, [])
})

console.log('')
if (failures.length > 0) {
  for (const failure of failures) console.log(`\n${failure.name}\n${failure.error.stack}`)
  process.exit(1)
}
console.log(`${passed} passed, 0 failed`)
console.log('TREE_SHIM_OK')
