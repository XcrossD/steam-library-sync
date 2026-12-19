import crypto from 'node:crypto';
import QRCode from 'qrcode';
import {
  EAuthSessionGuardType,
  EAuthTokenPlatformType,
  LoginSession,
} from 'steam-session';
import type { AppDatabase } from '../db/database.js';
import { logger } from '../logger.js';
import { AuthExpiredError, type ProviderConnectionStatus } from './types.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STEAM_USERDATA_URL = 'https://store.steampowered.com/dynamicstore/userdata/';
const STEAM_IGNORE_URL = 'https://store.steampowered.com/recommended/ignorerecommendation/';
const STEAM_REMOVE_WISHLIST_URL = 'https://store.steampowered.com/api/removefromwishlist';

interface SteamCredentials {
  refreshToken: string;
  steamId: string;
  accountName: string;
}

export interface SteamStoreSession {
  sessionId: string;
  steamLoginSecure: string;
  cookieHeader: string;
}

export interface SteamUserData {
  ownedApps: Set<number>;
  wishlist: Set<number>;
  ignoredApps: Map<number, number>;
  ownedPackagesCount: number;
}

export type PendingLoginState = 'pending' | 'scanned' | 'awaiting_guard' | 'authenticated' | 'timeout' | 'error';

export interface PendingLoginStatus {
  state: PendingLoginState;
  accountName?: string;
  steamId?: string;
  guardTypes?: string[];
  guardDetail?: string;
  error?: string;
}

interface PendingSessionEntry {
  session: LoginSession;
  state: PendingLoginState;
  accountName?: string;
  steamId?: string;
  guardTypes?: string[];
  guardDetail?: string;
  error?: string;
  createdAt: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ParsedCookieEntry {
  name: string;
  value: string;
  domain: string;
}

function pickCookieForStore(entries: ParsedCookieEntry[], targetName: string): string {
  const matches = entries.filter((e) => e.name === targetName && e.value.length > 0);
  if (matches.length === 0) return '';

  const priority = (domain: string): number => {
    if (domain === 'store.steampowered.com') return 0;
    if (domain === '.steampowered.com' || domain === 'steampowered.com') return 1;
    if (domain === '') return 2;
    return 99;
  };

  matches.sort((a, b) => priority(a.domain) - priority(b.domain));
  return priority(matches[0].domain) < 99 ? matches[0].value : '';
}

export function parseSteamCookies(cookieStrings: string[]): SteamStoreSession {
  const entries: ParsedCookieEntry[] = [];

  for (const raw of cookieStrings) {
    const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
    const firstPart = parts[0];
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex <= 0) continue;

    const name = firstPart.slice(0, eqIndex).trim();
    const value = firstPart.slice(eqIndex + 1).trim();

    let domain = '';
    for (let i = 1; i < parts.length; i += 1) {
      const m = /^domain=(.+)$/i.exec(parts[i]);
      if (m) {
        domain = m[1].trim().toLowerCase();
        break;
      }
    }

    entries.push({ name, value, domain });
  }

  const steamLoginSecure = pickCookieForStore(entries, 'steamLoginSecure');
  if (!steamLoginSecure) {
    throw new AuthExpiredError(
      'steam',
      'Steam did not return a store.steampowered.com steamLoginSecure cookie. Your refresh token may be invalid.',
    );
  }

  let sessionId = pickCookieForStore(entries, 'sessionid');
  if (!sessionId) {
    sessionId = crypto.randomBytes(12).toString('hex');
  }

  return {
    sessionId,
    steamLoginSecure,
    cookieHeader: `sessionid=${sessionId}; steamLoginSecure=${steamLoginSecure}`,
  };
}

export class SteamClient {
  public readonly id = 'steam';
  public readonly displayName = 'Steam';
  private readonly pending = new Map<string, PendingSessionEntry>();

  constructor(private readonly db: AppDatabase) {}

  getStatus(): ProviderConnectionStatus {
    const meta = this.db.getCredentialMeta(this.id);
    return {
      provider: this.id,
      displayName: this.displayName,
      connected: meta !== null,
      accountLabel: meta?.account_label ?? null,
      expiresAt: meta?.expires_at ?? null,
      updatedAt: meta?.updated_at ?? null,
    };
  }

  disconnect(): void {
    this.db.deleteCredential(this.id);
    logger.info('Disconnected Steam account');
  }

