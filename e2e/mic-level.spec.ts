import { expect, test, type APIRequestContext, type WebSocketRoute } from "@playwright/test"

// F4 (vschroeter/Zuruf#503): the dashboard's microphone meter. The test robot has no
// microphone, so the page's operator channel gets input_level events injected.

async function drive(request: APIRequestContext, events: unknown[]) {
  const response = await request.post("/api/test/driver", { data: { events } })
  expect(response.status(), await response.text()).toBe(204)
}

const connected = { type: "picture", connection: { state: "connected", address: "192.0.2.10" } }
const disconnected = { type: "picture", connection: { state: "disconnected" } }

test.beforeEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

test.afterEach(async ({ request }) => {
  await drive(request, [{ type: "release" }, disconnected])
})

function level(details: Record<string, unknown>) {
  return JSON.stringify({
    type: "event",
    kind: "input_level",
    turn_id: null,
    state: "listening",
    phase: "listening",
    display_state: "listening",
    audio_input_active: true,
    source: null,
    text: "",
    details,
  })
}

test("the meter shows a dimmed empty state, then follows input_level events", async ({ page, request }) => {
  let channel: WebSocketRoute | null = null
  await page.routeWebSocket(/\/api\/zuruf$/, (route) => {
    channel = route
    route.connectToServer()
  })
  await drive(request, [connected])
  await page.goto("/")
  const meter = page.locator("[data-mic-level]")
  await expect(meter).toBeVisible()
  const height = (await meter.boundingBox())!.height
  await expect(meter.locator("[data-mic-empty]")).toContainText("Kein Mikrofonsignal")
  await expect(page.locator("[data-mic-speech]")).toHaveClass(/is-unknown/)
  await expect.poll(() => channel).not.toBeNull()
  await expect(page.locator("[data-screen=dashboard] .state.is-on")).toBeVisible()

  // The channel's `ready` clears the level; send until one event outlives it.
  await expect(async () => {
    channel!.send(level({ rms_dbfs: -30, peak_dbfs: -20, vad_probability: 0.9, wakeword_score: null, gate_open: true }))
    await expect(page.locator("[data-mic-db]")).toHaveText("-30 dBFS", { timeout: 500 })
  }).toPass({ timeout: 8000 })
  const bar = page.getByRole("meter", { name: "Mikrofonpegel" })
  await expect(bar).toHaveAttribute("aria-valuenow", "-30")
  await expect(bar.locator(".seg.is-lit")).toHaveCount(8)
  await expect(page.locator("[data-mic-db]")).toHaveText("-30 dBFS")
  await expect(page.locator("[data-mic-speech]")).toContainText("Sprache erkannt")
  await expect(meter).not.toHaveClass(/is-paused/)
  expect((await meter.boundingBox())!.height).toBe(height)

  // Not listening: the row dims; no speech: the dot stays off.
  channel!.send(level({ rms_dbfs: -30, peak_dbfs: -20, vad_probability: 0.1, wakeword_score: null, gate_open: false }))
  await expect(meter).toHaveClass(/is-paused/)
  await expect(page.locator("[data-mic-speech]")).toContainText("Keine Sprache")

  // No VAD ran: the dot is gone.
  channel!.send(level({ rms_dbfs: -3, peak_dbfs: -1, vad_probability: null, wakeword_score: null, gate_open: true }))
  await expect(page.locator("[data-mic-speech]")).toHaveClass(/is-unknown/)
  await expect(bar.locator(".seg.zone-clip.is-lit")).toHaveCount(1)

  await page.screenshot({ path: process.env.MIC_METER_SCREENSHOT ?? "test-results/mic-meter.png" })
})
