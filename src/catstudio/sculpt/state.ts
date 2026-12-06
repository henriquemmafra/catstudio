/**
 * CatStudio — escultura do 3D: a máscara de cada exame e o desfazer.
 *
 * Fica fora dos componentes de propósito: a máscara sobrevive à troca de
 * layout e à recriação das vistas.
 */
import { reactive } from 'vue';
import { type Dims, packMask, unpackMask, voxelCount } from './mask';
import {
  LAYERS,
  type Layer,
  type LayerSet,
  allVisible,
  available,
  hiddenByLayers,
} from './layers';

export const UNDO_LEVELS = 12;

export interface Sculpt {
  dims: Dims;
  hidden: Uint8Array;
  /** máscaras anteriores, em bits */
  undo: Uint8Array[];
  /** quantos voxels estão escondidos */
  count: number;
}

const sculpts = new Map<string, Sculpt>();

/** Muda a cada edição; as vistas 3D reagem a este número. */
export const sculptVersions = reactive<Record<string, number>>({});

const bump = (imageID: string) => {
  sculptVersions[imageID] = (sculptVersions[imageID] ?? 0) + 1;
};

const sameDims = (a: Dims, b: Dims) =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** A máscara do exame, se servir para um volume deste tamanho. */
export function sculptOf(imageID: string, dims: Dims): Sculpt | null {
  const sculpt = sculpts.get(imageID);
  return sculpt && sameDims(sculpt.dims, dims) ? sculpt : null;
}

function ensure(imageID: string, dims: Dims): Sculpt {
  const existing = sculptOf(imageID, dims);
  if (existing) return existing;
  // volume de outro tamanho (mudou a qualidade do 3D): começa de novo
  const sculpt: Sculpt = {
    dims: [dims[0], dims[1], dims[2]],
    hidden: new Uint8Array(voxelCount(dims)),
    undo: [],
    count: 0,
  };
  sculpts.set(imageID, sculpt);
  return sculpt;
}

function countHidden(hidden: Uint8Array) {
  let total = 0;
  for (let i = 0; i < hidden.length; i++) total += hidden[i];
  return total;
}

/**
 * Aplica uma edição à máscara. `edit` devolve quantos voxels mudou; se for
 * zero, nada é guardado no desfazer.
 */
export function editSculpt(
  imageID: string,
  dims: Dims,
  edit: (hidden: Uint8Array) => number
): number {
  const sculpt = ensure(imageID, dims);
  const before = packMask(sculpt.hidden);
  const changed = edit(sculpt.hidden);
  if (!changed) return 0;
  sculpt.undo.push(before);
  if (sculpt.undo.length > UNDO_LEVELS) sculpt.undo.shift();
  sculpt.count = countHidden(sculpt.hidden);
  bump(imageID);
  return changed;
}

export interface Stroke {
  hidden: Uint8Array;
  /** avisa as vistas de que a máscara mudou */
  update(): void;
  /** desiste: volta a máscara de antes do gesto */
  cancel(): void;
}

/**
 * Abre uma edição que muda aos poucos (crescer enquanto o botão fica
 * apertado). O gesto inteiro vale um único nível de desfazer.
 */
export function beginStroke(imageID: string, dims: Dims): Stroke {
  const sculpt = ensure(imageID, dims);
  sculpt.undo.push(packMask(sculpt.hidden));
  if (sculpt.undo.length > UNDO_LEVELS) sculpt.undo.shift();
  const refresh = () => {
    sculpt.count = countHidden(sculpt.hidden);
    bump(imageID);
  };
  return {
    hidden: sculpt.hidden,
    update: refresh,
    cancel: () => {
      const before = sculpt.undo.pop();
      if (before) unpackMask(before, sculpt.hidden);
      refresh();
    },
  };
}

export function undoSculpt(imageID: string): boolean {
  const sculpt = sculpts.get(imageID);
  const previous = sculpt?.undo.pop();
  if (!sculpt || !previous) return false;
  unpackMask(previous, sculpt.hidden);
  sculpt.count = countHidden(sculpt.hidden);
  bump(imageID);
  return true;
}

/** Volta o exame inteiro (dá para desfazer). */
export function resetSculpt(imageID: string): boolean {
  const sculpt = sculpts.get(imageID);
  if (!sculpt?.count) return false;
  editSculpt(imageID, sculpt.dims, (hidden) => {
    hidden.fill(0);
    return 1;
  });
  return true;
}

