/**
 * Migration baseline for the operator window (epic vschroeter/Zuruf#62, ticket A1).
 *
 * Synthetic pictures and events only: no network, no server, no visitor content.
 * Each test names its owning ticket and whether the migration keeps (RETAINED)
 * or replaces (REPLACED) the assertion. The map is in the server repository,
 * docs/migration-baseline.md. These tests pin the window's reaction to reports,
 * not the old pipeline.
 */
import { describe, expect, it } from "vitest"
import { acceptAppliedDraft, reconcileDraft, robotDraftFrom, llmDraftFrom, sameJson } from "./drafts"
import { initialScreen, reduce, viewOf, type ScreenState } from "./screen"
import { TRIGGER_IDS } from "./triggers"
import type { Applied, Picture, ServerMessage, TriggerBinding } from "./types"

const gesture = { action: null, phrase: "", voice: null, motion: null, enabled: true, delivery: "plain" as const, yield_next: true }
const empty: TriggerBinding = { tap: gesture, double_tap: { ...gesture }, long_press: { ...gesture } }

function applied(revision = 3, overrides: Partial<Applied> = {}): Applied {
  const triggers = Object.fromEntries(TRIGGER_IDS.map((id) => [id, empty])) as Record<string, TriggerBinding>
  return {
    revision,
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
    llm_model: "synthetic-model",
    temperature: null,
    max_tokens: null,
    region: "eu-west",
    endpointing_seconds: 0.5,
    max_utterance_seconds: 12,
    audio_enhancer: false,
    language: "de",
    system_prompt_id: "prompt-1",
    knowledge_ids: ["k1", "k2", "k3"],
    local_context_id: null,
    personality_id: "personality-1",
    tts_replacements: [{ source: "NAO", replacement: "Nau", enabled: true }],
    stt_vocabulary: [{ term: "Telematik", enabled: true }],
    autostart_enabled: true,
    dialogs: [],
    active_dialog_id: null,
    triggers,
    ...overrides,
  } as unknown as Applied
}

const line = (id: string, speaker: "visitor" | "nao", text: string) => ({ id, speaker, text, timestamp: "2026-05-14T14:23:00" })

function picture(partial: Partial<Picture> & Pick<Picture, "connection" | "conversation_state" | "transcript">): Picture {
  return { type: "picture", sequence: 1, applied: applied(), active_setup_id: null, ...partial }
}

const connected = { state: "connected" as const, address: "192.0.2.10", name: "Milo", failure: null }
const disconnected = { state: "disconnected" as const, address: "192.0.2.10", name: null, failure: null }

function feed(state: ScreenState, ...messages: ServerMessage[]): ScreenState {
  return messages.reduce(reduce, state)
}

describe("baseline: transcript and Apply", () => {
  const speaking = () =>
    reduce(initialScreen(), picture({
      connection: connected,
      conversation_state: "speaking",
      transcript: [line("v1", "visitor", "Frage"), line("n1", "nao", "Antwort")],
    }))

  it("B3 INVERTED: a robot or language Apply clears the visible lines through the server's transcript.replaced", () => {
    // Decision #478, done in B3 (vschroeter/Zuruf#487): the server follows config.applied
    // with transcript.replaced and no lines; the reducer never clears on config.applied alone.
    const next = feed(
      speaking(),
      { type: "config.applied", applied: applied(4, { language: "en" }), active_setup_id: null },
      { type: "transcript.replaced", sequence: 3, lines: [] },
    )
    expect(viewOf(next).transcript).toEqual([])
  })

  it("B3 RETAINED: a slider or interaction config.applied alone keeps the visible lines", () => {
    const next = reduce(speaking(), { type: "config.applied", applied: applied(4, { volume: 41 }), active_setup_id: null })
    expect(viewOf(next).transcript.map((item) => item.id)).toEqual(["v1", "n1"])
  })

  it("D2 RETAINED: an explicit transcript.replaced with no lines empties the view", () => {
    const next = reduce(speaking(), { type: "transcript.replaced", sequence: 2, lines: [] })
    expect(viewOf(next).transcript).toEqual([])
  })

  it("D2 RETAINED: a duplicate line id is ignored, so a replayed event does not repeat a line", () => {
    const next = reduce(speaking(), { type: "transcript.message", ...line("n1", "nao", "Antwort") })
    expect(viewOf(next).transcript).toHaveLength(2)
  })

  it("D2 RETAINED: a rejoin replaces the lines with the server snapshot", () => {
    const rejoined = reduce(speaking(), picture({
      sequence: 9, connection: connected, conversation_state: "idle", transcript: [line("n1", "nao", "Antwort")],
    }))
    expect(viewOf(rejoined).transcript.map((item) => item.id)).toEqual(["n1"])
    expect(viewOf(rejoined).conversationState).toBe("idle")
  })
})

