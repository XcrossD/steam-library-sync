import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS, type AppSettings, type WebhookType } from '../config.js';
import type { OwnedGame } from '../providers/types.js';
import type { SecretCipher } from '../crypto.js';

export type MatchStatus =
  | 'auto_matched'
  | 'pending_review'
  | 'approved'
  | 'unmatched'
  | 'skipped'
  | 'owned_on_steam'
  | 'already_ignored'
  | 'synced'
  | 'undone';

export interface SteamCandidate {
  appId: number;
  name: string;
  imageUrl?: string;
  confidence: number;
}

export interface StoredCredentialRow {
  provider: string;
  encrypted_payload: string;
  account_label: string | null;
  expires_at: string | null;
  updated_at: string;
}

export interface GameRecord {
  id: number;
  provider: string;
  external_id: string;
  title: string;
  normalized_title: string;
  image_url: string | null;
  store_url: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface GameWithMatch extends GameRecord {
  steam_app_id: number | null;
  steam_name: string | null;
  steam_image_url: string | null;
  confidence: number | null;
  status: MatchStatus | null;
  candidates_json: string | null;
  matched_at: string | null;
  synced_to_steam_at: string | null;
  steam_sync_error: string | null;
  on_wishlist: boolean;
}

export interface SyncRunRecord {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger: string;
  dry_run: number;
  status: 'running' | 'completed' | 'failed';
  summary_json: string | null;
  error_message: string | null;
}

export interface WishlistOverlap {
  gameId: number;
  provider: string;
  title: string;
  steamAppId: number;
  steamName: string;
  steamImageUrl: string | null;
  status: MatchStatus | null;
}

export interface CatalogCacheEntry {
  provider: string;
  externalId: string;
  isGame: boolean;
  title: string | null;
  imageUrl: string | null;
  storeUrl: string | null;
}

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly cipher: SecretCipher;

  constructor(dbPath: string, cipher: SecretCipher) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.cipher = cipher;
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS credentials (
        provider TEXT PRIMARY KEY,
        encrypted_payload TEXT NOT NULL,
        account_label TEXT,
        expires_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        image_url TEXT,
        store_url TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        UNIQUE(provider, external_id)
      );

      CREATE TABLE IF NOT EXISTS steam_matches (
        game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
        steam_app_id INTEGER,
        steam_name TEXT,
        steam_image_url TEXT,
        confidence REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        candidates_json TEXT,
        matched_at TEXT NOT NULL,
        synced_to_steam_at TEXT,
        steam_sync_error TEXT
      );

