/**
 * CatStudio — escultura do 3D: o volume que a vista desenha.
 *
 * Sem edição, é o próprio volume. Com edição, é uma cópia em que os voxels
 * escondidos valem um número abaixo de tudo o que há no exame (ver
 * hiddenFillFor), que a vista desenha transparente em qualquer janela. O exame original e as vistas 2D
 * nunca são tocados.
 */
import { type Ref, reactive, shallowRef, watch, onScopeDispose } from 'vue';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import type { TypedArray } from '@kitware/vtk.js/types';
import type { Maybe } from '@/src/types';
import type { Dims } from './mask';
import { smooth3, smoothing } from './smooth';
import {
  type BoneMode,
  boneModeFor,
  boneOf,
  boneViews,
  hiddenObjects,
  highlightOf,
  highlightViews,
  layersOf,
  sculptOf,
  sculptVersions,
  trashShown,
} from './state';

/** Volumes-base por exame, para as ferramentas lerem os valores originais. */
const bases = new Map<string, vtkImageData>();
/** Muda quando o volume-base de um exame chega ou é trocado. */
export const baseVersions = reactive<Record<string, number>>({});
export const baseImageOf = (imageID: string) => bases.get(imageID) ?? null;

function registerBase(imageID: string, image: vtkImageData) {
  if (bases.get(imageID) === image) return;
  bases.set(imageID, image);
  baseVersions[imageID] = (baseVersions[imageID] ?? 0) + 1;
}

export interface Layers {
  /** 1 = escondido pela escultura */
  hidden: Uint8Array | null;
  /** > 0 = osso (ou a franja dele), ou o número do objeto de anatomia */
  bone: Uint8Array | null;
  /**
   * objetos de anatomia: o segundo componente leva o código do objeto (ver
   * objectCode) em vez da densidade, para cada um sair na sua cor
   */
  coded?: boolean;
}

/**
 * Códigos dos objetos no segundo componente do volume do 3D (16 bits). Ficam
 * todos numa faixa alta e estreita (16 060 a 31 000 para 250 objetos): a borda
 * de cada objeto é onde a interpolação entre o código e o ar cruza metade de
 * OBJECT_BASE, e com os códigos próximos uns dos outros essa borda cai quase
 * no mesmo lugar para todos — um vaso fino não afina nem engorda conforme o
 * número do objeto.
 */
export const OBJECT_BASE = 16000;
/** Distância entre os códigos de dois objetos. */
export const OBJECT_STEP = 60;
/** Valor gravado no 3D para os voxels do objeto `id` (1, 2, 3…). */
export const objectCode = (id: number) => OBJECT_BASE + id * OBJECT_STEP;

/**
 * Osso translúcido: dois componentes por voxel. O primeiro leva tudo menos o
 * osso; o segundo, só o osso. A vista mistura os dois com pesos diferentes.
 */
export function applySplit(
  source: ArrayLike<number>,
  layers: Layers,
  target: TypedArray,
  air: number
) {
  const { hidden, bone, coded } = layers;
  for (let i = 0; i < source.length; i++) {
    const gone = hidden ? hidden[i] === 1 : false;
    const focus = bone ? bone[i] : 0;
    target[2 * i] = gone || focus > 0 ? air : source[i];
    if (gone || focus === 0) target[2 * i + 1] = air;
    else target[2 * i + 1] = coded ? objectCode(focus) : source[i];
  }
}

/**
 * O valor dos voxels escondidos. Antes era o mínimo do exame (ar); mas numa
 * janela em que o ar aparece (MIP com a janela aberta, pulmão), o escondido
 * aparecia junto, como um cubo cinza. Agora é um valor bem abaixo de tudo o
 * que existe no exame, e a vista deixa transparente o que está abaixo de
 * `floor` (ver guardOpacity). Quanto mais longe do mínimo, mais fina a borda
 * em que a interpolação passa por valores de ar.
 */
export interface HiddenFill {
  /** valor gravado nos voxels escondidos */
  value: number;
  /** abaixo disto, nada do exame existe: opacidade zero */
  floor: number;
}

