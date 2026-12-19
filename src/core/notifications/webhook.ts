import type { WebhookType } from '../config.js';
import type { WishlistOverlap } from '../db/database.js';
import { logger } from '../logger.js';

export interface SyncRunSummary {
  runId: number;
  trigger: string;
  dryRun: boolean;
  rematch?: boolean;
  startedAt: string;
  finishedAt: string;
  providersChecked: string[];
  gamesFetched: number;
  newlyMatched: number;
  newlySynced: number;
  wouldSync: number;
  ownedOnSteam: number;
  alreadyIgnored: number;
  pendingReview: number;
  unmatched: number;
  wishlistOverlaps: WishlistOverlap[];
  authErrors: { provider: string; message: string }[];
  errors: string[];
}

export interface WebhookConfig {
  url: string;
  type: WebhookType;
  authHeader?: string;
  notifyOnChangesOnly: boolean;
}

export function resolveWebhookType(url: string, configured: WebhookType): Exclude<WebhookType, 'auto'> {
  if (configured !== 'auto') return configured;
  const lower = url.toLowerCase();
  if (lower.includes('discord.com/api/webhooks') || lower.includes('discordapp.com/api/webhooks')) {
    return 'discord';
  }
  if (lower.includes('ntfy.sh') || /\/ntfy(\/|$)/.test(lower)) {
    return 'ntfy';
  }
  return 'generic';
}

export function shouldSendSummary(
  summary: SyncRunSummary,
  notifyOnChangesOnly: boolean,
): boolean {
  if (!notifyOnChangesOnly) return true;
  return (
    summary.newlySynced > 0 ||
    summary.wouldSync > 0 ||
    summary.wishlistOverlaps.length > 0 ||
    summary.pendingReview > 0 ||
    summary.authErrors.length > 0 ||
    summary.errors.length > 0
  );
}

export class WebhookNotifier {
  constructor(private readonly getConfig: () => WebhookConfig) {}

  private async dispatch(
    config: WebhookConfig,
    payload: {
      event: 'sync_summary' | 'auth_expired' | 'test';
      title: string;
      message: string;
      severity: 'info' | 'warning' | 'error';
      data?: Record<string, unknown>;
    },
  ): Promise<{ ok: boolean; statusCode?: number; error?: string }> {
    const resolved = resolveWebhookType(config.url, config.type);
    const headers: Record<string, string> = {};
    if (config.authHeader && config.authHeader.trim().length > 0) {
      headers.Authorization = config.authHeader.trim();
    }

    let body: string;
    if (resolved === 'discord') {
      headers['Content-Type'] = 'application/json';
      const color =
        payload.severity === 'error'
          ? 0xef4444
          : payload.severity === 'warning'
            ? 0xf59e0b
            : 0x38bdf8;
      body = JSON.stringify({
        embeds: [
          {
            title: payload.title,
            description: payload.message,
            color,
            timestamp: new Date().toISOString(),
            footer: { text: 'steam-library-sync' },
          },
        ],
      });
    } else if (resolved === 'ntfy') {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
      headers.Title = payload.title;
      headers.Priority =
        payload.severity === 'error' ? 'high' : payload.severity === 'warning' ? 'default' : 'low';
      headers.Tags =
        payload.severity === 'error'
          ? 'rotating_light'
          : payload.severity === 'warning'
            ? 'warning'
            : 'video_game';
      body = payload.message;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({
        event: payload.event,
        title: payload.title,
        message: payload.message,
        severity: payload.severity,
        timestamp: new Date().toISOString(),
        data: payload.data ?? null,
      });
    }

    try {
      const response = await fetch(config.url, {
        method: 'POST',
        headers,
        body,
      });
      if (!response.ok) {
        return {
          ok: false,
          statusCode: response.status,
          error: `Webhook returned HTTP ${response.status}`,
        };
      }
      return { ok: true, statusCode: response.status };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendSyncSummary(summary: SyncRunSummary): Promise<void> {
    const config = this.getConfig();
    if (!config.url.trim()) return;
    if (!shouldSendSummary(summary, config.notifyOnChangesOnly)) {
      logger.debug('Skipping webhook notification (no changes or alerts)');
      return;
    }

    const lines: string[] = [
      `Mode: ${summary.dryRun ? 'Dry Run' : 'Live Sync'} (${summary.trigger})`,
      `Fetched: ${summary.gamesFetched} games (${summary.providersChecked.join(', ') || 'none'})`,
    ];
    if (summary.dryRun && summary.wouldSync > 0) {
      lines.push(`Would sync to Steam: ${summary.wouldSync}`);
    } else if (summary.newlySynced > 0) {
      lines.push(`Synced to Steam: ${summary.newlySynced}`);
    }
    if (summary.pendingReview > 0) {
      lines.push(`Pending manual review: ${summary.pendingReview}`);
    }
    if (summary.wishlistOverlaps.length > 0) {
      const sample = summary.wishlistOverlaps
        .slice(0, 5)
        .map((w) => `${w.steamName} (${w.provider})`)
        .join(', ');
      lines.push(`Wishlist overlaps (${summary.wishlistOverlaps.length}): ${sample}`);
    }
    if (summary.authErrors.length > 0) {
      lines.push(
        `Re-auth required: ${summary.authErrors.map((e) => `${e.provider}: ${e.message}`).join('; ')}`,
      );
    }
    if (summary.errors.length > 0) {
      lines.push(`Errors: ${summary.errors.slice(0, 3).join('; ')}`);
    }

    const severity =
      summary.authErrors.length > 0 || summary.errors.length > 0
        ? 'error'
        : summary.wishlistOverlaps.length > 0 || summary.pendingReview > 0
          ? 'warning'
          : 'info';

    const title =
      summary.authErrors.length > 0
        ? 'Steam Library Sync: Action Required'
        : summary.wishlistOverlaps.length > 0
          ? 'Steam Library Sync: Wishlist Overlap Detected'
          : 'Steam Library Sync Complete';

    const result = await this.dispatch(config, {
      event: 'sync_summary',
      title,
      message: lines.join('\n'),
      severity,
      data: summary as unknown as Record<string, unknown>,
    });

    if (!result.ok) {
      logger.warn(`Failed to send webhook notification: ${result.error}`);
    }
  }

  async sendAuthExpiredAlert(provider: string, message: string): Promise<void> {
    const config = this.getConfig();
    if (!config.url.trim()) return;

    const result = await this.dispatch(config, {
      event: 'auth_expired',
      title: `Steam Library Sync: ${provider.toUpperCase()} Login Expired`,
      message: `${message}\nOpen the Web UI or run "gamesync auth ${provider}" to reconnect.`,
      severity: 'error',
      data: { provider, message },
    });

    if (!result.ok) {
      logger.warn(`Failed to send auth-expired webhook: ${result.error}`);
    }
  }

  async sendTestNotification(): Promise<{ ok: boolean; statusCode?: number; error?: string }> {
    const config = this.getConfig();
    if (!config.url.trim()) {
      return { ok: false, error: 'Webhook URL is not configured.' };
    }
    return this.dispatch(config, {
      event: 'test',
      title: 'Steam Library Sync: Test Notification',
      message: 'Webhook notifications are configured and working!',
      severity: 'info',
    });
  }
}
