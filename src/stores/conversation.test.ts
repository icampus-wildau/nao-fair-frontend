import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import { Emitter, type ZurufClientEvents, type ZurufClientOptions } from "zuruf-client"
import { useConversation, useOperatorClientFactory } from "./conversation"

class FakeClient extends Emitter<ZurufClientEvents> {
  closed = false
  constructor(readonly url: string, readonly options: ZurufClientOptions) {
    super()
  }
  connect() {
    return new Promise<never>(() => {})
  }
  close() {
    this.closed = true
  }
  join(history: { role: string; content: string }[], turn: unknown = null) {
    this.emit("ready", {
      type: "ready",
      snapshot: { display_state: "idle", history: history.map((entry) => ({ ...entry, source: null, interrupted: false })), turn },
      session: {},
    } as never)
  }
  event(kind: string, turnId: string | null, text = "", extra: Record<string, unknown> = {}) {
    this.emit("event", { type: "event", kind, turn_id: turnId, state: "running", phase: "idle", audio_input_active: false, source: null, text, ...extra } as never)
  }
  drop(final = false) {
    this.emit("close", { code: 1006, reason: "", error: null, wasReady: true, final, reconnectIn: final ? null : 500 })
  }
}

const clients: FakeClient[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  clients.length = 0
  vi.stubGlobal("location", { protocol: "http:", hostname: "127.0.0.1", host: "127.0.0.1:4183", port: "4183" })
  useOperatorClientFactory((url, options) => {
    const client = new FakeClient(url, options)
    clients.push(client)
    return client as never
  })
})

afterEach(() => {
  useOperatorClientFactory(null)
  vi.unstubAllGlobals()
})

const texts = () => useConversation().lines.map((line) => `${line.speaker}:${line.text}`)

describe("conversation store", () => {
  it("joins Fair's operator channel as control, keyed by the Zuruf session", () => {
    const store = useConversation()
    store.follow("s1")
    expect(clients).toHaveLength(1)
    expect(clients[0].url).toBe("ws://127.0.0.1:4183/api/zuruf")
    expect(clients[0].options.role).toBe("control")
    expect(store.channel).toBe("joining")
    clients[0].join([{ role: "user", content: "Hallo" }, { role: "assistant", content: "Hi" }])
    expect(store.channel).toBe("open")
    expect(texts()).toEqual(["visitor:Hallo", "nao:Hi"])

    store.follow("s1") // the same session keeps its client
    expect(clients).toHaveLength(1)
  })

  it("a new session or none drops the client, the lines and the turn; late events of the old one are ignored", () => {
    const store = useConversation()
    store.follow("s1")
    const first = clients[0]
    first.join([{ role: "user", content: "Alt" }, { role: "assistant", content: "Alt" }])
    first.event("transcript", "t1", "läuft", { details: { revision: 0 } })
    store.follow("s2")
    expect(first.closed).toBe(true)
    expect(texts()).toEqual([])
    first.event("response_completed", "t1", "zu spät")
    first.join([{ role: "user", content: "Alt" }])
    expect(texts()).toEqual([])
    clients[1].join([])
    expect(store.channel).toBe("open")
    store.follow(null)
    expect(clients[1].closed).toBe(true)
    expect(store.channel).toBe("none")
    expect(texts()).toEqual([])
  })

  it("no session yet (503) or a dropped socket is waiting, not an error; the next ready reconciles", () => {
    const store = useConversation()
    store.follow("s1")
    const client = clients[0]
    client.drop()
    expect(store.channel).toBe("waiting")
    expect(store.state.error).toBeNull()
    client.join([{ role: "user", content: "Hallo" }, { role: "assistant", content: "Hi" }])
    client.event("transcript", "t2", "Und", { details: { revision: 0 } })
    client.drop()
    expect(texts()).toEqual(["visitor:Hallo", "nao:Hi"]) // the stale running turn is gone
    client.join([{ role: "user", content: "Hallo" }, { role: "assistant", content: "Hi" }])
    client.join([{ role: "user", content: "Hallo" }, { role: "assistant", content: "Hi" }])
    expect(texts()).toEqual(["visitor:Hallo", "nao:Hi"])
  })
})
