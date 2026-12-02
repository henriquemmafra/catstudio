import { describe, it, expect } from 'vitest';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import { HIDDEN_GAP, guardOpacity, hiddenFillFor } from '../useSculptedImage';

describe('escultura: o escondido some em qualquer janela', () => {
  it('TC (16 bits com sinal): o escondido vale bem menos que o ar', () => {
    const fill = hiddenFillFor(new Int16Array(4), -1024)!;
    expect(fill.value).toBe(-1024 - HIDDEN_GAP);
    expect(fill.floor).toBeLessThan(-1024);
    expect(fill.floor).toBeGreaterThan(fill.value);
  });

  it('não passa do menor número que o tipo guarda', () => {
    expect(hiddenFillFor(new Int16Array(4), -30000)!.value).toBe(-32768);
    expect(hiddenFillFor(new Float32Array(4), 0)!.value).toBe(-HIDDEN_GAP);
  });

  it('sem espaço abaixo do mínimo (sem sinal), fica como era: ar', () => {
    expect(hiddenFillFor(new Uint16Array(4), 0)).toBeNull();
    expect(hiddenFillFor(new Uint8Array(4), 0)).toBeNull();
    expect(hiddenFillFor(new Int16Array(4), -32700)).toBeNull();
  });

  it('janela que mostra o ar: o ar continua visível, o escondido não', () => {
    // curva de uma janela aberta: o ar (−1000) já tem opacidade
    const curve = vtkPiecewiseFunction.newInstance();
    curve.addPoint(-1500, 0.3);
    curve.addPoint(-200, 0.6);
    curve.addPoint(3000, 1);
    const fill = hiddenFillFor(new Int16Array(4), -1024)!;
    // sem a guarda, o valor do escondido herdaria a opacidade da ponta
    expect(curve.getValue(fill.value)).toBeCloseTo(0.3);
    const guarded = vtkPiecewiseFunction.newInstance();
    guardOpacity(curve, guarded, fill);
    expect(guarded.getValue(fill.value)).toBe(0);
    expect(guarded.getValue(fill.floor)).toBe(0);
    // tudo abaixo do mínimo do exame, inclusive o que a interpolação cria
    expect(guarded.getValue(-3000)).toBe(0);
    // do mínimo do exame para cima, a curva é a mesma
    [-1024, -1000, -600, -200, 40, 400, 3000].forEach((hu) =>
      expect(guarded.getValue(hu)).toBeCloseTo(curve.getValue(hu), 3)
    );
  });

  it('janela comum (ar transparente): nada muda acima do mínimo', () => {
    const curve = vtkPiecewiseFunction.newInstance();
    curve.addPoint(-300, 0);
    curve.addPoint(300, 0.8);
    const fill = hiddenFillFor(new Int16Array(4), -1024)!;
    const guarded = vtkPiecewiseFunction.newInstance();
    guardOpacity(curve, guarded, fill);
    [-7024, -1024, -300, 0, 300, 2000].forEach((hu) =>
      expect(guarded.getValue(hu)).toBeCloseTo(curve.getValue(hu), 3)
    );
    // refazer a guarda não acumula pontos
    const size = guarded.getSize();
    guardOpacity(curve, guarded, fill);
    expect(guarded.getSize()).toBe(size);
  });
});