      CREATE TABLE IF NOT EXISTS wishlist_overlaps (
        steam_app_id INTEGER PRIMARY KEY,
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        detected_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        trigger TEXT NOT NULL,
        dry_run INTEGER NOT NULL,
        status TEXT NOT NULL,
        summary_json TEXT,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_catalog_cache (
        provider TEXT NOT NULL,
        external_id TEXT NOT NULL,
        is_game INTEGER NOT NULL,
        title TEXT,
        image_url TEXT,
        store_url TEXT,
        cached_at TEXT NOT NULL,
        PRIMARY KEY (provider, external_id)
      );

      CREATE INDEX IF NOT EXISTS idx_games_provider ON games(provider);
      CREATE INDEX IF NOT EXISTS idx_steam_matches_status ON steam_matches(status);
      CREATE INDEX IF NOT EXISTS idx_steam_matches_appid ON steam_matches(steam_app_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  // --- Credentials ---

  saveCredential<T>(
    provider: string,
    payload: T,
    accountLabel?: string | null,
    expiresAt?: string | null,
  ): void {
    const encrypted = this.cipher.encryptJson(payload);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO credentials (provider, encrypted_payload, account_label, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           encrypted_payload = excluded.encrypted_payload,
           account_label = excluded.account_label,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
      .run(provider, encrypted, accountLabel ?? null, expiresAt ?? null, now);
  }

  getCredentialMeta(provider: string): Omit<StoredCredentialRow, 'encrypted_payload'> | null {
    const row = this.db
      .prepare(
        `SELECT provider, account_label, expires_at, updated_at FROM credentials WHERE provider = ?`,
      )
      .get(provider) as Omit<StoredCredentialRow, 'encrypted_payload'> | undefined;
    return row ?? null;
  }

  getCredentialSecret<T>(provider: string): T | null {
    const row = this.db
      .prepare(`SELECT encrypted_payload FROM credentials WHERE provider = ?`)
      .get(provider) as { encrypted_payload: string } | undefined;
    if (!row) return null;
    return this.cipher.decryptJson<T>(row.encrypted_payload);
  }

  deleteCredential(provider: string): void {
    this.db.prepare(`DELETE FROM credentials WHERE provider = ?`).run(provider);
  }

  // --- Games ---

  upsertGame(game: OwnedGame, normalizedTitle: string): GameRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO games (provider, external_id, title, normalized_title, image_url, store_url, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, external_id) DO UPDATE SET
           title = excluded.title,
           normalized_title = excluded.normalized_title,
           image_url = COALESCE(excluded.image_url, games.image_url),
           store_url = COALESCE(excluded.store_url, games.store_url),
           last_seen_at = excluded.last_seen_at`,
      )
      .run(
        game.provider,
        game.externalId,
        game.title,
        normalizedTitle,
        game.imageUrl ?? null,
        game.storeUrl ?? null,
        now,
        now,
      );

    return this.db
      .prepare(`SELECT * FROM games WHERE provider = ? AND external_id = ?`)
      .get(game.provider, game.externalId) as unknown as GameRecord;
  }

  getGameById(gameId: number): GameWithMatch | null {
    const row = this.db
      .prepare(
        `SELECT g.*, m.steam_app_id, m.steam_name, m.steam_image_url, m.confidence, m.status,
                m.candidates_json, m.matched_at, m.synced_to_steam_at, m.steam_sync_error,
                CASE WHEN w.steam_app_id IS NOT NULL THEN 1 ELSE 0 END AS on_wishlist
         FROM games g
         LEFT JOIN steam_matches m ON m.game_id = g.id
         LEFT JOIN wishlist_overlaps w ON w.steam_app_id = m.steam_app_id
         WHERE g.id = ?`,
      )
      .get(gameId) as (Omit<GameWithMatch, 'on_wishlist'> & { on_wishlist: number }) | undefined;
    if (!row) return null;
    return { ...row, on_wishlist: Boolean(row.on_wishlist) };
  }

  getGamesBySteamAppId(steamAppId: number): GameWithMatch[] {
    const rows = this.db
      .prepare(
        `SELECT g.*, m.steam_app_id, m.steam_name, m.steam_image_url, m.confidence, m.status,
                m.candidates_json, m.matched_at, m.synced_to_steam_at, m.steam_sync_error,
                CASE WHEN w.steam_app_id IS NOT NULL THEN 1 ELSE 0 END AS on_wishlist
         FROM games g
         JOIN steam_matches m ON m.game_id = g.id
         LEFT JOIN wishlist_overlaps w ON w.steam_app_id = m.steam_app_id
         WHERE m.steam_app_id = ?`,
      )
      .all(steamAppId) as unknown as (Omit<GameWithMatch, 'on_wishlist'> & {
      on_wishlist: number;
    })[];
    return rows.map((row) => ({ ...row, on_wishlist: Boolean(row.on_wishlist) }));
  }

  listGames(filters?: {
    provider?: string;
    status?: string;
    search?: string;
    wishlistOnly?: boolean;
  }): GameWithMatch[] {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (filters?.provider && filters.provider !== 'all') {
      conditions.push('g.provider = ?');
      params.push(filters.provider);
    }
    if (filters?.status && filters.status !== 'all') {
      if (filters.status === 'unmatched') {
        conditions.push('(m.status = ? OR m.status IS NULL)');
        params.push('unmatched');
      } else {
        conditions.push('m.status = ?');
        params.push(filters.status);
      }
    }
    if (filters?.search && filters.search.trim().length > 0) {
      conditions.push('(g.title LIKE ? OR m.steam_name LIKE ? OR CAST(m.steam_app_id AS TEXT) = ?)');
      const term = `%${filters.search.trim()}%`;
      params.push(term, term, filters.search.trim());
    }
    if (filters?.wishlistOnly) {
      conditions.push('w.steam_app_id IS NOT NULL');
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT g.*, m.steam_app_id, m.steam_name, m.steam_image_url, m.confidence, m.status,
                m.candidates_json, m.matched_at, m.synced_to_steam_at, m.steam_sync_error,
                CASE WHEN w.steam_app_id IS NOT NULL THEN 1 ELSE 0 END AS on_wishlist
         FROM games g
         LEFT JOIN steam_matches m ON m.game_id = g.id
         LEFT JOIN wishlist_overlaps w ON w.steam_app_id = m.steam_app_id
         ${where}
         ORDER BY g.title COLLATE NOCASE ASC`,
      )
      .all(...params) as unknown as (Omit<GameWithMatch, 'on_wishlist'> & {
      on_wishlist: number;
    })[];

    return rows.map((row) => ({ ...row, on_wishlist: Boolean(row.on_wishlist) }));
  }

  getGameCountByProvider(provider: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM games WHERE provider = ?`)
      .get(provider) as { count: number };
    return row.count;
  }

  getStatusCounts(): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT COALESCE(m.status, 'pending_match') AS status, COUNT(*) AS count
         FROM games g
         LEFT JOIN steam_matches m ON m.game_id = g.id
         GROUP BY COALESCE(m.status, 'pending_match')`,
      )
      .all() as unknown as { status: string; count: number }[];
    const counts: Record<string, number> = { total: 0 };
    for (const row of rows) {
      counts[row.status] = row.count;
      counts.total += row.count;
    }
    return counts;
  }

