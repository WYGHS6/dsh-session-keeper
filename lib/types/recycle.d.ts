import type { RecycleScope, StoredSessionId } from './recycle-types.ts';
export type { RecycleScope, StoredSessionId } from './recycle-types.ts';
/** One Session log relocated by a delete, and how to put it back. */
export interface RecycledSession {
    sessionId: StoredSessionId;
    /** Encoded directory name under `sessions/` that held the Session. */
    container: string;
    /** Absolute path the Session occupied before the delete. */
    origin: string;
    /** Workspace the Session belonged to, when the caller supplied one. */
    workspaceId?: string;
    /** Workspace path as recorded by the registry, for diagnostics only. */
    workspacePath?: string;
    /** Bytes reclaimed from the live tree. */
    sizeBytes: number;
}
/** One file an artifacts-scoped delete carried along with the log. */
export interface RecycledArtifact {
    /** The path as the Session's tool call recorded it. */
    displayPath: string;
    /** Absolute path the file occupied before the delete. */
    origin: string;
    /** Recycle-bin location; always `artifacts`. */
    container: 'artifacts';
    /** Bytes reclaimed from the working directory. */
    sizeBytes: number;
}
/** One batch of deletions, undoable as a unit. */
export interface RecycleBatch {
    /** Stable id; also the recycle-bin subdirectory name. */
    batchId: string;
    /** ISO timestamp of the deletion. */
    deletedAt: string;
    reason?: string;
    /** Which scope created the batch; restores replay artifacts when set. */
    scope?: RecycleScope;
    entries: RecycledSession[];
    /** Files moved alongside the logs by an artifacts-scoped delete. */
    artifactEntries?: RecycledArtifact[];
    /** Sessions archived before the delete, re-archived when the undo runs. */
    wasArchived?: StoredSessionId[];
    /** Archiving to stop activity also removes a pin. Reinstate it on undo. */
    wasPinned?: StoredSessionId[];
    /** Workspaces each moved Session was detached from, for the undo path. */
    detachedFrom?: readonly {
        sessionId: StoredSessionId;
        workspaceId: string;
    }[];
}
/** Result of the retention sweep. */
export interface SweepResult {
    removedBatches: string[];
    reclaimedBytes: number;
}
/** Failure modes a delete can report back to the caller. */
export interface RecycleFailure {
    code: string;
    sessionId?: StoredSessionId;
}
/** Outcome of moving one or more Sessions into the recycle bin. */
export type RecycleResult = {
    ok: true;
    batch: RecycleBatch;
    artifactCount: number;
    artifactBytes: number;
    releasedArchived: StoredSessionId[];
    detachedFrom: string[];
} | {
    ok: false;
    error: RecycleFailure;
};
/** Outcome of putting a batch back. */
export type RestoreResult = {
    ok: true;
    batchId: string;
    restored: StoredSessionId[];
    failed: {
        sessionId: StoredSessionId;
        reason: string;
    }[];
    reattached: StoredSessionId[];
    rearchived: StoredSessionId[];
} | {
    ok: false;
    error: {
        code: string;
    };
};
/** Outcome of erasing one named batch for good. */
export type PurgeResult = {
    ok: true;
    batchId: string;
    reclaimedBytes: number;
} | {
    ok: false;
    error: {
        code: string;
        batchId?: string;
    };
};
/** One Session currently inside the recycle bin. */
export interface TrashedSession {
    sessionId: StoredSessionId;
    batchId: string;
    deletedAt: string;
    bytes: number;
    container: string;
}
/** One message row read back from a stored transcript. */
export interface TranscriptMessage {
    role: 'user' | 'assistant' | 'tool';
    type: string;
    text: string;
    time?: number;
}
/** A stored Session's readable transcript. */
export interface TranscriptReport {
    sessionId: StoredSessionId;
    batchId?: string;
    found: boolean;
    trashed: boolean;
    total: number;
    toolCalls: number;
    messages: TranscriptMessage[];
}
/** One candidate file the scan accepted, ready to be moved. */
export interface AllowedArtifact {
    /** Path exactly as the tool call recorded it. */
    displayPath: string;
    /** Resolved absolute path. */
    path: string;
    bytes: number;
    /** The write tool that produced it. */
    ops: string;
}
/** One candidate the scan refused, and why. */
export interface RefusedArtifact {
    path: string;
    reason: string;
}
/** Everything a delete of one Session would move, computed without moving it. */
export interface DeleteScan {
    ok: true;
    sessionId: StoredSessionId;
    cwd: string | null;
    store: {
        directories: number;
        bytes: number;
    };
    artifacts: {
        allowed: AllowedArtifact[];
        refused: RefusedArtifact[];
        totalBytes: number;
    };
    warnings: string[];
}
/** Resolve the dsh home directory the way the harness does. */
export declare function resolveDshHome(): string;
/** Absolute path of the stored-session tree. */
export declare function sessionsRoot(dshHome?: string): string;
/** Absolute path of the recycle bin root. */
export declare function trashRoot(dshHome?: string): string;
/** Two windows can start deleting in the same millisecond. */
export declare function createBatchId(stamp: string): string;
/**
 * Encoded directory names under `sessions/` that actually hold this Session.
 *
 * A junction lets one Session be visible under several container spellings;
 * the caller decides which spelling to record.
 *
 * @param sessionId - the stored Session id, e.g. `session-<uuid>`.
 * @param dshHome - dsh home override, for tests.
 * @returns every container directory name holding a `sessionId` child.
 */
