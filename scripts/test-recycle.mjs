/**
 * Exercises the recycle module against a synthetic dsh home.
 *
 * Every assertion here runs on fabricated Session logs in a temporary
 * directory: no real `~/.dsh/sessions` tree is read, moved, or removed. That
 * separation is the whole point of the test — the deletion path rewrites a
 * user's conversation history, so its logic has to be proven somewhere the
 * blast radius is zero.
 *
 * Run: node scripts/test-recycle.mjs
 */
import assert from 'node:assert/strict'
import fs, { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { zstdCompressSync, constants } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createBatchId,
  encodeWorkspacePath,
  listBatches,
  locateSession,
  persistBatch,
  readTranscript,
  recycleArtifacts,
  recycleSessions,
  restoreBatch,
  sweepTrash,
} from '../packages/workspace/session-categories/src/recycle.ts'

const WORKSPACE = 'E:\\AI\\DSH\\DSH-Workspace\\deepseek-harness\\default-workspace'
const CONTAINER = encodeWorkspacePath(WORKSPACE)

let passed = 0
const failures = []

/** Run one named check, recording rather than throwing so every case reports. */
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

/** Lay down one stored Session with a plausible payload. */
async function seedSession(dshHome, container, sessionId, bytes = 512) {
  const dir = join(dshHome, 'sessions', container, sessionId)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.alloc(bytes, 7))
  return dir
}

const home = await mkdtemp(join(tmpdir(), 'recycle-test-'))

await check('DSH v4 preview preserves both sides of a recycled chat and excludes the parallel stream', async () => {
  const sessionId = 'session-2ba0ffeb-3d95-4940-82a2-cad967f95cf4'
  const dir = await seedSession(home, CONTAINER, sessionId)
  const frame = rows => zstdCompressSync(rows.map(row => JSON.stringify(row)).join('\n') + '\n',
    { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  const reply = { role: 'assistant', content: [{ type: 'text', text: '蓝莓雨伞' }] }
  const data = Buffer.concat([
    frame([{ type: 'session', version: 4, id: sessionId }]),
    frame([{ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '测试问题' }] } },
      { type: 'assistant/message', data: { turn: 1, step: 1, message: reply, stream: [{ text: 'not visible' }] } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '旧版回复' }] } }]),
  ])
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), data)
  const removed = await recycleSessions({ sessionIds: [sessionId] }, home)
  assert.ok(removed.ok)
  const preview = await readTranscript(sessionId, 200, home)
  assert.equal(preview.trashed, true)
  assert.equal(Object.hasOwn(preview, 'batchId'), false, 'legacy request keeps the original shape')
  assert.deepEqual(preview.messages.map(m => [m.role, m.text]), [
    ['user', '测试问题'], ['assistant', '蓝莓雨伞'], ['assistant', '旧版回复'],
  ])
  await restoreBatch({ batchId: removed.batch.batchId }, home)
  await rm(dir, { recursive: true, force: true })
})

console.log(`synthetic dsh home: ${home}`)
console.log(`workspace container: ${CONTAINER}\n`)

console.log('encoding')
await check('workspace path encodes the way the harness names containers', () => {
  assert.equal(CONTAINER, '--E-AI-DSH-DSH-Workspace-deepseek-harness-default-workspace--')
})
await check('a space becomes ~0020', () => {
  assert.equal(encodeWorkspacePath('C:\\Users\\ASUS 98\\.dsh\\x'), '--C-Users-ASUS~002098-.dsh-x--')
})

console.log('\nlocation')
const S1 = 'session-11111111-1111-1111-1111-111111111111'
const S2 = 'session-22222222-2222-2222-2222-222222222222'
await seedSession(home, CONTAINER, S1, 1024)
await seedSession(home, CONTAINER, S2, 2048)

await check('locates a session inside its container', async () => {
  const hits = await locateSession(S1, home)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].container, CONTAINER)
})
await check('a missing session yields no hits rather than throwing', async () => {
  assert.deepEqual(await locateSession('session-deadbeef', home), [])
})
await check('the same session resolves under a second container spelling', async () => {
  const other = '--E-AI-DSH-DSH-Data-.dsh-x--'
  await seedSession(home, other, 'session-33333333-3333-3333-3333-333333333333')
  const hits = await locateSession('session-33333333-3333-3333-3333-333333333333', home)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].container, other)
})

