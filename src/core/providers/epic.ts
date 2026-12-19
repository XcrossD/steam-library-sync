import type { AppDatabase, CatalogCacheEntry } from '../db/database.js';
import { logger } from '../logger.js';
import {
  AuthExpiredError,
  type AuthInstructions,
  type LibraryProvider,
  type OwnedGame,
  type ProviderAuthResult,
  type ProviderConnectionStatus,
  type ProviderFetchProgress,
} from './types.js';

// Public Epic Games Launcher OAuth client credentials (same as Legendary/Heroic/Lutris).
// Override via EPIC_CLIENT_ID / EPIC_CLIENT_SECRET env vars if Epic ever rotates them.
const EPIC_CLIENT_ID = process.env.EPIC_CLIENT_ID || '34a02cf8f4414e29b15921876da36f9a';
const EPIC_CLIENT_SECRET = process.env.EPIC_CLIENT_SECRET || 'daafbccc737745039dffe53d94fc76cf';
const EPIC_USER_AGENT =
  'UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit';
const EPIC_REDIRECT_TARGET = `https://www.epicgames.com/id/api/redirect?clientId=${EPIC_CLIENT_ID}&responseType=code`;
const EPIC_AUTH_URL = `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(EPIC_REDIRECT_TARGET)}`;
const EPIC_TOKEN_URL = 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token';
const EPIC_LIBRARY_URL =
  'https://library-service.live.use1a.on.epicgames.com/library/api/public/items';
const EPIC_CATALOG_BASE =
  'https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace';

const NON_GAME_CATEGORIES = new Set([
  'addons',
  'dlc',
  'digitalextras',
  'engines',
  'plugins',
  'assets',
  'testing',
  'mods',
  'software',
]);

interface EpicCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt?: string;
  accountId: string;
  displayName?: string;
}

interface EpicTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: string;
  refresh_expires?: number;
  refresh_expires_at?: string;
  account_id?: string;
  displayName?: string;
  errorCode?: string;
  errorMessage?: string;
}

interface EpicLibraryRecord {
  namespace: string;
  catalogItemId: string;
  appName?: string;
  sandboxType?: string;
}

interface EpicLibraryResponse {
  records: EpicLibraryRecord[];
  responseMetadata?: {
    nextCursor?: string;
  };
}

interface EpicCatalogItem {
  id: string;
  namespace: string;
  title?: string;
  mainGameItem?: unknown;
  categories?: { path: string }[];
  keyImages?: { type: string; url: string }[];
  itemType?: string;
}

function getBasicAuthHeader(): string {
  const encoded = Buffer.from(`${EPIC_CLIENT_ID}:${EPIC_CLIENT_SECRET}`).toString('base64');
  return `Basic ${encoded}`;
}

async function parseJsonResponse<T>(response: Response, label: string): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(`${label} returned non-JSON response (HTTP ${response.status}): ${preview || '<empty>'}`);
  }
}

function extractEpicCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Authorization code or JSON response is required.');
  }
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { authorizationCode?: string | null };
    if (!parsed.authorizationCode) {
      throw new Error(
        'JSON does not contain an "authorizationCode". Make sure you are signed in to Epic Games in that browser first.',
      );
    }
    return parsed.authorizationCode.trim();
  }
  return trimmed.replace(/^"+|"+$/g, '');
}

function isBaseGameItem(item: EpicCatalogItem): boolean {
  if (!item.title) return false;
  if (item.mainGameItem) return false;

  const categories = (item.categories ?? []).map((c) => c.path.toLowerCase());
  if (categories.length === 0) return true;

  const hasGameCategory = categories.some(
    (cat) => cat === 'games' || cat === 'games/edition/base' || cat.startsWith('games/edition'),
  );
  if (hasGameCategory) return true;

  const onlyNonGame = categories.every((cat) =>
    Array.from(NON_GAME_CATEGORIES).some((bad) => cat === bad || cat.startsWith(`${bad}/`)),
  );
  return !onlyNonGame;
}

function pickEpicImage(item: EpicCatalogItem): string | undefined {
  const images = item.keyImages ?? [];
  const preferred = ['DieselGameBox', 'DieselGameBoxTall', 'OfferImageWide', 'Thumbnail'];
  for (const type of preferred) {
    const found = images.find((img) => img.type === type);
    if (found?.url) return found.url;
  }
  return images[0]?.url;
}

