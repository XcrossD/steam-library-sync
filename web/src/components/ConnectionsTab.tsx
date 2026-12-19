import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Loader2, LogOut, QrCode, Smartphone } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthInstructions, ProviderStatus } from '../types.ts';

interface Props {
  providers: ProviderStatus[];
  onRefresh: () => void;
  onNotify: (kind: 'success' | 'error', msg: string) => void;
}

export function ConnectionsTab({ providers, onRefresh, onNotify }: Props) {
  const [steamMode, setSteamMode] = useState<'qr' | 'credentials'>('qr');
  const [qrState, setQrState] = useState<{
    pendingId: string;
    qrDataUrl: string;
    status: string;
    error?: string;
  } | null>(null);
  const [steamLoading, setSteamLoading] = useState(false);
  const [credsForm, setCredsForm] = useState({ accountName: '', password: '' });
  const [guardPending, setGuardPending] = useState<{
    pendingId: string;
    detail?: string;
    code: string;
    status: string;
  } | null>(null);

  const [instructions, setInstructions] = useState<Record<string, AuthInstructions>>({});
  const [oauthInputs, setOauthInputs] = useState<Record<string, Record<string, string>>>({});
  const [oauthLoading, setOauthLoading] = useState<Record<string, boolean>>({});

  useEffect(() => {
    for (const id of ['gog', 'epic']) {
      apiRequest<AuthInstructions>(`/api/auth/${id}/instructions`)
        .then((data) => setInstructions((prev) => ({ ...prev, [id]: data })))
        .catch(() => {});
    }
  }, []);

  // Poll QR login status
  useEffect(() => {
    if (!qrState || ['authenticated', 'timeout', 'error'].includes(qrState.status)) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await apiRequest<{
          state: string;
          accountName?: string;
          error?: string;
        }>(`/api/auth/steam/qr/${qrState.pendingId}`);
        setQrState((prev) =>
          prev ? { ...prev, status: res.state, error: res.error } : null,
        );
        if (res.state === 'authenticated') {
          onNotify('success', `Connected Steam as ${res.accountName ?? 'Steam User'}`);
          onRefresh();
        }
      } catch (err) {
        setQrState((prev) =>
          prev
            ? {
                ...prev,
                status: 'error',
                error: err instanceof Error ? err.message : 'Polling failed',
              }
            : null,
        );
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [qrState, onNotify, onRefresh]);

  // Poll credentials login status after guard submission
  useEffect(() => {
    if (!guardPending || guardPending.status !== 'pending') return;
    const timer = setInterval(async () => {
      try {
        const res = await apiRequest<{
          state: string;
          accountName?: string;
          error?: string;
        }>(`/api/auth/steam/qr/${guardPending.pendingId}`);
        if (res.state === 'authenticated') {
          setGuardPending(null);
          onNotify('success', `Connected Steam as ${res.accountName ?? 'Steam User'}`);
          onRefresh();
        } else if (res.state === 'error' || res.state === 'timeout') {
          setGuardPending(null);
          onNotify('error', res.error || 'Steam login failed');
        }
      } catch {
        // ignore transient polling error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [guardPending, onNotify, onRefresh]);

  const startQr = async () => {
    setSteamLoading(true);
    try {
      const res = await apiRequest<{ pendingId: string; qrDataUrl: string }>(
        '/api/auth/steam/qr',
        { method: 'POST' },
      );
      setQrState({ pendingId: res.pendingId, qrDataUrl: res.qrDataUrl, status: 'pending' });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to start Steam QR login');
    } finally {
      setSteamLoading(false);
    }
  };

  const submitCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setSteamLoading(true);
    try {
      const res = await apiRequest<{
        pendingId: string;
        status: { state: string; guardDetail?: string };
      }>('/api/auth/steam/credentials', {
        method: 'POST',
        body: JSON.stringify(credsForm),
      });
      setGuardPending({
        pendingId: res.pendingId,
        detail: res.status.guardDetail,
        code: '',
        status: res.status.state,
      });
      setCredsForm({ accountName: '', password: '' });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Steam login failed');
    } finally {
      setSteamLoading(false);
    }
  };

  const submitGuardCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guardPending) return;
    setSteamLoading(true);
    try {
      await apiRequest('/api/auth/steam/guard', {
        method: 'POST',
        body: JSON.stringify({ pendingId: guardPending.pendingId, code: guardPending.code }),
      });
      setGuardPending((prev) => (prev ? { ...prev, status: 'pending', code: '' } : null));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Invalid Steam Guard code');
    } finally {
      setSteamLoading(false);
    }
  };

  const completeOAuth = async (providerId: string) => {
    setOauthLoading((prev) => ({ ...prev, [providerId]: true }));
    try {
      const res = await apiRequest<{ accountLabel?: string }>(
        `/api/auth/${providerId}/complete`,
        {
          method: 'POST',
          body: JSON.stringify(oauthInputs[providerId] ?? {}),
        },
      );
      setOauthInputs((prev) => ({ ...prev, [providerId]: {} }));
      onNotify('success', `Connected ${providerId.toUpperCase()} (${res.accountLabel ?? 'OK'})`);
      onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `${providerId} login failed`);
    } finally {
      setOauthLoading((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  const disconnect = async (providerId: string) => {
    try {
      await apiRequest(`/api/auth/${providerId}`, { method: 'DELETE' });
      onNotify('success', `Disconnected ${providerId.toUpperCase()}`);
      onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Disconnect failed');
    }
  };

  const steamStatus = providers.find((p) => p.provider === 'steam');

  return (
    <div className="space-y-6">
      {/* Steam Card */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Steam (Destination)</h2>
            <p className="text-sm text-slate-400">
              Uses a web-only session (<code className="text-sky-300">WebBrowser</code>) so it never disconnects ArchiSteamFarm or your desktop client.
            </p>
          </div>
          {steamStatus?.connected ? (
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {steamStatus.accountLabel ?? 'Connected'}
              </span>
              <button
                onClick={() => disconnect('steam')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                <LogOut className="h-3.5 w-3.5" /> Disconnect
              </button>
            </div>
          ) : (
            <span className="rounded-full bg-slate-800 px-3 py-1 text-xs font-medium text-slate-400">
              Not connected
            </span>
          )}
        </div>

        <div className="mt-4 flex gap-2">
          <button
            onClick={() => setSteamMode('qr')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${
              steamMode === 'qr'
                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            <QrCode className="h-4 w-4" /> QR Code (Recommended)
          </button>
          <button
            onClick={() => setSteamMode('credentials')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${
              steamMode === 'credentials'
                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            <KeyRound className="h-4 w-4" /> Password + Guard
          </button>
        </div>

        {steamMode === 'qr' ? (
          <div className="mt-5 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            {qrState && qrState.status !== 'authenticated' ? (
              <div className="rounded-xl bg-white p-2 shadow-lg">
                <img src={qrState.qrDataUrl} alt="Steam Login QR Code" className="h-48 w-48" />
              </div>
            ) : null}
            <div className="space-y-3">
              {qrState?.status === 'pending' && (
                <p className="flex items-center gap-2 text-sm text-sky-300">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scan with the Steam Mobile App...
                </p>
              )}
              {qrState?.status === 'scanned' && (
                <p className="flex items-center gap-2 text-sm text-amber-300">
                  <Smartphone className="h-4 w-4" />
                  Scanned! Confirm sign-in on your phone.
                </p>
              )}
              {qrState?.status === 'error' && (
                <p className="text-sm text-rose-400">{qrState.error}</p>
              )}
              {qrState?.status === 'timeout' && (
                <p className="text-sm text-amber-400">QR code expired. Generate a new one.</p>
              )}
              <button
                onClick={startQr}
                disabled={steamLoading}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {steamLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                {steamStatus?.connected ? 'Re-authenticate with QR Code' : 'Generate Steam QR Code'}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 max-w-md space-y-4">
            {guardPending ? (
              <form onSubmit={submitGuardCode} className="space-y-3">
                <p className="text-sm text-slate-300">
                  {guardPending.status === 'awaiting_guard'
                    ? `Enter your Steam Guard code${guardPending.detail ? ` (${guardPending.detail})` : ''}:`
                    : 'Waiting for Steam Mobile App approval...'}
                </p>
                {guardPending.status === 'awaiting_guard' && (
                  <>
                    <input
                      type="text"
                      required
                      value={guardPending.code}
                      onChange={(e) =>
                        setGuardPending((p) => (p ? { ...p, code: e.target.value } : null))
                      }
                      placeholder="5-character code"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={steamLoading}
                      className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
                    >
                      Submit Code
                    </button>
                  </>
                )}
              </form>
            ) : (
              <form onSubmit={submitCredentials} className="space-y-3">
                <input
                  type="text"
                  required
                  value={credsForm.accountName}
                  onChange={(e) => setCredsForm((f) => ({ ...f, accountName: e.target.value }))}
                  placeholder="Steam username"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
                <input
                  type="password"
                  required
                  value={credsForm.password}
                  onChange={(e) => setCredsForm((f) => ({ ...f, password: e.target.value }))}
                  placeholder="Steam password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={steamLoading}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {steamLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                  Sign In to Steam
                </button>
              </form>
            )}
          </div>
        )}
      </section>

      {/* GOG & Epic Cards */}
      <div className="grid gap-6 lg:grid-cols-2">
        {providers
          .filter((p) => p.provider !== 'steam')
          .map((provider) => {
            const info = instructions[provider.provider];
            const values = oauthInputs[provider.provider] ?? {};
            const loading = Boolean(oauthLoading[provider.provider]);

            return (
              <section
                key={provider.provider}
                className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/70 p-6"
              >
                <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-white">{provider.displayName}</h2>
                    <p className="text-xs text-slate-400">
                      {provider.gameCount ?? 0} game(s) imported
                    </p>
                  </div>
                  {provider.connected ? (
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {provider.accountLabel ?? 'Connected'}
                      </span>
                      <button
                        onClick={() => disconnect(provider.provider)}
                        className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                        title="Disconnect"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-400">
                      Not connected
                    </span>
                  )}
                </div>

                {info ? (
                  <div className="mt-4 flex-1 space-y-4">
                    <ol className="list-inside list-decimal space-y-1.5 text-sm text-slate-300">
                      {info.steps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                    <a
                      href={info.authUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-sm font-medium text-sky-300 hover:bg-sky-500/20"
                    >
                      Open {info.displayName} Login Page <ExternalLink className="h-3.5 w-3.5" />
                    </a>

                    {info.fields.map((field) => (
                      <div key={field.name} className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-400">
                          {field.label}
                        </label>
                        {field.multiline ? (
                          <textarea
                            rows={3}
                            value={values[field.name] ?? ''}
                            onChange={(e) =>
                              setOauthInputs((prev) => ({
                                ...prev,
                                [provider.provider]: {
                                  ...(prev[provider.provider] ?? {}),
                                  [field.name]: e.target.value,
                                },
                              }))
                            }
                            placeholder={field.placeholder}
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
                          />
                        ) : (
                          <input
                            type="text"
                            value={values[field.name] ?? ''}
                            onChange={(e) =>
                              setOauthInputs((prev) => ({
                                ...prev,
                                [provider.provider]: {
                                  ...(prev[provider.provider] ?? {}),
                                  [field.name]: e.target.value,
                                },
                              }))
                            }
                            placeholder={field.placeholder}
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
                          />
                        )}
                      </div>
                    ))}

                    <button
                      onClick={() => completeOAuth(provider.provider)}
                      disabled={loading}
                      className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                      {provider.connected ? `Reconnect ${info.displayName}` : `Connect ${info.displayName}`}
                    </button>
                  </div>
                ) : (
                  <p className="mt-4 text-sm text-slate-500">Loading login instructions...</p>
                )}
              </section>
            );
          })}
      </div>
    </div>
  );
}