export interface SculptSummary {
  hiddenVoxels: number;
  undoLevels: number;
}

/** Resumo reativo para a interface. */
export function sculptSummary(imageID: string | null): SculptSummary {
  // a leitura da versão é o que torna o resumo reativo
  const version = imageID ? sculptVersions[imageID] : undefined;
  const sculpt = imageID && version !== undefined ? sculpts.get(imageID) : null;
  return {
    hiddenVoxels: sculpt?.count ?? 0,
    undoLevels: sculpt?.undo.length ?? 0,
  };
}

// ---------- osso ----------

interface Bone {
  dims: Dims;
  /** 0 = não é osso, 1 = osso, 2 = franja */
  label: Uint8Array;
}

const bones = new Map<string, Bone>();

export interface BoneView {
  /** voxels de osso (sem a franja); zero = nada detectado */
  voxels: number;
  /** 0 = escondido … 1 = como o resto */
  opacity: number;
}

/** Estado reativo do osso por exame, para a interface e para a vista. */
export const boneViews = reactive<Record<string, BoneView>>({});

export function boneOf(imageID: string, dims: Dims): Uint8Array | null {
  const bone = bones.get(imageID);
  return bone && sameDims(bone.dims, dims) ? bone.label : null;
}

export interface BoneUpdate {
  dims: Dims;
  label: Uint8Array;
  voxels: number;
}

export function setBone(imageID: string, update: BoneUpdate) {
  bones.set(imageID, {
    dims: [update.dims[0], update.dims[1], update.dims[2]],
    label: update.label,
  });
  boneViews[imageID] = {
    voxels: update.voxels,
    opacity: boneViews[imageID]?.opacity ?? 1,
  };
  bump(imageID);
}

export function clearBone(imageID: string) {
  bones.delete(imageID);
  delete boneViews[imageID];
  bump(imageID);
}

/** Como o osso entra no volume desenhado. */
export type BoneMode = 'none' | 'hide' | 'split';

export const boneModeFor = (opacity: number): BoneMode => {
  if (opacity >= 1) return 'none';
  return opacity <= 0 ? 'hide' : 'split';
};

export function setBoneOpacity(imageID: string, opacity: number) {
  const view = boneViews[imageID];
  if (!view) return;
  const next = Math.min(1, Math.max(0, opacity));
  const changesVolume = boneModeFor(next) !== boneModeFor(view.opacity);
  view.opacity = next;
  // entre 1% e 99% só muda um peso na placa; o volume não é refeito
  if (changesVolume) bump(imageID);
}

// ---------- camadas ----------

interface LayerState {
  set: LayerSet;
  /** 1 = escondido por camada desligada; null = todas ligadas */
  hidden: Uint8Array | null;
}

const layerStates = new Map<string, LayerState>();

export interface LayerView {
  visible: Record<Layer, boolean>;
  available: Record<Layer, boolean>;
  /** voxels por camada */
  counts: Record<Layer, number>;
}

/** Estado reativo das camadas por exame, para os botões. */
export const layerViews = reactive<Record<string, LayerView>>({});

export function setLayers(imageID: string, set: LayerSet) {
  layerStates.set(imageID, { set, hidden: null });
  layerViews[imageID] = {
    visible: allVisible(),
    available: Object.fromEntries(
      LAYERS.map((layer) => [layer, available(set, layer)])
    ) as Record<Layer, boolean>,
    counts: { ...set.counts },
  };
  bump(imageID);
}

export function layersOf(imageID: string, dims: Dims): LayerState | null {
  const state = layerStates.get(imageID);
  return state && sameDims(state.set.dims, dims) ? state : null;
}

export function setLayerVisible(imageID: string, layer: Layer, on: boolean) {
  const state = layerStates.get(imageID);
  const view = layerViews[imageID];
  if (!state || !view || view.visible[layer] === on) return;
  view.visible[layer] = on;
  state.hidden = hiddenByLayers(state.set, view.visible);
  bump(imageID);
}

// ---------- anatomia (objetos com nome) ----------
//
// A lista de Anatomia, como nas estações de trabalho: "Base" é o exame, a
// "Lixeira" é o que foi apagado, e cada objeto ("Vasos", "VD"…) é um conjunto
// de voxels com nome, cor e um visto de mostrar/esconder. A máscara guarda,
// por voxel, o número do objeto (0 = base). O antigo "destaque" é o primeiro
// objeto.

