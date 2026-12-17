import { describe, expect, it } from "vitest"
import type { HistoryEntry, SessionEvent } from "zuruf-client"
import {
  applyConversationEvent,
  conversationLines,
  displayLabel,
  emptyConversation,
  errorMessage,
  joinConversation,
  leaveConversation,
  type Conversation,
} from "./conversation"

function event(kind: string, turnId: string | null, text = "", extra: Partial<SessionEvent> = {}): SessionEvent {
  return { type: "event", kind, turn_id: turnId, state: "running", phase: "idle", audio_input_active: false, source: null, text, ...extra } as SessionEvent
}

function play(state: Conversation, ...events: SessionEvent[]): Conversation {
  return events.reduce(applyConversationEvent, state)
}

const said = (state: Conversation) => conversationLines(state).map((line) => `${line.speaker}:${line.text}${line.pending ? "…" : ""}${line.cut ? " [cut]" : ""}`)
const user = (content: string): HistoryEntry => ({ role: "user", content, source: "websocket", interrupted: false })
const assistant = (content: string, interrupted = false): HistoryEntry => ({ role: "assistant", content, source: null, interrupted })

function joined(history: HistoryEntry[] = [], extra: Record<string, unknown> = {}): Conversation {
  return joinConversation(emptyConversation("s1"), { snapshot: { display_state: "idle", history, ...extra }, session: { history_turns: 20 } })
}

/** One answered turn: transcript, commit, answer, delivery. */
function answered(turn: string, question: string, answer: string): SessionEvent[] {
  return [
    event("transcript", turn, question, { details: { revision: 0 }, display_state: "listening" }),
    event("committed", turn, question, { details: { revision: 0 }, display_state: "thinking" }),
    event("response", turn, answer),
    event("speaking", turn, answer, { display_state: "speaking", details: { kind: "answer" } }),
    event("response_completed", turn, answer),
    // Zuruf sends turn_finished before delivery_completed (seen at 5eb87027).
    event("turn_finished", turn),
    event("delivery_completed", turn, "", { display_state: "listening" }),
  ]
}

