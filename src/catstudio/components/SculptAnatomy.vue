<script setup lang="ts">
/**
 * CatStudio — lista de Anatomia, como nas estações de trabalho: a Base (o
 * exame), a Lixeira (o que foi apagado) e os objetos com nome ("Vasos",
 * "VD"…), cada um com mostrar/esconder e cor. O objeto selecionado recebe o
 * "Crescer: destacar"; Dilatar e Desgastar mexem nele.
 */
import { computed, toRefs } from 'vue';
import type { Maybe } from '@/src/types';
import {
  MAX_OBJECTS,
  addObject,
  highlightViews,
  removeObject,
  selectObject,
  sculptSummary,
  setHighlightLook,
  setObject,
} from '@/src/catstudio/sculpt/state';
import { volumeMl } from '@/src/catstudio/sculpt/tools';
import { sliceOverlay } from '@/src/catstudio/sculpt/overlay';
import { growBack, growBackViews } from '@/src/catstudio/sculpt/growBack';
import {
  baseImageOf,
  baseVersions,
} from '@/src/catstudio/sculpt/useSculptedImage';

interface Props {
  imageId: Maybe<string>;
}

const props = defineProps<Props>();
const { imageId } = toRefs(props);
/** mililitros de um voxel do volume que o 3D desenha */
const voxelMl = computed(() => {
  // refaz quando o volume do 3D chega ou muda de resolução
  const version = imageId.value ? baseVersions[imageId.value] : 0;
  const base = imageId.value ? baseImageOf(imageId.value) : null;
  return base && version !== undefined ? volumeMl(base, 1) : 0;
});
const emit = defineEmits<{
  reshape: [how: 'dilatar' | 'desgastar' | 'dividir'];
}>();

const view = computed(() =>
  imageId.value ? (highlightViews[imageId.value] ?? null) : null
);
const objects = computed(() => view.value?.objects ?? []);
const erased = computed(
  () => sculptSummary(imageId.value ?? null).hiddenVoxels
);
const rest = computed({
  get: () => Math.round((view.value?.rest ?? 0.25) * 100),
  set: (value: number) => {
    if (imageId.value) setHighlightLook(imageId.value, { rest: value / 100 });
  },
});
// recuar o último crescer (quando vazou para outra estrutura)
const lastGrow = computed(() =>
  imageId.value ? (growBackViews[imageId.value] ?? null) : null
);
const kept = computed({
  get: () =>
    lastGrow.value?.total
      ? Math.round((100 * lastGrow.value.kept) / lastGrow.value.total)
      : 100,
  set: (value: number) => {
    if (imageId.value) growBack(imageId.value, value / 100);
  },
});
const full = computed(() => objects.value.length >= MAX_OBJECTS);

const ml = (voxels: number) => {
  const value = voxels * voxelMl.value;
  return value >= 10 ? `${Math.round(value)} mL` : `${value.toFixed(1)} mL`;
};

function look(what: { baseVisible?: boolean; trashVisible?: boolean }) {
  if (imageId.value) setHighlightLook(imageId.value, what);
}
function create() {
  if (imageId.value) addObject(imageId.value);
}
function change(
  id: number,
  what: { name?: string; color?: string; visible?: boolean }
) {
  if (imageId.value) setObject(imageId.value, id, what);
}
function select(id: number) {
  if (imageId.value) selectObject(imageId.value, id);
}
function remove(id: number) {
  if (imageId.value) removeObject(imageId.value, id);
}
</script>