interface Highlight {
  dims: Dims;
  /** número do objeto de cada voxel; 0 = nenhum */
  mask: Uint8Array;
}

const highlights = new Map<string, Highlight>();

export interface AnatomyObject {
  id: number;
  name: string;
  /** #rrggbb */
  color: string;
  visible: boolean;
  voxels: number;
}

export interface HighlightView {
  /** voxels em objetos visíveis */
  voxels: number;
  /** quanto do resto (a base) aparece, 0–1 */
  rest: number;
  /** cor do objeto selecionado, #rrggbb */
  color: string;
  objects: AnatomyObject[];
  /** objeto que recebe o "crescer" */
  selected: number;
  baseVisible: boolean;
  /** mostrar de novo o que foi apagado */
  trashVisible: boolean;
}

export const highlightViews = reactive<Record<string, HighlightView>>({});

export const DEFAULT_HIGHLIGHT = {
  rest: 0.25,
  color: '#ff3b30',
};

/** Cores dos objetos novos, na ordem. */
export const OBJECT_COLORS = [
  '#ff3b30',
  '#34c8ff',
  '#ffd60a',
  '#30d158',
  '#bf5af2',
  '#ff9f0a',
  '#64d2ff',
  '#ff6fb5',
];
/**
 * O número do objeto cabe num byte (a máscara é de 8 bits) e a vista 3D grava
 * um código por objeto num volume de 16 bits: 250 objetos cabem nos dois.
 */
export const MAX_OBJECTS = 250;

