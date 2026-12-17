import { expect, test, type APIRequestContext } from "@playwright/test"

// Latency and announcement settings on the curated screens (vschroeter/Zuruf#632), against
// the isolated test server: the reasoning effort in Studio → Modell, a holding phrase and
// the timeout text under Roboter → Ansagen & Befehle; Apply puts them in the effective project.

async function applied(request: APIRequestContext) {
  return (await (await request.get("/api/config/applied")).json()).applied
}

test.afterEach(async ({ request }) => {
  let current = await applied(request)
  const llm = { ...current, reasoning_effort: null, prompt_warmup: false, history_turns: null, answer_timeout_seconds: null }
  const llmKeys = ["llm_model", "temperature", "max_tokens", "region", "endpointing_seconds", "max_utterance_seconds", "audio_enhancer", "language", "system_prompt_id", "knowledge_ids", "local_context_id", "personality_id", "tts_replacements", "stt_vocabulary", "reasoning_effort", "prompt_warmup", "history_turns", "answer_timeout_seconds"]
  let response = await request.post("/api/config/apply", { data: { screen: "llm", draft: Object.fromEntries(llmKeys.map((key) => [key, llm[key]])), expected_revision: current.revision } })
  expect(response.ok()).toBe(true)
  current = await applied(request)
  const robotKeys = ["volume", "speech_speed", "tts_language", "posture", "microphone_enabled", "stt_enabled", "llm_enabled", "listen_seconds", "history_reset_seconds", "response_timeout_seconds", "follow_up_delay_seconds"]
  const robot = { ...Object.fromEntries(robotKeys.map((key) => [key, current[key]])), follow_up: true, holding_phrases_enabled: false, holding_late_seconds: null, feedback: {}, feedback_cooldown_seconds: null, voice_commands: [], phrases: {} }
  response = await request.post("/api/config/apply", { data: { screen: "robot", draft: robot, expected_revision: current.revision } })
  expect(response.ok()).toBe(true)
})

// With the test robot connected by an earlier spec the button sends to the robot.
const APPLY = /^(Lokal speichern|Speichern und übertragen)$/

test("sets the reasoning effort, a holding phrase and the timeout text, and they reach the effective project", async ({ page, request }) => {
  await page.goto("/llm?abschnitt=model")
  await page.getByLabel("Nachdenken", { exact: true }).selectOption("low")
  await expect(page.getByLabel("Gesprächsverlauf", { exact: true })).toHaveAttribute("placeholder", "Standard: 40")
  await page.getByRole("button", { name: APPLY }).click()
  await expect.poll(async () => (await applied(request)).reasoning_effort).toBe("low")

  await page.goto("/roboter?abschnitt=ansagen")
  await expect(page.getByRole("heading", { name: "Ansagen & Befehle" })).toBeVisible()
  const holding = page.getByLabel("Haltephrasen", { exact: true })
  await expect(holding).toHaveAttribute("placeholder", /Moment/)
  await page.getByLabel("Haltephrase bei langer Antwort", { exact: true }).check()
  await holding.fill("Moment, ich überlege.\nGleich geht es weiter.")
  await holding.press("Tab")
  const timeout = page.getByLabel("Text: Zeitüberschreitung", { exact: true })
  await expect(timeout).toHaveAttribute("placeholder", "Das hat leider zu lange gedauert.")
  await timeout.fill("Ich habe dich leider nicht gehört.")
  await page.getByRole("button", { name: APPLY }).click()
  await expect.poll(async () => (await applied(request)).phrases).toEqual({
    holding_phrases: ["Moment, ich überlege.", "Gleich geht es weiter."],
    timeout: "Ich habe dich leider nicht gehört.",
  })

  const view = await (await request.get("/api/config/advanced")).json()
  expect(view.effective.services.llm.reasoning_effort).toBe("low")
  expect(view.effective.session.holding_phrases.mode).toBe("delay")
  expect(view.effective.phrases.de.holding_phrases).toEqual(["Moment, ich überlege.", "Gleich geht es weiter."])
  expect(view.effective.phrases.de.timeout).toBe("Ich habe dich leider nicht gehört.")

  // "Standard" clears the text again; the field shows Zuruf's phrase as placeholder.
  await page.getByRole("button", { name: "Text: Zeitüberschreitung: Standard", exact: true }).click()
  await expect(timeout).toHaveValue("")
})
