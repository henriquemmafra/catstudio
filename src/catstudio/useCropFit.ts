/**
 * CatStudio — ajusta a caixa de corte ao corpo do exame aberto (ver
 * cropFit.ts): acha o corpo sem a mesa, mede o giro do paciente no aparelho
 * e põe a caixa em volta dele, girada junto.
 */
import vtkBoundingBox from '@kitware/vtk.js/Common/DataModel/BoundingBox';
import { useImageCacheStore } from '@/src/store/image-cache';
import { useCropStore } from '@/src/store/tools/crop';
import { volumeFromImage } from '@/src/catstudio/director/volume';
import { findLandmarks } from '@/src/catstudio/director/landmarks';
import { estimateRoll } from '@/src/catstudio/director/alignment';
import { toIndexBox } from '@/src/catstudio/director/useHandoff';
import { baseImageOf } from '@/src/catstudio/sculpt/useSculptedImage';
import { bodyMask } from '@/src/catstudio/sculpt/body';
import type { Dims } from '@/src/catstudio/sculpt/mask';
import { resetBoxRotation, setBoxRotation } from './cropRotation';
import { fitBox, rollRotation, type Vec3 } from './cropFit';

/** Giro do paciente (graus); 0 se não der para medir. */
function rollOf(vol: ReturnType<typeof volumeFromImage>): number {
  try {
    return estimateRoll(vol, findLandmarks(vol)).angle;
  } catch {
    return 0;
  }
}

/** Ajusta a caixa; devolve a frase a mostrar. */
export function fitCropToBody(imageID: string): string {
  const cache = useImageCacheStore();
  const metadata = cache.getImageMetadata(imageID);
  // o volume que o 3D desenha (menor que o exame): basta para achar o corpo
  const base = baseImageOf(imageID);
  if (!metadata || !base) return 'Abra a vista 3D para ajustar a caixa.';
  const dims = base.getDimensions() as Dims;
  const scalars = base.getPointData().getScalars().getData();
  const mask = bodyMask({
    dims,
    scalars,
    hidden: new Uint8Array(scalars.length),
  });
  const angle = rollOf(volumeFromImage(base, scalars, dims as Vec3));
  const pivot = vtkBoundingBox.getCenter(metadata.worldBounds) as Vec3;
  const rotation = rollRotation(pivot, angle);
  const box = fitBox({ mask, dims, toWorld: base.getIndexToWorld() }, rotation);
  if (!box) return 'Não achei o corpo neste exame.';
  const [low, high] = box;
  useCropStore().setCropping(
    imageID,
    toIndexBox(
      {
        Sagittal: [low[0], high[0]],
        Coronal: [low[1], high[1]],
        Axial: [low[2], high[2]],
      },
      metadata
    )
  );
  if (angle) setBoxRotation(imageID, rotation);
  else resetBoxRotation(imageID);
  return angle
    ? `Caixa ajustada ao corpo, girada ${Math.round(Math.abs(angle))}° junto com o paciente.`
    : 'Caixa ajustada ao corpo.';
}
