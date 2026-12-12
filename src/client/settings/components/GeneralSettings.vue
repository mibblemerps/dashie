<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  LAYOUT_MODES,
  type GeneralUpdate,
  type HomeAssistantTestResult,
  type HomeAssistantUpdate,
  type SettingsState,
} from '../../../shared/types.js';
import { api } from '../api.js';

const props = defineProps<{ state: SettingsState }>();
const emit = defineEmits<{ update: [update: GeneralUpdate]; 'set-password': [password: string | null] }>();

const theme = ref(props.state.general.theme);
const cols = ref(props.state.general.grid.cols);
const rows = ref(props.state.general.grid.rows);
const layoutMode = ref(props.state.general.layoutMode);
const timezone = ref(props.state.general.timezone);
const layoutModeHint = computed(() => LAYOUT_MODES.find((m) => m.value === layoutMode.value)?.hint ?? '');
// Only reset the form when the saved values actually change.
watch(
  () => JSON.stringify([props.state.general.theme, props.state.general.grid, props.state.general.layoutMode, props.state.general.timezone]),
  () => {
    theme.value = props.state.general.theme;
    cols.value = props.state.general.grid.cols;
    rows.value = props.state.general.grid.rows;
    layoutMode.value = props.state.general.layoutMode;
    timezone.value = props.state.general.timezone;
  },
);

const dirty = computed(
  () =>
    theme.value !== props.state.general.theme ||
    cols.value !== props.state.general.grid.cols ||
    rows.value !== props.state.general.grid.rows ||
    layoutMode.value !== props.state.general.layoutMode ||
    timezone.value.trim() !== props.state.general.timezone,
);

function save() {
  const update: GeneralUpdate = {};
  const general = props.state.general;
  // Only send what changed: theme and grid changes reload every dashboard.
  if (theme.value !== general.theme) update.theme = theme.value;
  if (cols.value !== general.grid.cols || rows.value !== general.grid.rows) {
    update.grid = { cols: Number(cols.value), rows: Number(rows.value) };
  }
  if (layoutMode.value !== general.layoutMode) update.layoutMode = layoutMode.value;
  if (timezone.value.trim() !== general.timezone) update.timezone = timezone.value.trim();
  emit('update', update);
}

// ---- Home Assistant ----

const haUrl = ref(props.state.general.homeAssistant.url);
// Blank means "keep the saved token"; the saved token is never sent to the browser.
const haToken = ref('');
const haTest = ref<HomeAssistantTestResult | null>(null);
const haTesting = ref(false);
watch(
  () => JSON.stringify(props.state.general.homeAssistant),
  () => {
    haUrl.value = props.state.general.homeAssistant.url;
    haToken.value = '';
  },
);
watch([haUrl, haToken], () => (haTest.value = null));

const haDirty = computed(() => haUrl.value.trim() !== props.state.general.homeAssistant.url || !!haToken.value);

function haUpdate(): HomeAssistantUpdate {
  return { url: haUrl.value, ...(haToken.value ? { token: haToken.value } : {}) };
}

function saveHomeAssistant() {
  emit('update', { homeAssistant: haUpdate() });
}

