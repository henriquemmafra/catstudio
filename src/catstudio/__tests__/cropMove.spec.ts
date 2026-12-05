import { describe, expect, it } from 'vitest';
import { insideRanges, shiftRange } from '@/src/catstudio/cropMove';

describe('recorte: mover a caixa inteira', () => {
  it('desloca sem mudar o tamanho', () => {
    expect(shiftRange([10, 30], [0, 100], 15)).toEqual([25, 45]);
    expect(shiftRange([10, 30], [0, 100], -4)).toEqual([6, 26]);
  });
  it('para na borda do exame, com o mesmo tamanho', () => {
    expect(shiftRange([10, 30], [0, 100], 500)).toEqual([80, 100]);
    expect(shiftRange([10, 30], [0, 100], -500)).toEqual([0, 20]);
  });
  it('sabe se o ponto está dentro da caixa', () => {
    const ranges = [
      [10, 30],
      [5, 8],
    ] as const;
    expect(insideRanges([20, 6], ranges)).toBe(true);
    expect(insideRanges([31, 6], ranges)).toBe(false);
    expect(insideRanges([20, 9], ranges)).toBe(false);
  });
});
