/**
 * Migration baseline for the operator window (epic vschroeter/Zuruf#62, ticket A1).
 *
 * Synthetic pictures and events only: no network, no server, no visitor content.
 * Each test names its owning ticket and whether the migration keeps (RETAINED)
 * or replaces (REPLACED) the assertion. The map is in the server repository,
 * docs/migration-baseline.md. These tests pin the window's reaction to reports,
 * not the old pipeline.
 *
 * D2 (vschroeter/Zuruf#494) moved the lines and the display state to Zuruf's operator
 * channel: the transcript assertions now run against `model/conversation.ts`, fed with
 * the snapshot and events `zuruf-client` delivers. Fair's relay events are gone.
 */
import { describe, expect, it } from "vitest"
import type { SessionEvent } from "zuruf-client"
import { applyConversationEvent, conversationLines, emptyConversation, joinConversation, type Conversation } from "./conversation"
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

function picture(partial: Partial<Picture> & Pick<Picture, "connection">): Picture {
  return { type: "picture", sequence: 1, applied: applied(), active_setup_id: null, ...partial }
}

const connected = { state: "connected" as const, address: "192.0.2.10", name: "Milo", failure: null }
const disconnected = { state: "disconnected" as const, address: "192.0.2.10", name: null, failure: null }

function feed(state: ScreenState, ...messages: ServerMessage[]): ScreenState {
  return messages.reduce(reduce, state)
}

function event(kind: string, turnId: string | null, text = "", extra: Partial<SessionEvent> = {}): SessionEvent {
  return { type: "event", kind, turn_id: turnId, state: "running", phase: "idle", audio_input_active: false, source: null, text, ...extra } as SessionEvent
}

const said = (state: Conversation) => conversationLines(state).map((item) => `${item.speaker}:${item.text}`)

function talking(): Conversation {
  return joinConversation(emptyConversation("s1"), {
    snapshot: {
      display_state: "speaking",
      history: [
        { role: "user", content: "Frage", source: "operator", interrupted: false },
        { role: "assistant", content: "Antwort", source: null, interrupted: false },
      ],
    },
  })
}

describe("baseline: transcript and Apply", () => {
  it("D2 REPLACED: a robot or language Apply clears the visible lines through Zuruf's history_cleared", () => {
    // Decision #478: Fair's Apply calls clear_history(); every window sees history_cleared.
    const next = applyConversationEvent(talking(), event("history_cleared", null, "api", { display_state: "idle" }))
    expect(said(next)).toEqual([])
    expect(next.displayState).toBe("idle")
  })

  it("B3 RETAINED: a slider or interaction config.applied leaves the conversation alone", () => {
    const state = reduce(initialScreen(), picture({ connection: connected, zuruf_session: { id: "s1" } }))
    const next = reduce(state, { type: "config.applied", applied: applied(4, { volume: 41 }), active_setup_id: null })
    expect(next.zurufSession).toEqual({ id: "s1" })
    expect(said(talking())).toEqual(["visitor:Frage", "nao:Antwort"])
  })

  it("D2 REPLACED: a replayed delivery does not repeat a line", () => {
    let state = applyConversationEvent(talking(), event("transcript", "t2", "Noch was?", { details: { revision: 0 } }))
    state = applyConversationEvent(state, event("response_completed", "t2", "Ja."))
    state = applyConversationEvent(state, event("delivery_completed", "t2"))
    state = applyConversationEvent(state, event("delivery_completed", "t2"))
    expect(said(state)).toEqual(["visitor:Frage", "nao:Antwort", "visitor:Noch was?", "nao:Ja."])
  })

  it("D2 REPLACED: a rejoin replaces the lines with Zuruf's snapshot", () => {
    const rejoined = joinConversation(talking(), {
      snapshot: { display_state: "idle", history: [{ role: "assistant", content: "Antwort", source: null, interrupted: false }] },
    })
    expect(said(rejoined)).toEqual(["nao:Antwort"])
    expect(rejoined.displayState).toBe("idle")
  })
})

describe("baseline: interruption and disconnect", () => {
  it("D2 REPLACED: the four display states follow Zuruf's events in order", () => {
    let state = joinConversation(emptyConversation("s1"), { snapshot: { display_state: "idle" } })
    const seen: string[] = []
    for (const next of ["listening", "thinking", "speaking", "idle"] as const) {
      state = applyConversationEvent(state, event("phase", null, "", { display_state: next }))
      seen.push(state.displayState)
    }
    expect(seen).toEqual(["listening", "thinking", "speaking", "idle"])
  })

  it("D2 RETAINED: a connection loss drops the session, presses and hardware", () => {
    const state = feed(
      reduce(initialScreen(), picture({ connection: connected, zuruf_session: { id: "s1" } })),
      { type: "sensor.pressed", sensor_id: "front_head", timestamp: "2026-05-14T14:23:30" },
      { type: "connection.changed", connection: disconnected },
    )
    const view = viewOf(state)
    expect(state.zurufSession).toBeNull()
    expect(view.hardwareEnabled).toBe(false)
    expect(view.triggers.every((row) => !row.pressed)).toBe(true)
    // The conversation store starts from an empty copy for no session.
    expect(said(emptyConversation(null))).toEqual([])
  })

  it("D2 REPLACED: a late event of a turn that ended is ignored", () => {
    let state = applyConversationEvent(talking(), event("interrupted", "t9", "manual"))
    state = applyConversationEvent(state, event("response", "t9", "zu spät"))
    expect(said(state)).toEqual(["visitor:Frage", "nao:Antwort"])
  })

  it("D2 RETAINED: a picture after a lost connection names no session", () => {
    const state = reduce(initialScreen(), picture({ connection: { ...disconnected, failure: "connection lost" } }))
    expect(state.zurufSession).toBeNull()
  })
})

describe("baseline: stale revision", () => {
  it("D2 INVERTED: the reducer ignores a config.applied older than the shown revision", () => {
    const newer = reduce(initialScreen(), picture({ connection: disconnected, applied: applied(5) }))
    const next = reduce(newer, { type: "config.applied", applied: applied(4), active_setup_id: null })
    expect(next.applied?.revision).toBe(5)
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
