import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PlaybackReporter, type RealtimeEvent } from "./browser-test"
import { chunkText, pickVoice, SpeechSynthesisSpeaker, utteranceRate, utteranceVolume, VOICE_MESSAGES } from "./browser-speech"

const voice = (name: string, lang: string, localService = true, isDefault = false) => ({ name, lang, localService, default: isDefault, voiceURI: name }) as SpeechSynthesisVoice

class FakeUtterance {
  lang = ""
  voice: SpeechSynthesisVoice | null = null
  rate = 1
  volume = 1
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  constructor(public text: string) {}
}

/** A speechSynthesis whose events the test fires; cancel() fires `error` on the running one as Chrome does. */
class FakeSynth {
  voices: SpeechSynthesisVoice[] = []
  spoken: FakeUtterance[] = []
  cancels = 0
  throwOnSpeak = false
  private listeners = new Set<() => void>()
  getVoices() { return this.voices }
  addEventListener(_type: string, listener: () => void) { this.listeners.add(listener) }
  removeEventListener(_type: string, listener: () => void) { this.listeners.delete(listener) }
  loadVoices(voices: SpeechSynthesisVoice[]) { this.voices = voices; for (const listener of [...this.listeners]) listener() }
  speak(utterance: FakeUtterance) {
    if (this.throwOnSpeak) throw new Error("boom")
    this.spoken.push(utterance)
  }
  cancel() {
    this.cancels += 1
    this.spoken.at(-1)?.onerror?.({ error: "interrupted" })
  }
  get last() { return this.spoken.at(-1)! }
}

function setup(options: ConstructorParameters<typeof SpeechSynthesisSpeaker>[1] = {}) {
  const synth = new FakeSynth()
  synth.voices = [voice("Anna", "de-DE"), voice("Sam", "en-US")]
  const notices: string[] = []
  const speaker = new SpeechSynthesisSpeaker({ synth: synth as unknown as SpeechSynthesis, utterance: text => new FakeUtterance(text) as unknown as SpeechSynthesisUtterance }, { notice: text => notices.push(text), ...options })
  const events: string[] = []
  const callbacks = { onEnd: () => events.push("end"), onError: (error: string) => events.push(`error:${error}`) }
  const sentence = (text: string, language = "de") => ({ text, language, kind: "answer" })
  return { synth, speaker, notices, events, callbacks, sentence }
}

describe("voice and settings", () => {
  it("prefers the exact region, then the language, local voices and the default", () => {
    const voices = [voice("A", "de-AT"), voice("B", "de-DE", false), voice("C", "de-DE", true), voice("D", "en-US", true, true)]
    expect(pickVoice(voices, "de")?.name).toBe("C")
    expect(pickVoice([voice("A", "de-AT"), voice("D", "en-US")], "de")?.name).toBe("A")
    expect(pickVoice([voice("J", "ja-JP")], "de")).toBeUndefined()
    expect(pickVoice([voice("U", "en_US")], "en")?.name).toBe("U")
  })

  it("maps speech speed 50 to 400 percent to the rate and volume percent to 0..1", () => {
    expect([50, 100, 135, 400, 10, 900].map(utteranceRate)).toEqual([0.5, 1, 1.35, 4, 0.5, 4])
    expect(utteranceRate(undefined)).toBe(1)
    expect([0, 60, 100, 250].map(utteranceVolume)).toEqual([0, 0.6, 1, 1])
    expect(utteranceVolume(undefined)).toBe(1)
  })

  it("cuts long text at sentence ends, clauses and words without losing a word", () => {
    const text = "Der NAO ist ein humanoider Roboter. Er hört zu, versteht die Frage und spricht seine Antwort Satz für Satz, ohne dass jemand eingreifen muss."
    const chunks = chunkText(text, 60)
    expect(chunks.every(chunk => chunk.length <= 60)).toBe(true)
    expect(chunks.join(" ")).toBe(text)
    expect(chunks[0]).toBe("Der NAO ist ein humanoider Roboter.")
    expect(chunkText("kurz")).toEqual(["kurz"])
    expect(chunkText("x".repeat(25), 10).join("")).toBe("x".repeat(25))
  })
})

