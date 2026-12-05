/**
 * CatStudio — diretor de arte: o pedido em andamento, compartilhado pelas
 * regras do interpretador local.
 */
import type { Recipe } from '@/src/catstudio/director/recipe';

/** minúsculas, sem acentos, espaços simples */
export function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** O pedido em andamento: texto normalizado, receita e o que já se entendeu. */
export interface Draft {
  t: string;
  recipe: Recipe;
  /** o pedido começa uma imagem nova (não é ajuste da atual) */
  fresh: boolean;
  understood: boolean;
  notes: string[];
  forced: Partial<Recipe>;
}
