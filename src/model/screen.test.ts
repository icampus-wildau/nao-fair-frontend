import { describe, expect, it } from "vitest"
import { addressEdited, addressFromPicture, knownRobotsMatching, type AddressField } from "./drafts"
import { clearActivePress, initialScreen, reduce, viewOf, type ScreenState } from "./screen"
import { TRIGGER_IDS } from "./triggers"
import type { Applied, Picture, ServerMessage, TriggerBinding } from "./types"

function binding(action: string | null): TriggerBinding {
  const gesture = { action, phrase: "", voice: null, motion: null, enabled: true, delivery: "plain" as const, yield_next: true }
  const empty = { action: null, phrase: "", voice: null, motion: null, enabled: true, delivery: "plain" as const, yield_next: true }
  return { tap: gesture, double_tap: empty, long_press: { ...empty } }
}

function applied(): Applied {
  return {
    revision: 3,
    volume: 60,
    speech_speed: 100,
    tts_language: "de",
    posture: "Stand",
    microphone_enabled: true,
    stt_enabled: true,
    llm_enabled: true,
    listen_seconds: 3,
    history_reset_seconds: 30,
    response_timeout_seconds: 20,
    follow_up_delay_seconds: 0.3,
    llm_model: "server-model",
    temperature: 0.2,
    max_tokens: 300,
    region: "eu-west",
    endpointing_seconds: 0.5,
    max_utterance_seconds: 12,
    audio_enhancer: false,
    language: "de",
    system_prompt_id: "prompt-1",
    knowledge_ids: [],
    local_context_id: null,
    personality_id: null,
    tts_replacements: [],
    stt_vocabulary: [],
    autostart_enabled: true,
    dialogs: [],
    active_dialog_id: null,
    triggers: {
      front_head: binding("toggle_conversation"),
      middle_head: binding(null),
      rear_head: binding("stop_and_clear"),
      left_hand: binding(null),
      right_hand: binding(null),
      left_bumper: binding("wave"),
      right_bumper: binding("wave"),
    },
  }
}

function picture(partial: Partial<Picture> & Pick<Picture, "connection">): Picture {
  return {
    type: "picture",
    sequence: partial.sequence ?? 1,
    applied: partial.applied ?? applied(),
    active_setup_id: partial.active_setup_id ?? null,
    ...partial,
  }
}

function feed(state: ScreenState, ...messages: ServerMessage[]): ScreenState {
  return messages.reduce(reduce, state)
}

const CONNECTED = { state: "connected" as const, address: "10.0.0.8", name: "NAO-Messe", failure: null }

describe("screen model", () => {
  it("keeps the Zuruf session when the robot changes the autostart switch", () => {
    const state = reduce(initialScreen(), picture({ connection: CONNECTED, zuruf_session: { id: "s1" } }))
    const updated = reduce(state, {
      type: "config.applied", applied: { ...applied(), autostart_enabled: false }, active_setup_id: null,
    })
    expect(updated.zurufSession).toEqual({ id: "s1" })
    expect(updated.applied?.autostart_enabled).toBe(false)
  })

  it("starts from a disconnected picture with hardware off, no session and no press", () => {
    const state = reduce(
      initialScreen(),
      picture({ connection: { state: "disconnected", address: null, name: null, failure: null } }),
    )
    const view = viewOf(state)
    expect(state.zurufSession).toBeNull()
    expect(view.hardwareEnabled).toBe(false)
    expect(view.robotName).toBeNull()
    expect(view.triggers.map((row) => row.pressed)).toEqual(TRIGGER_IDS.map(() => false))
  })

  it("names the session from the picture and from zuruf.session, and shows one press", () => {
    let state = reduce(
      initialScreen(),
      picture({ sequence: 1, connection: { state: "disconnected", address: "10.0.0.8", name: "should-hide", failure: "Port zu" } }),
    )
    expect(viewOf(state).hardwareEnabled).toBe(false)

    state = reduce(state, picture({ sequence: 2, connection: CONNECTED, zuruf_session: null }))
    expect(state.zurufSession).toBeNull()
    expect(viewOf(state).hardwareEnabled).toBe(true)
    expect(viewOf(state).robotName).toBe("NAO-Messe")

    state = feed(
      state,
      { type: "zuruf.session", session: { id: "first" } },
      { type: "sensor.pressed", sensor_id: "front_head", timestamp: "2026-05-14T14:23:30" },
    )
    expect(state.zurufSession).toEqual({ id: "first" })
    const view = viewOf(state)
    expect(view.triggers.find((row) => row.id === "front_head")?.pressed).toBe(true)
    expect(view.triggers.filter((row) => row.pressed).map((row) => row.id)).toEqual(["front_head"])

    const afterFlash = clearActivePress(state, "front_head")
    const faded = viewOf(afterFlash)
    expect(faded.triggers.find((row) => row.id === "front_head")?.pressed).toBe(false)
    expect(faded.triggers.find((row) => row.id === "front_head")?.pressedAt).toBe("2026-05-14T14:23:30")

    // A replaced session gets a new id; a picture after a reconnect names the current one.
    state = reduce(state, { type: "zuruf.session", session: { id: "second" } })
    expect(state.zurufSession).toEqual({ id: "second" })
    const replaced = reduce(state, picture({ sequence: 3, connection: CONNECTED, zuruf_session: { id: "third" } }))
    expect(replaced.zurufSession).toEqual({ id: "third" })
    expect(viewOf(replaced).triggers.every((row) => !row.pressed)).toBe(true)
  })

  it("ignores the old relay events: lines and display state come from the operator channel", () => {
    const state = reduce(initialScreen(), picture({ connection: CONNECTED, zuruf_session: { id: "s1" } }))
    const relay = [
      { type: "conversation.state_changed", state: "speaking" },
      { type: "transcript.message", id: "v1", speaker: "visitor", text: "Hallo", timestamp: "" },
      { type: "transcript.replaced", sequence: 8, lines: [] },
    ] as unknown as ServerMessage[]
    expect(feed(state, ...relay)).toEqual(state)
    expect(Object.keys(viewOf(state))).not.toContain("transcript")
  })

  it("drops the session and the presses when the robot disconnects", () => {
    let state = reduce(initialScreen(), picture({ connection: CONNECTED, zuruf_session: { id: "s1" } }))
    state = reduce(state, { type: "sensor.pressed", sensor_id: "left_bumper", timestamp: "2026-05-14T14:24:01" })
    expect(viewOf(state).hardwareEnabled).toBe(true)

    const lost = reduce(state, {
      type: "connection.changed",
      connection: { state: "disconnected", address: "10.0.0.8", name: null, failure: "NAOqi weg" },
    })
    expect(lost.zurufSession).toBeNull()

    state = reduce(
      state,
      picture({ connection: { state: "disconnected", address: "10.0.0.8", name: "NAO-Messe", failure: "NAOqi weg" }, zuruf_session: null }),
    )
    const view = viewOf(state)
    expect(state.zurufSession).toBeNull()
    expect(view.hardwareEnabled).toBe(false)
    expect(view.robotName).toBeNull()
    expect(view.failure).toBe("NAOqi weg")
    expect(view.triggers.every((row) => row.pressed === false)).toBe(true)
  })
})

