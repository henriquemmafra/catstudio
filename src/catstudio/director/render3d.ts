/**
 * CatStudio — diretor de arte: reconstrução 3D recortada no plano do corte.
 *
 * O observador olha para o plano; o que está do lado dele foi retirado. Cada
 * pixel lança um raio para dentro do exame e acumula cor e opacidade pelos
 * tecidos que atravessa (ar e pulmão transparentes, gordura, músculo, sangue
 * com contraste e osso opacos). O resultado é a face do corte colorida pelo
 * tecido e, através do ar (pulmões, alças), o relevo do que fica atrás.
 *
 * Roda em CPU, uma vez por pedido: não usa a placa de vídeo.
 */
import type { Frame } from '@/src/catstudio/director/cut';
import {
  sample,
  type Vec3,
  type WorldVolume,
} from '@/src/catstudio/director/volume';

/** Ponto da função de transferência: densidade (UH) → cor e opacidade por mm. */
export type Stop = [hu: number, r: number, g: number, b: number, alpha: number];

export const TISSUE_STYLES = ['tecidos', 'osso', 'vasos', 'pulmao'] as const;
export type TissueStyle = (typeof TISSUE_STYLES)[number];

export const STOPS: Record<TissueStyle, Stop[]> = {
  // face do corte legível: tudo o que não é ar fica opaco em poucos mm
  tecidos: [
    [-600, 0.86, 0.6, 0.56, 0],
    [-250, 0.88, 0.66, 0.56, 0.1],
    [-120, 0.95, 0.82, 0.5, 0.16],
    [-40, 0.93, 0.76, 0.48, 0.2],
    [20, 0.72, 0.33, 0.28, 0.3],
    [90, 0.8, 0.4, 0.34, 0.34],
    [200, 0.93, 0.56, 0.47, 0.4],
    [350, 0.97, 0.86, 0.74, 0.5],
    [700, 0.97, 0.94, 0.86, 0.7],
  ],
  // só o esqueleto (e o que tiver densidade de cálcio ou contraste denso)
  osso: [
    [150, 0.9, 0.84, 0.72, 0],
    [260, 0.94, 0.89, 0.78, 0.25],
    [700, 0.98, 0.96, 0.9, 0.7],
  ],
  // partes moles translúcidas, sangue com contraste e osso em destaque
  vasos: [
    [-250, 0.9, 0.75, 0.6, 0],
    [40, 0.82, 0.5, 0.42, 0.012],
    [130, 0.86, 0.3, 0.26, 0.05],
    [220, 0.95, 0.36, 0.3, 0.4],
    [450, 0.98, 0.8, 0.7, 0.55],
    [900, 0.98, 0.95, 0.88, 0.7],
  ],
  // só os pulmões: parênquima quase transparente, vasos e pleura em relevo
  pulmao: [
    [-960, 0.95, 0.75, 0.75, 0],
    [-880, 0.96, 0.78, 0.78, 0.004],
    [-700, 0.95, 0.7, 0.7, 0.012],
    [-450, 0.9, 0.42, 0.42, 0.12],
    [-150, 0.85, 0.28, 0.3, 0.45],
    [100, 0.8, 0.22, 0.25, 0.7],
  ],
};

