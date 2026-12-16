import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BrowserTestClient, EXTENSIONS, MESSAGES, NEGOTIATION_EVENT, PlaybackReporter, type BrowserTestDeps, type BrowserTestPhase, type LinkOptions, type RealtimeEvent, type Speaker, type SocketLike } from "./browser-test"

class FakeTrack {
  readyState = "live"
  enabled = true
  listeners: (() => void)[] = []
  stop() { this.readyState = "ended" }
  addEventListener(_type: string, listener: () => void) { this.listeners.push(listener) }
}

class FakeSocket implements SocketLike {
  readyState = 1
  sent: Record<string, unknown>[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3 }
  push(message: object) { this.onmessage?.({ data: JSON.stringify(message) }) }
}

class FakeLink {
  sent: Record<string, unknown>[] = []
  muted: boolean[] = []
  closed = false
  constructor(public options: LinkOptions) {}
  send(event: object) { this.sent.push(event as Record<string, unknown>) }
  mute(muted: boolean) { this.muted.push(muted) }
  close() { this.closed = true }
  emit(event: RealtimeEvent) { this.options.onEvent(event) }
  types() { return this.sent.map(event => event.type) }
}

class ManualSpeaker implements Speaker {
  spoken: { text: string; onEnd(): void; onError(error: string): void }[] = []
  cancelled = 0
  speak(sentence: { text: string }, callbacks: { onEnd(): void; onError(error: string): void }) { this.spoken.push({ text: sentence.text, ...callbacks }) }
  cancel() { this.cancelled += 1 }
}

function harness() {
  const tracks: FakeTrack[] = []
  const sockets: FakeSocket[] = []
  const links: FakeLink[] = []
  const speakers: ManualSpeaker[] = []
  const phases: BrowserTestPhase[] = []
  const messages: [string, boolean][] = []
  const lines: { id: string; text: string }[] = []
  const states: string[] = []
  let microphone: () => Promise<unknown> = async () => {
    const track = new FakeTrack()
    tracks.push(track)
    return { getTracks: () => [track], getAudioTracks: () => [track] }
  }
  const getUserMedia = vi.fn((_constraints: MediaStreamConstraints) => microphone())
  const meters = { open: 0, closed: 0 }
  const deps: BrowserTestDeps = {
    secure: () => true,
    getUserMedia: getUserMedia as unknown as BrowserTestDeps["getUserMedia"],
    openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket },
    connect: async (options) => { const link = new FakeLink(options); links.push(link); return link },
    meter: () => { meters.open += 1; return { close: () => { meters.closed += 1 } } },
    speaker: () => { const speaker = new ManualSpeaker(); speakers.push(speaker); return speaker },
    baseUrl: path => `http://127.0.0.1:8000${path}`,
  }
  const client = new BrowserTestClient({
    phase: phase => phases.push(phase),
    state: state => states.push(state),
    line: line => lines.push({ id: line.id, text: line.text }),
    level: () => {},
    message: (text, error) => messages.push([text, error]),
  }, deps)
  return {
    client, deps, tracks, sockets, links, speakers, phases, messages, lines, states, getUserMedia, meters,
    set microphone(value: () => Promise<unknown>) { microphone = value },
    get socket() { return sockets.at(-1)! },
    get link() { return links.at(-1)! },
    get speaker() { return speakers.at(-1)! },
  }
}

const READY = { type: "ready", test_id: "t1", calls_url: "/api/browser-test/calls", client_secret: { value: "ek_one", expires_at: 1 } }
const NEGOTIATED = { type: "session.updated", session: { zuruf: { version: 1, extensions: [...EXTENSIONS], offered: [...EXTENSIONS] } } }

async function running(h: ReturnType<typeof harness>) {
  const before = h.links.length
  await h.client.start()
  h.socket.push(READY)
  await vi.waitFor(() => expect(h.links).toHaveLength(before + 1))
  await Promise.resolve()
  h.link.emit(NEGOTIATED)
}

