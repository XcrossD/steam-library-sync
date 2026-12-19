import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SecretCipher } from '../src/core/crypto.js';
import { AppDatabase } from '../src/core/db/database.js';
import { IgdbClient } from '../src/core/matcher/igdb.js';
import { extractGogSlug, WikidataMatcher } from '../src/core/matcher/wikidata.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WikidataMatcher', () => {
  it('extracts GOG game slugs from store URLs', () => {
    expect(extractGogSlug('https://www.gog.com/en/game/the_outer_worlds')).toBe(
      'game/the_outer_worlds',
    );
    expect(extractGogSlug('/game/fallout')).toBe('game/fallout');
    expect(extractGogSlug(null)).toBeNull();
  });

  it('resolves GOG slugs and unambiguous English labels/aliases while rejecting ambiguous ones', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = decodeURIComponent(String(url));
      if (s.includes('P2725')) {
        return new Response(
          JSON.stringify({
            results: {
              bindings: [
                {
                  gogSlug: { value: 'game/the_outer_worlds' },
                  steamId: { value: '578650' },
                  itemLabel: { value: 'The Outer Worlds' },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          results: {
            bindings: [
              {
                title: { value: 'Faster Than Light' },
                steamId: { value: '212680' },
                itemLabel: { value: 'FTL: Faster Than Light' },
              },
              // Ambiguous title mapping to two different Steam AppIDs -> must be rejected
              {
                title: { value: 'Prey' },
                steamId: { value: '3970' },
                itemLabel: { value: 'Prey (2006)' },
              },
              {
                title: { value: 'Prey' },
                steamId: { value: '480490' },
                itemLabel: { value: 'Prey (2017)' },
              },
            ],
          },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const matcher = new WikidataMatcher();
    const res = await matcher.lookupBatch([
      {
        id: 1,
        provider: 'gog',
        title: 'The Outer Worlds',
        storeUrl: 'https://www.gog.com/en/game/the_outer_worlds',
      },
      { id: 2, provider: 'epic', title: 'Faster Than Light' },
      { id: 3, provider: 'gog', title: 'Prey' },
    ]);

    expect(res.get(1)).toEqual({
      steamAppId: 578650,
      steamName: 'The Outer Worlds',
      source: 'wikidata_gog',
    });
    expect(res.get(2)).toEqual({
      steamAppId: 212680,
      steamName: 'FTL: Faster Than Light',
      source: 'wikidata_label',
    });
    expect(res.has(3)).toBe(false);
  });
});

describe('IgdbClient', () => {
  it('stores encrypted credentials, fetches Twitch token, and matches Steam AppID via external_games', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).includes('id.twitch.tv/oauth2/token')) {
        return new Response(
          JSON.stringify({ access_token: 'tw_token_123', expires_in: 3600 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          {
            id: 999,
            name: 'FTL: Faster Than Light',
            alternative_names: [{ name: 'Faster Than Light' }],
            external_games: [
              { external_game_source: 1, uid: '212680', url: 'https://store.steampowered.com/app/212680/' },
            ],
          },
        ]),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const db = new AppDatabase(':memory:', new SecretCipher(crypto.randomBytes(32)));
    try {
      const igdb = new IgdbClient(db);
      expect(igdb.isConfigured()).toBe(false);

      igdb.configure('my_client_id', 'my_client_secret');
      expect(igdb.isConfigured()).toBe(true);
      expect(igdb.getStatus().clientId).toBe('my_client_id');

      const hit = await igdb.matchGame({
        provider: 'epic',
        externalId: 'ns:id',
        title: 'Faster Than Light',
      });
      expect(hit).toEqual({
        steamAppId: 212680,
        steamName: 'FTL: Faster Than Light',
        confidence: 0.98,
      });

      igdb.disconnect();
      expect(igdb.isConfigured()).toBe(false);
    } finally {
      db.close();
    }
  });
});
