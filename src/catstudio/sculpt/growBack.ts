import { reactive } from 'vue';
import type { Grower } from '@/src/catstudio/sculpt/grow';
import { updateHighlight } from '@/src/catstudio/sculpt/state';

/**
 * CatStudio — recuar o último "crescer". O crescer avança em camadas a partir
 * do ponto apertado; a fila guarda os voxels nessa ordem. Recuar é devolver os
 * últimos voxels ao que eram (quando o crescer vazou para outra estrutura),
 * sem perder o começo. Vale até o próximo crescer.
 */
interface LastGrow {
  grower: Grower;
  id: number;
  /** quantos voxels da fila estão pintados agora */
  kept: number;
}

const last = new Map<string, LastGrow>();

export interface GrowBackView {
  name: string;
  /** voxels que o último crescer pintou */
  total: number;
  kept: number;
}

/** O que a tela mostra: nome do objeto e quanto do último crescer ficou. */
export const growBackViews = reactive<Record<string, GrowBackView>>({});

/** Guarda o crescer que acabou (ou está em curso) para poder recuar. */
export function rememberGrow(
  imageID: string,
  grower: Grower,
  object: { id: number; name: string }
) {
  const total = grower.fill.queue.length;
  last.set(imageID, { grower, id: object.id, kept: total });
  growBackViews[imageID] = { name: object.name, total, kept: total };
}

export function forgetGrow(imageID: string) {
  last.delete(imageID);
  delete growBackViews[imageID];
}

/**
 * Deixa pintados só os primeiros `fraction` (0–1) do último crescer. Pode ir
 * e voltar. Devolve quantos voxels ficaram, ou -1 se não há o que recuar.
 */
export function growBack(imageID: string, fraction: number): number {
  const entry = last.get(imageID);
  const previous = entry?.grower.previous;
  if (!entry || !previous) return -1;
  const { queue } = entry.grower.fill;
  const mask = entry.grower.target;
  const keep = Math.round(Math.min(1, Math.max(0, fraction)) * queue.length);
  // recuando: o voxel volta ao que era (se ainda é deste objeto)
  for (let n = keep; n < entry.kept; n++) {
    const voxel = queue.data[n];
    if (mask[voxel] === entry.id) mask[voxel] = previous[n];
  }
  // avançando de novo: retoma o voxel (se ninguém mexeu nele no meio)
  for (let n = entry.kept; n < keep; n++) {
    const voxel = queue.data[n];
    if (mask[voxel] === previous[n]) mask[voxel] = entry.id;
  }
  entry.kept = keep;
  growBackViews[imageID].kept = keep;
  updateHighlight(imageID);
  return keep;
}
