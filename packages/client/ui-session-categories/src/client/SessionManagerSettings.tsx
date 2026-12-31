/**
 * Settings-page occupant for the Plugins section.
 *
 * Two jobs, both aimed at "the user cannot see what the plugin is doing":
 *
 * 1. **Transcript viewer** — lists the Sessions sitting in the recycle bin and
 *    can open any of them to read the stored conversation, so a second delete
 *    is an informed decision rather than a guess.
 * 2. **Diagnostic log** — the plugin's own action/error ring, so a failed
 *    archive or a refused delete leaves a visible trail instead of a toast
 *    that disappears.
 *
 * The slot owner supplies nothing (empty owner props), so every action the
 * page needs arrives through the registrant's own `inject` face.
 *
 * The bin is grouped by *batch*, not by Session: one delete moves a batch, one
 * undo returns a batch, and one purge erases a batch. Rendering one flat row per
 * Session repeated the batch's identity on every line and hid the only two verbs
 * that actually act on it.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconArchiveOutlineRegular, IconCopyOutlineRegular, IconRefreshOutlineRegular,
  IconTrashOutlineRegular, RiskConfirmation,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  PurgeBatchOutcome, RecycledBatchSummary, SweepTrashOutcome, TranscriptMessage, TrashedSessionSummary,
  UndoDeleteOutcome, WorkspaceBrowserProps,
} from './contract/slots.ts'
import { logEntries, subscribeLog, type PluginLogEntry } from './diagnostics.ts'
import { binDate, filterBinBatches } from './binSearch.ts'
import { restoreError, restoreFeedback } from './restoreFeedback.ts'
import css from './SessionManagerSettings.module.css'

type T = WorkspaceBrowserProps['t']

/** Recycle verbs every entry point injects (settings tab and footer dialog). */
export interface SessionManagerSettingsInjected {
  listRecycledSessions: () => Promise<readonly RecycledBatchSummary[]>
  undoDeleteSession: (batchId?: string) => Promise<UndoDeleteOutcome>
  listTrashedSessions: () => Promise<readonly TrashedSessionSummary[]>
  readTranscript: (sessionId: string, batchId?: string) => Promise<readonly TranscriptMessage[]>
  purgeBatch: (batchId: string) => Promise<PurgeBatchOutcome>
  sweepTrash: (maxBatches?: number, maxAgeDays?: number) => Promise<SweepTrashOutcome>
}

type Props = SessionManagerSettingsInjected & { t: T }

