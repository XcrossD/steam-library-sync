import type { AppDatabase } from '../db/database.js';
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

// Public GOG Galaxy desktop launcher OAuth client credentials (same as Heroic/Lutris/gogdl).
// Override via GOG_CLIENT_ID / GOG_CLIENT_SECRET env vars if GOG ever rotates them.
const GOG_CLIENT_ID = process.env.GOG_CLIENT_ID || '46899977096215655';
const GOG_CLIENT_SECRET =
  process.env.GOG_CLIENT_SECRET ||
  '9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9';
const GOG_REDIRECT_URI = 'https://embed.gog.com/on_login_success?origin=client';
const GOG_AUTH_URL = `https://auth.gog.com/auth?client_id=${GOG_CLIENT_ID}&redirect_uri=${encodeURIComponent(GOG_REDIRECT_URI)}&response_type=code&layout=client2`;
const GOG_TOKEN_URL = 'https://auth.gog.com/token';
const GOG_PRODUCTS_URL = 'https://embed.gog.com/account/getFilteredProducts';

interface GogCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  userId?: string;
}

interface GogTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user_id?: string;
  error?: string;
  error_description?: string;
}

interface GogProductItem {
  id: number | string;
  title: string;
  image?: string;
  url?: string;
  isMovie?: boolean;
  isGame?: boolean;
}

interface GogFilteredProductsResponse {
  products: GogProductItem[];
  page: number;
  totalPages: number;
  totalProducts: number;
}

function extractGogCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Authorization code or redirect URL is required.');
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const parsed = new URL(trimmed);
    const code = parsed.searchParams.get('code');
    if (!code) {
      throw new Error('Could not find a "code" query parameter in the pasted URL.');
    }
    return code.trim();
  }
  return trimmed;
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

export class GogProvider implements LibraryProvider {
  public readonly id = 'gog';
  public readonly displayName = 'GOG';

  constructor(private readonly db: AppDatabase) {}

  getAuthInstructions(): AuthInstructions {
    return {
      provider: this.id,
      displayName: this.displayName,
      authUrl: GOG_AUTH_URL,
      steps: [
        'Open the GOG login page and sign in to your account.',
        'After login, you will land on a blank/success page whose address bar contains "?code=...".',
        'Copy the entire URL from the address bar (or just the code value) and paste it below.',
      ],
      fields: [
        {
          name: 'codeOrUrl',
          label: 'Redirect URL or authorization code',
          placeholder: 'https://embed.gog.com/on_login_success?origin=client&code=...',
        },
      ],
    };
  }

  async completeAuth(input: Record<string, string>): Promise<ProviderAuthResult> {
    const raw = input.codeOrUrl ?? input.code ?? '';
    const code = extractGogCode(raw);

    const params = new URLSearchParams({
      client_id: GOG_CLIENT_ID,
      client_secret: GOG_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: GOG_REDIRECT_URI,
    });

    const response = await fetch(`${GOG_TOKEN_URL}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    const data = await parseJsonResponse<GogTokenResponse>(response, 'GOG token exchange');
    if (!response.ok || !data.access_token || !data.refresh_token) {
      throw new Error(
        `GOG authentication failed (${response.status}): ${data.error_description || data.error || 'Unknown error'}`,
      );
    }

    const expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
    const creds: GogCredentials = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt,
      userId: data.user_id,
    };

    const accountLabel = data.user_id ? `GOG User ${data.user_id}` : 'GOG Account';
    this.db.saveCredential(this.id, creds, accountLabel, expiresAt);
    logger.info(`Connected GOG account (${accountLabel})`);
    return { accountLabel, expiresAt };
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
    logger.info('Disconnected GOG account');
  }

  private async getValidAccessToken(): Promise<string> {
    const creds = this.db.getCredentialSecret<GogCredentials>(this.id);
    if (!creds || !creds.refreshToken) {
      throw new AuthExpiredError(this.id, 'GOG account is not connected. Please authenticate first.');
    }

    const expiresMs = Date.parse(creds.expiresAt);
    const fiveMinutes = 5 * 60 * 1000;
    if (Number.isFinite(expiresMs) && expiresMs - Date.now() > fiveMinutes) {
      return creds.accessToken;
    }

    logger.debug('Refreshing GOG access token');
    const params = new URLSearchParams({
      client_id: GOG_CLIENT_ID,
      client_secret: GOG_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken,
    });

    const response = await fetch(`${GOG_TOKEN_URL}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (response.status === 400 || response.status === 401) {
      throw new AuthExpiredError(
        this.id,
        'GOG refresh token expired or was revoked. Please reconnect your GOG account.',
      );
    }

    const data = await parseJsonResponse<GogTokenResponse>(response, 'GOG token refresh');
    if (!response.ok || !data.access_token) {
      throw new Error(
        `Failed to refresh GOG token (${response.status}): ${data.error_description || data.error || 'Unknown error'}`,
      );
    }

    const expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
    const updated: GogCredentials = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || creds.refreshToken,
      expiresAt,
      userId: data.user_id ?? creds.userId,
    };

    const accountLabel = updated.userId ? `GOG User ${updated.userId}` : 'GOG Account';
    this.db.saveCredential(this.id, updated, accountLabel, expiresAt);
    return updated.accessToken;
  }

  async fetchOwnedGames(
    onProgress?: (progress: ProviderFetchProgress) => void,
  ): Promise<OwnedGame[]> {
    const token = await this.getValidAccessToken();
    const games: OwnedGame[] = [];
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      const url = `${GOG_PRODUCTS_URL}?mediaType=1&page=${page}`;
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (response.status === 401 || response.status === 403) {
        throw new AuthExpiredError(
          this.id,
          'GOG session rejected by server. Please reconnect your GOG account.',
        );
      }
      if (!response.ok) {
        throw new Error(`GOG library request failed on page ${page} (${response.status})`);
      }

      const data = await parseJsonResponse<GogFilteredProductsResponse>(
        response,
        `GOG library request (page ${page})`,
      );
      totalPages = data.totalPages || 1;

      for (const product of data.products ?? []) {
        if (product.isMovie) continue;
        const imageUrl = product.image
          ? `${product.image.startsWith('//') ? 'https:' : ''}${product.image}_product_tile_256.webp`
          : undefined;
        const storeUrl = product.url
          ? product.url.startsWith('http')
            ? product.url
            : `https://www.gog.com${product.url}`
          : undefined;

        games.push({
          provider: this.id,
          externalId: String(product.id),
          title: product.title,
          imageUrl,
          storeUrl,
        });
      }

      onProgress?.({
        stage: 'Fetching GOG library',
        completed: page,
        total: totalPages,
        itemsSoFar: games.length,
        detail: `Page ${page} / ${totalPages} (${games.length} games)`,
      });

      page += 1;
    }

    logger.info(`Fetched ${games.length} owned games from GOG`);
    return games;
  }
}
