import { describe, expect, it } from 'vitest';
import {
  computeTitleSimilarity,
  normalizeTitle,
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
    expect(stripEditionSuffix('Disco Elysium - The Final Cut')).toBe('Disco Elysium - The Final Cut');
    expect(stripEditionSuffix('Hollow Knight (Complete Edition)')).toBe('Hollow Knight');
    expect(stripEditionSuffix("Baldur's Gate II: Enhanced Edition")).toBe("Baldur's Gate II");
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
