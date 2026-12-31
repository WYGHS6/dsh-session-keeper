/**
 * Drives the *built* Host module's recycle methods against a synthetic dsh home.
 *
 * The unit tests in `test-recycle.mjs` prove the recycle layer. This harness
 * proves the layer above it: that the Host module — the file the harness will
 * actually load — exposes `deleteSessions`, `undoDeleteSessions`,
 * `listRecycledSessions`, and `sweepRecycledSessions`, and that calling them
 * moves and restores a log end to end.
 *
 * Use the local build by default. Pass an explicit entry point to check an
 * installed copy when the runtime peer dependencies are only available there.
 *
 * The service is instantiated with a registry stub. DSH keeps the archive and
 * pin sets on that registry and session membership on each workspace entity.
 *
 * DSH_HOME is redirected to a temporary directory for the whole run, so no
 * real Session log is ever in scope.
 *
 * Run: node scripts/test-host-service.mjs [path-to-installed-index.js]
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const target = process.argv[2] ?? fileURLToPath(new URL('../lib/index.js', import.meta.url))
if (!existsSync(target)) {
  console.error(`FAIL  no Host module at ${target}\n      build the plugin first or pass its Host entry path`)
  process.exit(1)
}

const home = await mkdtemp(join(tmpdir(), 'host-service-'))
process.env.DSH_HOME = home

const CONTAINER = '--E-AI-DSH-DSH-Workspace-deepseek-harness-default-workspace--'
const SESSION = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

let passed = 0
const failures = []
async function check(name, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

console.log(`synthetic dsh home: ${home}`)

let ServiceClass
try {
  const loaded = await import(pathToFileURL(target).href)
  ServiceClass = loaded.SessionCategoriesService
} catch (error) {
  // The Host face resolves dsh packages through the profile; make a resolution
  // failure explicit rather than reporting every later check as broken.
  console.error(`FAIL  could not import ${target}: ${error.message}`)
  process.exit(1)
}

await check('the built module exports the service class', () => {
  assert.equal(typeof ServiceClass, 'function', 'SessionCategoriesService must be exported')
})

// Resolve the same error class as the Host even when checking an installed copy.
const workspaceModule = createRequire(pathToFileURL(target)).resolve('@deepseek-ai/dsh-workspace')
const { WorkspaceUnknownSessionError } = await import(pathToFileURL(workspaceModule).href)
const workspaces = new Map()
const ctx = {
  reflect: {
    provide: () => {},
    set: () => {},
    get: () => undefined,
  },
  workspaceRegistry: {
    get: id => workspaces.get(id),
    list: () => [...workspaces.values()],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    async archiveSession(id, options) {
      if (workspaces.size === 0) throw new WorkspaceUnknownSessionError(id, 'archive')
      if (!this.archivedSessionIds.includes(id)) this.archivedSessionIds.push(id)
      this.pinnedSessionIds = this.pinnedSessionIds.filter(value => value !== id)
    },
    async unarchiveSession(id) {
      this.archivedSessionIds = this.archivedSessionIds.filter(value => value !== id)
    },
    async pinSession(id) {
      assert.ok(!this.archivedSessionIds.includes(id))
      if (!this.pinnedSessionIds.includes(id)) this.pinnedSessionIds.unshift(id)
    },
  },
  logger: { warn: () => {} },
  effect: () => () => {},
  on: () => {},
}
const service = new ServiceClass(ctx)
// Cordis stores the context on the instance during `super()`; when the reflect
// stub is inert the property can be missing, and the recycle methods need it.
if (service.ctx === undefined) service.ctx = ctx

await check('every recycle method is exposed on the instance', () => {
  for (const method of ['deleteSessions', 'undoDeleteSessions', 'listRecycledSessions', 'sweepRecycledSessions']) {
    assert.equal(typeof service[method], 'function', `${method} must be callable`)
  }
})

console.log('\nseeding a session log')
await mkdir(join(home, 'sessions', CONTAINER, SESSION), { recursive: true })
await writeFile(join(home, 'sessions', CONTAINER, SESSION, 'session.v4.jsonl.zstd'), Buffer.alloc(2048, 3))

let batchId
await check('a loose log missing from the registry can still enter the recycle bin', async () => {
  const result = await service.deleteSessions({ sessionIds: [SESSION], reason: 'host-service-test' })
  assert.equal(result.ok, true, `expected success, got ${JSON.stringify(result.error ?? {})}`)
  batchId = result.value.batchId
  assert.equal(result.value.bytes, 2048)
  assert.deepEqual(result.value.sessionIds, [SESSION])
  const gone = await stat(join(home, 'sessions', CONTAINER, SESSION)).then(() => true).catch(() => false)
  assert.equal(gone, false, 'the live path must be empty after a delete')
})

await check('listRecycledSessions reports the batch', async () => {
  const result = await service.listRecycledSessions()
  assert.equal(result.ok, true)
  assert.equal(result.value.batches.length, 1)
  assert.equal(result.value.batches[0].batchId, batchId)
  assert.deepEqual(result.value.batches[0].sessionIds, [SESSION])
  assert.equal(result.value.batches[0].bytes, 2048)
})

await check('undoDeleteSessions restores the log to its origin', async () => {
  const result = await service.undoDeleteSessions({})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.restored, [SESSION])
  assert.deepEqual(result.value.failed, [])
  const back = await stat(join(home, 'sessions', CONTAINER, SESSION, 'session.v4.jsonl.zstd'))
  assert.equal(back.size, 2048, 'the payload must survive the round trip')
})

await check('the bin is empty after the undo', async () => {
  const result = await service.listRecycledSessions()
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.batches, [])
})

await check('undo with nothing pending reports no-batch rather than throwing', async () => {
  const result = await service.undoDeleteSessions({})
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'no-batch')
})

await check('deleting an unknown session reports the Host code', async () => {
  const result = await service.deleteSessions({ sessionIds: ['session-not-here'] })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'session-log-not-found')
  assert.equal(result.error.sessionId, 'session-not-here')
})

const SECOND = 'session-11111111-bbbb-cccc-dddd-eeeeeeeeeeee'
const pathOf = id => join(home, 'sessions', CONTAINER, id)
const workspaceId = 'synthetic-workspace'
const registry = ctx.workspaceRegistry
// Match the DSH entity: attachment is workspace-local, archive and pin are global.
const workspace = {
  id: workspaceId,
  sessionIds: [SESSION, SECOND],
  async detachSession(id) { this.sessionIds = this.sessionIds.filter(value => value !== id) },
  async attachSession(id) { this.sessionIds.push(id) },
}
workspaces.set(workspaceId, workspace)

await check('a missing member leaves the whole selection and registry untouched', async () => {
  const result = await service.deleteSessions({ sessionIds: [SESSION, SECOND], workspaceId })
  assert.deepEqual(result, { ok: false, error: { code: 'session-log-not-found', sessionId: SECOND } })
  assert.deepEqual(workspace.sessionIds, [SESSION, SECOND])
  assert.deepEqual(registry.archivedSessionIds, [])
  assert.ok(existsSync(pathOf(SESSION)))
  assert.deepEqual((await service.listRecycledSessions()).value.batches, [])
})

await check('a log disappearing after preflight leaves earlier moves undoable', async () => {
  await mkdir(pathOf(SECOND), { recursive: true })
  const displaced = join(home, 'displaced')
  const archive = registry.archiveSession
  registry.archiveSession = async function (id) {
    await archive.call(this, id)
    if (id === SECOND) await rename(pathOf(SECOND), displaced)
  }
  let result
  try {
    result = await service.deleteSessions({ sessionIds: [SESSION, SECOND], workspaceId })
  } finally {
    registry.archiveSession = archive
    if (existsSync(displaced)) await rename(displaced, pathOf(SECOND))
  }
  assert.deepEqual(result, { ok: false, error: { code: 'session-log-not-found', sessionId: SECOND } })
  assert.deepEqual(workspace.sessionIds, [SECOND])
  assert.deepEqual(registry.archivedSessionIds, [])
  const batches = (await service.listRecycledSessions()).value.batches
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].sessionIds, [SESSION])
  const undo = await service.undoDeleteSessions({ batchId: batches[0].batchId })
  assert.deepEqual(undo.value.restored, [SESSION])
  assert.deepEqual(undo.value.reattached, [SESSION])
  assert.deepEqual(registry.archivedSessionIds, [])
  assert.ok(existsSync(pathOf(SESSION)))
})

await check('duplicate selections move a log only once and preserve a prior archive', async () => {
  await registry.archiveSession(SESSION)
  const removed = await service.deleteSessions({ sessionIds: [SESSION, SESSION], workspaceId })
  assert.deepEqual(removed.value.sessionIds, [SESSION])
  assert.deepEqual(removed.value.releasedArchived, [SESSION])
  assert.deepEqual(registry.archivedSessionIds, [])
  const undo = await service.undoDeleteSessions({ batchId: removed.value.batchId })
  assert.deepEqual(undo.value.restored, [SESSION])
  assert.deepEqual(undo.value.rearchived, [SESSION])
  assert.deepEqual(registry.archivedSessionIds, [SESSION])
  await registry.unarchiveSession(SESSION)
})

await check('a UI delete without workspaceId finds the owner and restores the pin', async () => {
  await registry.pinSession(SESSION)
  const removed = await service.deleteSessions({ sessionIds: [SESSION] })
  assert.deepEqual(removed.value.detachedFrom, [workspaceId])
  assert.ok(!workspace.sessionIds.includes(SESSION))
  assert.deepEqual(registry.pinnedSessionIds, [])
  assert.deepEqual(registry.archivedSessionIds, [])
  const undo = await service.undoDeleteSessions({ batchId: removed.value.batchId })
  assert.deepEqual(undo.value.reattached, [SESSION])
  assert.ok(workspace.sessionIds.includes(SESSION))
  assert.deepEqual(registry.pinnedSessionIds, [SESSION])
})

await check('failed archive prevents the move and rolls back a lost pin', async () => {
  const archive = registry.archiveSession
  registry.archiveSession = async function (id, options) {
    assert.equal(options.stopActivity, true)
    await archive.call(this, id, options)
    throw new Error('synthetic stop error')
  }
  let result
  try {
    result = await service.deleteSessions({ sessionIds: [SESSION] })
  } finally {
    registry.archiveSession = archive
  }
  assert.deepEqual(result, { ok: false, error: { code: 'archive-failed', sessionId: SESSION } })
  assert.ok(existsSync(pathOf(SESSION)))
  assert.ok(workspace.sessionIds.includes(SESSION))
  assert.deepEqual(registry.archivedSessionIds, [])
  assert.deepEqual(registry.pinnedSessionIds, [SESSION])
  assert.deepEqual((await service.listRecycledSessions()).value.batches, [])
})

await check('a failed reattach does not skip the next log or either pin', async () => {
  await registry.pinSession(SECOND)
  const removed = await service.deleteSessions({ sessionIds: [SESSION, SECOND] })
  assert.deepEqual(registry.pinnedSessionIds, [])
  const attach = workspace.attachSession
  workspace.attachSession = async function (id) {
    if (id === SESSION) throw new Error('synthetic unavailable cwd')
    await attach.call(this, id)
  }
  let undo
  try {
    undo = await service.undoDeleteSessions({ batchId: removed.value.batchId })
  } finally {
    workspace.attachSession = attach
  }
  assert.deepEqual(undo.value.restored, [SESSION, SECOND])
  assert.deepEqual(undo.value.reattached, [SECOND])
  assert.deepEqual(registry.pinnedSessionIds, [SECOND, SESSION])
  await workspace.attachSession(SESSION)
  registry.pinnedSessionIds = []
})

await check('two deletes in the same millisecond remain independently undoable', async () => {
  const original = Date.prototype.toISOString
  const stamp = new Date().toISOString()
  let first, second
  try {
    Date.prototype.toISOString = () => stamp
    first = await service.deleteSessions({ sessionIds: [SESSION] })
    second = await service.deleteSessions({ sessionIds: [SECOND] })
  } finally {
    Date.prototype.toISOString = original
  }
  assert.equal(first.value.deletedAt, second.value.deletedAt)
  assert.notEqual(first.value.batchId, second.value.batchId)
  assert.equal((await service.listRecycledSessions()).value.batches.length, 2)
  const undo = await service.undoDeleteSessions({ batchId: first.value.batchId })
  assert.deepEqual(undo.value.restored, [SESSION])
  assert.equal(existsSync(pathOf(SECOND)), false)
  const stale = await service.undoDeleteSessions({ batchId: first.value.batchId })
  assert.deepEqual(stale, { ok: false, error: { code: 'no-batch' } })
  assert.deepEqual((await service.undoDeleteSessions()).value.restored, [SECOND])
})

await check('sweepRecycledSessions reports the exact batch removed by retention', async () => {
  const deleted = await service.deleteSessions({ sessionIds: [SESSION] })
  const swept = await service.sweepRecycledSessions({ maxBatches: 0 })
  assert.equal(swept.ok, true)
  assert.deepEqual(swept.value.removedBatches, [deleted.value.batchId])
  assert.ok(swept.value.reclaimedBytes >= 2048, `expected >=2048 reclaimed, saw ${swept.value.reclaimedBytes}`)
  const left = await readdir(join(home, 'trash')).catch(() => [])
  assert.deepEqual(left, [], 'the bin directory must be empty after a full sweep')
})

await rm(home, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(`\n${failure.name}\n${failure.error.stack}`)
  process.exit(1)
}
console.log('HOST_SERVICE_TEST_DONE')
