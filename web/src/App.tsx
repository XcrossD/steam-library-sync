import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Gamepad2,
  LayoutDashboard,
  Library,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { apiRequest } from './api.ts';
import { ConnectionsTab } from './components/ConnectionsTab.tsx';
import { LibraryTab } from './components/LibraryTab.tsx';
import { ReviewTab } from './components/ReviewTab.tsx';
import { SettingsTab } from './components/SettingsTab.tsx';
import type { AppStatusResponse, SyncRunRecord, SyncRunSummary } from './types.ts';

type TabId = 'dashboard' | 'connections' | 'reviews' | 'library' | 'settings';

export default function App() {
  const [tab, setTab] = useState<TabId>('dashboard');
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [runs, setRuns] = useState<SyncRunRecord[]>([]);
  const [source, setSource] = useState<'all' | 'gog' | 'epic'>('all');
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; msg: string } | null>(null);

  const notify = useCallback((kind: 'success' | 'error', msg: string) => {
    setToast({ kind, msg });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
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
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to reach API');
    }
  }, [notify]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const triggerSync = async (dryRun: boolean) => {
    setSyncing(true);
    try {
      const summary = await apiRequest<SyncRunSummary>('/api/sync', {
        method: 'POST',
        body: JSON.stringify({ dryRun, source }),
      });
      if (summary.authErrors.length > 0) {
        notify('error', `Re-auth required: ${summary.authErrors.map((e) => e.provider).join(', ')}`);
      } else if (dryRun) {
        notify(
          'success',
          `Dry run complete: ${summary.wouldSync} would sync, ${summary.pendingReview} need review.`,
        );
      } else {
        notify(
          'success',
          `Sync complete: ${summary.newlySynced} synced, ${summary.wishlistOverlaps.length} wishlist overlap(s).`,
        );
      }
      await refresh();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const pendingCount = status?.counts.pending_review ?? 0;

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
            {(status?.wishlistOverlaps.length ?? 0) > 0 && (
              <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5">
                <div className="flex items-center gap-2 text-amber-300">
                  <AlertTriangle className="h-5 w-5" />
                  <h2 className="font-semibold">
                    Steam Wishlist Overlaps ({status!.wishlistOverlaps.length}) — You Already Own These!
                  </h2>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {status!.wishlistOverlaps.map((w) => (
                    <a
                      key={w.steamAppId}
                      href={`https://store.steampowered.com/app/${w.steamAppId}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between rounded-lg border border-amber-500/20 bg-slate-950/60 px-3 py-2 text-sm hover:border-amber-400/50"
                    >
                      <span className="truncate font-medium text-white">{w.steamName}</span>
                      <span className="ml-2 inline-flex shrink-0 items-center gap-1 text-xs text-amber-300">
                        {w.provider.toUpperCase()} <ExternalLink className="h-3 w-3" />
                      </span>
                    </a>
                  ))}
                </div>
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
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
              <div>
                <h2 className="text-base font-semibold text-white">Run Library Sync</h2>
                <p className="text-xs text-slate-400">
                  {status?.scheduler.enabled && status.scheduler.nextRun
                    ? `Auto-sync enabled (${status.scheduler.expression}) • Next: ${new Date(status.scheduler.nextRun).toLocaleString()}`
                    : 'Auto-sync scheduler is off (configure in Settings or use external cron).'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value as 'all' | 'gog' | 'epic')}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="all">All Connected Stores</option>
                  <option value="gog">GOG Only</option>
                  <option value="epic">Epic Only</option>
                </select>
                <button
                  onClick={() => triggerSync(true)}
                  disabled={syncing || status?.syncRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  <Play className="h-4 w-4" /> Dry Run
                </button>
                <button
                  onClick={() => triggerSync(false)}
                  disabled={syncing || status?.syncRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {syncing || status?.syncRunning ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Sync Now
                </button>
              </div>
            </section>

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
    </div>
  );
}
