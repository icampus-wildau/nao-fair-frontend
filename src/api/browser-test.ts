// The browser microphone test (vschroeter/Zuruf#497): the window owns a test through the
// server's socket /api/browser-test, which hands out the calls URL and a short-lived
// client secret. The unmodified OpenAI Agents SDK then calls the test's Zuruf session over
// WebRTC with text output and Zuruf's extensions input.activate, state and
// output_text.played. The page speaks the answers itself (Speaker; speech synthesis in
// browser-speech.ts, #498) and reports what sounded. Rules from #483 (A3): report a sentence
// only after it sounded and `done` only after that and the item's response.done; mute the
// track while speaking, never stop it (a call without media for 3 s ends); activate only
// after `state` left speaking.
import type { ConversationState, TranscriptLine } from "../model/types"
import { SpeechSynthesisSpeaker, windowSynthesis, type SpeechSettings } from "./browser-speech"

export const EXTENSIONS = ["input.activate", "state", "output_text.played"]
export const NEGOTIATION_TIMEOUT_MS = 10_000
export const NEGOTIATION_EVENT = "nao-fair-browser-test-extensions"
export const RETRY_DELAY_MS = 1_000
export const MAX_RETRIES = 3
export const MAX_RECONNECTS_PER_MINUTE = 5

export const MESSAGES = {
  insecure: "Browser-Mikrofone benötigen HTTPS oder localhost. Bitte die NAO Fair App lokal über http://localhost:8000 oder http://127.0.0.1:8000 öffnen.",
  denied: "Mikrofonzugriff verweigert. Bitte die Mikrofonfreigabe für diese Seite in den Browser-Einstellungen erlauben und den Test erneut starten.",
  missing: "Kein Mikrofon gefunden. Bitte ein Mikrofon anschließen.",
  busy: "Das Mikrofon ist belegt oder nicht verfügbar. Bitte andere Audio-Anwendungen prüfen.",
  startFailed: "Der Mikrofontest konnte nicht starten.",
  trackEnded: "Die Mikrofonverbindung wurde beendet. Bitte den Test erneut starten.",
  socketLost: "Die Verbindung zum Server wurde getrennt. Bitte den Test erneut starten.",
  socketInvalid: "Der Server hat eine ungültige Nachricht gesendet.",
  callFailed: "Die Audioverbindung zum Server konnte nicht hergestellt werden.",
  callLost: "Die Audioverbindung ist abgebrochen und ließ sich nicht wiederherstellen. Bitte den Test erneut starten.",
  reconnecting: "Die Audioverbindung wurde unterbrochen. Neuer Verbindungsversuch …",
  refused: "Der Server unterstützt den Mikrofontest nicht vollständig",
  noSpeech: "Nichts verstanden. Mit „Weiter zuhören“ erneut versuchen.",
} as const

export function microphoneError(error: unknown): string {
  const name = error instanceof Error || (typeof error === "object" && error !== null && "name" in error) ? String((error as { name: unknown }).name) : ""
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return MESSAGES.denied
  if (name === "NotFoundError" || name === "OverconstrainedError") return MESSAGES.missing
  if (name === "NotReadableError" || name === "AbortError") return MESSAGES.busy
  return MESSAGES.startFailed
}

export type BrowserTestPhase = "stopped" | "starting" | "active" | "reconnecting"
export type RealtimeEvent = { type: string; [key: string]: unknown }

export interface BrowserTestEvents {
  phase(phase: BrowserTestPhase): void
  state(state: ConversationState, followUp: boolean): void
  /** A new or changed line; the same ``id`` replaces the earlier text. */
  line(line: TranscriptLine): void
  level(level: number): void
  message(text: string, error: boolean): void
}

/** One sentence to speak. ``text`` is Zuruf's ``spoken_text`` where it sent one. */
export interface Sentence { text: string; language: string; kind: string }

/** Plays answer sentences. Callbacks may come late or twice; the reporter ignores those. */
export interface Speaker {
  speak(sentence: Sentence, callbacks: { onEnd(): void; onError(error: string): void }): void
  cancel(): void
}

/**
 * A speaker without sound: it "plays" each sentence for a time that grows with its length
 * and then reports it as heard. Used where the browser has no speech synthesis and as a
 * test double; the real one is SpeechSynthesisSpeaker (browser-speech.ts, #498).
 */
