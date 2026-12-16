// The browser side of the Realtime WebRTC test (vschroeter/Zuruf#483).
//
// The unmodified OpenAI Agents SDK calls the embedded Zuruf over WebRTC with text
// output. The page speaks each sentence with the browser's speech synthesis (or a mock
// speaker with the same callbacks), reports the sentences it spoke with Zuruf's
// extension output_text.played, and reports done only after its own playback AND the
// item's response.done. Every event is logged without content for the evidence.
import { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeSession } from "/sdk/openai-realtime-agents.mjs"

const EXTENSIONS = ["input.activate", "state", "output_text.played"]
const started = performance.now()
const log = []
const errors = []
const states = []
const transcripts = []
let peakLevel = -96

function note(direction, type, extra = {}) {
  log.push({ at: Math.round(performance.now() - started), direction, type, ...extra })
}

// ------------------------------------------------------------------ microphone

/** The page's own input level, from the track the call sends. */
function measureLevel(context, stream) {
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  context.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const sample of samples) sum += sample * sample
    const dbfs = Math.max(-96, 10 * Math.log10(sum / samples.length || 1e-10))
    peakLevel = Math.max(peakLevel, Math.round(dbfs))
  }, 100)
}

/** The browser's microphone (Chrome's fake device in the test), with the processing the
 * fair page will ask for. It cannot be told to speak. */
async function deviceMicrophone() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const context = new AudioContext()
  measureLevel(context, stream)
  return { context, stream, talk: () => {} }
}

/** A synthetic voice: a sawtooth through moving vowel formants with a syllable rhythm,
 * so that Silero VAD hears speech. Muted by default; ``talk(true)`` lets it sound. */
function syntheticMicrophone() {
  const context = new AudioContext()
  const destination = context.createMediaStreamDestination()
  const glottis = context.createOscillator()
  glottis.type = "sawtooth"
  glottis.frequency.value = 125
  const vibrato = context.createOscillator()
  vibrato.frequency.value = 2.5
  const vibratoDepth = context.createGain()
  vibratoDepth.gain.value = 18
  vibrato.connect(vibratoDepth).connect(glottis.frequency)
  const vowels = [[730, 1090, 2440], [270, 2290, 3010], [530, 1840, 2480], [300, 870, 2240], [570, 840, 2410]]
  const formants = [1, 0.5, 0.25].map((weight) => {
    const filter = context.createBiquadFilter()
    filter.type = "bandpass"
    filter.Q.value = 9
    const gain = context.createGain()
    gain.gain.value = weight * 6
    glottis.connect(filter).connect(gain)
    return { filter, gain }
  })
  const syllables = context.createGain()
  syllables.gain.value = 0.55
  const rhythm = context.createOscillator()
  rhythm.frequency.value = 4
  const rhythmDepth = context.createGain()
  rhythmDepth.gain.value = 0.45
  rhythm.connect(rhythmDepth).connect(syllables.gain)
  const output = context.createGain()
  output.gain.value = 0
  for (const { gain } of formants) gain.connect(syllables)
  syllables.connect(output).connect(destination)
  let vowel = 0
  setInterval(() => {
    vowel = (vowel + 1) % vowels.length
    formants.forEach(({ filter }, index) => filter.frequency.setTargetAtTime(vowels[vowel][index], context.currentTime, 0.03))
  }, 170)
  for (const node of [glottis, vibrato, rhythm]) node.start()
  measureLevel(context, destination.stream)
  return {
    context,
    stream: destination.stream,
    talk(on) {
      output.gain.setTargetAtTime(on ? 0.5 : 0, context.currentTime, 0.01)
      note("page", on ? "voice.on" : "voice.off")
    },
  }
}

// --------------------------------------------------------------------- speakers

/** Real browser speech synthesis. Callbacks may come twice or late; the reporter
 * guards against that. */
class SynthesisSpeaker {
  kind = "speechSynthesis"
  speak(text, language, { onStart, onEnd, onError }) {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = language === "en" ? "en-US" : "de-DE"
    const voice = speechSynthesis.getVoices().find((voice) => voice.lang.startsWith(language)) ?? speechSynthesis.getVoices()[0]
    if (voice) utterance.voice = voice
    this.voice = voice ? `${voice.name} (${voice.lang})` : "none"
    utterance.onstart = onStart
    utterance.onend = onEnd
    utterance.onerror = (event) => (event.error === "interrupted" || event.error === "canceled" ? onEnd({ cancelled: true }) : onError(event.error))
    speechSynthesis.speak(utterance)
  }
  cancel() {
    speechSynthesis.cancel()
  }
}

