/**
 * The live conversation as the operator sees it: Zuruf's snapshot (`ready.snapshot`) and
 * its events, read over the operator channel (`zuruf-client`). Pure functions only; the
 * store `stores/conversation.ts` feeds them.
 *
 * Rules (vschroeter/Zuruf#494, decision #478):
 * - Lines are the user and assistant messages of Zuruf's history plus the running turn.
 *   Fair keeps no transcript of its own.
 * - Every `ready` replaces the copy with its snapshot: a reconnect never duplicates a
 *   line, and lines that only this window had (transcription-only turns) are gone.
 * - Within a turn the highest revision wins; a lower one, or any event of a turn that
 *   already ended, is ignored.
 * - Interim text is shown as pending and never becomes a line on its own.
 */
import type { HistoryEntry, SessionEvent, Snapshot, SnapshotTurn } from "zuruf-client"
import { CONVERSATION_LABELS, type ConversationState as DisplayState, type Speaker } from "./types"

export type { DisplayState }

export interface ConversationLine {
  id: string
  speaker: Speaker
  text: string
  timestamp: string
  /** The running turn's text, not yet in the history. */
  pending?: boolean
  /** The answer was cut off (interrupt, stop). */
  cut?: boolean
}

/** One `input_level` event (at most every 0.1 s). */
export interface InputLevel {
  /** dBFS, −96 is silence. */
  rms: number
  /** dBFS of the loudest sample of the block. */
  peak: number
  /** Voice activity confidence, or `null` when no detection ran. */
  vad: number | null
  /** Zuruf was listening (took the audio) during the block. */
  gate: boolean
}

interface RunningTurn {
  id: string
  kind: string | null
  source: string | null
  revision: number
  committedRevision: number | null
  transcript: string | null
  interim: string | null
  answer: string
  /** Sentences that started to sound: what an interrupted turn keeps. */
  spoken: string[]
  /** Running when the history was cleared: Zuruf never stores it. */
  forgotten: boolean
  timestamp: string
}

export interface Conversation {
  /** Fair's opaque id of the Zuruf session this copy belongs to, or `null`. */
  session: string | null
  /** At least one `ready` was received for this session. */
  joined: boolean
  displayState: DisplayState
  followUp: boolean
  /** The latest microphone measurement, or `null` while nothing is measured. */
  level: InputLevel | null
  /** Why the microphone is unavailable, in German, or `null`. */
  input: string | null
  /** The last service error, in German, or `null`. */
  error: string | null
  history: ConversationLine[]
  /** Lines that are not in Zuruf's history (transcription only); gone at the next `ready`. */
  transient: ConversationLine[]
  turn: RunningTurn | null
  /** Recently ended turns: their late events are ignored. */
  ended: string[]
  /** `ready.session.history_turns`, to trim like the server. */
  historyTurns: number | null
  nextId: number
}

export interface ReadyLike {
  snapshot?: Partial<Snapshot> | null
  session?: { history_turns?: number } & Record<string, unknown>
}

const DISPLAY_STATES: readonly DisplayState[] = ["idle", "listening", "thinking", "speaking"]
// Not `turn_finished`: it can come before `delivery_completed`, which stores the turn.
const TURN_ENDS = new Set(["delivery_completed", "transcribed", "interrupted", "no_speech", "error"])
const ERRORS_KEEPING_THE_TURN = new Set(["command_error", "configuration_failed"])
const QUIET_ERRORS = new Set(["no_speech"])


const ERROR_TEXTS: Record<string, string> = {
  stt_error: "Die Spracherkennung ist fehlgeschlagen.",
  stt_connection: "Die Verbindung zur Spracherkennung ist abgebrochen.",
  audio_lost: "Das Mikrofonsignal ist abgerissen.",
  input_lost: "Das Mikrofon ist nicht verfügbar.",
  input_paused: "Das Mikrofon ist ausgeschaltet.",
  input_too_long: "Die Eingabe war zu lang.",
  response_timeout: "Das Sprachmodell hat nicht rechtzeitig geantwortet.",
  delivery_timeout: "Der Roboter hat die Antwort nicht rechtzeitig gesprochen.",
  tts_error: "Die Sprachausgabe ist fehlgeschlagen.",
  playback_error: "Die Wiedergabe ist fehlgeschlagen.",
  device_error: "Der Roboter hat einen Fehler gemeldet.",
  pipeline_error: "Die Gesprächspipeline ist fehlgeschlagen.",
  context_prepare: "Der Kontext für die Antwort konnte nicht vorbereitet werden.",
  cleanup_error: "Das Gespräch konnte nicht sauber beendet werden.",
  command_error: "Der Sprachbefehl ist fehlgeschlagen.",
  configuration_failed: "Die Konfiguration wurde nicht übernommen; das Gespräch läuft mit der bisherigen weiter.",
}