/** Cor (0–1) e opacidade por mm de uma densidade; escreve em `out`. */
export function transfer(style: TissueStyle, hu: number, out: Float32Array) {
  const stops = STOPS[style];
  const first = stops[0];
  const last = stops[stops.length - 1];
  let a = first;
  let b = first;
  if (hu >= last[0]) {
    a = last;
    b = last;
  } else if (hu > first[0]) {
    let i = 1;
    while (stops[i][0] < hu) i += 1;
    a = stops[i - 1];
    b = stops[i];
  }
  const t = b === a ? 0 : (hu - a[0]) / (b[0] - a[0]);
  out[0] = a[1] + (b[1] - a[1]) * t;
  out[1] = a[2] + (b[2] - a[2]) * t;
  out[2] = a[3] + (b[3] - a[3]) * t;
  out[3] = a[4] + (b[4] - a[4]) * t;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Para onde o observador olha: perpendicular à imagem, entrando nela. */
export const viewDirection = (frame: Frame): Vec3 => cross(frame.u, frame.v);

export interface Scene3D {
  /** RGBA da imagem (largura × altura × 4) */
  rgba: Uint8ClampedArray;
  width: number;
  /** pinta o pixel `index` com o raio que parte do ponto (mm) do plano */
  paint(index: number, x: number, y: number, z: number): void;
}

export interface Scene3DOptions {
  style: TissueStyle;
  /** até onde os raios entram, em mm */
  depth: number;
  /** cor de fundo, 0–255 */
  background: readonly [number, number, number];
  /** quanto de cada ponto aparece, 0–1 (pulmões isolados) */
  weight?: (x: number, y: number, z: number) => number;
  /** acerta esse peso pela densidade do ponto (pele: a borda segue a gordura) */
  refine?: (share: number, hu: number) => number;
  /** para onde os raios vão (padrão: perpendicular à imagem) */
  ray?: Vec3;
  /**
   * Fatia visível do corpo: do plano `point` (normal `normal`, para dentro
   * do corpo) até `depth` mm adiante. Com isto os raios podem vir de
   * qualquer lado (observador girado) e o corte continua no lugar.
   */
  clip?: { point: Vec3; normal: Vec3; depth: number };
  /** caixa fora da qual não há nada para ver: [mínimo, máximo] */
  box?: readonly [Vec3, Vec3];
  /** de onde vem a luz: [do observador, do alto, da esquerda] da imagem */
  light?: readonly [number, number, number];
  /** brilho, 1 = padrão */
  brightness?: number;
}

export const DEFAULT_LIGHT = [0.72, 0.5, 0.32] as const;

/** Trecho [t0, t1] do raio p + t·d dentro da caixa; t1 < t0 = não cruza. */
export function rayInBox(
  p: readonly number[],
  d: readonly number[],
  box: readonly [Vec3, Vec3],
  range: readonly [number, number]
): [number, number] {
  let [lo, hi] = range;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-9) {
      if (p[a] < box[0][a] || p[a] > box[1][a]) return [1, 0];
    } else {
      const ta = (box[0][a] - p[a]) / d[a];
      const tb = (box[1][a] - p[a]) / d[a];
      lo = Math.max(lo, Math.min(ta, tb));
      hi = Math.min(hi, Math.max(ta, tb));
    }
  }
  return [lo, hi];
}

/** Abaixo deste gradiente (UH/mm) o tecido é homogêneo: sem relevo. */
const FLAT_GRADIENT = 12;

/** Desvio (0–1) fixo por pixel, sem padrão visível. */
function jitter(index: number) {
  const h = Math.sin(index * 12.9898) * 43758.5453;
  return h - Math.floor(h);
}

