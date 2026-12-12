<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { GeneralUpdate, ModuleUpdate, SettingsState } from '../../shared/types.js';
import { ApiError, api } from './api.js';
import GeneralSettings from './components/GeneralSettings.vue';
import LayoutEditor from './components/LayoutEditor.vue';
import LoginForm from './components/LoginForm.vue';
import ModuleCard from './components/ModuleCard.vue';

type Tab = 'modules' | 'layout' | 'general';

const state = ref<SettingsState | null>(null);
const needsLogin = ref(false);
const loading = ref(true);
const tab = ref<Tab>('modules');
const toast = ref<{ kind: 'error' | 'ok'; text: string } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function notify(kind: 'error' | 'ok', text: string) {
  toast.value = { kind, text };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), kind === 'error' ? 6000 : 2500);
}

/** Runs an API call that returns fresh state; handles auth and error display. */
async function run(call: () => Promise<SettingsState>, success?: string): Promise<boolean> {
  try {
    state.value = await call();
    if (success) notify('ok', success);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      needsLogin.value = true;
      state.value = null;
    } else {
      notify('error', err instanceof Error ? err.message : String(err));
    }
    return false;
  }
}

async function load() {
  loading.value = true;
  await run(api.settings);
  loading.value = false;
}

async function onLoggedIn() {
  needsLogin.value = false;
  await load();
}

async function logout() {
  await api.logout().catch(() => {});
  state.value = null;
  needsLogin.value = true;
}

const updateModule = (id: string, update: ModuleUpdate, success?: string) =>
  run(() => api.updateModule(id, update), success);
const updateGeneral = (update: GeneralUpdate) =>
  run(
    () => api.updateGeneral(update),
    update.theme !== undefined || update.grid !== undefined ? 'Saved. The dashboard will reload.' : 'Saved',
  );
const setPassword = (password: string | null) =>
  run(() => api.setPassword(password), password ? 'Password set' : 'Password removed');

onMounted(load);
</script>

<template>
  <div class="app">
    <header class="topbar">
      <h1>Dashie <span class="muted">Settings</span></h1>
      <nav v-if="state" class="tabs" role="tablist">
        <button
          v-for="t in ['modules', 'layout', 'general'] as const"
          :key="t"
          role="tab"
          :aria-selected="tab === t"
          :class="{ active: tab === t }"
          @click="tab = t"
        >
          {{ t[0]!.toUpperCase() + t.slice(1) }}
        </button>
      </nav>
      <div class="topbar-actions">
        <a href="/" target="_blank" class="button ghost">Open dashboard ↗</a>
        <button v-if="state?.general.hasPassword" class="ghost" @click="logout">Log out</button>
      </div>
    </header>

    <main class="content">
      <LoginForm v-if="needsLogin" @logged-in="onLoggedIn" />
      <p v-else-if="loading" class="muted center">Loading…</p>
      <template v-else-if="state">
        <section v-if="tab === 'modules'" class="module-list">
          <ModuleCard
            v-for="mod in state.modules"
            :key="mod.id"
            :module="mod"
            @update="(update, msg) => updateModule(mod.id, update, msg)"
          />
        </section>
        <LayoutEditor
          v-else-if="tab === 'layout'"
          :state="state"
          @pin="(id, pinned) => updateModule(id, { pinned })"
          @resize="(id, size) => updateModule(id, { size })"
        />
        <GeneralSettings
          v-else
          :state="state"
          @update="updateGeneral"
          @set-password="setPassword"
        />
      </template>
      <p v-else class="muted center">
        Couldn’t load settings. <button class="link" @click="load">Retry</button>
      </p>
    </main>

    <Transition name="toast">
      <div v-if="toast" :class="['toast', toast.kind]" role="status">{{ toast.text }}</div>
    </Transition>
  </div>
</template>