  private cleanupOldPending(): void {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, entry] of this.pending.entries()) {
      if (entry.createdAt < cutoff) {
        try {
          entry.session.cancelLoginAttempt();
        } catch {
          // ignore
        }
        this.pending.delete(id);
      }
    }
  }

  private attachSessionListeners(pendingId: string, entry: PendingSessionEntry): void {
    const { session } = entry;

    session.on('remoteInteraction', () => {
      entry.state = 'scanned';
      logger.debug(`Steam login ${pendingId}: scanned / remote interaction detected`);
    });

    session.on('authenticated', () => {
      const steamId = session.steamID?.getSteamID64() ?? '';
      const accountName = session.accountName || steamId || 'Steam User';
      const creds: SteamCredentials = {
        refreshToken: session.refreshToken,
        steamId,
        accountName,
      };
      // Steam WebBrowser refresh tokens last roughly 200 days
      const expiresAt = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000).toISOString();
      this.db.saveCredential(this.id, creds, accountName, expiresAt);

      entry.state = 'authenticated';
      entry.accountName = accountName;
      entry.steamId = steamId;
      logger.info(`Connected Steam account (${accountName})`);
    });

    session.on('timeout', () => {
      entry.state = 'timeout';
      entry.error = 'Steam login attempt timed out. Please try again.';
    });

    session.on('error', (err: unknown) => {
      entry.state = 'error';
      entry.error = err instanceof Error ? err.message : String(err);
      logger.warn(`Steam login ${pendingId} error: ${entry.error}`);
    });
  }

  async startQrLogin(): Promise<{
    pendingId: string;
    qrChallengeUrl: string;
    qrDataUrl: string;
  }> {
    this.cleanupOldPending();
    // Always use WebBrowser platform type so we never interfere with ArchiSteamFarm / SteamClient sessions
    const session = new LoginSession(EAuthTokenPlatformType.WebBrowser);
    session.loginTimeout = 180_000;

    const pendingId = crypto.randomUUID();
    const entry: PendingSessionEntry = {
      session,
      state: 'pending',
      createdAt: Date.now(),
    };
    this.pending.set(pendingId, entry);
    this.attachSessionListeners(pendingId, entry);

    const startRes = await session.startWithQR();
    const qrChallengeUrl = startRes.qrChallengeUrl ?? '';
    if (!qrChallengeUrl) {
      this.pending.delete(pendingId);
      throw new Error('Steam did not return a QR challenge URL.');
    }

    const qrDataUrl = await QRCode.toDataURL(qrChallengeUrl, {
      margin: 2,
      width: 280,
      color: { dark: '#0f172a', light: '#ffffff' },
    });

    return { pendingId, qrChallengeUrl, qrDataUrl };
  }

  async startCredentialsLogin(
    accountName: string,
    password: string,
  ): Promise<{
    pendingId: string;
    status: PendingLoginStatus;
  }> {
    this.cleanupOldPending();
    const session = new LoginSession(EAuthTokenPlatformType.WebBrowser);
    session.loginTimeout = 180_000;

    const pendingId = crypto.randomUUID();
    const entry: PendingSessionEntry = {
      session,
      state: 'pending',
      createdAt: Date.now(),
    };
    this.pending.set(pendingId, entry);
    this.attachSessionListeners(pendingId, entry);

    const res = await session.startWithCredentials({ accountName, password });
    if (res.actionRequired && res.validActions && res.validActions.length > 0) {
      entry.guardTypes = res.validActions.map((a) => EAuthSessionGuardType[a.type] ?? String(a.type));
      entry.guardDetail = res.validActions.find((a) => a.detail)?.detail;
      const needsCode = res.validActions.some(
        (a) =>
          a.type === EAuthSessionGuardType.DeviceCode ||
          a.type === EAuthSessionGuardType.EmailCode,
      );
      entry.state = needsCode ? 'awaiting_guard' : 'pending';
    }

    return {
      pendingId,
      status: this.getPendingLoginStatus(pendingId),
    };
  }

  async submitGuardCode(pendingId: string, code: string): Promise<PendingLoginStatus> {
    const entry = this.pending.get(pendingId);
    if (!entry) {
      throw new Error('Pending Steam login session not found or expired.');
    }
    await entry.session.submitSteamGuardCode(code.trim());
    entry.state = 'pending';
    return this.getPendingLoginStatus(pendingId);
  }

  getPendingLoginStatus(pendingId: string): PendingLoginStatus {
    const entry = this.pending.get(pendingId);
    if (!entry) {
      return { state: 'error', error: 'Login session not found or expired.' };
    }
    return {
      state: entry.state,
      accountName: entry.accountName,
      steamId: entry.steamId,
      guardTypes: entry.guardTypes,
      guardDetail: entry.guardDetail,
      error: entry.error,
    };
  }

  cancelPendingLogin(pendingId: string): void {
    const entry = this.pending.get(pendingId);
    if (!entry) return;
    try {
      entry.session.cancelLoginAttempt();
    } catch {
      // ignore
    }
    this.pending.delete(pendingId);
  }

  async getStoreSession(): Promise<SteamStoreSession> {
    const creds = this.db.getCredentialSecret<SteamCredentials>(this.id);
    if (!creds || !creds.refreshToken) {
      throw new AuthExpiredError('steam', 'Steam is not connected. Please sign in first.');
    }

    try {
      const session = new LoginSession(EAuthTokenPlatformType.WebBrowser);
      session.refreshToken = creds.refreshToken;
      const cookies = await session.getWebCookies();
      return parseSteamCookies(cookies);
    } catch (err) {
      if (err instanceof AuthExpiredError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (
        /AccessDenied|InvalidPassword|Expired|Revoked|LoggedInElsewhere|AccountLogonDenied/i.test(
          message,
        )
      ) {
        throw new AuthExpiredError(
          'steam',
          `Steam refresh token is no longer valid (${message}). Please re-authenticate with Steam.`,
        );
      }
      throw new Error(`Failed to obtain Steam store session: ${message}`);
    }
  }

  async fetchUserData(storeSession: SteamStoreSession): Promise<SteamUserData> {
    const response = await fetch(STEAM_USERDATA_URL, {
      headers: {
        Cookie: storeSession.cookieHeader,
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });

    if (response.status === 401 || response.status === 403) {
      throw new AuthExpiredError(
        'steam',
        'Steam rejected store session cookies. Please re-authenticate.',
      );
    }
    if (!response.ok) {
      throw new Error(`Steam userdata request failed (${response.status})`);
    }

    const data = (await response.json()) as {
      rgOwnedApps?: number[];
      rgOwnedPackages?: number[];
      rgWishlist?: number[];
      rgIgnoredApps?: Record<string, number> | number[];
    };

    const ownedApps = new Set<number>((data.rgOwnedApps ?? []).map(Number));
    const wishlist = new Set<number>((data.rgWishlist ?? []).map(Number));
    const ownedPackagesCount = (data.rgOwnedPackages ?? []).length;

    const ignoredApps = new Map<number, number>();
    if (Array.isArray(data.rgIgnoredApps)) {
      for (const appId of data.rgIgnoredApps) {
        ignoredApps.set(Number(appId), 0);
      }
    } else if (data.rgIgnoredApps && typeof data.rgIgnoredApps === 'object') {
      for (const [appId, reason] of Object.entries(data.rgIgnoredApps)) {
        ignoredApps.set(Number(appId), Number(reason));
      }
    }

    // Detect unauthenticated/empty responses where Steam returns blank arrays
    if (
      ownedApps.size === 0 &&
      ownedPackagesCount === 0 &&
      wishlist.size === 0 &&
      ignoredApps.size === 0
    ) {
      logger.warn(
        'Steam dynamicstore/userdata returned all empty collections; session may be invalid or account is brand new.',
      );
    }

    return { ownedApps, wishlist, ignoredApps, ownedPackagesCount };
  }

  private async postIgnoreEndpoint(
    storeSession: SteamStoreSession,
    appId: number,
    extraParams: Record<string, string>,
  ): Promise<void> {
    const body = new URLSearchParams({
      sessionid: storeSession.sessionId,
      appid: String(appId),
      snr: '1_5_9__205',
      ...extraParams,
    });

    let attempt = 0;
    while (attempt < 4) {
      attempt += 1;
      const response = await fetch(STEAM_IGNORE_URL, {
        method: 'POST',
        headers: {
          Cookie: storeSession.cookieHeader,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': USER_AGENT,
          Origin: 'https://store.steampowered.com',
          Referer: `https://store.steampowered.com/app/${appId}/`,
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      });

      if (response.status === 429) {
        const waitMs = 2000 * 2 ** (attempt - 1);
        logger.warn(`Steam rate limited (429) for app ${appId}, retrying in ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new AuthExpiredError(
          'steam',
          'Steam session rejected when updating store preference. Please re-authenticate.',
        );
      }

      if (!response.ok) {
        throw new Error(`Steam ignorerecommendation failed for app ${appId} (${response.status})`);
      }

      return;
    }

    throw new Error(`Steam rate limit persisted after retries for app ${appId}`);
  }

  async markPlayedOnAnotherPlatform(
    storeSession: SteamStoreSession,
    appId: number,
  ): Promise<void> {
    // ignore_reason=2 corresponds to "Played on another platform"
    await this.postIgnoreEndpoint(storeSession, appId, { ignore_reason: '2' });
  }

  async undoIgnore(storeSession: SteamStoreSession, appId: number): Promise<void> {
    await this.postIgnoreEndpoint(storeSession, appId, { remove: '1' });
  }

  async removeFromWishlist(
    storeSession: SteamStoreSession,
    appId: number,
  ): Promise<{ removed: boolean; wishlistCount?: number }> {
    const body = new URLSearchParams({
      sessionid: storeSession.sessionId,
      appid: String(appId),
    });

    let attempt = 0;
    while (attempt < 4) {
      attempt += 1;
      const response = await fetch(STEAM_REMOVE_WISHLIST_URL, {
        method: 'POST',
        headers: {
          Cookie: storeSession.cookieHeader,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': USER_AGENT,
          Origin: 'https://store.steampowered.com',
          Referer: 'https://store.steampowered.com/wishlist/',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      });

      if (response.status === 429) {
        const waitMs = 2000 * 2 ** (attempt - 1);
        logger.warn(`Steam rate limited (429) removing wishlist app ${appId}, retrying in ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new AuthExpiredError(
          'steam',
          'Steam session rejected when removing from wishlist. Please re-authenticate.',
        );
      }

      if (!response.ok) {
        throw new Error(`Steam removefromwishlist failed for app ${appId} (${response.status})`);
      }

      const data = (await response.json()) as { success?: boolean; wishlistCount?: number };
      return {
        removed: Boolean(data.success),
        wishlistCount: data.wishlistCount,
      };
    }

    throw new Error(`Steam rate limit persisted after retries removing wishlist app ${appId}`);
  }
}
