import type { Phrases, ReasoningEffort, VoiceCommand } from "./announcements"
import type { GestureId, TriggerId } from "./triggers"

export type ConnectionState = "disconnected" | "connecting" | "connected"
export type ConversationState = "idle" | "listening" | "thinking" | "speaking"
export type Speaker = "visitor" | "nao"
export type ConfigScreen = "robot" | "llm" | "interactions" | "advanced"

export interface Connection {
  state: ConnectionState
  address: string | null
  name: string | null
  failure: string | null
  /** Set only when the server reports a bridge redial. The NAO Fair app never invents it. */
  redialing?: boolean
}

export interface KnownRobot {
  address: string
  name: string
}

export interface TranscriptLine {
  id: string
  speaker: Speaker
  text: string
  timestamp: string
  /** Not final yet: the running turn's text. */
  pending?: boolean
  /** The answer was cut off. */
  cut?: boolean
}

/** Fair's opaque name of the open Zuruf session; a new id means a new session. */
export interface ZurufSessionRef {
  id: string
}

export type DialogDelivery = "plain" | "motion" | "animated"

export interface GestureBinding {
  action: string | null
  phrase: string
  voice: string | null
  motion: string | null
  enabled: boolean
  delivery: DialogDelivery
  yield_next: boolean
}

export interface TriggerBinding {
  tap: GestureBinding
  double_tap: GestureBinding
  long_press: GestureBinding
}

export interface DialogLine {
  speaker?: "nao" | "human"
  id: string
  text: string
  delivery: DialogDelivery
  motion: string | null
}

export interface Dialog {
  id: string
  name: string
  wrap: boolean
  idle_reset_secs: number | null
  lines: DialogLine[]
}

export interface TtsReplacement {
  source: string
  replacement: string
  enabled: boolean
}

export interface SttTerm {
  term: string
  enabled: boolean
}

export interface Applied {
  revision: number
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
  triggers: Record<TriggerId, TriggerBinding>
  dialogs: Dialog[]
  active_dialog_id: string | null
  autostart_enabled: boolean
  /** Advanced Zuruf settings: an overlay over the curated screens (System → Erweitert). */
  zuruf_settings: Record<string, unknown>
  // Latency and announcements (vschroeter/Zuruf#632); `null` or empty is Zuruf's default.
  // Optional here: `normalizeApplied` fills them for test fixtures and older payloads.
  reasoning_effort?: ReasoningEffort | null
  prompt_warmup?: boolean
  history_turns?: number | null
  answer_timeout_seconds?: number | null
  follow_up?: boolean
  holding_phrases_enabled?: boolean
  holding_late_seconds?: number | null
  feedback?: Record<string, boolean>
  feedback_cooldown_seconds?: number | null
  voice_commands?: VoiceCommand[]
  phrases?: Phrases
}

export interface Picture {
  type: "picture"
  sequence: number
  connection: Connection
  /** The open Zuruf session behind the operator channel `/api/zuruf`, or `null`. */
  zuruf_session?: ZurufSessionRef | null
  applied: Applied
  autostart_synced?: boolean | null
  known_robots?: KnownRobot[]
  bridge_ready?: boolean | null
  autostart_answering?: boolean | null
}

export type ServerMessage =
  | Picture
  | { type: "zuruf.session"; session: ZurufSessionRef | null }
  | { type: "sensor.pressed"; sensor_id: string; timestamp: string }
  | { type: "config.applied"; applied: Applied }
  | { type: "action.completed"; action: string }
  | { type: "action.failed"; action: string; error: string }
  | { type: "connection.changed"; connection: Connection }
  | { type: "known_robots.changed"; known_robots: KnownRobot[] }
  | { type: "autostart.changed"; synced: boolean | null }
  | { type: "autostart.kept" }
  | { type: "bridge.changed"; ready: boolean | null }
  | { type: "autostart.answering"; answering: boolean | null }
  | { type: "program.install"; install: { program: string; state: string; error: string; fingerprint: string; previous_fingerprint: string | null; changed: boolean } }
  | { type: "program.log"; line: string }

export interface TimingRange {
  min: number
  max: number
  step?: number
  integer?: boolean
}

/** The server's settings contract (`catalog.py`); the Studio takes its limits from here. */
export interface Capabilities {
  sensors: string[]
  motions: string[]
  voices: string[]
  battery: boolean
  timing_ranges: Partial<Record<SettingKey, TimingRange>>
  speech_speed_range: TimingRange
  gladia_regions: string[]
  language_pattern: string
}

export type TimingKey =
  | "listen_seconds"
  | "history_reset_seconds"
  | "response_timeout_seconds"
  | "follow_up_delay_seconds"

export type OptionalSettingKey = "holding_late_seconds" | "feedback_cooldown_seconds" | "answer_timeout_seconds" | "history_turns"

export type SettingKey = TimingKey | "endpointing_seconds" | "max_utterance_seconds" | OptionalSettingKey

/** NAO's ALTextToSpeech speed in percent; the server's `catalog.SPEECH_SPEED_RANGE`. */
export const SPEECH_SPEED_RANGE: TimingRange = { min: 50, max: 400, step: 1 }

export type ContentKind = "system_prompt" | "knowledge" | "local_context" | "personality"

export interface ContentItem {
  id: string
  kind: ContentKind
  name: string
  markdown: string
  updated_at: string | null
}

export type SecretSlotId = "openai" | "gladia"
export type SecretStatus = "missing" | "environment" | "console"

export interface SecretSlot {
  slot: SecretSlotId
  status: SecretStatus
}

export const CONVERSATION_LABELS: Record<ConversationState, string> = {
  idle: "Schläft",
  listening: "Hört zu",
  thinking: "Denkt",
  speaking: "Spricht",
}

export const TIMING_FIELDS: { key: TimingKey; label: string; help: string }[] = [
  {
    key: "listen_seconds",
    label: "Zuhör-Timeout",
    help: "Ohne erkannte Sprache wechselt NAO zu Schläft.",
  },
  {
    key: "history_reset_seconds",
    label: "Kontext zurücksetzen bei Inaktivität nach",
    help: "Nach dieser Zeit im Zustand Schläft werden Kontext und Transkript gelöscht.",
  },
  {
    key: "response_timeout_seconds",
    label: "Max. LLM-Antwortzeit",
    help: "Längste Wartezeit auf eine Antwort des Modells.",
  },
  {
    key: "follow_up_delay_seconds",
    label: "Mikrofon-Reaktivierung nach TTS",
    help: "Pause nach der Sprachausgabe, bevor das Mikrofon wieder offen ist.",
  },
]

export const SECRET_STATUS_LABELS: Record<SecretStatus, string> = {
  missing: "Fehlt",
  environment: "Aus der Umgebung",
  console: "In der NAO Fair App gesetzt",
}

export const NOTICE_EXTERNAL_APPLY =
  "Die Konfiguration wurde woanders übernommen. Ihre offenen Änderungen bleiben."