describe("SpeechSynthesisSpeaker", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("speaks the German voice with the applied rate and volume and reports one end", async () => {
    const t = setup({ settings: () => ({ volume: 40, speed: 150 }) })
    t.speaker.speak(t.sentence("Guten Tag."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.synth.last.text).toBe("Guten Tag.")
    expect(t.synth.last.voice?.name).toBe("Anna")
    expect([t.synth.last.lang, t.synth.last.rate, t.synth.last.volume]).toEqual(["de-DE", 1.5, 0.4])
    t.synth.last.onstart?.()
    t.synth.last.onend?.()
    t.synth.last.onend?.() // repeated
    expect(t.events).toEqual(["end"])
    expect(t.notices).toEqual([])
  })

  it("waits for voices that load late", async () => {
    const t = setup()
    t.synth.voices = []
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(500)
    expect(t.synth.spoken).toHaveLength(0)
    t.synth.loadVoices([voice("Anna", "de-DE")])
    await vi.advanceTimersByTimeAsync(0)
    expect(t.synth.last.voice?.name).toBe("Anna")
  })

  it("reports no voice at all as an error and says so once", async () => {
    const t = setup()
    t.synth.voices = []
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.events).toEqual(["error:no-voice"])
    t.speaker.speak(t.sentence("Nochmal."), t.callbacks)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.events).toEqual(["error:no-voice", "error:no-voice"])
    expect(t.notices).toEqual([VOICE_MESSAGES.none])
  })

  it("falls back to the default voice with the language set when none matches", async () => {
    const t = setup()
    t.synth.voices = [voice("Yuki", "ja-JP")]
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.synth.last.voice).toBeNull()
    expect(t.synth.last.lang).toBe("de-DE")
    expect(t.notices).toEqual([VOICE_MESSAGES.language("de")])
    t.synth.last.onend?.()
    expect(t.events).toEqual(["end"])
  })

  it("speaks a long text in chunks, one after the other, and ends after the last", async () => {
    const t = setup({ chunkLimit: 40 })
    t.speaker.speak(t.sentence("Das ist der erste Satz. Das ist der zweite Satz. Und der dritte noch."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.synth.spoken).toHaveLength(1)
    t.synth.last.onend?.()
    expect(t.events).toEqual([])
    expect(t.synth.spoken).toHaveLength(2)
    t.synth.last.onend?.()
    t.synth.last.onend?.()
    expect(t.events).toEqual(["end"])
    expect(t.synth.spoken.map(utterance => utterance.text).join(" ")).toBe("Das ist der erste Satz. Das ist der zweite Satz. Und der dritte noch.")
  })

  it("keeps the running utterance referenced and releases it at the end", async () => {
    const t = setup()
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect((t.speaker as unknown as { live: Set<unknown> }).live.has(t.synth.last)).toBe(true)
    t.synth.last.onend?.()
    expect((t.speaker as unknown as { live: Set<unknown> }).live.size).toBe(0)
  })

  it("a synthesis error is reported once; a throwing speak too", async () => {
    const t = setup()
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    t.synth.last.onerror?.({ error: "synthesis-failed" })
    t.synth.last.onerror?.({ error: "synthesis-failed" })
    expect(t.events).toEqual(["error:synthesis-failed"])
    t.synth.throwOnSpeak = true
    t.speaker.speak(t.sentence("Nochmal."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.events).toEqual(["error:synthesis-failed", "error:synthesis-failed"])
  })

  it("cancel makes the interrupted/end events of the cancelled utterance inert", async () => {
    const t = setup()
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    const first = t.synth.last
    t.speaker.cancel() // the fake fires `error: interrupted` on it, as Chrome does
    first.onend?.()
    first.onerror?.({ error: "canceled" })
    expect(t.events).toEqual([])
    expect(t.synth.cancels).toBe(1)
    t.speaker.speak(t.sentence("Neu."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    first.onend?.() // late end of the first utterance does not finish the second
    expect(t.events).toEqual([])
    t.synth.last.onend?.()
    expect(t.events).toEqual(["end"])
  })

  it("cancel during the voice wait speaks nothing", async () => {
    const t = setup()
    t.synth.voices = []
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    t.speaker.cancel()
    t.synth.loadVoices([voice("Anna", "de-DE")])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.synth.spoken).toHaveLength(0)
    expect(t.events).toEqual([])
  })

  it("an engine that never starts or never ends is ended by the watchdog", async () => {
    const t = setup({ startTimeoutMs: 1_000 })
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(t.events).toEqual(["error:not-started"])
    expect(t.notices).toEqual([VOICE_MESSAGES.failed])
    expect(t.synth.cancels).toBe(1)
    t.speaker.speak(t.sentence("Hallo."), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    t.synth.last.onstart?.()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.events).toEqual(["error:not-started", "error:not-ended"])
  })

  it("an empty spoken text ends at once", async () => {
    const t = setup()
    t.speaker.speak(t.sentence("  "), t.callbacks)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.events).toEqual(["end"])
    expect(t.synth.spoken).toHaveLength(0)
  })
})

