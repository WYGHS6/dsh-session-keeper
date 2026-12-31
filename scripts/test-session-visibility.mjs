/** Exercise the real list and search projections against a synthetic workspace. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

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
const { deriveFlat, deriveGroups, deriveSearchResults } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const row = (id, updatedAt, extra = {}) => ({
  id, updatedAt, displayTitle: id, origin: 'user', blank: false, running: false, cwd: '/other', ...extra,
})
const rows = [
  row('old', 1, { displayTitle: '项目记录' }),
  row('new', 2, { displayTitle: '项目计划' }),
  row('by-workspace', 3),
  row('by-content', 4),
  row('draft', 5, { blank: true, retainedBy: { mainView: 1 } }),
  row('hidden', 6, { blank: true }),
  row('old-blank', 7, { blank: true }),
  row('child', 8, { origin: 'subagent', displayTitle: '项目' }),
]
const ids = items => items.map(item => item.id)
const list = { ids: ids(rows), byId: Object.fromEntries(rows.map(item => [item.id, item])) }
const workspaces = [
  { workspaceId: 'a', title: '项目组', sessionIds: ['by-workspace'] },
  { workspaceId: 'b', title: '其他', sessionIds: list.ids.filter(id => id !== 'by-workspace') },
]
const archived = ['old', 'by-content', 'old-blank', 'child']
const pins = ['old']
const remote = {
  items: ['by-content', 'old', 'old', 'draft', 'hidden', 'old-blank', 'child', 'missing']
    .map((sessionId, rank) => ({ sessionId, snippet: '项目 ' + rank })),
  hasMore: false,
}
const search = (filter, limit = 20) =>
  deriveSearchResults(list, workspaces, ' 项目 ', archived, remote, limit, pins, filter)

for (const [filter, expected, hits] of [
  ['default', ['draft', 'by-workspace', 'new'], ['by-workspace', 'new']],
  ['show', ['old', 'draft', 'by-content', 'by-workspace', 'new'], ['by-workspace', 'new', 'old', 'by-content']],
  ['only', ['old', 'by-content'], ['old', 'by-content']],
]) {
  test(filter + ': flat and grouped views show the same eligible rows, including only the active draft', () => {
    const flat = deriveFlat(list, archived, pins, archived, filter)
    assert.deepEqual(ids(flat), expected)
    const groups = deriveGroups(list, workspaces, archived, {
      expandedGroups: ['a', 'b'], archivedFilter: filter, showArchiveSection: filter !== 'default',
    }, pins)
    assert.deepEqual(ids(groups.flatMap(group => group.sessions)).sort(), [...expected].sort())
  })
  test(filter + ': search respects the filter for titles, workspaces and remote-only matches', () => {
    const result = search(filter)
    assert.deepEqual(ids(result.items), hits)
    assert.equal(result.hasMore, false)
    for (const hit of result.items) {
      assert.equal(!!hit.archived, archived.includes(hit.id))
      assert.equal(!!hit.pinned, pins.includes(hit.id))
    }
  })
}

test('filter before limiting, preserve the first duplicate snippet, and report truncation', () => {
  const page = search('only', 1)
  assert.deepEqual(ids(page.items), ['old'])
  assert.equal(page.items[0].snippet, '项目 1')
  assert.equal(page.hasMore, true)
  assert.equal(search('only', 2).hasMore, false)
})

test('the legacy signature hides archives and a cleared query drops stale remote rows', () => {
  assert.deepEqual(ids(deriveSearchResults(list, workspaces, '项目', archived, remote, 20).items),
    ['by-workspace', 'new'])
  assert.deepEqual(deriveSearchResults(list, workspaces, ' ', archived, remote, 20, pins, 'show'),
    { items: [], hasMore: false })
})
