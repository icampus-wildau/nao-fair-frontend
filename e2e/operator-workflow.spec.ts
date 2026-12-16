import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

// D3 (vschroeter/Zuruf#495): the staff workflow around Apply. Two windows, one backend;
// the connected robot is the test backend's fake one with a real Zuruf session.

async function drive(request: APIRequestContext, events: unknown[]) {
  const response = await request.post("/api/test/driver", { data: { events } })
  expect(response.status(), await response.text()).toBe(204)
}

const connected = { type: "picture", connection: { state: "connected", address: "192.0.2.10" } }
const disconnected = { type: "picture", connection: { state: "disconnected" } }

function lines(page: Page) {
  return page.locator("[data-transcript] article.line")
}

async function applied(request: APIRequestContext) {
  return (await (await request.get("/api/config/applied")).json()).applied
}

test.beforeEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

test.afterEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

test("content, scenarios, direct audio and interaction-only Apply keep the conversation; an invalid edit changes nothing", async ({ page, context, request }) => {
  const other = await context.newPage()
  await drive(request, [connected])
  await page.goto("/")
  await other.goto("/")
  await drive(request, [{ type: "turn", visitor: "Wo ist die Mensa?", nao: "Im Haus 9." }])
  for (const window of [page, other]) await expect(lines(window)).toHaveCount(2)
  // The dashboard window watches the lines while this one works on other pages.
  const keep = async () => { await expect(lines(other)).toHaveCount(2) }

  // Library edits: a text saved through the API and a new scenario.
  const item = await (await request.post("/api/content", { data: { kind: "knowledge", name: "D3 Baustein", markdown: "alt" } })).json()
  expect((await request.put(`/api/content/${item.id}`, { data: { name: "D3 Baustein", markdown: "neu" } })).ok()).toBe(true)
  await page.goto("/llm?abschnitt=scenario")
  await page.getByLabel("Name", { exact: true }).fill("D3 Szenario")
  await page.getByRole("button", { name: "Aktuelle Konfiguration als neues Szenario speichern", exact: true }).click()
  await expect(page.getByText("Szenario gespeichert.", { exact: true })).toBeVisible()
  await expect(other.locator(".state.is-on")).toBeVisible()
  await keep()

  // Loading a scenario only fills the drafts.
  const before = await applied(request)
  await page.locator(".scenario-row").filter({ hasText: "D3 Szenario" }).getByRole("button", { name: "Szenario laden", exact: true }).click()
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("D3 Szenario")
  expect(await applied(request)).toEqual(before)
  await keep()

  // A direct audio change is applied at once and keeps the conversation.
  await page.getByRole("link", { name: "Roboter", exact: true }).click()
  const volume = page.getByRole("slider", { name: "Lautstärke", exact: true })
  const volumeBefore = Number(await volume.inputValue())
  await volume.focus()
  await page.keyboard.press(volumeBefore >= 100 ? "ArrowLeft" : "ArrowRight")
  await expect.poll(async () => (await applied(request)).volume).not.toBe(volumeBefore)
  await expect.poll(async () => (await applied(request)).revision).toBeGreaterThan(before.revision)
  await keep()
  await request.patch("/api/robot/audio", { data: { volume: volumeBefore } })

  // An invalid edit stops in the window; nothing running changes.
  const timing = page.getByRole("spinbutton", { name: "Zuhör-Timeout", exact: true })
  const running = await applied(request)
  await timing.fill("0")
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect(page.getByText(/Zuhör-Timeout/).first()).toBeVisible()
  expect(await applied(request)).toEqual(running)
  await keep()
  await page.getByRole("button", { name: "Zurücksetzen", exact: true }).click()

  // An interaction-only Apply keeps the lines in both windows.
  await page.getByRole("link", { name: "Studio", exact: true }).click()
  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: /^Interaktionen/ }).click()
  await page.locator("[data-trigger='middle_head'] [data-gesture='tap']").click()
  await page.getByRole("button", { name: "Aktion Tippen", exact: true }).click()
  await page.getByRole("option", { name: "Gespräch starten", exact: true }).click()
  await page.getByRole("region", { name: "Offene Änderungen" }).getByRole("button", { name: "Auswirkung auf das Gespräch", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Auswirkung auf das Gespräch" })).toContainText("Verlauf und Transkript bleiben erhalten")
  await page.getByRole("dialog").getByRole("button", { name: "Schließen", exact: true }).click()
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect(page.getByText("Gespeichert und übertragen.", { exact: true })).toBeVisible()
  expect((await applied(request)).triggers.middle_head.tap).toMatchObject({ action: "start_conversation" })
  await keep()
  await page.getByRole("button", { name: "Aktion Tippen", exact: true }).click()
  await page.getByRole("option", { name: "Keine Aktion", exact: true }).click()
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect(page.getByText("Gespeichert und übertragen.", { exact: true })).toBeVisible()
  await keep()
  await page.getByRole("link", { name: "Dashboard", exact: true }).click()
  await expect(lines(page)).toHaveCount(2)

  const scenarios = await (await request.get("/api/scenarios")).json()
  for (const scenario of scenarios.filter((entry: { name: string }) => entry.name === "D3 Szenario")) await request.delete(`/api/scenarios/${scenario.id}`)
  await request.delete(`/api/content/${item.id}`)
})

