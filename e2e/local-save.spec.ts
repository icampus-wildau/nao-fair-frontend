import { expect, test } from "@playwright/test"

// E4 finding (vschroeter/Zuruf#499): with a scenario name typed but not saved as a
// scenario, "Lokal speichern" applied the settings and said so, but the changes footer
// stayed, because it also counted the unsaved scenario form, which Apply never saves.

test("Lokal speichern clears the footer; an unsaved scenario name stays with the scenario panel", async ({ page, request }) => {
  const before = (await (await request.get("/api/config/applied")).json()).applied
  await page.goto("/llm?abschnitt=scenario")
  await page.getByLabel("Name", { exact: true }).fill("E4-Test ungespeichert")
  // A scenario name alone is no runtime change: no footer for it.
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toHaveCount(0)

  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: "Modell / Generierung" }).click()
  await page.getByLabel("Modell", { exact: true }).fill("gpt-lokal-test")
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toHaveCount(1)
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect(page.getByText("Lokal gespeichert. Kein Roboter verbunden.", { exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Offene Änderungen" })).toHaveCount(0)

  // The scenario form keeps its unsaved name until it is saved or reset.
  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: "Szenario" }).first().click()
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("E4-Test ungespeichert")

  // Leave the shared backend as it was.
  await page.getByLabel("Name", { exact: true }).fill("")
  await page.getByRole("navigation", { name: "Inhalte" }).getByRole("button", { name: "Modell / Generierung" }).click()
  await page.getByLabel("Modell", { exact: true }).fill(before.llm_model)
  await page.getByRole("button", { name: "Lokal speichern", exact: true }).click()
  await expect.poll(async () => (await (await request.get("/api/config/applied")).json()).applied.llm_model).toBe(before.llm_model)
})
