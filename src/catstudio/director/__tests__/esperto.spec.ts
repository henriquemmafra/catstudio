import { describe, expect, it } from 'vitest';
import { interpret, leftoverWords } from '@/src/catstudio/director/interpret';
import {
  defaultRecipe,
  describeRecipe,
  sanitizeRecipe,
  type Recipe,
} from '@/src/catstudio/director/recipe';
import {
  addToLog,
  clearLog,
  logText,
  readLog,
  LOG_LIMIT,
} from '@/src/catstudio/director/log';
import { rayInBox } from '@/src/catstudio/director/render3d';
import {
  boneMaskOf,
  frameOf,
  renderCut,
  turnedAxes,
  zoomFrame,
} from '@/src/catstudio/director/cut';
import { findLandmarks } from '@/src/catstudio/director/landmarks';
import { viewDirection } from '@/src/catstudio/director/render3d';
import { axialPhantom } from './phantom';

const cut3d: Recipe = {
  ...defaultRecipe(),
  plano: 'coronal',
  projecao: '3d',
  espessura: 160,
};
const ask = (text: string, current: Recipe | null = cut3d) =>
  interpret(text, current);

describe('diretor: pedidos de 3D em texto', () => {
  it.each([
    ['remova os ossos', { semOsso: true }],
    ['sem as costelas', { semOsso: true }],
    ['tira o esqueleto', { semOsso: true }],
    ['esconde a coluna', { semOsso: true }],
    ['sem a pele e sem os ossos', { semOsso: true, retirar: 'pele' }],
    ['só o coração', { isolar: 'coracao' }],
    ['mostra apenas os ossos', { isolar: 'osso' }],
    ['isola os vasos', { isolar: 'vasos' }],
    ['somente a aorta', { isolar: 'vasos' }],
    ['reconstrução 3d do coração', { isolar: 'coracao' }],
    ['só os pulmões', { isolar: 'pulmoes' }],
    ['esqueleto', { isolar: 'osso' }],
  ])('%s', (text, expected) => {
    const result = ask(text);
    expect(result.understood).toBe(true);
    expect(result.recipe).toMatchObject(expected);
    expect(result.leftover).toEqual([]);
  });

  it('volta tudo', () => {
    const now = { ...cut3d, isolar: 'coracao' as const, semOsso: true };
    expect(ask('mostra tudo', now).recipe).toMatchObject({
      isolar: 'nada',
      semOsso: false,
    });
    expect(
      ask('volta os ossos', { ...cut3d, semOsso: true }).recipe.semOsso
    ).toBe(false);
  });

  it.each([
    ['gira 30 graus para a direita', 30, 0],
    ['gira 45° pra esquerda', -45, 0],
    ['roda 90 graus', 90, 0],
    ['gira', 30, 0],
    ['inclina 20 graus para cima', 0, 20],
    ['inclina pra baixo', 0, -20],
    ['15 graus para a esquerda', -15, 0],
  ])('%s', (text, giro, inclinacao) => {
    const { recipe, understood } = ask(text);
    expect(understood).toBe(true);
    expect(recipe.giro).toBe(giro);
    expect(recipe.inclinacao).toBe(inclinacao);
  });

  it('giros se somam e dão a volta', () => {
    const once = ask('gira 100 graus para a direita').recipe;
    expect(ask('gira 100 graus para a direita', once).recipe.giro).toBe(-160);
  });

  it.each([
    ['visto de trás', 'coronal', 180],
    ['vista posterior', 'coronal', 180],
    ['de costas', 'coronal', 180],
    ['vista anterior', 'coronal', 0],
    ['vista lateral esquerda', 'sagital', 0],
    ['visto pela direita', 'sagital', 180],
    ['olhando de cima', 'axial', 180],
    ['vista de baixo', 'axial', 0],
    ['oblíqua anterior esquerda', 'coronal', 45],
    ['OAD', 'coronal', -45],
  ])('%s', (text, plano, giro) => {
    const { recipe, understood } = ask(text, {
      ...cut3d,
      plano: 'sagital',
      isolar: 'coracao',
    });
    expect(understood).toBe(true);
    expect(recipe.plano).toBe(plano);
    expect(recipe.giro).toBe(giro);
    // a vista muda o observador, não o que está sendo mostrado
    expect(recipe.isolar).toBe('coracao');
  });

  it('luz, brilho e zoom', () => {
    expect(ask('luz de cima').recipe).toMatchObject({
      luz: 'cima',
      giro: 0,
      plano: 'coronal',
    });
    expect(ask('iluminação da esquerda').recipe.luz).toBe('esquerda');
    expect(ask('mais claro').recipe.brilho).toBeCloseTo(1.25);
    expect(ask('escurece um pouco').recipe.brilho).toBeCloseTo(0.8);
    expect(ask('aproxima').recipe.zoom).toBeCloseTo(1.5);
    expect(ask('zoom 2x').recipe.zoom).toBe(2);
    expect(ask('afasta', { ...cut3d, zoom: 3 }).recipe.zoom).toBeCloseTo(2);
    expect(ask('sem zoom', { ...cut3d, zoom: 3 }).recipe.zoom).toBe(1);
    expect(ask('fundo azul').recipe.fundo).toBe('#0b1f3a');
  });

  it('pedido de 3D num corte comum abre o 3D; fora do 3D nada disso fica', () => {
    const flat = { ...defaultRecipe(), plano: 'coronal' as const };
    const turned = ask(
      'sem os ossos, gira 30 graus para a direita',
      flat
    ).recipe;
    expect(turned).toMatchObject({ projecao: '3d', semOsso: true, giro: 30 });
    const back = ask('corte fino', turned).recipe;
    expect(back).toMatchObject({
      projecao: 'fina',
      semOsso: false,
      giro: 0,
      isolar: 'nada',
    });
    // aproximar vale em qualquer corte
    expect(ask('aproxima', flat).recipe).toMatchObject({
      projecao: 'fina',
      zoom: 1.5,
    });
  });

  it('o que foi mandado tirar não escolhe a janela', () => {
    const { recipe } = ask('coronal em 3d sem a pele e sem as costelas', null);
    expect(recipe).toMatchObject({
      projecao: '3d',
      janela: 'partes-moles',
      semOsso: true,
      retirar: 'pele',
    });
    expect(ask('coronal em 3d mostrando as costelas', null).recipe.janela).toBe(
      'osso'
    );
  });

  it('diz o que não usou', () => {
    const liver = ask('mostra o fígado');
    expect(liver.understood).toBe(false);
    expect(liver.leftover).toEqual(['figado']);
    expect(liver.notes.join(' ')).toContain('figado');
    const mixed = ask('sem a pele e tira a mesa');
    expect(mixed.understood).toBe(true);
    expect(mixed.recipe.retirar).toBe('pele');
    expect(mixed.leftover).toEqual(['mesa']);
    expect(mixed.notes.join(' ')).toContain('Ainda não sei tirar "mesa"');
    expect(
      leftoverWords(
        'Sagital na linha hemiclavicular esquerda, MIP de 20 mm, janela de pulmão'
      )
    ).toEqual([]);
    expect(
      leftoverWords(
        'corte no plano sagital na linha hemiclavicular esquerda para mostrar as estruturas torácicas e hérnia abdominal'
      )
    ).toEqual([]);
  });

  it('o que o texto decidiu fica separado, para valer sobre a resposta da IA', () => {
    const { forced } = ask('axial no ápice, sem os ossos, luz de cima', {
      ...cut3d,
      plano: 'axial',
    });
    expect(forced).toMatchObject({ semOsso: true, luz: 'cima' });
    expect(forced).not.toHaveProperty('referencia');
  });
});

