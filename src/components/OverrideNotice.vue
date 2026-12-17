<script setup lang="ts">
import { computed } from 'vue'
import { overriddenFields } from '../model/advanced'
import { useConsole } from '../stores/console'

/** Names the curated fields of this section that System → Erweitert overrides (vschroeter/Zuruf#624). */
const props = defineProps<{ fields: Record<string, string> }>()
const store = useConsole()
const lines = computed(() => {
  const overridden = overriddenFields(store.screen.applied?.zuruf_settings)
  return Object.entries(props.fields).filter(([key]) => overridden[key]).map(([key, label]) => `${label} (${overridden[key]})`)
})
</script>

<template>
  <p v-if="lines.length" class="override-notice" role="note">
    Überschrieben durch erweiterte Einstellungen: {{ lines.join(', ') }}.
    <RouterLink to="/system?abschnitt=erweitert">Erweitert öffnen</RouterLink>
  </p>
</template>