export class TimedSpeaker implements Speaker {
  private timer: ReturnType<typeof setTimeout> | undefined
  constructor(private millisPerCharacter = 55, private minimumMillis = 400) {}
  speak(sentence: Sentence, callbacks: { onEnd(): void }) {
    clearTimeout(this.timer)
    this.timer = setTimeout(callbacks.onEnd, Math.max(this.minimumMillis, sentence.text.length * this.millisPerCharacter))
  }
  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}

interface ItemPlayback { queued: number; played: number; responseDone: boolean; doneSent: boolean; stopped: boolean }
interface Playing extends Sentence { id: string; settled: boolean }

/**
 * Speaks the sentences of each answer item in order and reports them to Zuruf: the
 * cumulative ``sentences`` after each, ``done`` once all of the item sounded and its
 * response.done came. A stopped item ignores its late and repeated callbacks.
 */
export class PlaybackReporter {
  private items = new Map<string, ItemPlayback>()
  private queue: (Sentence & { id: string })[] = []
  private current: Playing | null = null
  private disposed = false

  constructor(private speaker: Speaker, private send: (event: object) => void, private setMuted: (muted: boolean) => void) {}

  get speaking() { return this.current !== null }

  private item(id: string) {
    let item = this.items.get(id)
    if (!item) {
      item = { queued: 0, played: 0, responseDone: false, doneSent: false, stopped: false }
      this.items.set(id, item)
    }
    return item
  }

  sentence(event: RealtimeEvent) {
    const id = String(event.item_id ?? "")
    const item = this.item(id)
    if (this.disposed || item.stopped) return
    const zuruf = (event.zuruf ?? {}) as { spoken_text?: string; language?: string; kind?: string }
    item.queued += 1
    this.queue.push({ id, text: zuruf.spoken_text ?? String(event.delta ?? "").trim(), language: zuruf.language ?? "de", kind: zuruf.kind ?? "answer" })
    this.pump()
  }

  responseDone(response: { status?: string; output?: { type?: string; id?: string }[] } | undefined) {
    for (const output of response?.output ?? []) {
      if (output.type !== "message" || !output.id) continue
      this.item(output.id).responseDone = true
      if (response?.status && response.status !== "completed") this.stop(output.id)
      else this.maybeDone(output.id)
    }
  }

  stop(id: string) {
    const item = this.item(id)
    if (item.stopped) return
    item.stopped = true
    this.queue = this.queue.filter(sentence => sentence.id !== id)
    if (this.current?.id === id) {
      this.current.settled = true
      this.current = null
      this.speaker.cancel()
    }
    this.idle()
    this.pump()
  }

  dispose() {
    this.disposed = true
    this.queue = []
    if (this.current) this.current.settled = true
    this.current = null
    this.speaker.cancel()
  }

  private pump() {
    if (this.disposed || this.current) return
    const next = this.queue.shift()
    if (!next) return
    const playing: Playing = { ...next, settled: false }
    this.current = playing
    this.setMuted(true)
    try {
      this.speaker.speak(next, { onEnd: () => this.finished(playing), onError: () => this.finished(playing) })
    } catch {
      this.finished(playing)
    }
  }

  private finished(playing: Playing) {
    if (playing.settled || this.current !== playing || this.disposed) return
    playing.settled = true
    this.current = null
    const item = this.item(playing.id)
    item.played += 1
    this.send({ type: "zuruf.output_text.played", item_id: playing.id, sentences: item.played })
    this.maybeDone(playing.id)
    this.idle()
    this.pump()
  }

  private maybeDone(id: string) {
    const item = this.item(id)
    if (item.doneSent || item.stopped || !item.responseDone || item.played < item.queued) return
    item.doneSent = true
    this.send({ type: "zuruf.output_text.played", item_id: id, done: true })
  }

  private idle() {
    if (!this.current && !this.queue.length) this.setMuted(false)
  }
}

/** One WebRTC call: events in, events out, mute. ``close`` ends it without ``onDrop``. */
export interface RealtimeLink {
  send(event: object): void
  mute(muted: boolean): void
  close(): void
}

export interface LinkOptions {
  baseUrl: string
  apiKey: string
  stream: MediaStream
  onEvent(event: RealtimeEvent): void
  /** The call ended without ``close``: network loss, the server ended it. */
  onDrop(): void
}

export interface SocketLike {
  readyState: number
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(data: string): void
  close(): void
}

export interface LevelMeter { close(): void }

