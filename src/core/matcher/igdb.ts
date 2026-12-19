import type { AppDatabase } from '../db/database.js';
import { logger } from '../logger.js';
import { computeTitleSimilarity, isNonGameTitle, sanitizeSteamSearchQuery } from './normalizer.js';

const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const IGDB_GAMES_URL = 'https://api.igdb.com/v4/games';

interface IgdbCredentials {
  clientId: string;
  clientSecret: string;
}

interface IgdbExternalGame {
  external_game_source?: number;
  category?: number;
  uid?: string;
  url?: string;
}

interface IgdbGameResult {
  id: number;
  name?: string;
  alternative_names?: { name?: string }[];
  external_games?: IgdbExternalGame[];
}

export interface IgdbStatus {
  configured: boolean;
  clientId: string | null;
  hasSecret: boolean;
}

export interface IgdbMatchResult {
  steamAppId: number;
  steamName: string;
  confidence: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSteamAppId(externalGames?: IgdbExternalGame[]): number | null {
  for (const ext of externalGames ?? []) {
    const source = ext.external_game_source ?? ext.category;
    if (source === 1 && ext.uid && /^\d+$/.test(ext.uid)) {
      return Number.parseInt(ext.uid, 10);
    }
    if (ext.url) {
      const m = /store\.steampowered\.com\/app\/(\d+)/i.exec(ext.url);
      if (m) return Number.parseInt(m[1], 10);
    }
  }
  return null;
}

export class IgdbClient {
  private cachedToken: string | null = null;
  private tokenExpiresAtMs = 0;
  private lastRequestAt = 0;

  constructor(private readonly db: AppDatabase) {}

  getStatus(): IgdbStatus {
    const meta = this.db.getCredentialMeta('igdb');
    return {
      configured: meta !== null,
      clientId: meta?.account_label ?? null,
      hasSecret: meta !== null,
    };
  }

  isConfigured(): boolean {
    return this.db.getCredentialMeta('igdb') !== null;
  }

  configure(clientId: string, clientSecret: string): IgdbStatus {
    const cleanId = clientId.trim();
    const cleanSecret = clientSecret.trim();
    if (!cleanId || !cleanSecret) {
      throw new Error('Both Twitch Client ID and Client Secret are required.');
    }
    const creds: IgdbCredentials = { clientId: cleanId, clientSecret: cleanSecret };
    this.db.saveCredential('igdb', creds, cleanId, null);
    this.cachedToken = null;
    this.tokenExpiresAtMs = 0;
    return this.getStatus();
  }

  disconnect(): void {
    this.db.deleteCredential('igdb');
    this.cachedToken = null;
    this.tokenExpiresAtMs = 0;
  }

  private async throttle(): Promise<void> {
    // Respect IGDB's 4 req/sec limit
    const minDelayMs = 260;
    const elapsed = Date.now() - this.lastRequestAt;
    if (elapsed < minDelayMs) {
      await sleep(minDelayMs - elapsed);
    }
    this.lastRequestAt = Date.now();
  }

  private async getAccessToken(creds: IgdbCredentials): Promise<string> {
    if (this.cachedToken && this.tokenExpiresAtMs - Date.now() > 5 * 60 * 1000) {
      return this.cachedToken;
    }

    const params = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: 'client_credentials',
    });

    const response = await fetch(`${TWITCH_TOKEN_URL}?${params.toString()}`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      const text = (await response.text()).slice(0, 160);
      throw new Error(`Twitch OAuth token request failed (HTTP ${response.status}): ${text}`);
    }

    const data = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error('Twitch OAuth did not return an access_token.');
    }

    this.cachedToken = data.access_token;
    this.tokenExpiresAtMs = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.cachedToken;
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    const creds = this.db.getCredentialSecret<IgdbCredentials>('igdb');
    if (!creds) {
      return { ok: false, error: 'IGDB credentials are not configured.' };
    }
    try {
      const token = await this.getAccessToken(creds);
      const response = await fetch(IGDB_GAMES_URL, {
        method: 'POST',
        headers: {
          'Client-ID': creds.clientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
          Accept: 'application/json',
        },
        body: 'fields id; limit 1;',
      });
      if (!response.ok) {
        return { ok: false, error: `IGDB API returned HTTP ${response.status}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async matchGame(game: {
    provider: string;
    externalId: string;
    title: string;
  }): Promise<IgdbMatchResult | null> {
    if (isNonGameTitle(game.title)) return null;
    const creds = this.db.getCredentialSecret<IgdbCredentials>('igdb');
    if (!creds) return null;

    const searchTerm = sanitizeSteamSearchQuery(game.title).replace(/\\/g, '').replace(/"/g, '');
    if (!searchTerm) return null;

    try {
      const token = await this.getAccessToken(creds);
      await this.throttle();

      const body =
        `search "${searchTerm}"; ` +
        `fields name, alternative_names.name, external_games.external_game_source, external_games.category, external_games.uid, external_games.url; ` +
        `limit 10;`;

      const response = await fetch(IGDB_GAMES_URL, {
        method: 'POST',
        headers: {
          'Client-ID': creds.clientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
          Accept: 'application/json',
        },
        body,
      });

      if (!response.ok) {
        logger.warn(`IGDB search failed for "${game.title}" (HTTP ${response.status})`);
        return null;
      }

      const results = (await response.json()) as IgdbGameResult[];
      let best: IgdbMatchResult | null = null;

      for (const item of results) {
        const steamAppId = extractSteamAppId(item.external_games);
        if (!steamAppId) continue;

        // Direct GOG ID match on IGDB external_games
        if (game.provider === 'gog' && /^\d+$/.test(game.externalId)) {
          const matchesGogId = (item.external_games ?? []).some((ext) => {
            const src = ext.external_game_source ?? ext.category;
            return (src === 5 || src === 2) && ext.uid === game.externalId;
          });
          if (matchesGogId) {
            return {
              steamAppId,
              steamName: item.name ?? game.title,
              confidence: 1.0,
            };
          }
        }

        const candidateNames = [
          item.name ?? '',
          ...(item.alternative_names ?? []).map((a) => a.name ?? ''),
        ].filter(Boolean);

        let maxSim = 0;
        for (const name of candidateNames) {
          const sim = computeTitleSimilarity(game.title, name);
          if (sim > maxSim) maxSim = sim;
        }

        if (maxSim >= 0.92 && (!best || maxSim > best.confidence)) {
          best = {
            steamAppId,
            steamName: item.name ?? game.title,
            confidence: Math.min(0.98, Math.max(0.95, maxSim)),
          };
        }
      }

      return best;
    } catch (err) {
      logger.warn(
        `IGDB lookup error for "${game.title}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
