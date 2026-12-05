/**
 * CatStudio — diretor de arte: o esqueleto, para a reconstrução 3D mostrar o
 * corpo "sem os ossos" (ou os vasos sem as costelas na frente).
 *
 * Usa a mesma heurística da escultura do 3D (sculpt/bone.ts), na grade
 * grosseira dos pulmões: estruturas densas e heterogêneas, mais o que é denso
 * na parede do tórax. A máscara é engordada uma camada e a densidade acerta
 * a borda na resolução do exame: só sai o que é denso dentro dela.
 */
import { coarseGrid, type LungMask } from '@/src/catstudio/director/landmarks';
import type { WorldVolume } from '@/src/catstudio/director/volume';
import { dilate } from '@/src/catstudio/sculpt/body';
import { BONE_LOW, detectBone } from '@/src/catstudio/sculpt/bone';
import { chestZones } from '@/src/catstudio/sculpt/chest';

export type BoneMask = LungMask;

/** Acima disto (UH), dentro da máscara, é osso e sai. */
export const BONE_EDGE_HU = [110, 170] as const;

export function findBoneMask(vol: WorldVolume, lungs: LungMask): BoneMask {
  const grid = coarseGrid(vol, lungs.step);
  const count = grid.hu.length;
  const hasLungs =
    grid.hu.length === lungs.mask.length && lungs.mask.some(Boolean);
  const zones = hasLungs ? chestZones(lungs) : null;
  const voxelMm3 = lungs.step ** 3;
  const { label } = detectBone(
    { dims: grid.n, scalars: grid.hu, hidden: new Uint8Array(count) },
    {
      low: BONE_LOW,
      minVoxels: Math.max(20, Math.ceil(1000 / voxelMm3)),
      zone: zones ? (index) => zones[index] : undefined,
    }
  );
  const mask = new Uint8Array(count);
  for (let o = 0; o < count; o++) mask[o] = label[o] ? 1 : 0;
  return {
    n: grid.n,
    min: grid.min,
    step: lungs.step,
    mask: dilate(mask, grid.n),
  };
}

const ramp = (value: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (value - from) / (to - from)));

/**
 * Quanto de um ponto continua visível sem os ossos. `inBone` é a máscara
 * (grosseira) interpolada no ponto; partes moles ficam, o que é denso sai.
 */
export function keptWithoutBone(inBone: number, hu: number) {
  return (
    1 - ramp(inBone, 0.15, 0.45) * ramp(hu, BONE_EDGE_HU[0], BONE_EDGE_HU[1])
  );
}