describe("conversation from the operator channel", () => {
  it("joins in flight: the snapshot's history and running turn show at once", () => {
    const state = joinConversation(emptyConversation("s1"), {
      snapshot: {
        display_state: "thinking",
        history: [user("Hallo"), assistant("Hallo, ich bin NAO."), { role: "system", content: "intern", source: null, interrupted: false }],
        turn: { turn_id: "t2", kind: "audio", transcript: "Wo ist die Mensa?", answer: "Die Mensa", revision: 1, committed_revision: 1, client: null },
      },
    })
    expect(state.displayState).toBe("thinking")
    expect(said(state)).toEqual(["visitor:Hallo", "nao:Hallo, ich bin NAO.", "visitor:Wo ist die Mensa?…", "nao:Die Mensa…"])
    // The turn goes on after the join and lands in the history once.
    const done = play(state, event("response_completed", "t2", "Die Mensa ist im Haus 9."), event("delivery_completed", "t2"))
    expect(said(done)).toEqual(["visitor:Hallo", "nao:Hallo, ich bin NAO.", "visitor:Wo ist die Mensa?", "nao:Die Mensa ist im Haus 9."])
  })

  it("revised text: the highest revision wins and a lower one never comes back", () => {
    const state = play(
      joined(),
      event("interim_transcript", "t1", "Wo is", { details: { revision: 0 } }),
      event("transcript", "t1", "Wo ist", { details: { revision: 0 } }),
      event("transcript", "t1", "Wo ist die Mensa", { details: { revision: 1 } }),
      event("transcript", "t1", "Wo ist", { details: { revision: 0 } }),
      event("interim_transcript", "t1", "Wo", { details: { revision: 1 } }),
    )
    expect(said(state)).toEqual(["visitor:Wo ist die Mensa…"])
  })

  it("interim text is only shown, never a line of the history, and has no other effect", () => {
    const before = joined([user("Hallo"), assistant("Hi")])
    const state = play(before, event("interim_transcript", "t1", "Stopp", { details: { revision: 0 } }))
    expect(state.history).toEqual(before.history)
    expect(state.transient).toEqual([])
    expect(said(state).at(-1)).toBe("visitor:Stopp…")
    expect(said(play(state, event("no_speech", "t1")))).toEqual(["visitor:Hallo", "nao:Hi"])
  })

  it("late resume: the dropped answer goes, the new revision's text and answer stay", () => {
    const state = play(
      joined(),
      event("transcript", "t1", "Wie spät", { details: { revision: 0 } }),
      event("committed", "t1", "Wie spät", { details: { revision: 0 } }),
      event("response", "t1", "Was meinst"),
      event("turn_reopened", "t1", "", { details: { revision: 1, cause: "late_resume" } }),
      event("transcript", "t1", "Wie spät ist es", { details: { revision: 1 } }),
    )
    expect(said(state)).toEqual(["visitor:Wie spät ist es…"])
    const done = play(
      state,
      event("committed", "t1", "Wie spät", { details: { revision: 0 } }), // late, older revision
      event("committed", "t1", "Wie spät ist es", { details: { revision: 1 } }),
      event("response_completed", "t1", "Zehn Uhr."),
      event("delivery_completed", "t1"),
    )
    expect(said(done)).toEqual(["visitor:Wie spät ist es", "nao:Zehn Uhr."])
  })

  it("cut answer: an interrupted turn keeps what sounded, marked as cut", () => {
    const state = play(
      joined(),
      event("transcript", "t1", "Erzähl was", { details: { revision: 0 } }),
      event("committed", "t1", "Erzähl was", { details: { revision: 0 } }),
      event("response", "t1", "Es war einmal. Ein Roboter. Der sprach."),
      event("speaking", "t1", "Es war einmal.", { details: { kind: "answer" } }),
      event("speaking", "t1", "Ein Roboter.", { details: { kind: "answer" } }),
      event("interrupted", "t1", "manual", { display_state: "idle" }),
    )
    expect(said(state)).toEqual(["visitor:Erzähl was", "nao:Es war einmal. Ein Roboter. [cut]"])
    // An interrupt before anything sounded leaves no line.
    const silent = play(joined(), event("transcript", "t2", "Hallo", { details: { revision: 0 } }), event("interrupted", "t2", "manual"))
    expect(said(silent)).toEqual([])
    // Zuruf's own copy arrives with the next ready and replaces ours.
    const rejoined = joinConversation(state, { snapshot: { history: [user("Erzähl was"), assistant("Es war einmal. Ein Roboter.", true)] } })
    expect(said(rejoined)).toEqual(["visitor:Erzähl was", "nao:Es war einmal. Ein Roboter. [cut]"])
  })

  it("repeated reconnects never duplicate lines and drop lines Zuruf does not have", () => {
    let state = play(joined(), ...answered("t1", "Hallo", "Hi"))
    state = play(state, event("transcribed", "t2", "Nur Text"))
    expect(said(state)).toEqual(["visitor:Hallo", "nao:Hi", "visitor:Nur Text"])
    const snapshot = { snapshot: { display_state: "idle", history: [user("Hallo"), assistant("Hi")] } }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      state = joinConversation(leaveConversation(state), snapshot)
      expect(said(state)).toEqual(["visitor:Hallo", "nao:Hi"])
    }
    expect(new Set(conversationLines(state).map((line) => line.id)).size).toBe(2)
  })

  it("clear during generation: lines go and the running turn's answer is never stored", () => {
    let state = play(
      joined([user("Hallo"), assistant("Hi")]),
      event("transcript", "t1", "Noch eine Frage", { details: { revision: 0 } }),
      event("committed", "t1", "Noch eine Frage", { details: { revision: 0 } }),
      event("response", "t1", "Gern"),
      event("history_cleared", null, "api", { display_state: "idle" }),
    )
    expect(said(state)).toEqual([])
    state = play(state, event("response_completed", "t1", "Gern."), event("delivery_completed", "t1"))
    expect(said(state)).toEqual([])
    state = play(state, ...answered("t2", "Neu", "Ja"))
    expect(said(state)).toEqual(["visitor:Neu", "nao:Ja"])
  })

  it("late old events: an ended turn, an older snapshot turn and a replayed delivery change nothing", () => {
    let state = play(joined(), ...answered("t1", "Hallo", "Hi"))
    state = play(
      state,
      event("response", "t1", "noch mehr"),
      event("transcript", "t1", "anders", { details: { revision: 5 } }),
      event("delivery_completed", "t1"),
      event("turn_finished", "t1"),
    )
    expect(said(state)).toEqual(["visitor:Hallo", "nao:Hi"])
    const stale = joinConversation(state, {
      snapshot: { history: [user("Hallo"), assistant("Hi")], turn: { turn_id: "t1", kind: "audio", transcript: "Hallo", answer: "Hi", client: null } },
    })
    expect(said(stale)).toEqual(["visitor:Hallo", "nao:Hi"])
  })

  it("transcription only (LLM off) shows the visitor's line until the next ready", () => {
    const state = play(joined(), event("transcript", "t1", "Notiz", { details: { revision: 0 } }), event("transcribed", "t1", "Notiz"))
    expect(said(state)).toEqual(["visitor:Notiz"])
    expect(state.history).toEqual([])
  })

  it("four display states, follow-up, level and errors in German", () => {
    let state = joined()
    expect(displayLabel(state)).toBe("Schläft")
    state = play(state, event("follow_up_opened", null, "", { display_state: "listening", details: { seconds: 4 } }))
    expect(state.followUp).toBe(true)
    expect(displayLabel(state)).toBe("Hört zu (Rückfrage)")
    state = play(state, event("input_level", null, "", { details: { rms_dbfs: -30, peak_dbfs: -20, vad_probability: 0.8, gate_open: true } }))
    expect(state.level).toEqual({ rms: -30, peak: -20, vad: 0.8, gate: true })
    state = play(state, event("input_level", null, "", { details: { rms_dbfs: -40, peak_dbfs: -35, vad_probability: null, gate_open: false } }))
    expect(state.level).toEqual({ rms: -40, peak: -35, vad: null, gate: false })
    state = play(state, event("input_level", null, "", { details: { rms_dbfs: -30 } }))
    expect(state.level).toEqual({ rms: -30, peak: -30, vad: null, gate: false })
    state = play(state, event("input_level", null, "", { details: {} }))
    expect(state.level).toBeNull()
    state = play(state, event("input_level", null, "", { details: { rms_dbfs: -30, peak_dbfs: -20 } }))
    state = play(state, event("follow_up_closed", null, "timeout", { display_state: "idle" }))
    expect(state.followUp).toBe(false)
    state = play(state, event("audio_source", null, "unavailable", { details: { reason: "input_paused" } }))
    expect(state.input).toBe("Das Mikrofon ist ausgeschaltet.")
    state = play(state, event("audio_source", null, "available"))
    expect(state.input).toBeNull()
    state = play(state, event("transcript", "t1", "Hallo", { details: { revision: 0 } }), event("error", "t1", "stt_connection"))
    expect(state.error).toBe("Die Verbindung zur Spracherkennung ist abgebrochen.")
    expect(said(state)).toEqual([])
    expect(errorMessage("openai_auth")).toBe("Der Schlüssel eines Sprachdienstes wurde abgelehnt.")
    expect(errorMessage("configuration_failed")).toContain("nicht übernommen")
    expect(errorMessage("x_unknown")).toBe("Fehler im Gespräch (x_unknown).")
    for (const shown of ["listening", "thinking", "speaking"] as const) {
      state = play(state, event("phase", null, "", { display_state: shown }))
      expect(state.displayState).toBe(shown)
    }
  })

  it("a failed apply keeps the running turn", () => {
    const state = play(
      joined(),
      event("transcript", "t1", "Hallo", { details: { revision: 0 } }),
      event("error", "t1", "configuration_failed"),
      event("response_completed", "t1", "Hi"),
      event("delivery_completed", "t1"),
    )
    expect(said(state)).toEqual(["visitor:Hallo", "nao:Hi"])
  })

  it("scripted lines (phrase, dialog, announcement) show as NAO lines, live and from the snapshot", () => {
    const scripted = (content: string, source: string): HistoryEntry => ({ role: "assistant", content, source, interrupted: false })
    const live = play(
      joined(),
      event("external_speech_started", null, "", { source: "phrase", display_state: "speaking" }),
      event("external_speech_ended", null, "Willkommen am Stand!", { source: "phrase", details: { history: true, speaking: false } }),
      event("external_speech_started", null, "", { source: "dialog" }),
      // A line that never sounded stays out of the history and out of the window.
      event("external_speech_ended", null, "", { source: "dialog", details: { history: false, speaking: false } }),
      event("external_speech_ended", null, "Erste Zeile.", { source: "dialog", details: { history: true, speaking: false } }),
    )
    expect(said(live)).toEqual(["nao:Willkommen am Stand!", "nao:Erste Zeile."])
    const rejoined = joinConversation(live, { snapshot: { display_state: "idle", history: [scripted("Willkommen am Stand!", "phrase"), scripted("Von vorn.", "announcement")] } })
    expect(said(rejoined)).toEqual(["nao:Willkommen am Stand!", "nao:Von vorn."])
    expect(said(play(rejoined, event("history_cleared", null, "api")))).toEqual([])
  })
})