describe("browser test client", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("asks for the microphone with echo cancellation, then claims the test and negotiates the extensions", async () => {
    const h = harness()
    expect(h.getUserMedia).not.toHaveBeenCalled()
    await h.client.start()
    expect(h.getUserMedia).toHaveBeenCalledOnce()
    expect((h.getUserMedia.mock.calls[0]![0].audio as MediaTrackConstraints).echoCancellation).toBe(true)
    expect(h.sockets).toHaveLength(1)
    h.socket.push(READY)
    await vi.waitFor(() => expect(h.links).toHaveLength(1))
    expect(h.link.options.baseUrl).toBe("http://127.0.0.1:8000/api/browser-test/calls")
    expect(h.link.options.apiKey).toBe("ek_one")
    await Promise.resolve()
    const update = h.link.sent.find(event => event.type === "session.update") as { session: { output_modalities: string[]; zuruf: { extensions: string[] } } }
    expect(update.session.output_modalities).toEqual(["text"])
    expect(update.session.zuruf.extensions).toEqual(EXTENSIONS)
    expect(h.link.types()).not.toContain("zuruf.input.activate")
    h.link.emit(NEGOTIATED)
    expect(h.phases.at(-1)).toBe("active")
    expect(h.link.types()).toContain("zuruf.input.activate")
  })

  it("surfaces a refused extension and releases everything", async () => {
    const h = harness()
    await h.client.start()
    h.socket.push(READY)
    await vi.waitFor(() => expect(h.links).toHaveLength(1))
    await Promise.resolve()
    // The echo of the SDK's own update says nothing yet; Zuruf's answer to ours refuses.
    h.link.emit({ type: "session.updated", session: {} })
    expect(h.messages).toEqual([])
    h.link.emit({ type: "session.updated", session: { zuruf: { version: 1, extensions: ["state"], offered: ["state"], ignored: ["input.activate", "output_text.played"] } } })
    expect(h.messages.at(-1)![0]).toContain("input.activate, output_text.played")
    expect(h.messages.at(-1)![1]).toBe(true)
    expect(h.link.closed).toBe(true)
    expect(h.socket.readyState).toBe(3)
    expect(h.tracks.every(track => track.readyState === "ended")).toBe(true)
    expect(h.meters.closed).toBe(1)
    expect(h.phases.at(-1)).toBe("stopped")
  })

  it("a refused session.update and a silent server also count as refusals", async () => {
    const h = harness()
    await h.client.start()
    h.socket.push(READY)
    await vi.waitFor(() => expect(h.links).toHaveLength(1))
    await Promise.resolve()
    h.link.emit({ type: "error", error: { code: "no_speech" } })
    expect(h.messages.at(-1)![1]).toBe(false)
    h.link.emit({ type: "error", error: { code: "unsupported_value", event_id: NEGOTIATION_EVENT } })
    expect(h.messages.at(-1)).toEqual([`${MESSAGES.refused}: unsupported_value.`, true])
    await h.client.start()
    h.socket.push(READY)
    await vi.waitFor(() => expect(h.links).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.messages.at(-1)![1]).toBe(true)
    expect(h.link.closed).toBe(true)
  })

  it("a denied microphone claims nothing and leaves a retry", async () => {
    const h = harness()
    h.microphone = async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }) }
    await h.client.start()
    expect(h.messages.at(-1)).toEqual([MESSAGES.denied, true])
    expect(h.sockets).toHaveLength(0)
    expect(h.phases.at(-1)).toBe("stopped")
    h.microphone = async () => { const track = new FakeTrack(); h.tracks.push(track); return { getTracks: () => [track], getAudioTracks: () => [track] } }
    await h.client.start()
    expect(h.sockets).toHaveLength(1)
  })

  it("explains that the page needs localhost or HTTPS", async () => {
    const h = harness()
    h.deps.secure = () => false
    await h.client.start()
    expect(h.messages.at(-1)).toEqual([MESSAGES.insecure, true])
    expect(h.getUserMedia).not.toHaveBeenCalled()
  })

  it("a stop during the permission prompt ends the late tracks and opens no socket", async () => {
    const h = harness()
    let grant!: () => void
    h.microphone = () => new Promise(resolve => { grant = () => { const track = new FakeTrack(); h.tracks.push(track); resolve({ getTracks: () => [track], getAudioTracks: () => [track] }) } })
    const starting = h.client.start()
    h.client.stop()
    grant()
    await starting
    expect(h.tracks[0]!.readyState).toBe("ended")
    expect(h.sockets).toHaveLength(0)
  })

  it("repeated starts keep only the newest test; the old socket's and call's events are ignored", async () => {
    const h = harness()
    await running(h)
    const [oldSocket, oldLink] = [h.socket, h.link]
    await running(h)
    expect(oldSocket.readyState).toBe(3)
    expect(oldLink.closed).toBe(true)
    expect(h.tracks[0]!.readyState).toBe("ended")
    expect(h.tracks[1]!.readyState).toBe("live")
    const linesBefore = h.lines.length
    oldLink.options.onEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "old", transcript: "alt" })
    oldSocket.onmessage?.({ data: JSON.stringify({ type: "closed", message: "alt" }) })
    oldLink.options.onDrop()
    expect(h.lines).toHaveLength(linesBefore)
    expect(h.phases.at(-1)).toBe("active")
    expect(h.links).toHaveLength(2)
  })

  it("shows committed input and the answer, mutes while speaking and reports done after playback and response.done", async () => {
    const h = harness()
    await running(h)
    const link = h.link
    link.emit({ type: "zuruf.state", state: "listening", phase: "listening", follow_up: false })
    link.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Hallo NAO" })
    link.emit({ type: "zuruf.state", state: "speaking", phase: "speaking", follow_up: false })
    link.emit({ type: "response.output_text.delta", item_id: "a1", delta: "Guten Tag.", zuruf: { spoken_text: "Guten Tag.", language: "de", kind: "answer" } })
    link.emit({ type: "response.output_text.delta", item_id: "a1", delta: " Wie geht's?", zuruf: { spoken_text: "Wie geht es?", language: "de", kind: "answer" } })
    expect(h.lines.at(-1)).toEqual({ id: "nao-a1", text: "Guten Tag. Wie geht's?" })
    expect(h.lines.find(line => line.id === "visitor-u1")?.text).toBe("Hallo NAO")
    expect(link.muted.at(-1)).toBe(true)
    h.client.listen()
    expect(link.types().filter(type => type === "zuruf.input.activate")).toHaveLength(1)
    h.speaker.spoken[0]!.onEnd()
    h.speaker.spoken[0]!.onEnd() // a repeated callback changes nothing
    expect(h.speaker.spoken[1]!.text).toBe("Wie geht es?")
    h.speaker.spoken[1]!.onEnd()
    const played = () => link.sent.filter(event => event.type === "zuruf.output_text.played").map(event => event.done ? "done" : event.sentences)
    expect(played()).toEqual([1, 2])
    expect(link.muted.at(-1)).toBe(false)
    link.emit({ type: "response.done", response: { status: "completed", output: [{ type: "message", id: "a1" }] } })
    expect(played()).toEqual([1, 2, "done"])
    link.emit({ type: "zuruf.state", state: "idle", phase: "idle", follow_up: false })
    h.client.listen()
    expect(link.types().filter(type => type === "zuruf.input.activate")).toHaveLength(2)
  })

  it("done waits for playback when response.done comes first; a stopped item ignores late callbacks", async () => {
    const h = harness()
    await running(h)
    const link = h.link
    link.emit({ type: "response.output_text.delta", item_id: "a1", delta: "Eins." })
    link.emit({ type: "response.done", response: { status: "completed", output: [{ type: "message", id: "a1" }] } })
    const played = () => link.sent.filter(event => event.type === "zuruf.output_text.played").map(event => event.done ? "done" : event.sentences)
    expect(played()).toEqual([])
    h.speaker.spoken[0]!.onEnd()
    expect(played()).toEqual([1, "done"])
    link.emit({ type: "response.output_text.delta", item_id: "a2", delta: "Zwei." })
    link.emit({ type: "zuruf.output_text.stopped", item_id: "a2", reason: "cancelled" })
    expect(h.speaker.cancelled).toBe(1)
    h.speaker.spoken[1]!.onEnd()
    expect(played()).toEqual([1, "done"])
    expect(link.muted.at(-1)).toBe(false)
  })

  it("a dropped call asks for a new secret and calls again, up to the retry limit", async () => {
    const h = harness()
    await running(h)
    h.link.options.onDrop()
    expect(h.phases.at(-1)).toBe("reconnecting")
    expect(h.socket.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.socket.sent).toEqual([{ type: "secret" }])
    h.socket.push({ type: "secret", client_secret: { value: "ek_two" } })
    await vi.waitFor(() => expect(h.links).toHaveLength(2))
    expect(h.link.options.apiKey).toBe("ek_two")
    expect(h.links[0]!.closed).toBe(true)
    await Promise.resolve()
    h.link.emit(NEGOTIATED)
    expect(h.phases.at(-1)).toBe("active")
    // A reconnect does not open a turn by itself.
    expect(h.link.types()).not.toContain("zuruf.input.activate")
    for (let attempt = 0; attempt < 3; attempt++) {
      h.link.options.onDrop()
      await vi.advanceTimersByTimeAsync(1_000)
      h.socket.push({ type: "secret", client_secret: { value: `ek_${attempt}` } })
      await vi.waitFor(() => expect(h.links).toHaveLength(3 + attempt))
    }
    h.link.options.onDrop()
    expect(h.messages.at(-1)).toEqual([MESSAGES.callLost, true])
    expect(h.tracks[0]!.readyState).toBe("ended")
  })

  it("closed from the server (Apply) and a lost socket release the test", async () => {
    const h = harness()
    await running(h)
    h.socket.push({ type: "closed", message: "Konfiguration übernommen. Den Mikrofontest erneut starten." })
    expect(h.messages.at(-1)).toEqual(["Konfiguration übernommen. Den Mikrofontest erneut starten.", false])
    expect(h.link.closed).toBe(true)
    expect(h.tracks[0]!.readyState).toBe("ended")
    await running(h)
    h.socket.onclose?.()
    expect(h.messages.at(-1)).toEqual([MESSAGES.socketLost, true])
    expect(h.tracks[1]!.readyState).toBe("ended")
  })

  it("stop tells the server and ends tracks, call, timers and socket", async () => {
    const h = harness()
    await running(h)
    h.link.options.onDrop()
    h.client.stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.socket.sent).toEqual([{ type: "stop" }])
    expect(h.socket.readyState).toBe(3)
    expect(h.tracks[0]!.readyState).toBe("ended")
    expect(h.phases.at(-1)).toBe("stopped")
  })
})

