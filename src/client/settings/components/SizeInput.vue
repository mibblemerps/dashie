<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ModuleSize } from '../../../shared/types.js';

const props = defineProps<{
  size: ModuleSize;
  min: ModuleSize;
  max: ModuleSize;
  isDefault: boolean;
  /** Returns why a size can't be applied, or null if it can. */
  problem: (size: ModuleSize) => string | null;
}>();
const emit = defineEmits<{ change: [size: ModuleSize]; reset: [] }>();

const w = ref(props.size.w);
const h = ref(props.size.h);
watch(
  () => [props.size.w, props.size.h],
  ([nw, nh]) => {
    w.value = nw!;
    h.value = nh!;
  },
);

const draft = computed<ModuleSize>(() => ({ w: Number(w.value), h: Number(h.value) }));
const error = computed(() => {
  if (!Number.isInteger(draft.value.w) || !Number.isInteger(draft.value.h)) return 'Whole cells only';
  return props.problem(draft.value);
});

/** Applies on change (blur, Enter or the spinner); invalid values are shown, not sent. */
function apply() {
  if (error.value) return;
  if (draft.value.w === props.size.w && draft.value.h === props.size.h) return;
  emit('change', draft.value);
}
</script>

<template>
  <span class="size-input">
    <span class="size-fields" :title="error ?? `Size in cells (${min.w}×${min.h} to ${max.w}×${max.h})`">
      <input
        v-model.number="w"
        type="number"
        :min="min.w"
        :max="max.w"
        step="1"
        aria-label="Width in cells"
        :aria-invalid="!!error"
        @change="apply"
      />
      <span class="muted">×</span>
      <input
        v-model.number="h"
        type="number"
        :min="min.h"
        :max="max.h"
        step="1"
        aria-label="Height in cells"
        :aria-invalid="!!error"
        @change="apply"
      />
    </span>
    <button v-if="!isDefault" class="link small" title="Reset to default size" @click="emit('reset')">Reset</button>
    <span v-if="error" class="error-text small size-error">{{ error }}</span>
  </span>
</template>