/** A speaker with speechSynthesis' callbacks and a fixed time per sentence; it can
 * repeat its end callback and call it late after a cancel, as engines do. */
class MockSpeaker {
  kind = "mock"
  constructor({ millis = 400, duplicateEnd = false, lateEnd = false } = {}) {
    Object.assign(this, { millis, duplicateEnd, lateEnd })
    this.current = null
  }
  speak(text, language, { onStart, onEnd }) {
    const current = { onEnd }
    this.current = current
    setTimeout(() => onStart?.(), 5)
    current.timer = setTimeout(() => {
      onEnd({})
      if (this.duplicateEnd) setTimeout(() => onEnd({}), 20)
    }, this.millis)
  }
  cancel() {
    const current = this.current
    this.current = null
    if (!current) return
    clearTimeout(current.timer)
    if (this.lateEnd) setTimeout(() => current.onEnd({}), 150)
  }
}

// ------------------------------------------------------------- playback reporter

/** Speaks the sentences of each answer item in order and reports them: cumulative
 * ``sentences`` after each one, ``done`` once all of the item sounded and its
 * response.done came. A stopped item ignores its late and repeated callbacks. */
class Playback {
  constructor(send, setMuted) {
    this.send = send
    this.setMuted = setMuted
    this.speaker = new MockSpeaker()
    this.items = new Map()
    this.queue = []
    this.current = null
    this.ignored = 0
    this.spoken = []
  }

  item(id) {
    if (!this.items.has(id)) this.items.set(id, { queued: 0, played: 0, responseDone: false, doneSent: false, stopped: false })
    return this.items.get(id)
  }

  sentence(event) {
    const item = this.item(event.item_id)
    if (item.stopped) return
    item.queued += 1
    const text = event.zuruf?.spoken_text ?? event.delta.trim()
    this.queue.push({ id: event.item_id, text, language: event.zuruf?.language ?? "de", kind: event.zuruf?.kind ?? "answer" })
    this.pump()
  }

  responseDone(response) {
    for (const output of response.output ?? []) {
      if (output.type !== "message") continue
      const item = this.item(output.id)
      item.responseDone = true
      if (response.status !== "completed") this.stop(output.id, response.status)
      else this.maybeDone(output.id)
    }
  }

  pump() {
    if (this.current || !this.queue.length) return
    const next = this.queue.shift()
    if (this.item(next.id).stopped) return this.pump()
    const token = { ...next, settled: false }
    this.current = token
    // The track stays, muted: a call without media for 3 s ends.
    this.setMuted(true)
    note("page", "speak.start", { item: next.id, kind: next.kind, speaker: this.speaker.kind })
    this.speaker.speak(next.text, next.language, {
      onStart: () => note("page", "speaker.onstart"),
      onEnd: (detail) => this.finished(token, detail),
      onError: (error) => this.failed(token, error),
    })
  }

  finished(token, detail = {}) {
    if (token.settled || this.current !== token) {
      this.ignored += 1
      note("page", "speaker.onend.ignored", { item: token.id })
      return
    }
    token.settled = true
    this.current = null
    if (detail.cancelled) return
    const item = this.item(token.id)
    item.played += 1
    this.spoken.push(token.text)
    note("page", "speak.end", { item: token.id, sentences: item.played })
    this.send({ type: "zuruf.output_text.played", item_id: token.id, sentences: item.played })
    this.maybeDone(token.id)
    this.idle()
    this.pump()
  }

  failed(token, error) {
    note("page", "speaker.onerror", { error })
    errors.push(`speaker:${error}`)
    this.finished(token, {})
  }

  maybeDone(id) {
    const item = this.item(id)
    if (item.doneSent || item.stopped || !item.responseDone || item.played < item.queued) return
    item.doneSent = true
    this.send({ type: "zuruf.output_text.played", item_id: id, done: true })
  }

  stop(id, reason) {
    const item = this.item(id)
    if (item.stopped) return
    item.stopped = true
    note("page", "playback.stop", { item: id, reason })
    this.queue = this.queue.filter((sentence) => sentence.id !== id)
    if (this.current?.id === id) {
      this.current.settled = true
      this.current = null
      this.speaker.cancel()
    }
    this.idle()
    this.pump()
  }

  stopAll(reason) {
    for (const id of this.items.keys()) this.stop(id, reason)
  }

  idle() {
    if (!this.current && !this.queue.length) this.setMuted(false)
  }
}

