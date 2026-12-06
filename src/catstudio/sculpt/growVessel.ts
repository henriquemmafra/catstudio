import { nextTick, type Ref } from 'vue';
import type { Maybe } from '@/src/types';
import { objectForNewVessel } from '@/src/catstudio/sculpt/state';
import type { SculptMode } from '@/src/catstudio/sculpt/toolList';

interface GrowVessel {
  id: Maybe<string>;
  busy: boolean;
  open: Ref<boolean>;
  mode: Ref<SculptMode | null>;
  message: Ref<string>;
}

/**
 * "Crescer vaso": abre as ferramentas, prepara um objeto novo (nome e cor
 * próprios) e liga o crescer. Cada vaso vira um objeto, sem apertar "+".
 */
export function armGrowVessel({ id, busy, open, mode, message }: GrowVessel) {
  if (!id || busy) return;
  const vessel = objectForNewVessel(id);
  const arm = () => {
    if (!vessel) {
      message.value = 'A lista de Anatomia está cheia: apague um objeto.';
      return;
    }
    mode.value = 'grow-highlight';
    message.value = `Aperte e segure em cima do vaso: ele entra em "${vessel.name}". Solte para parar.`;
  };
  if (open.value) arm();
  else {
    // abrir o painel zera a ferramenta (watch do painel): liga o crescer depois
    open.value = true;
    nextTick(arm);
  }
}
