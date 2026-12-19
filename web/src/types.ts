export type MatchStatus =
  | 'auto_matched'
  | 'pending_review'
  | 'approved'
  | 'unmatched'
  | 'skipped'
  | 'owned_on_steam'
  | 'already_ignored'
  | 'synced'
  | 'undone';

export interface ProviderStatus {
  provider: string;
  displayName: string;
  connected: boolean;
  accountLabel: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
  gameCount?: number;
}

export interface WishlistOverlap {
  gameId: number;
  provider: string;
  title: string;
  steamAppId: number;
  steamName: string;
  steamImageUrl: string | null;
  status: MatchStatus | null;
}

export interface SchedulerStatus {
  enabled: boolean;
  expression: string;
  valid: boolean;
  nextRun: string | null;
}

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

export interface SyncRunRecord {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger: string;
  dry_run: boolean;
  status: 'running' | 'completed' | 'failed';
  summary: SyncRunSummary | null;
  error_message: string | null;
}

export type SyncPhase =
  | 'idle'
  | 'steam_auth'
  | 'fetching_libraries'
  | 'matching_games'
  | 'syncing_steam'
  | 'finalizing';

export interface SyncProgress {
  running: boolean;
  runId: number | null;
  dryRun: boolean;
  phase: SyncPhase;
  phaseLabel: string;
  currentItem: string | null;
  completed: number;
  total: number;
  percent: number;
  startedAt: string | null;
  elapsedMs: number;
  etaSeconds: number | null;
  cancelRequested: boolean;
  stats: {
    gamesFetched: number;
    newlyMatched: number;
    autoMatched: number;
    pendingReview: number;
    unmatched: number;
    newlySynced: number;
    wouldSync: number;
    ownedOnSteam: number;
    alreadyIgnored: number;
  };
}

export interface WishlistRemovalProgress {
  running: boolean;
  completed: number;
  total: number;
  percent: number;
  currentItem: string | null;
  removed: number;
  failed: number;
  elapsedMs: number;
  etaSeconds: number | null;
  cancelRequested: boolean;
  lastError: string | null;
}

export interface IgdbStatus {
  configured: boolean;
  clientId: string | null;
  hasSecret: boolean;
}

export interface AppStatusResponse {
  providers: ProviderStatus[];
  counts: Record<string, number>;
  wishlistOverlaps: WishlistOverlap[];
  lastRun: SyncRunRecord | null;
  scheduler: SchedulerStatus;
  syncRunning: boolean;
  progress: SyncProgress;
  wishlistRemovalProgress: WishlistRemovalProgress;
}

export interface SteamCandidate {
  appId: number;
  name: string;
  imageUrl?: string;
  confidence: number;
}

export interface GameItem {
  id: number;
  provider: string;
  external_id: string;
  title: string;
  image_url: string | null;
  store_url: string | null;
  steam_app_id: number | null;
  steam_name: string | null;
  steam_image_url: string | null;
  confidence: number | null;
  status: MatchStatus | null;
  matched_at: string | null;
  synced_to_steam_at: string | null;
  steam_sync_error: string | null;
  on_wishlist: boolean;
  candidates?: SteamCandidate[];
}

export interface AuthInstructions {
  provider: string;
  displayName: string;
  authUrl: string;
  steps: string[];
  fields: {
    name: string;
    label: string;
    placeholder: string;
    multiline?: boolean;
  }[];
}

export interface AppSettings {
  autoSyncConfidence: number;
  dryRunDefault: boolean;
  cronEnabled: boolean;
  cronSchedule: string;
  rematchUnmatchedDays: number;
  webhookUrl: string;
  webhookType: 'auto' | 'discord' | 'ntfy' | 'generic';
  webhookAuthHeader: string;
  webhookNotifyOnChangesOnly: boolean;
}
