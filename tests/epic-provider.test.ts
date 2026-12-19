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
});
