/**
 * CatStudio — diretor de arte: registro do que ele não entendeu. Fica só
 * neste navegador (nada é enviado); o botão "Copiar registro" põe o texto na
 * área de transferência para colar numa conversa e melhorar o diretor.
 *
 * Guarda o texto do pedido (sem números longos), o que o diretor entendeu e
 * as palavras que sobraram. Nada do exame.
 */
import { scrub } from '@/src/catstudio/director/cloud';

export const LOG_KEY = 'catstudio_diretor_log';
export const LOG_LIMIT = 200;

export type LogReason = 'nao-entendeu' | 'sobrou' | 'nao-era-isso';

export interface LogEntry {
  quando: string;
  motivo: LogReason;
  pedido: string;
  /** como o pedido foi lido: IA ou interpretador local */
  via: 'ia' | 'local';
  /** o que o diretor montou, em palavras ("" se nada) */
  entendeu: string;
  sobrou: string[];
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const storeOf = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function readLog(store: Store | null = storeOf()): LogEntry[] {
  try {
    const raw = JSON.parse(store?.getItem(LOG_KEY) ?? '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/** Acrescenta ao registro (os mais antigos saem ao passar do limite). */
export function addToLog(
  entry: Omit<LogEntry, 'quando'>,
  store: Store | null = storeOf(),
  now = new Date()
): LogEntry[] {
  const log = [
    ...readLog(store),
    { ...entry, pedido: scrub(entry.pedido), quando: now.toISOString() },
  ].slice(-LOG_LIMIT);
  try {
    store?.setItem(LOG_KEY, JSON.stringify(log));
  } catch {
    // armazenamento cheio ou bloqueado: o registro é opcional
  }
  return log;
}

export function clearLog(store: Store | null = storeOf()) {
  try {
    store?.removeItem(LOG_KEY);
  } catch {
    // idem
  }
}

const REASON: Record<LogReason, string> = {
  'nao-entendeu': 'não entendeu',
  sobrou: 'sobrou parte do pedido',
  'nao-era-isso': 'não era isso',
};

/** O registro em texto, para colar. */
export function logText(log: LogEntry[]): string {
  if (!log.length) return 'Registro do diretor de arte: vazio.';
  return [
    `Registro do diretor de arte do CatStudio (${log.length} pedidos)`,
    ...log.map((entry, index) =>
      [
        `${index + 1}. [${entry.quando.slice(0, 16).replace('T', ' ')}] ${REASON[entry.motivo] ?? entry.motivo} (${entry.via})`,
        `   pedido: ${entry.pedido}`,
        `   entendeu: ${entry.entendeu || '(nada)'}`,
        ...(entry.sobrou.length
          ? [`   sobrou: ${entry.sobrou.join(', ')}`]
          : []),
      ].join('\n')
    ),
  ].join('\n');
}
