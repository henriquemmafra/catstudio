<script setup lang="ts">
/**
 * CatStudio — diretor de arte: linha do registro de pedidos não entendidos,
 * com copiar e limpar.
 */
import type { DirectorLogHandle } from '@/src/catstudio/director/useDirectorLog';

const props = defineProps<{ journal: DirectorLogHandle }>();
const { log, copied, copy, empty } = props.journal;
</script>

<template>
  <div
    v-if="log.length"
    class="text-caption mt-2 d-flex align-center flex-wrap ga-1"
    data-testid="director-log"
  >
    <span
      >{{ log.length }}
      {{ log.length === 1 ? 'pedido não entendido' : 'pedidos não entendidos' }}
      (guardados só neste navegador)</span
    >
    <v-btn
      variant="tonal"
      size="x-small"
      class="text-none"
      data-testid="director-log-copy"
      @click="copy"
      >Copiar registro</v-btn
    >
    <v-btn
      variant="text"
      size="x-small"
      class="text-none"
      data-testid="director-log-clear"
      @click="empty"
      >Limpar</v-btn
    >
    <span v-if="copied" data-testid="director-log-copied">{{ copied }}</span>
  </div>
</template>
