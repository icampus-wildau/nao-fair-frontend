import { expect, test, type Page } from "@playwright/test"

// The test backend runs a real Zuruf session behind a fake robot (fake STT, scripted
// answers): the console reads state and lines over the operator channel `/api/zuruf`.
const SERVER = "http://127.0.0.1:8001"

async function listening(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER}/api/robot/status`, { signal: AbortSignal.timeout(1500) })
    return response.status < 500
  } catch {
    return false
  }
}

async function driverAccepts(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER}/api/test/driver`, { method: "GET", signal: AbortSignal.timeout(1500) })
    return response.ok
  } catch {
    return false
  }
}

async function gate() {
  expect(await listening(), "The isolated browser-test backend must be running on port 8001.").toBe(true)
  expect(await driverAccepts(), "Live-state tests require the test-only event driver.").toBe(true)
}

async function drive(events: unknown[]) {
  const response = await fetch(`${SERVER}/api/test/driver`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ events }),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`Test driver returned ${response.status}: ${text.slice(0, 240)}`)
  }
}

function picture(state: "disconnected" | "connected") {
  return { type: "picture", connection: { state, address: "10.0.0.8" } }
}

async function openConsole(page: Page) {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible()
}

test.afterEach(async () => {
  await drive([{ type: "release" }, picture("disconnected")])
})

test("the console follows the session's states, its lines and one press without clicking hardware", async ({ page }) => {
  await gate()
  await openConsole(page)
  await drive([picture("disconnected")])
  await expect(page.locator(".state.is-on")).toHaveText("Schläft")
  await expect(page.getByRole("button", { name: "Winken links" }).first()).toBeDisabled()

  await drive([picture("connected")])
  await expect(page.locator(".state.is-on")).toHaveText("Schläft")
  await drive([{ type: "turn", visitor: "Welche Studiengänge gibt es?", nao: "Wir stellen Telematik vor.", hold: "thinking" }])
  await expect(page.locator(".state.is-on")).toHaveText("Denkt")
  await expect(page.locator("[data-transcript] [data-pending='true']")).toContainText("Welche Studiengänge gibt es?")
  await drive([{ type: "release" }])
  await expect(page.locator("[data-transcript] [data-pending='true']")).toHaveCount(0)
  await drive([
    { type: "turn", visitor: "Und sonst?", nao: "Robotik.", hold: "speaking" },
    { type: "sensor.pressed", sensor_id: "front_head", timestamp: "2026-05-14T14:23:30" },
  ])

  await expect(page.locator(".state.is-on")).toHaveText("Spricht")
  await expect(page.getByText("Welche Studiengänge gibt es?")).toBeVisible()
  await expect(page.getByText("Wir stellen Telematik vor.")).toBeVisible()
  await expect(page.getByText("Und sonst?")).toBeVisible()
  await expect(page.locator("[data-trigger='front_head']")).toHaveAttribute("data-pressed", "true")
  await expect(page.getByRole("button", { name: "Winken links" }).first()).toBeEnabled()
  await expect(page.getByRole("button", { name: "Gespräch beenden" })).toBeEnabled()
  await drive([{ type: "release" }])
  await expect(page.getByText("Robotik.")).toBeVisible()
  await expect(page.locator(".state.is-on")).not.toHaveText("Spricht")
})

test("ending the connection while speaking returns to idle, an empty transcript, and disabled hardware", async ({ page }) => {
  await gate()
  await openConsole(page)
  await drive([
    picture("connected"),
    { type: "turn", visitor: "Kurz warten", nao: "Einen Moment.", hold: "speaking" },
    { type: "sensor.pressed", sensor_id: "left_bumper", timestamp: "2026-05-14T14:24:01" },
  ])
  await expect(page.locator(".state.is-on")).toHaveText("Spricht")
  await expect(page.getByText("Kurz warten")).toBeVisible()
  await expect(page.getByRole("button", { name: "Winken links" }).first()).toBeEnabled()

  await drive([{ type: "release" }, picture("disconnected")])

  await expect(page.locator(".state.is-on")).toHaveText("Schläft")
  await expect(page.getByText("Kurz warten")).toHaveCount(0)
  await expect(page.locator("[data-trigger='left_bumper']")).toHaveAttribute("data-pressed", "false")
  await expect(page.locator("[data-pressed='true']")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Winken links" }).first()).toBeDisabled()
  await expect(page.getByRole("button", { name: "Gespräch starten" })).toBeDisabled()
})