export declare function locateSession(sessionId: StoredSessionId, dshHome?: string): Promise<{
    container: string;
    path: string;
}[]>;
/**
 * Containers inside the recycle bin that still hold this Session.
 *
 * The bin layout repeats the live one - `<trash>/<batch>/<container>/<id>` - so
 * a legacy request looks through batches newest first. A preview made from
 * the bin is bound to the exact batch that the user selected.
 *
 * @param sessionId - the stored Session id.
 * @param dshHome - dsh home override, for tests.
 * @param batchId - optional exact batch; missing or invalid means no match.
 * @returns the first container holding it, with the batch it belongs to.
 */
export declare function locateTrashedSession(sessionId: StoredSessionId, dshHome?: string, batchId?: string): Promise<{
    batchId: string;
    container: string;
    path: string;
} | undefined>;
/** Read only the requested bin directory. Never follow a junction or leave the bin. */
export declare function readNamedBatch(batchId: string, dshHome?: string): Promise<RecycleBatch | undefined>;
/** Read every batch manifest in the recycle bin, newest first. */
export declare function listBatches(dshHome?: string): Promise<RecycleBatch[]>;
/**
 * Write one batch manifest.
 *
 * @param batchDir - directory the manifest belongs to.
 * @param batch - the batch to record.
 * @param _dshHome - retained for existing callers. The batch directory determines the volume.
 */
export declare function persistBatch(batchDir: string, batch: RecycleBatch, _dshHome?: string): Promise<void>;
/**
 * Move one Session's log into a batch directory.
 *
 * Split out of {@link recycleSessions} so the host service can archive the
 * Session in the workspace registry between the scan and the move, and can
 * still record the exact spelling the log lived under.
 *
 * @param sessionId - the stored Session id.
 * @param batchDir - the batch directory to move into.
 * @param preferences - workspace hints used to pick a container spelling.
 * @param dshHome - dsh home override, for tests.
 * @returns the manifest entry, or a failure code.
 */
export declare function moveSessionLog(sessionId: StoredSessionId, batchDir: string, preferences?: {
    workspaceId?: string;
    workspacePath?: string;
}, dshHome?: string): Promise<{
    ok: true;
    entry: RecycledSession;
} | {
    ok: false;
    error: RecycleFailure;
}>;
/**
 * Move already-classified artifacts into one batch directory.
 *
 * The stored name is the display path in base64url, so a path with separators,
 * colons, or non-ASCII characters cannot escape the batch directory or collide
 * with a sibling. A file that vanished between the scan and the move is
 * skipped rather than failing the whole delete: the log is the user's actual
 * data, the artifact list is a convenience.
 *
 * @param batchDir - the batch directory the log entries already live in.
 * @param allowed - resolved files proven to belong to the conversation.
 * @returns the artifact entries recorded in the manifest.
 */
