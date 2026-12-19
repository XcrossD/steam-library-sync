import type { AppDatabase, GameWithMatch, WishlistOverlap } from '../db/database.js';
import { logger } from '../logger.js';
import { normalizeTitle } from '../matcher/normalizer.js';
import type { SteamMatcher } from '../matcher/steamMatcher.js';
import type { SyncRunSummary, WebhookNotifier } from '../notifications/webhook.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { SteamClient, SteamStoreSession, SteamUserData } from '../providers/steam.js';
import { AuthExpiredError } from '../providers/types.js';

export interface SyncOptions {
  dryRun?: boolean;
  source?: string; // 'all' | 'gog' | 'epic' | ...
  rematch?: boolean;
  trigger?: string;
}

export interface SteamSyncPort {
  getStatus(): { connected: boolean };
  getStoreSession(): Promise<SteamStoreSession>;
  fetchUserData(storeSession: SteamStoreSession): Promise<SteamUserData>;
  markPlayedOnAnotherPlatform(storeSession: SteamStoreSession, appId: number): Promise<void>;
  undoIgnore(storeSession: SteamStoreSession, appId: number): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SyncEngine {
  private running = false;

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly steam: SteamClient | SteamSyncPort,
    private readonly matcher: SteamMatcher,
    private readonly notifier: WebhookNotifier,
    private readonly steamPostDelayMs = 600,
  ) {}

  isRunning(): boolean {
    return this.running;
  }

  async runSync(options: SyncOptions = {}): Promise<SyncRunSummary> {
    if (this.running) {
      throw new Error('A sync is already in progress. Please wait for it to finish.');
    }

    this.running = true;
    const settings = this.db.getSettings();
    const dryRun = options.dryRun ?? settings.dryRunDefault;
    const trigger = options.trigger ?? 'manual';
    const sourceFilter = (options.source ?? 'all').toLowerCase();
    const rematch = options.rematch ?? false;

    const runId = this.db.createSyncRun(trigger, dryRun);
    const startedAt = new Date().toISOString();

    const summary: SyncRunSummary = {
      runId,
      trigger,
      dryRun,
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

      for (const provider of providers) {
        summary.providersChecked.push(provider.id);
        try {
          const games = await provider.fetchOwnedGames();
          summary.gamesFetched += games.length;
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
      }

      // 3. Match unmatched / new games against Steam Store
      const allGames = this.db.listGames(
        sourceFilter === 'all' ? undefined : { provider: sourceFilter },
      );
      const unmatchedCutoffMs = Date.now() - settings.rematchUnmatchedDays * 24 * 60 * 60 * 1000;

      for (const game of allGames) {
        const needsMatch =
          game.status === null ||
          (rematch && (game.status === 'unmatched' || game.status === 'pending_review')) ||
          (game.status === 'unmatched' &&
            game.matched_at !== null &&
            Date.parse(game.matched_at) < unmatchedCutoffMs);

        if (!needsMatch) continue;

        try {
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
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          summary.errors.push(`Match failed for "${game.title}": ${message}`);
          logger.warn(`Match failed for "${game.title}": ${message}`);
        }
      }

      // 4. Reload games and apply Steam flags for auto_matched / approved items
      const refreshedGames = this.db.listGames();
      const overlapsMap = new Map<number, WishlistOverlap>();

      for (const game of refreshedGames) {
        // Track active wishlist overlaps across all matched games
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

        // Only process items queued for syncing (auto_matched / approved)
        if (game.status !== 'auto_matched' && game.status !== 'approved') {
          continue;
        }
        if (!game.steam_app_id) continue;

        if (steamData.ownedApps.has(game.steam_app_id)) {
          this.db.updateMatchStatus(game.id, 'owned_on_steam');
          summary.ownedOnSteam += 1;
          continue;
        }

        if (steamData.ignoredApps.has(game.steam_app_id)) {
          this.db.updateMatchStatus(game.id, 'already_ignored');
          summary.alreadyIgnored += 1;
          continue;
        }

        if (dryRun) {
          summary.wouldSync += 1;
          continue;
        }

        try {
          if (this.steamPostDelayMs > 0 && summary.newlySynced > 0) {
            await sleep(this.steamPostDelayMs);
          }
          await this.steam.markPlayedOnAnotherPlatform(storeSession, game.steam_app_id);
          const nowIso = new Date().toISOString();
          this.db.updateMatchStatus(game.id, 'synced', { syncedToSteamAt: nowIso, error: null });
          summary.newlySynced += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.db.updateMatchStatus(game.id, game.status, { error: message });
          if (err instanceof AuthExpiredError) {
            summary.authErrors.push({ provider: 'steam', message });
            await this.notifier.sendAuthExpiredAlert('steam', message);
            break;
          }
          summary.errors.push(`Steam sync failed for "${game.title}" (${game.steam_app_id}): ${message}`);
        }
      }

      summary.wishlistOverlaps = Array.from(overlapsMap.values());
      this.db.replaceWishlistOverlaps(summary.wishlistOverlaps);

      summary.finishedAt = new Date().toISOString();
      const status = summary.authErrors.length > 0 ? 'failed' : 'completed';
      this.db.finishSyncRun(runId, status, summary, summary.errors[0] ?? null);
      await this.notifier.sendSyncSummary(summary);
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
}
