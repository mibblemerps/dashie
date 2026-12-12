<script setup lang="ts">
import { ref } from 'vue';
import { api } from '../api.js';

const emit = defineEmits<{ 'logged-in': [] }>();
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit() {
  busy.value = true;
  error.value = '';
  try {
    await api.login(password.value);
    password.value = '';
    emit('logged-in');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="card login" @submit.prevent="submit">
    <h2>Log in</h2>
    <label class="field">
      <span class="field-label">Password</span>
      <input v-model="password" type="password" autocomplete="current-password" autofocus required />
    </label>
    <p v-if="error" class="error-text">{{ error }}</p>
    <button type="submit" class="primary" :disabled="busy">{{ busy ? 'Checking…' : 'Log in' }}</button>
  </form>
</template>