export interface BrowserTestDeps {
  secure(): boolean
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>
  openSocket(): SocketLike
  connect(options: LinkOptions): Promise<RealtimeLink>
  meter(stream: MediaStream, report: (level: number) => void): LevelMeter
  /** ``notice`` shows a problem of the speech output (no voice) without ending the test. */
  speaker(notice: (text: string) => void): Speaker
  baseUrl(path: string): string
}

export const MICROPHONE: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  video: false,
}

/** The SDK's WebRTC transport, loaded on the first start only. */
async function sdkConnect(options: LinkOptions): Promise<RealtimeLink> {
  const { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeSession } = await import("@openai/agents-realtime")
  const transport = new OpenAIRealtimeWebRTC({ baseUrl: options.baseUrl, mediaStream: options.stream })
  const session = new RealtimeSession(new RealtimeAgent({ name: "NAO" }), { transport, config: { outputModalities: ["text"] } })
  let open = true
  let connected = false
  const onEvent = (event: unknown) => {
    if (open && event && typeof event === "object" && typeof (event as RealtimeEvent).type === "string") options.onEvent(event as RealtimeEvent)
  }
  transport.on("*", onEvent)
  transport.on("connection_change", status => {
    if (open && connected && status === "disconnected") {
      open = false
      options.onDrop()
    }
  })
  try {
    await session.connect({ apiKey: options.apiKey })
  } catch (error) {
    open = false
    session.close()
    throw error
  }
  connected = true
  if (transport.status !== "connected") {
    open = false
    session.close()
    throw new Error("call closed during setup")
  }
  return {
    send: event => transport.sendEvent(event as Parameters<typeof transport.sendEvent>[0]),
    mute: muted => session.mute(muted),
    close: () => {
      open = false
      session.close()
    },
  }
}

/** The page's own input level from the microphone track, 0 to 1, ten times a second. */
function analyserMeter(stream: MediaStream, report: (level: number) => void): LevelMeter {
  const context = new AudioContext()
  void context.resume().catch(() => {})
  const source = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const sample of samples) sum += sample * sample
    const dbfs = 10 * Math.log10(sum / samples.length || 1e-10)
    report(Math.max(0, Math.min(1, (dbfs + 60) / 60)))
  }, 100)
  return {
    close() {
      clearInterval(timer)
      source.disconnect()
      void context.close().catch(() => {})
    },
  }
}

/** The window's speech synthesis speaking with the applied volume and speed; a silent timer without one. */
function browserSpeaker(settings: (() => SpeechSettings) | undefined, notice: (text: string) => void): Speaker {
  const host = windowSynthesis()
  if (!host) return new TimedSpeaker()
  const speaker = new SpeechSynthesisSpeaker(host, { settings, notice })
  // Speech goes on after navigation in some browsers; leaving the page ends it.
  window.addEventListener("pagehide", () => speaker.cancel(), { once: true })
  return speaker
}

