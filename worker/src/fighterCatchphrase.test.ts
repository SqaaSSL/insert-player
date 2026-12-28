import { describe, expect, it } from 'vitest';
import { MAX_FIGHTER_CATCHPHRASE_CHARS, normalizeFighterCatchphrase } from './fighters';

describe('fighter catchphrase normalization', () => {
  it('keeps the stored line when the field is absent and clears it on null or blank', () => {
    expect(normalizeFighterCatchphrase(undefined, 'Stay down.')).toBe('Stay down.');
    expect(normalizeFighterCatchphrase(null, 'Stay down.')).toBeNull();
    expect(normalizeFighterCatchphrase('   ', 'Stay down.')).toBeNull();
    expect(normalizeFighterCatchphrase(42, 'Stay down.')).toBe('Stay down.');
  });

  it('trims, bounds and strips control characters from a new line', () => {
    expect(normalizeFighterCatchphrase('  ¡Vamos, Murcia!  ', null)).toBe('¡Vamos, Murcia!');
    expect(normalizeFighterCatchphrase('a'.repeat(200), null)).toHaveLength(MAX_FIGHTER_CATCHPHRASE_CHARS);
    expect(normalizeFighterCatchphrase('no\u0000control\u0007chars', null)).toBe('no control chars');
  });
});