<template>
  <div class="anatomy" data-testid="sculpt-anatomy">
    <div class="anatomy-title">
      <span>Anatomia</span>
      <v-btn
        size="x-small"
        variant="tonal"
        :disabled="full"
        data-testid="anatomy-add"
        @click="create"
      >
        + objeto
      </v-btn>
    </div>
    <label class="anatomy-slices">
      <input
        v-model="sliceOverlay.enabled"
        type="checkbox"
        data-testid="anatomy-color-slices"
      />
      pintar os objetos nos cortes (axial, coronal, sagital)
    </label>
    <div class="anatomy-row" data-testid="anatomy-base">
      <input
        type="checkbox"
        :checked="view?.baseVisible ?? true"
        :disabled="!view?.voxels"
        aria-label="Mostrar a base"
        data-testid="anatomy-base-visible"
        @change="
          look({ baseVisible: ($event.target as HTMLInputElement).checked })
        "
      />
      <span class="anatomy-swatch anatomy-swatch-base"></span>
      <span class="anatomy-name">Base</span>
      <span class="anatomy-size">o exame</span>
    </div>
    <div class="anatomy-row" data-testid="anatomy-trash">
      <input
        type="checkbox"
        :checked="view?.trashVisible ?? false"
        :disabled="!erased"
        aria-label="Mostrar a lixeira"
        data-testid="anatomy-trash-visible"
        @change="
          look({ trashVisible: ($event.target as HTMLInputElement).checked })
        "
      />
      <span class="anatomy-swatch anatomy-swatch-trash"></span>
      <span class="anatomy-name">Lixeira</span>
      <span class="anatomy-size">{{ erased ? ml(erased) : 'vazia' }}</span>
    </div>
    <div
      v-for="object in objects"
      :key="object.id"
      class="anatomy-row"
      :class="{ 'anatomy-selected': object.id === view?.selected }"
      :data-testid="`anatomy-object-${object.id}`"
      @click="select(object.id)"
    >
      <input
        type="checkbox"
        :checked="object.visible"
        :aria-label="`Mostrar ${object.name}`"
        :data-testid="`anatomy-visible-${object.id}`"
        @click.stop
        @change="
          change(object.id, {
            visible: ($event.target as HTMLInputElement).checked,
          })
        "
      />
      <input
        type="color"
        class="anatomy-color"
        :value="object.color"
        :aria-label="`Cor de ${object.name}`"
        :data-testid="`anatomy-color-${object.id}`"
        @click.stop
        @input="
          change(object.id, {
            color: ($event.target as HTMLInputElement).value,
          })
        "
      />
      <input
        class="anatomy-name anatomy-edit"
        :value="object.name"
        maxlength="24"
        :aria-label="`Nome do objeto ${object.id}`"
        :data-testid="`anatomy-name-${object.id}`"
        @change="
          change(object.id, {
            name: ($event.target as HTMLInputElement).value || object.name,
          })
        "
      />
      <span class="anatomy-size">{{ ml(object.voxels) }}</span>
      <button
        class="anatomy-remove"
        title="Tirar da lista (os voxels voltam para a base)"
        :data-testid="`anatomy-remove-${object.id}`"
        @click.stop="remove(object.id)"
      >
        ×
      </button>
    </div>
    <template v-if="objects.length">
      <div class="anatomy-tools">
        <v-btn
          size="x-small"
          variant="tonal"
          data-testid="anatomy-dilate"
          @click="emit('reshape', 'dilatar')"
        >
          Dilatar
        </v-btn>
        <v-btn
          size="x-small"
          variant="tonal"
          data-testid="anatomy-erode"
          @click="emit('reshape', 'desgastar')"
        >
          Desgastar
        </v-btn>
        <v-btn
          size="x-small"
          variant="tonal"
          :disabled="full"
          data-testid="anatomy-split"
          title="Divide o objeto selecionado em dois pelo ponto mais estreito (duas estruturas que cresceram juntas). A parte menor vira um objeto novo"
          @click="emit('reshape', 'dividir')"
        >
          Dividir em dois
        </v-btn>
        <span class="anatomy-hint">no objeto selecionado</span>
      </div>
      <label v-if="lastGrow" class="anatomy-label">
        Recuar o último crescer ({{ lastGrow.name }}): <b>{{ kept }}%</b>
        <input
          v-model.number="kept"
          type="range"
          min="5"
          max="100"
          step="1"
          data-testid="anatomy-grow-back"
          title="Vazou para outra estrutura? Puxe para a esquerda: o que cresceu por último volta ao que era"
        />
      </label>
      <label class="anatomy-label">
        Transparência da base: <b>{{ 100 - rest }}%</b>
        <input
          v-model.number="rest"
          type="range"
          min="0"
          max="100"
          step="5"
          data-testid="sculpt-highlight-rest"
        />
      </label>
    </template>
    <div v-else class="anatomy-hint">
      "Destacar › Crescer" em cima de um vaso ou órgão cria o primeiro objeto.
    </div>
  </div>
</template>

<style scoped>
.anatomy-slices {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  opacity: 0.85;
  margin: 2px 0 4px;
}
.anatomy {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.15);
  font-size: 12px;
}

.anatomy-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
  font-weight: 600;
}

.anatomy-title :deep(.v-btn),
.anatomy-tools :deep(.v-btn) {
  text-transform: none;
  letter-spacing: 0;
}

.anatomy-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border-radius: 4px;
  cursor: default;
}

.anatomy-selected {
  background: rgba(33, 150, 243, 0.35);
}

.anatomy-swatch,
.anatomy-color {
  flex: none;
  width: 18px;
  height: 14px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: none;
}

.anatomy-swatch-base {
  background: linear-gradient(135deg, #d9c2a3, #a8552f);
}

.anatomy-swatch-trash {
  background: #2f6fed;
  opacity: 0.6;
}

.anatomy-name {
  flex: 1;
  min-width: 0;
}

.anatomy-edit {
  color: inherit;
  background: transparent;
  border: none;
  outline: none;
}

.anatomy-edit:focus {
  background: rgba(255, 255, 255, 0.12);
}

.anatomy-size,
.anatomy-hint {
  color: rgba(255, 255, 255, 0.6);
  white-space: nowrap;
}

.anatomy-hint {
  white-space: normal;
}

.anatomy-remove {
  flex: none;
  width: 16px;
  color: rgba(255, 255, 255, 0.7);
}

.anatomy-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.anatomy-label {
  display: block;
  margin-top: 4px;
  color: rgba(255, 255, 255, 0.8);
}

.anatomy-label input {
  display: block;
  width: 100%;
}
</style>
