import { describe, expect, it } from 'vitest';
import { vec3 } from 'gl-matrix';
import { fitBox, rollRotation, screenTurn, type Vec3 } from '../cropFit';

const N = 40;
const DIMS: Vec3 = [N, N, N];
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Um "corpo" em caixa (30 × 10 × 20 voxels de 1 mm), girado `degrees` em z. */
function tiltedBody(degrees: number) {
  const mask = new Uint8Array(N * N * N);
  const a = (degrees * Math.PI) / 180;
  for (let k = 10; k < 30; k++)
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        // de volta para os eixos do corpo
        const x = (i - 20) * Math.cos(a) + (j - 20) * Math.sin(a);
        const y = -(i - 20) * Math.sin(a) + (j - 20) * Math.cos(a);
        if (Math.abs(x) <= 15 && Math.abs(y) <= 5)
          mask[i + N * (j + N * k)] = 1;
      }
  return { mask, dims: DIMS, toWorld: IDENTITY };
}

const size = ([low, high]: [Vec3, Vec3]) =>
  high.map((value, axis) => value - low[axis]);

describe('caixa de corte ajustada ao corpo', () => {
  it('corpo reto: a caixa abraça o corpo, com a folga', () => {
    const box = fitBox(tiltedBody(0), IDENTITY, 2)!;
    expect(box[0]).toEqual([3, 13, 8]);
    expect(box[1]).toEqual([37, 27, 31]);
  });

  it('corpo torto: nos eixos do aparelho a caixa sobra; girada, encaixa', () => {
    const body = tiltedBody(25);
    const loose = size(fitBox(body, IDENTITY, 0)!);
    const snug = size(fitBox(body, rollRotation([20, 20, 20], 25), 0)!);
    // 30 × 10 mm de corpo
    expect(snug[0]).toBeGreaterThan(28);
    expect(snug[0]).toBeLessThan(32);
    expect(snug[1]).toBeGreaterThan(8);
    expect(snug[1]).toBeLessThan(12.5);
    expect(loose[1]).toBeGreaterThan(18);
    // a altura (pés-cabeça) não muda com o giro
    expect(snug[2]).toBe(loose[2]);
  });

  it('a rotação leva o centro da caixa até o centro do corpo', () => {
    const turn = rollRotation([20, 20, 20], 25);
    const [low, high] = fitBox(tiltedBody(25), turn, 0)!;
    const center = vec3.transformMat4(
      vec3.create(),
      low.map((value, axis) => (value + high[axis]) / 2) as Vec3,
      turn as unknown as Float32Array
    );
    expect(center[0]).toBeCloseTo(20, 0);
    expect(center[1]).toBeCloseTo(20, 0);
  });

  it('máscara vazia: sem caixa', () => {
    const empty = { ...tiltedBody(0), mask: new Uint8Array(N * N * N) };
    expect(fitBox(empty, IDENTITY)).toBeNull();
  });

  it('giro no plano da tela: horário positivo, sem salto na volta', () => {
    const c = { x: 100, y: 100 };
    // da direita para baixo (y da tela cresce para baixo) = horário
    expect(screenTurn(c, { x: 200, y: 100 }, { x: 100, y: 200 })).toBeCloseTo(
      Math.PI / 2
    );
    expect(screenTurn(c, { x: 100, y: 200 }, { x: 200, y: 100 })).toBeCloseTo(
      -Math.PI / 2
    );
    // cruzando a linha de ±180°
    expect(
      Math.abs(screenTurn(c, { x: 0, y: 99 }, { x: 0, y: 101 }))
    ).toBeLessThan(0.1);
  });
});
