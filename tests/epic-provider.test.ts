import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SecretCipher } from '../src/core/crypto.js';
import { AppDatabase } from '../src/core/db/database.js';
import { EpicProvider } from '../src/core/providers/epic.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function createDb(): AppDatabase {
  return new AppDatabase(':memory:', new SecretCipher(crypto.randomBytes(32)));
}

describe('EpicProvider', () => {
  it('sends UELauncher User-Agent and accepts raw code or JSON blob', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          access_token: 'eg1~access',
          refresh_token: 'eg1~refresh',
          expires_in: 7200,
          account_id: 'abcdef1234567890',
          displayName: 'TestUser',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const db = createDb();
    try {
      const provider = new EpicProvider(db);
      const res = await provider.completeAuth({
        codeOrJson: '{"redirectUrl":"https://localhost","authorizationCode":"my-auth-code"}',
      });

      expect(res.accountLabel).toBe('TestUser');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const headers = init.headers as Record<string, string>;
      expect(headers['User-Agent']).toMatch(/^UELauncher\//);
      expect(String(init.body)).toContain('code=my-auth-code');
      expect(provider.getStatus().connected).toBe(true);

      await provider.completeAuth({ codeOrJson: 'raw-auth-code' });
      const [, init2] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(String(init2.body)).toContain('code=raw-auth-code');
    } finally {
      db.close();
    }
  });

  it('throws a clear error with HTTP status when Epic returns HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html><head><title>403 Forbidden</title></head></html>', {
            status: 403,
            headers: { 'Content-Type': 'text/html' },
          }),
      ),
    );

    const db = createDb();
    try {
      const provider = new EpicProvider(db);
      await expect(provider.completeAuth({ codeOrJson: 'bad-code' })).rejects.toThrow(
        /non-JSON response \(HTTP 403\)/,
      );
    } finally {
      db.close();
    }
  });

  it('reports granular catalog batch progress with concurrent lookups', async () => {
    const namespaces = Array.from({ length: 7 }, (_, i) => `ns${i}`);
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('library-service')) {
        return new Response(
          JSON.stringify({
            records: namespaces.map((ns, i) => ({
              namespace: ns,
              catalogItemId: `item${i}`,
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const match = /namespace\/(ns\d+)\//.exec(s);
      const ns = match?.[1] ?? 'ns0';
      const idx = ns.replace('ns', '');
      return new Response(
        JSON.stringify({
          [`item${idx}`]: {
            id: `item${idx}`,
            namespace: ns,
            title: `Epic Game ${idx}`,
            categories: [{ path: 'games' }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const db = createDb();
    try {
      db.saveCredential(
        'epic',
        {
          accessToken: 'valid-token',
          refreshToken: 'refresh-token',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          accountId: 'acc123',
        },
        'TestUser',
      );
      const provider = new EpicProvider(db);
      const events: { stage: string; completed: number; total: number }[] = [];
      const games = await provider.fetchOwnedGames((p) => {
        events.push({ stage: p.stage, completed: p.completed, total: p.total });
      });

      expect(games).toHaveLength(7);
      expect(events.some((e) => e.stage === 'Scanning Epic Games library')).toBe(true);
      const catalogEvents = events.filter((e) => e.stage === 'Loading Epic Games catalog');
      expect(catalogEvents[0]).toEqual({
        stage: 'Loading Epic Games catalog',
        completed: 0,
        total: 7,
      });
      expect(catalogEvents[catalogEvents.length - 1]).toEqual({
        stage: 'Loading Epic Games catalog',
        completed: 7,
        total: 7,
      });
    } finally {
      db.close();
    }
  });
});