/** Distância (UH) entre o mínimo do exame e o valor do escondido. */
export const HIDDEN_GAP = 6000;

const lowestOf = (data: ArrayLike<number>) => {
  if (data instanceof Int16Array) return -32768;
  if (data instanceof Int8Array) return -128;
  if (data instanceof Int32Array) return -2147483648;
  if (data instanceof Float32Array || data instanceof Float64Array)
    return -Infinity;
  return 0; // sem sinal: não há valor abaixo do mínimo
};

/** null quando o tipo do exame não tem espaço abaixo do mínimo (fica o ar). */
export function hiddenFillFor(
  data: ArrayLike<number>,
  min: number
): HiddenFill | null {
  const value = Math.max(lowestOf(data), min - HIDDEN_GAP);
  if (min - value < 200) return null;
  return { value, floor: min - 1 };
}

/** Um componente só: escondidos (e o osso, se `bone` vier) viram ar. */
export function applyHidden(
  source: ArrayLike<number>,
  layers: Layers,
  target: TypedArray,
  air: number
) {
  const { hidden, bone } = layers;
  for (let i = 0; i < target.length; i++) {
    const gone = (hidden ? hidden[i] : 0) || (bone ? bone[i] : 0);
    target[i] = gone ? air : source[i];
  }
}

function emptyCopy(base: vtkImageData, components: number): vtkImageData {
  const source = base.getPointData().getScalars();
  const data = source.getData() as TypedArray;
  const Ctor = data.constructor as new (n: number) => TypedArray;
  const copy = vtkImageData.newInstance();
  copy.setDimensions(base.getDimensions());
  copy.setSpacing(base.getSpacing());
  copy.setOrigin(base.getOrigin());
  copy.setDirection(base.getDirection());
  copy.getPointData().setScalars(
    vtkDataArray.newInstance({
      name: source.getName(),
      numberOfComponents: components,
      values: new Ctor(data.length * components),
    })
  );
  return copy;
}

interface Plan {
  mode: BoneMode;
  layers: Layers;
}

/** União de duas máscaras (qualquer uma pode faltar). */
export function union(
  a: Uint8Array | null,
  b: Uint8Array | null
): Uint8Array | null {
  if (!a || !b) return a ?? b;
  const out = new Uint8Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i] | b[i];
  return out;
}

/** O que está escondido: a escultura mais as camadas desligadas. */
export function hiddenOf(imageID: string, dims: Dims): Uint8Array | null {
  const sculpt = sculptOf(imageID, dims);
  // com a lixeira à mostra, o que foi apagado volta a aparecer
  const erased = sculpt?.count && !trashShown(imageID) ? sculpt.hidden : null;
  return union(
    union(erased, layersOf(imageID, dims)?.hidden ?? null),
    hiddenObjects(imageID, dims)
  );
}

/**
 * O segundo componente do volume (quando há) é o destaque, se houver um;
 * senão, o osso translúcido.
 */
export const focusOf = (imageID: string): 'destaque' | 'osso' =>
  (highlightViews[imageID]?.voxels ?? 0) > 0 ? 'destaque' : 'osso';

/** O que precisa mudar no volume deste exame; null = desenhar o original. */
function planFor(imageID: string, image: vtkImageData): Plan | null {
  const dims = image.getDimensions() as Dims;
  const hidden = hiddenOf(imageID, dims);
  const highlight = highlightOf(imageID, dims);
  if (highlight)
    return {
      mode: 'split',
      layers: { hidden, bone: highlight, coded: true },
    };
  const label = boneOf(imageID, dims);
  const mode = label ? boneModeFor(boneViews[imageID]?.opacity ?? 1) : 'none';
  if (!hidden && mode === 'none') return null;
  return { mode, layers: { hidden, bone: mode === 'none' ? null : label } };
}

