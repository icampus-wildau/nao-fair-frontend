/**
 * Latency and announcement settings of the curated screens (vschroeter/Zuruf#632):
 * the tables the views render and the pure helpers that edit the German phrases.
 * Empty means Zuruf's default; the server's `/api/config/zuruf-defaults` names it.
 */

export type ReasoningEffort = "none" | "low" | "medium" | "high"
export type VoiceCommand = "repeat" | "start_over"
export type PhraseValue = string | string[]
export type Phrases = Record<string, PhraseValue>

/** Zuruf's values for the empty fields: its defaults and built-in German phrases. */
export interface ZurufDefaults {
  history_turns: number
  answer_timeout_seconds: number
  holding_late_seconds: number
  feedback_cooldown_seconds: number
  feedback: Record<string, boolean>
  phrases: Phrases
}

export const REASONING_EFFORTS: { id: ReasoningEffort; label: string }[] = [
  { id: "none", label: "Kein Nachdenken (none)" },
  { id: "low", label: "Wenig (low)" },
  { id: "medium", label: "Mittel (medium)" },
  { id: "high", label: "Viel (high)" },
]

/**
 * Spoken feedback by error class: Zuruf's `session.feedback.<key>` switch and its
 * German text `phrases.de.<key>`. A new class (e.g. `no_speech`, Zuruf #631) is one more
 * entry here and in the server's `catalog.FEEDBACK_CLASSES`.
 */
export const FEEDBACK_CLASSES: { key: string; label: string; help: string }[] = [
  {
    key: "timeout",
    label: "Zeitüberschreitung",
    help: "Niemand hat gesprochen, die Eingabe war zu lang oder die Antwort hat zu lange gedauert. Dieser Text gilt derzeit auch, wenn nach dem Aktivieren niemand spricht.",
  },
  { key: "not_understood", label: "Nicht verstanden", help: "Der Gesprächsschritt ist auf dem Weg zur Antwort gescheitert, z. B. durch einen Fehler in der Verarbeitung." },
  { key: "listen_failed", label: "Zuhören nicht möglich", help: "Spracherkennung oder Mikrofon sind ausgefallen." },
  { key: "service_unavailable", label: "Antwortdienst nicht erreichbar", help: "Der Antwortdienst lehnt den Schlüssel ab, ist ausgelastet oder kennt das Modell nicht." },
  { key: "connection_lost", label: "Verbindung verloren", help: "Spracherkennung oder Antwortdienst haben die Verbindung verloren, oder das Mikrofon des Geräts fehlt." },
]

/** The `phrases.de` keys the robot screen edits; lists take one entry per line. */
export const LIST_PHRASES = ["holding_phrases", "stop", "repeat", "start_over"]
export const PHRASE_KEYS = [...LIST_PHRASES, ...FEEDBACK_CLASSES.map(({ key }) => key)]

/** Voice commands besides `stop`, which is always on, with the phrase list each listens for. */
export const VOICE_COMMANDS: { key: VoiceCommand | "stop"; label: string; help: string }[] = [
  { key: "stop", label: "Stopp", help: "Beendet Zuhören oder Antwort und vergisst das Gespräch. Immer aktiv. {name} steht für den Namen des Roboters." },
  { key: "repeat", label: "Wiederholen", help: "Spricht die letzte Antwort noch einmal. Jeder Satz ist eine ganze Äußerung." },
  { key: "start_over", label: "Von vorne", help: "Stoppt und vergisst das Gespräch. Jeder Satz ist eine ganze Äußerung." },
]

/** A phrase as the text of its input: a list one entry per line. */
export function phraseText(value: PhraseValue | undefined): string {
  if (value === undefined) return ""
  return Array.isArray(value) ? value.join("\n") : value
}

/**
 * `phrases` with `key` set from an input's `text`; a list takes one entry per line.
 * An empty text removes the key: the field shows Zuruf's phrase again.
 */
export function withPhrase(phrases: Phrases, key: string, text: string, list: boolean): Phrases {
  const next = { ...phrases }
  if (list) {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean)
    if (lines.length) next[key] = lines
    else delete next[key]
  } else if (text.trim()) {
    next[key] = text
  } else {
    delete next[key]
  }
  return next
}

/** Whether the spoken feedback of `key` is on: an unset switch is Zuruf's default. */
export function feedbackOn(feedback: Record<string, boolean>, key: string, defaults: ZurufDefaults | null): boolean {
  return feedback[key] ?? defaults?.feedback[key] ?? true
}

/** `feedback` with `key` switched; a value equal to Zuruf's default is left unset. */
export function withFeedback(feedback: Record<string, boolean>, key: string, on: boolean, defaults: ZurufDefaults | null): Record<string, boolean> {
  const next = { ...feedback }
  if (on === (defaults?.feedback[key] ?? true)) delete next[key]
  else next[key] = on
  return next
}

/** `voice_commands` with `command` switched on or off, in a fixed order. */
export function withVoiceCommand(commands: VoiceCommand[], command: VoiceCommand, on: boolean): VoiceCommand[] {
  const set = new Set(commands)
  if (on) set.add(command)
  else set.delete(command)
  return (["repeat", "start_over"] as const).filter((item) => set.has(item))
}

/** The value of an optional number input: empty is `null` (Zuruf's default). */
export function optionalNumber(text: string): number | null {
  const trimmed = text.trim().replace(",", ".")
  if (!trimmed) return null
  return Number(trimmed)
}

export function asZurufDefaults(body: unknown): ZurufDefaults | null {
  if (!body || typeof body !== "object") return null
  const record = body as Partial<ZurufDefaults>
  if (typeof record.history_turns !== "number" || !record.phrases || typeof record.phrases !== "object") return null
  return {
    history_turns: record.history_turns,
    answer_timeout_seconds: Number(record.answer_timeout_seconds),
    holding_late_seconds: Number(record.holding_late_seconds),
    feedback_cooldown_seconds: Number(record.feedback_cooldown_seconds),
    feedback: record.feedback && typeof record.feedback === "object" ? record.feedback : {},
    phrases: record.phrases,
  }
}
