// Browser speech output of the browser microphone test (vschroeter/Zuruf#498): the
// Speaker that plays Zuruf's answer sentences with window.speechSynthesis. Only the
// spoken copy is used (`spoken_text` where Zuruf sent one); display text stays elsewhere.
// Chrome's known quirks are handled here so that PlaybackReporter's rules stay simple:
//  - utterances are referenced until they end (they are garbage collected mid-speech),
//  - a long text is cut into short chunks (Chrome stops a long utterance after about 15 s),
//  - cancel() fires `error`/`end` on the cancelled utterance: tokens make those events inert,
//  - voices load asynchronously: speaking waits for them (bounded),
//  - an engine that never starts or never ends (no speech-dispatcher) ends by a watchdog
//    as an error, so the test cannot stay in "speaking".
import type { Sentence, Speaker } from "./browser-test"

/** What the applied robot settings say; both in percent as the robot's settings use them. */
export interface SpeechSettings { volume?: number; speed?: number }

export interface SpeechOptions {
  settings?: () => SpeechSettings
  /** Reports a visible problem (no voice, wrong language voice); not an error of the test. */
  notice?: (text: string) => void
  voicesTimeoutMs?: number
  startTimeoutMs?: number
  chunkLimit?: number
}

export const VOICE_MESSAGES = {
  none: "Der Browser hat keine Sprachausgabe-Stimme. Antworten werden angezeigt, aber nicht gesprochen.",
  language: (language: string) => `Der Browser hat keine Stimme für „${language}“; die Standardstimme spricht.`,
  failed: "Die Sprachausgabe des Browsers ist ausgefallen. Antworten werden angezeigt, aber nicht gesprochen.",
} as const

/** NAO's speech speed (50 to 400 %) as the utterance's rate; volume (0 to 100 %) as its volume. */
export function utteranceRate(speed: number | undefined): number {
  return typeof speed === "number" && Number.isFinite(speed) ? Math.min(4, Math.max(0.5, speed / 100)) : 1
}
export function utteranceVolume(volume: number | undefined): number {
  return typeof volume === "number" && Number.isFinite(volume) ? Math.min(1, Math.max(0, volume / 100)) : 1
}

const bcp47 = (language: string) => {
  const tag = language.trim().replace("_", "-").toLowerCase()
  if (!tag) return "de-DE"
  if (tag.includes("-")) return tag
  return tag === "en" ? "en-US" : tag === "de" ? "de-DE" : tag
}

/** The best voice for a language: exact region, same language; local, then the default, first. */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice | undefined {
  const wanted = bcp47(language).toLowerCase()
  const base = wanted.split("-")[0]!
  const rank = (voice: SpeechSynthesisVoice) => {
    const lang = voice.lang.replace("_", "-").toLowerCase()
    if (lang !== wanted && lang.split("-")[0] !== base) return -1
    return (lang === wanted ? 4 : 0) + (voice.localService ? 2 : 0) + (voice.default ? 1 : 0)
  }
  let best: SpeechSynthesisVoice | undefined
  let bestRank = -1
  for (const voice of voices) {
    const value = rank(voice)
    if (value > bestRank) { best = voice; bestRank = value }
  }
  return best
}

/** Cuts a text at sentence ends, then clauses, then words, into pieces of at most ``limit``. */
export function chunkText(text: string, limit = 160): string[] {
  const result: string[] = []
  let rest = text.trim()
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1)
    let cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "))
    if (cut < limit / 3) cut = Math.max(cut, window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "))
    if (cut < limit / 3) cut = Math.max(cut, window.lastIndexOf(" "))
    if (cut <= 0) cut = limit - 1
    result.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) result.push(rest)
  return result
}

export interface SynthesisHost {
  synth: SpeechSynthesis
  utterance(text: string): SpeechSynthesisUtterance
}

/** The window's own speech synthesis, or ``null`` where the browser has none. */
export function windowSynthesis(): SynthesisHost | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return null
  return { synth: window.speechSynthesis, utterance: text => new SpeechSynthesisUtterance(text) }
}

interface Run { token: number; callbacks: { onEnd(): void; onError(error: string): void }; settled: boolean }