/** Retention the "清理过期" button applies, mirroring the Host's own defaults. */
const SWEEP_KEEP_BATCHES = 20
const SWEEP_KEEP_DAYS = 30

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function formatTime(at: number): string {
  const date = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function Feature({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <li className={css.feature}>
      <span className={css.featureIcon} aria-hidden="true">{icon}</span>
      <div className={css.featureText}>
        <div className={css.featureTitle}>{title}</div>
        <div className={css.featureBody}>{body}</div>
      </div>
    </li>
  )
}

/** One batch in the bin: its Sessions, its size, and the verbs that act on it. */
interface BatchGroup {
  batchId: string
  deletedAt: string
  displayTime: string
  localDay: string
  rows: readonly TrashedSessionSummary[]
  bytes: number
}

/**
 * Fold the flat bin listing into batches, newest first.
 *
 * The Host already sorts rows newest-first, so the first appearance of a batch
 * fixes its position and later rows only join it. A row whose `batchId` is the
 * empty string (a corrupt manifest) still gets its own group keyed by itself,
 * rather than being silently dropped from a page whose job is to show the bin.
 */
function groupByBatch(rows: readonly TrashedSessionSummary[]): readonly BatchGroup[] {
  const groups = new Map<string, { deletedAt: string; rows: TrashedSessionSummary[]; bytes: number }>()
  for (const row of rows) {
    const key = row.batchId === '' ? `unknown:${row.sessionId}` : row.batchId
    const existing = groups.get(key)
    if (existing === undefined) {
      groups.set(key, { deletedAt: row.deletedAt, rows: [row], bytes: row.bytes })
    } else {
      existing.rows.push(row)
      existing.bytes += row.bytes
    }
  }
  return [...groups.entries()].map(([batchId, group]) => ({ batchId, ...group, ...binDate(group.deletedAt) }))
}

export function SessionManagerSettings({
  t, undoDeleteSession, listTrashedSessions, readTranscript, purgeBatch, sweepTrash,
}: Props) {
  const [loadFailed, setLoadFailed] = useState(false)
  const [restoring, setRestoring] = useState<string | null>(null)
  const reloadVersion = useRef(0)
  const previewVersion = useRef(0)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [trashed, setTrashed] = useState<readonly TrashedSessionSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Session whose transcript is open, plus the rows once loaded. */
  const [openSession, setOpenSession] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<readonly TranscriptMessage[] | null>(null)
  const [entries, setEntries] = useState<readonly PluginLogEntry[]>(() => logEntries())
  /** Batch the user asked to erase, and whether they acknowledged it. */
  const [purgeTarget, setPurgeTarget] = useState<BatchGroup | null>(null)
  const [purgeAcknowledged, setPurgeAcknowledged] = useState(false)
  /** Set while the confirm on screen is the "erase the whole bin" one. */
  const [purgeAllQueued, setPurgeAllQueued] = useState(false)
  const [purgeAll, setPurgeAll] = useState<{ batches: number; rows: number } | null>(null)
  const [sweepQueued, setSweepQueued] = useState(false)

  useEffect(() => subscribeLog(() => { setEntries(logEntries()) }), [])

  const closePreview = () => {
    previewVersion.current++
    setOpenSession(null)
    setTranscript(null)
    setPreviewFailed(false)
  }

  const changeFilter = (value: string) => {
    if (openSession !== null) closePreview()
    setQuery(value)
  }

  const reload = async () => {
    const version = ++reloadVersion.current
    setBusy(true)
    setLoadFailed(false)
    closePreview()
    try {
      // Each row already carries its batch, timestamp and size. One snapshot
      // avoids racing a second listing when another window restores a batch.
      const rows = await listTrashedSessions()
      if (version === reloadVersion.current) {
        setTrashed(rows)
        if (rows.length === 0) setQuery('')
      }
    } catch {
      if (version === reloadVersion.current) {
        setLoadFailed(true)
        setTrashed(null)
      }
    } finally {
      if (version === reloadVersion.current) setBusy(false)
    }
  }

  useEffect(() => {
    void reload()
    return () => { reloadVersion.current++; previewVersion.current++ }
  }, [])

  const undo = async (batchId: string) => {
    if (busy || !batchId) return
    setBusy(true)
    setRestoring(batchId)
    setError(null)
    setMessage(null)
    try {
      const outcome = await undoDeleteSession(batchId)
      const feedback = restoreFeedback(outcome, t)
      if (outcome.failed.length > 0) setError(feedback)
      else setMessage(feedback)
    } catch (reason) {
      setError(restoreError(reason, t))
    } finally {
      setRestoring(null)
      await reload()
    }
  }

  const openTranscript = async (rowKey: string, sessionId: string, batchId: string) => {
    if (openSession === rowKey) { closePreview(); return }
    const version = ++previewVersion.current
    setOpenSession(rowKey)
    setPreviewFailed(false)
    setTranscript(null)
    try {
      const rows = await readTranscript(sessionId, batchId)
      if (version === previewVersion.current) setTranscript(rows)
    } catch {
      if (version === previewVersion.current) setPreviewFailed(true)
    }
  }

  const askPurge = (group: BatchGroup) => {
    setError(null)
    setMessage(null)
    setPurgeAcknowledged(false)
    setPurgeTarget(group)
    setPurgeAllQueued(false)
  }

  /**
   * Erase the whole bin.
   *
   * Reuses the per-batch verb rather than a "delete everything" call: the Host
   * then has to consent to each erase on its own terms, and a failure part-way
   * through leaves an honest partial result instead of a half-taken bin. The
   * batches were captured when the button was pressed — the list is re-read on
   * success — so a row deleted meanwhile simply reports as already gone.
   */
  const askPurgeAll = () => {
    if (filtering || groups === null || groups.length === 0) return
    setError(null)
    setMessage(null)
    setPurgeAcknowledged(false)
    setPurgeAllQueued(true)
    setPurgeAll({ batches: groups.length, rows: groups.reduce((total, group) => total + group.rows.length, 0) })
  }

  const confirmPurge = async () => {
    if (!purgeAcknowledged || busy) return
    if (filtering && (sweepQueued || purgeAllQueued)) return
    if (sweepQueued) {
      setSweepQueued(false)
      setPurgeAcknowledged(false)
      await sweep()
      return
    }
    if (purgeAllQueued) {
      setPurgeAll(null)
      setPurgeAllQueued(false)
      setPurgeAcknowledged(false)
      setBusy(true)
      setError(null)
      setMessage(null)
      try {
        let reclaimed = 0
        let erasedBatches = 0
        for (const group of groups ?? []) {
          try {
            const outcome = await purgeBatch(group.batchId)
            reclaimed += outcome.reclaimedBytes
            erasedBatches += 1
          } catch (reason) {
            // One bad batch must not abandon the rest, so the reason is shown
            // and the loop continues; the summary below then reports what
            // actually went, which may be fewer than were queued.
            setError(reason instanceof Error ? reason.message : String(reason))
          }
        }
        setMessage(t('settings.recycle.purgeAllDone', { batches: erasedBatches, bytes: formatBytes(reclaimed) }))
        await reload()
      } finally {
        setBusy(false)
      }
      return
    }

    const target = purgeTarget
    if (target === null) return
    setPurgeTarget(null)
    setPurgeAcknowledged(false)
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const outcome = await purgeBatch(target.batchId)
      setMessage(t('settings.recycle.purgeDone', { n: target.rows.length, bytes: formatBytes(outcome.reclaimedBytes) }))
      await reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const sweep = async () => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const outcome = await sweepTrash(SWEEP_KEEP_BATCHES, SWEEP_KEEP_DAYS)
      setMessage(t('settings.recycle.sweepDone', { n: outcome.removedBatchIds.length, bytes: formatBytes(outcome.reclaimedBytes) }))
      await reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  /** Copy the whole diagnostic ring, newest first, as plain text. */
  const copyLog = async () => {
    const text = entries.slice().reverse()
      .map(entry => `${formatTime(entry.at)}\t${entry.level}\t${entry.action}\t${entry.message}`)
      .join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setMessage(t('settings.log.copied', { n: entries.length }))
    } catch (reason) {
      // A denied clipboard is a browser-permission outcome, not a plugin
      // failure; say so instead of pretending the copy happened.
      setError(t('settings.log.copyFailed'))
      void reason
    }
  }

  const groups = useMemo(() => trashed === null ? null : groupByBatch(trashed), [trashed])
  const { visibleGroups, matchingIds, filtering } = useMemo(
    () => filterBinBatches(groups ?? [], query), [groups, query],
  )
  const totalBytes = groups?.reduce((sum, group) => sum + group.bytes, 0) ?? 0

  return (
    <div className={css.root}>
      <section className={css.section}>
        <div className={css.binHeader}>
          <h2 className={css.sectionTitle}>{t('settings.recycle.title')}</h2>
          {groups && groups.length > 0 && (
            <span className={css.summary}>
              {t('settings.recycle.summary', { batches: groups.length, n: trashed?.length ?? 0, bytes: formatBytes(totalBytes) })}
            </span>
          )}
          <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={16} />} disabled={busy}
            onClick={() => { setError(null); setMessage(null); void reload() }}>
            {t('settings.recycle.refresh')}
          </Button>
        </div>
        <p className={css.lead}>{t('settings.recycle.lead')}</p>

        {error !== null && <div className={css.error} role="alert">{error}</div>}
        {message !== null && <div className={css.info} role="status">{message}</div>}

        {loadFailed && <div className={css.error} role="alert">{t('settings.recycle.loadError')}</div>}
        {!loadFailed && groups === null && <div className={css.empty} role="status">{t('settings.recycle.loading')}</div>}
        {groups !== null && groups.length === 0 && (
          <div className={css.empty}>
            <div>{t('settings.recycle.empty')}</div>
            <div className={css.emptyHint}>{t('settings.recycle.emptyHint')}</div>
          </div>
        )}

        {groups !== null && groups.length > 0 && (
          <div>
            <div className={css.filterBar}>
              <input ref={searchInput} className={css.filterInput} type="text" role="searchbox"
                aria-label={t('settings.recycle.filter')} placeholder={t('settings.recycle.filterPlaceholder')}
                autoComplete="off" spellCheck={false} value={query} readOnly={busy}
                onChange={event => { changeFilter(event.currentTarget.value) }}
                onKeyDown={event => {
                  if (event.key !== 'Escape' || !query || busy || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  event.stopPropagation()
                  changeFilter('')
                }} />
              {query && (
                <Button variant="ghost" size="sm" disabled={busy}
                  onClick={() => { changeFilter(''); searchInput.current?.focus() }}>
                  {t('settings.recycle.clearFilter')}
                </Button>
              )}
            </div>
            <div className={css.filterStatus} role="status">
              {filtering && (visibleGroups.length > 0
                ? t('settings.recycle.matches', { n: visibleGroups.length })
                : t('settings.recycle.noMatches'))}
            </div>
          </div>
        )}

        {visibleGroups.length > 0 && (
          <ul className={css.batchList}>
            {visibleGroups.map(group => (
              <li key={group.batchId} className={css.batchGroup}>
                <div className={css.batchHead}>
                  <div className={css.batchInfo}>
                    <time className={css.batchMeta} dateTime={group.deletedAt} title={group.batchId}>
                      {group.displayTime}
                    </time>
                    <span className={css.summary}>
                      {t('settings.recycle.batch', { n: group.rows.length, bytes: formatBytes(group.bytes) })}
                    </span>
                  </div>
                  <div className={css.batchActions}>
                    <Button variant="outline" size="sm" disabled={busy || !group.rows[0]?.batchId}
                      onClick={() => { void undo(group.batchId) }}>
                      {t(restoring === group.batchId ? 'delete.session.restoring' : 'settings.recycle.restoreBatch')}
                    </Button>
                    <Button variant="ghost" size="sm" className={css.deleteAction} icon={<IconTrashOutlineRegular size={16} />}
                      disabled={busy || !group.rows[0]?.batchId} onClick={() => { askPurge(group) }}>
                      {t('settings.recycle.purgeBatch')}
                    </Button>
                  </div>
                </div>
                <ul className={css.trashList}>
                  {group.rows.map(row => {
                    const rowKey = `${group.batchId}/${row.sessionId}`
                    const expanded = openSession === rowKey
                    return (
                      <li key={rowKey} className={css.trashRow}>
                        <div className={css.trashHead}>
                          {matchingIds.has(row.sessionId) && (
                            <span className={css.match}>{t('settings.recycle.matchedSession')}</span>
                          )}
                          <span className={css.trashMeta} title={row.sessionId}>{row.sessionId}</span>
                          <span className={css.batchTime}>{formatBytes(row.bytes)}</span>
                          <Button variant="ghost" size="sm" disabled={busy} aria-expanded={expanded}
                            onClick={() => { void openTranscript(rowKey, row.sessionId, group.batchId) }}>
                            {expanded ? t('settings.recycle.hideContent') : t('settings.recycle.viewContent')}
                          </Button>
                        </div>
                        {expanded && (
                          <div className={css.transcript}>
                            {previewFailed && <div className={css.error} role="alert">{t('settings.recycle.contentError')}</div>}
                            {!previewFailed && transcript === null && <div className={css.empty} role="status">{t('settings.recycle.contentLoading')}</div>}
                            {transcript !== null && transcript.length === 0 && (
                              <div className={css.empty}>{t('settings.recycle.contentEmpty')}</div>
                            )}
                            {transcript !== null && transcript.map((item, index) => (
                              <div key={`${row.sessionId}/${index}`} className={css.message} data-role={item.role}>
                                <span className={css.messageRole}>{t(`settings.recycle.${item.role}` as const)}</span>
                                <span className={css.messageText}>{item.text}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}

        {groups !== null && groups.length > 0 && (
          <div className={css.actions}>
            <Button variant="outline" size="sm" disabled={busy || filtering || !groups[0]?.rows[0]?.batchId}
              onClick={() => { void undo(groups[0]!.batchId) }}>
              {t('settings.recycle.undo')}
            </Button>
            <Button variant="outline" size="sm" disabled={busy || filtering} onClick={() => {
              setPurgeAcknowledged(false)
              setSweepQueued(true)
            }}>
              {t('settings.recycle.sweep')}
            </Button>
            <Button variant="outline" size="sm" className={css.deleteAction} icon={<IconTrashOutlineRegular size={16} />}
              disabled={busy || filtering} onClick={() => { askPurgeAll() }}>
              {t('settings.recycle.purgeAll')}
            </Button>
          </div>
        )}
      </section>

      <section className={css.section}>
        <h2 className={css.sectionTitle}>{t('settings.log.title')}</h2>
        <p className={css.lead}>{t('settings.log.lead')}</p>
        {entries.length === 0 && <div className={css.empty}>{t('settings.log.empty')}</div>}
        {entries.length > 0 && (
          <>
            <div className={css.actions}>
              <Button variant="ghost" icon={<IconCopyOutlineRegular size={16} />} onClick={() => { void copyLog() }}>
                {t('settings.log.copy')}
              </Button>
            </div>
            <ul className={css.logList}>
              {entries.slice(-60).reverse().map(entry => (
                <li key={entry.id} className={css.logRow} data-level={entry.level}>
                  <span className={css.logTime}>{formatTime(entry.at)}</span>
                  <span className={css.logAction}>{entry.action}</span>
                  <span className={css.logMessage}>{entry.message}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <details className={css.overview}>
        <summary>{t('settings.overview.title')}</summary>
        <p className={css.lead}>{t('settings.overview.lead')}</p>
        <ul className={css.featureList}>
          <Feature icon={<IconArchiveOutlineRegular size={18} />}
            title={t('settings.overview.category.title')} body={t('settings.overview.category.body')} />
          <Feature icon={<IconArchiveOutlineRegular size={18} />}
            title={t('settings.overview.archive.title')} body={t('settings.overview.archive.body')} />
          <Feature icon={<IconArchiveOutlineRegular size={18} />}
            title={t('settings.overview.delete.title')} body={t('settings.overview.delete.body')} />
        </ul>
      </details>

      {/* All irreversible bin operations require explicit acknowledgement. */}
      <RiskConfirmation
        open={sweepQueued || purgeTarget !== null || purgeAll !== null}
        title={sweepQueued ? t('settings.recycle.sweepTitle') : purgeAllQueued && purgeAll !== null
          ? t('settings.recycle.purgeAllTitle')
          : t('settings.recycle.purgeTitle')}
        description={sweepQueued ? t('settings.recycle.sweepBody', {
          batches: SWEEP_KEEP_BATCHES, days: SWEEP_KEEP_DAYS,
        }) : purgeAllQueued && purgeAll !== null
          ? t('settings.recycle.purgeAllBody', { batches: purgeAll.batches, rows: purgeAll.rows })
          : purgeTarget === null ? '' : t('settings.recycle.purgeBody', {
            n: purgeTarget.rows.length, bytes: formatBytes(purgeTarget.bytes),
          })}
        acknowledgeLabel={t('settings.recycle.purgeAck')}
        cancelLabel={t('settings.recycle.cancel')}
        closeLabel={t('close')}
        confirmLabel={purgeAllQueued && purgeAll !== null
          ? t('settings.recycle.purgeAllConfirm')
          : t('settings.recycle.purgeConfirm')}
        acknowledged={purgeAcknowledged}
        onAcknowledgedChange={setPurgeAcknowledged}
        onCancel={() => {
          setSweepQueued(false)
          setPurgeTarget(null)
          setPurgeAll(null)
          setPurgeAllQueued(false)
          setPurgeAcknowledged(false)
        }}
        onConfirm={() => { void confirmPurge() }}
      />
    </div>
  )
}

export default SessionManagerSettings
