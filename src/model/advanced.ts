import { parse, stringify } from "smol-toml"
import { FEEDBACK_CLASSES, PHRASE_KEYS } from "./announcements"

/**
 * Advanced Zuruf settings (vschroeter/Zuruf#624): a free-form overlay in the shape of
 * Zuruf's `ProjectOverlay`. The server serves the allowed part of Zuruf's JSON Schema;
 * this module turns its nodes into form fields, edits the overlay by path, and reads and
 * writes it as TOML. The server enforces what may be set; nothing here decides that.
 */

export type JsonSchema = {
  type?: string | string[]
  title?: string
  description?: string
  enum?: unknown[]
  default?: unknown
  anyOf?: JsonSchema[]
  properties?: Record<string, JsonSchema>
  additionalProperties?: boolean | JsonSchema
  patternProperties?: Record<string, JsonSchema>
  items?: JsonSchema
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  [key: string]: unknown
}

export type Settings = Record<string, unknown>
export type Path = string[]

export interface Finding {
  severity: "error" | "warning" | "note"
  message: string
  path: string | null
}

export interface AdvancedView {
  revision: number
  settings: Settings
  schema: JsonSchema
  base: Settings
  /** `null` when stored settings no longer compose (e.g. after a Zuruf update). */
  effective: Settings | null
}

export interface AdvancedCheck {
  findings: Finding[]
  ok: boolean
  effective: Settings | null
}

export type FieldKind = "object" | "enum" | "string" | "number" | "integer" | "boolean" | "string-list" | "map" | "raw"

export interface FieldShape {
  kind: FieldKind
  /** The node without its `null` alternative. */
  schema: JsonSchema
  nullable: boolean
}

/** How the form shows a schema node; `raw` is left to the TOML editor. */
export function fieldShape(node: JsonSchema): FieldShape {
  let schema = node
  let nullable = false
  if (Array.isArray(node.anyOf)) {
    const options = node.anyOf.filter((option) => option.type !== "null")
    nullable = options.length < node.anyOf.length
    if (options.length !== 1) return { kind: "raw", schema: node, nullable }
    schema = { ...options[0], title: node.title ?? options[0]!.title, description: node.description ?? options[0]!.description, default: node.default }
  }
  const type = Array.isArray(schema.type) ? undefined : schema.type
  if (Array.isArray(schema.enum) && schema.enum.every((value) => typeof value === "string")) return { kind: "enum", schema, nullable }
  if (type === "object" || schema.properties) {
    if (schema.properties && Object.keys(schema.properties).length) return { kind: "object", schema, nullable }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") return { kind: "map", schema, nullable }
    return { kind: "raw", schema, nullable }
  }
  if (type === "string") return { kind: "string", schema, nullable }
  if (type === "number") return { kind: "number", schema, nullable }
  if (type === "integer") return { kind: "integer", schema, nullable }
  if (type === "boolean") return { kind: "boolean", schema, nullable }
  if (type === "array" && schema.items?.type === "string") return { kind: "string-list", schema, nullable }
  return { kind: "raw", schema, nullable }
}

/** German names of the tables; settings keep the schema's (English) titles. */
const TABLE_TITLES: Record<string, string> = {
  answer: "Antwort",
  phrases: "Sätze",
  session: "Gespräch",
  services: "Dienste",
  stt: "Spracherkennung",
  llm: "Sprachmodell",
  options: "Optionen des Anbieters",
  holding_phrases: "Haltephrasen",
}

/** A readable label: a table's German name, the setting's title, else the key. */
export function fieldTitle(key: string, schema: JsonSchema): string {
  const table = fieldShape(schema).kind === "object" || fieldShape(schema).kind === "map"
  if (table && TABLE_TITLES[key]) return TABLE_TITLES[key]
  const title = typeof schema.title === "string" ? schema.title : ""
  // A table's title is its class name ("SessionSettings"); the key reads better.
  if (!title || /^[A-Z][A-Za-z]+(Settings|Selector)$/.test(title)) return key
  return title
}

