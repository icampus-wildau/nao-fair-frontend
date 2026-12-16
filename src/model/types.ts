import type { GestureId, TriggerId } from "./triggers"

export type ConnectionState = "disconnected" | "connecting" | "connected"
export type ConversationState = "idle" | "listening" | "thinking" | "speaking"
export type Speaker = "visitor" | "nao"
export type ConfigScreen = "robot" | "llm" | "interactions"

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
}

export interface Picture {
  type: "picture"
  sequence: number
  connection: Connection
  /** The open Zuruf session behind the operator channel `/api/zuruf`, or `null`. */
  zuruf_session?: ZurufSessionRef | null
  applied: Applied
  active_setup_id: string | null
  autostart_synced?: boolean | null
  known_robots?: KnownRobot[]
  bridge_ready?: boolean | null
  autostart_answering?: boolean | null
}

export type ServerMessage =
  | Picture
  | { type: "zuruf.session"; session: ZurufSessionRef | null }
  | { type: "sensor.pressed"; sensor_id: string; timestamp: string }
  | { type: "config.applied"; applied: Applied; active_setup_id: string | null }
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

export type SettingKey = TimingKey | "endpointing_seconds" | "max_utterance_seconds"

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

export type PresetKind =
  | "system_prompt"
  | "knowledge_bundle"
  | "local_context"
  | "personality"
  | "llm"
  | "voice"
  | "stt_vocabulary"
  | "tts_replacements"
  | "interaction_mappings"

export interface Preset {
  id: string
  kind: PresetKind
  name: string
  description: string
  payload: Record<string, unknown>
}

export interface SetupSlots {
  system_prompt: string | null
  knowledge_bundle: string | null
  local_context: string | null
  personality: string | null
  llm: string | null
  voice: string | null
  stt_vocabulary: string | null
  tts_replacements: string | null
  interaction_mappings: string | null
}

export interface Setup {
  id: string
  name: string
  description: string
  slots: SetupSlots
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

export const SETUP_SLOT_FIELDS: { key: keyof SetupSlots; label: string; kind: PresetKind }[] = [
  { key: "system_prompt", label: "System-Prompt", kind: "system_prompt" },
  { key: "knowledge_bundle", label: "Hintergrundwissen", kind: "knowledge_bundle" },
  { key: "local_context", label: "Örtlicher Kontext", kind: "local_context" },
  { key: "personality", label: "Persönlichkeit", kind: "personality" },
  { key: "llm", label: "LLM", kind: "llm" },
  { key: "voice", label: "Stimme und Audio", kind: "voice" },
  { key: "stt_vocabulary", label: "STT-Vokabular", kind: "stt_vocabulary" },
  { key: "tts_replacements", label: "TTS-Ersetzungen", kind: "tts_replacements" },
  { key: "interaction_mappings", label: "Interaktionen", kind: "interaction_mappings" },
]

export const SECRET_STATUS_LABELS: Record<SecretStatus, string> = {
  missing: "Fehlt",
  environment: "Aus der Umgebung",
  console: "In der NAO Fair App gesetzt",
}

export const NOTICE_EXTERNAL_APPLY =
  "Die Konfiguration wurde woanders übernommen. Ihre offenen Änderungen bleiben."
