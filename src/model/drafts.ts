import type { Phrases, ReasoningEffort, VoiceCommand } from "./announcements"
import { TRIGGER_IDS, type TriggerId } from "./triggers"
import type { Applied, Dialog, GestureBinding, KnownRobot, TtsReplacement, SttTerm, TriggerBinding, SettingKey, TimingRange } from "./types"

export interface RobotDraft {
  volume: number
  speech_speed: number
  tts_language: string
  posture: string
  microphone_enabled: boolean
  stt_enabled: boolean
  llm_enabled: boolean
  listen_seconds: number
  history_reset_seconds: number
  response_timeout_seconds: number
  follow_up_delay_seconds: number
  follow_up: boolean
  holding_phrases_enabled: boolean
  holding_late_seconds: number | null
  feedback: Record<string, boolean>
  feedback_cooldown_seconds: number | null
  voice_commands: VoiceCommand[]
  phrases: Phrases
}

export interface LlmDraft {
  llm_model: string
  temperature: number | null
  max_tokens: number | null
  region: string
  endpointing_seconds: number
  max_utterance_seconds: number
  audio_enhancer: boolean
  language: string
  system_prompt_id: string | null
  knowledge_ids: string[]
  local_context_id: string | null
  personality_id: string | null
  tts_replacements: TtsReplacement[]
  stt_vocabulary: SttTerm[]
  reasoning_effort: ReasoningEffort | null
  prompt_warmup: boolean
  history_turns: number | null
  answer_timeout_seconds: number | null
}

export interface InteractionsDraft {
  triggers: Record<TriggerId, TriggerBinding>
  dialogs: Dialog[]
  active_dialog_id: string | null
  autostart_enabled: boolean
}

/** System → Erweitert: Zuruf settings over the curated screens (`model/advanced.ts`). */
export interface AdvancedDraft {
  zuruf_settings: Record<string, unknown>
}

export function advancedDraftFrom(applied: Applied): AdvancedDraft {
  return { zuruf_settings: JSON.parse(JSON.stringify(applied.zuruf_settings ?? {})) as Record<string, unknown> }
}

export interface AddressField {
  value: string
  dirty: boolean
}

/** Used only until the server's capabilities arrive; the server's table (`catalog.py`) is the contract. */
export const DEFAULT_GLADIA_REGIONS = ["eu-west", "us-west"]
export const DEFAULT_LANGUAGE_PATTERN = "^[a-z]{2}$"

const DEFAULT_RANGES: Record<SettingKey, TimingRange> = {
  listen_seconds: { min: 0.1, max: 60, step: 0.1 },
  history_reset_seconds: { min: 1, max: 3600, step: 0.5 },
  response_timeout_seconds: { min: 1, max: 180, step: 0.5 },
  follow_up_delay_seconds: { min: 0, max: 2, step: 0.1 },
  endpointing_seconds: { min: 0.01, max: 10, step: 0.01 },
  max_utterance_seconds: { min: 5, max: 60, step: 1, integer: true },
  holding_late_seconds: { min: 0.1, max: 10, step: 0.1 },
  feedback_cooldown_seconds: { min: 0, max: 3600, step: 1 },
  answer_timeout_seconds: { min: 1, max: 300, step: 1 },
  history_turns: { min: 0, max: 1000, step: 1, integer: true },
}

export function emptyGesture(enabled = true): GestureBinding {
  return { action: null, phrase: "", voice: null, motion: null, enabled, delivery: "plain", yield_next: true }
}

export function gestureFrom(raw: Partial<GestureBinding> | undefined): GestureBinding {
  const delivery = raw?.delivery === "motion" || raw?.delivery === "animated" ? raw.delivery : "plain"
  return {
    action: raw?.action ? raw.action : null,
    phrase: raw?.phrase ?? "",
    voice: null,
    motion: raw?.motion ?? null,
    enabled: raw?.enabled !== false,
    delivery,
    yield_next: raw?.yield_next !== false,
  }
}

export function triggerFrom(raw: unknown): TriggerBinding {
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  if (record.tap && typeof record.tap === "object") {
    return {
      tap: gestureFrom(record.tap as Partial<GestureBinding>),
      double_tap: gestureFrom(record.double_tap as Partial<GestureBinding>),
      long_press: gestureFrom(record.long_press as Partial<GestureBinding>),
    }
  }
  const tap = gestureFrom(record as Partial<GestureBinding>)
  const empty = emptyGesture(tap.enabled)
  return { tap, double_tap: { ...empty }, long_press: { ...empty } }
}

export function bindingFrom(raw: unknown): TriggerBinding {
  return triggerFrom(raw)
}

