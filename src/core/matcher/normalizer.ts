const EDITION_PATTERNS: RegExp[] = [
  /\s*[-:–—]?\s*\(?\bgame of the year(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bgoty(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bcomplete(?: edition| collection)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bdefinitive(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bultimate(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\benhanced(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bextended(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bdirector'?s cut\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bthe final cut\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bfinal cut\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bremastered(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bhd(?: remaster| edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bsteam special(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bspecial(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bdigital deluxe(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bdeluxe(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\blegacy(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bgold(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bstandard(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bcollector'?s(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\b\d+(?:st|nd|rd|th)\s+anniversary(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\banniversary(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\broyal(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\breloaded\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bunlimited match\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bpc(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bfull(?: game| edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bclassic(?: edition)?\b\)?\s*$/i,
  /\s*[-:–—]?\s*\(?\bexpanded(?: edition)?\b\)?\s*$/i,
  /\s+\bvr\b\s*$/i,
];

const ROMAN_MAP: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
};

const NON_GAME_TITLE_PATTERNS: RegExp[] = [
  /\b(?:digital\s+)?goodie(?:s)?\s*(?:pack|collection|content)?\b/i,
  /\b(?:mod\s*kit|dev\s*kit|sdk|dedicated\s*server)\b/i,
  /\bpublic\s*test(?:ing)?\b/i,
  /\b(?:in-?game\s+)?editor\b/i,
  /\((?:beta|alpha|pts|test|demo)\)\s*$/i,
  /\b(?:original\s+)?soundtrack\b|\bost\b$/i,
  /\b(?:digital\s+)?art\s*book\b/i,
];

const NON_GAME_TOKENS = [
  'soundtrack',
  'ost',
  'demo',
  'artbook',
  'art book',
  'wallpaper',
  'season pass',
  'upgrade pack',
  'supporter pack',
  'expansion pass',
  'dlc',
];

export function isNonGameTitle(title: string): boolean {
  const clean = title.replace(/[™®©]/g, '').trim();
  return NON_GAME_TITLE_PATTERNS.some((pattern) => pattern.test(clean));
}

export function sanitizeSteamSearchQuery(title: string): string {
  return title
    .replace(/[™®©]/g, '')
    .replace(/["“”]/g, '')
    .replace(/[-:–—/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeTitle(raw: string): string {
  const s = raw
    .replace(/[™®©]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Convert Roman numerals when not the first/only word
  const tokens = s.split(' ');
  const converted = tokens.map((tok, idx) => {
    if (idx > 0 && Object.prototype.hasOwnProperty.call(ROMAN_MAP, tok)) {
      return ROMAN_MAP[tok];
    }
    return tok;
  });

  // Drop leading "the " for consistent matching across storefronts
  if (converted.length > 1 && converted[0] === 'the') {
    converted.shift();
  }

  return converted.join(' ').trim();
}

export function stripEditionSuffix(raw: string): string {
  let current = raw.replace(/[™®©]/g, '').trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of EDITION_PATTERNS) {
      const next = current.replace(pattern, '').trim();
      if (next.length >= 2 && next !== current) {
        current = next;
        changed = true;
      }
    }
  }
  return current.replace(/[-:–—\s]+$/g, '').trim();
}

function stripTrailingYear(raw: string): string {
  return raw.replace(/\s*\((?:19|20)\d{2}\)\s*$/g, '').trim();
}

function isSequelInt(token: string): boolean {
  if (!/^\d{1,2}$/.test(token)) return false;
  const n = Number.parseInt(token, 10);
  return n >= 1 && n <= 20;
}

export function extractSequelNumber(rawOrNormalized: string): string | null {
  const cleaned = stripTrailingYear(stripEditionSuffix(rawOrNormalized));

  // First check number right before a colon/dash subtitle (e.g. "Blood Omen 2: Legacy of Kain")
  const head = cleaned.split(/[:–—-]/)[0]?.trim();
  if (head && head !== cleaned) {
    const headNorm = normalizeTitle(head);
    const headTokens = headNorm.split(' ').filter(Boolean);
    const lastHead = headTokens[headTokens.length - 1];
    if (headTokens.length > 1 && lastHead && isSequelInt(lastHead)) {
      return lastHead;
    }
  }

  const norm = normalizeTitle(cleaned);
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length < 2) return null;
  const last = tokens[tokens.length - 1];
  if (last && isSequelInt(last)) {
    return last;
  }
  return null;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[b.length];
}

function isNonGameCandidate(sourceLower: string, candidateLower: string): boolean {
  for (const marker of NON_GAME_TOKENS) {
    if (candidateLower.includes(marker) && !sourceLower.includes(marker)) {
      return true;
    }
  }
  return false;
}

export function computeTitleSimilarity(queryTitle: string, candidateTitle: string): number {
  const normQuery = normalizeTitle(queryTitle);
  const normCandidate = normalizeTitle(candidateTitle);
  if (!normQuery || !normCandidate) return 0;

  const nonGamePenalty = isNonGameCandidate(
    queryTitle.toLowerCase(),
    candidateTitle.toLowerCase(),
  );

  // Sequel guard: prevent "The Outer Worlds" matching "The Outer Worlds 2",
  // "Fallout" matching "Fallout 4", "Blood Omen" matching "Blood Omen 2", etc.
  const qSeq = extractSequelNumber(queryTitle);
  const cSeq = extractSequelNumber(candidateTitle);
  const sequelMismatch = qSeq !== cSeq;

  if (normQuery === normCandidate) {
    return nonGamePenalty ? 0.45 : 1.0;
  }

  const baseQuery = normalizeTitle(stripEditionSuffix(queryTitle));
  const baseCandidate = normalizeTitle(stripEditionSuffix(candidateTitle));
  if (baseQuery && baseCandidate && baseQuery === baseCandidate && !sequelMismatch) {
    return nonGamePenalty ? 0.4 : 0.94;
  }

  // Handle disambiguating release years like "Prey" vs "Prey (2017)" -> hold in pending_review
  const yQuery = normalizeTitle(stripTrailingYear(stripEditionSuffix(queryTitle)));
  const yCandidate = normalizeTitle(stripTrailingYear(stripEditionSuffix(candidateTitle)));
  if (yQuery && yCandidate && yQuery === yCandidate && !sequelMismatch) {
    return nonGamePenalty ? 0.4 : 0.82;
  }

  const qTokens = new Set(normQuery.split(' ').filter(Boolean));
  const cTokens = new Set(normCandidate.split(' ').filter(Boolean));
  let intersection = 0;
  for (const tok of qTokens) {
    if (cTokens.has(tok)) intersection += 1;
  }
  const dice = (2 * intersection) / (qTokens.size + cTokens.size);

  const maxLen = Math.max(normQuery.length, normCandidate.length);
  const editSim = 1 - levenshtein(normQuery, normCandidate) / maxLen;

  let baseSim = 0;
  if (baseQuery && baseCandidate && (baseQuery !== normQuery || baseCandidate !== normCandidate)) {
    const bMax = Math.max(baseQuery.length, baseCandidate.length);
    baseSim = 1 - levenshtein(baseQuery, baseCandidate) / bMax;
  }

  let score = Math.min(0.91, Math.max(dice * 0.55 + editSim * 0.45, baseSim * 0.9));

  if (sequelMismatch) {
    score = Math.min(score, 0.55);
  }
  if (nonGamePenalty) {
    score = Math.min(score, 0.45);
  }

  return Math.round(score * 1000) / 1000;
}
