/** CatStudio — o visual do diretor de arte (cores e luz) numa vista 3D. */
import { allPalettes, applyPalette } from '@/src/catstudio/paletteStore';
import { choosePreset } from '@/src/catstudio/lightLook';
import { keepLungs, LUNG_PALETTE } from './lungs';
import type { SculptTarget } from './tools';

export const TISSUE_PALETTE = 'diretor-tecidos';

/** Põe na vista uma paleta do diretor de arte e a luz dele. */
export function directorLook(
  viewID: string | undefined,
  imageID: string,
  paletteId = TISSUE_PALETTE
) {
  const palette = allPalettes().find((p) => p.id === paletteId);
  if (palette && viewID) applyPalette({ viewID, imageID }, palette);
  choosePreset('diretor');
}

/** "Só pulmões": esconde o resto e põe as cores de pulmão do diretor. */
export const lungsWithLook =
  (viewID: string | undefined) =>
  (where: SculptTarget): string => {
    const phrase = keepLungs(where);
    directorLook(viewID, where.imageID, LUNG_PALETTE);
    return phrase;
  };
