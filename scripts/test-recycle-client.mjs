/** Drive the shipped slot adapters through a simulated DSH gateway, without a user profile. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
let entry
let mounted
vm.runInNewContext(bundle, { window: { addEventListener() {}, __ModuleLoader__: { load(value) { entry = value } } }, console })
const plugin = entry.factory(name => {
  if (name === '@deepseek-ai/dsh-client-store') return { defineStore: spec => spec }
  if (['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'].includes(name)) return {}
  throw new Error('Unexpected external: ' + name)
})
const slots = new Map()
const requests = []
const ok = value => ({ ok: true, value: { ok: true, value } })
const remote = {
  undoDeleteSessions: async request => {
    requests.push(request)
    if (request.batchId === 'stale') return { ok: true, value: { ok: false, error: { code: 'no-batch' } } }
    if (request.batchId === 'conflict') return ok({ restored: [], failed: [{ sessionId: 'old', reason: 'artifact-origin-occupied' }] })
    return ok({ restored: [request.batchId ?? 'latest'], failed: [] })
  },
  listTrashedSessions: async () => ({ ok: false }),
  readTranscript: async () => { throw new Error('offline') },
}
await plugin.apply({
  effect() {}, on() {}, remote: { async $mount(manifest) { mounted = manifest } }, get: () => remote,
  uiWorkspace: {
    async openWorkspace(workspaceId, beforeOpen) {
      if (workspaceId !== 'superseded') beforeOpen('draft-in-' + workspaceId)
    },
  },
  sessions: { search: async query => {
    if (query === 'opt-out') return { ok: false, error: { message: 'session search failed: session search is disabled: openAt "never"' } }
    if (query === 'offline') return { ok: false, error: { message: 'offline' } }
    return { ok: true, value: query === 'legacy' ? [] : { items: [], hasMore: true } }
  } }, slots: {
    inject: (_, register) => register(),
    register: spec => slots.set(spec.name, spec.inject()),
  },
})

for (const name of ['sidebar.workspaces', 'settings.plugins.tab', 'sidebar.footer.action']) {
  test(name + ': restore exactly the selected batch and surface stale/partial results', async () => {
    const actions = slots.get(name)
    const restored = await actions.undoDeleteSession('older')
    assert.deepEqual([...restored.restored], ['older'])
    assert.equal(requests.at(-1).batchId, 'older')
    const conflict = await actions.undoDeleteSession('conflict')
    assert.equal(conflict.failed[0].reason, 'artifact-origin-occupied')
    await assert.rejects(actions.undoDeleteSession('stale'), /no-batch/)
    assert.equal(requests.at(-1).batchId, 'stale')
    assert.equal((await actions.undoDeleteSession()).restored[0], 'latest')
  })
}

test('a disconnected bin and transcript are not presented as empty', async () => {
  const settings = slots.get('settings.plugins.tab')
  await assert.rejects(settings.listTrashedSessions())
  await assert.rejects(settings.readTranscript('missing'))
  remote.listTrashedSessions = async () => ok({ sessions: [] })
  assert.equal((await settings.listTrashedSessions()).length, 0)
})

test('shipped codec and both bin entry points keep the exact transcript batch', async () => {
  const schema = mounted.descriptors.find(d => d.method === 'readTranscript').parameters[0].codec.create()
  const seen = []
  remote.readTranscript = async request => {
    seen.push(schema.parse(request))
    return ok({
      found: true, sessionId: request.sessionId, trashed: request.batchId !== 'live',
      ...(request.batchId === 'old-host' ? {} : { batchId: request.batchId === 'stale' ? 'other' : request.batchId }),
      messages: [{ role: 'user', type: 'user/message', text: 'preview' }],
    })
  }
  for (const name of ['settings.plugins.tab', 'sidebar.footer.action']) {
    const { readTranscript } = slots.get(name)
    assert.equal((await readTranscript('x', 'target'))[0].text, 'preview')
    assert.equal(seen.at(-1).batchId, 'target')
    await assert.rejects(readTranscript('x', 'stale'), /transcript-unavailable/)
    assert.equal(seen.at(-1).batchId, 'stale')
    await assert.rejects(readTranscript('x', 'live'), /transcript-unavailable/)
    await assert.rejects(readTranscript('x', 'old-host'), /transcript-unavailable/)
  }
  assert.equal(seen.length, 8)
})

test('shipped category action assigns only the draft identified by its own open request', async () => {
  const { startCategorySession } = slots.get('sidebar.workspaces')
  const assignments = []
  remote.get = async () => ok({ revision: 3, categories: [], assignments: [] })
  remote.moveSessions = async request => {
    assignments.push(request)
    return ok({ revision: 4, categories: [], assignments: [] })
  }
  assert.equal(await startCategorySession('superseded', 'cat-a'), undefined)
  assert.equal((await startCategorySession('workspace', 'cat-b')).ok, true)
  assert.equal(assignments.length, 1)
  assert.deepEqual([...assignments[0].sessionIds], ['draft-in-workspace'])
  assert.equal(assignments[0].categoryId, 'cat-b')
  assert.equal(assignments[0].expectedRevision, 3)
})

test('drafts in two workspaces refresh only the stale projection before writing', async () => {
  const { ensureCategories, startCategorySession, hooks } = slots.get('sidebar.workspaces')
  const reads = []
  const writes = []
  let revision = 20
  remote.get = async ({ workspaceId }) => {
    reads.push(workspaceId)
    return ok({ revision, categories: [], assignments: [] })
  }
  remote.moveSessions = async request => {
    writes.push([request.categoryId, request.expectedRevision])
    if (request.expectedRevision !== revision) {
      return { ok: true, value: { ok: false, error: { code: 'revision-conflict', revision } } }
    }
    return ok({ revision: ++revision, categories: [], assignments: [] })
  }
  await Promise.all([ensureCategories('left'), ensureCategories('right')])
  assert.ok((await startCategorySession('left', 'cat-left')).ok)
  assert.equal(hooks.categories.getSnapshot().snapshots.right.revision, 20)
  assert.ok((await startCategorySession('right', 'cat-right')).ok)
  assert.deepEqual(reads, ['left', 'right', 'right'])
  assert.deepEqual(writes, [['cat-left', 20], ['cat-right', 21]])
})

test('a changed subtree requires fresh confirmation, and a real write conflict is never retried', async () => {
  const { ensureCategories, deleteCategory, hooks } = slots.get('sidebar.workspaces')
  const category = { id: 'remove-me', workspaceId: 'guarded', parentId: null, order: 0, title: 'Group' }
  let revision = 30
  let writes = 0
  remote.get = async ({ workspaceId }) => ok({
    revision, categories: workspaceId === 'guarded' ? [category] : [],
    assignments: workspaceId === 'guarded' && revision > 30 ? [{ sessionId: 'added', categoryId: category.id }] : [],
  })
  remote.deleteCategory = async () => {
    writes++
    return { ok: true, value: { ok: false, error: { code: 'revision-conflict', revision: ++revision } } }
  }
  await ensureCategories('guarded')
  revision++
  await ensureCategories('other')
  assert.equal((await deleteCategory(category.id, 'first')).error.code, 'revision-conflict')
  assert.equal(writes, 0)
  assert.equal(hooks.categories.getSnapshot().snapshots.guarded.assignments.length, 1)
  assert.equal((await deleteCategory(category.id, 'confirmed-again')).error.code, 'revision-conflict')
  assert.equal(writes, 1)
  assert.equal(hooks.categories.getSnapshot().snapshots.guarded.revision, 32)
})

test('a late read cannot roll back a newer committed assignment', async () => {
  const { ensureCategories, startCategorySession, hooks } = slots.get('sidebar.workspaces')
  const initial = { revision: 40, categories: [], assignments: [] }
  remote.get = async () => ok(initial)
  await ensureCategories('slow')
  const old = Promise.withResolvers()
  remote.get = () => old.promise
  const pending = hooks.categories.refresh('slow')
  remote.moveSessions = async () => ok({
    ...initial, revision: 41, assignments: [{ sessionId: 'draft-in-slow', categoryId: 'new' }],
  })
  assert.ok((await startCategorySession('slow', 'new')).ok)
  old.resolve(ok(initial))
  await pending
  const snapshot = hooks.categories.getSnapshot().snapshots.slow
  assert.equal(snapshot.revision, 41)
  assert.equal(snapshot.assignments[0].categoryId, 'new')
})

test('sidebar accepts both legacy arrays and paged search results', async () => {
  const { searchSessions } = slots.get('sidebar.workspaces')
  assert.equal((await searchSessions('legacy')).items.length, 0)
  assert.equal((await searchSessions('paged')).hasMore, true)
})

test('intentional opt-out is distinct from an unreachable search service', async () => {
  const { searchSessions } = slots.get('sidebar.workspaces')
  assert.equal((await searchSessions('opt-out')).metadataOnly, true)
  await assert.rejects(searchSessions('offline'), /offline/)
})
