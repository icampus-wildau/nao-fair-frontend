<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ApplyBar from '../components/ApplyBar.vue'
import SchemaField from '../components/SchemaField.vue'
import { api, errorText } from '../api/client'
import { changedSettings, parseToml, setAt, toToml, type AdvancedView, type Finding, type Path, type Settings } from '../model/advanced'
import { sameJson } from '../model/drafts'
import { useConsole } from '../stores/console'

/**
 * System → Erweitert: Zuruf settings without a form of their own (vschroeter/Zuruf#624).
 * The form comes from the schema the server serves; the TOML editor edits the same overlay.
 * The server checks every draft and refuses an Apply with errors.
 */
const store = useConsole()
const view = ref<AdvancedView | null>(null)
const loadError = ref<string | null>(null)
const mode = ref<'form' | 'toml'>('form')
const tomlText = ref('')
const tomlError = ref<string | null>(null)
const findings = ref<Finding[]>([])
const checkError = ref<string | null>(null)
const checking = ref(false)
let checkTimer = 0
let checkToken = 0

const settings = computed<Settings>(() => (store.advancedDraft?.zuruf_settings ?? {}) as Settings)
const applied = computed<Settings>(() => (store.screen.applied?.zuruf_settings ?? {}) as Settings)
const sections = computed(() => Object.entries(view.value?.schema.properties ?? {}))
const changes = computed(() => changedSettings(applied.value, settings.value))
const errors = computed(() => findings.value.filter((item) => item.severity === 'error'))
const severityLabel: Record<Finding['severity'], string> = { error: 'Fehler', warning: 'Warnung', note: 'Hinweis' }

async function load() {
  try {
    view.value = await api.advanced()
    loadError.value = null
  } catch (error) {
    loadError.value = errorText(error)
  }
}

function set(path: Path, value: unknown) {
  store.patchAdvanced(setAt(settings.value, path, value))
}

function showForm() {
  mode.value = 'form'
}
function showToml() {
  tomlText.value = toToml(settings.value)
  tomlError.value = null
  mode.value = 'toml'
}
function editToml(text: string) {
  tomlText.value = text
  const parsed = parseToml(text)
  tomlError.value = parsed.ok ? null : parsed.error
  if (parsed.ok) store.patchAdvanced(parsed.value)
}
// A reset or another window's Apply replaces the draft: the editor follows it.
watch(settings, (current) => {
  if (mode.value !== 'toml') return
  const parsed = parseToml(tomlText.value)
  if (!parsed.ok || !sameJson(parsed.value, current)) {
    tomlText.value = toToml(current)
    tomlError.value = null
  }
})

async function runCheck() {
  const token = ++checkToken
  checking.value = true
  try {
    const report = await api.checkAdvanced(settings.value)
    if (token !== checkToken) return
    findings.value = report.findings
    checkError.value = null
  } catch (error) {
    if (token === checkToken) checkError.value = errorText(error)
  } finally {
    if (token === checkToken) checking.value = false
  }
}
function scheduleCheck() {
  window.clearTimeout(checkTimer)
  checkTimer = window.setTimeout(() => void runCheck(), 400)
}
watch(settings, scheduleCheck, { deep: true })
watch(() => store.screen.applied?.revision, () => void load())
onMounted(() => { void load(); void runCheck() })
onUnmounted(() => window.clearTimeout(checkTimer))

async function apply() {
  if (await store.apply('advanced')) await runCheck()
}
function reset() {
  store.resetDraft('advanced')
  tomlError.value = null
}
</script>

<template>
  <article class="panel studio-main advanced-page" data-screen="advanced">
    <div class="panel-head with-action">
      <h2>Erweiterte Zuruf-Einstellungen</h2>
      <div class="advanced-modes" role="group" aria-label="Ansicht">
        <button type="button" class="btn" :aria-pressed="mode === 'form'" @click="showForm">Formular</button>
        <button type="button" class="btn" :aria-pressed="mode === 'toml'" @click="showToml">TOML</button>
      </div>
    </div>
    <p class="help advanced-intro">Einstellungen der Gesprächs-Pipeline, für die es keine eigene Maske gibt: Antwortverhalten, Haltephrasen und andere Sätze, Gesprächszeiten, Spracherkennung und Sprachmodell. Sie gelten über den Einstellungen der anderen Seiten; leere Felder zeigen den Wert, der ohne sie gilt. Aktivierung, Stopp-Befehl, Sprachausgabe, Audio, Prompts und Wissen verwaltet NAO Fair. Schlüssel gehören unter System → Schlüssel oder in die Umgebung des Servers.</p>
    <p v-if="loadError" class="why" role="alert">{{ loadError }}</p>
    <ApplyBar :dirty="store.advancedDirty" :busy="store.applying" :can-apply="Boolean(store.screen.applied) && !tomlError && !errors.length" :current="null" :baseline="null" :extra-changes="changes" @apply="apply" @reset="reset" />
    <section class="advanced-findings" aria-label="Prüfung" aria-live="polite">
      <p v-if="checkError" class="why" role="alert">{{ checkError }}</p>
      <p v-else-if="!findings.length" class="help">{{ checking ? 'Wird geprüft …' : 'Keine Befunde.' }}</p>
      <ul v-else class="advanced-finding-list">
        <li v-for="(item, index) in findings" :key="index" class="advanced-finding" :data-severity="item.severity">
          <strong>{{ severityLabel[item.severity] }}</strong>
          <span>{{ item.message }}</span>
        </li>
      </ul>
    </section>
    <div v-if="mode === 'toml'" class="advanced-toml">
      <label class="field">
        <span>Overlay im TOML-Format</span>
        <textarea :value="tomlText" aria-label="Erweiterte Einstellungen als TOML" spellcheck="false" rows="16" placeholder='[phrases.de]&#10;holding_phrases = ["Moment, bitte."]' @input="editToml(($event.target as HTMLTextAreaElement).value)" />
      </label>
      <p v-if="tomlError" class="why" role="alert">{{ tomlError }}</p>
      <p class="help">Dieselben Einstellungen wie im Formular, in der Form von Zurufs <code>ProjectOverlay</code>, z. B. <code>[services.llm]</code> oder <code>[session.holding_phrases]</code>.</p>
    </div>
    <div v-else-if="view" class="advanced-form">
      <SchemaField v-for="[key, node] in sections" :key="key" :name="key" :schema="node" :path="[key]" :settings="settings" :base="view.base" :set="set" :depth="0" />
    </div>
    <p v-else-if="!loadError" class="help">Wird geladen …</p>
  </article>
</template>