describe("playback reporter", () => {
  it("a failed sentence still counts as played so the test cannot stay speaking", () => {
    const sent: object[] = []
    const speaker = new ManualSpeaker()
    const reporter = new PlaybackReporter(speaker, event => sent.push(event), () => {})
    reporter.sentence({ type: "response.output_text.delta", item_id: "a", delta: "Hallo." })
    reporter.responseDone({ status: "completed", output: [{ type: "message", id: "a" }] })
    speaker.spoken[0]!.onError("synthesis-failed")
    expect(sent).toEqual([{ type: "zuruf.output_text.played", item_id: "a", sentences: 1 }, { type: "zuruf.output_text.played", item_id: "a", done: true }])
    expect(reporter.speaking).toBe(false)
  })

  // vschroeter/Zuruf#471: after a cancel and an immediate new press the device saw both a
  // cancelled and a completed response.done. No timer: the events arrive in the order under test.
  describe("a cancelled and a completed response.done for one item (Zuruf#471)", () => {
    const done = (id: string, status: string) => ({ status, output: [{ type: "message", id }] })
    function setup() {
      const sent: Record<string, unknown>[] = []
      const speaker = new ManualSpeaker()
      const reporter = new PlaybackReporter(speaker, event => sent.push(event as Record<string, unknown>), () => {})
      const played = () => sent.filter(event => event.type === "zuruf.output_text.played").map(event => `${event.item_id}:${event.done ? "done" : event.sentences}`)
      return { sent, speaker, reporter, played }
    }

    it("cancelled first, completed late: the cut item never reports done and the next item does", () => {
      const { speaker, reporter, played } = setup()
      reporter.sentence({ type: "response.output_text.delta", item_id: "a", delta: "Eins." })
      reporter.responseDone(done("a", "cancelled"))
      expect(speaker.cancelled).toBe(1)
      // The press that follows the cancel at once: a new answer starts.
      reporter.sentence({ type: "response.output_text.delta", item_id: "b", delta: "Neu." })
      reporter.responseDone(done("a", "completed")) // the extra event
      speaker.spoken[0]!.onEnd() // the cut sentence ends late
      expect(played()).toEqual([])
      expect(speaker.cancelled).toBe(1)
      expect(speaker.spoken.map(item => item.text)).toEqual(["Eins.", "Neu."])
      reporter.responseDone(done("b", "completed"))
      speaker.spoken[1]!.onEnd()
      expect(played()).toEqual(["b:1", "b:done"])
    })

    it("completed first, cancelled late: done goes once and the next item's speech is not cut", () => {
      const { speaker, reporter, played } = setup()
      reporter.sentence({ type: "response.output_text.delta", item_id: "a", delta: "Eins." })
      reporter.responseDone(done("a", "completed"))
      speaker.spoken[0]!.onEnd()
      expect(played()).toEqual(["a:1", "a:done"])
      reporter.sentence({ type: "response.output_text.delta", item_id: "b", delta: "Neu." })
      reporter.responseDone(done("a", "cancelled")) // the extra event
      expect(speaker.cancelled).toBe(0)
      reporter.responseDone(done("b", "completed"))
      speaker.spoken[1]!.onEnd()
      expect(played()).toEqual(["a:1", "a:done", "b:1", "b:done"])
    })
  })
})