const ERROR_FAMILIES: [RegExp, string][] = [
  [/_auth$/, "Der Schlüssel eines Sprachdienstes wurde abgelehnt."],
  [/_limit$/, "Ein Sprachdienst meldet ein erreichtes Limit."],
  [/_model$/, "Das Sprachmodell ist nicht verfügbar."],
  [/_connection$/, "Die Verbindung zu einem Sprachdienst ist abgebrochen."],
  [/_(response|protocol|finalize)$/, "Ein Sprachdienst hat unerwartet geantwortet."],
]

const INPUT_TEXTS: Record<string, string> = {
  audio_source_lost: "Das Mikrofon ist verloren gegangen.",
  input_paused: "Das Mikrofon ist ausgeschaltet.",
  device_unavailable: "Der Roboter ist nicht verfügbar.",
  device_left: "Der Roboter hat das Gespräch verlassen.",
}

/** A German text for a Zuruf error code; the code itself only for unknown ones. */
export function errorMessage(code: string): string {
  if (ERROR_TEXTS[code]) return ERROR_TEXTS[code]
  for (const [pattern, text] of ERROR_FAMILIES) if (pattern.test(code)) return text
  return `Fehler im Gespräch (${code}).`
}

export function emptyConversation(session: string | null): Conversation {
  return {
    session,
    joined: false,
    displayState: "idle",
    followUp: false,
    level: null,
    input: null,
    error: null,
    history: [],
    transient: [],
    turn: null,
    ended: [],
    historyTurns: null,
    nextId: 1,
  }
}

function now(): string {
  return new Date().toISOString()
}

function asDisplayState(value: unknown): DisplayState | null {
  return typeof value === "string" && (DISPLAY_STATES as readonly string[]).includes(value) ? (value as DisplayState) : null
}

function line(state: Conversation, speaker: Speaker, text: string, extra: Partial<ConversationLine> = {}): ConversationLine {
  return { id: `${state.session ?? "-"}:${state.nextId++}`, speaker, text, timestamp: now(), ...extra }
}

function fromHistory(state: Conversation, entries: readonly HistoryEntry[]): ConversationLine[] {
  const lines: ConversationLine[] = []
  for (const entry of entries) {
    if ((entry.role !== "user" && entry.role !== "assistant") || !entry.content?.trim()) continue
    lines.push(line(state, entry.role === "user" ? "visitor" : "nao", entry.content.trim(), entry.interrupted ? { cut: true } : {}))
  }
  return lines
}

function fromSnapshotTurn(turn: SnapshotTurn | null | undefined): RunningTurn | null {
  if (!turn) return null
  return {
    id: turn.turn_id,
    kind: typeof turn.kind === "string" ? turn.kind : null,
    source: null,
    revision: typeof turn.revision === "number" ? turn.revision : 0,
    committedRevision: typeof turn.committed_revision === "number" ? turn.committed_revision : null,
    transcript: turn.transcript ?? null,
    interim: null,
    answer: turn.answer ?? "",
    spoken: [],
    forgotten: false,
    timestamp: now(),
  }
}

