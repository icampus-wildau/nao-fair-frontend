<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import InfoTip from './InfoTip.vue'
import { baseLabel, fieldShape, fieldTitle, getAt, leaves, parseLines, parseNumber, parseToml, toToml, type JsonSchema, type Path, type Settings } from '../model/advanced'

/**
 * One setting of the advanced form, generated from Zuruf's schema: a table (its settings
 * nested), an input for a value, or a hint that only the TOML editor sets it. Unset values
 * show the base value (the curated screens and Zuruf's defaults) as placeholder.
 */
const props = defineProps<{ name: string; schema: JsonSchema; path: Path; settings: Settings; base: Settings; set: (path: Path, value: unknown) => void; depth?: number }>()
const shape = computed(() => fieldShape(props.schema))
const title = computed(() => fieldTitle(props.name, shape.value.schema))
const description = computed(() => shape.value.schema.description ?? '')
const value = computed(() => getAt(props.settings, props.path))
const baseValue = computed(() => getAt(props.base, props.path))
const isSet = computed(() => value.value !== undefined)
const setCount = computed(() => leaves(value.value ?? {}).length)
const fieldId = computed(() => `advanced-${props.path.join('-')}`)
const error = ref<string | null>(null)
const text = ref('')

function textOf(current: unknown): string {
  if (current === undefined) return ''
  if (shape.value.kind === 'string-list') return Array.isArray(current) ? current.join('\n') : ''
  if (shape.value.kind === 'map') return current && typeof current === 'object' ? toToml(current as Settings) : ''
  return String(current)
}
watch(value, (current) => {
  if (error.value) return
  text.value = textOf(current)
}, { immediate: true })

const placeholder = computed(() => {
  if (shape.value.kind === 'string-list') return Array.isArray(baseValue.value) ? baseValue.value.join('\n') : ''
  if (shape.value.kind === 'map') return baseValue.value && typeof baseValue.value === 'object' ? toToml(baseValue.value as Settings) : ''
  return baseValue.value === undefined || baseValue.value === null ? '' : baseLabel(baseValue.value)
})
const children = computed(() => Object.entries(shape.value.schema.properties ?? {}))
const enumOptions = computed(() => (shape.value.schema.enum ?? []).map(String))

function update(input: string) {
  text.value = input
  const kind = shape.value.kind
  if (kind === 'number' || kind === 'integer') {
    const parsed = parseNumber(input, kind === 'integer')
    error.value = parsed.error
    if (!parsed.error) props.set(props.path, parsed.value)
  } else if (kind === 'string-list') {
    error.value = null
    props.set(props.path, parseLines(input))
  } else if (kind === 'map') {
    const parsed = parseToml(input)
    error.value = parsed.ok ? null : parsed.error
    if (parsed.ok) props.set(props.path, Object.keys(parsed.value).length ? parsed.value : undefined)
  } else {
    error.value = null
    props.set(props.path, input === '' ? undefined : input)
  }
}
function choose(input: string) {
  if (shape.value.kind === 'boolean') props.set(props.path, input === '' ? undefined : input === 'true')
  else props.set(props.path, input === '' ? undefined : input)
}
function reset() {
  error.value = null
  props.set(props.path, undefined)
}
</script>

<template>
  <details v-if="shape.kind === 'object'" class="advanced-table" :class="{ 'is-top': !depth }" :open="!depth || isSet" :data-path="path.join('.')">
    <summary><strong>{{ title }}</strong> <code>{{ name }}</code><span v-if="setCount" class="badge">{{ setCount }} gesetzt</span></summary>
    <p v-if="description" class="help advanced-description">{{ description }}</p>
    <SchemaField v-for="[key, child] in children" :key="key" :name="key" :schema="child" :path="[...path, key]" :settings="settings" :base="base" :set="set" :depth="(depth ?? 0) + 1" />
  </details>
  <div v-else class="advanced-field" :data-path="path.join('.')" :data-set="isSet">
    <div class="field-caption">
      <label :for="fieldId">{{ title }}</label>
      <code>{{ name }}</code>
      <InfoTip v-if="description" :text="description" :label="`${title} erklären`" />
      <button v-if="isSet" type="button" class="advanced-reset" :aria-label="`${title} auf Standard zurücksetzen`" @click="reset">Standard</button>
    </div>
    <select v-if="shape.kind === 'enum' || shape.kind === 'boolean'" :id="fieldId" :value="value === undefined ? '' : String(value)" @change="choose(($event.target as HTMLSelectElement).value)">
      <option value="">Standard ({{ baseLabel(baseValue) }})</option>
      <template v-if="shape.kind === 'boolean'"><option value="true">an</option><option value="false">aus</option></template>
      <option v-for="option in enumOptions" v-else :key="option" :value="option">{{ option }}</option>
    </select>
    <input v-else-if="shape.kind === 'string' || shape.kind === 'number' || shape.kind === 'integer'" :id="fieldId" :value="text" type="text" :inputmode="shape.kind === 'string' ? 'text' : 'decimal'" :placeholder="placeholder" @input="update(($event.target as HTMLInputElement).value)" />
    <textarea v-else-if="shape.kind === 'string-list' || shape.kind === 'map'" :id="fieldId" :value="text" :placeholder="placeholder" :rows="Math.min(8, Math.max(2, placeholder.split('\n').length))" @input="update(($event.target as HTMLTextAreaElement).value)" />
    <p v-else class="help">Nur im TOML-Editor einstellbar.<template v-if="isSet"> Gesetzt: <code>{{ JSON.stringify(value) }}</code></template></p>
    <p v-if="shape.kind === 'string-list'" class="help">Ein Eintrag pro Zeile.</p>
    <p v-else-if="shape.kind === 'map'" class="help">Zeilen im TOML-Format, z. B. <code>schluessel = "wert"</code>.</p>
    <p v-if="error" class="why" role="alert">{{ error }}</p>
  </div>
</template>
