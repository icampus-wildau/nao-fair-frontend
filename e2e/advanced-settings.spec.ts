import { expect, test, type APIRequestContext } from "@playwright/test"

// System → Erweitert against the isolated test server (vschroeter/Zuruf#624): the form comes
// from Zuruf's schema, Apply stores the overlay, and a key Fair owns is a finding.

async function applied(request: APIRequestContext) {
  return (await (await request.get("/api/config/applied")).json()).applied
}

test.afterEach(async ({ request }) => {
  const current = await applied(request)
  if (Object.keys(current.zuruf_settings ?? {}).length) {
    const response = await request.post("/api/config/apply", { data: { screen: "advanced", draft: { zuruf_settings: {} }, expected_revision: current.revision } })
    expect(response.ok()).toBe(true)
  }
})

test("sets a holding phrase and a model in the generated form, applies them, and refuses a key Fair owns", async ({ page, request }) => {
  await page.goto("/system?abschnitt=erweitert")
  await expect(page.getByRole("heading", { name: "Erweiterte Zuruf-Einstellungen" })).toBeVisible()
  await expect(page.getByRole("region", { name: "Prüfung" })).toBeVisible()
  await expect(page.locator(".advanced-finding[data-severity=\"error\"]")).toHaveCount(0)

  await page.locator('details[data-path="phrases.de"] > summary').click()
  const holding = page.locator('[data-path="phrases.de.holding_phrases"] textarea')
  await expect(holding).toHaveAttribute("placeholder", /Moment/)
  await holding.fill("Moment, ich überlege.")
  await page.locator('details[data-path="services.llm"] > summary').click()
  const model = page.locator('[data-path="services.llm.model"] input')
  await expect(model).toHaveAttribute("placeholder", /.+/)
  await model.fill("gpt-advanced")
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toContainText("2 Änderungen")
  await expect(page.getByRole("region", { name: "Prüfung" })).toBeVisible()
  await expect(page.locator(".advanced-finding[data-severity=\"error\"]")).toHaveCount(0)
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toHaveCount(0)

  expect((await applied(request)).zuruf_settings).toEqual({
    phrases: { de: { holding_phrases: ["Moment, ich überlege."] } },
    services: { llm: { model: "gpt-advanced" } },
  })
  const view = await (await request.get("/api/config/advanced")).json()
  expect(view.effective.services.llm.model).toBe("gpt-advanced")
  expect(view.effective.phrases.de.holding_phrases).toEqual(["Moment, ich überlege."])

  // The curated model field says it is overridden.
  await page.goto("/llm?abschnitt=model")
  await expect(page.getByRole("note")).toContainText("services.llm.model")

  // A table Fair owns, typed in the TOML editor: a finding, and Apply stays off.
  await page.goto("/system?abschnitt=erweitert")
  await page.getByRole("button", { name: "TOML", exact: true }).click()
  const editor = page.getByLabel("Erweiterte Einstellungen als TOML")
  await expect(editor).toHaveValue(/holding_phrases/)
  await editor.fill(`${await editor.inputValue()}\n[audio]\ninput_device = "x"\n`)
  await expect(page.locator('.advanced-finding[data-severity="error"]')).toContainText("audio")
  await expect(page.getByRole("button", { name: "Lokal speichern", exact: true })).toBeDisabled()
  const current = await applied(request)
  const refused = await request.post("/api/config/apply", { data: { screen: "advanced", draft: { zuruf_settings: { audio: { input_device: "x" } } }, expected_revision: current.revision } })
  expect(refused.status()).toBe(422)
  await page.getByRole("button", { name: "Zurücksetzen", exact: true }).click()
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toHaveCount(0)
})