export function robotDraftFrom(applied: Applied): RobotDraft {
  return {
    volume: applied.volume,
    speech_speed: applied.speech_speed,
    tts_language: applied.tts_language,
    posture: applied.posture,
    microphone_enabled: applied.microphone_enabled,
    stt_enabled: applied.stt_enabled,
    llm_enabled: applied.llm_enabled,
    listen_seconds: applied.listen_seconds,
    history_reset_seconds: applied.history_reset_seconds,
    response_timeout_seconds: applied.response_timeout_seconds,
    follow_up_delay_seconds: applied.follow_up_delay_seconds,
    follow_up: applied.follow_up !== false,
    holding_phrases_enabled: applied.holding_phrases_enabled === true,
    holding_late_seconds: applied.holding_late_seconds ?? null,
    feedback: { ...(applied.feedback ?? {}) },
    feedback_cooldown_seconds: applied.feedback_cooldown_seconds ?? null,
    voice_commands: [...(applied.voice_commands ?? [])],
    phrases: JSON.parse(JSON.stringify(applied.phrases ?? {})) as Phrases,
  }
}

export function llmDraftFrom(applied: Applied): LlmDraft {
  return {
    llm_model: applied.llm_model,
    temperature: applied.temperature,
    max_tokens: applied.max_tokens,
    region: applied.region,
    endpointing_seconds: applied.endpointing_seconds,
    max_utterance_seconds: applied.max_utterance_seconds,
    audio_enhancer: applied.audio_enhancer,
    language: applied.language,
    system_prompt_id: applied.system_prompt_id,
    knowledge_ids: [...applied.knowledge_ids],
    local_context_id: applied.local_context_id,
    personality_id: applied.personality_id,
    tts_replacements: applied.tts_replacements.map((entry) => ({ ...entry })),
    stt_vocabulary: applied.stt_vocabulary.map((entry) => ({ ...entry })),
    reasoning_effort: applied.reasoning_effort ?? null,
    prompt_warmup: applied.prompt_warmup === true,
    history_turns: applied.history_turns ?? null,
    answer_timeout_seconds: applied.answer_timeout_seconds ?? null,
  }
}

export function interactionsDraftFrom(applied: Applied): InteractionsDraft {
  const triggers = {} as Record<TriggerId, TriggerBinding>
  for (const id of TRIGGER_IDS) triggers[id] = triggerFrom(applied.triggers?.[id])
  return {
    triggers,
    dialogs: (applied.dialogs ?? []).map((dialog) => ({ ...dialog, lines: dialog.lines.map((line) => ({ ...line })) })),
    active_dialog_id: applied.active_dialog_id ?? null,
    autostart_enabled: applied.autostart_enabled !== false,
  }
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = sortKeys((value as Record<string, unknown>)[key])
      return acc
    }, {})
  }
  return value
}

/** Dialog names are stored trimmed, and line fields come back in server order. */
function comparableDialogs(value: unknown): unknown {
  if (!Array.isArray(value)) return value
  return value.map((item) => {
    if (!item || typeof item !== "object") return item
    const dialog = item as Partial<Dialog>
    const lines = Array.isArray(dialog.lines) ? dialog.lines.map((line) => {
      const delivery = line?.delivery === "motion" || line?.delivery === "animated" ? line.delivery : "plain"
      return {
        speaker: line?.speaker === "human" ? "human" : "nao",
        id: line?.id ?? "",
        text: line?.text ?? "",
        delivery,
        motion: delivery === "motion" ? line?.motion ?? null : null,
      }
    }) : []
    return {
      id: dialog.id ?? "",
      name: typeof dialog.name === "string" ? dialog.name.trim() : "",
      wrap: dialog.wrap === true,
      idle_reset_secs: dialog.idle_reset_secs ?? null,
      lines,
    }
  })
}

export function acceptAppliedDraft<T extends object>(current: T, sent: T, applied: T): T {
  const result = { ...current }
  for (const key of Object.keys(applied) as (keyof T)[]) {
    const unchangedSinceSend = sameJson(current[key], sent[key])
    const stored = String(key) === "dialogs"
      ? sameJson(comparableDialogs(sent[key]), comparableDialogs(applied[key]))
      : sameJson(sent[key], applied[key])
    if (unchangedSinceSend && stored) result[key] = applied[key]
  }
  return result
}

