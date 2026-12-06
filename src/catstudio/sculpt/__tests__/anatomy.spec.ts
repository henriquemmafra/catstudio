import { describe, it, expect, beforeEach } from 'vitest';
import {
  MAX_OBJECTS,
  addObject,
  anatomyOf,
  clearHighlight,
  editSculpt,
  forgetSculpts,
  hiddenObjects,
  objectColor,
  objectForNewVessel,
  highlightMask,
  highlightOf,
  removeObject,
  selectObject,
  setHighlightLook,
  setObject,
  targetObject,
  updateHighlight,
} from '../state';
import {
  OBJECT_STEP,
  applySplit,
  hiddenOf,
  objectCode,
} from '../useSculptedImage';
import { ERASED, HIGHLIGHTED, overlayLabels } from '../overlay';
import type { Dims } from '../mask';

const ID = 'exame';
const dims: Dims = [4, 1, 1];

describe('escultura: lista de anatomia', () => {
  beforeEach(() => forgetSculpts());

  it('o primeiro "crescer" cria o Objeto 1; "+ objeto" cria o próximo e o seleciona', () => {
    const first = targetObject(ID);
    expect(first).toMatchObject({ id: 1, name: 'Objeto 1', visible: true });
    expect(targetObject(ID).id).toBe(1); // não cria outro
    const second = addObject(ID, 'Vasos')!;
    expect(second.id).toBe(2);
    expect(second.color).not.toBe(first.color);
    expect(anatomyOf(ID)!.selected).toBe(2);
    selectObject(ID, 1);
    expect(targetObject(ID).id).toBe(1);
  });

  it('conta os voxels de cada objeto e só os visíveis entram no 3D', () => {
    addObject(ID, 'Vasos');
    addObject(ID, 'VD');
    const mask = highlightMask(ID, dims);
    mask.set([1, 1, 2, 0]);
    updateHighlight(ID);
    const view = anatomyOf(ID)!;
    expect(view.objects.map((o) => o.voxels)).toEqual([2, 1]);
    expect(view.voxels).toBe(3);
    expect(highlightOf(ID, dims)).toBe(mask);
    expect(hiddenObjects(ID, dims)).toBeNull();

    setObject(ID, 1, { visible: false });
    expect(anatomyOf(ID)!.voxels).toBe(1);
    expect([...hiddenObjects(ID, dims)!]).toEqual([1, 1, 0, 0]);
    expect([...hiddenOf(ID, dims)!]).toEqual([1, 1, 0, 0]);
    setObject(ID, 2, { visible: false });
    // nenhum objeto à mostra: o 3D volta a ser um componente só
    expect(highlightOf(ID, dims)).toBeNull();
  });

  it('tirar da lista devolve os voxels à base', () => {
    addObject(ID);
    addObject(ID);
    highlightMask(ID, dims).set([1, 2, 2, 0]);
    updateHighlight(ID);
    removeObject(ID, 2);
    expect([...highlightMask(ID, dims)]).toEqual([1, 0, 0, 0]);
    expect(anatomyOf(ID)!.objects.map((o) => o.id)).toEqual([1]);
    expect(anatomyOf(ID)!.selected).toBe(1);
    clearHighlight(ID);
    expect(anatomyOf(ID)!.objects).toEqual([]);
  });

  it('cabem 250 objetos: cores distintas e código dentro dos 16 bits do 3D', () => {
    expect(MAX_OBJECTS).toBe(250);
    expect(objectCode(MAX_OBJECTS)).toBeLessThan(32767);
    const colors = new Set(
      Array.from({ length: 40 }, (_, n) => objectColor(n + 1))
    );
    expect(colors.size).toBe(40);
    colors.forEach((c) => expect(c).toMatch(/^#[0-9a-f]{6}$/));
  });

  it('crescer vaso: reaproveita o objeto vazio e cria outro quando já tem voxels', () => {
    const first = objectForNewVessel(ID)!;
    expect(first.name).toBe('Vaso 1');
    expect(objectForNewVessel(ID)!.id).toBe(first.id);
    highlightMask(ID, dims)[0] = first.id;
    updateHighlight(ID);
    const second = objectForNewVessel(ID)!;
    expect(second.id).not.toBe(first.id);
    expect(second.name).toBe('Vaso 2');
    expect(second.color).not.toBe(first.color);
    expect(anatomyOf(ID)!.selected).toBe(second.id);
  });

  it('a lista tem limite', () => {
    for (let n = 0; n < MAX_OBJECTS; n++) expect(addObject(ID)).not.toBeNull();
    expect(addObject(ID)).toBeNull();
  });

  it('lixeira à mostra: o que foi apagado volta a aparecer, sem perder a máscara', () => {
    editSculpt(ID, dims, (hidden) => {
      hidden[3] = 1;
      return 1;
    });
    expect([...hiddenOf(ID, dims)!]).toEqual([0, 0, 0, 1]);
    setHighlightLook(ID, { trashVisible: true });
    expect(hiddenOf(ID, dims)).toBeNull();
    setHighlightLook(ID, { trashVisible: false });
    expect([...hiddenOf(ID, dims)!]).toEqual([0, 0, 0, 1]);
  });

  it('no 3D, cada objeto vai com o seu código; escondido não vai', () => {
    const source = new Int16Array([100, 200, 300, 400]);
    const out = new Int16Array(8);
    applySplit(
      source,
      {
        hidden: new Uint8Array([0, 0, 0, 1]),
        bone: new Uint8Array([0, 1, 2, 2]),
        coded: true,
      },
      out,
      -7000
    );
    expect([...out]).toEqual([
      100,
      -7000, // base
      -7000,
      objectCode(1),
      -7000,
      objectCode(2),
      -7000,
      -7000, // objeto apagado
    ]);
    expect(objectCode(2) - objectCode(1)).toBe(OBJECT_STEP);
  });

  it('nos cortes, cada objeto tem o seu rótulo (e ganha do apagado)', () => {
    const out = new Uint8Array(4);
    overlayLabels(
      {
        hidden: new Uint8Array([1, 1, 0, 0]),
        highlight: new Uint8Array([0, 1, 3, 0]),
      },
      null,
      out
    );
    expect([...out]).toEqual([ERASED, HIGHLIGHTED, HIGHLIGHTED + 2, 0]);
  });
});
