/**
 * CatStudio — diretor de arte: a pele e a gordura subcutânea, para a
 * reconstrução 3D mostrar o corpo "sem a pele" (músculos e costelas à vista).
 *
 * Não há segmentação por IA: a casca é a camada de fora do corpo (a pele tem
 * densidade de partes moles, só a posição a distingue) e a gordura
 * subcutânea é a gordura ligada a essa casca. O avanço para dentro tem um
 * limite de caminho, para não seguir os planos de gordura até o mediastino.
 */
import {
  coarseGrid,
  coarseStepFor,
  outsideAir,
  type LungMask,
} from '@/src/catstudio/director/landmarks';
import type { WorldVolume } from '@/src/catstudio/director/volume';

/** Mesma forma da máscara dos pulmões: serve em `lungWeight` e `inLungs`. */
export type SkinMask = LungMask;

/** Espessura da casca tirada sem olhar a densidade (pele), em mm. */
export const SKIN_MM = 3;
/** Faixa de densidade da gordura, em UH. */
export const FAT_RANGE = [-250, -20] as const;
/** Até onde a gordura é seguida a partir da pele, em mm de caminho. */
export const MAX_FAT_PATH_MM = 70;

/** Vizinhos (6) do voxel `o` dentro da grade. */
function neighbours(
  o: number,
  n: readonly number[],
  visit: (q: number) => void
) {
  const [nx, ny, nz] = n;
  const slice = nx * ny;
  const i = o % nx;
  const j = Math.floor(o / nx) % ny;
  const k = Math.floor(o / slice);
  if (i > 0) visit(o - 1);
  if (i < nx - 1) visit(o + 1);
  if (j > 0) visit(o - nx);
  if (j < ny - 1) visit(o + nx);
  if (k > 0) visit(o - slice);
  if (k < nz - 1) visit(o + slice);
}

const indicesOf = (flags: Uint8Array) => {
  const list: number[] = [];
  for (let o = 0; o < flags.length; o++) if (flags[o]) list.push(o);
  return list;
};

export function findSkinMask(
  vol: WorldVolume,
  step = coarseStepFor(vol)
): SkinMask {
  const grid = coarseGrid(vol, step);
  const outside = outsideAir(grid);
  // o ar de fora também conta: a borda da máscara não deixa uma película
  const mask = Uint8Array.from(outside);
  const shell = Math.max(1, Math.round(SKIN_MM / step));
  const reach = Math.max(shell, Math.round(MAX_FAT_PATH_MM / step));
  const isFat = (o: number) =>
    grid.hu[o] >= FAT_RANGE[0] && grid.hu[o] <= FAT_RANGE[1];

  // frente de avanço, camada por camada, a partir do ar de fora
  let front = indicesOf(outside);
  for (let layer = 1; layer <= reach && front.length; layer++) {
    const next: number[] = [];
    const take = (q: number) => {
      if (mask[q] || (layer > shell && !isFat(q))) return;
      mask[q] = 1;
      next.push(q);
    };
    front.forEach((o) => neighbours(o, grid.n, take));
    front = next;
  }
  return { n: grid.n, min: grid.min, step, mask };
}

const ramp = (value: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (value - from) / (to - from)));

/**
 * Quanto de um ponto continua visível sem a pele, de 0 a 1. `kept` é o
 * complemento da máscara (grosseira) interpolada no ponto; a densidade acerta
 * a borda na resolução do exame: gordura encostada na região retirada sai
 * junto, músculo e osso só saem bem dentro dela (a casca da pele).
 */
export function keptWithoutSkin(kept: number, hu: number) {
  const removed = 1 - kept;
  return hu <= FAT_RANGE[1]
    ? 1 - ramp(removed, 0.1, 0.3)
    : 1 - ramp(removed, 0.5, 0.7);
}
