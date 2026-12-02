import { describe, expect, it } from 'vitest';
import { newJob, renderRows } from '@/src/catstudio/director/cut';
import { interpret } from '@/src/catstudio/director/interpret';
import { findLandmarks, inLungs } from '@/src/catstudio/director/landmarks';
import { describeRecipe } from '@/src/catstudio/director/recipe';
import { findSkinMask, keptWithoutSkin } from '@/src/catstudio/director/skin';
import {
  makeVolume,
  type Vec3,
  type WorldVolume,
} from '@/src/catstudio/director/volume';

/**
 * Tronco em camadas (cilindro de eixo z, raios em mm): pele até 100, gordura
 * subcutânea até 80, músculo até 60 e, por dentro, gordura "visceral" (não
 * ligada à de fora) com um núcleo de partes moles.
 */
function layered(step = 2): WorldVolume {
  const n: Vec3 = [120, 120, 40];
  const data = new Int16Array(n[0] * n[1] * n[2]);
  let o = 0;
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++) {
        const r = Math.hypot((i - 60) * step, (j - 60) * step);
        let hu = -1000;
        if (r < 20) hu = 50;
        else if (r < 40) hu = -100;
        else if (r < 80) hu = 50;
        else if (r < 97) hu = -100;
        else if (r < 100) hu = 40;
        data[o] = hu;
        o += 1;
      }
  return makeVolume(
    data,
    n,
    [-120, -120, 0],
    [
      [step, 0, 0],
      [0, step, 0],
      [0, 0, step],
    ]
  );
}

describe('diretor: sem a pele', () => {
  const pedidos = [
    'remova a pele',
    'tira a pele',
    'sem pele',
    'sem a gordura',
    'retire a pele e a gordura subcutânea',
    'esconde a pele',
    'descasca',
  ];
  it.each(pedidos)('entende "%s"', (texto) => {
    const base = interpret('coronal no centro em 3D', null, 1).recipe;
    const r = interpret(texto, base, 1);
    expect(r.understood).toBe(true);
    expect(r.recipe.retirar).toBe('pele');
    expect(r.recipe.projecao).toBe('3d');
    // o resto da imagem não muda
    expect(r.recipe.plano).toBe('coronal');
    expect(r.recipe.espessura).toBe(base.espessura);
    expect(describeRecipe(r.recipe)).toContain('sem a pele');
  });

  it('num corte comum, o pedido vira reconstrução 3D sem a pele', () => {
    const r = interpret('sagital na linha média sem a pele', null, 1);
    expect(r.recipe.projecao).toBe('3d');
    expect(r.recipe.retirar).toBe('pele');
  });

  it('a pele volta quando pedem, e some ao sair do 3D', () => {
    const sem = interpret('coronal em 3D sem a pele', null, 1).recipe;
    expect(interpret('com a pele', sem, 1).recipe.retirar).toBe('nada');
    expect(interpret('volta a pele', sem, 1).recipe.retirar).toBe('nada');
    expect(interpret('corte fino', sem, 1).recipe.retirar).toBe('nada');
    // outro ajuste não mexe na pele
    expect(interpret('fundo branco', sem, 1).recipe.retirar).toBe('pele');
  });

  it('janela de pele não existe: "pele" sozinha não é pedido', () => {
    const base = interpret('coronal em 3D', null, 1).recipe;
    expect(interpret('pele', base, 1).recipe.retirar).toBe('nada');
  });

  it('a máscara pega a pele e a gordura de fora, não o músculo nem a gordura de dentro', () => {
    const vol = layered();
    const skin = findSkinMask(vol, 4);
    const at = (r: number) => inLungs(skin, r, 0, 40);
    expect(at(99)).toBe(true); // pele
    expect(at(90)).toBe(true); // gordura subcutânea
    expect(at(84)).toBe(true);
    expect(at(70)).toBe(false); // músculo
    expect(at(50)).toBe(false);
    expect(at(30)).toBe(false); // gordura de dentro: não está ligada à pele
    expect(at(0)).toBe(false);
  });

  it('a gordura só é seguida até o limite de caminho', () => {
    // tudo gordura por dentro da pele: o avanço para em ~70 mm
    const vol = layered();
    const data = vol.data as Int16Array;
    for (let o = 0; o < data.length; o++) if (data[o] > -500) data[o] = -100;
    const skin = findSkinMask(vol, 4);
    expect(inLungs(skin, 60, 0, 40)).toBe(true); // 40 mm de profundidade
    expect(inLungs(skin, 0, 0, 40)).toBe(false); // 100 mm
  });

  it('a borda segue a densidade: gordura encostada sai, músculo fica', () => {
    expect(keptWithoutSkin(0.6, -100)).toBe(0);
    expect(keptWithoutSkin(0.6, 50)).toBe(1);
    expect(keptWithoutSkin(0.1, 50)).toBe(0); // dentro da casca: é a pele
    expect(keptWithoutSkin(1, -100)).toBe(1); // gordura longe da pele fica
  });

  it('no 3D visto de frente, sem a pele aparece o músculo (vermelho), não a gordura (amarela)', () => {
    const vol = layered();
    const lm = findLandmarks(vol);
    const pixel = (texto: string) => {
      const recipe = interpret(texto, null, 1).recipe;
      const job = newJob(vol, recipe, lm, 120);
      renderRows(job, 0, job.image.height);
      const { width, height, rgba } = job.image;
      const o = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2));
      return [rgba![o], rgba![o + 1], rgba![o + 2]];
    };
    const com = pixel('coronal 110 mm para a frente em 3D');
    const sem = pixel('coronal 110 mm para a frente em 3D sem a pele');
    // músculo: bem menos verde em relação ao vermelho do que pele + gordura
    expect(sem[1] / sem[0]).toBeLessThan(com[1] / com[0] - 0.15);
    expect(sem[0]).toBeGreaterThan(60);
  });
});
