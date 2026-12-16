<script setup lang="ts">
import { computed } from 'vue'
import { changeLines } from '../model/operator'
import InfoTip from './InfoTip.vue'
import { useConsole } from '../stores/console'
import { useConversation } from '../stores/conversation'
const props = withDefaults(defineProps<{ dirty: boolean; canApply: boolean; current: object | null; baseline: object | null; label?: string; message?: string; busy?: boolean; extraChanges?: string[]; interrupts?: boolean }>(), { interrupts: true })
defineEmits<{ apply: []; reset: [] }>()
const store = useConsole()
const conversation = useConversation()
const changes = computed(() => [...changeLines(props.baseline, props.current, store.content), ...(props.extraChanges ?? [])])
const connected = computed(() => store.view.hardwareEnabled)
const impact = computed(() => {
  if (!props.interrupts) return 'Sensorzuordnungen und Dialoge ändern das laufende Gespräch nicht. Verlauf und Transkript bleiben erhalten.'
  const running = conversation.displayState !== 'idle' ? 'Das laufende Gespräch wird unterbrochen. ' : ''
  return `${running}Das Übernehmen löscht den Verlauf und das Transkript und beendet einen laufenden Mikrofontest im Browser. Lautstärke und Sprechtempo wirken sofort und lassen das Gespräch bestehen.`
})
const actionLabel = computed(() => props.label || (connected.value ? 'Speichern und übertragen' : 'Lokal speichern'))
const note = computed(() => {
  const base = props.message || (changes.value.length ? `${changes.value.length} ${changes.value.length === 1 ? 'Änderung' : 'Änderungen'} offen` : 'Änderungen noch nicht gespeichert')
  return `${connected.value ? 'An den Roboter' : 'Nur lokal'} · ${base}`
})
</script>
<template>
  <Teleport to="#changes-footer">
    <div v-if="dirty" class="apply-bar" role="region" aria-label="Offene Änderungen">
      <p class="dirty-note" role="status">{{ note }}</p>
      <InfoTip :text="changes.join('\n') || 'Noch nicht gespeicherte Änderungen.'" label="Änderungen anzeigen" />
      <InfoTip :text="impact" label="Auswirkung auf das Gespräch" />
      <button type="button" class="btn" :disabled="busy" @click="$emit('reset')">Zurücksetzen</button>
      <button type="button" class="btn-lime" :disabled="!canApply || busy" @click="$emit('apply')">{{ busy ? (connected ? 'Wird übertragen …' : 'Wird gespeichert …') : actionLabel }}</button>
    </div>
  </Teleport>
</template>
