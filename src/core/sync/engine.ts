import type { AppDatabase, GameWithMatch, WishlistOverlap } from '../db/database.js';
import { logger } from '../logger.js';
import { isNonGameTitle, normalizeTitle } from '../matcher/normalizer.js';
import type { IgdbClient } from '../matcher/igdb.js';
import type { SteamMatcher } from '../matcher/steamMatcher.js';
import type { WikidataMatcher } from '../matcher/wikidata.js';
import type { SyncRunSummary, WebhookNotifier } from '../notifications/webhook.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { SteamClient, SteamStoreSession, SteamUserData } from '../providers/steam.js';
import { AuthExpiredError } from '../providers/types.js';

export type SyncPhase =
  | 'idle'
  | 'steam_auth'
  | 'fetching_libraries'
  | 'matching_games'
  | 'syncing_steam'
  | 'finalizing';

export interface SyncProgressStats {
  gamesFetched: number;
  newlyMatched: number;
  autoMatched: number;
  pendingReview: number;
  unmatched: number;
  newlySynced: number;
  wouldSync: number;
  ownedOnSteam: number;
  alreadyIgnored: number;
}

export interface SyncProgress {
  running: boolean;
  runId: number | null;
  dryRun: boolean;
  phase: SyncPhase;
  phaseLabel: string;
  currentItem: string | null;
  completed: number;
  total: number;
  percent: number;
  startedAt: string | null;
  elapsedMs: number;
  etaSeconds: number | null;
  cancelRequested: boolean;
  stats: SyncProgressStats;
}

export interface WishlistRemovalProgress {
  running: boolean;
  completed: number;
  total: number;
  percent: number;
  currentItem: string | null;
  removed: number;
  failed: number;
  elapsedMs: number;
  etaSeconds: number | null;
  cancelRequested: boolean;
  lastError: string | null;
}

export interface SyncOptions {
  dryRun?: boolean;
  source?: string; // 'all' | 'gog' | 'epic' | ...
  rematch?: boolean;
  trigger?: string;
  onProgress?: (progress: SyncProgress) => void;
}

export interface SteamSyncPort {
  getStatus(): { connected: boolean };
  getStoreSession(): Promise<SteamStoreSession>;
  fetchUserData(storeSession: SteamStoreSession): Promise<SteamUserData>;
  markPlayedOnAnotherPlatform(storeSession: SteamStoreSession, appId: number): Promise<void>;
  undoIgnore(storeSession: SteamStoreSession, appId: number): Promise<void>;
  removeFromWishlist(
    storeSession: SteamStoreSession,
    appId: number,
  ): Promise<{ removed: boolean; wishlistCount?: number }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emptyStats(): SyncProgressStats {
  return {
    gamesFetched: 0,
    newlyMatched: 0,
    autoMatched: 0,
    pendingReview: 0,
    unmatched: 0,
    newlySynced: 0,
    wouldSync: 0,
    ownedOnSteam: 0,
    alreadyIgnored: 0,
  };
}

function idleProgress(): SyncProgress {
  return {
    running: false,
    runId: null,
    dryRun: false,
    phase: 'idle',
    phaseLabel: 'Idle',
    currentItem: null,
    completed: 0,
    total: 0,
    percent: 0,
    startedAt: null,
    elapsedMs: 0,
    etaSeconds: null,
    cancelRequested: false,
    stats: emptyStats(),
  };
}

function idleWishlistProgress(): WishlistRemovalProgress {
  return {
    running: false,
    completed: 0,
    total: 0,
    percent: 0,
    currentItem: null,
    removed: 0,
    failed: 0,
    elapsedMs: 0,
    etaSeconds: null,
    cancelRequested: false,
    lastError: null,
  };
}

export class SyncEngine {
  private running = false;
  private cancelRequested = false;
  private runStartedMs = 0;
  private phaseStartedMs = 0;
  private progress: SyncProgress = idleProgress();