export function browserDeps(settings?: () => SpeechSettings): BrowserTestDeps {
  return {
    secure: () => window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia),
    getUserMedia: constraints => navigator.mediaDevices.getUserMedia(constraints),
    openSocket: () => new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/browser-test`) as unknown as SocketLike,
    connect: sdkConnect,
    meter: analyserMeter,
    speaker: notice => browserSpeaker(settings, notice),
    baseUrl: path => new URL(path, location.href).href,
  }
}

interface ClientSecret { value: string; expires_at?: number }
const OPEN = 1

/**
 * One window's browser test. ``start`` acquires the microphone, claims the test and
 * calls the session; ``stop`` and every failure release all of it. Events of an earlier
 * start, socket or call are ignored.
 */
export class BrowserTestClient {
  private generation = 0
  private phase: BrowserTestPhase = "stopped"
  private socket: SocketLike | null = null
  private stream: MediaStream | null = null
  private meter: LevelMeter | null = null
  private link: RealtimeLink | null = null
  private call: object | null = null
  private playback: PlaybackReporter | null = null
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private callsUrl = ""
  private negotiating = false
  private negotiated = false
  private activated = false
  private conversation: ConversationState = "idle"
  private followUp = false
  private retries = 0
  private reconnects: number[] = []
  private answers = new Map<string, string>()
  private stamps = new Map<string, string>()

  constructor(private events: BrowserTestEvents, private deps: BrowserTestDeps = browserDeps()) {}

  get running() { return this.phase !== "stopped" }

  async start() {
    this.dispose()
    const generation = this.generation
    this.setPhase("starting")
    try {
      if (!this.deps.secure()) throw new Error(MESSAGES.insecure)
      const stream = await this.deps.getUserMedia(MICROPHONE)
      if (generation !== this.generation) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      this.stream = stream
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => { if (generation === this.generation) this.fail(MESSAGES.trackEnded) })
      }
      this.meter = this.deps.meter(stream, level => { if (generation === this.generation) this.events.level(level) })
      this.openSocket(generation)
    } catch (error) {
      if (generation !== this.generation) return
      this.fail(error instanceof Error && error.message === MESSAGES.insecure ? MESSAGES.insecure : microphoneError(error))
    }
  }

  /** Opens the next turn as a button does (initial listen and relisten). */
  listen() {
    if (!this.negotiated || !this.link || this.conversation === "speaking" || this.playback?.speaking) return
    this.link.send({ type: "zuruf.input.activate" })
  }

  stop() {
    if (this.socket?.readyState === OPEN) {
      try { this.socket.send(JSON.stringify({ type: "stop" })) } catch { /* closing anyway */ }
    }
    this.dispose()
  }

  private openSocket(generation: number) {
    const socket = this.deps.openSocket()
    this.socket = socket
    socket.onmessage = event => {
      if (generation !== this.generation || socket !== this.socket) return
      let message: Record<string, unknown>
      try { message = JSON.parse(String(event.data)) } catch { this.fail(MESSAGES.socketInvalid); return }
      this.receiveControl(message, generation)
    }
    socket.onerror = () => {}
    socket.onclose = () => { if (generation === this.generation && socket === this.socket) this.fail(MESSAGES.socketLost) }
  }

  private receiveControl(message: Record<string, unknown>, generation: number) {
    if (message.type === "ready" || message.type === "secret") {
      const secret = message.client_secret as ClientSecret | undefined
      if (message.type === "ready") this.callsUrl = String(message.calls_url ?? "")
      if (!secret?.value || !this.callsUrl) { this.fail(MESSAGES.socketInvalid); return }
      void this.connect(secret, generation)
    } else if (message.type === "closed") {
      this.dispose()
      this.events.message(String(message.message ?? "Test beendet."), false)
    } else if (message.type === "error") {
      this.fail(String(message.message ?? MESSAGES.startFailed))
    }
  }

  private async connect(secret: ClientSecret, generation: number) {
    this.closeCall()
    const call = {}
    this.call = call
    const current = () => generation === this.generation && call === this.call
    this.negotiated = false
    this.negotiating = false
    const speaker = this.deps.speaker(text => { if (current()) this.events.message(text, false) })
    const playback = new PlaybackReporter(speaker, event => { if (current()) this.link?.send(event) }, muted => { if (current()) this.link?.mute(muted) })
    this.playback = playback
    let link: RealtimeLink
    try {
      link = await this.deps.connect({
        baseUrl: this.deps.baseUrl(this.callsUrl),
        apiKey: secret.value,
        stream: this.stream!,
        onEvent: event => { if (current()) this.receive(event) },
        onDrop: () => { if (current()) this.dropped() },
      })
    } catch {
      if (!current()) return
      if (this.phase === "reconnecting") this.dropped()
      else this.fail(MESSAGES.callFailed)
      return
    }
    if (!current()) {
      link.close()
      return
    }
    this.link = link
    link.mute(false)
    link.send({ type: "session.update", event_id: NEGOTIATION_EVENT, session: { type: "realtime", output_modalities: ["text"], zuruf: { version: 1, extensions: EXTENSIONS } } })
    this.negotiating = true
    this.later(() => { if (current() && !this.negotiated) this.fail(`${MESSAGES.refused}: keine Bestätigung der Testfunktionen.`) }, NEGOTIATION_TIMEOUT_MS)
  }

  private receive(event: RealtimeEvent) {
    switch (event.type) {
      case "session.updated": {
        // The SDK's own session.update may be answered after ours was sent: wait for the
        // echo that lists our extensions, refuse on one that names them as ignored.
        if (!this.negotiating || this.negotiated) return
        const zuruf = (event.session as { zuruf?: { extensions?: string[]; ignored?: string[] } } | undefined)?.zuruf
        const refused = EXTENSIONS.filter(name => zuruf?.ignored?.includes(name))
        if (refused.length) { this.fail(`${MESSAGES.refused}: ${refused.join(", ")} abgelehnt.`); return }
        if (EXTENSIONS.some(name => !zuruf?.extensions?.includes(name))) return
        this.negotiated = true
        this.retries = 0
        this.setPhase("active")
        this.events.message("", false)
        if (!this.activated) {
          this.activated = true
          this.listen()
        }
        return
      }
      case "zuruf.state": {
        const state = event.state
        if (state !== "idle" && state !== "listening" && state !== "thinking" && state !== "speaking") return
        this.conversation = state
        this.followUp = event.follow_up === true
        this.events.state(state, this.followUp)
        return
      }
      case "conversation.item.input_audio_transcription.completed": {
        const id = String(event.item_id ?? "")
        if (typeof event.transcript === "string" && event.transcript) this.events.line({ id: `visitor-${id}`, speaker: "visitor", text: event.transcript, timestamp: this.stamp(`visitor-${id}`) })
        return
      }
      case "response.output_text.delta": {
        const id = String(event.item_id ?? "")
        const text = (this.answers.get(id) ?? "") + String(event.delta ?? "")
        this.answers.set(id, text)
        this.events.line({ id: `nao-${id}`, speaker: "nao", text: text.trim(), timestamp: this.stamp(`nao-${id}`) })
        this.playback?.sentence(event)
        return
      }
      case "response.output_text.done": {
        const id = String(event.item_id ?? "")
        if (typeof event.text === "string" && event.text) {
          this.answers.set(id, event.text)
          this.events.line({ id: `nao-${id}`, speaker: "nao", text: event.text, timestamp: this.stamp(`nao-${id}`) })
        }
        return
      }
      case "response.done":
        this.playback?.responseDone(event.response as Parameters<PlaybackReporter["responseDone"]>[0])
        return
      case "zuruf.output_text.stopped":
        this.playback?.stop(String(event.item_id ?? ""))
        return
      case "error": {
        const error = (event.error ?? {}) as { code?: string; event_id?: string }
        if (error.event_id === NEGOTIATION_EVENT && !this.negotiated) { this.fail(`${MESSAGES.refused}: ${error.code ?? "error"}.`); return }
        if (error.code === "turn_active") return
        this.events.message(error.code === "no_speech" ? MESSAGES.noSpeech : `Fehler im Gespräch: ${error.code ?? "unbekannt"}.`, false)
        return
      }
    }
  }

  /** The call ended by itself: a fresh secret and a new call, within the retry limits. */
  private dropped() {
    if (!this.running) return
    this.closeCall()
    this.conversation = "idle"
    this.followUp = false
    this.events.state("idle", false)
    const now = Date.now()
    this.reconnects = this.reconnects.filter(at => now - at < 60_000)
    if (this.retries >= MAX_RETRIES || this.reconnects.length >= MAX_RECONNECTS_PER_MINUTE) {
      this.fail(MESSAGES.callLost)
      return
    }
    this.retries += 1
    this.reconnects.push(now)
    this.setPhase("reconnecting")
    this.events.message(MESSAGES.reconnecting, false)
    const generation = this.generation
    this.later(() => {
      if (generation !== this.generation) return
      if (this.socket?.readyState !== OPEN) { this.fail(MESSAGES.socketLost); return }
      this.socket.send(JSON.stringify({ type: "secret" }))
    }, RETRY_DELAY_MS)
  }

  private stamp(id: string) {
    let stamp = this.stamps.get(id)
    if (!stamp) {
      stamp = new Date().toISOString()
      this.stamps.set(id, stamp)
    }
    return stamp
  }

  private later(callback: () => void, millis: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      callback()
    }, millis)
    this.timers.add(timer)
  }

  private closeCall() {
    this.call = null
    this.negotiated = false
    this.negotiating = false
    this.playback?.dispose()
    this.playback = null
    const link = this.link
    this.link = null
    try { link?.close() } catch { /* already closed */ }
  }

  private setPhase(phase: BrowserTestPhase) {
    this.phase = phase
    this.events.phase(phase)
  }

  private fail(message: string) {
    this.stop()
    this.events.message(message, true)
  }

  /** Releases everything: call, timers, socket (the server ends the test), meter, tracks. */
  private dispose() {
    this.generation += 1
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.closeCall()
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      try { socket.close() } catch { /* already closed */ }
    }
    this.meter?.close()
    this.meter = null
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = null
    this.callsUrl = ""
    this.activated = false
    this.retries = 0
    this.reconnects = []
    this.answers.clear()
    this.stamps.clear()
    this.conversation = "idle"
    this.followUp = false
    if (this.phase !== "stopped") {
      this.setPhase("stopped")
      this.events.state("idle", false)
      this.events.level(0)
    }
  }
}
