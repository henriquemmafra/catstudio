import type { Dims } from '@/src/catstudio/sculpt/mask';

/**
 * CatStudio — dividir um objeto em dois pelo estreitamento. O objeto é
 * desgastado camada a camada até partir em dois miolos; cada voxel fica com o
 * miolo mais próximo (andando por dentro do objeto). Serve para separar duas
 * estruturas que cresceram juntas e se tocam por um ponto estreito (aorta e
 * pulmonar, átrio e veia). Trabalha só na caixa do objeto.
 */
export interface SplitResult {
  /** voxels que passaram para o objeto novo */
  moved: number;
  /** voxels que ficaram */
  stayed: number;
  /** camadas desgastadas até partir */
  layers: number;
}

interface Box {
  dims: Dims;
  /** índice no volume de cada voxel da caixa */
  at: (local: number) => number;
  mask: Uint8Array;
}

/** Menor e maior coordenada do objeto em cada eixo; null se está vazio. */
function boundsOf(labels: Uint8Array, dims: Dims, id: number) {
  const lo = [dims[0], dims[1], dims[2]];
  const hi = [-1, -1, -1];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== id) continue;
    const x = i % dims[0];
    const y = Math.floor(i / dims[0]) % dims[1];
    const p = [x, y, Math.floor(i / (dims[0] * dims[1]))];
    p.forEach((v, a) => {
      lo[a] = Math.min(lo[a], v);
      hi[a] = Math.max(hi[a], v);
    });
  }
  return hi[0] < 0 ? null : { lo, hi };
}

function boxOf(labels: Uint8Array, dims: Dims, id: number): Box | null {
  const bounds = boundsOf(labels, dims, id);
  if (!bounds) return null;
  const { lo, hi } = bounds;
  // uma camada de folga: a borda da caixa nunca é objeto
  const size: Dims = [hi[0] - lo[0] + 3, hi[1] - lo[1] + 3, hi[2] - lo[2] + 3];
  const at = (local: number) => {
    const x = local % size[0];
    const y = Math.floor(local / size[0]) % size[1];
    const z = Math.floor(local / (size[0] * size[1]));
    return (
      x + lo[0] - 1 + dims[0] * (y + lo[1] - 1 + dims[1] * (z + lo[2] - 1))
    );
  };
  const inside = (v: number, n: number) => v > 0 && v < n - 1;
  const mask = new Uint8Array(size[0] * size[1] * size[2]);
  for (let local = 0; local < mask.length; local++) {
    const x = local % size[0];
    const y = Math.floor(local / size[0]) % size[1];
    const z = Math.floor(local / (size[0] * size[1]));
    if (inside(x, size[0]) && inside(y, size[1]) && inside(z, size[2]))
      mask[local] = Number(labels[at(local)] === id);
  }
  return { dims: size, at, mask };
}

const stepsOf = (dims: Dims) => [
  1,
  -1,
  dims[0],
  -dims[0],
  dims[0] * dims[1],
  -dims[0] * dims[1],
];

function erodeOnce(mask: Uint8Array, steps: number[]): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] && steps.every((d) => mask[i + d])) out[i] = 1;
  return out;
}

/** Rotula os pedaços ligados; devolve o tamanho de cada um (índice = rótulo). */
function components(mask: Uint8Array, steps: number[], into: Int32Array) {
  const sizes = [0];
  const stack: number[] = [];
  into.fill(0);
  for (let seed = 0; seed < mask.length; seed++) {
    if (!mask[seed] || into[seed]) continue;
    const label = sizes.length;
    let size = 0;
    stack.push(seed);
    into[seed] = label;
    while (stack.length) {
      const i = stack.pop()!;
      size += 1;
      steps.forEach((d) => {
        const t = i + d;
        if (mask[t] && !into[t]) {
          into[t] = label;
          stack.push(t);
        }
      });
    }
    sizes.push(size);
  }
  return sizes;
}

/** Os dois maiores pedaços, se o segundo tem tamanho que conta. */
function twoCores(sizes: number[], minVoxels: number): [number, number] | null {
  const order = sizes
    .map((size, label) => ({ size, label }))
    .slice(1)
    .sort((a, b) => b.size - a.size);
  if (order.length < 2 || order[1].size < minVoxels) return null;
  return [order[0].label, order[1].label];
}

/** Cada voxel do objeto fica com o miolo mais próximo, por dentro do objeto. */
function assign(box: Box, owner: Int32Array, cores: [number, number]) {
  const steps = stepsOf(box.dims);
  let front: number[] = [];
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] === cores[0] || owner[i] === cores[1]) front.push(i);
    else owner[i] = 0;
  }
  while (front.length) {
    const next: number[] = [];
    front.forEach((i) =>
      steps.forEach((d) => {
        const t = i + d;
        if (box.mask[t] && !owner[t]) {
          owner[t] = owner[i];
          next.push(t);
        }
      })
    );
    front = next;
  }
}

/**
 * Divide o objeto `id`: a parte menor passa a ser `newId`. Devolve null se o
 * objeto está vazio ou não tem estreitamento (não parte em até `maxLayers`).
 */
export function splitLabel(
  labels: Uint8Array,
  dims: Dims,
  ids: { id: number; newId: number },
  maxLayers = 14
): SplitResult | null {
  const box = boxOf(labels, dims, ids.id);
  if (!box) return null;
  const steps = stepsOf(box.dims);
  const owner = new Int32Array(box.mask.length);
  const total = box.mask.reduce((sum, v) => sum + v, 0);
  // um miolo só conta se for maior que um fiapo
  const minVoxels = Math.max(8, Math.round(total * 0.002));
  let core = box.mask;
  for (let layers = 1; layers <= maxLayers; layers++) {
    core = erodeOnce(core, steps);
    const sizes = components(core, steps, owner);
    if (sizes.length < 2) return null;
    const cores = twoCores(sizes, minVoxels);
    if (!cores) continue;
    assign(box, owner, cores);
    let moved = 0;
    for (let i = 0; i < owner.length; i++)
      if (box.mask[i] && owner[i] === cores[1]) {
        labels[box.at(i)] = ids.newId;
        moved += 1;
      }
    return { moved, stayed: total - moved, layers };
  }
  return null;
}