async function testHomeAssistant() {
  haTesting.value = true;
  try {
    haTest.value = await api.testHomeAssistant(haUpdate());
  } catch (err) {
    haTest.value = { ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    haTesting.value = false;
  }
}

function removeHaToken() {
  if (window.confirm('Remove the Home Assistant token? Modules using Home Assistant will stop updating.')) {
    emit('update', { homeAssistant: { token: null } });
  }
}

// ---- Password ----

const password = ref('');
const confirm = ref('');
const passwordError = computed(() => {
  if (!password.value) return '';
  if (password.value.length < 4) return 'At least 4 characters';
  if (confirm.value && confirm.value !== password.value) return 'Passwords don’t match';
  return '';
});

function setPassword() {
  if (passwordError.value || password.value !== confirm.value) return;
  emit('set-password', password.value);
  password.value = '';
  confirm.value = '';
}

function removePassword() {
  if (window.confirm('Remove the password? Anyone on your network will be able to change settings.')) {
    emit('set-password', null);
  }
}
</script>

<template>
  <section class="general">
    <form class="card" @submit.prevent="save">
      <h2>Dashboard</h2>
      <label class="field">
        <span class="field-label">Theme</span>
        <select v-model="theme">
          <option v-for="t in state.themes" :key="t" :value="t">{{ t }}</option>
        </select>
        <span class="field-hint">Themes are CSS files in <code>public/themes/</code>.</span>
      </label>
      <div class="field-row">
        <label class="field">
          <span class="field-label">Columns</span>
          <input v-model.number="cols" type="number" min="1" max="48" step="1" required />
        </label>
        <label class="field">
          <span class="field-label">Rows</span>
          <input v-model.number="rows" type="number" min="1" max="48" step="1" required />
        </label>
      </div>
      <label class="field">
        <span class="field-label">Layout</span>
        <select v-model="layoutMode">
          <option v-for="m in LAYOUT_MODES" :key="m.value" :value="m.value">{{ m.label }}</option>
        </select>
        <span class="field-hint">{{ layoutModeHint }}</span>
      </label>
      <label class="field">
        <span class="field-label">Timezone</span>
        <input v-model="timezone" type="text" placeholder="Australia/Adelaide" autocomplete="off" required />
        <span class="field-hint">IANA timezone name, used by modules that need today’s date, such as Immich memories.</span>
      </label>
      <div class="form-actions">
        <button type="submit" class="primary" :disabled="!dirty">Save</button>
      </div>
    </form>

    <form class="card" @submit.prevent="saveHomeAssistant">
      <h2>Home Assistant</h2>
      <p class="muted">Modules can read sensors from Home Assistant, e.g. the Weather module with your own station.</p>
      <label class="field">
        <span class="field-label">URL</span>
        <input v-model="haUrl" type="url" placeholder="http://homeassistant.local:8123" autocomplete="off" />
        <span class="field-hint">As reached from the machine running Dashie. Use the IP if <code>.local</code> names don’t resolve.</span>
      </label>
      <label class="field">
        <span class="field-label">Long-lived access token</span>
        <input
          v-model="haToken"
          type="password"
          autocomplete="new-password"
          :placeholder="state.general.homeAssistant.hasToken ? '••••••••••••••••' : ''"
        />
        <span class="field-hint">Create one in Home Assistant under your profile → Security.</span>
      </label>
      <p v-if="haTest" :class="['small', haTest.ok ? 'ok-text' : 'error-text']">{{ haTest.message }}</p>
      <div class="form-actions">
        <button
          v-if="state.general.homeAssistant.hasToken"
          type="button"
          class="ghost danger"
          @click="removeHaToken"
        >
          Remove token
        </button>
        <button type="button" :disabled="haTesting || !haUrl.trim()" @click="testHomeAssistant">
          {{ haTesting ? 'Testing…' : 'Test connection' }}
        </button>
        <button type="submit" class="primary" :disabled="!haDirty">Save</button>
      </div>
    </form>

    <form class="card" @submit.prevent="setPassword">
      <h2>Password</h2>
      <p class="muted">
        {{
          state.general.hasPassword
            ? 'Settings are password protected.'
            : 'No password is set, so anyone who can reach this page can change settings.'
        }}
      </p>
      <label class="field">
        <span class="field-label">{{ state.general.hasPassword ? 'New password' : 'Password' }}</span>
        <input v-model="password" type="password" autocomplete="new-password" />
      </label>
      <label class="field">
        <span class="field-label">Confirm password</span>
        <input v-model="confirm" type="password" autocomplete="new-password" />
      </label>
      <p v-if="passwordError" class="error-text small">{{ passwordError }}</p>
      <div class="form-actions">
        <button
          v-if="state.general.hasPassword"
          type="button"
          class="ghost danger"
          @click="removePassword"
        >
          Remove password
        </button>
        <button
          type="submit"
          class="primary"
          :disabled="!password || !!passwordError || password !== confirm"
        >
          {{ state.general.hasPassword ? 'Change password' : 'Set password' }}
        </button>
      </div>
    </form>
  </section>
</template>
