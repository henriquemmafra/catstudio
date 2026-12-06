<script setup lang="ts">
/**
 * CatStudio — os botões que ficam sobre o 3D com as ferramentas fechadas:
 * abrir as Ferramentas 3D e "Crescer vaso" (sempre à vista).
 */
defineEmits<{ open: []; grow: [] }>();
</script>

<template>
  <button
    class="sculpt-tab"
    data-testid="sculpt-tab"
    title="Abrir as ferramentas 3D"
    @click="$emit('open')"
  >
    <v-icon size="16">mdi-content-cut</v-icon>
    Ferramentas 3D
  </button>
  <button
    class="sculpt-tab sculpt-tab-grow"
    data-testid="grow-vessel-tab"
    title="Crescer vaso: aperte e segure em cima de um vaso ou órgão para destacá-lo num objeto novo, com nome e cor"
    @click="$emit('grow')"
  >
    <v-icon size="16">mdi-source-branch</v-icon>
    Crescer vaso
  </button>
</template>

<style scoped>
.sculpt-tab {
  position: absolute;
  top: 40px;
  left: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(20, 24, 28, 0.85);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
  pointer-events: all;
}

.sculpt-tab-grow {
  top: 72px;
  border-color: rgba(52, 200, 255, 0.6);
}
</style>