describe('diretor: receita', () => {
  it('confere os campos novos', () => {
    const r = sanitizeRecipe({
      isolar: 'coracao',
      semOsso: true,
      giro: 270,
      inclinacao: 500,
      zoom: 99,
      luz: 'lua',
      brilho: -3,
    });
    expect(r).toMatchObject({
      isolar: 'coracao',
      semOsso: true,
      giro: -90,
      inclinacao: 80,
      zoom: 6,
      luz: 'padrao',
      brilho: 0.5,
    });
    expect(sanitizeRecipe({ plano: 'axial' })).toMatchObject({
      semOsso: false,
      giro: 0,
      zoom: 1,
    });
  });
  it('descreve em palavras', () => {
    const text = describeRecipe({
      ...cut3d,
      isolar: 'coracao',
      giro: 180,
      luz: 'cima',
      zoom: 1.5,
    });
    expect(text).toContain('só do coração');
    expect(text).toContain('girada 180°');
    expect(text).toContain('luz de cima');
    expect(text).toContain('aproximada 1,5×');
    expect(describeRecipe({ ...cut3d, semOsso: true })).toContain(
      'sem os ossos'
    );
  });
});

describe('diretor: observador girado', () => {
  const frame = frameOf(cut3d, {
    body: [
      [-150, -100, -200],
      [150, 100, 200],
    ],
    midlineX: 0,
    midCoronalY: 0,
    center: [0, 0, 0],
    apexZ: 150,
    baseZ: -50,
    halfWidthLeft: 130,
    halfWidthRight: 130,
    basis: 'corpo',
    notes: [],
  });
  it('sem giro, os eixos são os do quadro', () => {
    const { u, v, ray } = turnedAxes(frame, 0, 0);
    const d = viewDirection(frame);
    [0, 1, 2].forEach((a) => {
      expect(u[a]).toBeCloseTo(frame.u[a]);
      expect(v[a]).toBeCloseTo(frame.v[a]);
      expect(ray[a]).toBeCloseTo(d[a]);
    });
  });
  it('180° olha do outro lado, com a imagem espelhada', () => {
    const { u, ray } = turnedAxes(frame, 180, 0);
    const d = viewDirection(frame);
    ray.forEach((c, a) => expect(c).toBeCloseTo(-d[a]));
    u.forEach((c, a) => expect(c).toBeCloseTo(-frame.u[a]));
  });
  it('os eixos continuam perpendiculares e unitários', () => {
    const { u, v, ray } = turnedAxes(frame, 37, -22);
    const dot = (a: number[], b: number[]) =>
      a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(dot(u, v)).toBeCloseTo(0);
    expect(dot(u, ray)).toBeCloseTo(0);
    expect(dot(v, ray)).toBeCloseTo(0);
    expect(dot(ray, ray)).toBeCloseTo(1);
  });
  it('aproximar encolhe o campo em volta do centro', () => {
    const z = zoomFrame(frame, 2);
    expect(z.width).toBeCloseTo(frame.width / 2);
    const mid = (f: typeof frame) =>
      f.origin.map(
        (c, a) => c + (f.u[a] * f.width) / 2 + (f.v[a] * f.height) / 2
      );
    mid(z).forEach((c, a) => expect(c).toBeCloseTo(mid(frame)[a]));
  });
  it('trecho do raio dentro da caixa', () => {
    const box: [[number, number, number], [number, number, number]] = [
      [0, 0, 0],
      [10, 10, 10],
    ];
    expect(rayInBox([-5, 5, 5], [1, 0, 0], box, [0, 100])).toEqual([5, 15]);
    const [lo, hi] = rayInBox([-5, 50, 5], [1, 0, 0], box, [0, 100]);
    expect(hi).toBeLessThan(lo);
  });
});