console.log('\ndelete')
await check('deletes in the same millisecond have distinct batch ids', () => {
  const stamp = new Date().toISOString()
  assert.notEqual(createBatchId(stamp), createBatchId(stamp))
})
let firstBatch
await check('deleting moves the log out of the live tree', async () => {
  const result = await recycleSessions({ sessionIds: [S1], workspaceId: 'ws-1', workspacePath: WORKSPACE }, home)
  assert.equal(result.ok, true)
  firstBatch = result.batch
  assert.equal(await stat(join(home, 'sessions', CONTAINER, S1)).then(() => true).catch(() => false), false)
})
await check('the manifest records origin and byte size', async () => {
  const entry = firstBatch.entries[0]
  assert.equal(entry.sessionId, S1)
  assert.equal(entry.container, CONTAINER)
  assert.equal(entry.origin, join(home, 'sessions', CONTAINER, S1))
  assert.equal(entry.sizeBytes, 1024)
  assert.equal(entry.workspaceId, 'ws-1')
})
await check('the payload survives inside the bin', async () => {
  const kept = join(home, 'trash', firstBatch.batchId, CONTAINER, S1, 'session.v4.jsonl.zstd')
  assert.equal((await stat(kept)).size, 1024)
})
await check('a second delete produces a separate batch', async () => {
  const result = await recycleSessions({ sessionIds: [S2] }, home)
  assert.equal(result.ok, true)
  assert.notEqual(result.batch.batchId, firstBatch.batchId)
  assert.equal((await listBatches(home)).length, 2)
})
await check('deleting an unknown session reports failure instead of pretending', async () => {
  const result = await recycleSessions({ sessionIds: ['session-nope'] }, home)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'session-log-not-found')
})

console.log('\nundo')
await check('undo restores the most recent batch to its exact origin', async () => {
  const result = await restoreBatch({}, home)
  assert.equal(result.ok, true)
  assert.deepEqual(result.restored, [S2])
  assert.deepEqual(result.failed, [])
  assert.equal((await stat(join(home, 'sessions', CONTAINER, S2))).isDirectory(), true)
})
await check('unless told otherwise undo leaves older batches alone', async () => {
  const batches = await listBatches(home)
  assert.equal(batches.length, 1)
  assert.equal(batches[0].batchId, firstBatch.batchId)
})
await check('undo by explicit batch id restores the older one too', async () => {
  const result = await restoreBatch({ batchId: firstBatch.batchId }, home)
  assert.equal(result.ok, true)
  assert.deepEqual(result.restored, [S1])
  assert.equal((await stat(join(home, 'sessions', CONTAINER, S1))).isDirectory(), true)
})
await check('the bin is empty once everything is restored', async () => {
  assert.deepEqual(await listBatches(home), [])
})
await check('undo with nothing to undo reports no-batch', async () => {
  const result = await restoreBatch({}, home)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'no-batch')
})

console.log('\nundo conflicts')
await check('an occupied origin is reported, not overwritten', async () => {
  const S3 = 'session-44444444-4444-4444-4444-444444444444'
  await seedSession(home, CONTAINER, S3, 64)
  const deleted = await recycleSessions({ sessionIds: [S3] }, home)
  assert.equal(deleted.ok, true)
  // A fresh session claims the same path before the undo runs.
  await seedSession(home, CONTAINER, S3, 64)
  const result = await restoreBatch({}, home)
  assert.equal(result.ok, true)
  assert.deepEqual(result.restored, [])
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].reason, 'origin-occupied')
  // The batch survives so the user can retry after clearing the conflict.
  assert.equal((await listBatches(home)).length, 1)
  await rm(join(home, 'sessions', CONTAINER, S3), { recursive: true, force: true })
  await restoreBatch({}, home)
  assert.deepEqual(await listBatches(home), [])
})

await check('record-only batches still restore all non-conflicting sessions', async () => {
  const base = join(home, 'record-only')
  const occupied = await seedSession(base, CONTAINER, S1)
  await seedSession(base, CONTAINER, S2)
  const result = await recycleSessions({ sessionIds: [S1, S2] }, base)
  await seedSession(base, CONTAINER, S1, 16)
  const undone = await restoreBatch({ batchId: result.batch.batchId }, base)
  assert.deepEqual(undone.restored, [S2])
  assert.deepEqual(undone.failed, [{ sessionId: S1, reason: 'origin-occupied' }])
  assert.deepEqual((await listBatches(base))[0].entries.map(row => row.sessionId), [S1])
  assert.equal((await stat(join(occupied, 'session.v4.jsonl.zstd'))).size, 16)
})

