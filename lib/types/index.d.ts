import { Context, Service } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { SessionCategory, SessionCategoryAssignment, SessionCategoryCreateRequest, SessionCategoryDocument, SessionCategoryGetRequest, SessionCategoryGetResult, SessionCategoryId, SessionCategoryMutationResult, SessionCategoryMoveRequest, SessionCategoryMoveSessionsRequest, SessionCategoryRenameRequest, SessionCategoryReorderRequest, SessionCategoryAssignRequest, SessionCategoryDeleteRequest } from './types.ts';
import type { RecycleReply, SessionRecycleDeleteRequest, SessionRecycleDeleteResult, SessionRecycleListResult, SessionRecyclePurgeRequest, SessionRecyclePurgeResult, SessionRecycleScanRequest, SessionRecycleScanResult, SessionRecycleSweepRequest, SessionRecycleSweepResult, SessionRecycleTranscriptRequest, SessionRecycleTranscriptResult, SessionRecycleTrashedResult, SessionRecycleUndoRequest, SessionRecycleUndoResult } from './recycle-types.ts';
export type * from './recycle-types.ts';
export type * from './types.ts';
export { sessionCategoriesDomainSpec } from './spec.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        sessionCategories: SessionCategoriesService;
    }
}
/** Immutable Workspace-projected category state. */
export interface SessionCategorySnapshot {
    readonly revision: number;
    readonly categories: readonly SessionCategory[];
    readonly assignments: readonly SessionCategoryAssignment[];
}
/** Remove source and insert it immediately before anchor, or append. */
export declare function insertBefore<T>(ids: readonly T[], source: T, anchor?: T): readonly T[];
/** Whether assigning a category below parent would create a parent-chain cycle. */
export declare function wouldCycle(categories: readonly SessionCategory[], categoryId: SessionCategoryId, parentId: SessionCategoryId | null): boolean;
/** Durable category service. Mutations are serialized by one settled queue. */
export declare class SessionCategoriesService extends TypertRemoteService {
    static inject: string[];
    private global?;
    private operationTail;
    constructor(ctx: Context);
    protected [Service.init](): Promise<void>;
    /** Read categories and assignments belonging to one Workspace. */
    get(request: SessionCategoryGetRequest): SessionCategoryGetResult;
    /** Create one category. */
    create(request: SessionCategoryCreateRequest): Promise<SessionCategoryMutationResult>;
    /** Rename one category. */
    rename(request: SessionCategoryRenameRequest): Promise<SessionCategoryMutationResult>;
    /** Move one category to another parent and/or sibling position. */
    moveCategory(request: SessionCategoryMoveRequest): Promise<SessionCategoryMutationResult>;
    /** Reorder a category among current siblings. */
    reorderCategory(request: SessionCategoryReorderRequest): Promise<SessionCategoryMutationResult>;
    /** Assign or clear one Session. */
    assignSession(request: SessionCategoryAssignRequest): Promise<SessionCategoryMutationResult>;
    /** Assign or clear multiple Sessions. */
    moveSessions(request: SessionCategoryMoveSessionsRequest): Promise<SessionCategoryMutationResult>;
    /** Recursively remove a category after archiving its assigned Sessions. */
    deleteCategory(request: SessionCategoryDeleteRequest): Promise<SessionCategoryMutationResult>;
    /** Current full document for invariant companions. */
    snapshotAll(): SessionCategoryDocument;
    /**
     * Move Sessions out of the live tree and into the recycle bin.
     *
     * @param request - the Sessions to remove, plus Workspace context for logs.
     * @returns the batch id to pass to `undoDeleteSessions`, or a failure code.
     */
    deleteSessions(request: SessionRecycleDeleteRequest): Promise<RecycleReply<SessionRecycleDeleteResult>>;
    /**
     * Put a previously deleted batch back where it came from.
     *
     * @param request - the batch to restore; the newest batch when omitted.
     * @returns which Sessions came back and which could not.
     */
    undoDeleteSessions(request?: SessionRecycleUndoRequest): Promise<RecycleReply<SessionRecycleUndoResult>>;
    /**
     * Report what the recycle bin currently holds, newest batch first.
     *
     * @returns every undoable batch with its entries.
     */
    listRecycledSessions(): Promise<RecycleReply<SessionRecycleListResult>>;
    /**
     * Apply the recycle bin's retention limits, permanently discarding old bins.
     *
     * @param request - overrides for the batch-count and age limits.
     * @returns the batches dropped and the bytes reclaimed.
     */
    sweepRecycledSessions(request?: SessionRecycleSweepRequest): Promise<RecycleReply<SessionRecycleSweepResult>>;
    /**
     * Report what deleting one Session would take, without touching the disk.
     *
     * The confirmation dialog renders this, and the artifacts-scoped delete
     * moves exactly what it lists: the two cannot diverge.
     *
     * @param request - the Session to scan.
     * @returns the log size, the artifact list, and every refusal.
     */
    scanSession(request: SessionRecycleScanRequest): Promise<RecycleReply<SessionRecycleScanResult>>;
    /**
     * Read one stored transcript, whether it is live or already trashed.
     *
     * @param request - the Session and how many trailing messages to keep.
     * @returns the readable rows, and whether the log was found and where.
     */
    readTranscript(request: SessionRecycleTranscriptRequest): Promise<RecycleReply<SessionRecycleTranscriptResult>>;
    /**
     * List every Session currently inside the bin.
     *
     * @returns one row per trashed Session, newest batch first.
     */
    listTrashedSessions(): Promise<RecycleReply<SessionRecycleTrashedResult>>;
    /**
     * Erase one batch for good, after the user confirmed it.
     *
     * This and the retention sweep are the only paths that destroy a stored log;
     * everything else moves it into the bin.
     *
     * @param request - the batch to erase.
     * @returns the bytes freed, or a failure code.
     */
    purgeBatch(request: SessionRecyclePurgeRequest): Promise<RecycleReply<SessionRecyclePurgeResult>>;
    /**
     * Drop category assignments whose Session is no longer in its Workspace.
     *
     * `prune` already filters assignments by Workspace membership, so removing a
     * Session from `workspaceIds` is enough to make its assignment fall away.
     * The document is only written when pruning actually changed something.
     */
    private forgetSessions;
    private enqueue;
    private mutate;
    private changed;
    private noop;
    private prune;
    private snapshot;
    private workspaceForSession;
    private descendants;
    private finishArchive;
    private normalizeOrders;
    private recoverPending;
    private requireGlobal;
}
/** Cordis namespace-import entry for source loaders that retain the module wrapper. */
export declare const apply: typeof SessionCategoriesService;
/** Services required before the category service is initialized. */
export declare const inject: string[];