  // --- Steam Matches ---

  saveMatch(input: {
    gameId: number;
    steamAppId: number | null;
    steamName: string | null;
    steamImageUrl?: string | null;
    confidence: number;
    status: MatchStatus;
    candidates?: SteamCandidate[];
    syncedToSteamAt?: string | null;
    steamSyncError?: string | null;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO steam_matches (
           game_id, steam_app_id, steam_name, steam_image_url, confidence, status,
           candidates_json, matched_at, synced_to_steam_at, steam_sync_error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(game_id) DO UPDATE SET
           steam_app_id = excluded.steam_app_id,
           steam_name = excluded.steam_name,
           steam_image_url = excluded.steam_image_url,
           confidence = excluded.confidence,
           status = excluded.status,
           candidates_json = excluded.candidates_json,
           matched_at = excluded.matched_at,
           synced_to_steam_at = excluded.synced_to_steam_at,
           steam_sync_error = excluded.steam_sync_error`,
      )
      .run(
        input.gameId,
        input.steamAppId,
        input.steamName,
        input.steamImageUrl ?? null,
        input.confidence,
        input.status,
        input.candidates ? JSON.stringify(input.candidates) : null,
        now,
        input.syncedToSteamAt ?? null,
        input.steamSyncError ?? null,
      );
  }

  updateMatchStatus(
    gameId: number,
    status: MatchStatus,
    options?: { syncedToSteamAt?: string | null; error?: string | null },
  ): void {
    if (options?.syncedToSteamAt !== undefined || options?.error !== undefined) {
      this.db
        .prepare(
          `UPDATE steam_matches
           SET status = ?,
               synced_to_steam_at = COALESCE(?, synced_to_steam_at),
               steam_sync_error = ?
           WHERE game_id = ?`,
        )
        .run(status, options?.syncedToSteamAt ?? null, options?.error ?? null, gameId);
      return;
    }
    this.db
      .prepare(`UPDATE steam_matches SET status = ? WHERE game_id = ?`)
      .run(status, gameId);
  }

  getPendingReviews(): (GameWithMatch & { candidates: SteamCandidate[] })[] {
    const rows = this.listGames({ status: 'pending_review' });
    return rows.map((row) => ({
      ...row,
      candidates: row.candidates_json ? (JSON.parse(row.candidates_json) as SteamCandidate[]) : [],
    }));
  }

  // --- Wishlist Overlaps ---

  replaceWishlistOverlaps(overlaps: WishlistOverlap[]): void {
    const now = new Date().toISOString();
    this.db.exec('DELETE FROM wishlist_overlaps');
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO wishlist_overlaps (steam_app_id, game_id, detected_at) VALUES (?, ?, ?)`,
    );
    for (const item of overlaps) {
      stmt.run(item.steamAppId, item.gameId, now);
    }
  }

  removeWishlistOverlap(steamAppId: number): void {
    this.db.prepare(`DELETE FROM wishlist_overlaps WHERE steam_app_id = ?`).run(steamAppId);
  }

  getWishlistOverlaps(): WishlistOverlap[] {
    const rows = this.db
      .prepare(
        `SELECT g.id AS gameId, g.provider, g.title, m.steam_app_id AS steamAppId,
                m.steam_name AS steamName, m.steam_image_url AS steamImageUrl, m.status
         FROM wishlist_overlaps w
         JOIN games g ON g.id = w.game_id
         JOIN steam_matches m ON m.game_id = g.id
         ORDER BY g.title COLLATE NOCASE ASC`,
      )
      .all() as unknown as WishlistOverlap[];
    return rows;
  }

  // --- Sync Runs ---

  createSyncRun(trigger: string, dryRun: boolean): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO sync_runs (started_at, trigger, dry_run, status) VALUES (?, ?, ?, 'running')`,
      )
      .run(now, trigger, dryRun ? 1 : 0);
    return Number(res.lastInsertRowid);
  }

  finishSyncRun(
    runId: number,
    status: 'completed' | 'failed',
    summary?: unknown,
    errorMessage?: string | null,
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sync_runs
         SET finished_at = ?, status = ?, summary_json = ?, error_message = ?
         WHERE id = ?`,
      )
      .run(
        now,
        status,
        summary !== undefined ? JSON.stringify(summary) : null,
        errorMessage ?? null,
        runId,
      );
  }

  getRecentSyncRuns(limit = 20): SyncRunRecord[] {
    return this.db
      .prepare(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?`)
      .all(limit) as unknown as SyncRunRecord[];
  }

  markInterruptedSyncRuns(): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE sync_runs
         SET status = 'failed',
             finished_at = ?,
             error_message = 'Interrupted by server restart'
         WHERE status = 'running'`,
      )
      .run(now);
    return Number(res.changes);
  }

  // --- Settings ---

  getSettings(): AppSettings {
    const rows = this.db.prepare(`SELECT key, value FROM settings`).all() as unknown as {
      key: string;
      value: string;
    }[];
    const map = new Map(rows.map((r) => [r.key, r.value]));

    const parseNum = (key: string, fallback: number): number => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    };

    const parseBool = (key: string, fallback: boolean): boolean => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      return raw === 'true' || raw === '1';
    };

    const rawType = map.get('webhookType') ?? DEFAULT_SETTINGS.webhookType;
    const webhookType: WebhookType =
      rawType === 'auto' || rawType === 'discord' || rawType === 'ntfy' || rawType === 'generic'
        ? rawType
        : 'auto';

    return {
      autoSyncConfidence: parseNum('autoSyncConfidence', DEFAULT_SETTINGS.autoSyncConfidence),
      dryRunDefault: parseBool('dryRunDefault', DEFAULT_SETTINGS.dryRunDefault),
      cronEnabled: parseBool('cronEnabled', DEFAULT_SETTINGS.cronEnabled),
      cronSchedule: map.get('cronSchedule') ?? DEFAULT_SETTINGS.cronSchedule,
      rematchUnmatchedDays: parseNum('rematchUnmatchedDays', DEFAULT_SETTINGS.rematchUnmatchedDays),
      webhookUrl: map.get('webhookUrl') ?? DEFAULT_SETTINGS.webhookUrl,
      webhookType,
      webhookAuthHeader: map.get('webhookAuthHeader') ?? DEFAULT_SETTINGS.webhookAuthHeader,
      webhookNotifyOnChangesOnly: parseBool(
        'webhookNotifyOnChangesOnly',
        DEFAULT_SETTINGS.webhookNotifyOnChangesOnly,
      ),
    };
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    for (const [key, value] of Object.entries(partial)) {
      if (value === undefined) continue;
      stmt.run(key, String(value), now);
    }
    return this.getSettings();
  }

  // --- Provider Catalog Cache ---

  getCatalogCacheMap(provider: string): Map<string, CatalogCacheEntry> {
    const rows = this.db
      .prepare(
        `SELECT provider, external_id, is_game, title, image_url, store_url
         FROM provider_catalog_cache
         WHERE provider = ?`,
      )
      .all(provider) as unknown as {
      provider: string;
      external_id: string;
      is_game: number;
      title: string | null;
      image_url: string | null;
      store_url: string | null;
    }[];

    const map = new Map<string, CatalogCacheEntry>();
    for (const row of rows) {
      map.set(row.external_id, {
        provider: row.provider,
        externalId: row.external_id,
        isGame: Boolean(row.is_game),
        title: row.title,
        imageUrl: row.image_url,
        storeUrl: row.store_url,
      });
    }
    return map;
  }

  upsertCatalogCache(entries: CatalogCacheEntry[]): void {
    if (entries.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO provider_catalog_cache (
         provider, external_id, is_game, title, image_url, store_url, cached_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider, external_id) DO UPDATE SET
         is_game = excluded.is_game,
         title = excluded.title,
         image_url = excluded.image_url,
         store_url = excluded.store_url,
         cached_at = excluded.cached_at`,
    );
    for (const entry of entries) {
      stmt.run(
        entry.provider,
        entry.externalId,
        entry.isGame ? 1 : 0,
        entry.title ?? null,
        entry.imageUrl ?? null,
        entry.storeUrl ?? null,
        now,
      );
    }
  }
}
