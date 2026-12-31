import type { UndoDeleteOutcome, WorkspaceBrowserProps } from './contract/slots.ts'

/** A partial restore is actionable even if the remote call itself succeeded. */
export function restoreFeedback(result: UndoDeleteOutcome, t: WorkspaceBrowserProps['t']): string {
  const n = result.restored.length
  if (!result.failed.length) return t('delete.session.undoDone', { n })
  const summary = t('delete.session.undoPartial', { n, failed: result.failed.length })
  const conflict = result.failed.some(({ reason }) =>
    reason === 'artifact-origin-occupied' || reason === 'origin-occupied')
  return summary + ' ' + t(conflict ? 'delete.session.conflict' : 'delete.session.retryRestore')
}

export function restoreError(error: unknown, t: WorkspaceBrowserProps['t']): string {
  return t(error instanceof Error && error.message === 'no-batch'
    ? 'delete.session.undoFailed'
    : 'delete.session.restoreError')
}
