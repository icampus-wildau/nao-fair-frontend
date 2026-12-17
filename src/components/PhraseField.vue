<script setup lang="ts">
import { computed } from 'vue'
import InfoTip from './InfoTip.vue'
import { phraseText, withPhrase } from '../model/announcements'
import { useConsole } from '../stores/console'

/**
 * One German phrase of the robot draft (`phrases.de.<phrase>`, vschroeter/Zuruf#632).
 * Empty shows Zuruf's built-in phrase as placeholder; "Vorgabe bearbeiten" copies it in.
 * A list takes one entry per line and is stored when the field loses focus, so a new
 * empty line stays while typing.
 */
const props = defineProps<{ phrase: string; label: string; help?: string; list?: boolean }>()
const store = useConsole()
const value = computed(() => phraseText(store.robotDraft?.phrases[props.phrase]))
const fallback = computed(() => phraseText(store.zurufDefaults?.phrases[props.phrase]))

function update(text: string) {
  if (!store.robotDraft) return
  store.patchRobot({ phrases: withPhrase(store.robotDraft.phrases, props.phrase, text, props.list === true) })
}
</script>

<template>
  <div class="phrase-field">
    <div class="field-caption">
      <span>{{ label }}</span>
      <InfoTip v-if="help" :text="help" :label="`${label} erklären`" />
      <button v-if="!value && fallback" type="button" class="btn" :aria-label="`${label}: Vorgabe bearbeiten`" @click="update(fallback)">Vorgabe bearbeiten</button>
      <button v-if="value" type="button" class="btn" :aria-label="`${label}: Standard`" title="Zurück zur Vorgabe von Zuruf" @click="update('')">Standard</button>
    </div>
    <textarea v-if="list" class="inline-input" :aria-label="label" :rows="Math.min(8, Math.max(3, (value || fallback).split('\n').length))" :value="value" :placeholder="fallback" @change="update(($event.target as HTMLTextAreaElement).value)" />
    <input v-else class="inline-input" type="text" :aria-label="label" :value="value" :placeholder="fallback" @input="update(($event.target as HTMLInputElement).value)" />
  </div>
</template>
