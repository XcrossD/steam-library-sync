import type { LibraryProvider } from './types.js';

export class ProviderRegistry {
  private readonly providers = new Map<string, LibraryProvider>();

  register(provider: LibraryProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(id: string): LibraryProvider | undefined {
    return this.providers.get(id.toLowerCase());
  }

  list(): LibraryProvider[] {
    return Array.from(this.providers.values());
  }

  getConnected(): LibraryProvider[] {
    return this.list().filter((provider) => provider.getStatus().connected);
  }
}