describe('diretor: registro do que não entendeu', () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
  };
  it('guarda, limita, tira números longos e vira texto', () => {
    const store = memory();
    addToLog(
      {
        motivo: 'nao-entendeu',
        pedido: 'mostra o fígado do registro 12345678',
        via: 'local',
        entendeu: '',
        sobrou: ['figado'],
      },
      store,
      new Date('2026-12-04T22:30:00Z')
    );
    const log = readLog(store);
    expect(log).toHaveLength(1);
    expect(log[0].pedido).not.toContain('12345678');
    const text = logText(log);
    expect(text).toContain('não entendeu (local)');
    expect(text).toContain('sobrou: figado');
    for (let i = 0; i < LOG_LIMIT + 5; i++)
      addToLog(
        {
          motivo: 'sobrou',
          pedido: `p${i}`,
          via: 'ia',
          entendeu: 'x',
          sobrou: [],
        },
        store
      );
    expect(readLog(store)).toHaveLength(LOG_LIMIT);
    clearLog(store);
    expect(readLog(store)).toEqual([]);
  });
});

describe('diretor: desenho com os recursos novos', () => {
  const vol = axialPhantom(4);
  const lm = findLandmarks(vol);
  const lit = (rgba: Uint8ClampedArray) => {
    let n = 0;
    for (let i = 0; i < rgba.length; i += 4)
      if (rgba[i] + rgba[i + 1] + rgba[i + 2] > 30) n += 1;
    return n;
  };
  it('girado, continua mostrando o corpo, sem letras de orientação', () => {
    const straight = renderCut(vol, cut3d, lm, 96);
    const turned = renderCut(
      vol,
      { ...cut3d, giro: 40, inclinacao: 15 },
      lm,
      96
    );
    expect(turned.frame.labels.left).toBe('');
    expect(lit(turned.image.rgba!)).toBeGreaterThan(
      0.3 * lit(straight.image.rgba!)
    );
    // de costas, o mesmo corte: a imagem não fica vazia
    const behind = renderCut(vol, { ...cut3d, giro: 180 }, lm, 96);
    expect(lit(behind.image.rgba!)).toBeGreaterThan(
      0.3 * lit(straight.image.rgba!)
    );
  });
  it('aproximar, luz e brilho mudam a imagem', () => {
    const base = renderCut(vol, cut3d, lm, 96).image.rgba!;
    const sum = (a: Uint8ClampedArray) => a.reduce((t, c) => t + c, 0);
    expect(
      sum(renderCut(vol, { ...cut3d, brilho: 1.5 }, lm, 96).image.rgba!)
    ).toBeGreaterThan(sum(base));
    expect(
      sum(renderCut(vol, { ...cut3d, luz: 'baixo' }, lm, 96).image.rgba!)
    ).not.toBe(sum(base));
    const near = renderCut(vol, { ...cut3d, zoom: 2 }, lm, 96);
    expect(near.frame.width).toBeCloseTo(frameOf(cut3d, lm).width / 2);
  });
  it('órgãos isolados e sem osso desenham sem erro', () => {
    (['coracao', 'osso', 'vasos', 'pulmoes'] as const).forEach((isolar) => {
      const job = renderCut(vol, { ...cut3d, isolar, giro: 20 }, lm, 64);
      expect(job.image.rgba!.length).toBeGreaterThan(0);
    });
    const mask = boneMaskOf(vol);
    expect(mask.mask.length).toBeGreaterThan(0);
    const job = renderCut(
      vol,
      { ...cut3d, semOsso: true, retirar: 'pele' },
      lm,
      64
    );
    expect(lit(job.image.rgba!)).toBeGreaterThan(0);
  });
});
