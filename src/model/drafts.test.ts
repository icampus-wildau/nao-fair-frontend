import { describe, expect, it } from "vitest"
import { acceptAppliedDraft, sameJson, settingError, timingRange } from "./drafts"

describe("settings contract", () => {
  it("takes limits from the server's capabilities and falls back to the contract", () => {
    expect(timingRange({ follow_up_delay_seconds: { min: 0, max: 2, step: 0.1 } }, "follow_up_delay_seconds")).toEqual({ min: 0, max: 2, step: 0.1, integer: false })
    expect(timingRange(undefined, "max_utterance_seconds")).toEqual({ min: 5, max: 60, step: 1, integer: true })
    expect(timingRange(undefined, "listen_seconds").max).toBe(60)
  })

  it("rejects values outside the range or fractional whole numbers, never clamps", () => {
    const utterance = timingRange(undefined, "max_utterance_seconds")
    expect(settingError(utterance, 5, "Äußerung")).toBeNull()
    expect(settingError(utterance, 60, "Äußerung")).toBeNull()
    expect(settingError(utterance, 4, "Äußerung")).toContain("5 bis 60")
    expect(settingError(utterance, 10.5, "Äußerung")).toContain("ganze Zahl")
    expect(settingError(utterance, Number.NaN, "Äußerung")).toContain("Zahl")
    const unmute = timingRange(undefined, "follow_up_delay_seconds")
    expect(settingError(unmute, 2, "Pause")).toBeNull()
    expect(settingError(unmute, 2.1, "Pause")).toContain("0 bis 2")
  })
})

const clientLine = { id: "x", text: "Erster Satz", speaker: "nao" as const, delivery: "plain" as const, motion: null }
const serverLine = { speaker: "nao" as const, id: "x", text: "Erster Satz", delivery: "plain" as const, motion: null }

describe("sameJson", () => {
  it("treats a saved dialog line as the same draft when only the field order differs", () => {
    expect(sameJson([clientLine], [serverLine])).toBe(true)
    expect(sameJson([clientLine], [{ ...serverLine, text: "Zweiter Satz" }])).toBe(false)
  })
})

describe("acceptAppliedDraft", () => {
  const sent = {
    dialogs: [{ id: "d", name: " Dialog 1 ", wrap: true, idle_reset_secs: null, lines: [clientLine] }],
    active_dialog_id: "d",
  }
  const applied = {
    dialogs: [{ id: "d", name: "Dialog 1", wrap: true, idle_reset_secs: null, lines: [serverLine] }],
    active_dialog_id: "d",
  }

  it("adopts the stored dialog, including a trimmed name and server field order", () => {
    expect(acceptAppliedDraft(sent, sent, applied)).toEqual(applied)
  })

  it("keeps a line edited while Übernehmen was still in flight", () => {
    const current = {
      ...sent,
      dialogs: [{ ...sent.dialogs[0]!, lines: [{ ...clientLine, text: "Noch neuer" }] }],
    }
    expect(acceptAppliedDraft(current, sent, applied).dialogs[0]?.lines[0]?.text).toBe("Noch neuer")
  })

  it("leaves the draft in place when the stored dialog is not the one that was sent", () => {
    const stale = {
      ...applied,
      dialogs: [{ ...applied.dialogs[0]!, lines: [{ ...serverLine, text: "Alt" }] }],
    }
    expect(acceptAppliedDraft(sent, sent, stale).dialogs).toEqual(sent.dialogs)
  })
})
