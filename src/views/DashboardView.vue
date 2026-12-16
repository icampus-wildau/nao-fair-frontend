<script setup lang="ts">
import { computed } from "vue"
import SpeechComposer from "../components/SpeechComposer.vue"
import TranscriptPanel from "../components/TranscriptPanel.vue"
import AudioSliders from "../components/AudioSliders.vue"
import TriggerList from "../components/TriggerList.vue"
import { textStats } from "../model/operator"
import { MOTIONS } from "../model/triggers"
import { CONVERSATION_LABELS, type ConversationState } from "../model/types"
import { useConsole } from "../stores/console"
import { useConversation } from "../stores/conversation"

const store = useConsole()
const conversation = useConversation()
const channelText = computed(() => conversation.channel === "none" ? "Kein Gespräch geöffnet." : conversation.channel === "joining" ? "Gespräch wird verbunden …" : "Verbindung zum Gespräch wird wiederhergestellt …")
// −60 dBFS and below count as silence, 0 dBFS as full scale.
const level = computed(() => conversation.state.level === null ? null : Math.min(1, Math.max(0, (conversation.state.level + 60) / 60)))
const sensorRows = computed(() => store.capabilities ? store.view.triggers.filter((row) => store.capabilities!.sensors.includes(row.id)) : [])

const states: ConversationState[] = ["idle", "listening", "thinking", "speaking"]

function contentName(id: string | null | undefined) {
  const item = store.content.find((entry) => entry.id === id)
  return (item && (store.textDrafts[item.id]?.name || item.name)) || "—"
}
const promptTokens = computed(() => {
  const draft = store.llmDraft
  if (!draft) return null
  const ids = [draft.system_prompt_id, draft.local_context_id, draft.personality_id, ...draft.knowledge_ids]
  return textStats(store.content.filter((item) => ids.includes(item.id)).map((item) => store.textDrafts[item.id]?.markdown ?? item.markdown).join("\n\n"))
})
const cards = computed(() => {
  const draft = store.llmDraft
  const knowledge = draft?.knowledge_ids.length ?? 0
  return [
    { label: "Persönlichkeit", to: "/llm?abschnitt=personality", name: contentName(draft?.personality_id) },
    { label: "Hintergrundwissen", to: "/llm?abschnitt=knowledge", name: knowledge === 1 ? "1 Baustein" : `${knowledge} Bausteine` },
    { label: "Örtlicher Kontext", to: "/llm?abschnitt=local_context", name: contentName(draft?.local_context_id) },
    { label: "System-Prompt", to: "/llm?abschnitt=system_prompt", name: contentName(draft?.system_prompt_id) },
    { label: "LLM", to: "/llm?abschnitt=model", name: draft?.llm_model || "—" },
  ]
})

</script>