export class EpicProvider implements LibraryProvider {
  public readonly id = 'epic';
  public readonly displayName = 'Epic Games';

  constructor(private readonly db: AppDatabase) {}

  getAuthInstructions(): AuthInstructions {
    return {
      provider: this.id,
      displayName: this.displayName,
      authUrl: EPIC_AUTH_URL,
      steps: [
        'Open the Epic Games login page and sign in to your account.',
        'You will see a JSON response in the browser containing "authorizationCode".',
        'Copy the entire JSON text (or just the authorizationCode value) and paste it below.',
      ],
      fields: [
        {
          name: 'codeOrJson',
          label: 'JSON response or authorizationCode',
          placeholder: '{"redirectUrl":"...","authorizationCode":"abc123..."}',
          multiline: true,
        },
      ],
    };
  }

  async completeAuth(input: Record<string, string>): Promise<ProviderAuthResult> {
    const raw = input.codeOrJson ?? input.code ?? '';
    const code = extractEpicCode(raw);

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      token_type: 'eg1',
    });

    const response = await fetch(EPIC_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: getBasicAuthHeader(),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': EPIC_USER_AGENT,
      },
      body: body.toString(),
    });

    const data = await parseJsonResponse<EpicTokenResponse>(response, 'Epic token exchange');
    if (!response.ok || !data.access_token || !data.refresh_token || !data.account_id) {
      throw new Error(
        `Epic authentication failed (${response.status}): ${data.errorMessage || data.errorCode || 'Unknown error'}`,
      );
    }

    const expiresAt =
      data.expires_at ?? new Date(Date.now() + (data.expires_in ?? 7200) * 1000).toISOString();
    const refreshExpiresAt =
      data.refresh_expires_at ??
      (data.refresh_expires
        ? new Date(Date.now() + data.refresh_expires * 1000).toISOString()
        : undefined);

    const creds: EpicCredentials = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt,
      refreshExpiresAt,
      accountId: data.account_id,
      displayName: data.displayName,
    };

    const accountLabel = data.displayName || `Epic User ${data.account_id.slice(0, 8)}`;
    this.db.saveCredential(this.id, creds, accountLabel, refreshExpiresAt ?? expiresAt);
    logger.info(`Connected Epic Games account (${accountLabel})`);
    return { accountLabel, expiresAt: refreshExpiresAt ?? expiresAt };
  }

  getStatus(): ProviderConnectionStatus {
    const meta = this.db.getCredentialMeta(this.id);
    return {
      provider: this.id,
      displayName: this.displayName,
      connected: meta !== null,
      accountLabel: meta?.account_label ?? null,
      expiresAt: meta?.expires_at ?? null,
      updatedAt: meta?.updated_at ?? null,
      gameCount: this.db.getGameCountByProvider(this.id),
    };
  }

  disconnect(): void {
    this.db.deleteCredential(this.id);
    logger.info('Disconnected Epic Games account');
  }

  private async getValidAccessToken(): Promise<string> {
    const creds = this.db.getCredentialSecret<EpicCredentials>(this.id);
    if (!creds || !creds.refreshToken) {
      throw new AuthExpiredError(
        this.id,
        'Epic Games account is not connected. Please authenticate first.',
      );
    }

    const expiresMs = Date.parse(creds.expiresAt);
    const fiveMinutes = 5 * 60 * 1000;
    if (Number.isFinite(expiresMs) && expiresMs - Date.now() > fiveMinutes) {
      return creds.accessToken;
    }

    logger.debug('Refreshing Epic Games access token');
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken,
      token_type: 'eg1',
    });

    const response = await fetch(EPIC_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: getBasicAuthHeader(),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': EPIC_USER_AGENT,
      },
      body: body.toString(),
    });

    if (response.status === 400 || response.status === 401) {
      throw new AuthExpiredError(
        this.id,
        'Epic Games refresh token expired or was revoked. Please reconnect your Epic account.',
      );
    }

    const data = await parseJsonResponse<EpicTokenResponse>(response, 'Epic token refresh');
    if (!response.ok || !data.access_token || !data.refresh_token) {
      throw new Error(
        `Failed to refresh Epic token (${response.status}): ${data.errorMessage || data.errorCode || 'Unknown error'}`,
      );
    }

    const expiresAt =
      data.expires_at ?? new Date(Date.now() + (data.expires_in ?? 7200) * 1000).toISOString();
    const refreshExpiresAt =
      data.refresh_expires_at ??
      (data.refresh_expires
        ? new Date(Date.now() + data.refresh_expires * 1000).toISOString()
        : creds.refreshExpiresAt);

    // Always persist rotated refresh token immediately
    const updated: EpicCredentials = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt,
      refreshExpiresAt,
      accountId: data.account_id ?? creds.accountId,
      displayName: data.displayName ?? creds.displayName,
    };

    const accountLabel = updated.displayName || `Epic User ${updated.accountId.slice(0, 8)}`;
    this.db.saveCredential(this.id, updated, accountLabel, refreshExpiresAt ?? expiresAt);
    return updated.accessToken;
  }

  async fetchOwnedGames(
    onProgress?: (progress: ProviderFetchProgress) => void,
  ): Promise<OwnedGame[]> {
    const token = await this.getValidAccessToken();
    const byNamespace = new Map<string, Set<string>>();
    let cursor: string | undefined;
    let cursorPage = 0;
    let seenRecords = 0;

    do {
      cursorPage += 1;
      const params = new URLSearchParams({ includeMetadata: 'true' });
      if (cursor) params.set('cursor', cursor);

      const response = await fetch(`${EPIC_LIBRARY_URL}?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': EPIC_USER_AGENT,
        },
      });

      if (response.status === 401 || response.status === 403) {
        throw new AuthExpiredError(
          this.id,
          'Epic Games session rejected by server. Please reconnect your Epic account.',
        );
      }
      if (!response.ok) {
        throw new Error(`Epic library request failed (${response.status})`);
      }

      const data = await parseJsonResponse<EpicLibraryResponse>(response, 'Epic library request');
      for (const rec of data.records ?? []) {
        if (!rec.namespace || !rec.catalogItemId) continue;
        if (rec.namespace === 'ue') continue; // Skip Unreal Engine assets
        let ids = byNamespace.get(rec.namespace);
        if (!ids) {
          ids = new Set();
          byNamespace.set(rec.namespace, ids);
        }
        if (!ids.has(rec.catalogItemId)) {
          ids.add(rec.catalogItemId);
          seenRecords += 1;
        }
      }

      onProgress?.({
        stage: 'Scanning Epic Games library',
        completed: 0,
        total: 0,
        itemsSoFar: seenRecords,
        detail: `Page ${cursorPage} (${seenRecords} entitlements)`,
      });

      cursor = data.responseMetadata?.nextCursor;
    } while (cursor);

    // Load catalog cache and seed from any already-imported games so upgrading avoids re-fetching everything
    const cache = this.db.getCatalogCacheMap(this.id);
    const seedEntries: CatalogCacheEntry[] = [];
    for (const existing of this.db.listGames({ provider: this.id })) {
      if (!cache.has(existing.external_id)) {
        const entry: CatalogCacheEntry = {
          provider: this.id,
          externalId: existing.external_id,
          isGame: true,
          title: existing.title,
          imageUrl: existing.image_url,
          storeUrl: existing.store_url,
        };
        cache.set(existing.external_id, entry);
        seedEntries.push(entry);
      }
    }
    if (seedEntries.length > 0) {
      this.db.upsertCatalogCache(seedEntries);
    }

    const games: OwnedGame[] = [];
    const seenIds = new Set<string>();
    const uncachedByNamespace = new Map<string, string[]>();
    let cachedGameCount = 0;

    for (const [namespace, itemIdSet] of byNamespace.entries()) {
      for (const itemId of itemIdSet) {
        const externalId = `${namespace}:${itemId}`;
        const cached = cache.get(externalId);
        if (cached) {
          if (cached.isGame && cached.title && !seenIds.has(itemId)) {
            seenIds.add(itemId);
            cachedGameCount += 1;
            games.push({
              provider: this.id,
              externalId: cached.externalId,
              title: cached.title,
              imageUrl: cached.imageUrl ?? undefined,
              storeUrl: cached.storeUrl ?? undefined,
            });
          }
          continue;
        }
        const list = uncachedByNamespace.get(namespace) ?? [];
        list.push(itemId);
        uncachedByNamespace.set(namespace, list);
      }
    }

    const batches: { namespace: string; chunk: string[] }[] = [];
    for (const [namespace, itemIds] of uncachedByNamespace.entries()) {
      for (let i = 0; i < itemIds.length; i += 50) {
        batches.push({ namespace, chunk: itemIds.slice(i, i + 50) });
      }
    }

    const totalBatches = batches.length;
    const newCacheEntries: CatalogCacheEntry[] = [];
    let newlyFetchedCount = 0;
    let doneBatches = 0;
    let nextIndex = 0;

    if (totalBatches === 0) {
      onProgress?.({
        stage: 'Loaded Epic Games library from cache',
        completed: 1,
        total: 1,
        itemsSoFar: games.length,
        detail: `${games.length} games (0 new catalog lookups)`,
      });
    } else {
      onProgress?.({
        stage: 'Loading Epic Games catalog',
        completed: 0,
        total: totalBatches,
        itemsSoFar: games.length,
        detail: `Batch 0 / ${totalBatches} (${cachedGameCount} cached, 0 new)`,
      });
    }

    const CONCURRENCY = 5;
    const worker = async (): Promise<void> => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= totalBatches) return;

        const { namespace, chunk } = batches[idx];
        const params = new URLSearchParams({
          includeDLCDetails: 'false',
          includeMainGameDetails: 'false',
          country: 'US',
          locale: 'en',
        });
        for (const itemId of chunk) {
          params.append('id', itemId);
        }

        const url = `${EPIC_CATALOG_BASE}/${encodeURIComponent(namespace)}/bulk/items?${params.toString()}`;
        try {
          const response = await fetch(url, {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'User-Agent': EPIC_USER_AGENT,
            },
          });

          if (!response.ok) {
            logger.warn(
              `Epic catalog lookup failed for namespace ${namespace} (${response.status})`,
            );
          } else {
            const catalogMap = await parseJsonResponse<Record<string, EpicCatalogItem>>(
              response,
              `Epic catalog lookup (${namespace})`,
            );
            const returnedIds = new Set<string>();
            for (const item of Object.values(catalogMap)) {
              returnedIds.add(item.id);
              const externalId = `${item.namespace}:${item.id}`;
              if (!isBaseGameItem(item)) {
                newCacheEntries.push({
                  provider: this.id,
                  externalId,
                  isGame: false,
                  title: item.title?.trim() ?? null,
                  imageUrl: null,
                  storeUrl: null,
                });
                continue;
              }
              const title = item.title!.trim();
              const imageUrl = pickEpicImage(item);
              newCacheEntries.push({
                provider: this.id,
                externalId,
                isGame: true,
                title,
                imageUrl: imageUrl ?? null,
                storeUrl: null,
              });
              if (seenIds.has(item.id)) continue;
              seenIds.add(item.id);
              newlyFetchedCount += 1;
              games.push({
                provider: this.id,
                externalId,
                title,
                imageUrl,
              });
            }

            // Cache missing IDs as non-game so we don't re-query them every sync
            for (const requestedId of chunk) {
              if (!returnedIds.has(requestedId)) {
                newCacheEntries.push({
                  provider: this.id,
                  externalId: `${namespace}:${requestedId}`,
                  isGame: false,
                  title: null,
                  imageUrl: null,
                  storeUrl: null,
                });
              }
            }
          }
        } catch (err) {
          logger.warn(
            `Epic catalog lookup error for namespace ${namespace}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        doneBatches += 1;
        onProgress?.({
          stage: 'Loading Epic Games catalog',
          completed: doneBatches,
          total: totalBatches,
          itemsSoFar: games.length,
          detail: `Batch ${doneBatches} / ${totalBatches} (${games.length} games)`,
        });
      }
    };

    const workerCount = Math.min(CONCURRENCY, totalBatches);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (newCacheEntries.length > 0) {
      this.db.upsertCatalogCache(newCacheEntries);
    }

    logger.info(
      `Fetched ${games.length} owned games from Epic Games (${cachedGameCount} cached, ${newlyFetchedCount} newly fetched)`,
    );
    return games;
  }
}
