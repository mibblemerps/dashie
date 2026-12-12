<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ModuleInfo, ModuleUpdate, SettingDefinition, SettingValues } from '../../../shared/types.js';
import SettingField from './SettingField.vue';

const props = defineProps<{
  module: ModuleInfo;
  /** Bound via `@update`; declared as a prop so we can await whether the save succeeded. */
  onUpdate: (update: ModuleUpdate, successMessage?: string) => Promise<boolean>;
}>();

const draft = ref<SettingValues>({});
const dialog = ref<HTMLDialogElement | null>(null);
const saving = ref(false);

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
/** Settings grouped for display: uncategorised first, then categories in schema order. */
const groups = computed(() => {
  const byCategory = new Map<string, SettingDefinition[]>();
  for (const def of props.module.settingsSchema) {
    const key = def.category ?? '';
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key)!.push(def);
  }
  const uncategorised = byCategory.get('');
  byCategory.delete('');
  return [
    ...(uncategorised ? [{ category: null, settings: uncategorised }] : []),
    ...[...byCategory].map(([category, settings]) => ({ category, settings })),
  ];
});

const dirty = computed(() => Object.keys(changes.value).length > 0);

const status = computed(() => {
  const m = props.module;
  if (!m.enabled) return 'Disabled';
  if (m.background) return m.running ? 'Running in the background' : 'Not running';
  if (m.pinned) return `Pinned at ${m.pinned.x}, ${m.pinned.y}`;
  return m.importance === null ? 'Dynamic' : `Dynamic · importance ${m.importance.toFixed(2)}`;
});

function openSettings() {
  reset();
  dialog.value?.showModal();
}

function closeSettings() {
  dialog.value?.close();
}

/** Clicks on the dialog element itself (not its contents) are on the backdrop. */
function onDialogClick(event: MouseEvent) {
  if (event.target === dialog.value) closeSettings();
}

async function save() {
  saving.value = true;
  const ok = await props.onUpdate({ settings: changes.value }, `${props.module.name} settings saved`);
  saving.value = false;
  if (ok) closeSettings();
}

function clearSecret(id: string) {
  void props.onUpdate({ settings: { [id]: '' } }, 'Cleared');
}

async function setEnabled(event: Event) {
  const input = event.target as HTMLInputElement;
  const enabled = input.checked;
  const ok = await props.onUpdate({ enabled }, `${props.module.name} ${enabled ? 'enabled' : 'disabled'}`);
  // A rejected change leaves the prop as it was, so Vue won't reset the checkbox for us.
  if (!ok) input.checked = props.module.enabled;
}
</script>

<template>
  <article :class="['card', 'module-card', { disabled: !module.enabled }]">
    <header class="module-card-header">
      <div class="module-card-title">
        <h2>{{ module.name }}</h2>
        <span v-if="module.background" class="pill">Background</span>
        <span v-else class="pill">{{ module.size.w }}×{{ module.size.h }}</span>
        <span class="muted small">{{ status }}</span>
      </div>
      <div class="module-card-actions">
        <button
          v-if="module.settingsSchema.length"
          type="button"
          class="small"
          aria-haspopup="dialog"
          @click="openSettings"
        >
          Settings
        </button>
        <label class="switch" :title="module.enabled ? 'Disable' : 'Enable'">
          <input
            type="checkbox"
            :checked="module.enabled"
            @change="setEnabled"
          />
          <span class="switch-track" aria-hidden="true"></span>
          <span class="sr-only">Enabled</span>
        </label>
      </div>
    </header>
    <p class="muted">{{ module.description }}</p>
    <p v-if="module.error" class="warn-text small">⚠ {{ module.error }}</p>

    <dialog
      v-if="module.settingsSchema.length"
      ref="dialog"
      class="modal"
      :aria-labelledby="`${module.id}-settings-title`"
      @click="onDialogClick"
      @close="reset"
    >
      <form class="modal-body" @submit.prevent="save">
        <header class="modal-header">
          <h2 :id="`${module.id}-settings-title`">{{ module.name }} settings</h2>
          <button type="button" class="ghost small" aria-label="Close" @click="closeSettings">✕</button>
        </header>
        <div class="settings-form">
          <section v-for="group in groups" :key="group.category ?? ''" class="settings-group">
            <h3 v-if="group.category" class="settings-group-title">{{ group.category }}</h3>
            <div v-for="def in group.settings" :key="def.id" class="settings-form-row">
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
          </section>
        </div>
        <div class="form-actions">
          <button type="button" class="ghost" @click="closeSettings">Cancel</button>
          <button type="submit" class="primary" :disabled="!dirty || saving">Save</button>
        </div>
      </form>
    </dialog>
  </article>
</template>
