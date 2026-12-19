import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Gamepad2,
  HelpCircle,
  LayoutDashboard,
  Library,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Settings,
  Square,
  Trash2,
} from 'lucide-react';
import { apiRequest } from './api.ts';
import { ConnectionsTab } from './components/ConnectionsTab.tsx';
import { LibraryTab } from './components/LibraryTab.tsx';
import { ReviewTab } from './components/ReviewTab.tsx';
import { SettingsTab } from './components/SettingsTab.tsx';
import type { AppStatusResponse, SyncProgress, SyncRunRecord } from './types.ts';

type TabId = 'dashboard' | 'connections' | 'reviews' | 'library' | 'settings';

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${remM}m`;
}

export default function App() {
  const [tab, setTab] = useState<TabId>('dashboard');
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [runs, setRuns] = useState<SyncRunRecord[]>([]);
  const [source, setSource] = useState<'all' | 'gog' | 'epic'>('all');
  const [rematch, setRematch] = useState(false);
  const [showReviewConfirm, setShowReviewConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [removingWishlistId, setRemovingWishlistId] = useState<number | null>(null);
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
  const [cancellingWishlist, setCancellingWishlist] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; msg: string } | null>(null);
  const wasRunningRef = useRef(false);
  const wasWishlistRunningRef = useRef(false);

  const notify = useCallback((kind: 'success' | 'error', msg: string) => {
    setToast({ kind, msg });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const refresh = useCallback(async () => {
    try {
      const [statusData, runsData] = await Promise.all([
        apiRequest<AppStatusResponse>('/api/status'),
        apiRequest<SyncRunRecord[]>('/api/sync/runs?limit=10'),
      ]);
      setStatus(statusData);
      setRuns(runsData);

      const nowRunning = statusData.syncRunning;
      if (!nowRunning) {
        setCancelling(false);
      }

      if (wasRunningRef.current && !nowRunning) {
        const last = runsData[0];
        if (last?.status === 'failed' && last.error_message === 'Cancelled by user') {
          notify('success', 'Sync cancelled. All matched games so far were saved.');
        } else if (last?.summary) {
          const s = last.summary;
          if (s.authErrors.length > 0) {
            notify('error', `Re-auth required: ${s.authErrors.map((e) => e.provider).join(', ')}`);
          } else if (last.dry_run) {
            notify(
              'success',
              `Dry run complete: ${s.wouldSync} would sync, ${s.pendingReview} need review, ${s.wishlistOverlaps.length} wishlist overlap(s).`,
            );
          } else {
            notify(
              'success',
              `Sync complete: ${s.newlySynced} synced, ${s.wishlistOverlaps.length} wishlist overlap(s).`,
            );
          }
        } else if (last?.error_message) {
          notify('error', `Sync failed: ${last.error_message}`);
        }
      }
      const nowWishlistRunning = Boolean(statusData.wishlistRemovalProgress?.running);
      if (!nowWishlistRunning) {
        setCancellingWishlist(false);
      }
      if (wasWishlistRunningRef.current && !nowWishlistRunning) {
        notify('success', 'Finished removing Steam Wishlist overlaps.');
      }
      wasWishlistRunningRef.current = nowWishlistRunning;

      wasRunningRef.current = nowRunning;
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to reach API');
    }
  }, [notify]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Poll every 1s while a sync OR bulk wishlist removal is actively running
  useEffect(() => {
    if (!status?.syncRunning && !status?.wishlistRemovalProgress?.running) return;
    const interval = setInterval(() => {
      refresh();
    }, 1000);
    return () => clearInterval(interval);
  }, [status?.syncRunning, status?.wishlistRemovalProgress?.running, refresh]);

  const triggerSync = async (dryRun: boolean, useRematch = false) => {
    setStarting(true);
    setCancelling(false);
    try {
      await apiRequest<{ started: boolean; progress: SyncProgress }>('/api/sync', {
        method: 'POST',
        body: JSON.stringify({ dryRun, rematch: useRematch, source }),
      });
      setRematch(false);
      wasRunningRef.current = true;
      await refresh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to start sync');
    } finally {
      setStarting(false);
    }
  };

  const handleSyncNowClick = () => {
    if (pendingCount > 0) {
      setShowReviewConfirm(true);
    } else {
      void triggerSync(false, rematch);
    }
  };

  const cancelSync = async () => {
    setCancelling(true);
    try {
      await apiRequest('/api/sync/cancel', { method: 'POST' });
    } catch (err) {
      setCancelling(false);
      notify('error', err instanceof Error ? err.message : 'Failed to cancel sync');
    }
  };

  const removeFromWishlist = async (steamAppId: number, steamName: string) => {
    setRemovingWishlistId(steamAppId);
    try {
      const res = await apiRequest<{ removed: boolean; wishlistCount?: number }>(
        `/api/wishlist/${steamAppId}`,
        { method: 'DELETE' },
      );
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              wishlistOverlaps: prev.wishlistOverlaps.filter((w) => w.steamAppId !== steamAppId),
            }
          : prev,
      );
      notify(
        'success',
        res.removed
          ? `Removed "${steamName}" from Steam Wishlist${res.wishlistCount !== undefined ? ` (${res.wishlistCount} left)` : ''}.`
          : `Removed "${steamName}" from overlap list.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to remove from wishlist');
    } finally {
      setRemovingWishlistId(null);
    }
  };

  const removeAllWishlist = async () => {
    setConfirmRemoveAll(false);
    setCancellingWishlist(false);
    try {
      await apiRequest<{ started: boolean }>('/api/wishlist/remove-all', { method: 'POST' });
      wasWishlistRunningRef.current = true;
      await refresh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to start wishlist cleanup');
    }
  };

  const cancelWishlistRemoval = async () => {
    setCancellingWishlist(true);
    try {
      await apiRequest('/api/wishlist/cancel', { method: 'POST' });
    } catch (err) {
      setCancellingWishlist(false);
      notify('error', err instanceof Error ? err.message : 'Failed to cancel wishlist removal');
    }
  };

  const pendingCount = status?.counts.pending_review ?? 0;
  const progress = status?.progress;
  const wishlistProgress = status?.wishlistRemovalProgress;
  const isRunning = Boolean(status?.syncRunning);
  const isWishlistRunning = Boolean(wishlistProgress?.running);

  const navItems: { id: TabId; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'connections', label: 'Connections', icon: <Link2 className="h-4 w-4" /> },
    {
      id: 'reviews',
      label: 'Review Queue',
      icon: <ClipboardCheck className="h-4 w-4" />,
      badge: pendingCount > 0 ? pendingCount : undefined,
    },
    { id: 'library', label: 'Library', icon: <Library className="h-4 w-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#0b1119] text-slate-100">
      {/* Header */}
      <header className="border-b border-slate-800/90 bg-slate-950/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
              <Gamepad2 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">Steam Library Sync</h1>
              <p className="text-xs text-slate-400">
                GOG & Epic Games → Steam &ldquo;Played on another platform&rdquo;
              </p>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  tab === item.id
                    ? 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-white'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge !== undefined && (
                  <span className="ml-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 py-6">
        {toast && (
          <div
            className={`mb-5 flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
              toast.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            <span>{toast.msg}</span>
            <button onClick={() => setToast(null)} className="ml-4 text-xs opacity-75 hover:opacity-100">
              Dismiss
            </button>
          </div>
        )}

        {tab === 'dashboard' && (
          <div className="space-y-6">
            {/* Connections Strip */}
            <div className="grid gap-4 sm:grid-cols-3">
              {(status?.providers ?? []).map((p) => (
                <div
                  key={p.provider}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4"
                >
                  <div>
                    <div className="text-sm font-semibold text-white">{p.displayName}</div>
                    <div className="text-xs text-slate-400">
                      {p.connected
                        ? `${p.accountLabel ?? 'Connected'}${p.gameCount !== undefined ? ` • ${p.gameCount} games` : ''}`
                        : 'Not connected'}
                    </div>
                  </div>
                  {p.connected ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : (
                    <button
                      onClick={() => setTab('connections')}
                      className="rounded-md bg-sky-600/90 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
                    >
                      Connect
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Wishlist Overlaps Alert */}
            {((status?.wishlistOverlaps.length ?? 0) > 0 || isWishlistRunning) && (
              <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-amber-300">
                    <AlertTriangle className="h-5 w-5" />
                    <h2 className="font-semibold">
                      Steam Wishlist Overlaps ({status?.wishlistOverlaps.length ?? 0}) — You Already Own These!
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    {isWishlistRunning ? (
                      <button
                        onClick={cancelWishlistRemoval}
                        disabled={cancellingWishlist || wishlistProgress?.cancelRequested}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        {cancellingWishlist || wishlistProgress?.cancelRequested
                          ? 'Cancelling...'
                          : 'Cancel'}
                      </button>
                    ) : confirmRemoveAll ? (
                      <>
                        <button
                          onClick={removeAllWishlist}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Confirm Remove All ({status?.wishlistOverlaps.length ?? 0})
                        </button>
                        <button
                          onClick={() => setConfirmRemoveAll(false)}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setConfirmRemoveAll(true)}
                        disabled={removingWishlistId !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-rose-500/20 hover:border-rose-400/50 hover:text-rose-200 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove All from Wishlist
                      </button>
                    )}
                  </div>
                </div>

                {isWishlistRunning && wishlistProgress && (
                  <div className="space-y-2 rounded-lg border border-amber-500/30 bg-slate-950/60 p-3">
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-amber-400 transition-all duration-300"
                        style={{ width: `${Math.max(wishlistProgress.percent, 3)}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                      <div className="truncate">
                        <span className="font-mono font-semibold text-amber-300">
                          {wishlistProgress.percent}% ({wishlistProgress.completed} / {wishlistProgress.total})
                        </span>
                        {wishlistProgress.currentItem && (
                          <span className="ml-2 text-slate-400">
                            — Removing: <span className="text-slate-200">{wishlistProgress.currentItem}</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 font-mono text-slate-400">
                        <span>Removed: <strong className="text-emerald-300">{wishlistProgress.removed}</strong></span>
                        {wishlistProgress.failed > 0 && (
                          <span>Failed: <strong className="text-rose-300">{wishlistProgress.failed}</strong></span>
                        )}
                        <span>Elapsed: {formatDuration(wishlistProgress.elapsedMs / 1000)}</span>
                        {wishlistProgress.etaSeconds !== null && (
                          <span className="text-amber-300">~{formatDuration(wishlistProgress.etaSeconds)} left</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {(status?.wishlistOverlaps.length ?? 0) > 0 && (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {status!.wishlistOverlaps.map((w) => {
                      const isRemoving = removingWishlistId === w.steamAppId;
                      return (
                        <div
                          key={w.steamAppId}
                          className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-slate-950/60 px-3 py-2 text-sm hover:border-amber-400/50"
                        >
                          <a
                            href={`https://store.steampowered.com/app/${w.steamAppId}/`}
                            target="_blank"
                            rel="noreferrer"
                            className="flex min-w-0 flex-1 items-center justify-between gap-2"
                          >
                            <span className="truncate font-medium text-white">{w.steamName}</span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-amber-300">
                              {w.provider.toUpperCase()} <ExternalLink className="h-3 w-3" />
                            </span>
                          </a>
                          <button
                            onClick={() => removeFromWishlist(w.steamAppId, w.steamName)}
                            disabled={isRemoving || isWishlistRunning}
                            title="Remove from Steam Wishlist"
                            className="shrink-0 rounded-md border border-slate-700/80 p-1.5 text-slate-400 hover:border-rose-500/50 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-50"
                          >
                            {isRemoving ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Stats */}
            <div className="grid gap-4 grid-cols-2 lg:grid-cols-5">
              {[
                { label: 'Total Games', value: status?.counts.total ?? 0, color: 'text-white' },
                { label: 'Synced to Steam', value: status?.counts.synced ?? 0, color: 'text-emerald-400' },
                { label: 'Pending Review', value: status?.counts.pending_review ?? 0, color: 'text-amber-400' },
                { label: 'Owned on Steam', value: status?.counts.owned_on_steam ?? 0, color: 'text-sky-400' },
                { label: 'Unmatched', value: status?.counts.unmatched ?? 0, color: 'text-slate-400' },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"
                >
                  <div className="text-xs text-slate-400">{stat.label}</div>
                  <div className={`mt-1 text-2xl font-bold ${stat.color}`}>{stat.value}</div>
                </div>
              ))}
            </div>

            {/* Action Bar */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-white">Run Library Sync</h2>
                  <p className="text-xs text-slate-400">
                    {status?.scheduler.enabled && status.scheduler.nextRun
                      ? `Auto-sync enabled (${status.scheduler.expression}) • Next: ${new Date(status.scheduler.nextRun).toLocaleString()}`
                      : 'Auto-sync scheduler is off (configure in Settings or use external cron).'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => triggerSync(true, rematch)}
                    disabled={isRunning || starting}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Play className="h-4 w-4" /> Dry Run
                  </button>
                  <button
                    onClick={handleSyncNowClick}
                    disabled={isRunning || starting}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {isRunning || starting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    Sync Now
                  </button>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-800/80 pt-3.5 text-sm">
                <div className="flex items-center gap-2">
                  <label htmlFor="sync-source" className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    Store
                  </label>
                  <select
                    id="sync-source"
                    value={source}
                    onChange={(e) => setSource(e.target.value as 'all' | 'gog' | 'epic')}
                    disabled={isRunning || starting}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white disabled:opacity-50"
                  >
                    <option value="all">All Connected Stores</option>
                    <option value="gog">GOG Only</option>
                    <option value="epic">Epic Only</option>
                  </select>
                </div>

                <span className="hidden h-4 w-px bg-slate-800 sm:block" />

                <div className="flex items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-slate-300 select-none">
                    <input
                      type="checkbox"
                      checked={rematch}
                      onChange={(e) => setRematch(e.target.checked)}
                      disabled={isRunning || starting}
                      className="rounded border-slate-600 bg-slate-950 text-sky-500 disabled:opacity-50"
                    />
                    <span>Re-match pending &amp; unmatched games</span>
                  </label>
                  <span className="group relative inline-flex items-center">
                    <button
                      type="button"
                      aria-label="What does Re-match do?"
                      className="inline-flex text-slate-400 hover:text-sky-300 focus:text-sky-300 focus:outline-none"
                    >
                      <HelpCircle className="h-4 w-4" />
                    </button>
                    <span className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 hidden w-72 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs font-normal leading-relaxed text-slate-200 shadow-xl group-hover:block group-focus-within:block">
                      Applies to either <strong>Dry Run</strong> or <strong>Sync Now</strong>.
                      Re-checks existing <strong>Pending Review</strong> and{' '}
                      <strong>Unmatched</strong> games using Wikidata, optional IGDB, and Steam
                      search. Already matched or synced games are skipped.
                    </span>
                  </span>
                </div>
              </div>
            </section>

            {/* Live Progress Bar */}
            {isRunning && progress && (
              <section className="rounded-xl border border-sky-500/40 bg-sky-950/25 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                    <span className="font-semibold text-white">{progress.phaseLabel}</span>
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                      {progress.dryRun ? 'Dry Run' : 'Live Sync'}
                    </span>
                  </div>
                  <button
                    onClick={cancelSync}
                    disabled={cancelling || progress.cancelRequested}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    {cancelling || progress.cancelRequested ? 'Cancelling...' : 'Cancel'}
                  </button>
                </div>

                <div className="h-3 w-full overflow-hidden rounded-full bg-slate-800">
                  {progress.total > 0 ? (
                    <div
                      className="h-full rounded-full bg-sky-500 transition-all duration-300"
                      style={{ width: `${Math.max(progress.percent, 2)}%` }}
                    />
                  ) : (
                    <div className="h-full w-1/3 animate-pulse rounded-full bg-sky-500/80" />
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                  <div className="truncate">
                    {progress.total > 0 ? (
                      <span className="font-mono font-semibold text-sky-300">
                        {progress.percent}% ({progress.completed} / {progress.total})
                      </span>
                    ) : (
                      <span className="text-sky-300">Working...</span>
                    )}
                    {progress.currentItem && (
                      <span className="ml-2 text-slate-400">
                        — Currently processing: <span className="text-slate-200">{progress.currentItem}</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-slate-400">
                    <span>Elapsed: {formatDuration(progress.elapsedMs / 1000)}</span>
                    {progress.etaSeconds !== null && (
                      <span className="text-sky-300">~{formatDuration(progress.etaSeconds)} left</span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 border-t border-slate-800/80 pt-2.5 text-xs text-slate-400">
                  <span>
                    Fetched: <strong className="text-slate-200">{progress.stats.gamesFetched}</strong>
                  </span>
                  <span>
                    Matched: <strong className="text-emerald-300">{progress.stats.newlyMatched}</strong>
                  </span>
                  <span>
                    Needs Review: <strong className="text-amber-300">{progress.stats.pendingReview}</strong>
                  </span>
                  <span>
                    Unmatched: <strong className="text-slate-300">{progress.stats.unmatched}</strong>
                  </span>
                  <span>
                    {progress.dryRun ? 'Would Sync' : 'Synced'}:{' '}
                    <strong className="text-sky-300">
                      {progress.dryRun ? progress.stats.wouldSync : progress.stats.newlySynced}
                    </strong>
                  </span>
                </div>
              </section>
            )}

            {/* Recent Runs */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
              <h2 className="mb-3 text-base font-semibold text-white">Recent Sync Runs</h2>
              {runs.length === 0 ? (
                <p className="text-sm text-slate-400">
                  No sync runs yet. Connect your accounts and click Sync Now or Dry Run!
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-800 text-xs uppercase text-slate-400">
                      <tr>
                        <th className="py-2 pr-4">Started</th>
                        <th className="py-2 pr-4">Trigger</th>
                        <th className="py-2 pr-4">Mode</th>
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 pr-4">Fetched</th>
                        <th className="py-2">Synced / Would Sync</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {runs.map((run) => (
                        <tr key={run.id}>
                          <td className="py-2.5 pr-4 text-slate-300">
                            {new Date(run.started_at).toLocaleString()}
                          </td>
                          <td className="py-2.5 pr-4 uppercase text-xs text-slate-400">
                            {run.trigger}
                          </td>
                          <td className="py-2.5 pr-4 text-xs text-slate-300">
                            {run.dry_run ? 'Dry Run' : 'Live'}
                            {run.summary?.rematch ? ' (Re-match)' : ''}
                          </td>
                          <td className="py-2.5 pr-4">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                run.status === 'completed'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : run.status === 'failed'
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : 'bg-sky-500/15 text-sky-300'
                              }`}
                            >
                              {run.status}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4 text-slate-300">
                            {run.summary?.gamesFetched ?? '—'}
                          </td>
                          <td className="py-2.5 text-slate-300">
                            {run.summary
                              ? run.dry_run
                                ? `${run.summary.wouldSync} (dry)`
                                : run.summary.newlySynced
                              : run.error_message ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'connections' && (
          <ConnectionsTab
            providers={status?.providers ?? []}
            onRefresh={refresh}
            onNotify={notify}
          />
        )}

        {tab === 'reviews' && <ReviewTab onRefreshStatus={refresh} onNotify={notify} />}

        {tab === 'library' && <LibraryTab onRefreshStatus={refresh} onNotify={notify} />}

        {tab === 'settings' && <SettingsTab onRefreshStatus={refresh} onNotify={notify} />}
      </main>

      {showReviewConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-confirm-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 id="review-confirm-title" className="text-base font-semibold text-white">
                  Unreviewed items in queue
                </h3>
                <p className="mt-1.5 text-sm text-slate-300">
                  <strong>{pendingCount} game(s)</strong> in the Review Queue will not be synced
                  until reviewed. All other matched games will still sync normally.
                </p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                onClick={() => setShowReviewConfirm(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-sm text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowReviewConfirm(false);
                  setTab('reviews');
                }}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-sm font-medium text-amber-200 hover:bg-amber-500/20"
              >
                Go to Review Queue
              </button>
              <button
                onClick={() => {
                  setShowReviewConfirm(false);
                  void triggerSync(false, rematch);
                }}
                className="rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-sky-500"
              >
                Sync Anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