export declare function recycleArtifacts(batchDir: string, allowed: readonly AllowedArtifact[]): Promise<RecycledArtifact[]>;
/**
 * Delete by moving into the recycle bin, recording everything needed to undo.
 *
 * Kept as the single-call convenience the workspace tests and any non-host
 * caller use; the host service drives {@link moveSessionLog} itself so it can
 * detach the Session from its Workspace in between.
 */
export declare function recycleSessions(request: {
    sessionIds: readonly StoredSessionId[];
    workspaceId?: string;
    workspacePath?: string;
    reason?: string;
    scope?: RecycleScope;
}, dshHome?: string): Promise<RecycleResult>;
/**
 * Put a named batch (or the newest one) back. Log-only batches can partially
 * succeed. Artifacts have no per-session owner in the manifest, so check the
 * entire batch first, and retain every bin copy until the logs are restored.
 */
export declare function restoreBatch(options?: {
    batchId?: string;
}, dshHome?: string): Promise<RestoreResult>;
/**
 * Drop the oldest batches once the bin exceeds its limits.
 *
 * This is one of only two paths that removes a stored log for good (the other
 * is an explicit {@link purgeBatch}), which is why the limits are explicit
 * arguments rather than constants: the caller owns the retention promise it
 * makes to the user.
 */
export declare function sweepTrash(limits?: {
    maxBatches?: number;
    maxAgeDays?: number;
}, dshHome?: string): Promise<SweepResult>;
/**
 * Erase one named batch for good.
 *
 * The id is validated before it is joined: a caller that echoes a stale row
 * gets a refusal instead of a path traversal, and a batch the bin no longer
 * holds answers with its own code rather than pretending the purge happened.
 *
 * @param batchId - the batch to erase.
 * @param dshHome - dsh home override, for tests.
 * @returns the bytes freed, or a failure code.
 */
export declare function purgeBatch(batchId: string, dshHome?: string): Promise<PurgeResult>;
/**
 * Every Session currently in the bin, newest batch first.
 *
 * @param dshHome - dsh home override, for tests.
 * @returns one row per trashed Session.
 */
export declare function listTrashedSessions(dshHome?: string): Promise<TrashedSession[]>;
/**
 * Inflate a stored log that may be spread over several zstd frames.
 *
 * The harness appends one frame per flush, so a real log is a concatenation of
 * independent frames rather than one stream. `zstdDecompressSync` reads only
 * the first, so this walks every magic number and joins the results. A frame
 * that fails to inflate is a torn tail (the write path truncates it on the
 * next append) and is dropped instead of failing the read.
 *
 * @param buffer - raw bytes of a `.jsonl.zstd` file.
 * @returns the concatenated plain text.
 */
export declare function decompressSessionLog(buffer: Buffer): string;
/**
 * Compute what deleting one Session would take, without touching the disk.
 *
 * The scan is the contract the delete honours: whatever it lists under
 * `artifacts.allowed` is exactly what an artifacts-scoped delete moves, so the
 * confirmation the user sees and the bytes that disappear cannot diverge.
 *
 * @param sessionId - the stored Session id.
 * @param dshHome - dsh home override, for tests.
 * @returns the scan, including refusals and warnings.
 */
export declare function scanSession(sessionId: StoredSessionId, dshHome?: string): Promise<DeleteScan>;
/**
 * Read one stored Session's transcript, live or trashed.
 *
 * @param sessionId - the stored Session id.
 * @param limit - newest messages to keep.
 * @param dshHome - dsh home override, for tests.
 * @param batchId - when present, read only that batch's copy, even if the session is also live.
 * @returns the readable rows plus whether the log was found and where.
 */
export declare function readTranscript(sessionId: StoredSessionId, limit?: number, dshHome?: string, batchId?: string): Promise<TranscriptReport>;
/**
 * Encode a Workspace path into the directory name the harness uses.
 *
 * Kept byte-identical to the harness's own scheme: every character outside
 * `[A-Za-z0-9]` becomes `-`, and a leading dash is added so the name can never
 * collide with a literal directory.
 *
 * @param workspacePath - absolute Workspace path.
 * @returns the encoded container name.
 */
export declare function encodeWorkspacePath(workspacePath: string): string;
/** The container name a stored Session path is nested under. */
export declare function containerOf(sessionPath: string): string;
