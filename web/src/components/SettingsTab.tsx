import { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Save,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AppSettings, IgdbStatus, SchedulerStatus } from '../types.ts';

interface Props {
  onRefreshStatus: () => void;
  onNotify: (kind: 'success' | 'error', msg: string) => void;
}

const CRON_PRESETS = [
  { label: 'Daily at 3 AM', value: '0 3 * * *' },
  { label: 'Every 12 hours', value: '0 */12 * * *' },
  { label: 'Weekly (Sunday 3 AM)', value: '0 3 * * 0' },
];

export function SettingsTab({ onRefreshStatus, onNotify }: Props) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [igdb, setIgdb] = useState<IgdbStatus>({ configured: false, clientId: null, hasSecret: false });
  const [igdbForm, setIgdbForm] = useState({ clientId: '', clientSecret: '' });
  const [igdbBusy, setIgdbBusy] = useState(false);
  const [showIgdbGuide, setShowIgdbGuide] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    apiRequest<{ settings: AppSettings; scheduler: SchedulerStatus; igdb?: IgdbStatus }>(
      '/api/settings',
    )
      .then((res) => {
        setSettings(res.settings);
        setScheduler(res.scheduler);
        if (res.igdb) {
          setIgdb(res.igdb);
          setIgdbForm((f) => ({ ...f, clientId: res.igdb?.clientId ?? '' }));
          if (res.igdb.configured) setShowIgdbGuide(false);
        }
      })
      .catch((err) => onNotify('error', err instanceof Error ? err.message : 'Failed to load settings'));
  }, [onNotify]);

  const saveIgdb = async () => {
    setIgdbBusy(true);
    try {
      const res = await apiRequest<{ igdb: IgdbStatus }>('/api/settings/igdb', {
        method: 'PUT',
        body: JSON.stringify(igdbForm),
      });
      setIgdb(res.igdb);
      setIgdbForm((f) => ({ ...f, clientSecret: '' }));
      setShowIgdbGuide(false);
      onNotify('success', 'IGDB credentials saved (encrypted at rest).');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save IGDB credentials');
    } finally {
      setIgdbBusy(false);
    }
  };

  const testIgdb = async () => {
    setIgdbBusy(true);
    try {
      await apiRequest('/api/settings/igdb/test', { method: 'POST' });
      onNotify('success', 'IGDB connection verified successfully!');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'IGDB connection test failed');
    } finally {
      setIgdbBusy(false);
    }
  };

  const removeIgdb = async () => {
    setIgdbBusy(true);
    try {
      const res = await apiRequest<{ igdb: IgdbStatus }>('/api/settings/igdb', {
        method: 'DELETE',
      });
      setIgdb(res.igdb);
      setIgdbForm({ clientId: '', clientSecret: '' });
      onNotify('success', 'Removed IGDB credentials.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to remove IGDB credentials');
    } finally {
      setIgdbBusy(false);
    }
  };

  if (!settings) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading settings...
      </div>
    );
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: AppSettings; scheduler: SchedulerStatus }>(
        '/api/settings',
        { method: 'PUT', body: JSON.stringify(settings) },
      );
      setSettings(res.settings);
      setScheduler(res.scheduler);
      onNotify('success', 'Settings saved');
      onRefreshStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const testWebhook = async () => {
    setTesting(true);
    try {
      await apiRequest('/api/notifications/test', { method: 'POST' });
      onNotify('success', 'Test notification sent! Check your Discord / ntfy / webhook endpoint.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Test notification failed');
    } finally {
      setTesting(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-6">
      {/* Matching & Sync */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-lg font-semibold text-white">Sync & Matching</h2>
        <div>
          <label className="mb-1 flex justify-between text-sm text-slate-300">
            <span>Auto-sync confidence threshold</span>
            <span className="font-mono text-sky-400">
              {Math.round(settings.autoSyncConfidence * 100)}%
            </span>
          </label>
          <input
            type="range"
            min={0.75}
            max={1}
            step={0.01}
            value={settings.autoSyncConfidence}
            onChange={(e) =>
              setSettings((s) => (s ? { ...s, autoSyncConfidence: Number(e.target.value) } : s))
            }
            className="w-full accent-sky-500"
          />
          <p className="text-xs text-slate-500">
            Matches below this threshold are held in the Review Queue instead of auto-syncing.
          </p>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={settings.dryRunDefault}
            onChange={(e) =>
              setSettings((s) => (s ? { ...s, dryRunDefault: e.target.checked } : s))
            }
            className="rounded border-slate-600 bg-slate-950"
          />
          Default to Dry Run mode (preview only without updating Steam)
        </label>

        <div>
          <label className="block text-sm text-slate-300">
            Re-check unmatched games every (days)
          </label>
          <input
            type="number"
            min={1}
            max={365}
            value={settings.rematchUnmatchedDays}
            onChange={(e) =>
              setSettings((s) =>
                s ? { ...s, rematchUnmatchedDays: Number(e.target.value) || 30 } : s,
              )
            }
            className="mt-1 w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
          />
        </div>
      </section>

      {/* Scheduler */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Clock className="h-5 w-5 text-sky-400" />
          <h2 className="text-lg font-semibold text-white">Built-in Cron Scheduler</h2>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={settings.cronEnabled}
            onChange={(e) =>
              setSettings((s) => (s ? { ...s, cronEnabled: e.target.checked } : s))
            }
            className="rounded border-slate-600 bg-slate-950"
          />
          Enable automatic background sync while server/container is running
        </label>

        <div className="space-y-2">
          <input
            type="text"
            value={settings.cronSchedule}
            onChange={(e) =>
              setSettings((s) => (s ? { ...s, cronSchedule: e.target.value } : s))
            }
            placeholder="0 3 * * *"
            className="w-full max-w-xs rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
          />
          <div className="flex flex-wrap gap-2">
            {CRON_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setSettings((s) => (s ? { ...s, cronSchedule: p.value } : s))}
                className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
              >
                {p.label}
              </button>
            ))}
          </div>
          {scheduler?.enabled && scheduler.nextRun && (
            <p className="text-xs text-emerald-400">
              Next scheduled sync: {new Date(scheduler.nextRun).toLocaleString()}
            </p>
          )}
        </div>
      </section>

      {/* Webhooks */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-sky-400" />
          <h2 className="text-lg font-semibold text-white">Webhook Notifications (Discord / ntfy)</h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="block text-sm text-slate-300">Webhook URL</label>
            <input
              type="url"
              value={settings.webhookUrl}
              onChange={(e) =>
                setSettings((s) => (s ? { ...s, webhookUrl: e.target.value } : s))
              }
              placeholder="https://discord.com/api/webhooks/... or https://ntfy.sh/your-topic"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-sm text-slate-300">Format</label>
            <select
              value={settings.webhookType}
              onChange={(e) =>
                setSettings((s) =>
                  s
                    ? { ...s, webhookType: e.target.value as AppSettings['webhookType'] }
                    : s,
                )
              }
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="auto">Auto-detect from URL</option>
              <option value="discord">Discord Webhook</option>
              <option value="ntfy">ntfy</option>
              <option value="generic">Generic JSON</option>
            </select>
          </div>
          <div>
            <label className="block text-sm text-slate-300">
              Authorization Header (optional, for self-hosted ntfy)
            </label>
            <input
              type="text"
              value={settings.webhookAuthHeader}
              onChange={(e) =>
                setSettings((s) => (s ? { ...s, webhookAuthHeader: e.target.value } : s))
              }
              placeholder="Bearer tk_..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={settings.webhookNotifyOnChangesOnly}
            onChange={(e) =>
              setSettings((s) =>
                s ? { ...s, webhookNotifyOnChangesOnly: e.target.checked } : s,
              )
            }
            className="rounded border-slate-600 bg-slate-950"
          />
          Only notify when new games sync, wishlist overlaps exist, reviews wait, or errors occur
        </label>

        <button
          type="button"
          onClick={testWebhook}
          disabled={testing || !settings.webhookUrl}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Send Test Notification
        </button>
      </section>

      {/* Optional IGDB Enhanced Matching */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-sky-400" />
            <h2 className="text-lg font-semibold text-white">
              IGDB Enhanced Matching (Optional)
            </h2>
          </div>
          {igdb.configured ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" /> Configured
            </span>
          ) : (
            <span className="rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-400">
              Optional — Wikidata runs automatically
            </span>
          )}
        </div>

        <p className="text-sm text-slate-400">
          Wikidata cross-store lookup already runs automatically with zero setup. Adding free IGDB
          credentials gives an extra fallback layer for tricky Epic Games and indie titles whose
          names differ from Steam.
        </p>

        <button
          type="button"
          onClick={() => setShowIgdbGuide((v) => !v)}
          className="text-xs font-medium text-sky-400 hover:underline"
        >
          {showIgdbGuide ? 'Hide setup instructions' : 'How to get a free IGDB Client ID & Secret'}
        </button>

        {showIgdbGuide && (
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 text-xs text-slate-300 space-y-2">
            <p className="font-medium text-white">
              Step-by-step setup (takes ~2 minutes, completely free):
            </p>
            <ol className="list-inside list-decimal space-y-1.5">
              <li>
                Make sure Two-Factor Authentication (2FA) is enabled on your Twitch account (Twitch
                requires it for developer apps).
              </li>
              <li>
                Open the{' '}
                <a
                  href="https://dev.twitch.tv/console/apps"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-sky-400 hover:underline"
                >
                  Twitch Developer Console <ExternalLink className="h-3 w-3" />
                </a>{' '}
                and click <strong>Register Your Application</strong>.
              </li>
              <li>
                Fill in: Name = <code>steam-library-sync</code>, OAuth Redirect URL ={' '}
                <code>http://localhost</code>, Category = <strong>Application Integration</strong>,
                then click <strong>Create</strong>.
              </li>
              <li>
                Click <strong>Manage</strong> on the app, copy the <strong>Client ID</strong>, click{' '}
                <strong>New Secret</strong> to generate a <strong>Client Secret</strong>, and paste
                both below.
              </li>
            </ol>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-sm text-slate-300">Twitch Client ID</label>
            <input
              type="text"
              value={igdbForm.clientId}
              onChange={(e) => setIgdbForm((f) => ({ ...f, clientId: e.target.value }))}
              placeholder="e.g. abc123xyz..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-sm text-slate-300">
              Twitch Client Secret{igdb.configured ? ' (leave blank to keep current)' : ''}
            </label>
            <input
              type="password"
              value={igdbForm.clientSecret}
              onChange={(e) => setIgdbForm((f) => ({ ...f, clientSecret: e.target.value }))}
              placeholder={igdb.configured ? '••••••••••••' : 'Paste Client Secret'}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={saveIgdb}
            disabled={igdbBusy || !igdbForm.clientId.trim() || !igdbForm.clientSecret.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {igdbBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save IGDB Credentials
          </button>
          {igdb.configured && (
            <>
              <button
                type="button"
                onClick={testIgdb}
                disabled={igdbBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                Test Connection
              </button>
              <button
                type="button"
                onClick={removeIgdb}
                disabled={igdbBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 px-3.5 py-1.5 text-sm text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </button>
            </>
          )}
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save Settings
        </button>
      </div>
    </form>
  );
}
