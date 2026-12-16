import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPinia, setActivePinia } from "pinia"
import { useConsole } from "./console"
import { TRIGGER_IDS } from "../model/triggers"
import type { Applied, TriggerBinding } from "../model/types"

// D3 (vschroeter/Zuruf#495): Apply against a stale revision and the drafts around it.
// Synthetic state only; `fetch` is a stub for the server's HTTP API.

const gesture = { action: null, phrase: "", voice: null, motion: null, enabled: true, delivery: "plain" as const, yield_next: true }
const empty: TriggerBinding = { tap: gesture, double_tap: { ...gesture }, long_press: { ...gesture } }

function applied(revision: number, overrides: Partial<Applied> = {}): Applied {
  return {
    revision, volume: 60, speech_speed: 100, tts_language: "de", posture: "Stand",
    microphone_enabled: true, stt_enabled: true, llm_enabled: true,
    listen_seconds: 3, history_reset_seconds: 30, response_timeout_seconds: 20, follow_up_delay_seconds: 0.3,
    llm_model: "synthetic-model", temperature: null, max_tokens: null, region: "eu-west",
    endpointing_seconds: 0.5, max_utterance_seconds: 12, audio_enhancer: false, language: "de",
    system_prompt_id: null, knowledge_ids: [], local_context_id: null, personality_id: null,
    tts_replacements: [], stt_vocabulary: [], autostart_enabled: true, dialogs: [], active_dialog_id: null,
    triggers: Object.fromEntries(TRIGGER_IDS.map((id) => [id, empty])),
    ...overrides,
  } as unknown as Applied
}

interface Call { method: string; path: string; body: unknown }

function server(state: { applied: Applied; reply: (call: Call) => { status: number; body: unknown } | null }) {
  const calls: Call[] = []
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : null }
    calls.push(call)
    const reply = state.reply(call)
    const { status, body } = reply ?? (path === "/api/config/applied" ? { status: 200, body: { applied: state.applied } } : { status: 200, body: {} })
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  })
  return calls
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("location", { pathname: "/llm" })
  const items = new Map<string, string>()
  vi.stubGlobal("localStorage", { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) })
})

afterEach(() => vi.unstubAllGlobals())

describe("Apply against a stale revision", () => {
  it("answers 409 in German, keeps the dirty draft and rebases on the other window's state", async () => {
    const state = { applied: applied(5, { volume: 42 }), reply: (call: Call) => (call.path === "/api/config/apply" ? { status: 409, body: { detail: "revision mismatch" } } : null) }
    const calls = server(state)
    const store = useConsole()
    store.ingest({ type: "config.applied", applied: applied(4), active_setup_id: null })
    store.patchLlm({ llm_model: "mine" })
    expect(store.llmDirty).toBe(true)

    expect(await store.apply("llm")).toBe(false)

    expect(calls.find((call) => call.path === "/api/config/apply")?.body).toMatchObject({ screen: "llm", expected_revision: 4 })
    expect(store.feedback).toEqual({ ok: false, text: expect.stringContaining("anderen Fenster") })
    expect(store.feedback?.text).not.toContain("revision mismatch")
    expect(store.screen.applied?.revision).toBe(5)
    expect(store.llmDraft?.llm_model).toBe("mine")
    expect(store.llmDirty).toBe(true)
    // The other window's volume reached the clean robot draft.
    expect(store.robotDraft?.volume).toBe(42)
    expect(store.robotDirty).toBe(false)
  })

  it("applies the kept draft once the window knows the new revision", async () => {
    let stale = true
    const state = {
      applied: applied(5),
      reply: (call: Call) => {
        if (call.path !== "/api/config/apply") return null
        if (stale) { stale = false; return { status: 409, body: { detail: "revision mismatch" } } }
        return { status: 200, body: { applied: applied(6, { llm_model: "mine" }) } }
      },
    }
    const calls = server(state)
    const store = useConsole()
    store.ingest({ type: "config.applied", applied: applied(4), active_setup_id: null })
    store.patchLlm({ llm_model: "mine" })
    expect(await store.apply("llm")).toBe(false)
    expect(await store.apply("llm")).toBe(true)
    expect(calls.filter((call) => call.path === "/api/config/apply").map((call) => (call.body as { expected_revision: number }).expected_revision)).toEqual([4, 5])
    expect(store.llmDirty).toBe(false)
    expect(store.screen.applied?.revision).toBe(6)
  })

  it("does not say the other window applied when the server refused a value", async () => {
    server({ applied: applied(4), reply: (call) => (call.path === "/api/config/apply" ? { status: 422, body: { detail: "Temperatur: ungültig" } } : null) })
    const store = useConsole()
    store.ingest({ type: "config.applied", applied: applied(4), active_setup_id: null })
    store.patchLlm({ llm_model: "mine" })
    expect(await store.apply("llm")).toBe(false)
    expect(store.feedback?.text).toBe("Temperatur: ungültig")
    expect(store.screen.applied?.revision).toBe(4)
  })
})