/** Use the same log + artifact manifest produced by the Host. */
async function seedArtifacts(name) {
  const base = join(home, name)
  const log = await seedSession(base, CONTAINER, S1)
  const { batch } = await recycleSessions({ sessionIds: [S1], scope: 'artifacts' }, base)
  const dir = join(base, 'trash', batch.batchId)
  const files = ['first.txt', 'second.txt'].map(displayPath => ({
    displayPath, path: join(base, displayPath), bytes: 3, ops: 'write',
  }))
  for (const file of files) await writeFile(file.path, 'old')
  batch.artifactEntries = await recycleArtifacts(dir, files)
  assert.equal(batch.artifactEntries.length, 2)
  await persistBatch(dir, batch, base)
  const undo = () => restoreBatch({ batchId: batch.batchId }, base)
  const stored = join(dir, 'artifacts', Buffer.from('second.txt').toString('base64url'))
  return { base, log, undo, stored, first: files[0].path, second: files[1].path }
}

await check('an occupied artifact keeps the original log and all attachments retryable', async () => {
  const { base, log, undo, stored, first, second } = await seedArtifacts('artifact-conflict')
  await writeFile(second, 'new')
  const blocked = await undo()
  assert.deepEqual(blocked.failed, [{ sessionId: S1, reason: 'artifact-origin-occupied' }])
  assert.deepEqual(blocked.restored, [])
  assert.equal(await readFile(second, 'utf8'), 'new')
  assert.equal(await readFile(stored, 'utf8'), 'old')
  assert.equal((await listBatches(base))[0].artifactEntries.length, 2)
  await assert.rejects(stat(log), { code: 'ENOENT' })
  await assert.rejects(stat(first), { code: 'ENOENT' })
  await rename(second, second + '.new')
  assert.deepEqual((await undo()).restored, [S1])
  assert.equal(await readFile(second, 'utf8'), 'old')
  assert.equal(await readFile(first, 'utf8'), 'old')
  assert.deepEqual(await listBatches(base), [])
})

await check('a log conflict leaves all artifacts in the bin', async () => {
  const { base, log, undo, first, second } = await seedArtifacts('log-conflict')
  await seedSession(base, CONTAINER, S1, 16)
  assert.deepEqual((await undo()).failed, [{ sessionId: S1, reason: 'origin-occupied' }])
  await assert.rejects(stat(first), { code: 'ENOENT' })
  await assert.rejects(stat(second), { code: 'ENOENT' })
  await rename(log, log + '.new')
  assert.deepEqual((await undo()).restored, [S1])
  assert.equal(await readFile(first, 'utf8'), 'old')
})