<template>
  <section data-screen="dashboard" class="dashboard-view">
    <div class="dash">
      <article class="panel dashboard-conversation">
        <div class="panel-head">
          <h2>Live-Gespräch</h2>
        </div>
        <div class="states" role="group" aria-label="Gesprächszustand">
          <div
            v-for="state in states"
            :key="state"
            class="state"
            :class="{ 'is-on': conversation.displayState === state }"
            :aria-current="conversation.displayState === state ? 'true' : undefined"
          >
            {{ CONVERSATION_LABELS[state] }}
          </div>
        </div>
        <div v-if="store.view.hardwareEnabled" class="conversation-status" data-conversation-status>
          <span v-if="conversation.state.followUp" class="badge" data-follow-up>Wartet auf Rückfrage</span>
          <span v-if="conversation.channel !== 'open'" class="why" data-channel>{{ channelText }}</span>
          <span v-if="level !== null" class="level" data-level :title="`Mikrofonpegel ${Math.round(conversation.state.level ?? -96)} dBFS`">
            Pegel <meter min="0" max="1" :value="level" aria-label="Mikrofonpegel" />
          </span>
          <span v-if="conversation.state.input" class="why" role="status" data-input>{{ conversation.state.input }}</span>
          <span v-if="conversation.state.error" class="why is-error" role="alert" data-conversation-error>{{ conversation.state.error }}</span>
        </div>
        <div class="actions">
          <button
            v-if="conversation.displayState === 'idle'"
            type="button"
            class="btn-charcoal"
            data-hardware="conversation"
            :disabled="!store.view.hardwareEnabled"
            @click="store.view.hardwareEnabled && store.startConversation()"
          >
            Gespräch starten
          </button>
          <button
            v-else
            type="button"
            class="btn-charcoal"
            data-hardware="conversation"
            :disabled="!store.view.hardwareEnabled"
            @click="store.view.hardwareEnabled && store.stopConversation()"
          >
            Gespräch beenden
          </button>
        </div>
        <div v-if="!store.view.hardwareEnabled" class="dashboard-disconnected">
          <p class="why">Kein Roboter verbunden.</p>
          <RouterLink v-if="!store.pendingConnect && store.view.connectionState === 'disconnected'" class="btn" to="/system?abschnitt=tests">Gespräch ohne NAO testen</RouterLink>
        </div>
        <TranscriptPanel :searchable="false" fill />
      </article>

      <article class="panel dashboard-controls">
        <div class="panel-head">
          <h2>Schnellsteuerung</h2>
        </div>
        <div class="quick-section"><SpeechComposer compact /></div>
        <div class="quick-section"><AudioSliders /></div>
        <div class="motion-grid quick-section">
          <button
            v-for="motion in MOTIONS"
            :key="motion.id"
            type="button"
            class="btn"
            data-hardware="motion"
            :disabled="!store.motionAllowed(motion.id)"
            @click="store.motionAllowed(motion.id) && store.executeMotion(motion.id)"
          >
            {{ motion.label }}
          </button>
          <button type="button" class="btn-charcoal wide" data-hardware="motion-stop" :disabled="!store.view.hardwareEnabled" @click="store.view.hardwareEnabled && store.stopMotion()">
            Bewegung stoppen
          </button>
        </div>
      </article>

      <div class="dashboard-side">
        <article class="panel">
        <div class="panel-head sensor-heading">
          <RouterLink class="sensor-edit" to="/llm?abschnitt=interactions" aria-label="Sensoren und Zuordnungen bearbeiten" title="Sensoren und Zuordnungen bearbeiten"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg></RouterLink>
          <h2>Robotersensoren</h2>
        </div>
        <TriggerList :rows="sensorRows" dashboard />
        <p v-if="!sensorRows.length" class="empty">Keine Sensoren gemeldet.</p>
        </article>

        <article class="panel">
        <div class="panel-head sensor-heading">
          <RouterLink class="sensor-edit" to="/llm?abschnitt=scenario" aria-label="Szenario bearbeiten" title="Szenario bearbeiten"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg></RouterLink>
          <h2>Szenario <span v-for="badge in store.scenarioStatusBadges" :key="badge" class="badge">{{ badge }}</span></h2>
          <p class="setup-name">{{ store.selectedScenario?.name || "Kein Szenario" }}</p>
          <p v-if="store.selectedScenario?.description">{{ store.selectedScenario.description }}</p>
        </div>
        <p v-if="promptTokens" class="prompt-total"><span class="prompt-total-label">Gesamt-Prompt</span><strong>{{ promptTokens.words }} Wörter · ca. {{ promptTokens.tokens }} Token</strong></p>
        <div class="chips chips--compact">
          <RouterLink v-for="card in cards" :key="card.label" class="chip" :to="card.to">
            {{ card.label }}
            <small>{{ card.name }}</small>
          </RouterLink>
        </div>
        </article>
      </div>

    </div>
  </section>
</template>

<style scoped>
.conversation-status { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; font-size: 0.85rem; }
.conversation-status:empty { display: none; }
.conversation-status .level { display: inline-flex; align-items: center; gap: 0.35rem; }
.conversation-status meter { width: 5rem; height: 0.6rem; }
.conversation-status .is-error { color: var(--color-error, #b42318); }
</style>

