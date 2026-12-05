/**
 * CatStudio — diretor de arte: o registro dos pedidos não entendidos, para a
 * tela (lista viva, copiar, limpar).
 */
import { ref } from 'vue';
import { download } from '@/src/catstudio/capture';
import {
  addToLog,
  clearLog,
  logText,
  readLog,
  type LogReason,
} from '@/src/catstudio/director/log';
import type { Recipe } from '@/src/catstudio/director/recipe';

export interface LogRequest {
  motivo: LogReason;
  pedido: string;
  via: 'ia' | 'local';
}

export function useDirectorLog(describe: (recipe: Recipe) => string) {
  const log = ref(readLog());
  const copied = ref('');

  function remember(
    request: LogRequest,
    result: { recipe: Recipe | null; leftover: string[] }
  ) {
    log.value = addToLog({
      ...request,
      entendeu: result.recipe ? describe(result.recipe) : '',
      sobrou: result.leftover,
    });
  }

  async function copy() {
    const content = logText(log.value);
    try {
      await navigator.clipboard.writeText(content);
      copied.value = 'Copiado: cole na conversa com o Claude.';
    } catch {
      // sem acesso à área de transferência: baixa como arquivo
      download(
        new Blob([content], { type: 'text/plain' }),
        'diretor-registro.txt'
      );
      copied.value = 'Baixei o registro como arquivo de texto.';
    }
  }

  function empty() {
    clearLog();
    log.value = [];
    copied.value = '';
  }

  return { log, copied, remember, copy, empty };
}

export type DirectorLogHandle = ReturnType<typeof useDirectorLog>;
