/**
 * CatStudio — caixa de corte ajustada ao corpo: em vez de seguir os eixos do
 * aparelho, a caixa abraça o paciente (sem a mesa) e gira junto com ele
 * quando ele está torto na mesa. As contas, sem tela.
 */
import { mat4, vec3 } from 'gl-matrix';
import type { Matrix } from './cropRotation';

export type Vec3 = [number, number, number];
export type Bounds = [Vec3, Vec3];

/** Folga (mm) entre a pele e as faces da caixa. */
export const BODY_MARGIN_MM = 8;

/**
 * A menor caixa que contém os voxels marcados em `mask`, medida nos eixos da
 * caixa girada: devolve os cantos da caixa ANTES do giro (a rotação da caixa
 * leva esses cantos até o corpo). null se a máscara está vazia.
 */
export function fitBox(
  body: { mask: Uint8Array; dims: Vec3; toWorld: ArrayLike<number> },
  rotation: Matrix,
  margin = BODY_MARGIN_MM
): Bounds | null {
  const [nx, ny] = body.dims;
  // voxel → mm → mm "desgirado"
  const back = mat4.invert(mat4.create(), rotation as unknown as mat4);
  if (!back) return null;
  const m = mat4.multiply(mat4.create(), back, body.toWorld as unknown as mat4);
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < body.mask.length; index++) {
    if (!body.mask[index]) continue;
    const i = index % nx;
    const j = Math.floor(index / nx) % ny;
    const k = Math.floor(index / (nx * ny));
    for (let axis = 0; axis < 3; axis++) {
      const value =
        m[axis] * i + m[4 + axis] * j + m[8 + axis] * k + m[12 + axis];
      if (value < low[axis]) low[axis] = value;
      if (value > high[axis]) high[axis] = value;
    }
  }
  if (low[0] === Infinity) return null;
  return [
    low.map((value) => value - margin) as Vec3,
    high.map((value) => value + margin) as Vec3,
  ];
}

/** Giro em torno do eixo do corpo (pés-cabeça), em graus, passando por `pivot`. */
export function rollRotation(pivot: Vec3, degrees: number): Matrix {
  const out = mat4.create();
  mat4.translate(out, out, pivot);
  mat4.rotateZ(out, out, (degrees * Math.PI) / 180);
  mat4.translate(out, out, vec3.negate(vec3.create(), pivot));
  return Array.from(out);
}

/**
 * Ângulo (radianos, positivo = horário na tela) que o cursor andou em volta
 * do centro da vista, entre duas posições em pixels.
 */
export function screenTurn(
  center: { x: number; y: number },
  from: { x: number; y: number },
  to: { x: number; y: number }
): number {
  const before = Math.atan2(from.y - center.y, from.x - center.x);
  const after = Math.atan2(to.y - center.y, to.x - center.x);
  let turn = after - before;
  if (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn < -Math.PI) turn += 2 * Math.PI;
  return turn;
}
