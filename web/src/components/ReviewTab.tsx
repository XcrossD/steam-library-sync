import { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, Loader2, Search, X } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { GameItem } from '../types.ts';

interface Props {
  onRefreshStatus: () => void;
  onNotify: (kind: 'success' | 'error', msg: string) => void;
}

interface SearchHit {
  appId: number;
  name: string;
  imageUrl?: string;
}

export function ReviewTab({ onRefreshStatus, onNotify }: Props) {
  const [reviews, setReviews] = useState<GameItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [manualQuery, setManualQuery] = useState<Record<number, string>>({});
  const [manualResults, setManualResults] = useState<Record<number, SearchHit[]>>({});
  const [customAppId, setCustomAppId] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<GameItem[]>('/api/reviews');
      setReviews(data);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load review queue');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    load();
  }, [load]);

  const approve = async (gameId: number, steamAppId: number, steamName?: string, steamImageUrl?: string) => {
    setBusyId(gameId);
    try {
      await apiRequest(`/api/reviews/${gameId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ steamAppId, steamName, steamImageUrl, syncImmediately: true }),
      });
      setReviews((prev) => prev.filter((r) => r.id !== gameId));
      onNotify('success', `Approved and synced "${steamName ?? `App ${steamAppId}`}"`);
      onRefreshStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to approve match');
    } finally {
      setBusyId(null);
    }
  };

  const skip = async (gameId: number) => {
    setBusyId(gameId);
    try {
      await apiRequest(`/api/reviews/${gameId}/skip`, { method: 'POST' });
      setReviews((prev) => prev.filter((r) => r.id !== gameId));
      onNotify('success', 'Marked as skipped / not on Steam');
      onRefreshStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to skip game');
    } finally {
      setBusyId(null);
    }
  };

  const searchManual = async (gameId: number) => {
    const q = (manualQuery[gameId] ?? '').trim();
    if (!q) return;
    try {
      const hits = await apiRequest<SearchHit[]>(`/api/steam/search?q=${encodeURIComponent(q)}`);
      setManualResults((prev) => ({ ...prev, [gameId]: hits }));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Steam search failed');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading review queue...
      </div>
    );
  }

  if (reviews.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-12 text-center">
        <Check className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
        <h3 className="text-lg font-medium text-white">All caught up!</h3>
        <p className="mt-1 text-sm text-slate-400">
          There are no ambiguous game matches waiting for review right now.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {reviews.map((game) => {
        const isBusy = busyId === game.id;
        const candidates = game.candidates ?? [];
        const extraHits = manualResults[game.id] ?? [];

        return (
          <div
            key={game.id}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-3">
                {game.image_url && (
                  <img
                    src={game.image_url}
                    alt={game.title}
                    className="h-12 w-12 rounded-md object-cover"
                  />
                )}
                <div>
                  <span className="inline-block rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                    {game.provider}
                  </span>
                  <h3 className="text-base font-semibold text-white">{game.title}</h3>
                </div>
              </div>
              <button
                onClick={() => skip(game.id)}
                disabled={isBusy}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" /> Not on Steam / Skip
              </button>
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {candidates.map((cand) => (
                <div
                  key={cand.appId}
                  className="flex flex-col justify-between rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <div className="flex gap-2.5">
                    {cand.imageUrl && (
                      <img
                        src={cand.imageUrl}
                        alt={cand.name}
                        className="h-10 w-24 shrink-0 rounded object-cover"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-white">{cand.name}</div>
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span>{Math.round(cand.confidence * 100)}% match</span>
                        <a
                          href={`https://store.steampowered.com/app/${cand.appId}/`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-sky-400 hover:underline"
                        >
                          #{cand.appId} <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => approve(game.id, cand.appId, cand.name, cand.imageUrl)}
                    disabled={isBusy}
                    className="mt-3 w-full rounded-md bg-sky-600 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    Approve & Sync
                  </button>
                </div>
              ))}
            </div>

            {/* Manual search / Custom AppID */}
            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800/80 pt-3">
              <div className="flex flex-1 min-w-[220px] gap-2">
                <input
                  type="text"
                  value={manualQuery[game.id] ?? ''}
                  onChange={(e) =>
                    setManualQuery((p) => ({ ...p, [game.id]: e.target.value }))
                  }
                  placeholder="Search Steam Store manually..."
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <button
                  onClick={() => searchManual(game.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <Search className="h-3.5 w-3.5" /> Search
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="number"
                  value={customAppId[game.id] ?? ''}
                  onChange={(e) =>
                    setCustomAppId((p) => ({ ...p, [game.id]: e.target.value }))
                  }
                  placeholder="Custom AppID"
                  className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <button
                  onClick={() => {
                    const id = Number.parseInt(customAppId[game.id] ?? '', 10);
                    if (Number.isFinite(id) && id > 0) {
                      approve(game.id, id);
                    }
                  }}
                  disabled={isBusy}
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
                >
                  Use ID
                </button>
              </div>
            </div>

            {extraHits.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {extraHits.map((hit) => (
                  <button
                    key={hit.appId}
                    onClick={() => approve(game.id, hit.appId, hit.name, hit.imageUrl)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200 hover:bg-sky-500/20"
                  >
                    {hit.name} (#{hit.appId})
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