describe("with the playback reporter", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function reporter() {
    const t = setup()
    const sent: Record<string, unknown>[] = []
    const muted: boolean[] = []
    const playback = new PlaybackReporter(t.speaker, event => sent.push(event as Record<string, unknown>), value => muted.push(value))
    const delta = (item: string, text: string): RealtimeEvent => ({ type: "response.output_text.delta", item_id: item, delta: text, zuruf: { spoken_text: text, language: "de", kind: "answer" } })
    const done = (item: string, status = "completed") => ({ status, output: [{ type: "message", id: item }] })
    const played = () => sent.filter(event => event.type === "zuruf.output_text.played").map(event => event.done ? "done" : event.sentences)
    return { ...t, playback, delta, done, played, muted }
  }

  it("playback before response.done, then response.done", async () => {
    const r = reporter()
    r.playback.sentence(r.delta("a1", "Eins."))
    await vi.advanceTimersByTimeAsync(0)
    r.synth.last.onend?.()
    expect(r.played()).toEqual([1])
    r.playback.responseDone(r.done("a1"))
    expect(r.played()).toEqual([1, "done"])
    expect(r.muted.at(-1)).toBe(false)
  })

  it("an interruption cuts the speech; its late events and the next item are not confused", async () => {
    const r = reporter()
    r.playback.sentence(r.delta("a1", "Eins."))
    await vi.advanceTimersByTimeAsync(0)
    const first = r.synth.last
    r.playback.stop("a1")
    first.onend?.()
    r.playback.sentence(r.delta("a2", "Zwei."))
    await vi.advanceTimersByTimeAsync(0)
    first.onend?.()
    expect(r.played()).toEqual([])
    r.synth.last.onend?.()
    r.playback.responseDone(r.done("a2"))
    expect(r.played()).toEqual([1, "done"])
    expect(r.synth.spoken.map(utterance => utterance.text)).toEqual(["Eins.", "Zwei."])
  })

  it("a missing voice counts as played and cannot leave the test speaking", async () => {
    const r = reporter()
    r.synth.voices = []
    r.playback.sentence(r.delta("a1", "Eins."))
    await vi.advanceTimersByTimeAsync(2_000)
    r.playback.responseDone(r.done("a1"))
    expect(r.played()).toEqual([1, "done"])
    expect(r.playback.speaking).toBe(false)
    expect(r.muted.at(-1)).toBe(false)
  })

  it("dispose (stop, navigation, test end) cancels the synthesis and ignores late events", async () => {
    const r = reporter()
    r.playback.sentence(r.delta("a1", "Eins."))
    await vi.advanceTimersByTimeAsync(0)
    const utterance = r.synth.last
    r.playback.dispose()
    utterance.onend?.()
    expect(r.synth.cancels).toBe(1)
    expect(r.played()).toEqual([])
  })
})