export class SpeechSynthesisSpeaker implements Speaker {
  private token = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()
  /** References that keep the running utterances from being garbage collected. */
  private live = new Set<SpeechSynthesisUtterance>()
  private warnedMissing = false
  private warnedLanguage = new Set<string>()

  constructor(private host: SynthesisHost, private options: SpeechOptions = {}) {}

  speak(sentence: Sentence, callbacks: { onEnd(): void; onError(error: string): void }) {
    this.clear()
    const run: Run = { token: ++this.token, callbacks, settled: false }
    this.start(run, sentence).catch(() => this.settle(run, "synthesis-failed"))
  }

  cancel() {
    this.token += 1
    this.clear()
    try { this.host.synth.cancel() } catch { /* nothing to cancel */ }
  }

  private active(run: Run) { return !run.settled && run.token === this.token }

  private settle(run: Run, error?: string) {
    if (!this.active(run)) return
    run.settled = true
    this.clear()
    if (error === undefined) run.callbacks.onEnd()
    else run.callbacks.onError(error)
  }

  private clear() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.live.clear()
  }

  private later(callback: () => void, millis: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      callback()
    }, millis)
    this.timers.add(timer)
  }

  private async start(run: Run, sentence: Sentence) {
    const text = sentence.text.trim()
    if (!text) { this.settle(run); return }
    const voices = await this.voices()
    if (!this.active(run)) return
    if (!voices.length) {
      if (!this.warnedMissing) { this.warnedMissing = true; this.options.notice?.(VOICE_MESSAGES.none) }
      this.settle(run, "no-voice")
      return
    }
    const voice = pickVoice(voices, sentence.language)
    if (!voice && !this.warnedLanguage.has(sentence.language)) {
      this.warnedLanguage.add(sentence.language)
      this.options.notice?.(VOICE_MESSAGES.language(sentence.language))
    }
    const settings = this.options.settings?.() ?? {}
    const chunks = chunkText(text, this.options.chunkLimit)
    const rate = utteranceRate(settings.speed)
    const volume = utteranceVolume(settings.volume)
    const speakChunk = (index: number) => {
      if (!this.active(run)) return
      const utterance = this.host.utterance(chunks[index]!)
      utterance.lang = voice?.lang || bcp47(sentence.language)
      if (voice) utterance.voice = voice
      utterance.rate = rate
      utterance.volume = volume
      this.live.add(utterance)
      let started = false
      const watchdog = (millis: number, error: string) => this.later(() => {
        if (!this.active(run)) return
        this.fail(run, error)
      }, millis)
      watchdog(this.options.startTimeoutMs ?? 5_000, "not-started")
      utterance.onstart = () => {
        if (!this.active(run) || started) return
        started = true
        this.clear()
        this.live.add(utterance)
        // The engine speaks about 15 characters a second at rate 1; allow generous slack.
        watchdog(5_000 + (chunks[index]!.length * 250) / rate, "not-ended")
      }
      utterance.onend = () => {
        if (!this.active(run)) return
        this.clear()
        if (index + 1 < chunks.length) speakChunk(index + 1)
        else this.settle(run)
      }
      utterance.onerror = event => {
        if (!this.active(run)) return
        this.settle(run, String((event as { error?: string }).error ?? "synthesis-failed"))
      }
      try {
        this.host.synth.speak(utterance)
      } catch {
        this.settle(run, "synthesis-failed")
      }
    }
    speakChunk(0)
  }

  private fail(run: Run, error: string) {
    if (!this.active(run)) return
    this.options.notice?.(VOICE_MESSAGES.failed)
    this.token += 1
    try { this.host.synth.cancel() } catch { /* already idle */ }
    run.settled = true
    this.clear()
    run.callbacks.onError(error)
  }

  /** The voices, once Chrome has loaded them; an empty list after the timeout. */
  private voices(): Promise<SpeechSynthesisVoice[]> {
    const present = this.host.synth.getVoices()
    if (present.length) return Promise.resolve(present)
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        this.host.synth.removeEventListener?.("voiceschanged", check)
        resolve(this.host.synth.getVoices())
      }
      const check = () => { if (this.host.synth.getVoices().length) done() }
      const timer = setTimeout(done, this.options.voicesTimeoutMs ?? 1_500)
      this.host.synth.addEventListener?.("voiceschanged", check)
    })
  }
}