test("a stale Apply answers in German and keeps the dirty edits; another window's Apply rebases them", async ({ page, context, request }) => {
  const other = await context.newPage()
  await page.goto("/roboter")
  await other.goto("/roboter")
  const field = (window: Page, name: string) => window.getByRole("spinbutton", { name, exact: true })
  const start = await applied(request)
  const listen = start.listen_seconds === 11.5 ? 12.5 : 11.5
  const answer = start.response_timeout_seconds === 33 ? 34 : 33

  // This window edits one field. The other window applies a different one.
  await field(page, "Max. LLM-Antwortzeit").fill(String(answer))
  await field(other, "Zuhör-Timeout").fill(String(listen))
  await other.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(other.getByText("Lokal gespeichert. Kein Roboter verbunden.", { exact: true })).toBeVisible()
  await expect(field(page, "Zuhör-Timeout")).toHaveValue(String(listen))
  await expect(field(page, "Max. LLM-Antwortzeit")).toHaveValue(String(answer))
  await expect(page.getByText(/woanders übernommen/)).toBeVisible()

  // A request that still carries the old revision is refused and changes nothing.
  const running = await applied(request)
  await page.route("**/api/config/apply", async (route) => {
    const body = route.request().postDataJSON()
    await route.continue({ postData: JSON.stringify({ ...body, expected_revision: body.expected_revision - 1 }) })
  })
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByText(/in einem anderen Fenster geändert/)).toBeVisible()
  await expect(page.getByText("revision mismatch")).toHaveCount(0)
  expect(await applied(request)).toEqual(running)
  await expect(field(page, "Max. LLM-Antwortzeit")).toHaveValue(String(answer))
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toBeVisible()
  await page.unroute("**/api/config/apply")

  // The kept edit applies once the window sends the current revision.
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByText("Lokal gespeichert. Kein Roboter verbunden.", { exact: true })).toBeVisible()
  expect((await applied(request)).response_timeout_seconds).toBe(answer)
  await expect(field(other, "Max. LLM-Antwortzeit")).toHaveValue(String(answer))
})

test("language and interaction requests report a partial success honestly", async ({ page, request }) => {
  const start = await applied(request)
  await page.route("**/api/config/apply", async (route) => {
    if (route.request().postDataJSON().screen === "interactions") await route.fulfill({ status: 422, json: { detail: "Dialognamen müssen eindeutig sein." } })
    else await route.continue()
  })
  await page.goto("/llm?abschnitt=model")
  const model = page.getByLabel("Modell", { exact: true })
  await model.fill("gpt-d3-teil")
  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: /^Interaktionen/ }).click()
  await page.locator("[data-trigger='middle_head'] [data-gesture='tap']").click()
  await page.getByRole("button", { name: "Aktion Tippen", exact: true }).click()
  await page.getByRole("option", { name: "Gespräch starten", exact: true }).click()
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByText(/Sprache und Modell sind übernommen, die Interaktionen nicht\. Grund: Dialognamen müssen eindeutig sein\./)).toBeVisible()
  const now = await applied(request)
  expect(now.llm_model).toBe("gpt-d3-teil")
  expect(now.triggers.middle_head.tap.action).toBe(start.triggers.middle_head.tap.action)
  // The refused part stays an open draft.
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toBeVisible()
  await page.unroute("**/api/config/apply")
  await page.getByRole("button", { name: "Zurücksetzen", exact: true }).click()
  const restore = await request.post("/api/config/apply", {
    data: { screen: "llm", expected_revision: now.revision, draft: Object.fromEntries(["llm_model", "temperature", "max_tokens", "region", "endpointing_seconds", "max_utterance_seconds", "audio_enhancer", "language", "system_prompt_id", "knowledge_ids", "local_context_id", "personality_id", "tts_replacements", "stt_vocabulary"].map((key) => [key, start[key]])) },
  })
  expect(restore.ok(), await restore.text()).toBe(true)
})

test("an empty library and an unavailable bridge leave the local controls usable", async ({ page, request }) => {
  const start = await applied(request)
  await page.route("**/api/content", (route) => (route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue()))
  await page.route("**/api/scenarios", (route) => (route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue()))
  await page.goto("/llm?abschnitt=scenario")
  await expect(page.locator(".scenario-row")).toHaveCount(0)
  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: "Modell / Generierung" }).click()
  await page.getByLabel("Modell", { exact: true }).fill("gpt-d3-leer")
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByText("Lokal gespeichert. Kein Roboter verbunden.", { exact: true })).toBeVisible()
  expect((await applied(request)).llm_model).toBe("gpt-d3-leer")

  // Robot connected, but no microphone bridge: robot settings stay editable and apply.
  await drive(request, [connected])
  await page.goto("/roboter")
  const timing = page.getByRole("spinbutton", { name: "Zuhör-Timeout", exact: true })
  await expect(timing).toBeEnabled()
  await timing.fill(start.listen_seconds === 41.5 ? "42.5" : "41.5")
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect(page.getByText("Gespeichert und übertragen.", { exact: true })).toBeVisible()
  expect((await applied(request)).listen_seconds).not.toBe(start.listen_seconds)
  await timing.fill(String(start.listen_seconds))
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect.poll(async () => (await applied(request)).listen_seconds).toBe(start.listen_seconds)
  const restore = await request.post("/api/config/apply", {
    data: { screen: "llm", expected_revision: (await applied(request)).revision, draft: Object.fromEntries(["llm_model", "temperature", "max_tokens", "region", "endpointing_seconds", "max_utterance_seconds", "audio_enhancer", "language", "system_prompt_id", "knowledge_ids", "local_context_id", "personality_id", "tts_replacements", "stt_vocabulary"].map((key) => [key, start[key]])) },
  })
  expect(restore.ok(), await restore.text()).toBe(true)
})