export function changedKeys(a: object, b: object): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].filter((key) => !sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

export function timingRange(
  ranges: Partial<Record<SettingKey, TimingRange>> | null | undefined,
  key: SettingKey,
): { min: number; max: number; step: number; integer: boolean } {
  const found = ranges?.[key]
  if (found && Number.isFinite(found.min) && Number.isFinite(found.max) && found.max > found.min) {
    return { min: found.min, max: found.max, step: found.step && found.step > 0 ? found.step : 0.1, integer: found.integer === true }
  }
  const fallback = DEFAULT_RANGES[key]
  return { min: fallback.min, max: fallback.max, step: fallback.step ?? 0.1, integer: fallback.integer === true }
}

/** Why a setting is outside the server's contract, or null. Nothing is clamped. */
export function settingError(range: { min: number; max: number; integer: boolean }, value: number, label: string, unitName = "Sekunden"): string | null {
  const unit = `${range.min} bis ${range.max}${unitName ? ` ${unitName}` : ""}`
  if (!Number.isFinite(value)) return `${label}: Bitte eine Zahl von ${unit} eingeben.`
  if (range.integer && !Number.isInteger(value)) return `${label}: Bitte eine ganze Zahl von ${unit} eingeben.`
  if (value < range.min || value > range.max) return `${label}: Der Wert muss zwischen ${unit} liegen.`
  return null
}

export function ttsOverlapNotes(entries: TtsReplacement[]): string[] {
  const enabled = entries.map((row, index) => ({ ...row, index })).filter((row) => row.enabled && row.source.trim())
  const lines: string[] = []
  for (let i = 0; i < enabled.length; i++) for (let j = i + 1; j < enabled.length; j++) {
    const a = enabled[i]!, b = enabled[j]!
    if (a.source.includes(b.source) || b.source.includes(a.source) || a.replacement.includes(b.source)) lines.push(`Priorität ${a.index + 1} (${a.source}) kann Priorität ${b.index + 1} (${b.source}) beeinflussen.`)
  }
  return lines
}

export function previewReplacements(text: string, entries: TtsReplacement[]): string {
  let out = text
  for (const entry of entries) {
    if (!entry.enabled) continue
    const source = entry.source
    if (!source) continue
    const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "gu")
    out = out.replace(pattern, () => entry.replacement)
  }
  return out
}

export function highlightReplacements(text: string, entries: TtsReplacement[]): { text: string; highlight: boolean }[] {
  const result = previewReplacements(text, entries)
  const replacements = entries.filter((row) => row.enabled && row.replacement).map((row) => row.replacement).sort((a, b) => b.length - a.length)
  if (!result || !replacements.length) return [{ text: result, highlight: false }]
  const pattern = new RegExp(`(${replacements.map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")})`, "gu")
  return result.split(pattern).filter(Boolean).map((part) => ({ text: part, highlight: replacements.includes(part) }))
}

export function ttsErrors(entries: TtsReplacement[]): string | null {
  const seen = new Set<string>()
  for (const entry of entries) {
    const source = entry.source.trim()
    if (!source) return "Eine Quelle ist leer."
    if (!entry.replacement.trim()) return `„${source}“ hat keine Ersetzung.`
    if (seen.has(source)) return `„${source}“ ist doppelt.`
    seen.add(source)
  }
  return null
}

export function sttErrors(entries: SttTerm[]): string | null {
  const seen = new Set<string>()
  for (const entry of entries) {
    const term = entry.term.trim()
    if (!term) return "Ein Begriff ist leer."
    const key = term.toLocaleLowerCase("de")
    if (seen.has(key)) return `„${term}“ ist doppelt.`
    seen.add(key)
  }
  return null
}

export function isIpv4(value: string): boolean {
  const parts = value.trim().split(".")
  if (parts.length !== 4) return false
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false
    const number = Number(part)
    return number >= 0 && number <= 255
  })
}

export function addressFromPicture(field: AddressField, pictureAddress: string | null, knownAddress: string | null = null): AddressField {
  if (field.dirty && field.value.trim() !== "") return { ...field }
  if (pictureAddress) return { value: pictureAddress, dirty: false }
  if (field.dirty) return { ...field }
  if (knownAddress) return { value: knownAddress, dirty: false }
  return { value: field.value, dirty: false }
}

export function addressEdited(field: AddressField, value: string): AddressField {
  return { value, dirty: true }
}

export function addressUsedForConnect(field: AddressField): AddressField {
  const value = field.value.trim()
  if (!value) return { value: "", dirty: true }
  return { value, dirty: false }
}

export function knownRobotsMatching(robots: KnownRobot[], query: string): KnownRobot[] {
  const needle = query.trim().toLocaleLowerCase("de")
  if (!needle) return robots
  return robots.filter((robot) =>
    robot.address.toLocaleLowerCase("de").includes(needle) || robot.name.toLocaleLowerCase("de").includes(needle),
  )
}

export function reconcileDraft<T>(draft: T, next: T, dirty: boolean, originatedHere: boolean): { draft: T; notice: boolean } {
  if (originatedHere || !dirty) return { draft: next, notice: false }
  return { draft, notice: true }
}
