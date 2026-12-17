import { computed, ref, watch } from "vue"
import { defineStore } from "pinia"
import { useConversation } from "./conversation"
import {
  api,
  ApiError,
  asApplied,
  asCapabilities,
  asConnection,
  asKnownRobots,
  errorText,
  type ProgramReport,
} from "../api/client"
import {
  acceptAppliedDraft,
  advancedDraftFrom,
  addressEdited,
  addressFromPicture,
  addressUsedForConnect,
  interactionsDraftFrom,
  isIpv4,
  triggerFrom,
  llmDraftFrom,
  robotDraftFrom,
  sameJson,
  sttErrors,
  settingError,
  timingRange,
  DEFAULT_GLADIA_REGIONS,
  DEFAULT_LANGUAGE_PATTERN,
  ttsErrors,
  type AddressField,
  type AdvancedDraft,
  type InteractionsDraft,
  type LlmDraft,
  type RobotDraft,
} from "../model/drafts"
import { alphabetical, type SystemReport } from "../model/operator"
import { asZurufDefaults, type ZurufDefaults } from "../model/announcements"
import { readLocal, localRef, writeLocal } from "../model/local-state"
import { combinationFrom, combinationFromApplied, sameCombination, scenarioBadges, type Scenario } from "../model/scenario"
import {
  clearActivePress,
  connectionLabel,
  initialScreen,
  normalizeApplied,
  reduce,
  SENSOR_PRESS_FLASH_MS,
  viewOf,
} from "../model/screen"
import { isTriggerId, TRIGGER_IDS, type GestureId, type TriggerId } from "../model/triggers"
import type { Dialog, GestureBinding } from "../model/types"
import {
  NOTICE_EXTERNAL_APPLY,
  type Applied,
  type Capabilities,
  type ConfigScreen,
  type ContentItem,
  type ContentKind,
  type KnownRobot,
  type SecretSlot,
  type SecretSlotId,
  type ServerMessage,
  type SettingKey,
  SPEECH_SPEED_RANGE,
  TIMING_FIELDS,
} from "../model/types"

const APPLY_REFUSED = "Die Konfiguration wurde nicht übernommen: Das laufende Gespräch hat sie abgelehnt. Es läuft mit der bisherigen Konfiguration weiter."

const APPLY_STALE = "Die Konfiguration wurde inzwischen in einem anderen Fenster geändert. Nichts wurde überschrieben, Ihre Änderungen bleiben als Entwurf offen. Bitte prüfen und erneut übernehmen."