/** Cor de um objeto novo: as oito da paleta e, depois, matizes bem separados. */
export function objectColor(id: number): string {
  if (id <= OBJECT_COLORS.length) return OBJECT_COLORS[id - 1];
  const hue = ((id * 137.508) % 360) / 60;
  const light = id % 2 ? 0.62 : 0.5;
  const chroma = (1 - Math.abs(2 * light - 1)) * 0.85;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][Math.floor(hue) % 6];
  const hex = (v: number) =>
    Math.round((v + light - chroma / 2) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function viewOf(imageID: string): HighlightView {
  highlightViews[imageID] ??= {
    ...DEFAULT_HIGHLIGHT,
    voxels: 0,
    objects: [],
    selected: 0,
    baseVisible: true,
    trashVisible: false,
  };
  return highlightViews[imageID];
}

export const anatomyOf = (imageID: string): HighlightView | null =>
  highlightViews[imageID] ?? null;

/** Cria um objeto vazio e o seleciona; null se a lista está cheia. */
export function addObject(
  imageID: string,
  name?: string
): AnatomyObject | null {
  const view = viewOf(imageID);
  let id = 1;
  while (view.objects.some((o) => o.id === id)) id += 1;
  if (id > MAX_OBJECTS) return null;
  const object: AnatomyObject = {
    id,
    name: name?.trim() || `Objeto ${id}`,
    color: objectColor(id),
    visible: true,
    voxels: 0,
  };
  view.objects.push(object);
  view.selected = id;
  view.color = object.color;
  return object;
}

/**
 * Objeto para um vaso novo: reaproveita o selecionado se ele ainda está
 * vazio; senão cria outro ("Vaso 3"), já selecionado. null se a lista encheu.
 */
export function objectForNewVessel(imageID: string): AnatomyObject | null {
  const view = viewOf(imageID);
  const current = view.objects.find((o) => o.id === view.selected);
  if (current && !current.voxels) return current;
  const created = addObject(imageID);
  if (created && created.name === `Objeto ${created.id}`)
    created.name = `Vaso ${created.id}`;
  return created;
}

/** O objeto que recebe o "crescer" (cria o primeiro, se não houver). */
export function targetObject(imageID: string): AnatomyObject {
  const view = viewOf(imageID);
  return (
    view.objects.find((o) => o.id === view.selected) ??
    view.objects[0] ??
    addObject(imageID)!
  );
}

export function selectObject(imageID: string, id: number) {
  const view = highlightViews[imageID];
  const object = view?.objects.find((o) => o.id === id);
  if (!view || !object) return;
  view.selected = id;
  view.color = object.color;
  bump(imageID);
}

/** A máscara dos objetos do exame (criada vazia se ainda não houver). */
export function highlightMask(imageID: string, dims: Dims): Uint8Array {
  const known = highlights.get(imageID);
  if (known && sameDims(known.dims, dims)) return known.mask;
  const mask = new Uint8Array(voxelCount(dims));
  highlights.set(imageID, { dims: [dims[0], dims[1], dims[2]], mask });
  return mask;
}

/** A máscara dos objetos, se algum objeto visível tem voxels. */
export function highlightOf(imageID: string, dims: Dims): Uint8Array | null {
  const known = highlights.get(imageID);
  const view = highlightViews[imageID];
  if (!known || !view?.voxels || !sameDims(known.dims, dims)) return null;
  return known.mask;
}

/** 1 = voxel de um objeto com o visto desligado; null se não há nenhum. */
export function hiddenObjects(imageID: string, dims: Dims): Uint8Array | null {
  const known = highlights.get(imageID);
  const view = highlightViews[imageID];
  if (!known || !view || !sameDims(known.dims, dims)) return null;
  const off = new Uint8Array(256);
  let any = false;
  view.objects.forEach((o) => {
    if (o.visible || !o.voxels) return;
    off[o.id] = 1;
    any = true;
  });
  if (!any) return null;
  const out = new Uint8Array(known.mask.length);
  for (let i = 0; i < out.length; i++) out[i] = off[known.mask[i]];
  return out;
}

/** Avisa que a máscara dos objetos mudou (depois de crescer, dilatar…). */
export function updateHighlight(imageID: string) {
  const known = highlights.get(imageID);
  if (!known) return;
  const view = viewOf(imageID);
  const counts = new Uint32Array(256);
  for (let i = 0; i < known.mask.length; i++) counts[known.mask[i]] += 1;
  let voxels = 0;
  view.objects.forEach((o) => {
    o.voxels = counts[o.id];
    if (o.visible) voxels += o.voxels;
  });
  view.voxels = voxels;
  bump(imageID);
}

export function setObject(
  imageID: string,
  id: number,
  change: Partial<Pick<AnatomyObject, 'name' | 'color' | 'visible'>>
) {
  const view = highlightViews[imageID];
  const object = view?.objects.find((o) => o.id === id);
  if (!view || !object) return;
  Object.assign(object, change);
  if (view.selected === id) view.color = object.color;
  updateHighlight(imageID);
}

/** Tira o objeto da lista; os voxels dele voltam para a base. */
export function removeObject(imageID: string, id: number) {
  const view = highlightViews[imageID];
  const known = highlights.get(imageID);
  if (!view) return;
  if (known)
    for (let i = 0; i < known.mask.length; i++)
      if (known.mask[i] === id) known.mask[i] = 0;
  view.objects = view.objects.filter((o) => o.id !== id);
  if (view.selected === id) view.selected = view.objects[0]?.id ?? 0;
  updateHighlight(imageID);
}

export function clearHighlight(imageID: string) {
  highlights.delete(imageID);
  const view = highlightViews[imageID];
  if (view) {
    view.voxels = 0;
    view.objects = [];
    view.selected = 0;
    view.baseVisible = true;
  }
  bump(imageID);
}

export function setHighlightLook(
  imageID: string,
  look: Partial<
    Pick<HighlightView, 'rest' | 'color' | 'baseVisible' | 'trashVisible'>
  >
) {
  const view = viewOf(imageID);
  Object.assign(view, look);
  const selected = view.objects.find((o) => o.id === view.selected);
  if (look.color && selected) selected.color = look.color;
  bump(imageID);
}

/** A lixeira está à mostra? (o que foi apagado volta a aparecer) */
export const trashShown = (imageID: string) =>
  highlightViews[imageID]?.trashVisible ?? false;

/** Esquece a escultura (ao fechar o exame). */
export function forgetSculpts() {
  const ids = [
    ...sculpts.keys(),
    ...bones.keys(),
    ...layerStates.keys(),
    ...highlights.keys(),
    ...Object.keys(highlightViews),
  ];
  ids.forEach((imageID) => {
    sculpts.delete(imageID);
    bones.delete(imageID);
    layerStates.delete(imageID);
    highlights.delete(imageID);
    delete boneViews[imageID];
    delete layerViews[imageID];
    delete highlightViews[imageID];
    delete sculptVersions[imageID];
  });
}