export function useSculptedImage(
  imageID: Ref<Maybe<string>>,
  base: Ref<Maybe<vtkImageData>>
) {
  const output = shallowRef<Maybe<vtkImageData>>(null);
  /** como os escondidos foram gravados no volume desenhado (null = não há) */
  const fillOf = shallowRef<HiddenFill | null>(null);
  let copy: vtkImageData | null = null;
  let copyOf: vtkImageData | null = null;
  let smooth: vtkImageData | null = null;
  let smoothOf: vtkImageData | null = null;

  /** O volume sem granulado (calculado uma vez por volume), ou o original. */
  const sourceOf = (image: vtkImageData) => {
    if (!smoothing.enabled) return image;
    if (smoothOf !== image) {
      smooth = emptyCopy(image, 1);
      const target = smooth.getPointData().getScalars();
      const data = target.getData() as TypedArray;
      data.set(image.getPointData().getScalars().getData() as TypedArray);
      smooth3(data, image.getDimensions() as Dims);
      target.modified();
      smoothOf = image;
    }
    return smooth!;
  };

  const copyWith = (image: vtkImageData, components: number) => {
    const current = copy?.getPointData().getScalars().getNumberOfComponents();
    if (copyOf !== image || current !== components) {
      copy = emptyCopy(image, components);
      copyOf = image;
    }
    return copy!;
  };

  /** O volume a desenhar e o que mudar nele (null = desenhar como está). */
  const prepared = () => {
    const id = imageID.value;
    const image = base.value ? sourceOf(base.value) : null;
    if (id && image) registerBase(id, image);
    return { image, plan: id && image ? planFor(id, image) : null };
  };

  const refresh = () => {
    const { image, plan } = prepared();
    if (!image || !plan) {
      copy = null;
      copyOf = null;
      fillOf.value = null;
      output.value = image ?? null;
      return;
    }
    const split = plan.mode === 'split';
    const result = copyWith(image, split ? 2 : 1);
    const source = image.getPointData().getScalars();
    const target = result.getPointData().getScalars();
    const fill = split ? applySplit : applyHidden;
    const min = source.getRange()[0];
    const hiddenFill = hiddenFillFor(source.getData(), min);
    fill(
      source.getData(),
      plan.layers,
      target.getData() as TypedArray,
      hiddenFill?.value ?? min
    );
    fillOf.value = hiddenFill;
    target.modified();
    result.modified();
    output.value = result;
  };

  watch(
    [
      base,
      imageID,
      () => (imageID.value ? sculptVersions[imageID.value] : 0),
      () => smoothing.enabled,
    ],
    refresh,
    { immediate: true }
  );

  onScopeDispose(() => {
    const id = imageID.value;
    const mine = [base.value, smooth];
    if (id && mine.includes(bases.get(id) ?? null)) bases.delete(id);
    copy = null;
    copyOf = null;
    smooth = null;
    smoothOf = null;
  });

  return { image: output, fill: fillOf };
}

interface OpacityCurve {
  getSize(): number;
  getNodeValue(index: number, out: number[]): number;
  getValue(x: number): number;
}
interface OpacityTarget {
  removeAllPoints(): void;
  addPointLong(
    x: number,
    y: number,
    midpoint: number,
    sharpness: number
  ): number;
}

/**
 * Copia a curva de opacidade para `target`, com tudo o que está abaixo de
 * `fill.floor` transparente. Do mínimo do exame para cima a curva é a mesma.
 */
export function guardOpacity(
  source: OpacityCurve,
  target: OpacityTarget,
  fill: HiddenFill
) {
  const start = fill.floor + 0.5;
  target.removeAllPoints();
  target.addPointLong(fill.value, 0, 0.5, 0);
  target.addPointLong(fill.floor, 0, 0.5, 0);
  target.addPointLong(start, source.getValue(start), 0.5, 0);
  const node = [0, 0, 0.5, 0];
  for (let i = 0; i < source.getSize(); i++) {
    source.getNodeValue(i, node);
    if (node[0] > start)
      target.addPointLong(node[0], node[1], node[2], node[3]);
  }
}