export function getAt(value: unknown, path: Path): unknown {
  let current = value
  for (const key of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

function isTable(value: unknown): value is Settings {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** A copy of `settings` with `value` at `path`; `undefined` removes it and empty tables above it. */
export function setAt(settings: Settings, path: Path, value: unknown): Settings {
  if (!path.length) return isTable(value) ? value : {}
  const [key, ...rest] = path as [string, ...string[]]
  const result: Settings = { ...settings }
  if (!rest.length) {
    if (value === undefined) delete result[key]
    else result[key] = value
    return result
  }
  const inner = setAt(isTable(settings[key]) ? settings[key] as Settings : {}, rest, value)
  if (Object.keys(inner).length) result[key] = inner
  else delete result[key]
  return result
}

/** Every set value with its dotted path; lists and maps count as one value. */
export function leaves(settings: unknown, prefix: Path = []): { path: string; value: unknown }[] {
  if (!isTable(settings)) return prefix.length ? [{ path: prefix.join("."), value: settings }] : []
  return Object.entries(settings).flatMap(([key, value]) => isTable(value) && Object.keys(value).length ? leaves(value, [...prefix, key]) : [{ path: [...prefix, key].join("."), value }])
}

export function settingCount(settings: Settings): number {
  return leaves(settings).length
}

function shown(value: unknown): string {
  if (value === undefined) return "Standard"
  return typeof value === "string" ? value : JSON.stringify(value)
}

/** One line per value that differs between two overlays, for the apply bar. */
export function changedSettings(before: Settings, after: Settings): string[] {
  const a = new Map(leaves(before).map((item) => [item.path, item.value]))
  const b = new Map(leaves(after).map((item) => [item.path, item.value]))
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort()
  return paths.filter((path) => JSON.stringify(a.get(path)) !== JSON.stringify(b.get(path))).map((path) => `${path}: ${shown(a.get(path))} → ${shown(b.get(path))}`)
}

export function toToml(settings: Settings): string {
  return Object.keys(settings).length ? stringify(settings) : ""
}

export type TomlResult = { ok: true; value: Settings } | { ok: false; error: string }

export function parseToml(text: string): TomlResult {
  try {
    return { ok: true, value: JSON.parse(JSON.stringify(parse(text))) as Settings }
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error)
    return { ok: false, error: `TOML ist ungültig: ${message}` }
  }
}

/** The value a text input stands for: empty is unset, a number field needs a number. */
export function parseNumber(text: string, integer: boolean): { value: number | undefined; error: string | null } {
  const trimmed = text.trim()
  if (!trimmed) return { value: undefined, error: null }
  const value = Number(trimmed.replace(",", "."))
  if (!Number.isFinite(value)) return { value: undefined, error: "Bitte eine Zahl eingeben." }
  if (integer && !Number.isInteger(value)) return { value: undefined, error: "Bitte eine ganze Zahl eingeben." }
  return { value, error: null }
}

/** One entry per non-empty line; no lines is unset. */
export function parseLines(text: string): string[] | undefined {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean)
  return lines.length ? lines : undefined
}

/** A base value as a placeholder or a `Standard (…)` option. */
export function baseLabel(value: unknown): string {
  if (value === undefined || value === null) return "nicht gesetzt"
  if (typeof value === "boolean") return value ? "an" : "aus"
  if (Array.isArray(value)) return value.join(", ")
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

const GLADIA_OPTIONS = ["region", "endpointing_seconds", "max_utterance_seconds", "audio_enhancer"] as const

/** Curated fields and where the advanced overlay sets them. */
const CURATED_PATHS: Record<string, Path> = {
  llm_model: ["services", "llm", "model"],
  temperature: ["services", "llm", "temperature"],
  max_tokens: ["services", "llm", "max_tokens"],
  stt_vocabulary: ["services", "stt", "vocabulary"],
  listen_seconds: ["session", "listen_seconds"],
  follow_up_delay_seconds: ["session", "follow_up_delay_seconds"],
  history_reset_seconds: ["session", "history_reset_seconds"],
  response_timeout_seconds: ["session", "response_timeout_seconds"],
  ...Object.fromEntries(GLADIA_OPTIONS.map((key) => [key, ["services", "stt", "options", key]])),
  // vschroeter/Zuruf#632; Erweitert cannot set session.commands, so voice commands never overlap.
  reasoning_effort: ["services", "llm", "reasoning_effort"],
  prompt_warmup: ["answer", "prompt_warmup"],
  history_turns: ["answer", "history_turns"],
  answer_timeout_seconds: ["answer", "timeout_seconds"],
  follow_up: ["session", "follow_up"],
  holding_phrases_enabled: ["session", "holding_phrases"],
  holding_late_seconds: ["session", "holding_phrases", "late_seconds"],
  feedback_cooldown_seconds: ["session", "feedback", "cooldown_seconds"],
  ...Object.fromEntries(FEEDBACK_CLASSES.map(({ key }) => [`feedback.${key}`, ["session", "feedback", key]])),
  ...Object.fromEntries(PHRASE_KEYS.map((key) => [`phrases.${key}`, ["phrases", "de", key]])),
}

/**
 * The curated fields the advanced settings override, with the reason: the path that
 * sets them, or another provider that leaves the curated Gladia or OpenAI block out.
 */
export function overriddenFields(settings: Settings | null | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!settings) return result
  for (const [field, path] of Object.entries(CURATED_PATHS)) {
    if (getAt(settings, path) !== undefined) result[field] = path.join(".")
  }
  const stt = getAt(settings, ["services", "stt", "provider"])
  if (typeof stt === "string" && stt !== "gladia") {
    for (const key of GLADIA_OPTIONS) result[key] = `services.stt.provider = ${stt}`
  }
  const llm = getAt(settings, ["services", "llm", "provider"])
  if (typeof llm === "string" && llm !== "openai") {
    for (const key of ["llm_model", "temperature", "max_tokens", "reasoning_effort"]) result[key] = `services.llm.provider = ${llm}`
  }
  return result
}
