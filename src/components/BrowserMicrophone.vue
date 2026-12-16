<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue"
import { BrowserTestClient, browserDeps, type BrowserTestPhase } from "../api/browser-test"
import { CONVERSATION_LABELS, type ConversationState, type TranscriptLine } from "../model/types"
import { useConsole } from "../stores/console"
import TranscriptPanel from "./TranscriptPanel.vue"

// The test's lines and state stay in this component: they are the test session's, not
// the operator's conversation (vschroeter/Zuruf#497).
const store = useConsole()
const phase = ref<BrowserTestPhase>("stopped")
const state = ref<ConversationState>("idle")
const followUp = ref(false)
const lines = ref<TranscriptLine[]>([])
const level = ref(0)
const message = ref("")
const failed = ref(false)
const states: ConversationState[] = ["idle", "listening", "thinking", "speaking"]
const client = new BrowserTestClient({
  phase: value => { phase.value = value },
  state: (value, open) => { state.value = value; followUp.value = open },
  line: line => {
    const index = lines.value.findIndex(item => item.id === line.id)
    if (index < 0) lines.value.push(line)
    else lines.value.splice(index, 1, line)
  },
  level: value => { level.value = value },
  message: (text, error) => { message.value = text; failed.value = error },
}, browserDeps(() => ({ volume: store.screen.applied?.volume, speed: store.screen.applied?.speech_speed })))
function start() {
  lines.value = []
  message.value = ""
  failed.value = false
  void client.start()
}
function status() {
  if (phase.value === "starting") return "Mikrofon und Testsitzung werden gestartet …"
  if (phase.value === "reconnecting") return "Audioverbindung wird wiederhergestellt …"
  if (phase.value === "stopped") return "Mikrofon aus"
  if (state.value === "listening") return "Mikrofon aktiv"
  if (state.value === "speaking") return "Antwort wird wiedergegeben"
  if (state.value === "thinking") return "Antwort wird erstellt"
  return "Mikrofon bereit"
}
onBeforeUnmount(() => client.stop())
</script>

<template>
  <div class="browser-microphone" data-browser-microphone>
    <p class="browser-microphone-description">Pipeline mit dem Browser-Mikrofon testen. Antworten werden hier angezeigt und mit der Sprachausgabe des Browsers gesprochen (Lautstärke und Sprechtempo der übernommenen Einstellungen). Verwendet die übernommenen Einstellungen sowie Gladia und OpenAI.</p>
    <div class="states" role="group" aria-label="Gesprächszustand im Browser">
      <div v-for="item in states" :key="item" class="state" :class="{ 'is-on': state === item }" :aria-current="state === item ? 'true' : undefined">{{ CONVERSATION_LABELS[item] }}</div>
    </div>
    <div class="actions">
      <button v-if="phase === 'stopped'" type="button" class="btn-charcoal" :disabled="store.view.hardwareEnabled || store.pendingConnect" @click="start">Mikrofontest starten</button>
      <template v-else>
        <button v-if="phase === 'active'" type="button" class="btn-charcoal" :disabled="state !== 'idle'" @click="client.listen()">Weiter zuhören</button>
        <button type="button" class="btn" @click="client.stop()">{{ phase === 'starting' ? 'Start abbrechen' : 'Test beenden' }}</button>
      </template>
      <span class="browser-microphone-status" role="status" data-browser-microphone-status>{{ status() }}</span>
      <span v-if="phase === 'active' && followUp" class="why">Folgefrage möglich</span>
    </div>
    <p v-if="store.view.hardwareEnabled" class="why">Für den Browser-Test zuerst den Roboter trennen.</p>
    <div v-if="phase !== 'stopped'" class="browser-microphone-level"><span>Eingangspegel</span><meter :value="level" min="0" max="1" aria-label="Mikrofonpegel" /></div>
    <p v-if="message" :role="failed ? 'alert' : 'status'" :class="failed ? 'field-error' : 'why'">{{ message }}</p>
    <TranscriptPanel :transcript="lines" fill />
  </div>
</template>

<style scoped>
.browser-microphone-description { color: var(--muted); margin-bottom: 16px; }
.browser-microphone-status { color: var(--muted); }
.browser-microphone-level { display: flex; align-items: center; gap: 12px; margin: 12px 0; color: var(--muted); }
.browser-microphone-level meter { flex: 1; min-width: 0; height: 12px; }
</style>
