import { describe, it, expect } from 'vitest';
import { splitLabel } from '../split';
import type { Dims } from '../mask';
import { startGrow, growLayers } from '../grow';
import { growBack, rememberGrow, forgetGrow, growBackViews } from '../growBack';
import { forgetSculpts } from '../state';

const dims: Dims = [40, 20, 20];
const at = (x: number, y: number, z: number) => x + 40 * (y + 20 * z);

/** Duas bolas (raios 6 e 5) ligadas por um tubo fino. */
function dumbbell(id: number) {
  const labels = new Uint8Array(40 * 20 * 20);
  for (let z = 0; z < 20; z++)
    for (let y = 0; y < 20; y++)
      for (let x = 0; x < 40; x++) {
        const a = Math.hypot(x - 9, y - 10, z - 10) <= 6;
        const b = Math.hypot(x - 30, y - 10, z - 10) <= 5;
        const tube = x >= 9 && x <= 30 && Math.hypot(y - 10, z - 10) <= 1.5;
        if (a || b || tube) labels[at(x, y, z)] = id;
      }
  return labels;
}

describe('dividir um objeto em dois', () => {
  it('parte no estreitamento: a bola menor vira o objeto novo', () => {
    const labels = dumbbell(3);
    const total = labels.reduce((n, v) => n + Number(v === 3), 0);
    const result = splitLabel(labels, dims, { id: 3, newId: 7 })!;
    expect(result).not.toBeNull();
    expect(result.moved + result.stayed).toBe(total);
    expect(labels[at(9, 10, 10)]).toBe(3);
    expect(labels[at(30, 10, 10)]).toBe(7);
    expect(result.moved).toBeLessThan(result.stayed);
    // nada fora do objeto foi tocado
    expect(labels.reduce((n, v) => n + Number(v !== 0), 0)).toBe(total);
  });

  it('sem estreitamento (uma bola só) ou objeto vazio: não divide', () => {
    const ball = new Uint8Array(40 * 20 * 20);
    for (let z = 0; z < 20; z++)
      for (let y = 0; y < 20; y++)
        for (let x = 0; x < 40; x++)
          if (Math.hypot(x - 15, y - 10, z - 10) <= 7) ball[at(x, y, z)] = 1;
    const copy = ball.slice();
    expect(splitLabel(ball, dims, { id: 1, newId: 2 })).toBeNull();
    expect([...ball]).toEqual([...copy]);
    expect(splitLabel(ball, dims, { id: 9, newId: 2 })).toBeNull();
  });
});

describe('recuar o último crescer', () => {
  it('devolve os últimos voxels ao que eram e pode avançar de novo', () => {
    forgetSculpts();
    const scalars = new Int16Array(40 * 20 * 20).fill(-1000);
    for (let x = 2; x < 38; x++) scalars[at(x, 10, 10)] = 300;
    const into = new Uint8Array(scalars.length);
    into[at(30, 10, 10)] = 5; // um voxel de outro objeto no caminho
    const grower = startGrow(
      { dims, scalars, hidden: new Uint8Array(scalars.length) },
      at(2, 10, 10),
      { threshold: 100, keep: false, into, value: 2 }
    )!;
    for (let n = 0; n < 40; n++) growLayers(grower, 1);
    expect(into[at(37, 10, 10)]).toBe(2);
    expect(into[at(30, 10, 10)]).toBe(2);
    rememberGrow('exame', grower, { id: 2, name: 'Vaso 1' });
    expect(growBackViews.exame.total).toBe(36);
    expect(growBack('exame', 0.5)).toBe(18);
    expect(into[at(19, 10, 10)]).toBe(2);
    expect(into[at(20, 10, 10)]).toBe(0);
    expect(into[at(30, 10, 10)]).toBe(5); // o outro objeto volta a ser dele
    expect(growBack('exame', 1)).toBe(36);
    expect(into[at(37, 10, 10)]).toBe(2);
    forgetGrow('exame');
    expect(growBack('exame', 0.5)).toBe(-1);
  });
});