export function scene3D(
  vol: WorldVolume,
  frame: Frame,
  size: { width: number; height: number },
  options: Scene3DOptions
): Scene3D {
  const rgba = new Uint8ClampedArray(4 * size.width * size.height);
  const dir = options.ray ?? viewDirection(frame);
  const [dx, dy, dz] = dir;
  const step = Math.min(1.5, Math.max(0.7, vol.minSpacing));
  // luz vinda do observador, do alto e da esquerda da imagem
  const mix = options.light ?? DEFAULT_LIGHT;
  const raw = [0, 1, 2].map(
    (a) => -mix[0] * dir[a] - mix[1] * frame.v[a] - mix[2] * frame.u[a]
  );
  const norm = Math.hypot(raw[0], raw[1], raw[2]) || 1;
  const [lx, ly, lz] = raw.map((c) => c / norm);
  const tf = new Float32Array(4);
  const { style, background, weight, refine, clip, box } = options;
  const brightness = options.brightness ?? 1;
  // a face do corte é chapada: a luz que ela recebe é uma só
  const cn = clip ? clip.normal : dir;
  const faceLight = Math.max(0, -(cn[0] * lx + cn[1] * ly + cn[2] * lz));
  const reach = clip ? Infinity : options.depth;
  const span = [0, 0, 0];

  /**
   * Trecho do raio a percorrer; devolve se ele começa na face do corte.
   * Sem trecho, span[1] < span[0].
   */
  function limits(x0: number, y0: number, z0: number): boolean {
    let t0 = 0;
    let t1 = reach;
    let face = !clip;
    if (clip) {
      const s0 =
        (x0 - clip.point[0]) * cn[0] +
        (y0 - clip.point[1]) * cn[1] +
        (z0 - clip.point[2]) * cn[2];
      const dn = dx * cn[0] + dy * cn[1] + dz * cn[2];
      if (Math.abs(dn) < 1e-6) {
        t1 = s0 >= 0 && s0 <= clip.depth ? 1e9 : -1;
      } else {
        const ta = -s0 / dn;
        const tb = (clip.depth - s0) / dn;
        t0 = Math.max(0, Math.min(ta, tb));
        t1 = Math.max(ta, tb);
        // entra pela face do corte quando vem do lado retirado
        face = dn > 0 && ta >= 0;
      }
    }
    if (box && t1 >= t0) {
      const before = t0;
      [t0, t1] = rayInBox([x0, y0, z0], dir, box, [t0, Math.min(t1, 1e9)]);
      if (t0 > before + 1e-6) face = false;
    }
    span[0] = t0;
    span[1] = t1;
    return face;
  }

  // superfície de frente para o observador: luz do tecido homogêneo visto
  // antes de qualquer relevo (sem girar, é a mesma da face do corte)
  const facing = Math.max(0, -(dx * lx + dy * ly + dz * lz));

  /** Iluminação (0–1) pelo relevo no ponto; −1 = tecido homogêneo, sem relevo. */
  function lightAt(x: number, y: number, z: number, hu: number) {
    const gx = sample(vol, x + step, y, z) - hu;
    const gy = sample(vol, x, y + step, z) - hu;
    const gz = sample(vol, x, y, z + step) - hu;
    const g = Math.hypot(gx, gy, gz);
    if (g < FLAT_GRADIENT * step) return -1;
    // a normal aponta para o lado menos denso (para fora da superfície)
    return Math.max(0, -(gx * lx + gy * ly + gz * lz) / g);
  }

  const shareAt = weight ?? (() => 1);
  const refineAt = refine ?? ((share: number) => share);

  function paint(index: number, x0: number, y0: number, z0: number) {
    let r = 0;
    let g = 0;
    let b = 0;
    let alpha = 0;
    // início do raio desviado por pixel: tira os anéis do passo fixo
    const shift = jitter(index);
    const face = limits(x0, y0, z0);
    // tecido homogêneo herda a luz da última superfície que o raio cruzou
    let lit = face ? faceLight : facing;
    const start = span[0];
    const steps = Math.ceil((span[1] - start) / step);
    for (let i = 0; i < steps && alpha < 0.985; i++) {
      const t = start + (i + shift) * step;
      const x = x0 + dx * t;
      const y = y0 + dy * t;
      const z = z0 + dz * t;
      const share = shareAt(x, y, z);
      if (share < 0.02) continue;
      const hu = sample(vol, x, y, z);
      transfer(style, hu, tf);
      tf[3] *= refineAt(share, hu);
      if (tf[3] > 0.0005) {
        const opacity = 1 - Math.exp(-tf[3] * step);
        // a face do corte (primeira amostra) é chapada; o resto tem relevo
        const relief = i === 0 && face ? -1 : lightAt(x, y, z, hu);
        lit = relief < 0 ? lit : relief;
        const light = (0.32 + 0.68 * lit) * brightness;
        // o que está mais fundo escurece um pouco: dá a noção de distância
        const part =
          (1 - alpha) *
          opacity *
          light *
          (1 - 0.5 * Math.min(1, (t - start) / options.depth));
        r += part * tf[0];
        g += part * tf[1];
        b += part * tf[2];
        alpha += (1 - alpha) * opacity;
      }
    }
    const rest = 1 - alpha;
    const o = 4 * index;
    rgba[o] = 255 * r + rest * background[0];
    rgba[o + 1] = 255 * g + rest * background[1];
    rgba[o + 2] = 255 * b + rest * background[2];
    rgba[o + 3] = 255;
  }

  return { rgba, width: size.width, paint };
}

/** Estilo de cor conforme a janela pedida. */
export function styleForWindow(janela: string): TissueStyle {
  if (janela === 'osso') return 'osso';
  if (janela === 'angio') return 'vasos';
  return 'tecidos';
}
