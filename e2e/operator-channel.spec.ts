import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

// Two operator windows read one Zuruf session over `/api/zuruf` (vschroeter/Zuruf#494).
// The test backend's robot is fake, its session real (fake STT, scripted answers).

async function drive(request: APIRequestContext, events: unknown[]) {
  const response = await request.post("/api/test/driver", { data: { events } })
  expect(response.status(), await response.text()).toBe(204)
}

const connected = { type: "picture", connection: { state: "connected", address: "192.0.2.10" } }
const disconnected = { type: "picture", connection: { state: "disconnected" } }

function lines(page: Page) {
  return page.locator("[data-transcript] article.line")
}

test.beforeEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

test.afterEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

test("two windows share the lines; ordinary stop keeps them, reload restores them, robot Apply clears both", async ({ page, context, request }) => {
  const other = await context.newPage()
  await drive(request, [connected])
  await page.goto("/")
  await other.goto("/")
  await drive(request, [{ type: "turn", visitor: "Wo ist die Mensa?", nao: "Im Haus 9." }])
  for (const window of [page, other]) {
    await expect(lines(window)).toHaveCount(2)
    await expect(lines(window).nth(0)).toContainText("Wo ist die Mensa?")
    await expect(lines(window).nth(1)).toContainText("Im Haus 9.")
  }

  // An ordinary stop keeps the conversation (behavior.md, "Conversation transitions").
  expect((await request.post("/api/conversation/stop")).ok()).toBe(true)
  for (const window of [page, other]) await expect(lines(window)).toHaveCount(2)

  // A reload rejoins with Zuruf's snapshot: the retained turn, once.
  await other.reload()
  await expect(lines(other)).toHaveCount(2)
  await expect(lines(other).nth(1)).toContainText("Im Haus 9.")
  await expect(other.locator("[data-pending='true']")).toHaveCount(0)

  // A robot Apply clears the conversation in every window.
  await page.goto("/roboter")
  const timing = page.getByRole("spinbutton", { name: "Zuhör-Timeout", exact: true })
  const initial = Number(await timing.inputValue())
  await timing.fill(String(initial === 8.5 ? 9.5 : 8.5))
  await page.getByRole("button", { name: "Speichern und übertragen", exact: true }).click()
  await expect(page.getByText("Gespeichert und übertragen.", { exact: true })).toBeVisible()
  await expect(lines(other)).toHaveCount(0)
  await page.goto("/")
  await expect(lines(page)).toHaveCount(0)
  await expect(page.getByText("Noch keine fertigen Zeilen.")).toBeVisible()

  // The session goes on after the Apply.
  await drive(request, [{ type: "turn", visitor: "Noch da?", nao: "Ja." }])
  for (const window of [page, other]) await expect(lines(window)).toHaveCount(2)
})

test("without a robot no operator channel opens and nothing is shown as an error", async ({ page }) => {
  const sockets: string[] = []
  page.on("websocket", (socket) => sockets.push(socket.url()))
  await page.goto("/")
  await expect(page.locator(".state.is-on")).toHaveText("Schläft")
  await expect(page.locator("[data-conversation-error]")).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(sockets.filter((url) => url.endsWith("/api/zuruf"))).toEqual([])
})
