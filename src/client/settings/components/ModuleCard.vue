<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ModuleInfo, ModuleUpdate, SettingValues } from '../../../shared/types.js';
import SettingField from './SettingField.vue';

const props = defineProps<{ module: ModuleInfo }>();
const emit = defineEmits<{ update: [update: ModuleUpdate, successMessage?: string] }>();

const draft = ref<SettingValues>({});
const open = ref(false);

/** Secret fields start empty; only sent if the user types something. */
function reset() {
  draft.value = { ...props.module.settings };
  for (const id of props.module.secretsSet) draft.value[id] = null;
}
// Only reset when this module's saved settings change, not on every state refresh,
// so unsaved edits survive changes to other modules.
watch(() => JSON.stringify([props.module.settings, props.module.secretsSet]), reset, { immediate: true });

const changes = computed<SettingValues>(() => {
  const result: SettingValues = {};
  for (const def of props.module.settingsSchema) {
    const value = draft.value[def.id] ?? null;
    if (def.type === 'string' && def.secret) {
      if (value !== null && value !== '') result[def.id] = value;
    } else if (value !== (props.module.settings[def.id] ?? null)) {
      result[def.id] = value;
    }
  }
  return result;
});
const dirty = computed(() => Object.keys(changes.value).length > 0);

const status = computed(() => {
  const m = props.module;
  if (!m.enabled) return 'Disabled';
  if (m.pinned) return `Pinned at ${m.pinned.x}, ${m.pinned.y}`;
  return m.importance === null ? 'Dynamic' : `Dynamic · importance ${m.importance.toFixed(2)}`;
});

function save() {
  emit('update', { settings: changes.value }, `${props.module.name} settings saved`);
}

function clearSecret(id: string) {
  emit('update', { settings: { [id]: '' } }, 'Cleared');
}
</script>

<template>
  <article :class="['card', 'module-card', { disabled: !module.enabled }]">
    <header class="module-card-header">
      <div class="module-card-title">
        <h2>{{ module.name }}</h2>
        <span class="pill">{{ module.size.w }}×{{ module.size.h }}</span>
        <span class="muted small">{{ status }}</span>
      </div>
      <label class="switch" :title="module.enabled ? 'Disable' : 'Enable'">
        <input
          type="checkbox"
          :checked="module.enabled"
          @change="
            emit(
              'update',
              { enabled: ($event.target as HTMLInputElement).checked },
              `${module.name} ${($event.target as HTMLInputElement).checked ? 'enabled' : 'disabled'}`,
            )
          "
        />
        <span class="switch-track" aria-hidden="true"></span>
        <span class="sr-only">Enabled</span>
      </label>
    </header>
    <p class="muted">{{ module.description }}</p>

    <template v-if="module.settingsSchema.length">
      <button class="link" :aria-expanded="open" @click="open = !open">
        {{ open ? 'Hide settings' : 'Settings' }} ({{ module.settingsSchema.length }})
      </button>
      <form v-if="open" class="settings-form" @submit.prevent="save">
        <div v-for="def in module.settingsSchema" :key="def.id" class="settings-form-row">
          <SettingField
            v-model="draft[def.id]!"
            :def="def"
            :secret-set="module.secretsSet.includes(def.id)"
          />
          <button
            v-if="def.type === 'string' && def.secret && module.secretsSet.includes(def.id)"
            type="button"
            class="link small"
            @click="clearSecret(def.id)"
          >
            Clear saved value
          </button>
        </div>
        <div class="form-actions">
          <button type="button" class="ghost" :disabled="!dirty" @click="reset">Discard</button>
          <button type="submit" class="primary" :disabled="!dirty">Save</button>
        </div>
      </form>
    </template>
  </article>
</template>
