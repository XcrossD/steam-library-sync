import { logger } from '../logger.js';
import { isNonGameTitle, stripEditionSuffix } from './normalizer.js';

const WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql';
const USER_AGENT = 'steam-library-sync/0.1 (https://github.com/XcrossD/steam-library-sync)';

export interface WikidataLookupGame {
  id: number;
  provider: string;
  title: string;
  storeUrl?: string | null;
}

export interface WikidataMatchResult {
  steamAppId: number;
  steamName: string;
  source: 'wikidata_gog' | 'wikidata_label';
}

interface SparqlBinding {
  [key: string]: { value: string } | undefined;
}

interface SparqlResponse {
  results?: {
    bindings?: SparqlBinding[];
  };
}

export function extractGogSlug(storeUrl?: string | null): string | null {
  if (!storeUrl) return null;
  const match = /\/game\/([a-z0-9_.-]+)/i.exec(storeUrl);
  if (!match) return null;
  return `game/${match[1].toLowerCase()}`;
}

function escapeSparqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, ' ');
}

function isQid(label: string): boolean {
  return /^Q\d+$/.test(label);
}

export class WikidataMatcher {
  private async query(sparql: string): Promise<SparqlBinding[]> {
    const url = `${WIKIDATA_SPARQL_URL}?format=json&query=${encodeURIComponent(sparql)}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/sparql-results+json',
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      throw new Error(`Wikidata SPARQL returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as SparqlResponse;
    return data.results?.bindings ?? [];
  }

  async lookupBatch(games: WikidataLookupGame[]): Promise<Map<number, WikidataMatchResult>> {
    const resolved = new Map<number, WikidataMatchResult>();
    if (games.length === 0) return resolved;

    // Pass A: GOG store slugs (wdt:P2725 -> wdt:P1733)
    const gogBySlug = new Map<string, WikidataLookupGame[]>();
    for (const game of games) {
      if (game.provider !== 'gog') continue;
      if (isNonGameTitle(game.title)) continue;
      const slug = extractGogSlug(game.storeUrl);
      if (!slug) continue;
      const list = gogBySlug.get(slug) ?? [];
      list.push(game);
      gogBySlug.set(slug, list);
    }

    const slugs = Array.from(gogBySlug.keys());
    for (let i = 0; i < slugs.length; i += 60) {
      const chunk = slugs.slice(i, i + 60);
      const values = chunk.map((s) => `"${escapeSparqlString(s)}"`).join(' ');
      const sparql = `
SELECT ?gogSlug ?steamId ?itemLabel WHERE {
  VALUES ?gogSlug { ${values} }
  ?item wdt:P2725 ?gogSlug .
  ?item wdt:P1733 ?steamId .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
      try {
        const bindings = await this.query(sparql);
        const bySlug = new Map<string, Map<number, string>>();
        for (const row of bindings) {
          const slug = row.gogSlug?.value?.toLowerCase();
          const steamIdRaw = row.steamId?.value;
          if (!slug || !steamIdRaw || !/^\d+$/.test(steamIdRaw)) continue;
          const appId = Number.parseInt(steamIdRaw, 10);
          const label = row.itemLabel?.value ?? '';
          let appMap = bySlug.get(slug);
          if (!appMap) {
            appMap = new Map();
            bySlug.set(slug, appMap);
          }
          if (!appMap.has(appId) || isQid(appMap.get(appId)!)) {
            appMap.set(appId, label);
          }
        }

        for (const [slug, appMap] of bySlug.entries()) {
          // Only accept unambiguous single Steam AppID per slug
          if (appMap.size !== 1) continue;
          const [[steamAppId, rawLabel]] = Array.from(appMap.entries());
          for (const game of gogBySlug.get(slug) ?? []) {
            resolved.set(game.id, {
              steamAppId,
              steamName: rawLabel && !isQid(rawLabel) ? rawLabel : game.title,
              source: 'wikidata_gog',
            });
          }
        }
      } catch (err) {
        logger.warn(
          `Wikidata GOG slug lookup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Pass B: Exact English label / alias lookup for remaining games
    const byTitleLower = new Map<string, WikidataLookupGame[]>();
    const titleVariants: string[] = [];
    const seenVariantLower = new Set<string>();

    const registerVariant = (variant: string, game: WikidataLookupGame) => {
      const clean = variant.replace(/[™®©]/g, '').trim();
      if (clean.length < 2) return;
      const lower = clean.toLowerCase();
      const list = byTitleLower.get(lower) ?? [];
      if (!list.some((g) => g.id === game.id)) {
        list.push(game);
        byTitleLower.set(lower, list);
      }
      if (!seenVariantLower.has(lower)) {
        seenVariantLower.add(lower);
        titleVariants.push(clean);
      }
    };

    for (const game of games) {
      if (resolved.has(game.id)) continue;
      if (isNonGameTitle(game.title)) continue;
      registerVariant(game.title, game);
      const stripped = stripEditionSuffix(game.title);
      if (stripped.toLowerCase() !== game.title.replace(/[™®©]/g, '').trim().toLowerCase()) {
        registerVariant(stripped, game);
      }
    }

    for (let i = 0; i < titleVariants.length; i += 40) {
      const chunk = titleVariants.slice(i, i + 40);
      const values = chunk.map((t) => `"${escapeSparqlString(t)}"@en`).join(' ');
      const sparql = `
SELECT ?title ?steamId ?itemLabel WHERE {
  VALUES ?title { ${values} }
  { ?item rdfs:label ?title . } UNION { ?item skos:altLabel ?title . }
  ?item wdt:P1733 ?steamId .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
      try {
        const bindings = await this.query(sparql);
        const byQueryLower = new Map<string, Map<number, string>>();
        for (const row of bindings) {
          const title = row.title?.value?.toLowerCase();
          const steamIdRaw = row.steamId?.value;
          if (!title || !steamIdRaw || !/^\d+$/.test(steamIdRaw)) continue;
          const appId = Number.parseInt(steamIdRaw, 10);
          const label = row.itemLabel?.value ?? '';
          let appMap = byQueryLower.get(title);
          if (!appMap) {
            appMap = new Map();
            byQueryLower.set(title, appMap);
          }
          if (!appMap.has(appId) || isQid(appMap.get(appId)!)) {
            appMap.set(appId, label);
          }
        }

        for (const [lower, appMap] of byQueryLower.entries()) {
          // Only accept unambiguous single Steam AppID
          if (appMap.size !== 1) continue;
          const [[steamAppId, rawLabel]] = Array.from(appMap.entries());
          for (const game of byTitleLower.get(lower) ?? []) {
            if (resolved.has(game.id)) continue;
            resolved.set(game.id, {
              steamAppId,
              steamName: rawLabel && !isQid(rawLabel) ? rawLabel : game.title,
              source: 'wikidata_label',
            });
          }
        }
      } catch (err) {
        logger.warn(
          `Wikidata title lookup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (resolved.size > 0) {
      logger.info(`Wikidata resolved ${resolved.size} game(s) directly to Steam AppIDs`);
    }
    return resolved;
  }
}