export const useConsole = defineStore("console", () => {
  const screen = ref(initialScreen())
  const address = ref<AddressField>({ value: "", dirty: false })
  const knownRobots = ref<KnownRobot[]>([])
  const addressError = ref<string | null>(null)
  const pendingConnect = ref(false)
  const robotDraft = ref<RobotDraft | null>(null)
  const llmDraft = ref<LlmDraft | null>(null)
  const interactionDraft = ref<InteractionsDraft | null>(null)
  const advancedDraft = ref<AdvancedDraft | null>(null)
  const notice = ref<string | null>(null)
  const feedback = ref<{ ok: boolean; text: string } | null>(null)
  const serverLine = ref<string | null>(null)
  const capabilities = ref<Capabilities | null>(null)
  const zurufDefaults = ref<ZurufDefaults | null>(null)
  const content = ref<ContentItem[]>([])
  const appliedContent = ref<Record<string, string> | null>(null)
  const scenarios = ref<Scenario[]>([])
  const selectedScenarioId = localRef<string | null>("selected-scenario", null)
  const secrets = ref<SecretSlot[] | null>(null)
  const secretsError = ref<string | null>(null)
  const libraryError = ref<string | null>(null)
  const contentDirty = ref(false)
  const scenarioDirty = ref(false)
  const pictureSeen = ref(false)
  const systemReport = ref<SystemReport | null>(null)
  const systemError = ref<string | null>(null)
  const programReport = ref<ProgramReport | null>(null)
  const programError = ref<string | null>(null)
  const installLog = ref("")
  const systemLoading = ref(false)
  const backendOutdated = ref(false)
  const textDrafts = ref<Record<string, { name: string; markdown: string }>>({})
  const scenarioFormDraft = ref<unknown>(null)
  const recoveryNavigation = ref(false)
  const recovery = ref<Record<string, unknown> | null>(null)
  let recoveryChecked = false
  const draftBackupEnabled = ref(readLocal("draft-backup-enabled", true))
  type PendingApply =
    | { screen: "robot"; sent: RobotDraft }
    | { screen: "llm"; sent: LlmDraft }
    | { screen: "interactions"; sent: InteractionsDraft }
    | { screen: "advanced"; sent: AdvancedDraft }
  const localApply = ref<PendingApply | null>(null)
  const applying = ref(false)
  const audioState = ref<Record<"volume" | "speech_speed", "" | "saving" | "saved" | "error">>({ volume: "", speech_speed: "" })
  let socket: WebSocket | null = null
  let socketTimer = 0
  let started = false
  const pressFlashTimers = new Map<TriggerId, number>()

  function clearPressFlashTimers() {
    for (const timer of pressFlashTimers.values()) window.clearTimeout(timer)
    pressFlashTimers.clear()
  }

  function schedulePressFlashClear(sensorId: TriggerId) {
    const previous = pressFlashTimers.get(sensorId)
    if (previous !== undefined) window.clearTimeout(previous)
    pressFlashTimers.set(
      sensorId,
      window.setTimeout(() => {
        pressFlashTimers.delete(sensorId)
        screen.value = clearActivePress(screen.value, sensorId)
      }, SENSOR_PRESS_FLASH_MS),
    )
  }

  const view = computed(() => viewOf(screen.value))
  const shownFailure = computed(() => (pendingConnect.value ? null : screen.value.connection.failure))
  const statusLabel = computed(() =>
    connectionLabel(screen.value.connection.state, pendingConnect.value, screen.value.connection.redialing === true),
  )
  const robotDirty = computed(() => {
    const applied = screen.value.applied
    if (!applied || !robotDraft.value) return false
    return !sameJson({ ...robotDraft.value, volume: applied.volume, speech_speed: applied.speech_speed }, robotDraftFrom(applied))
  })
  const llmDirty = computed(() => {
    const applied = screen.value.applied
    if (!applied || !llmDraft.value) return false
    return !sameJson(llmDraft.value, llmDraftFrom(applied))
  })
  const llmContentPending = computed(() => appliedContent.value !== null && content.value.some((item) =>
    Object.hasOwn(appliedContent.value!, item.id) && appliedContent.value![item.id] !== item.markdown,
  ))
  const interactionDirty = computed(() => {
    const applied = screen.value.applied
    if (!applied || !interactionDraft.value) return false
    return !sameJson(interactionDraft.value, interactionsDraftFrom(applied))
  })
  const advancedDirty = computed(() => {
    const applied = screen.value.applied
    if (!applied || !advancedDraft.value) return false
    return !sameJson(advancedDraft.value, advancedDraftFrom(applied))
  })
  const isDirty = computed(() => robotDirty.value || llmDirty.value || llmContentPending.value || interactionDirty.value || advancedDirty.value || contentDirty.value || scenarioDirty.value)
  // The local draft backup leaves out the advanced settings: a draft may hold a key typed by mistake.
  const backupDirty = computed(() => robotDirty.value || llmDirty.value || llmContentPending.value || interactionDirty.value || contentDirty.value || scenarioDirty.value)
  const selectedScenario = computed(() => scenarios.value.find((item) => item.id === selectedScenarioId.value) ?? null)
  const sectionsMatchApplied = computed(() => {
    const applied = screen.value.applied
    if (!applied || !llmDraft.value || !interactionDraft.value) return false
    return sameCombination(combinationFrom(llmDraft.value, interactionDraft.value), combinationFromApplied(applied))
  })
  const sectionsMatchScenario = computed(() => {
    if (!selectedScenario.value || !llmDraft.value || !interactionDraft.value) return false
    const { id, name, description, ...combination } = selectedScenario.value
    void id; void name; void description
    return sameCombination(combinationFrom(llmDraft.value, interactionDraft.value), combination)
  })
  const scenarioStatusBadges = computed(() => scenarioBadges(Boolean(selectedScenario.value), sectionsMatchScenario.value && !scenarioDirty.value, sectionsMatchApplied.value && !contentDirty.value && !llmContentPending.value))

  function setFeedback(ok: boolean, text: string) {
    feedback.value = { ok, text }
  }

  function dismissNotice() {
    notice.value = null
  }

  function dismissFeedback() {
    feedback.value = null
  }

  function setAddress(value: string) {
    address.value = addressEdited(address.value, value)
    addressError.value = null
  }

  function applyKnownRobots(value: unknown) {
    knownRobots.value = asKnownRobots(value)
  }

  function syncDrafts(previous: Applied | null, originated: boolean, pending: PendingApply | null = null) {
    const next = screen.value.applied
    if (!next) return
    const dirty =
      (robotDraft.value && previous ? !sameJson(robotDraft.value, robotDraftFrom(previous)) : false) ||
      (llmDraft.value && previous ? !sameJson(llmDraft.value, llmDraftFrom(previous)) : false) ||
      (interactionDraft.value && previous ? !sameJson(interactionDraft.value, interactionsDraftFrom(previous)) : false) ||
      (advancedDraft.value && previous ? !sameJson(advancedDraft.value, advancedDraftFrom(previous)) : false)
    if (!previous || !robotDraft.value || !llmDraft.value || !interactionDraft.value || !advancedDraft.value) {
      robotDraft.value = robotDraftFrom(next)
      llmDraft.value = llmDraftFrom(next)
      interactionDraft.value = interactionsDraftFrom(next)
      advancedDraft.value = advancedDraftFrom(next)
      if (originated) notice.value = null
    } else {
      // Rebase unchanged fields. A direct audio update must not erase other drafts.
      function rebase<T extends object>(draft: T, before: T, after: T): T {
        const result = { ...draft }
        for (const key of Object.keys(after) as (keyof T)[]) {
          if (sameJson(draft[key], before[key])) result[key] = after[key]
        }
        return result
      }
      const robotApplied = robotDraftFrom(next)
      const llmApplied = llmDraftFrom(next)
      const interactionsApplied = interactionsDraftFrom(next)
      robotDraft.value = pending?.screen === "robot"
        ? acceptAppliedDraft(robotDraft.value, pending.sent, robotApplied)
        : rebase(robotDraft.value, robotDraftFrom(previous), robotApplied)
      llmDraft.value = pending?.screen === "llm"
        ? acceptAppliedDraft(llmDraft.value, pending.sent, llmApplied)
        : rebase(llmDraft.value, llmDraftFrom(previous), llmApplied)
      interactionDraft.value = pending?.screen === "interactions"
        ? acceptAppliedDraft(interactionDraft.value, pending.sent, interactionsApplied)
        : rebase(interactionDraft.value, interactionsDraftFrom(previous), interactionsApplied)
      const advancedApplied = advancedDraftFrom(next)
      advancedDraft.value = pending?.screen === "advanced"
        ? acceptAppliedDraft(advancedDraft.value, pending.sent, advancedApplied)
        : rebase(advancedDraft.value, advancedDraftFrom(previous), advancedApplied)
      if (originated) notice.value = null
      else if (dirty && Object.keys(next).some((key) => !["revision", "volume", "speech_speed"].includes(key) && !sameJson(previous[key as keyof Applied], next[key as keyof Applied])) && (robotDirty.value || llmDirty.value || interactionDirty.value || advancedDirty.value)) notice.value = NOTICE_EXTERNAL_APPLY
    }
  }

  function ingest(message: ServerMessage) {
    if ((message.type === "picture" || message.type === "config.applied") && !message.applied) return
    const previous = screen.value.applied
    const pending = localApply.value
    const originated = pending !== null
    screen.value = reduce(screen.value, message)
    if (message.type === "sensor.pressed" && isTriggerId(message.sensor_id)) {
      schedulePressFlashClear(message.sensor_id)
    } else if (
      message.type === "picture"
      || (message.type === "connection.changed" && message.connection.state !== "connected")
    ) {
      clearPressFlashTimers()
    }
    if (message.type === "picture") {
      pictureSeen.value = true
      serverLine.value = null
      const known = Array.isArray(message.known_robots) ? asKnownRobots(message.known_robots) : knownRobots.value
      if (Array.isArray(message.known_robots)) knownRobots.value = known
      address.value = addressFromPicture(address.value, message.connection.address, message.connection.address ? null : known[0]?.address ?? null)
      if (message.connection.state === "connected" || message.connection.failure) pendingConnect.value = false
      syncDrafts(previous, originated)
      void loadAppliedContent()
      void loadSystem()
      if (message.connection.state === "connected") void loadPrograms()
    } else if (message.type === "config.applied") {
      syncDrafts(previous, originated, pending)
      void loadAppliedContent()
      void loadSystem()
    } else if (message.type === "connection.changed") {
      if (message.connection.state === "connected" || message.connection.failure) pendingConnect.value = false
      address.value = addressFromPicture(address.value, message.connection.address)
      if (message.connection.state === "connected") void loadPrograms()
    } else if (message.type === "bridge.changed" || message.type === "autostart.answering") {
      void loadPrograms()
    } else if (message.type === "program.install") {
      if (message.install.state === "downloading") installLog.value = ""
      if (programReport.value) programReport.value = { ...programReport.value, install: message.install }
      if (message.install.state === "done" || message.install.state === "failed") void loadPrograms()
    } else if (message.type === "program.log") {
      installLog.value = installLog.value ? `${installLog.value}\n${message.line}` : message.line
    } else if (message.type === "known_robots.changed") {
      applyKnownRobots(message.known_robots)
    } else if (message.type === "autostart.kept") {
      notice.value = "Gespeichert. Der Roboter hat den bisherigen Autostart behalten."
    } else if (message.type === "action.failed") {
      setFeedback(false, message.action === "apply" ? APPLY_REFUSED : message.error || "Der Befehl ist fehlgeschlagen.")
    } else if (message.type === "action.completed") {
      if (message.action !== "speak") setFeedback(true, "Befehl ausgeführt.")
    }
  }

  function eventsUrl() {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:"
    // HTTP /api is proxied by Vite. A second websocket on that same host can
    // stay in CONNECTING, so the dev console talks to the API port directly.
    const host = location.port === "5173" ? `${location.hostname}:8000` : location.host
    return `${protocol}//${host}/api/events`
  }

  function connectSocket() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return
    const ws = new WebSocket(eventsUrl())
    socket = ws
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as ServerMessage
        if (message && typeof message === "object" && "type" in message) ingest(message)
      } catch {
        /* Ignore a frame that is not a picture or an event. */
      }
    }
    ws.onclose = () => {
      if (socket === ws) socket = null
      if (!pictureSeen.value) serverLine.value = "Der Server ist nicht erreichbar."
      window.clearTimeout(socketTimer)
      socketTimer = window.setTimeout(connectSocket, 1500)
    }
  }

  async function loadSystem(probe = false) {
    if (systemLoading.value) return
    systemLoading.value = true
    try {
      const report = await api.system(probe)
      if (typeof report.api_version !== "number") throw new Error("Der laufende Server liefert keine Versionsinformation. Bitte den Server neu starten.")
      systemReport.value = report
      backendOutdated.value = report.api_version < 3
      systemError.value = null
      if (serverLine.value && /Server|not found|kennt diese Funktion/i.test(serverLine.value)) serverLine.value = null
    } catch (error) {
      systemError.value = errorText(error)
      backendOutdated.value = /kennt diese Funktion|Versionsinformation/.test(systemError.value)
    } finally { systemLoading.value = false }
  }

  async function loadPrograms() {
    try {
      programReport.value = await api.programs()
      programError.value = null
    } catch (error) {
      programError.value = errorText(error)
    }
  }

  function checkRecovery() {
    if (recoveryChecked || !screen.value.applied) return
    recoveryChecked = true
    const saved = readLocal<Record<string, unknown> | null>("draft-backup", null)
    if (draftBackupEnabled.value && saved && saved.version === 1) recovery.value = saved
  }
  function restoreDrafts() {
    const saved = recovery.value
    if (!saved) return
    // Only known draft fields are restored; credentials are never part of a backup.
    if (saved.robot && robotDraft.value) robotDraft.value = { ...robotDraft.value, ...saved.robot as RobotDraft, volume: screen.value.applied!.volume, speech_speed: screen.value.applied!.speech_speed }
    if (saved.llm && llmDraft.value) llmDraft.value = { ...llmDraft.value, ...saved.llm as LlmDraft }
    if (saved.interactions) {
      const restored = saved.interactions as Partial<InteractionsDraft> & { triggers?: Record<string, unknown> }
      const triggers = {} as InteractionsDraft["triggers"]
      for (const id of TRIGGER_IDS) triggers[id] = triggerFrom(restored.triggers?.[id])
      interactionDraft.value = {
        triggers,
        dialogs: restored.dialogs ?? [],
        active_dialog_id: restored.active_dialog_id ?? null,
        autostart_enabled: restored.autostart_enabled !== false,
      }
    }
    if (saved.texts) textDrafts.value = saved.texts as typeof textDrafts.value
    if (saved.scenario) scenarioFormDraft.value = saved.scenario
    contentDirty.value = Object.keys(textDrafts.value).length > 0
    scenarioDirty.value = Boolean(saved.scenario)
    recovery.value = null
    recoveryNavigation.value = true
    return typeof saved.path === "string" ? saved.path : "/llm"
  }
  function dismissRecovery() { recovery.value = null; writeLocal("draft-backup", null) }
  watch(() => screen.value.applied, checkRecovery)
  watch([robotDraft, llmDraft, interactionDraft, textDrafts, scenarioFormDraft, backupDirty, draftBackupEnabled], () => {
    if (!recoveryChecked || recovery.value) return
    writeLocal("draft-backup-enabled", draftBackupEnabled.value)
    writeLocal("draft-backup", draftBackupEnabled.value && backupDirty.value ? { version: 1, path: location.pathname, robot: robotDirty.value ? robotDraft.value : null, llm: llmDirty.value ? llmDraft.value : null, interactions: interactionDirty.value ? interactionDraft.value : null, texts: textDrafts.value, scenario: scenarioDirty.value ? scenarioFormDraft.value : null } : null)
  }, { deep: true, flush: "post" })

  async function loadCapabilities() {
    try {
      capabilities.value = asCapabilities(await api.capabilities())
    } catch {
      capabilities.value = capabilities.value
    }
  }

  /** Zuruf's values for empty fields, shown as placeholders (vschroeter/Zuruf#632). */
  async function loadZurufDefaults() {
    try {
      zurufDefaults.value = asZurufDefaults(await api.zurufDefaults()) ?? zurufDefaults.value
    } catch {
      /* Without them the fields stay empty; nothing else depends on them. */
    }
  }

  async function loadLibrary() {
    try {
      const [nextContent, nextScenarios] = await Promise.all([api.listContent(), api.listScenarios()])
      content.value = alphabetical(nextContent, item => item.name)
      scenarios.value = alphabetical(nextScenarios, item => item.name)
      if (selectedScenarioId.value && !scenarios.value.some((item) => item.id === selectedScenarioId.value)) selectedScenarioId.value = null
      libraryError.value = null
    } catch (error) {
      libraryError.value = errorText(error)
    }
  }

  async function loadAppliedContent() {
    try {
      const result = await api.appliedContent()
      if (result?.items && typeof result.items === "object") appliedContent.value = result.items
    } catch {
      // A failed read must not replace the last known runtime snapshot.
    }
  }

  async function resetLlmContent(): Promise<boolean> {
    if (!appliedContent.value) return true
    try {
      for (const item of content.value) {
        const markdown = appliedContent.value[item.id]
        if (markdown !== undefined && item.markdown !== markdown) {
          await api.updateContent(item.id, { name: item.name, markdown })
        }
      }
      await loadLibrary()
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  async function loadSecrets() {
    try {
      secrets.value = await api.secrets()
      secretsError.value = null
    } catch (error) {
      secretsError.value = errorText(error)
    }
  }

  async function loadFallback() {
    if (pictureSeen.value) return
    try {
      const [statusBody, appliedBody] = await Promise.all([api.status(), api.applied()])
      if (pictureSeen.value) return
      const connection = asConnection(statusBody)
      if (connection) ingest({ type: "connection.changed", connection })
      const applied = asApplied(appliedBody)
      if (applied && !pictureSeen.value) {
        screen.value = { ...screen.value, applied: normalizeApplied(applied) }
        if (!robotDraft.value) robotDraft.value = robotDraftFrom(applied)
        if (!llmDraft.value) llmDraft.value = llmDraftFrom(applied)
        if (!interactionDraft.value) interactionDraft.value = interactionsDraftFrom(applied)
        if (!advancedDraft.value) advancedDraft.value = advancedDraftFrom(applied)
      }
    } catch {
      /* The socket error line covers a missing server. */
    }
  }

  function start() {
    if (started) return
    started = true
    try { localStorage.removeItem("nao-fair.address") } catch { /* The browser copy is no longer read. */ }
    connectSocket()
    useConversation().start()
    void loadCapabilities()
    void loadZurufDefaults()
    void loadLibrary()
    void loadAppliedContent()
    void loadSecrets()
    void loadSystem()
    void loadFallback()
    window.addEventListener("beforeunload", (event) => {
      if (!isDirty.value) return
      event.preventDefault()
      event.returnValue = ""
    })
  }

  async function connect() {
    const value = address.value.value.trim()
    if (!value) {
      addressError.value = "Geben Sie eine IP-Adresse ein."
      return
    }
    if (!isIpv4(value)) {
      addressError.value = "Das ist keine gültige IPv4-Adresse."
      return
    }
    address.value = addressUsedForConnect({ ...address.value, value })
    addressError.value = null
    pendingConnect.value = true
    serverLine.value = null
    feedback.value = null
    try {
      const body = await api.connect(value)
      const connection = asConnection(body)
      if (connection) ingest({ type: "connection.changed", connection })
      if (body && typeof body === "object" && "known_robots" in body) applyKnownRobots((body as { known_robots: unknown }).known_robots)
    } catch (error) {
      pendingConnect.value = false
      serverLine.value = errorText(error)
    }
  }

  async function forgetKnownRobot(robotAddress: string) {
    try {
      const body = await api.forgetKnownRobot(robotAddress)
      if (body && typeof body === "object" && "known_robots" in body) applyKnownRobots((body as { known_robots: unknown }).known_robots)
    } catch (error) {
      setFeedback(false, errorText(error))
    }
  }

  async function disconnect() {
    pendingConnect.value = false
    try {
      const body = await api.disconnect()
      const connection = asConnection(body)
      if (connection) ingest({ type: "connection.changed", connection })
    } catch (error) {
      setFeedback(false, errorText(error))
    }
  }

  function rangeFor(key: SettingKey) {
    return timingRange(capabilities.value?.timing_ranges, key)
  }

  const gladiaRegions = computed(() => capabilities.value?.gladia_regions.length ? capabilities.value.gladia_regions : DEFAULT_GLADIA_REGIONS)
  const speechSpeedRange = computed(() => capabilities.value?.speech_speed_range ?? SPEECH_SPEED_RANGE)

  function languageError(value: string, label: string): string | null {
    const source = capabilities.value?.language_pattern || DEFAULT_LANGUAGE_PATTERN
    return new RegExp(source).test(value) ? null : `${label}: Bitte einen zweistelligen Sprachcode in Kleinbuchstaben angeben, zum Beispiel de.`
  }

  function validate(screenName: ConfigScreen): string | null {
    if (screenName === "robot" && robotDraft.value) {
      const draft = robotDraft.value
      if (draft.volume < 0 || draft.volume > 100) return "Die Lautstärke liegt zwischen 0 und 100."
      const speed = speechSpeedRange.value
      if (!Number.isInteger(draft.speech_speed) || draft.speech_speed < speed.min || draft.speech_speed > speed.max) return `Das Sprechtempo liegt zwischen ${speed.min} und ${speed.max} Prozent.`
      const language = languageError(draft.tts_language, "Sprache")
      if (language) return language
      for (const field of TIMING_FIELDS) {
        const problem = settingError(rangeFor(field.key), draft[field.key], field.label)
        if (problem) return problem
      }
      if (draft.holding_late_seconds !== null) {
        const problem = settingError(rangeFor("holding_late_seconds"), draft.holding_late_seconds, "Haltephrase nach")
        if (problem) return problem
      }
      if (draft.feedback_cooldown_seconds !== null) {
        const problem = settingError(rangeFor("feedback_cooldown_seconds"), draft.feedback_cooldown_seconds, "Pause zwischen Fehlermeldungen")
        if (problem) return problem
      }
    }
    if (screenName === "llm" && llmDraft.value) {
      const draft = llmDraft.value
      if (!draft.llm_model.trim()) return "Das Modell fehlt."
      if (draft.temperature !== null && (!Number.isFinite(draft.temperature) || draft.temperature < 0 || draft.temperature > 2)) return "Die Temperatur liegt zwischen 0 und 2."
      if (draft.max_tokens !== null && (!Number.isInteger(draft.max_tokens) || draft.max_tokens < 1 || draft.max_tokens > 128000)) return "Die Antwortlänge braucht eine ganze Zahl zwischen 1 und 128000."
      if (draft.history_turns !== null) {
        const problem = settingError(rangeFor("history_turns"), draft.history_turns, "Gesprächsverlauf", "Runden")
        if (problem) return problem
      }
      if (draft.answer_timeout_seconds !== null) {
        const problem = settingError(rangeFor("answer_timeout_seconds"), draft.answer_timeout_seconds, "Zeitlimit je Modellanfrage")
        if (problem) return problem
      }
      if (!gladiaRegions.value.includes(draft.region)) return `Gladia-Region: Bitte ${gladiaRegions.value.join(" oder ")} wählen.`
      const recognitionLanguage = languageError(draft.language, "Erkennungssprache")
      if (recognitionLanguage) return recognitionLanguage
      const endpointing = settingError(rangeFor("endpointing_seconds"), draft.endpointing_seconds, "Endpunktung")
      if (endpointing) return endpointing
      const utterance = settingError(rangeFor("max_utterance_seconds"), draft.max_utterance_seconds, "Maximale Äußerung")
      if (utterance) return utterance
      const tts = ttsErrors(draft.tts_replacements)
      if (tts) return tts
      const stt = sttErrors(draft.stt_vocabulary)
      if (stt) return stt
      const prompts = content.value.filter((item) => item.kind === "system_prompt")
      if (prompts.length > 0 && !draft.system_prompt_id) return "Wählen Sie einen System-Prompt."
    }
    if (screenName === "interactions" && interactionDraft.value) {
      for (const trigger of Object.values(interactionDraft.value.triggers)) {
        for (const binding of [trigger.tap, trigger.double_tap, trigger.long_press]) {
          if (binding.action === "speak" && !binding.phrase.trim()) return "Text sprechen braucht einen Wortlaut."
          if (binding.action === "speak" && binding.delivery === "motion" && !binding.motion) return "Mit Bewegung braucht eine Bewegung."
        }
      }
      const names = interactionDraft.value.dialogs.map((dialog) => dialog.name.trim())
      if (names.some((name) => !name)) return "Ein Dialog braucht einen Namen."
      if (new Set(names).size !== names.length) return "Dialognamen müssen eindeutig sein."
      if (interactionDraft.value.dialogs.some((dialog) => dialog.lines.some((line) => !line.text.trim()))) return "Jede Zeile braucht einen Text."
    }
    return null
  }

  /** Reads the applied state again (a window missed an event). A dirty draft is rebased, never replaced. */
  async function refreshApplied() {
    try {
      const body = await api.applied()
      const next = asApplied(body)
      if (next) ingest({ type: "config.applied", applied: next })
    } catch {
      /* The socket delivers the state as soon as the server is reachable again. */
    }
  }

  async function apply(screenName: ConfigScreen) {
    await audioQueue
    if (applying.value) return false
    const applied = screen.value.applied
    if (!applied) {
      setFeedback(false, "Noch keine Konfiguration vom Server.")
      return
    }
    const problem = validate(screenName)
    if (problem) {
      setFeedback(false, problem)
      return
    }
    const draft = screenName === "robot" ? robotDraft.value : screenName === "llm" ? llmDraft.value : screenName === "advanced" ? advancedDraft.value : interactionDraft.value
    if (!draft) return
    applying.value = true
    try {
      localApply.value = { screen: screenName, sent: JSON.parse(JSON.stringify(draft)) } as PendingApply
      const body = await api.apply(screenName, draft, applied.revision)
      const next = asApplied(body)
      if (next) {
        ingest({ type: "config.applied", applied: next })
      }
      localApply.value = null
      if (screenName === "llm") await loadAppliedContent()
      setFeedback(true, view.value.hardwareEnabled ? "Gespeichert und übertragen." : "Lokal gespeichert. Kein Roboter verbunden.")
      return true
    } catch (error) {
      localApply.value = null
      if (error instanceof ApiError && error.status === 409) {
        // Another window applied first. Nothing was stored; the drafts stay and rebase on its state.
        await refreshApplied()
        setFeedback(false, APPLY_STALE)
        return false
      }
      // 502: the running conversation refused the new project; nothing was stored.
      setFeedback(false, error instanceof ApiError && error.status === 502 ? APPLY_REFUSED : errorText(error))
      return false
    } finally {
      applying.value = false
    }
  }

  function resetDraft(screenName: ConfigScreen) {
    const applied = screen.value.applied
    if (!applied) return
    if (screenName === "robot") robotDraft.value = robotDraftFrom(applied)
    if (screenName === "llm") llmDraft.value = llmDraftFrom(applied)
    if (screenName === "interactions") interactionDraft.value = interactionsDraftFrom(applied)
    if (screenName === "advanced") advancedDraft.value = advancedDraftFrom(applied)
  }

  function patchRobot(patch: Partial<RobotDraft>) {
    if (!robotDraft.value) return
    robotDraft.value = { ...robotDraft.value, ...patch }
  }

  let audioQueue: Promise<unknown> = Promise.resolve()
  function commitAudio(key: "volume" | "speech_speed", value: number) {
    patchRobot({ [key]: value })
    audioState.value[key] = "saving"
    feedback.value = null
    audioQueue = audioQueue.then(async () => {
      try {
        const body = await api.audio({ [key]: value })
        audioState.value[key] = "saved"
        window.setTimeout(() => { if (audioState.value[key] === "saved") audioState.value[key] = "" }, 2500)
        const next = asApplied(body)
        if (next && (!screen.value.applied || next.revision > screen.value.applied.revision)) {
          ingest({ type: "config.applied", applied: next })
        }
      } catch (error) {
        audioState.value[key] = "error"
        if (robotDraft.value?.[key] === value && screen.value.applied) patchRobot({ [key]: screen.value.applied[key] })
        setFeedback(false, errorText(error))
      }
    })
    return audioQueue
  }

  async function discardChanges() {
    if (llmContentPending.value && !(await resetLlmContent())) return false
    resetDraft("robot")
    resetDraft("llm")
    resetDraft("interactions")
    resetDraft("advanced")
    textDrafts.value = {}
    scenarioFormDraft.value = null
    contentDirty.value = false
    scenarioDirty.value = false
    dismissRecovery()
    notice.value = null
    return true
  }

  function patchAdvanced(settings: Record<string, unknown>) {
    advancedDraft.value = { zuruf_settings: settings }
  }

  function patchLlm(patch: Partial<LlmDraft>) {
    if (!llmDraft.value) return
    llmDraft.value = { ...llmDraft.value, ...patch }
  }

  function patchAutostart(enabled: boolean) {
    if (!interactionDraft.value) return
    interactionDraft.value = { ...interactionDraft.value, autostart_enabled: enabled }
  }

  function patchGesture(id: TriggerId, gesture: GestureId, patch: Partial<GestureBinding>) {
    if (!interactionDraft.value) return
    const current = interactionDraft.value.triggers[id][gesture]
    const next = { ...current, ...patch, voice: null }
    if (!next.delivery) next.delivery = "plain"
    if (next.yield_next == null) next.yield_next = true
    if (patch.action === "motion" && !next.motion) next.motion = "wave_left"
    if ("action" in patch && patch.action !== "motion" && !(patch.action === "speak" && next.delivery === "motion")) next.motion = null
    if (patch.delivery && patch.delivery !== "motion") next.motion = null
    const accompanying = next.motion === "wave_left" || next.motion === "wave_right" || next.motion === "nod" || next.motion === "shake"
    if ((patch.delivery === "motion" || (patch.action === "speak" && next.delivery === "motion")) && !accompanying) next.motion = "nod"
    interactionDraft.value = {
      ...interactionDraft.value,
      triggers: {
        ...interactionDraft.value.triggers,
        [id]: { ...interactionDraft.value.triggers[id], [gesture]: next },
      },
    }
  }

  function setDialogs(dialogs: Dialog[], activeDialogId: string | null) {
    if (!interactionDraft.value) return
    interactionDraft.value = { ...interactionDraft.value, dialogs, active_dialog_id: activeDialogId }
  }

  function requireHardware(): boolean {
    if (view.value.hardwareEnabled) return true
    setFeedback(false, "Kein Roboter verbunden.")
    return false
  }

  async function run(command: () => Promise<unknown>, success: string) {
    if (!requireHardware()) return
    try {
      await command()
      if (success) setFeedback(true, success)
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  function sendMessage(text: string) {
    return run(() => api.sendMessage(text), "Nachricht gesendet.")
  }
  function startConversation() {
    if (view.value.connectionState === "connected" && view.value.bridgeReady !== true) return
    return run(() => api.startConversation(), "Gespräch gestartet.")
  }
  function stopConversation() {
    return run(() => api.stopConversation(), "Gespräch beendet.")
  }
  function speak(text: string, actionKey?: string, delivery?: GestureBinding["delivery"], motion?: string | null) {
    const phrase = text.trim()
    if (!phrase) {
      setFeedback(false, "Der Text ist leer.")
      return
    }
    return run(() => api.speak(phrase, actionKey, delivery, motion), "")
  }
  function stopSpeech() {
    return run(() => api.stopSpeech(), "Sprechen wurde gestoppt.")
  }
  function executeMotion(motion: string) {
    return run(() => api.executeMotion(motion), "Bewegung gestartet.")
  }
  function stopMotion() {
    return run(() => api.stopMotion(), "Bewegung gestoppt.")
  }

  async function testGesture(id: TriggerId, gesture: GestureId, source?: Pick<GestureBinding, "action" | "phrase" | "motion" | "delivery" | "yield_next">) {
    const binding = source ?? interactionDraft.value?.triggers[id]?.[gesture]
    if (!binding?.action) {
      setFeedback(false, "Diesem Auslöser ist keine Aktion zugeordnet.")
      return
    }
    const action = binding.action
    if (action === "dialog_next" || action === "dialog_repeat" || action === "dialog_previous" || action === "dialog_reset") {
      if (!requireHardware()) return
      return run(() => api.dialogTest(action, { yieldNext: binding.yield_next !== false, phrase: binding.phrase }), "")
    }
    if (binding.action === "speak") return speak(binding.phrase, `trigger:${id}:${gesture}`, binding.delivery ?? "plain", binding.motion)
    if (binding.action === "stop_speech") return stopSpeech()
    if (binding.action === "start_conversation") return startConversation()
    if (binding.action === "stop_conversation") return stopConversation()
    if (binding.action === "stop_and_clear") {
      if (!requireHardware()) return
      return run(() => api.stopAndClear(), "Gespräch beendet und Kontext gelöscht.")
    }
    if (binding.action === "toggle_conversation") {
      return useConversation().displayState === "idle" ? startConversation() : stopConversation()
    }
    if (binding.action === "wave" || binding.action === "motion") return executeMotion(binding.motion || "wave_left")
    if (binding.action === "stop_motion") return stopMotion()
    if (binding.action === "nod") return executeMotion("nod")
    if (binding.action === "shake") return executeMotion("shake")
    setFeedback(false, "Diese Aktion kann hier nicht getestet werden.")
  }

  function motionAllowed(id: string): boolean {
    if (!view.value.hardwareEnabled) return false
    const motions = capabilities.value?.motions
    return motions?.includes(id) ?? false
  }

  async function refreshAfterWrite() {
    await loadLibrary()
    await loadSystem()
  }

  async function saveContent(id: string, input: { name: string; markdown: string }) {
    try {
      await api.updateContent(id, input)
      await refreshAfterWrite()
      contentDirty.value = false
      setFeedback(true, "Baustein gespeichert.")
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  async function createContent(input: { kind: ContentKind; name: string; markdown: string }) {
    try {
      const created = await api.createContent(input)
      await refreshAfterWrite()
      setFeedback(true, "Baustein angelegt.")
      return created
    } catch (error) {
      setFeedback(false, errorText(error))
      return null
    }
  }

  async function removeContent(id: string, replacement?: string) {
    try {
      await api.deleteContent(id, replacement)
      await refreshAfterWrite()
      setFeedback(true, "Baustein gelöscht.")
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  function fillFromScenario(scenario: Scenario) {
    if (!llmDraft.value || !interactionDraft.value) return
    const { id, name, description, triggers: rawTriggers, dialogs, active_dialog_id, autostart_enabled, ...llm } = JSON.parse(JSON.stringify(scenario)) as Scenario
    void name
    void description
    llmDraft.value = { ...llm, knowledge_ids: [...llm.knowledge_ids], tts_replacements: llm.tts_replacements.map((entry) => ({ ...entry })), stt_vocabulary: llm.stt_vocabulary.map((entry) => ({ ...entry })) }
    const triggers = {} as InteractionsDraft["triggers"]
    for (const triggerId of TRIGGER_IDS) triggers[triggerId] = triggerFrom(rawTriggers?.[triggerId])
    interactionDraft.value = {
      triggers,
      dialogs: (dialogs ?? []).map((dialog) => ({ ...dialog, lines: dialog.lines.map((line) => ({ ...line })) })),
      active_dialog_id: active_dialog_id ?? null,
      autostart_enabled: autostart_enabled !== false,
    }
    scenarioDirty.value = false
    scenarioFormDraft.value = null
    selectedScenarioId.value = id
  }

  async function saveScenario(id: string | null, name: string, description: string) {
    if (!llmDraft.value || !interactionDraft.value) return null
    const input = { name, description, ...combinationFrom(llmDraft.value, interactionDraft.value) }
    try {
      const saved = id ? await api.updateScenario(id, input) : await api.createScenario(input)
      await refreshAfterWrite()
      scenarioDirty.value = false
      scenarioFormDraft.value = null
      setFeedback(true, id ? "Szenario aktualisiert." : "Szenario gespeichert.")
      return saved
    } catch (error) {
      setFeedback(false, errorText(error))
      return null
    }
  }

  async function duplicateScenario(source: Scenario) {
    const { id, ...copy } = JSON.parse(JSON.stringify(source)) as Scenario
    void id
    copy.name = `Kopie von ${copy.name}`
    try {
      const saved = await api.createScenario(copy)
      await refreshAfterWrite()
      setFeedback(true, "Szenario dupliziert.")
      return saved
    } catch (error) {
      setFeedback(false, errorText(error))
      return null
    }
  }

  async function replaceScenarioContent(target: Scenario, content: Omit<Scenario, "id" | "name" | "description">) {
    const input = { name: target.name, description: target.description, ...JSON.parse(JSON.stringify(content)) }
    try {
      const saved = await api.updateScenario(target.id, input)
      await refreshAfterWrite()
      if (saved && selectedScenarioId.value === target.id) fillFromScenario(saved)
      setFeedback(true, "Szenarioinhalt eingefügt.")
      return saved
    } catch (error) {
      setFeedback(false, errorText(error))
      return null
    }
  }

  async function removeScenario(id: string) {
    try {
      await api.deleteScenario(id)
      if (selectedScenarioId.value === id) selectedScenarioId.value = null
      await refreshAfterWrite()
      setFeedback(true, "Szenario gelöscht.")
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  async function putSecret(slot: SecretSlotId, value: string) {
    if (!value.trim()) return
    try {
      await api.putSecret(slot, value)
      await loadSecrets()
      await loadSystem()
      setFeedback(true, "Gespeichert.")
      return true
    } catch (error) {
      setFeedback(false, errorText(error))
      return false
    }
  }

  async function removeSecret(slot: SecretSlotId) {
    try {
      await api.deleteSecret(slot)
      await loadSecrets()
      await loadSystem()
      setFeedback(true, "Schlüssel entfernt.")
    } catch (error) {
      setFeedback(false, errorText(error))
    }
  }

  return {
    screen,
    systemReport, systemError, systemLoading, backendOutdated, loadSystem,
    programReport, programError, installLog, loadPrograms,
    textDrafts, scenarioFormDraft, draftBackupEnabled, recovery, recoveryNavigation, restoreDrafts, dismissRecovery,
    view,
    address,
    knownRobots,
    addressError,
    pendingConnect,
    shownFailure,
    statusLabel,
    robotDraft,
    llmDraft,
    interactionDraft,
    robotDirty,
    llmDirty,
    llmContentPending,
    interactionDirty,
    advancedDraft,
    advancedDirty,
    patchAdvanced,
    notice,
    feedback,
    serverLine,
    capabilities,
    zurufDefaults,
    content,
    scenarios,
    selectedScenarioId,
    selectedScenario,
    secrets,
    secretsError,
    libraryError,
    contentDirty,
    scenarioDirty,
    sectionsMatchApplied,
    sectionsMatchScenario,
    scenarioStatusBadges,
    isDirty,
    pictureSeen,
    applying, audioState,
    start,
    ingest,
    setAddress,
    forgetKnownRobot,
    connect,
    disconnect,
    dismissNotice,
    dismissFeedback,
    apply,
    validate,
    resetDraft,
    resetLlmContent,
    patchRobot,
    commitAudio,
    discardChanges,
    patchLlm,
    patchAutostart,
    patchGesture,
    setDialogs,
    rangeFor,
    gladiaRegions,
    speechSpeedRange,
    startConversation,
    stopConversation,
    speak,
    sendMessage,
    stopSpeech,
    executeMotion,
    stopMotion,
    testGesture,
    motionAllowed,
    loadLibrary,
    saveContent,
    createContent,
    removeContent,
    fillFromScenario,
    saveScenario,
    duplicateScenario,
    replaceScenarioContent,
    removeScenario,
    putSecret,
    removeSecret,
  }
})
