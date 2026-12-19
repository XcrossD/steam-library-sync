export class AuthExpiredError extends Error {
  public readonly provider: string;

  constructor(provider: string, message: string) {
    super(message);
    this.name = 'AuthExpiredError';
    this.provider = provider;
  }
}

export interface OwnedGame {
  provider: string;
  externalId: string;
  title: string;
  imageUrl?: string;
  storeUrl?: string;
}

export interface ProviderFetchProgress {
  stage: string;
  completed: number;
  total: number;
  itemsSoFar: number;
  detail?: string;
}

export interface AuthField {
  name: string;
  label: string;
  placeholder: string;
  multiline?: boolean;
}

export interface AuthInstructions {
  provider: string;
  displayName: string;
  authUrl: string;
  steps: string[];
  fields: AuthField[];
}

export interface ProviderAuthResult {
  accountLabel?: string;
  expiresAt?: string | null;
}

export interface ProviderConnectionStatus {
  provider: string;
  displayName: string;
  connected: boolean;
  accountLabel: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
  gameCount?: number;
}

export interface LibraryProvider {
  readonly id: string;
  readonly displayName: string;
  getAuthInstructions(): AuthInstructions;
  completeAuth(input: Record<string, string>): Promise<ProviderAuthResult>;
  getStatus(): ProviderConnectionStatus;
  disconnect(): void;
  fetchOwnedGames(onProgress?: (progress: ProviderFetchProgress) => void): Promise<OwnedGame[]>;
}
