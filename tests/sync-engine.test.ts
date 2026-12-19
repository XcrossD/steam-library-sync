import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SecretCipher } from '../src/core/crypto.js';
import { AppDatabase } from '../src/core/db/database.js';
import type { SteamMatcher } from '../src/core/matcher/steamMatcher.js';
import type { WebhookNotifier } from '../src/core/notifications/webhook.js';
import { ProviderRegistry } from '../src/core/providers/registry.js';
import {
  AuthExpiredError,
  type LibraryProvider,
  type OwnedGame,
  type ProviderFetchProgress,
} from '../src/core/providers/types.js';
import { SyncEngine, type SteamSyncPort } from '../src/core/sync/engine.js';

function createFakeProvider(
  id: string,
  games: OwnedGame[] | Error,
): LibraryProvider {
  return {
    id,
    displayName: id.toUpperCase(),
    getAuthInstructions: () => ({
      provider: id,
      displayName: id.toUpperCase(),
      authUrl: 'https://example.com',
      steps: [],
      fields: [],
    }),
    completeAuth: async () => ({}),
    getStatus: () => ({
      provider: id,
      displayName: id.toUpperCase(),
      connected: true,
      accountLabel: `${id}-user`,
      expiresAt: null,
      updatedAt: null,
    }),
    disconnect: () => {},
    fetchOwnedGames: async (onProgress?: (p: ProviderFetchProgress) => void) => {
      if (games instanceof Error) throw games;
      onProgress?.({
        stage: `Fetching ${id.toUpperCase()} library`,
        completed: 1,
        total: 1,
        itemsSoFar: games.length,
        detail: `Page 1 / 1 (${games.length} games)`,
      });
      return games;
    },
  };
}

function setupHarness(options: {
  gogGames: OwnedGame[] | Error;
  epicGames: OwnedGame[] | Error;
  ownedApps?: number[];
  ignoredApps?: [number, number][];
  wishlist?: number[];
  matches: Record<string, { appId: number; name: string; confidence: number } | null>;
}) {
  const cipher = new SecretCipher(crypto.randomBytes(32));
  const db = new AppDatabase(':memory:', cipher);
  const registry = new ProviderRegistry();
  registry.register(createFakeProvider('gog', options.gogGames));
  registry.register(createFakeProvider('epic', options.epicGames));

  const markedAppIds: number[] = [];
  const undoneAppIds: number[] = [];
  const removedWishlistIds: number[] = [];

  const steam: SteamSyncPort = {
    getStatus: () => ({ connected: true }),
    getStoreSession: async () => ({
      sessionId: 'sess123',
      steamLoginSecure: 'sec123',
      cookieHeader: 'sessionid=sess123; steamLoginSecure=sec123',
    }),
    fetchUserData: async () => ({
      ownedApps: new Set(options.ownedApps ?? []),
      ignoredApps: new Map(options.ignoredApps ?? []),
      wishlist: new Set(options.wishlist ?? []),
      ownedPackagesCount: 10,
    }),
    markPlayedOnAnotherPlatform: async (_s, appId) => {
      markedAppIds.push(appId);
    },
    undoIgnore: async (_s, appId) => {
      undoneAppIds.push(appId);
    },
    removeFromWishlist: async (_s, appId) => {
      removedWishlistIds.push(appId);
      return { removed: true, wishlistCount: 10 };
    },
  };

  const matcher = {
    match: vi.fn(async (title: string) => {
      const m = options.matches[title];
      if (!m) {
        return { bestMatch: null, confidence: 0, status: 'unmatched' as const, candidates: [] };
      }
      if (m.confidence >= 0.92) {
        return {
          bestMatch: { appId: m.appId, name: m.name, confidence: m.confidence },
          confidence: m.confidence,
          status: 'auto_matched' as const,
          candidates: [{ appId: m.appId, name: m.name, confidence: m.confidence }],
        };
      }
      return {
        bestMatch: { appId: m.appId, name: m.name, confidence: m.confidence },
        confidence: m.confidence,
        status: 'pending_review' as const,
        candidates: [{ appId: m.appId, name: m.name, confidence: m.confidence }],
      };
    }),
  } as unknown as SteamMatcher;

  const notifier = {
    sendSyncSummary: vi.fn(async () => {}),
    sendAuthExpiredAlert: vi.fn(async () => {}),
    sendTestNotification: vi.fn(async () => ({ ok: true })),
  } as unknown as WebhookNotifier;

  const engine = new SyncEngine(db, registry, steam, matcher, notifier, 0);
  return { db, engine, markedAppIds, undoneAppIds, removedWishlistIds, notifier };
}

