import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, Search, Trash2, Undo2 } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { GameItem } from '../types.ts';

interface Props {
  onRefreshStatus: () => void;
  onNotify: (kind: 'success' | 'error', msg: string) => void;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  synced: { label: 'Synced', cls: 'bg-emerald-500/15 text-emerald-300' },
  owned_on_steam: { label: 'Owned on Steam', cls: 'bg-sky-500/15 text-sky-300' },
  already_ignored: { label: 'Already Ignored', cls: 'bg-slate-700/60 text-slate-300' },
  pending_review: { label: 'Needs Review', cls: 'bg-amber-500/15 text-amber-300' },
  auto_matched: { label: 'Queued', cls: 'bg-indigo-500/15 text-indigo-300' },
  approved: { label: 'Approved', cls: 'bg-indigo-500/15 text-indigo-300' },
  unmatched: { label: 'Unmatched', cls: 'bg-slate-800 text-slate-400' },
  skipped: { label: 'Skipped', cls: 'bg-slate-800 text-slate-500' },
  undone: { label: 'Undone', cls: 'bg-rose-500/15 text-rose-300' },
};

export function LibraryTab({ onRefreshStatus, onNotify }: Props) {
  const [games, setGames] = useState<GameItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [provider, setProvider] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [wishlistOnly, setWishlistOnly] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [unwishlistingId, setUnwishlistingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (provider !== 'all') params.set('provider', provider);
      if (status !== 'all') params.set('status', status);
      if (search.trim()) params.set('search', search.trim());
      if (wishlistOnly) params.set('wishlistOnly', 'true');
      const data = await apiRequest<GameItem[]>(`/api/games?${params.toString()}`);
      setGames(data);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load library');
    } finally {
      setLoading(false);
    }
  }, [provider, status, search, wishlistOnly, onNotify]);

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  const handleUndo = async (game: GameItem) => {
    setBusyId(game.id);
    try {
      await apiRequest(`/api/games/${game.id}/undo`, { method: 'POST' });
      onNotify('success', `Removed Steam flag for "${game.steam_name ?? game.title}"`);
      await load();
      onRefreshStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to undo Steam flag');
    } finally {
      setBusyId(null);
    }
  };

  const handleUnwishlist = async (game: GameItem) => {
    if (!game.steam_app_id) return;
    setUnwishlistingId(game.steam_app_id);
    try {
      await apiRequest(`/api/wishlist/${game.steam_app_id}`, { method: 'DELETE' });
      onNotify('success', `Removed "${game.steam_name ?? game.title}" from Steam Wishlist`);
      await load();
      onRefreshStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to remove from Steam Wishlist');
    } finally {
      setUnwishlistingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title or Steam AppID..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        >
          <option value="all">All Stores</option>
          <option value="gog">GOG</option>
          <option value="epic">Epic Games</option>
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        >
          <option value="all">All Statuses</option>
          <option value="synced">Synced</option>
          <option value="owned_on_steam">Owned on Steam</option>
          <option value="already_ignored">Already Ignored</option>
          <option value="pending_review">Needs Review</option>
          <option value="unmatched">Unmatched</option>
          <option value="skipped">Skipped</option>
          <option value="undone">Undone</option>
        </select>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={wishlistOnly}
            onChange={(e) => setWishlistOnly(e.target.checked)}
            className="rounded border-slate-600 bg-slate-950 text-sky-500"
          />
          Wishlist overlaps only
        </label>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-slate-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading library...
          </div>
        ) : games.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            No games match your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-3">Game</th>
                  <th className="px-4 py-3">Store</th>
                  <th className="px-4 py-3">Steam Match</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {games.map((game) => {
                  const badge = STATUS_BADGE[game.status ?? 'unmatched'] ?? {
                    label: game.status ?? 'Pending',
                    cls: 'bg-slate-800 text-slate-400',
                  };
                  return (
                    <tr key={game.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-medium text-white">
                        <div className="flex items-center gap-2">
                          <span>{game.title}</span>
                          {game.on_wishlist && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              On Wishlist
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-xs uppercase text-slate-300">
                          {game.provider}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {game.steam_app_id ? (
                          <a
                            href={`https://store.steampowered.com/app/${game.steam_app_id}/`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                          >
                            {game.steam_name ?? `App ${game.steam_app_id}`}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {game.on_wishlist && game.steam_app_id && (
                            <button
                              onClick={() => handleUnwishlist(game)}
                              disabled={unwishlistingId === game.steam_app_id}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 px-2.5 py-1 text-xs text-amber-200 hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-50"
                            >
                              {unwishlistingId === game.steam_app_id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                              Unwishlist
                            </button>
                          )}
                          {game.status === 'synced' && game.steam_app_id && (
                            <button
                              onClick={() => handleUndo(game)}
                              disabled={busyId === game.id}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                            >
                              <Undo2 className="h-3 w-3" /> Undo
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
