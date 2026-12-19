import { describe, expect, it } from 'vitest';
import {
  computeTitleSimilarity,
  extractSequelNumber,
  isNonGameTitle,
  normalizeTitle,
  sanitizeSteamSearchQuery,
  stripEditionSuffix,
} from '../src/core/matcher/normalizer.js';

describe('normalizer', () => {
  it('normalizes trademarks, accents, punctuation, leading "the", and roman numerals', () => {
    expect(normalizeTitle('The Witcher III: Wild Hunt™')).toBe('witcher 3 wild hunt');
    expect(normalizeTitle('Pokémon & Friends')).toBe('pokemon and friends');
    expect(normalizeTitle('Grand Theft Auto IV')).toBe('grand theft auto 4');
    expect(normalizeTitle('Civilization VI')).toBe('civilization 6');
  });

  it('strips common edition suffixes cleanly', () => {
    expect(stripEditionSuffix('Cyberpunk 2077: Ultimate Edition')).toBe('Cyberpunk 2077');
    expect(stripEditionSuffix('Control - Game of the Year Edition')).toBe('Control');
    expect(stripEditionSuffix('Disco Elysium - The Final Cut')).toBe('Disco Elysium');
    expect(stripEditionSuffix('Hollow Knight (Complete Edition)')).toBe('Hollow Knight');
    expect(stripEditionSuffix("Baldur's Gate II: Enhanced Edition")).toBe("Baldur's Gate II");
    expect(stripEditionSuffix('Shadowrun: Hong Kong - Extended Edition')).toBe('Shadowrun: Hong Kong');
    expect(stripEditionSuffix('The First Templar - Steam Special Edition')).toBe('The First Templar');
  });

  it('sanitizes Steam search queries by replacing hyphens and colons with spaces', () => {
    expect(sanitizeSteamSearchQuery('Alba - A Wildlife Adventure')).toBe('Alba A Wildlife Adventure');
    expect(sanitizeSteamSearchQuery('Brothers - A Tale of Two Sons™')).toBe(
      'Brothers A Tale of Two Sons',
    );
    expect(sanitizeSteamSearchQuery('3 out of 10, EP 1: "Welcome"')).toBe(
      '3 out of 10, EP 1 Welcome',
    );
  });

  it('identifies non-game extras, dev kits, editors, and soundtracks', () => {
    expect(isNonGameTitle("Baldur's Gate 3 Goodie Pack")).toBe(true);
    expect(isNonGameTitle('ARK ModKit (UE4)')).toBe(true);
    expect(isNonGameTitle('Conan Exiles Dev Kit')).toBe(true);
    expect(isNonGameTitle('Chivalry 2 - Public Testing')).toBe(true);
    expect(isNonGameTitle('Football Manager 2022 Editor')).toBe(true);
    expect(isNonGameTitle('Barony (Beta)')).toBe(true);
    expect(isNonGameTitle('Q.U.B.E. 2 Soundtrack')).toBe(true);
    expect(isNonGameTitle('Hades')).toBe(false);
    expect(isNonGameTitle('The Outer Worlds')).toBe(false);
  });

  it('extracts sequel numbers and caps sequel mismatches', () => {
    expect(extractSequelNumber('The Outer Worlds')).toBeNull();
    expect(extractSequelNumber('The Outer Worlds 2')).toBe('2');
    expect(extractSequelNumber('Blood Omen 2: Legacy of Kain')).toBe('2');
    expect(extractSequelNumber('Ultima Underworld I')).toBe('1');
    expect(extractSequelNumber('Ultima Underworld II')).toBe('2');
    expect(extractSequelNumber('Cyberpunk 2077')).toBeNull();

    expect(computeTitleSimilarity('The Outer Worlds', 'The Outer Worlds 2')).toBeLessThanOrEqual(0.55);
    expect(computeTitleSimilarity('Fallout', 'Fallout 4')).toBeLessThanOrEqual(0.55);
    expect(computeTitleSimilarity('Nioh: The Complete Edition', 'Nioh 2 – The Complete Edition')).toBeLessThanOrEqual(0.55);
    expect(computeTitleSimilarity('Blood Omen: Legacy of Kain', 'Blood Omen 2: Legacy of Kain')).toBeLessThanOrEqual(0.55);
    expect(computeTitleSimilarity('Ultima™ Underworld I', 'Ultima™ Underworld II')).toBeLessThanOrEqual(0.55);
  });

  it('scores exact matches at 1.0', () => {
    expect(computeTitleSimilarity('Hades', 'Hades')).toBe(1.0);
    expect(computeTitleSimilarity('The Witcher 3: Wild Hunt™', 'The Witcher III: Wild Hunt')).toBe(
      1.0,
    );
  });

  it('scores edition-stripped exact matches at 0.94', () => {
    expect(
      computeTitleSimilarity('The Witcher 3: Wild Hunt - Game of the Year Edition', 'The Witcher 3: Wild Hunt'),
    ).toBe(0.94);
    expect(computeTitleSimilarity('Control Ultimate Edition', 'Control')).toBe(0.94);
  });

  it('penalizes soundtracks, demos, and DLC when source is a base game', () => {
    const scoreOst = computeTitleSimilarity('Hades', 'Hades Original Soundtrack');
    const scoreDemo = computeTitleSimilarity('Hades', 'Hades Demo');
    const scoreExactOst = computeTitleSimilarity('Hades - Soundtrack', 'Hades - Soundtrack');

    expect(scoreOst).toBeLessThan(0.5);
    expect(scoreDemo).toBeLessThan(0.5);
    expect(scoreExactOst).toBe(1.0);
  });

  it('assigns intermediate scores to partial/ambiguous matches', () => {
    const score = computeTitleSimilarity('Prey', 'Prey (2017)');
    expect(score).toBeGreaterThanOrEqual(0.65);
    expect(score).toBeLessThan(0.94);
  });
});