/** Joined (again): the snapshot replaces history, running turn and display state. */
export function joinConversation(previous: Conversation, ready: ReadyLike): Conversation {
  const snapshot = ready.snapshot ?? {}
  const state: Conversation = {
    ...previous,
    joined: true,
    error: null,
    level: null,
    transient: [],
    historyTurns: typeof ready.session?.history_turns === "number" ? ready.session.history_turns : previous.historyTurns,
  }
  state.history = fromHistory(state, snapshot.history ?? [])
  const turn = fromSnapshotTurn(snapshot.turn)
  // A turn that already ended here is not brought back by an older snapshot.
  state.turn = turn && !state.ended.includes(turn.id) ? turn : null
  state.displayState = asDisplayState(snapshot.display_state) ?? "idle"
  state.followUp = false
  state.input = snapshot.audio_source_available === false ? inputMessage(snapshot.audio_source_reason ?? null) : null
  return state
}

/** The operator channel dropped: the running turn and the level are stale until the next `ready`. */
export function leaveConversation(previous: Conversation): Conversation {
  return { ...previous, turn: null, level: null, followUp: false }
}

function inputMessage(reason: string | null): string {
  return (reason && INPUT_TEXTS[reason]) || "Das Mikrofon ist nicht verfügbar."
}

function revisionOf(event: SessionEvent): number | null {
  const value = (event.details as { revision?: unknown } | undefined)?.revision
  return typeof value === "number" ? value : null
}

function remember(state: Conversation, ended: string): void {
  state.ended = [...state.ended, ended].slice(-32)
}

function append(state: Conversation, lines: ConversationLine[]): void {
  if (!lines.length) return
  let history = [...state.history, ...lines]
  const limit = state.historyTurns
  if (limit !== null && Number.isInteger(limit) && limit > 0) {
    const starts = history.flatMap((item, index) => (item.speaker === "visitor" ? [index] : []))
    if (starts.length > limit) history = history.slice(starts[starts.length - Math.max(1, Math.floor(limit / 2))])
  }
  state.history = history
}

function finish(state: Conversation, turn: RunningTurn | null, event: SessionEvent): void {
  if (event.kind === "transcribed" && !turn?.forgotten && event.text.trim()) {
    // Transcription only (LLM off): not in Zuruf's history, so this window alone shows it.
    state.transient = [...state.transient, line(state, "visitor", event.text.trim())]
  } else if (turn !== null && !turn.forgotten) {
    const details = (event.details ?? {}) as { history?: unknown }
    if (event.kind === "delivery_completed" && details.history !== false && turn.kind !== "repeat" && turn.source !== "command" && turn.answer.trim()) {
      const lines: ConversationLine[] = []
      if (turn.kind !== "say" && turn.transcript?.trim()) lines.push(line(state, "visitor", turn.transcript.trim()))
      lines.push(line(state, "nao", turn.answer.trim()))
      append(state, lines)
    } else if (event.kind === "interrupted" && turn.spoken.length) {
      // Zuruf keeps the sentences that sounded, marked as cut; the next `ready` brings its exact copy.
      const lines: ConversationLine[] = []
      if (turn.kind !== "say" && turn.transcript?.trim()) lines.push(line(state, "visitor", turn.transcript.trim()))
      lines.push(line(state, "nao", turn.spoken.join(" ").trim(), { cut: true }))
      append(state, lines)
    }
  }
  if (state.turn !== null && state.turn.id === event.turn_id) state.turn = null
  if (event.turn_id) remember(state, event.turn_id)
}