// ------------------------------------------------------------------ connection

let session = null
let microphone = null
let playback = null
let negotiated = null
let mutedNow = false

function sendRaw(event) {
  note("out", event.type, event.type === "zuruf.output_text.played" ? { sentences: event.sentences, done: event.done } : {})
  session.transport.sendEvent(event)
}

function setMuted(muted) {
  if (!session || muted === mutedNow) return
  mutedNow = muted
  session.mute(muted)
  note("page", muted ? "mic.muted" : "mic.live")
}

function extra(event) {
  switch (event.type) {
    case "error":
      return { code: event.error?.code }
    case "zuruf.state":
      return { state: event.state, phase: event.phase, follow_up: event.follow_up }
    case "response.output_text.delta":
      return { item: event.item_id, kind: event.zuruf?.kind }
    case "response.done":
      return { status: event.response?.status, reason: event.response?.status_details?.reason }
    case "zuruf.output_text.stopped":
      return { item: event.item_id, reason: event.reason }
    case "session.updated":
      return { extensions: event.session?.zuruf?.extensions }
    case "session.created":
      return { output_modalities: event.session?.output_modalities }
    default:
      return {}
  }
}

async function connect(secret, options = {}) {
  microphone ??= options.microphone === "device" ? await deviceMicrophone() : syntheticMicrophone()
  await microphone.context.resume()
  playback = new Playback(sendRaw, setMuted)
  if (options.speaker === "speechSynthesis") playback.speaker = new SynthesisSpeaker()
  else playback.speaker = new MockSpeaker(options.mock ?? {})
  negotiated = null
  mutedNow = false
  const transport = new OpenAIRealtimeWebRTC({ baseUrl: new URL("/v1/realtime/calls", location.href).href, mediaStream: microphone.stream })
  const agent = new RealtimeAgent({ name: "NAO" })
  session = new RealtimeSession(agent, { transport, config: { outputModalities: ["text"] } })
  transport.on("connection_change", (status) => note("page", `connection.${status}`))
  transport.on("*", (event) => {
    if (!event?.type) return
    note("in", event.type, extra(event))
    switch (event.type) {
      case "session.updated":
        if (event.session?.zuruf) negotiated = event.session.zuruf
        break
      case "zuruf.state":
        states.push({ state: event.state, phase: event.phase, follow_up: event.follow_up })
        break
      case "conversation.item.input_audio_transcription.completed":
        transcripts.push(event.transcript)
        break
      case "response.output_text.delta":
        playback.sentence(event)
        break
      case "response.done":
        playback.responseDone(event.response)
        break
      case "zuruf.output_text.stopped":
        playback.stop(event.item_id, event.reason)
        break
      case "error":
        errors.push(event.error?.code ?? "error")
        break
    }
  })
  await session.connect({ apiKey: secret })
  sendRaw({ type: "session.update", session: { type: "realtime", output_modalities: ["text"], zuruf: { version: 1, extensions: EXTENSIONS } } })
}

window.a3 = {
  connect,
  activate() {
    sendRaw({ type: "zuruf.input.activate" })
  },
  talk(on) {
    microphone.talk(on)
  },
  /** The page's stop button: playback ends at once, Zuruf hears response.cancel. */
  interrupt() {
    playback.stopAll("local")
    sendRaw({ type: "response.cancel" })
  },
  /** The SDK's own interrupt: response.cancel only while a response runs, and always
   * output_audio_buffer.clear. */
  sdkInterrupt() {
    note("out", "sdk.interrupt")
    session.interrupt()
  },
  send: sendRaw,
  /** What a page must not do while it speaks: stop its track instead of muting it. */
  stopTrack() {
    for (const track of microphone.stream.getAudioTracks()) track.stop()
    note("page", "mic.stopped")
  },
  close() {
    session?.close()
  },
  voices() {
    return speechSynthesis.getVoices().map((voice) => ({ name: voice.name, lang: voice.lang, local: voice.localService }))
  },
  state() {
    return {
      status: session?.transport.status ?? "new",
      negotiated,
      log,
      errors,
      states,
      transcripts,
      peakLevel,
      spoken: playback?.spoken ?? [],
      ignored: playback?.ignored ?? 0,
      speaking: Boolean(playback?.current),
      speaker: playback?.speaker.kind,
      voice: playback?.speaker.voice,
      muted: mutedNow,
      track: microphone?.stream.getAudioTracks().map((track) => ({ readyState: track.readyState, enabled: track.enabled })),
      userAgent: navigator.userAgent,
    }
  },
}