  private wishlistRunning = false;
  private wishlistCancelRequested = false;
  private wishlistStartedMs = 0;
  private wishlistProgress: WishlistRemovalProgress = idleWishlistProgress();

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly steam: SteamClient | SteamSyncPort,
    private readonly matcher: SteamMatcher,
    private readonly notifier: WebhookNotifier,
    private readonly steamPostDelayMs = 600,
    private readonly wikidata?: WikidataMatcher,
    private readonly igdb?: IgdbClient,
  ) {}

  isRunning(): boolean {
    return this.running;
  }

  requestCancel(): boolean {
    if (!this.running) return false;
    this.cancelRequested = true;
    this.progress.cancelRequested = true;
    return true;
  }

  getProgress(): SyncProgress {
    const elapsedMs = this.running && this.runStartedMs > 0 ? Date.now() - this.runStartedMs : 0;
    let etaSeconds: number | null = null;
    if (
      this.running &&
      (this.progress.phase === 'fetching_libraries' ||
        this.progress.phase === 'matching_games' ||
        this.progress.phase === 'syncing_steam') &&
      this.progress.completed > 0 &&
      this.progress.total > this.progress.completed &&
      this.phaseStartedMs > 0
    ) {
      const phaseElapsedMs = Date.now() - this.phaseStartedMs;
      const avgMsPerItem = phaseElapsedMs / this.progress.completed;
      const remaining = this.progress.total - this.progress.completed;
      etaSeconds = Math.max(0, Math.round((avgMsPerItem * remaining) / 1000));
    }

    const percent =
      this.progress.total > 0
        ? Math.min(100, Math.round((this.progress.completed / this.progress.total) * 100))
        : 0;

    return {
      ...this.progress,
      percent,
      elapsedMs,
      etaSeconds,
      cancelRequested: this.cancelRequested,
      stats: { ...this.progress.stats },
    };
  }

  private updatePhase(
    phase: SyncPhase,
    phaseLabel: string,
    completed: number,
    total: number,
    currentItem: string | null,
    onProgress?: (progress: SyncProgress) => void,
  ): void {
    if (this.progress.phase !== phase) {
      this.phaseStartedMs = Date.now();
    }
    this.progress.phase = phase;
    this.progress.phaseLabel = phaseLabel;
    this.progress.completed = completed;
    this.progress.total = total;
    this.progress.currentItem = currentItem;
    if (onProgress) {
      onProgress(this.getProgress());
    }
  }