/** Applies one session event; returns a new state (the input stays unchanged). */
export function applyConversationEvent(previous: Conversation, event: SessionEvent): Conversation {
  const state: Conversation = { ...previous, turn: previous.turn ? { ...previous.turn, spoken: [...previous.turn.spoken] } : null }
  const shown = asDisplayState(event.display_state)
  if (shown) state.displayState = shown
  switch (event.kind) {
    case "input_level": {
      const details = (event.details ?? {}) as { rms_dbfs?: unknown; peak_dbfs?: unknown; vad_probability?: unknown; gate_open?: unknown }
      const rms = details.rms_dbfs
      state.level = typeof rms === "number"
        ? {
            rms,
            peak: typeof details.peak_dbfs === "number" ? details.peak_dbfs : rms,
            vad: typeof details.vad_probability === "number" ? details.vad_probability : null,
            gate: details.gate_open === true,
          }
        : null
      return state
    }
    case "follow_up_opened":
      state.followUp = true
      return state
    case "follow_up_closed":
      state.followUp = false
      return state
    case "audio_source": {
      const reason = (event.details as { reason?: unknown } | undefined)?.reason
      state.input = event.text === "available" ? null : inputMessage(typeof reason === "string" ? reason : null)
      return state
    }
    case "history_cleared":
      state.history = []
      state.transient = []
      if (state.turn) state.turn.forgotten = true
      return state
    case "external_speech_ended": {
      // A scripted line of the robot (fixed phrase, dialog line, announcement) entered
      // Zuruf's history; it belongs to no turn. During an unsettled turn Zuruf adds it
      // after that turn: the next `ready` brings the exact order.
      const details = (event.details ?? {}) as { history?: unknown }
      if (details.history === true && event.text.trim()) append(state, [line(state, "nao", event.text.trim())])
      return state
    }
  }
  if (event.kind === "error") {
    if (!QUIET_ERRORS.has(event.text)) state.error = errorMessage(event.text)
    if (event.turn_id === null || ERRORS_KEEPING_THE_TURN.has(event.text)) return state
  }
  const turnId = event.turn_id
  if (turnId === null || turnId === undefined) return state
  if (state.ended.includes(turnId)) return state // a late event of a turn that ended
  if (TURN_ENDS.has(event.kind)) {
    finish(state, state.turn !== null && state.turn.id === turnId ? state.turn : null, event)
    return state
  }
  let turn = state.turn
  if (turn === null || turn.id !== turnId) {
    turn = state.turn = {
      id: turnId,
      kind: null,
      source: null,
      revision: 0,
      committedRevision: null,
      transcript: null,
      interim: null,
      answer: "",
      spoken: [],
      forgotten: false,
      timestamp: now(),
    }
    state.followUp = false
    state.error = null
  }
  if (turn.source === null && typeof event.source === "string") turn.source = event.source
  const revision = revisionOf(event)
  switch (event.kind) {
    case "interim_transcript":
      if (revision !== null && revision < turn.revision) break
      if (revision !== null && revision === turn.revision && turn.transcript !== null) break
      if (revision !== null) turn.revision = revision
      turn.interim = event.text
      break
    case "transcript":
      if (revision !== null && (revision < turn.revision || (turn.committedRevision !== null && revision < turn.committedRevision))) break
      if (revision !== null) turn.revision = revision
      turn.transcript = event.text
      turn.interim = null
      break
    case "committed":
      if (revision !== null && (revision < turn.revision || (turn.committedRevision !== null && revision < turn.committedRevision))) break
      if (revision !== null) turn.revision = turn.committedRevision = revision
      else turn.committedRevision = turn.revision
      turn.transcript = event.text || turn.transcript
      turn.interim = null
      break
    case "turn_reopened":
    case "draft_restarted":
      if (revision !== null && revision <= turn.revision) break
      if (revision !== null) turn.revision = revision
      // The earlier answer was dropped; the new revision brings its own.
      turn.answer = ""
      turn.spoken = []
      break
    case "response":
      turn.answer += event.text
      break
    case "response_completed":
      turn.answer = event.text
      break
    case "speaking":
      if ((event.details as { kind?: unknown } | undefined)?.kind !== "holding_phrase" && event.text) turn.spoken.push(event.text)
      break
  }
  return state
}

/** What the transcript shows: the history, transcription-only lines, then the running turn. */
export function conversationLines(state: Conversation): ConversationLine[] {
  const lines = [...state.history, ...state.transient]
  const turn = state.turn
  if (turn && !turn.forgotten) {
    const heard = turn.transcript ?? turn.interim
    if (turn.kind !== "say" && heard?.trim()) {
      lines.push({ id: `${turn.id}:visitor`, speaker: "visitor", text: heard.trim(), timestamp: turn.timestamp, pending: true })
    }
    if (turn.answer.trim()) {
      lines.push({ id: `${turn.id}:nao`, speaker: "nao", text: turn.answer.trim(), timestamp: turn.timestamp, pending: true })
    }
  }
  return lines
}

/** The four-state label, with the follow-up window named while it is open. */
export function displayLabel(state: Conversation): string {
  if (state.followUp && state.displayState === "listening") return "Hört zu (Rückfrage)"
  return CONVERSATION_LABELS[state.displayState]
}
