import { describe, expect, it } from "vitest"
import { overriddenFields } from "./advanced"
import {
  asZurufDefaults,
  FEEDBACK_CLASSES,
  feedbackOn,
  optionalNumber,
  PHRASE_KEYS,
  phraseText,
  withFeedback,
  withPhrase,
  withVoiceCommand,
  type ZurufDefaults,
} from "./announcements"

const DEFAULTS: ZurufDefaults = {
  history_turns: 40,
  answer_timeout_seconds: 30,
  holding_late_seconds: 0.7,
  feedback_cooldown_seconds: 10,
  feedback: { timeout: true, not_understood: true },
  phrases: { timeout: "Das hat leider zu lange gedauert.", holding_phrases: ["Moment."] },
}

describe("phrases", () => {
  it("shows a list one entry per line and a text as it is", () => {
    expect(phraseText(["Moment.", "Einen Moment."])).toBe("Moment.\nEinen Moment.")
    expect(phraseText("Zu lange.")).toBe("Zu lange.")
    expect(phraseText(undefined)).toBe("")
  })

  it("stores lines without blanks and unsets an empty field", () => {
    expect(withPhrase({}, "holding_phrases", " Moment. \n\nGleich. ", true)).toEqual({ holding_phrases: ["Moment.", "Gleich."] })
    expect(withPhrase({ holding_phrases: ["x"], timeout: "y" }, "holding_phrases", "\n ", true)).toEqual({ timeout: "y" })
    expect(withPhrase({}, "timeout", "Ich habe nichts gehört.", false)).toEqual({ timeout: "Ich habe nichts gehört." })
    expect(withPhrase({ timeout: "y" }, "timeout", "  ", false)).toEqual({})
  })

  it("names every feedback class's text as a phrase key", () => {
    for (const item of FEEDBACK_CLASSES) expect(PHRASE_KEYS).toContain(item.key)
    expect(PHRASE_KEYS).toEqual(expect.arrayContaining(["holding_phrases", "stop", "repeat", "start_over"]))
    expect(FEEDBACK_CLASSES.find((item) => item.key === "no_speech")?.help).toContain("niemand gesprochen")
  })
})

describe("switches", () => {
  it("reads an unset feedback switch as Zuruf's default and leaves the default unset", () => {
    expect(feedbackOn({}, "timeout", DEFAULTS)).toBe(true)
    expect(feedbackOn({ timeout: false }, "timeout", DEFAULTS)).toBe(false)
    expect(withFeedback({}, "timeout", false, DEFAULTS)).toEqual({ timeout: false })
    expect(withFeedback({ timeout: false }, "timeout", true, DEFAULTS)).toEqual({})
  })

  it("keeps voice commands unique and in order", () => {
    expect(withVoiceCommand([], "start_over", true)).toEqual(["start_over"])
    expect(withVoiceCommand(["start_over"], "repeat", true)).toEqual(["repeat", "start_over"])
    expect(withVoiceCommand(["repeat", "start_over"], "repeat", false)).toEqual(["start_over"])
  })

  it("reads an empty number as unset", () => {
    expect(optionalNumber("")).toBeNull()
    expect(optionalNumber("1,5")).toBe(1.5)
    expect(optionalNumber("abc")).toBeNaN()
  })
})

describe("defaults and overrides", () => {
  it("accepts the server's defaults and refuses anything else", () => {
    expect(asZurufDefaults(DEFAULTS)).toEqual(DEFAULTS)
    expect(asZurufDefaults({})).toBeNull()
    expect(asZurufDefaults(null)).toBeNull()
  })

  it("names the new curated fields the advanced settings override", () => {
    const found = overriddenFields({
      services: { llm: { reasoning_effort: "high" } },
      answer: { prompt_warmup: "on_activation", history_turns: 4, timeout_seconds: 9 },
      session: { follow_up: false, holding_phrases: { late_seconds: 1 }, feedback: { timeout: false } },
      phrases: { de: { timeout: "x", holding_phrases: ["y"] } },
    })
    expect(found).toMatchObject({
      reasoning_effort: "services.llm.reasoning_effort",
      prompt_warmup: "answer.prompt_warmup",
      history_turns: "answer.history_turns",
      answer_timeout_seconds: "answer.timeout_seconds",
      follow_up: "session.follow_up",
      holding_phrases_enabled: "session.holding_phrases",
      holding_late_seconds: "session.holding_phrases.late_seconds",
      "feedback.timeout": "session.feedback.timeout",
      "phrases.timeout": "phrases.de.timeout",
      "phrases.holding_phrases": "phrases.de.holding_phrases",
    })
    expect(found["feedback.not_understood"]).toBeUndefined()
    expect(overriddenFields({ services: { llm: { provider: "anthropic" } } }).reasoning_effort).toBe("services.llm.provider = anthropic")
  })
})
