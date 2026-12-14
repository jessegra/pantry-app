import { describe, expect, it } from 'vitest';
import { builtInGuess } from './icons';
import { seedItems } from '../domain/seed';

describe('builtInGuess', () => {
  it('matches the sample data categories', () => {
    for (const item of seedItems) expect([item.name, builtInGuess(item.name)]).toEqual([item.name, item.category]);
  });
  it('falls back to generic', () => {
    expect(builtInGuess('Mystery jar')).toBe('generic');
    expect(builtInGuess('Tortillas')).toBe('grains');
    expect(builtInGuess('Lemons')).toBe('produce');
  });
});

describe('household before food words', () => {
  it('shaving cream and dish soap are household; tortilla wraps and heavy cream are food', () => {
    expect(builtInGuess('Shaving cream')).toBe('household');
    expect(builtInGuess('Dish soap')).toBe('household');
    expect(builtInGuess('Toothpaste')).toBe('household');
    expect(builtInGuess('Plastic wrap')).toBe('household');
    expect(builtInGuess('Heavy cream')).toBe('dairy');
    expect(builtInGuess('Tortilla wraps')).toBe('grains');
  });
});