  async runSync(options: SyncOptions = {}): Promise<SyncRunSummary> {
    if (this.running) {
      throw new Error('A sync is already in progress. Please wait for it to finish.');
    }

    this.running = true;
    this.cancelRequested = false;
    this.runStartedMs = Date.now();
    this.phaseStartedMs = this.runStartedMs;

    const settings = this.db.getSettings();
    const dryRun = options.dryRun ?? settings.dryRunDefault;
    const trigger = options.trigger ?? 'manual';
    const sourceFilter = (options.source ?? 'all').toLowerCase();
    const rematch = options.rematch ?? false;
    const onProgress = options.onProgress;

    const runId = this.db.createSyncRun(trigger, dryRun);
    const startedAt = new Date().toISOString();

    this.progress = {
      running: true,
      runId,
      dryRun,
      phase: 'steam_auth',
      phaseLabel: 'Connecting to Steam & loading library/wishlist...',
      currentItem: null,
      completed: 0,
      total: 0,
      percent: 0,
      startedAt,
      elapsedMs: 0,
      etaSeconds: null,
      cancelRequested: false,
      stats: emptyStats(),
    };
    onProgress?.(this.getProgress());

    const summary: SyncRunSummary = {
      runId,
      trigger,
      dryRun,
      rematch,
      startedAt,
      finishedAt: startedAt,
      providersChecked: [],
      gamesFetched: 0,
      newlyMatched: 0,
      newlySynced: 0,
      wouldSync: 0,
      ownedOnSteam: 0,
      alreadyIgnored: 0,
      pendingReview: 0,
      unmatched: 0,
      wishlistOverlaps: [],
      authErrors: [],
      errors: [],
    };

    try {
      // 1. Authenticate with Steam and fetch current owned/ignored/wishlist state
      let storeSession: SteamStoreSession | null = null;
      let steamData: SteamUserData | null = null;

      try {
        storeSession = await this.steam.getStoreSession();
        steamData = await this.steam.fetchUserData(storeSession);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof AuthExpiredError) {
          summary.authErrors.push({ provider: 'steam', message });
          await this.notifier.sendAuthExpiredAlert('steam', message);
        } else {
          summary.errors.push(`Steam error: ${message}`);
        }
        summary.finishedAt = new Date().toISOString();
        this.db.finishSyncRun(runId, 'failed', summary, message);
        await this.notifier.sendSyncSummary(summary);
        return summary;
      }

      // 2. Fetch libraries from connected source providers
      const providers =
        sourceFilter === 'all'
          ? this.registry.getConnected()
          : this.registry.list().filter((p) => p.id === sourceFilter);

      let providerIndex = 0;
      for (const provider of providers) {
        if (this.cancelRequested) break;
        const baseFetched = summary.gamesFetched;
        let lastStage = '';
        let prevTotal = 0;

        this.phaseStartedMs = Date.now();
        this.updatePhase(
          'fetching_libraries',
          `Fetching library from ${provider.displayName}...`,
          0,
          0,
          provider.displayName,
          onProgress,
        );
        summary.providersChecked.push(provider.id);
        try {
          const games = await provider.fetchOwnedGames((p) => {
            if (p.stage !== lastStage || (prevTotal === 0 && p.total > 0)) {
              lastStage = p.stage;
              this.phaseStartedMs = Date.now();
            }
            prevTotal = p.total;
            this.progress.stats.gamesFetched = baseFetched + p.itemsSoFar;
            this.updatePhase(
              'fetching_libraries',
              p.stage,
              p.completed,
              p.total,
              p.detail ?? provider.displayName,
              onProgress,
            );
          });
          summary.gamesFetched += games.length;
          this.progress.stats.gamesFetched = summary.gamesFetched;
          for (const game of games) {
            this.db.upsertGame(game, normalizeTitle(game.title));
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof AuthExpiredError) {
            summary.authErrors.push({ provider: provider.id, message });
            await this.notifier.sendAuthExpiredAlert(provider.id, message);
          } else {
            summary.errors.push(`${provider.displayName} fetch failed: ${message}`);
            logger.error(`${provider.displayName} fetch failed`, err);
          }
        }
        providerIndex += 1;
        this.updatePhase(
          'fetching_libraries',
          `Fetched library from ${provider.displayName}`,
          providerIndex,
          providers.length,
          provider.displayName,
          onProgress,
        );
      }

      // 3. Match unmatched / new games against Steam Store
      const allGames = this.db.listGames(
        sourceFilter === 'all' ? undefined : { provider: sourceFilter },
      );
      const unmatchedCutoffMs = Date.now() - settings.rematchUnmatchedDays * 24 * 60 * 60 * 1000;

      const gamesToMatch = allGames.filter(
        (game) =>
          game.status === null ||
          (rematch && (game.status === 'unmatched' || game.status === 'pending_review')) ||
          (game.status === 'unmatched' &&
            game.matched_at !== null &&
            Date.parse(game.matched_at) < unmatchedCutoffMs),
      );

      let matchedCount = 0;
      if (gamesToMatch.length > 0 && !this.cancelRequested) {
        // Layer 0: Auto-skip obvious non-game extras (Goodie Packs, Dev Kits, ModKits, Soundtracks, etc.)
        const candidateGames: GameWithMatch[] = [];
        for (const game of gamesToMatch) {
          if (isNonGameTitle(game.title)) {
            this.db.saveMatch({
              gameId: game.id,
              steamAppId: null,
              steamName: null,
              confidence: 0,
              status: 'skipped',
            });
            logger.debug(`Auto-skipped non-game item: "${game.title}"`);
          } else {
            candidateGames.push(game);
          }
        }

        // Layer 1: Bulk Wikidata cross-store lookup (GOG slugs & unambiguous labels/aliases)
        let remainingToMatch = candidateGames;
        if (this.wikidata && candidateGames.length > 0 && !this.cancelRequested) {
          this.updatePhase(
            'matching_games',
            'Looking up cross-store IDs on Wikidata...',
            0,
            0,
            `${candidateGames.length} game(s)`,
            onProgress,
          );
          const wdMatches = await this.wikidata.lookupBatch(
            candidateGames.map((g) => ({
              id: g.id,
              provider: g.provider,
              title: g.title,
              storeUrl: g.store_url,
            })),
          );
          if (wdMatches.size > 0) {
            remainingToMatch = [];
            for (const game of candidateGames) {
              const hit = wdMatches.get(game.id);
              if (hit) {
                this.db.saveMatch({
                  gameId: game.id,
                  steamAppId: hit.steamAppId,
                  steamName: hit.steamName,
                  confidence: 1.0,
                  status: 'auto_matched',
                });
                summary.newlyMatched += 1;
                this.progress.stats.newlyMatched = summary.newlyMatched;
                this.progress.stats.autoMatched += 1;
              } else {
                remainingToMatch.push(game);
              }
            }
          }
        }

        // Layer 2 & 3: Optional IGDB v4 lookup, then Steam Store search fallback
        if (remainingToMatch.length > 0 && !this.cancelRequested) {
          this.updatePhase(
            'matching_games',
            'Matching games on Steam Store',
            0,
            remainingToMatch.length,
            remainingToMatch[0].title,
            onProgress,
          );

          for (const game of remainingToMatch) {
            if (this.cancelRequested) break;
            this.progress.currentItem = game.title;
            try {
              let resolvedByIgdb = false;
              if (this.igdb?.isConfigured()) {
                const igdbHit = await this.igdb.matchGame({
                  provider: game.provider,
                  externalId: game.external_id,
                  title: game.title,
                });
                if (igdbHit) {
                  this.db.saveMatch({
                    gameId: game.id,
                    steamAppId: igdbHit.steamAppId,
                    steamName: igdbHit.steamName,
                    confidence: igdbHit.confidence,
                    status: 'auto_matched',
                  });
                  summary.newlyMatched += 1;
                  this.progress.stats.newlyMatched = summary.newlyMatched;
                  this.progress.stats.autoMatched += 1;
                  resolvedByIgdb = true;
                }
              }

              if (!resolvedByIgdb) {
                const outcome = await this.matcher.match(game.title, settings.autoSyncConfidence);
                this.db.saveMatch({
                  gameId: game.id,
                  steamAppId: outcome.bestMatch?.appId ?? null,
                  steamName: outcome.bestMatch?.name ?? null,
                  steamImageUrl: outcome.bestMatch?.imageUrl ?? null,
                  confidence: outcome.confidence,
                  status: outcome.status,
                  candidates: outcome.candidates,
                });
                summary.newlyMatched += 1;
                this.progress.stats.newlyMatched = summary.newlyMatched;
                if (outcome.status === 'auto_matched') {
                  this.progress.stats.autoMatched += 1;
                } else if (outcome.status === 'pending_review') {
                  this.progress.stats.pendingReview += 1;
                } else {
                  this.progress.stats.unmatched += 1;
                }
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              summary.errors.push(`Match failed for "${game.title}": ${message}`);
              logger.warn(`Match failed for "${game.title}": ${message}`);
            }
            matchedCount += 1;
            this.updatePhase(
              'matching_games',
              'Matching games on Steam Store',
              matchedCount,
              remainingToMatch.length,
              game.title,
              onProgress,
            );
          }
        }
      }

      // 4. Reload games, compute wishlist overlaps, and apply Steam flags
      const refreshedGames = this.db.listGames();
      const overlapsMap = new Map<number, WishlistOverlap>();
      const gamesToApply: GameWithMatch[] = [];

      for (const game of refreshedGames) {
        if (
          game.steam_app_id &&
          game.status !== 'skipped' &&
          game.status !== 'unmatched' &&
          steamData.wishlist.has(game.steam_app_id)
        ) {
          overlapsMap.set(game.steam_app_id, {
            gameId: game.id,
            provider: game.provider,
            title: game.title,
            steamAppId: game.steam_app_id,
            steamName: game.steam_name ?? game.title,
            steamImageUrl: game.steam_image_url,
            status: game.status,
          });
        }

        if (game.status === 'pending_review') {
          summary.pendingReview += 1;
          continue;
        }
        if (game.status === 'unmatched') {
          summary.unmatched += 1;
          continue;
        }
        if (game.status === 'owned_on_steam') {
          summary.ownedOnSteam += 1;
          continue;
        }
        if (game.status === 'already_ignored') {
          summary.alreadyIgnored += 1;
          continue;
        }

        if ((game.status === 'auto_matched' || game.status === 'approved') && game.steam_app_id) {
          gamesToApply.push(game);
        }
      }

      this.progress.stats.ownedOnSteam = summary.ownedOnSteam;
      this.progress.stats.alreadyIgnored = summary.alreadyIgnored;

      if (gamesToApply.length > 0 && !this.cancelRequested) {
        let appliedCount = 0;
        const applyLabel = dryRun
          ? 'Evaluating matches against Steam library'
          : 'Marking games on Steam as "Played on another platform"';

        this.updatePhase(
          'syncing_steam',
          applyLabel,
          0,
          gamesToApply.length,
          gamesToApply[0].title,
          onProgress,
        );

        const syncedInThisRun = new Set<number>();
        const wouldSyncInThisRun = new Set<number>();

        for (const game of gamesToApply) {
          if (this.cancelRequested) break;
          const appId = game.steam_app_id!;
          this.progress.currentItem = game.title;

          if (steamData.ownedApps.has(appId)) {
            this.db.updateMatchStatus(game.id, 'owned_on_steam');
            summary.ownedOnSteam += 1;
            this.progress.stats.ownedOnSteam = summary.ownedOnSteam;
          } else if (steamData.ignoredApps.has(appId)) {
            this.db.updateMatchStatus(game.id, 'already_ignored');
            summary.alreadyIgnored += 1;
            this.progress.stats.alreadyIgnored = summary.alreadyIgnored;
          } else if (dryRun) {
            if (!wouldSyncInThisRun.has(appId)) {
              wouldSyncInThisRun.add(appId);
              summary.wouldSync += 1;
              this.progress.stats.wouldSync = summary.wouldSync;
            }
          } else if (syncedInThisRun.has(appId)) {
            // Same Steam AppID already marked earlier in this run (e.g. owned on both GOG & Epic)
            this.db.updateMatchStatus(game.id, 'synced', {
              syncedToSteamAt: new Date().toISOString(),
              error: null,
            });
          } else {
            try {
              if (this.steamPostDelayMs > 0 && summary.newlySynced > 0) {
                await sleep(this.steamPostDelayMs);
              }
              await this.steam.markPlayedOnAnotherPlatform(storeSession, appId);
              syncedInThisRun.add(appId);
              const nowIso = new Date().toISOString();
              this.db.updateMatchStatus(game.id, 'synced', { syncedToSteamAt: nowIso, error: null });
              summary.newlySynced += 1;
              this.progress.stats.newlySynced = summary.newlySynced;
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              this.db.updateMatchStatus(game.id, game.status!, { error: message });
              if (err instanceof AuthExpiredError) {
                summary.authErrors.push({ provider: 'steam', message });
                await this.notifier.sendAuthExpiredAlert('steam', message);
                break;
              }
              summary.errors.push(
                `Steam sync failed for "${game.title}" (${appId}): ${message}`,
              );
            }
          }

          appliedCount += 1;
          this.updatePhase(
            'syncing_steam',
            applyLabel,
            appliedCount,
            gamesToApply.length,
            game.title,
            onProgress,
          );
        }
      }

      // 5. Finalize & save wishlist overlaps
      this.updatePhase(
        'finalizing',
        'Computing wishlist overlaps & saving summary...',
        1,
        1,
        null,
        onProgress,
      );

      summary.wishlistOverlaps = Array.from(overlapsMap.values());
      this.db.replaceWishlistOverlaps(summary.wishlistOverlaps);

      summary.finishedAt = new Date().toISOString();
      const cancelled = this.cancelRequested;
      const status = cancelled
        ? 'failed'
        : summary.authErrors.length > 0
          ? 'failed'
          : 'completed';
      const errorMsg = cancelled ? 'Cancelled by user' : summary.errors[0] ?? null;

      this.db.finishSyncRun(runId, status, summary, errorMsg);
      if (!cancelled) {
        await this.notifier.sendSyncSummary(summary);
      }
      return summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      summary.errors.push(message);
      summary.finishedAt = new Date().toISOString();
      this.db.finishSyncRun(runId, 'failed', summary, message);
      logger.error('Sync run failed', err);
      throw err;
    } finally {
      this.running = false;
      this.cancelRequested = false;
      this.runStartedMs = 0;
      this.phaseStartedMs = 0;
      this.progress = idleProgress();
    }
  }