describe("address field", () => {
  const filled: AddressField = { value: "10.0.0.8", dirty: false }

  it("fills from the picture address", () => {
    const next = addressFromPicture({ value: "", dirty: false }, "10.1.2.3", "10.0.0.8")
    expect(next).toEqual({ value: "10.1.2.3", dirty: false })
  })

  it("uses the newest known robot when the picture has no address", () => {
    const next = addressFromPicture({ value: "", dirty: false }, null, "10.1.2.3")
    expect(next).toEqual({ value: "10.1.2.3", dirty: false })
  })

  it("keeps a typed draft when a picture arrives", () => {
    const typed = addressEdited(filled, "10.9.9.9")
    expect(typed).toEqual({ value: "10.9.9.9", dirty: true })
    expect(addressFromPicture(typed, null, "10.0.0.8")).toEqual(typed)
    expect(addressFromPicture(typed, "10.0.0.8")).toEqual(typed)
  })

  it("leaves a cleared field empty until a picture brings an address", () => {
    const cleared = addressEdited(filled, "")
    expect(cleared).toEqual({ value: "", dirty: true })
    expect(addressFromPicture(cleared, null, "10.0.0.8")).toEqual({ value: "", dirty: true })
    expect(addressFromPicture(cleared, "10.4.4.4", "10.0.0.8")).toEqual({ value: "10.4.4.4", dirty: false })
  })
})

describe("known robots", () => {
  const robots = [
    { address: "10.0.0.8", name: "Ada" },
    { address: "10.1.2.3", name: "Milo" },
  ]

  it("matches part of the address or the name", () => {
    expect(knownRobotsMatching(robots, "")).toEqual(robots)
    expect(knownRobotsMatching(robots, "0.8")).toEqual([robots[0]])
    expect(knownRobotsMatching(robots, "mil")).toEqual([robots[1]])
    expect(knownRobotsMatching(robots, "10.")).toEqual(robots)
  })
})

describe("service warnings", () => {
  it("shows a missing bridge and a silent autostart only while connected", () => {
    const connected = reduce(
      initialScreen(),
      picture({
        connection: { state: "connected", address: "192.0.2.10", name: "Milo", failure: null },
        bridge_ready: false,
        autostart_answering: false,
      }),
    )
    expect(viewOf(connected).bridgeReady).toBe(false)
    expect(viewOf(connected).autostartAnswering).toBe(false)
    const answered = reduce(connected, { type: "autostart.answering", answering: true })
    const ready = reduce(answered, { type: "bridge.changed", ready: true })
    expect(viewOf(ready).bridgeReady).toBe(true)
    expect(viewOf(ready).autostartAnswering).toBe(true)
    const disconnected = reduce(ready, {
      type: "connection.changed",
      connection: { state: "disconnected", address: "192.0.2.10", name: null, failure: null },
    })
    expect(viewOf(disconnected).bridgeReady).toBeNull()
    expect(viewOf(disconnected).autostartAnswering).toBeNull()
  })
})
