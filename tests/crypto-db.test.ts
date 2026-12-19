import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecretCipher } from '../src/core/crypto.js';
import { AppDatabase } from '../src/core/db/database.js';

describe('SecretCipher', () => {
  it('encrypts and decrypts JSON payloads with AES-256-GCM', () => {
    const key = crypto.randomBytes(32);
    const cipher = new SecretCipher(key);
    const secret = { refreshToken: 'rt_super_secret', account: 'alice' };

    const encrypted = cipher.encryptJson(secret);
    expect(encrypted).not.toContain('rt_super_secret');
    expect(encrypted.startsWith('v1:')).toBe(true);

    const decrypted = cipher.decryptJson<typeof secret>(encrypted);
    expect(decrypted).toEqual(secret);
  });

  it('auto-generates and reuses a keyfile in dataDir', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sls-key-test-'));
    try {
      const c1 = SecretCipher.fromEnvOrKeyfile(tmpDir);
      const token = c1.encrypt('hello-world');

      const c2 = SecretCipher.fromEnvOrKeyfile(tmpDir);
      expect(c2.decrypt(token)).toBe('hello-world');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('AppDatabase', () => {
  it('persists encrypted credentials, games, matches, settings, and wishlist overlaps', () => {
    const cipher = new SecretCipher(crypto.randomBytes(32));
    const db = new AppDatabase(':memory:', cipher);

    try {
      db.saveCredential('gog', { refreshToken: 'gog_rt_123' }, 'GOG Alice', '2027-01-01T00:00:00Z');
      expect(db.getCredentialMeta('gog')?.account_label).toBe('GOG Alice');
      expect(db.getCredentialSecret<{ refreshToken: string }>('gog')?.refreshToken).toBe(
        'gog_rt_123',
      );

      const game = db.upsertGame(
        { provider: 'gog', externalId: '42', title: 'Hollow Knight' },
        'hollow knight',
      );
      expect(game.id).toBeGreaterThan(0);

      db.saveMatch({
        gameId: game.id,
        steamAppId: 367520,
        steamName: 'Hollow Knight',
        confidence: 1.0,
        status: 'synced',
        syncedToSteamAt: new Date().toISOString(),
      });

      db.replaceWishlistOverlaps([
        {
          gameId: game.id,
          provider: 'gog',
          title: 'Hollow Knight',
          steamAppId: 367520,
          steamName: 'Hollow Knight',
          steamImageUrl: null,
          status: 'synced',
        },
      ]);

      const listed = db.listGames({ wishlistOnly: true });
      expect(listed).toHaveLength(1);
      expect(listed[0].on_wishlist).toBe(true);
      expect(listed[0].steam_app_id).toBe(367520);

      const updated = db.updateSettings({ autoSyncConfidence: 0.95, cronEnabled: true });
      expect(updated.autoSyncConfidence).toBe(0.95);
      expect(updated.cronEnabled).toBe(true);

      db.deleteCredential('gog');
      expect(db.getCredentialMeta('gog')).toBeNull();
    } finally {
      db.close();
    }
  });
});