  async approveMatch(input: {
    gameId: number;
    steamAppId: number;
    steamName?: string;
    steamImageUrl?: string;
    syncImmediately?: boolean;
  }): Promise<GameWithMatch> {
    const existing = this.db.getGameById(input.gameId);
    if (!existing) {
      throw new Error(`Game ${input.gameId} not found`);
    }

    this.db.saveMatch({
      gameId: input.gameId,
      steamAppId: input.steamAppId,
      steamName: input.steamName ?? existing.steam_name ?? existing.title,
      steamImageUrl: input.steamImageUrl ?? existing.steam_image_url,
      confidence: 1.0,
      status: 'approved',
    });

    if (input.syncImmediately && this.steam.getStatus().connected) {
      try {
        const session = await this.steam.getStoreSession();
        await this.steam.markPlayedOnAnotherPlatform(session, input.steamAppId);
        this.db.updateMatchStatus(input.gameId, 'synced', {
          syncedToSteamAt: new Date().toISOString(),
          error: null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db.updateMatchStatus(input.gameId, 'approved', { error: message });
        logger.warn(`Approved match saved, but immediate Steam sync failed: ${message}`);
      }
    }

    return this.db.getGameById(input.gameId)!;
  }

  skipMatch(gameId: number): GameWithMatch {
    const existing = this.db.getGameById(gameId);
    if (!existing) {
      throw new Error(`Game ${gameId} not found`);
    }
    this.db.saveMatch({
      gameId,
      steamAppId: existing.steam_app_id,
      steamName: existing.steam_name,
      steamImageUrl: existing.steam_image_url,
      confidence: existing.confidence ?? 0,
      status: 'skipped',
    });
    return this.db.getGameById(gameId)!;
  }

  async undoByGameId(gameId: number): Promise<GameWithMatch> {
    const existing = this.db.getGameById(gameId);
    if (!existing || !existing.steam_app_id) {
      throw new Error(`Game ${gameId} does not have a synced Steam AppID.`);
    }
    const session = await this.steam.getStoreSession();
    await this.steam.undoIgnore(session, existing.steam_app_id);
    this.db.updateMatchStatus(gameId, 'undone', { error: null });
    return this.db.getGameById(gameId)!;
  }

  async undoByAppId(appId: number): Promise<number> {
    const session = await this.steam.getStoreSession();
    await this.steam.undoIgnore(session, appId);
    const matching = this.db.getGamesBySteamAppId(appId);
    for (const game of matching) {
      this.db.updateMatchStatus(game.id, 'undone', { error: null });
    }
    return matching.length;
  }

  async removeFromWishlist(
    appId: number,
  ): Promise<{ appId: number; removed: boolean; wishlistCount?: number }> {
    const session = await this.steam.getStoreSession();
    const res = await this.steam.removeFromWishlist(session, appId);
    this.db.removeWishlistOverlap(appId);
    return { appId, removed: res.removed, wishlistCount: res.wishlistCount };
  }

  isWishlistRemovalRunning(): boolean {
    return this.wishlistRunning;
  }

  requestCancelWishlistRemoval(): boolean {
    if (!this.wishlistRunning) return false;
    this.wishlistCancelRequested = true;
    this.wishlistProgress.cancelRequested = true;
    return true;
  }

  getWishlistRemovalProgress(): WishlistRemovalProgress {
    const elapsedMs =
      this.wishlistRunning && this.wishlistStartedMs > 0
        ? Date.now() - this.wishlistStartedMs
        : 0;
    let etaSeconds: number | null = null;
    if (
      this.wishlistRunning &&
      this.wishlistProgress.completed > 0 &&
      this.wishlistProgress.total > this.wishlistProgress.completed &&
      this.wishlistStartedMs > 0
    ) {
      const avgMs = elapsedMs / this.wishlistProgress.completed;
      const remaining = this.wishlistProgress.total - this.wishlistProgress.completed;
      etaSeconds = Math.max(0, Math.round((avgMs * remaining) / 1000));
    }
    const percent =
      this.wishlistProgress.total > 0
        ? Math.min(
            100,
            Math.round((this.wishlistProgress.completed / this.wishlistProgress.total) * 100),
          )
        : 0;
    return {
      ...this.wishlistProgress,
      percent,
      elapsedMs,
      etaSeconds,
      cancelRequested: this.wishlistCancelRequested,
    };
  }

  async removeAllWishlistOverlaps(
    onProgress?: (progress: WishlistRemovalProgress) => void,
  ): Promise<{
    removed: number[];
    failed: { appId: number; error: string }[];
    cancelled: boolean;
  }> {
    if (this.wishlistRunning) {
      throw new Error('Wishlist removal is already in progress.');
    }

    const overlaps = this.db.getWishlistOverlaps();
    const removed: number[] = [];
    const failed: { appId: number; error: string }[] = [];
    if (overlaps.length === 0) return { removed, failed, cancelled: false };

    this.wishlistRunning = true;
    this.wishlistCancelRequested = false;
    this.wishlistStartedMs = Date.now();
    this.wishlistProgress = {
      running: true,
      completed: 0,
      total: overlaps.length,
      percent: 0,
      currentItem: overlaps[0].steamName,
      removed: 0,
      failed: 0,
      elapsedMs: 0,
      etaSeconds: null,
      cancelRequested: false,
      lastError: null,
    };
    onProgress?.(this.getWishlistRemovalProgress());

    try {
      const session = await this.steam.getStoreSession();
      for (let i = 0; i < overlaps.length; i += 1) {
        if (this.wishlistCancelRequested) break;
        const item = overlaps[i];
        this.wishlistProgress.currentItem = item.steamName;

        if (i > 0 && this.steamPostDelayMs > 0) {
          await sleep(Math.min(this.steamPostDelayMs, 400));
        }

        try {
          await this.steam.removeFromWishlist(session, item.steamAppId);
          this.db.removeWishlistOverlap(item.steamAppId);
          removed.push(item.steamAppId);
          this.wishlistProgress.removed = removed.length;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          failed.push({ appId: item.steamAppId, error: message });
          this.wishlistProgress.failed = failed.length;
          this.wishlistProgress.lastError = message;
          if (err instanceof AuthExpiredError) break;
        }

        this.wishlistProgress.completed = i + 1;
        onProgress?.(this.getWishlistRemovalProgress());
      }
      return { removed, failed, cancelled: this.wishlistCancelRequested };
    } finally {
      this.wishlistRunning = false;
      this.wishlistCancelRequested = false;
      this.wishlistStartedMs = 0;
      this.wishlistProgress = idleWishlistProgress();
    }
  }
}
