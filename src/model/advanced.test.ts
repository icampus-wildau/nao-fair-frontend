import { describe, expect, it } from "vitest"
import {
  baseLabel,
  changedSettings,
  fieldShape,
  fieldTitle,
  getAt,
  overriddenFields,
  parseLines,
  parseNumber,
  parseToml,
  setAt,
  settingCount,
  toToml,
  type JsonSchema,
} from "./advanced"

describe("schema fields", () => {
  it("maps Zuruf's schema nodes to form fields", () => {
    expect(fieldShape({ type: "number", minimum: 0 }).kind).toBe("number")
    expect(fieldShape({ type: "integer" }).kind).toBe("integer")
    expect(fieldShape({ type: "boolean" }).kind).toBe("boolean")
    expect(fieldShape({ type: "string" }).kind).toBe("string")
    expect(fieldShape({ type: "string", enum: ["off", "on_activation"] }).kind).toBe("enum")
    expect(fieldShape({ type: "array", items: { type: "string" } }).kind).toBe("string-list")
    expect(fieldShape({ type: "object", additionalProperties: {} }).kind).toBe("map")
    expect(fieldShape({ type: "object", properties: { mode: { type: "string" } } }).kind).toBe("object")
    expect(fieldShape({ type: "array", items: { type: "object" } }).kind).toBe("raw")
  })

  it("reads a nullable node as its type and keeps title and description", () => {
    const node: JsonSchema = {
      anyOf: [{ items: { type: "string" }, type: "array" }, { type: "null" }],
      title: "Holding Phrases",
      description: "Generic holding phrases.",
      default: null,
    }
    const shape = fieldShape(node)
    expect(shape).toMatchObject({ kind: "string-list", nullable: true })
    expect(shape.schema.title).toBe("Holding Phrases")
    expect(shape.schema.description).toBe("Generic holding phrases.")
    expect(fieldShape({ anyOf: [{ enum: ["none", "low"], type: "string" }, { type: "null" }] }).kind).toBe("enum")
    expect(fieldShape({ anyOf: [{ type: "string" }, { type: "integer" }] }).kind).toBe("raw")
  })

  it("names tables in German and settings by their title", () => {
    expect(fieldTitle("session", { type: "object", title: "SessionSettings", properties: { a: {} } })).toBe("Gespräch")
    expect(fieldTitle("wakeword", { type: "object", title: "WakewordSettings", properties: { a: {} } })).toBe("wakeword")
    expect(fieldTitle("listen_seconds", { type: "number", title: "Listen Seconds" })).toBe("Listen Seconds")
    expect(fieldTitle("x", { type: "number" })).toBe("x")
  })
})

describe("overlay edits", () => {
  it("sets a value by path and removes empty tables when unset", () => {
    const one = setAt({}, ["phrases", "de", "holding_phrases"], ["Moment."])
    expect(one).toEqual({ phrases: { de: { holding_phrases: ["Moment."] } } })
    const two = setAt(one, ["session", "listen_seconds"], 6)
    expect(getAt(two, ["session", "listen_seconds"])).toBe(6)
    expect(setAt(two, ["phrases", "de", "holding_phrases"], undefined)).toEqual({ session: { listen_seconds: 6 } })
    expect(one).toEqual({ phrases: { de: { holding_phrases: ["Moment."] } } })
  })

  it("lists changes per value for the apply bar", () => {
    const before = { services: { llm: { model: "a" } } }
    const after = { services: { llm: { model: "b" } }, answer: { history_turns: 10 } }
    expect(changedSettings(before, after)).toEqual(["answer.history_turns: Standard → 10", "services.llm.model: a → b"])
    expect(settingCount(after)).toBe(2)
  })

  it("parses inputs: empty is unset, numbers must be numbers", () => {
    expect(parseNumber("", false)).toEqual({ value: undefined, error: null })
    expect(parseNumber("0,5", false)).toEqual({ value: 0.5, error: null })
    expect(parseNumber("1.5", true).error).toContain("ganze Zahl")
    expect(parseNumber("abc", false).error).toContain("Zahl")
    expect(parseLines(" Moment. \n\nEinen Moment.\n")).toEqual(["Moment.", "Einen Moment."])
    expect(parseLines("  \n")).toBeUndefined()
    expect(baseLabel(true)).toBe("an")
    expect(baseLabel(["a", "b"])).toBe("a, b")
    expect(baseLabel(null)).toBe("nicht gesetzt")
  })
})

describe("TOML", () => {
  it("round-trips the overlay", () => {
    const settings = { phrases: { de: { holding_phrases: ["Moment, bitte."] } }, services: { llm: { model: "gpt-x", temperature: 0.3 } } }
    const text = toToml(settings)
    expect(text).toContain("[phrases.de]")
    expect(parseToml(text)).toEqual({ ok: true, value: settings })
    expect(toToml({})).toBe("")
    expect(parseToml("")).toEqual({ ok: true, value: {} })
  })

  it("reports invalid TOML without changing anything", () => {
    const result = parseToml("[session\nlisten_seconds = ")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/^TOML ist ungültig/)
  })
})

describe("overrides of curated fields", () => {
  it("names the field and the path that overrides it", () => {
    expect(overriddenFields({ services: { llm: { model: "gpt-x" } }, session: { listen_seconds: 6 } })).toEqual({
      llm_model: "services.llm.model",
      listen_seconds: "session.listen_seconds",
    })
    expect(overriddenFields({})).toEqual({})
    expect(overriddenFields(null)).toEqual({})
  })

  it("treats another provider as overriding the curated block", () => {
    const stt = overriddenFields({ services: { stt: { provider: "openai" } } })
    expect(stt.region).toBe("services.stt.provider = openai")
    expect(stt.audio_enhancer).toBe("services.stt.provider = openai")
    expect(stt.stt_vocabulary).toBeUndefined()
    expect(overriddenFields({ services: { stt: { provider: "gladia" } } })).toEqual({})
    expect(overriddenFields({ services: { llm: { provider: "anthropic" } } }).llm_model).toBe("services.llm.provider = anthropic")
  })
})
