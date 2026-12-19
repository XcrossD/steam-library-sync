import path from 'node:path';
import { loadEnvConfig, type EnvConfig } from './config.js';
import { SecretCipher } from './crypto.js';
import { AppDatabase } from './db/database.js';
import { setLogLevel } from './logger.js';
import { IgdbClient } from './matcher/igdb.js';
import { SteamMatcher } from './matcher/steamMatcher.js';
import { WikidataMatcher } from './matcher/wikidata.js';
import { WebhookNotifier } from './notifications/webhook.js';
import { EpicProvider } from './providers/epic.js';
import { GogProvider } from './providers/gog.js';
import { ProviderRegistry } from './providers/registry.js';
import { SteamClient } from './providers/steam.js';
import { SyncScheduler } from './scheduler.js';
import { SyncEngine } from './sync/engine.js';

export interface AppContext {
  env: EnvConfig;
  db: AppDatabase;
  registry: ProviderRegistry;
  steam: SteamClient;
  matcher: SteamMatcher;
  wikidata: WikidataMatcher;
  igdb: IgdbClient;
  notifier: WebhookNotifier;
  engine: SyncEngine;
  scheduler: SyncScheduler;
  close(): void;
}

export function createAppContext(): AppContext {
  const env = loadEnvConfig();
  setLogLevel(env.logLevel);

  const cipher = SecretCipher.fromEnvOrKeyfile(env.dataDir, env.encryptionKey);
  const dbPath = path.join(env.dataDir, 'sync.db');
  const db = new AppDatabase(dbPath, cipher);
  db.markInterruptedSyncRuns();

  // Seed initial settings from env vars only if not yet explicitly saved
  const initialSettings = db.getSettings();
  if (!initialSettings.webhookUrl && env.webhookUrlEnv) {
    db.updateSettings({
      webhookUrl: env.webhookUrlEnv,
      ...(env.webhookTypeEnv ? { webhookType: env.webhookTypeEnv } : {}),
      ...(env.webhookAuthHeaderEnv ? { webhookAuthHeader: env.webhookAuthHeaderEnv } : {}),
    });
  }
  if (env.cronScheduleEnv && !initialSettings.cronEnabled) {
    db.updateSettings({
      cronEnabled: true,
      cronSchedule: env.cronScheduleEnv,
    });
  }

  const registry = new ProviderRegistry();
  registry.register(new GogProvider(db));
  registry.register(new EpicProvider(db));

  const steam = new SteamClient(db);
  const matcher = new SteamMatcher();
  const wikidata = new WikidataMatcher();
  const igdb = new IgdbClient(db);

  const notifier = new WebhookNotifier(() => {
    const s = db.getSettings();
    return {
      url: s.webhookUrl || env.webhookUrlEnv,
      type: s.webhookType,
      authHeader: s.webhookAuthHeader || env.webhookAuthHeaderEnv,
      notifyOnChangesOnly: s.webhookNotifyOnChangesOnly,
    };
  });

  const engine = new SyncEngine(db, registry, steam, matcher, notifier, 600, wikidata, igdb);

  const scheduler = new SyncScheduler(async () => {
    await engine.runSync({ trigger: 'cron' });
  });

  return {
    env,
    db,
    registry,
    steam,
    matcher,
    wikidata,
    igdb,
    notifier,
    engine,
    scheduler,
    close() {
      scheduler.stop();
      db.close();
    },
  };
}