await check('a file created during restore survives and retry skips completed files', async () => {
  const { base, undo, first, second, stored } = await seedArtifacts('late-conflict')
  const copy = fs.copyFile
  const race = mock.method(fs, 'copyFile', async (source, dest, flags) => {
    if (dest === second) await writeFile(dest, 'new')
    return copy(source, dest, flags)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual((await undo()).failed, [{ sessionId: S1, reason: 'artifact-origin-occupied' }])
  } finally {
    race.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(first, 'utf8'), 'old')
  assert.equal(await readFile(second, 'utf8'), 'new')
  assert.equal(await readFile(stored, 'utf8'), 'old')
  assert.deepEqual((await listBatches(base))[0].artifactEntries.map(file => file.origin), [second])
  await writeFile(first, 'edited after the partial restore')
  await rename(second, second + '.new')
  assert.deepEqual((await undo()).restored, [S1])
  assert.equal(await readFile(first, 'utf8'), 'edited after the partial restore')
  assert.equal(await readFile(second, 'utf8'), 'old')
  assert.deepEqual(await listBatches(base), [])
})

console.log('\nretention')
await check('a batch older than the age limit is swept', async () => {
  const S4 = 'session-55555555-5555-5555-5555-555555555555'
  await seedSession(home, CONTAINER, S4, 4096)
  const deleted = await recycleSessions({ sessionIds: [S4] }, home)
  assert.equal(deleted.ok, true)
  const swept = await sweepTrash({ maxAgeDays: 0 }, home)
  assert.equal(swept.removedBatches.length, 1)
  // The reclaim figure covers the whole batch directory, so it includes the
  // manifest alongside the relocated log rather than the log alone.
  assert.ok(
    swept.reclaimedBytes >= 4096,
    `expected at least the 4096-byte log, got ${swept.reclaimedBytes}`,
  )
  assert.deepEqual(await listBatches(home), [])
})
await check('the batch-count limit keeps only the newest', async () => {
  for (let index = 0; index < 3; index += 1) {
    const id = `session-6666666${index}-6666-6666-6666-66666666666${index}`
    await seedSession(home, CONTAINER, id, 32)
    await recycleSessions({ sessionIds: [id] }, home)
  }
  const before = (await listBatches(home)).length
  assert.equal(before, 3)
  const swept = await sweepTrash({ maxBatches: 1, maxAgeDays: 3650 }, home)
  assert.equal(swept.removedBatches.length, 2)
  assert.equal((await listBatches(home)).length, 1)
})

console.log('\nrobustness')
await check('a failed manifest rewrite leaves the old batch readable and retryable', async () => {
  const base = join(home, 'failed-write')
  await seedSession(base, CONTAINER, S1)
  const { batch } = await recycleSessions({ sessionIds: [S1] }, base)
  const dir = join(base, 'trash', batch.batchId)
  const original = await readFile(join(dir, 'manifest.json'), 'utf8')
  const changed = { ...batch, wasPinned: [S1] }
  const write = fs.writeFile
  const failure = mock.method(fs, 'writeFile', async (file, data, options) => {
    await write(file, data.slice(0, 10), options)
    throw Object.assign(new Error('simulated short write'), { code: 'ENOSPC' })
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(persistBatch(dir, changed, base), { code: 'ENOSPC' })
  } finally {
    failure.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(join(dir, 'manifest.json'), 'utf8'), original)
  assert.equal((await readdir(dir)).some(name => name.endsWith('.tmp')), false)
  assert.deepEqual(await listBatches(base), [batch])
  await persistBatch(dir, changed, base)
  assert.deepEqual(await listBatches(base), [changed])
})
await check('wrong-folder and malformed JSON objects cannot hide or impersonate a valid batch', async () => {
  const base = join(home, 'mixed-batches')
  await seedSession(base, CONTAINER, S1)
  const { batch } = await recycleSessions({ sessionIds: [S1] }, base)
  for (const [name, data] of Object.entries({
    wrong: batch,
    empty: null,
    nodate: { ...batch, batchId: 'nodate', deletedAt: null },
    badentry: { ...batch, batchId: 'badentry', entries: [null] },
    missing: { ...batch, batchId: 'missing', entries: [{}] },
    badartifacts: { ...batch, batchId: 'badartifacts', artifactEntries: [{}] },
  })) {
    const dir = join(base, 'trash', name)
    await mkdir(dir)
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(data))
  }
  assert.deepEqual(await listBatches(base), [batch])
  assert.deepEqual((await restoreBatch({}, base)).restored, [S1])
  assert.deepEqual(await listBatches(base), [])
})
await check('a corrupt manifest does not hide readable batches', async () => {
  const dir = join(home, 'trash', 'broken-batch')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'manifest.json'), '{ this is not json', 'utf8')
  const batches = await listBatches(home)
  assert.equal(batches.length, 1, 'the one good batch must still be reported')
})
await check('older batch preview never falls through to a newer or live copy of the same id', async () => {
  const isolated = join(home, 'repeated-id')
  const writeCopy = async text => {
    const dir = join(isolated, 'sessions', CONTAINER, S1)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl'), JSON.stringify({
      type: 'user/message', data: { content: [{ type: 'text', text }] },
    }) + '\n')
  }
  await writeCopy('first version')
  const first = await recycleSessions({ sessionIds: [S1] }, isolated)
  await writeCopy('second version')
  const second = await recycleSessions({ sessionIds: [S1] }, isolated)
  await writeCopy('live version')
  const preview = batchId => readTranscript(S1, 200, isolated, batchId)
  const original = await preview(first.batch.batchId)
  assert.equal(original.batchId, first.batch.batchId)
  assert.equal(original.messages[0].text, 'first version')
  assert.equal((await preview(second.batch.batchId)).messages[0].text, 'second version')
  assert.equal((await preview()).messages[0].text, 'live version')
  for (const missing of ['', 'missing-batch', '../' + first.batch.batchId]) {
    const report = await preview(missing)
    assert.equal(report.found, false)
    assert.deepEqual(report.messages, [])
  }
  const absent = await readTranscript(S2, 200, isolated, first.batch.batchId)
  assert.equal(absent.found, false)
  assert.equal(Object.hasOwn(absent, 'batchId'), false)
})
await check('a missing or unreadable log never looks like a successfully opened blank chat', async () => {
  const base = join(home, 'missing-preview')
  await seedSession(base, CONTAINER, S1)
  const { batch } = await recycleSessions({ sessionIds: [S1] }, base)
  const dir = join(base, 'trash', batch.batchId, CONTAINER, S1)
  const preview = () => readTranscript(S1, 200, base, batch.batchId)
  await rename(join(dir, 'session.v4.jsonl.zstd'), join(dir, 'missing.log'))
  assert.equal((await preview()).found, false)
  // A directory with the expected name makes readFile fail even as admin.
  await mkdir(join(dir, 'session.v4.jsonl'))
  assert.equal((await preview()).found, false)
})
await check('plain JSONL distinguishes empty, metadata only, malformed, and legacy conversation records', async () => {
  const base = join(home, 'plain-preview')
  const dir = join(base, 'sessions', CONTAINER, S1)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'session.jsonl')
  const preview = async text => {
    await writeFile(file, text)
    return readTranscript(S1, 200, base)
  }
  for (const text of ['', '  \r\n', JSON.stringify({ type: 'session', version: 3 })]) {
    const report = await preview(text)
    assert.equal(report.found, true)
    assert.deepEqual(report.messages, [])
  }
  assert.equal((await preview('null\n{broken')).found, false)
  const report = await preview('null\n' + JSON.stringify({ type: 'assistant/message', data: { content: 'old reply' } }))
  assert.equal(report.messages[0].text, 'old reply')
})
await check('damaged zstd frames do not masquerade as empty or discard surviving messages', async () => {
  const base = join(home, 'damaged-preview')
  await seedSession(base, CONTAINER, S1)
  const { batch } = await recycleSessions({ sessionIds: [S1] }, base)
  const file = join(base, 'trash', batch.batchId, CONTAINER, S1, 'session.v4.jsonl.zstd')
  const preview = async bytes => {
    await writeFile(file, bytes)
    return readTranscript(S1, 200, base, batch.batchId)
  }
  const blank = await preview(zstdCompressSync(''))
  assert.equal(blank.found, true)
  assert.equal(blank.batchId, batch.batchId)
  assert.deepEqual(blank.messages, [])
  const torn = zstdCompressSync('incomplete').subarray(0, -3)
  const metadata = zstdCompressSync(JSON.stringify({ type: 'session' }) + '\n')
  for (const bytes of [Buffer.from('not a zstd frame'), torn, Buffer.concat([metadata, torn])]) {
    const report = await preview(bytes)
    assert.equal(report.found, false)
    assert.equal(Object.hasOwn(report, 'batchId'), false)
  }
  const valid = zstdCompressSync(JSON.stringify({ type: 'user/message', data: { content: 'recoverable' } }) + '\n')
  const partial = await preview(Buffer.concat([valid, torn]))
  assert.equal(partial.found, true)
  assert.equal(partial.batchId, batch.batchId)
  assert.equal(partial.messages[0].text, 'recoverable')
})
await check('bounded previews preserve chronological order and count older messages and tools', async () => {
  const isolated = join(home, 'bounded-preview')
  const dir = join(isolated, 'sessions', CONTAINER, S1)
  await mkdir(dir, { recursive: true })
  const rows = ['', '{bad json', JSON.stringify({ type: 'tool/call' })]
  for (let index = 0; index < 1001; index++) {
    rows.push(JSON.stringify({
      type: index % 2 === 0 ? 'user/message' : 'assistant/message',
      data: { content: [{ type: 'text', text: String(index) }] }, time: index,
    }))
    if (index === 999) rows.push('', JSON.stringify({ type: 'tool/call' }), 'broken')
  }
  // Deliberately omit the final newline, as in a log still being appended.
  await writeFile(join(dir, 'session.v4.jsonl'), rows.join('\r\n'))
  const result = await recycleSessions({ sessionIds: [S1] }, isolated)
  assert.equal(result.ok, true)
  const preview = limit => readTranscript(S1, limit, isolated, result.batch.batchId)
  const tail = await preview(3)
  assert.equal(tail.trashed, true)
  assert.equal(tail.total, 1001)
  assert.equal(tail.toolCalls, 2)
  assert.deepEqual(tail.messages.map(row => [row.role, row.text, row.time]), [
    ['user', '998', 998], ['assistant', '999', 999], ['user', '1000', 1000],
  ])
  const all = await preview(0)
  assert.equal(all.messages.length, 1001)
  assert.equal(all.messages[0].text, '0')
  assert.deepEqual(all.messages.slice(-3), tail.messages)
  assert.deepEqual((await preview(1.5)).messages, tail.messages.slice(-1))
})
await check('a missing sessions root is handled without throwing', async () => {
  const bare = await mkdtemp(join(tmpdir(), 'recycle-bare-'))
  assert.deepEqual(await locateSession(S1, bare), [])
  assert.deepEqual(await listBatches(bare), [])
  await rm(bare, { recursive: true, force: true })
})

await rm(home, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(`\n${failure.name}\n${failure.error.stack}`)
  process.exit(1)
}
console.log('RECYCLE_TEST_DONE')
