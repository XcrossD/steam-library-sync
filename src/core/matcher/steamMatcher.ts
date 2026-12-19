import type { MatchStatus, SteamCandidate } from '../db/database.js';
import { logger } from '../logger.js';
import {
  computeTitleSimilarity,
  sanitizeSteamSearchQuery,
  stripEditionSuffix,
} from './normalizer.js';

const STEAM_SEARCH_URL = 'https://store.steampowered.com/api/storesearch/';

interface SteamSearchItem {
  id: number;
  name: string;
  tiny_image?: string;
}

interface SteamSearchResponse {
  total: number;
  items?: SteamSearchItem[];
}

export interface MatchOutcome {
  bestMatch: SteamCandidate | null;
  confidence: number;
  status: Extract<MatchStatus, 'auto_matched' | 'pending_review' | 'unmatched'>;
  candidates: SteamCandidate[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SteamMatcher {
  private lastRequestAt = 0;

  constructor(
    private readonly options: {
      minDelayMs?: number;
      reviewThreshold?: number;
    } = {},
  ) {}

  private async throttle(): Promise<void> {
    const minDelay = this.options.minDelayMs ?? 400;
    const elapsed = Date.now() - this.lastRequestAt;
    if (elapsed < minDelay) {
      await sleep(minDelay - elapsed);
    }
    this.lastRequestAt = Date.now();
  }

  async searchStore(term: string): Promise<SteamSearchItem[]> {
    const clean = sanitizeSteamSearchQuery(term);
    if (!clean) return [];

    const url = `${STEAM_SEARCH_URL}?${new URLSearchParams({
      term: clean,
      l: 'english',
      cc: 'US',
    }).toString()}`;

    let attempt = 0;
    while (attempt < 3) {
      attempt += 1;
      await this.throttle();

      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      });

      if (response.status === 429) {
        const waitMs = 2000 * attempt;
        logger.warn(`Steam storesearch rate limited (429), retrying in ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        throw new Error(`Steam storesearch failed (${response.status}) for "${clean}"`);
      }

      const data = (await response.json()) as SteamSearchResponse;
      return data.items ?? [];
    }

    return [];
  }

  async match(title: string, autoSyncConfidence = 0.92): Promise<MatchOutcome> {
    const reviewThreshold = this.options.reviewThreshold ?? 0.65;
    const rawItems = await this.searchStore(title);
    const merged = new Map<number, SteamSearchItem>();
    for (const item of rawItems) merged.set(item.id, item);

    const scoreItems = (): SteamCandidate[] =>
      Array.from(merged.values())
        .map((item) => ({
          appId: item.id,
          name: item.name,
          imageUrl: item.tiny_image,
          confidence: computeTitleSimilarity(title, item.name),
        }))
        .sort((a, b) => b.confidence - a.confidence);

    let candidates = scoreItems();
    const stripped = stripEditionSuffix(title);
    if (
      stripped.length >= 2 &&
      stripped.toLowerCase() !== title.replace(/[™®©]/g, '').trim().toLowerCase() &&
      (!candidates[0] || candidates[0].confidence < 0.9)
    ) {
      const fallbackItems = await this.searchStore(stripped);
      for (const item of fallbackItems) merged.set(item.id, item);
      candidates = scoreItems();
    }

    const topFive = candidates.slice(0, 5);
    const best = topFive[0] ?? null;
    const confidence = best?.confidence ?? 0;

    if (best && confidence >= autoSyncConfidence) {
      return {
        bestMatch: best,
        confidence,
        status: 'auto_matched',
        candidates: topFive,
      };
    }

    if (best && confidence >= reviewThreshold) {
      return {
        bestMatch: best,
        confidence,
        status: 'pending_review',
        candidates: topFive,
      };
    }

    return {
      bestMatch: best,
      confidence,
      status: 'unmatched',
      candidates: topFive,
    };
  }
}