describe("baseline: interruption and disconnect", () => {
  it("D2 RETAINED: the four conversation states follow reports in order", () => {
    let state = reduce(initialScreen(), picture({ connection: connected, conversation_state: "idle", transcript: [] }))
    const seen: string[] = []
    for (const next of ["listening", "thinking", "speaking", "idle"] as const) {
      state = reduce(state, { type: "conversation.state_changed", state: next })
      seen.push(viewOf(state).conversationState)
    }
    expect(seen).toEqual(["listening", "thinking", "speaking", "idle"])
  })

  it("D2 RETAINED: a connection loss returns to idle, empties lines and presses, disables hardware", () => {
    const state = feed(
      reduce(initialScreen(), picture({ connection: connected, conversation_state: "speaking", transcript: [line("n1", "nao", "Antwort")] })),
      { type: "sensor.pressed", sensor_id: "front_head", timestamp: "2026-05-14T14:23:30" },
      { type: "connection.changed", connection: disconnected },
    )
    const view = viewOf(state)
    expect(view.conversationState).toBe("idle")
    expect(view.transcript).toEqual([])
    expect(view.hardwareEnabled).toBe(false)
    expect(view.triggers.every((row) => !row.pressed)).toBe(true)
  })

  it("D2 RETAINED: a late line or state report after disconnect is ignored", () => {
    const state = feed(
      reduce(initialScreen(), picture({ connection: disconnected, conversation_state: "idle", transcript: [] })),
      { type: "conversation.state_changed", state: "speaking" },
      { type: "transcript.message", ...line("late", "nao", "zu spät") },
    )
    expect(viewOf(state).conversationState).toBe("idle")
    expect(viewOf(state).transcript).toEqual([])
  })

  it("D2 RETAINED: a picture after a lost connection reports idle even if it still says speaking", () => {
    const state = reduce(initialScreen(), picture({
      connection: { ...disconnected, failure: "connection lost" }, conversation_state: "speaking", transcript: [],
    }))
    expect(viewOf(state).conversationState).toBe("idle")
  })
})

describe("baseline: stale revision", () => {
  it("D2 REPLACED: the reducer takes any config.applied, even an older revision", () => {
    // Today the store guards some paths by revision. D2 ignores stale events in one place.
    const newer = reduce(initialScreen(), picture({ connection: disconnected, conversation_state: "idle", transcript: [], applied: applied(5) }))
    const next = reduce(newer, { type: "config.applied", applied: applied(4), active_setup_id: null })
    expect(next.applied?.revision).toBe(4)
  })

  it("D3 RETAINED: a draft is compared with the applied state it was built from", () => {
    const base = applied(3)
    const moved = applied(4, { volume: 42, knowledge_ids: ["k1"] })
    expect(sameJson(llmDraftFrom(base), llmDraftFrom(base))).toBe(true)
    expect(sameJson(llmDraftFrom(base), llmDraftFrom(moved))).toBe(false)
    expect(robotDraftFrom(moved).volume).toBe(42)
  })
})

describe("baseline: clean and dirty window", () => {
  it("D3 RETAINED: a clean window follows the new applied state", () => {
    const result = reconcileDraft({ knowledge_ids: ["k1", "k2", "k3"] }, { knowledge_ids: ["k1"] }, false, false)
    expect(result).toEqual({ draft: { knowledge_ids: ["k1"] }, notice: false })
  })

  it("D3 RETAINED: a dirty window keeps its draft and shows a notice when another window applied", () => {
    const mine = { knowledge_ids: ["k3"] }
    const result = reconcileDraft(mine, { knowledge_ids: ["k1"] }, true, false)
    expect(result.draft).toBe(mine)
    expect(result.notice).toBe(true)
  })

  it("D3 RETAINED: the window that applied takes the result, dirty or not", () => {
    const result = reconcileDraft({ knowledge_ids: ["k3"] }, { knowledge_ids: ["k1"] }, true, true)
    expect(result).toEqual({ draft: { knowledge_ids: ["k1"] }, notice: false })
  })

  it("D3 RETAINED: an edit made while Apply was in flight is not overwritten", () => {
    const sent = { knowledge_ids: ["k1"], tts: "a" }
    const current = { knowledge_ids: ["k1", "k2"], tts: "a" }
    const stored = { knowledge_ids: ["k1"], tts: "a" }
    expect(acceptAppliedDraft(current, sent, stored).knowledge_ids).toEqual(["k1", "k2"])
  })
})
