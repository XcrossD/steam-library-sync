import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveWebhookType,
  shouldSendSummary,
  WebhookNotifier,
  type SyncRunSummary,
} from '../src/core/notifications/webhook.js';

const baseSummary: SyncRunSummary = {
  runId: 1,
  trigger: 'cron',
  dryRun: false,
  startedAt: '2026-01-01T03:00:00Z',
  finishedAt: '2026-01-01T03:00:05Z',
  providersChecked: ['gog', 'epic'],
  gamesFetched: 20,
  newlyMatched: 0,
  newlySynced: 0,
  wouldSync: 0,
  ownedOnSteam: 5,
  alreadyIgnored: 15,
  pendingReview: 0,
  unmatched: 0,
  wishlistOverlaps: [],
  authErrors: [],
  errors: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebhookNotifier', () => {
  it('auto-detects discord, ntfy, and generic webhook URLs', () => {
    expect(resolveWebhookType('https://discord.com/api/webhooks/123/abc', 'auto')).toBe('discord');
    expect(resolveWebhookType('https://ntfy.sh/my-secret-topic', 'auto')).toBe('ntfy');
    expect(resolveWebhookType('https://hooks.example.com/sync', 'auto')).toBe('generic');
    expect(resolveWebhookType('https://ntfy.local.lan/games', 'ntfy')).toBe('ntfy');
  });

  it('suppresses empty summaries when notifyOnChangesOnly is true', () => {
    expect(shouldSendSummary(baseSummary, true)).toBe(false);
    expect(shouldSendSummary(baseSummary, false)).toBe(true);
    expect(shouldSendSummary({ ...baseSummary, newlySynced: 1 }, true)).toBe(true);
    expect(
      shouldSendSummary(
        {
          ...baseSummary,
          authErrors: [{ provider: 'gog', message: 'expired' }],
        },
        true,
      ),
    ).toBe(true);
  });

  it('formats Discord embed payload properly', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const notifier = new WebhookNotifier(() => ({
      url: 'https://discord.com/api/webhooks/123/token',
      type: 'auto',
      notifyOnChangesOnly: true,
    }));

    await notifier.sendAuthExpiredAlert('epic', 'Token revoked');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://discord.com/api/webhooks/123/token');
    const body = JSON.parse(String(init.body));
    expect(body.embeds[0].title).toContain('EPIC');
    expect(body.embeds[0].color).toBe(0xef4444);
  });

  it('formats ntfy plain text with Title, Priority, and Auth headers', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const notifier = new WebhookNotifier(() => ({
      url: 'https://ntfy.sh/my-topic',
      type: 'auto',
      authHeader: 'Bearer tk_test',
      notifyOnChangesOnly: false,
    }));

    await notifier.sendSyncSummary({ ...baseSummary, newlySynced: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tk_test');
    expect(headers.Title).toContain('Steam Library Sync');
    expect(String(init.body)).toContain('Synced to Steam: 2');
  });
});
