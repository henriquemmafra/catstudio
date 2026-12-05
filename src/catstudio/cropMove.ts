/**
 * CatStudio — recorte: mover a caixa inteira arrastando por dentro dela nos
 * cortes (axial, sagital, coronal). As contas ficam aqui, sem tela.
 */

/** Uma faixa [início, fim] deslocada, sem mudar de tamanho nem sair de `extent`. */
export function shiftRange(
  range: readonly number[],
  extent: readonly number[],
  delta: number
): [number, number] {
  const move = Math.min(
    extent[1] - range[1],
    Math.max(extent[0] - range[0], delta)
  );
  return [range[0] + move, range[1] + move];
}

/** O ponto (nos dois eixos do corte) cai dentro das duas faixas? */
export function insideRanges(
  point: readonly [number, number],
  ranges: readonly [readonly number[], readonly number[]]
): boolean {
  return point.every(
    (value, axis) => value >= ranges[axis][0] && value <= ranges[axis][1]
  );
}
