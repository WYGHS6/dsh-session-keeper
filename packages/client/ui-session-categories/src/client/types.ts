/**
 * Local type surface for the client bundle.
 *
 * The retired `@deepseek-ai/dsh-client-runtime/client` entry used to export
 * both the store helpers and a bag of view-model types. The current runtime
 * splits those apart: `defineStore` moved to `@deepseek-ai/dsh-client-store`,
 * and the view types now describe data that crosses the Remote boundary, so
 * they are declared here against the shapes this plugin actually reads.
 *
 * Every import in this module is type-only, so nothing here reaches the
 * emitted bundle — the runtime `require` set stays `react`,
 * `react/jsx-runtime`, `dsh-client-store`, and `dsh-client-ui-primitives`.
 */

import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SlotCore, SlotMap, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ISessions, SessionListState, SessionSummary as ControllerSessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'

export type { SessionId, WorkspaceId }

export interface SubagentDescendantSummary {
  readonly runningCount: number
}

export type PendingInteractionStatus = 'approval' | 'plan-review' | 'question'

/** Optional fields from older sidebar adapters, absent on the current host. */
export interface SessionSummary extends ControllerSessionSummary {
  readonly pendingInteraction?: PendingInteractionStatus
  readonly completed?: boolean
  readonly subagents?: readonly { parentId?: SessionId; running?: boolean }[]
}

// The shell retains the active Session under this reference-source label.
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    mainView: unknown
  }
}

export type { SessionListState, SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'
export type { WorkspaceSnapshot as WorkspaceListState, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'

// These runtime adapters are not shipped in the sidebar declarations.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface GlobalStandardProps {
    useSessions: SnapshotSelectorHook<SessionListState>
  }
  interface SlotMap {
    /** Optional on hosts that expose plugin settings tabs. */
    'settings.plugins.tab': { kind: 'list'; scope: 'root'; owner: Record<never, never> }
  }
}

/**
 * Root client context handed to `apply`.
 *
 * The services below are the ones this plugin's `inject` list names. The
 * session-opening and directory-picking verbs live on `uiWorkspace`, which
 * owns main-view navigation; the `sessions` service keeps only listing,
 * searching, binding, and forking.
 */
export interface ClientContext {
  readonly effect: (run: () => void | (() => void), label?: string) => void
  readonly on: (event: string, handler: (...args: never[]) => void) => void
  readonly get: (name: string) => unknown
  readonly locale: Pick<LocaleRuntime, 'register' | 'bind'>
  readonly remote: {
    $mount: (namespace: unknown) => Promise<void>
  }
  readonly sessions: ISessions
  readonly workspaces: IWorkspaces
  /** Main-view navigation surface: opening, starting, and directory picking. */
  readonly uiWorkspace: {
    openSession: (sessionId: SessionId) => void
    openWorkspace: (workspaceId: WorkspaceId, beforeOpen?: (id: SessionId) => void) => Promise<void>
    startSession: (workspaceId?: WorkspaceId) => void
    pickDirectory: () => Promise<string | null>
  }
  readonly slots: Pick<SlotCore, 'register'> & {
    inject: (name: keyof SlotMap & string, register: () => () => void) => void
  }
}