describe('SyncEngine', () => {
  it('auto-syncs high confidence, queues medium confidence, skips owned/ignored, and detects wishlist overlaps', async () => {
    const h = setupHarness({
      gogGames: [
        { provider: 'gog', externalId: '1', title: 'Hades' },
        { provider: 'gog', externalId: '2', title: 'Celeste' },
        { provider: 'gog', externalId: '3', title: 'Control' },
      ],
      epicGames: [
        { provider: 'epic', externalId: '4', title: 'Disco Elysium' },
        { provider: 'epic', externalId: '5', title: 'Prey' },
      ],
      ownedApps: [504230], // Celeste already owned on Steam
      ignoredApps: [[870780, 2]], // Control already ignored
      wishlist: [1145360], // Hades is on Steam Wishlist!
      matches: {
        Hades: { appId: 1145360, name: 'Hades', confidence: 1.0 },
        Celeste: { appId: 504230, name: 'Celeste', confidence: 1.0 },
        Control: { appId: 870780, name: 'Control', confidence: 1.0 },
        'Disco Elysium': { appId: 632470, name: 'Disco Elysium - The Final Cut', confidence: 0.94 },
        Prey: { appId: 480490, name: 'Prey (2017)', confidence: 0.78 },
      },
    });

    try {
      const summary = await h.engine.runSync({ dryRun: false });

      expect(summary.gamesFetched).toBe(5);
      expect(summary.newlySynced).toBe(2); // Hades + Disco Elysium
      expect(summary.ownedOnSteam).toBe(1); // Celeste
      expect(summary.alreadyIgnored).toBe(1); // Control
      expect(summary.pendingReview).toBe(1); // Prey
      expect(h.markedAppIds.sort()).toEqual([1145360, 632470].sort());
      expect(summary.wishlistOverlaps).toHaveLength(1);
      expect(summary.wishlistOverlaps[0].steamAppId).toBe(1145360);

      // Test Undo
      const hades = h.db.listGames({ search: 'Hades' })[0];
      const undone = await h.engine.undoByGameId(hades.id);
      expect(undone.status).toBe('undone');
      expect(h.undoneAppIds).toEqual([1145360]);
    } finally {
      h.db.close();
    }
  });

  it('respects dryRun without modifying Steam', async () => {
    const h = setupHarness({
      gogGames: [{ provider: 'gog', externalId: '1', title: 'Hades' }],
      epicGames: [],
      matches: {
        Hades: { appId: 1145360, name: 'Hades', confidence: 1.0 },
      },
    });

    try {
      const summary = await h.engine.runSync({ dryRun: true });
      expect(summary.dryRun).toBe(true);
      expect(summary.wouldSync).toBe(1);
      expect(summary.newlySynced).toBe(0);
      expect(h.markedAppIds).toHaveLength(0);
    } finally {
      h.db.close();
    }
  });

  it('alerts on expired token for one provider while still syncing the other', async () => {
    const h = setupHarness({
      gogGames: new AuthExpiredError('gog', 'GOG refresh token expired'),
      epicGames: [{ provider: 'epic', externalId: '1', title: 'Hades' }],
      matches: {
        Hades: { appId: 1145360, name: 'Hades', confidence: 1.0 },
      },
    });

    try {
      const summary = await h.engine.runSync({ dryRun: false });
      expect(summary.authErrors).toHaveLength(1);
      expect(summary.authErrors[0].provider).toBe('gog');
      expect(summary.newlySynced).toBe(1);
      expect(h.notifier.sendAuthExpiredAlert).toHaveBeenCalledWith(
        'gog',
        'GOG refresh token expired',
      );
    } finally {
      h.db.close();
    }
  });

  it('reports live phases and supports graceful cancellation mid-match', async () => {
    const h = setupHarness({
      gogGames: [
        { provider: 'gog', externalId: '1', title: 'Game One' },
        { provider: 'gog', externalId: '2', title: 'Game Two' },
        { provider: 'gog', externalId: '3', title: 'Game Three' },
      ],
      epicGames: [],
      matches: {
        'Game One': { appId: 101, name: 'Game One', confidence: 1.0 },
        'Game Two': { appId: 102, name: 'Game Two', confidence: 1.0 },
        'Game Three': { appId: 103, name: 'Game Three', confidence: 1.0 },
      },
    });

    const seenPhases = new Set<string>();
    try {
      const summary = await h.engine.runSync({
        dryRun: true,
        onProgress: (p) => {
          seenPhases.add(p.phase);
          if (p.phase === 'matching_games' && p.completed === 1) {
            expect(p.total).toBe(3);
            expect(p.percent).toBe(33);
            h.engine.requestCancel();
          }
        },
      });

      expect(seenPhases.has('steam_auth')).toBe(true);
      expect(seenPhases.has('fetching_libraries')).toBe(true);
      expect(seenPhases.has('matching_games')).toBe(true);
      expect(summary.newlyMatched).toBe(1);
      expect(h.engine.isRunning()).toBe(false);

      const lastRun = h.db.getRecentSyncRuns(1)[0];
      expect(lastRun.status).toBe('failed');
      expect(lastRun.error_message).toBe('Cancelled by user');
    } finally {
      h.db.close();
    }
  });

  it('reports granular fetching_libraries progress and supports wishlist removal', async () => {
    const h = setupHarness({
      gogGames: [{ provider: 'gog', externalId: '1', title: 'Hades' }],
      epicGames: [{ provider: 'epic', externalId: '2', title: 'Control' }],
      wishlist: [1145360, 870780],
      matches: {
        Hades: { appId: 1145360, name: 'Hades', confidence: 1.0 },
        Control: { appId: 870780, name: 'Control', confidence: 1.0 },
      },
    });

    const fetchLabels: string[] = [];
    try {
      await h.engine.runSync({
        dryRun: true,
        onProgress: (p) => {
          if (p.phase === 'fetching_libraries') {
            fetchLabels.push(`${p.phaseLabel}:${p.completed}/${p.total}`);
          }
        },
      });

      expect(fetchLabels).toContain('Fetching GOG library:1/1');
      expect(fetchLabels).toContain('Fetching EPIC library:1/1');
      expect(h.db.getWishlistOverlaps()).toHaveLength(2);

      // Remove one overlap
      const single = await h.engine.removeFromWishlist(1145360);
      expect(single.removed).toBe(true);
      expect(h.db.getWishlistOverlaps().map((w) => w.steamAppId)).toEqual([870780]);

      // Remove remaining overlap(s)
      const all = await h.engine.removeAllWishlistOverlaps();
      expect(all.removed).toEqual([870780]);
      expect(all.failed).toHaveLength(0);
      expect(h.db.getWishlistOverlaps()).toHaveLength(0);
      expect(h.removedWishlistIds).toEqual([1145360, 870780]);
    } finally {
      h.db.close();
    }
  });

  it('auto-skips non-game titles and resolves Wikidata matches before calling Steam search', async () => {
    const h = setupHarness({
      gogGames: [
        { provider: 'gog', externalId: '1', title: "Baldur's Gate 3 Goodie Pack" },
        { provider: 'gog', externalId: '2', title: 'The Outer Worlds', storeUrl: 'https://www.gog.com/en/game/the_outer_worlds' },
      ],
      epicGames: [],
      matches: {},
    });

    const wikidata = {
      lookupBatch: vi.fn(async () =>
        new Map([
          [
            2,
            {
              steamAppId: 578650,
              steamName: 'The Outer Worlds',
              source: 'wikidata_gog' as const,
            },
          ],
        ]),
      ),
    };

    const engineWithWd = new SyncEngine(
      h.db,
      // reuse registry via internal call: test via creating direct SyncEngine
      (() => {
        const reg = new ProviderRegistry();
        reg.register(
          createFakeProvider('gog', [
            { provider: 'gog', externalId: '1', title: "Baldur's Gate 3 Goodie Pack" },
            { provider: 'gog', externalId: '2', title: 'The Outer Worlds', storeUrl: 'https://www.gog.com/en/game/the_outer_worlds' },
          ]),
        );
        return reg;
      })(),
      {
        getStatus: () => ({ connected: true }),
        getStoreSession: async () => ({
          sessionId: 's',
          steamLoginSecure: 'l',
          cookieHeader: 'sessionid=s; steamLoginSecure=l',
        }),
        fetchUserData: async () => ({
          ownedApps: new Set(),
          ignoredApps: new Map(),
          wishlist: new Set(),
          ownedPackagesCount: 0,
        }),
        markPlayedOnAnotherPlatform: async () => {},
        undoIgnore: async () => {},
        removeFromWishlist: async () => ({ removed: true }),
      },
      { match: vi.fn(async () => ({ bestMatch: null, confidence: 0, status: 'unmatched' as const, candidates: [] })) } as unknown as SteamMatcher,
      h.notifier,
      0,
      wikidata as never,
    );

    try {
      const summary = await engineWithWd.runSync({ dryRun: true });
      const goodie = h.db.listGames({ search: 'Goodie Pack' })[0];
      const tow = h.db.listGames({ search: 'Outer Worlds' })[0];
      expect(goodie.status).toBe('skipped');
      expect(tow.steam_app_id).toBe(578650);
      expect(summary.wouldSync).toBe(1);
    } finally {
      h.db.close();
    }
  });

  it('deduplicates same-run Steam AppID posts when the same game is owned on GOG and Epic', async () => {
    const h = setupHarness({
      gogGames: [{ provider: 'gog', externalId: 'g1', title: 'The Outer Worlds' }],
      epicGames: [{ provider: 'epic', externalId: 'e1', title: 'The Outer Worlds' }],
      matches: {
        'The Outer Worlds': { appId: 578650, name: 'The Outer Worlds', confidence: 1.0 },
      },
    });

    try {
      const dry = await h.engine.runSync({ dryRun: true });
      expect(dry.wouldSync).toBe(1);
      expect(h.markedAppIds).toHaveLength(0);

      const live = await h.engine.runSync({ dryRun: false });
      expect(live.newlySynced).toBe(1);
      expect(h.markedAppIds).toEqual([578650]);

      const rows = h.db.listGames({ search: 'The Outer Worlds' });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.status === 'synced')).toBe(true);
    } finally {
      h.db.close();
    }
  });
});
