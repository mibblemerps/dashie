<script setup lang="ts">
import type { SettingDefinition, SettingValue } from '../../../shared/types.js';

defineProps<{
  def: SettingDefinition;
  modelValue: SettingValue;
  /** For secret fields: whether a value is already stored on the server. */
  secretSet?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: SettingValue] }>();

const inputId = `setting-${Math.random().toString(36).slice(2, 9)}`;

function onNumber(event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  emit('update:modelValue', raw === '' ? null : Number(raw));
}

function onText(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value);
}
</script>

<template>
  <div :class="['field', { 'field--inline': def.type === 'bool' }]">
    <template v-if="def.type === 'bool'">
      <input
        :id="inputId"
        type="checkbox"
        class="toggle"
        :checked="!!modelValue"
        @change="emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
      />
      <label :for="inputId" class="field-label">{{ def.name }}</label>
    </template>
    <template v-else>
      <label :for="inputId" class="field-label">{{ def.name }}</label>
      <input
        v-if="def.type === 'number'"
        :id="inputId"
        type="number"
        inputmode="decimal"
        :min="def.min"
        :max="def.max"
        :step="def.step ?? 'any'"
        :value="modelValue ?? ''"
        placeholder="Not set"
        @input="onNumber"
      />
      <select
        v-else-if="def.type === 'enum'"
        :id="inputId"
        :value="modelValue"
        @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="opt in def.options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
      <input
        v-else
        :id="inputId"
        :type="def.secret ? 'password' : 'text'"
        :autocomplete="def.secret ? 'new-password' : 'off'"
        :value="modelValue ?? ''"
        :placeholder="def.secret && secretSet ? '••••••••••••••••' : (def.placeholder ?? '')"
        @input="onText"
      />
    </template>
    <p v-if="def.hint" class="field-hint">{{ def.hint }}</p>
  </div>
</template>
