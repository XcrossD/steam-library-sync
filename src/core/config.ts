import path from 'node:path';

export type WebhookType = 'auto' | 'discord' | 'ntfy' | 'generic';

export interface AppSettings {
  autoSyncConfidence: number;
  dryRunDefault: boolean;
  cronEnabled: boolean;
  cronSchedule: string;
  rematchUnmatchedDays: number;
  webhookUrl: string;
  webhookType: WebhookType;
  webhookAuthHeader: string;
  webhookNotifyOnChangesOnly: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  autoSyncConfidence: 0.92,
  dryRunDefault: false,
  cronEnabled: false,
  cronSchedule: '0 3 * * *',
  rematchUnmatchedDays: 30,
  webhookUrl: '',
  webhookType: 'auto',
  webhookAuthHeader: '',
  webhookNotifyOnChangesOnly: true,
};

export interface EnvConfig {
  dataDir: string;
  host: string;
  port: number;
  webPassword: string;
  encryptionKey: string;
  cronScheduleEnv: string;
  webhookUrlEnv: string;
  webhookTypeEnv: WebhookType | '';
  webhookAuthHeaderEnv: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export function loadEnvConfig(): EnvConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  const rawPort = Number.parseInt(process.env.PORT || '3847', 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 3847;
  const rawType = (process.env.WEBHOOK_TYPE || '').toLowerCase();
  const webhookTypeEnv: WebhookType | '' =
    rawType === 'auto' || rawType === 'discord' || rawType === 'ntfy' || rawType === 'generic'
      ? rawType
      : '';
  const rawLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
  const logLevel =
    rawLevel === 'debug' || rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error'
      ? rawLevel
      : 'info';

  return {
    dataDir,
    host: process.env.HOST || '127.0.0.1',
    port,
    webPassword: process.env.WEB_PASSWORD || '',
    encryptionKey: process.env.ENCRYPTION_KEY || '',
    cronScheduleEnv: process.env.CRON_SCHEDULE || '',
    webhookUrlEnv: process.env.WEBHOOK_URL || '',
    webhookTypeEnv,
    webhookAuthHeaderEnv: process.env.WEBHOOK_AUTH_HEADER || '',
    logLevel,
  };
}
