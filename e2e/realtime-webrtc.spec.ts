// Chrome against an embedded Zuruf over Realtime WebRTC with text output and browser
// speech (vschroeter/Zuruf#483). e2e/realtime-webrtc/server.py is the FastAPI app with
// RemoteDevice(delivery="text"), fake speech services and scripted answers; page.js
// holds the unmodified OpenAI Agents SDK and the page's playback reporter. Set
// REALTIME_EVIDENCE=1 to print the sanitized event order of each test.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import { arch, release, type } from "node:os"

const zuruf = "http://127.0.0.1:8002"
const extensions = ["input.activate", "output_text.played", "state"]
const sdkVersion: string = JSON.parse(readFileSync(new URL("../node_modules/@openai/agents-realtime/package.json", import.meta.url), "utf8")).version

type LogLine = { at: number; direction: "in" | "out" | "page"; type: string; [key: string]: unknown }
type PageState = {
  status: string
  negotiated: { version: number; extensions: string[]; offered: string[] } | null
  log: LogLine[]
  errors: string[]
  transcripts: string[]
  peakLevel: number
  spoken: string[]
  ignored: number
  speaking: boolean
  muted: boolean
  track: { readyState: string; enabled: boolean }[]
  userAgent: string
  speaker: string
  voice?: string
}
type ServerState = {
  state: string
  history: { role: string; content: string; interrupted?: boolean }[]
  clients: string[]
  events: { kind: string; reason?: string }[]
  questions: string[]
}
type Options = { microphone?: "synthetic" | "device"; speaker?: "mock" | "speechSynthesis"; mock?: { millis?: number; duplicateEnd?: boolean; lateEnd?: boolean } }
type Script = ({ sentences: string[]; pause?: number } | { fail: string })[]
type A3 = {
  connect(secret: string, options: Options): Promise<void>
  activate(): void
  talk(on: boolean): void
  interrupt(): void
  sdkInterrupt(): void
  send(event: object): void
  stopTrack(): void
  close(): void
  voices(): { name: string; lang: string }[]
  state(): PageState
}

declare global {
  interface Window {
    a3: A3
  }
}

const pageState = (page: Page) => page.evaluate(() => window.a3.state())
const activate = (page: Page) => page.evaluate(() => window.a3.activate())
const send = (page: Page, event: object) => page.evaluate((event) => window.a3.send(event), event)
const serverState = async (request: APIRequestContext): Promise<ServerState> => (await request.get(`${zuruf}/test/state`)).json()

async function prepare(request: APIRequestContext, script: Script) {
  expect((await request.post(`${zuruf}/test/reset`)).ok()).toBe(true)
  expect((await request.post(`${zuruf}/test/script`, { data: script })).ok()).toBe(true)
}

/** The server side mints the short-lived secret, as the fair server will. */
async function secret(request: APIRequestContext) {
  const answer = await request.post(`${zuruf}/v1/realtime/client_secrets`, { data: { zuruf: { device_id: "browser" } } })
  expect(answer.status()).toBe(200)
  const value: string = (await answer.json()).value
  expect(value.startsWith("ek_")).toBe(true)
  return value
}

async function connect(page: Page, request: APIRequestContext, options: Options = {}) {
  const key = await secret(request)
  await page.goto(zuruf)
  await page.waitForFunction(() => "a3" in window)
  await page.evaluate(({ key, options }) => window.a3.connect(key, options), { key, options })
  await expect.poll(async () => [...((await pageState(page)).negotiated?.extensions ?? [])].sort()).toEqual(extensions)
}

/** The button: activate, then a second of synthetic speech. */
async function ask(page: Page) {
  await activate(page)
  await page.evaluate(() => window.a3.talk(true))
  await page.waitForTimeout(1200)
  await page.evaluate(() => window.a3.talk(false))
}

const reports = (log: LogLine[]) => log.filter((line) => line.type === "zuruf.output_text.played").map((line) => (line.done ? "done" : line.sentences))
const position = (log: LogLine[], check: (line: LogLine) => boolean) => log.findIndex(check)
const doneReports = async (page: Page) => reports((await pageState(page)).log).filter((report) => report === "done").length
const ready = (request: APIRequestContext) => expect.poll(async () => (await serverState(request)).state, { timeout: 10_000 }).toBe("ready")

test.describe("Realtime WebRTC with browser speech", () => {
  test.describe.configure({ timeout: 60_000 })

  test.afterEach(async ({ page, request, browser, browserName }, testInfo) => {
    if (page.isClosed() || !(await page.evaluate(() => "a3" in window).catch(() => false))) return
    const state = await pageState(page)
    const server = await serverState(request).catch(() => null)
    const evidence = {
      browser: `${browserName} ${browser.version()} (${state.userAgent})`,
      os: `${type()} ${release()} ${arch()}`,
      sdk: `@openai/agents-realtime ${sdkVersion}`,
      negotiated: state.negotiated,
      speaker: state.speaker,
      voice: state.voice,
      events: state.log.map(({ at, direction, type, ...rest }) => [at, direction, type, ...Object.values(rest)].join(" ")),
      server: server?.events.map((event) => event.kind + (event.reason ? `(${event.reason})` : "")),
    }
    await testInfo.attach("event-order.json", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" })
    if (process.env.REALTIME_EVIDENCE) console.log(`\n# ${testInfo.title}\n${JSON.stringify(evidence, null, 1)}`)
  })

  test("negotiates text delivery, reports two spoken sentences, done after playback and response.done, then the next activation", async ({ page, request }) => {
    await prepare(request, [{ sentences: ["Guten Tag.", "Wie kann ich helfen?"], pause: 0.3 }, { sentences: ["Gern."] }])
    await connect(page, request, { mock: { millis: 600 } })
    let state = await pageState(page)
    expect(state.status).toBe("connected")
    expect(state.log.find((line) => line.type === "session.created")?.output_modalities).toEqual(["text"])
    expect(state.negotiated?.offered).toEqual(expect.arrayContaining(extensions))

    await ask(page)
    await expect.poll(() => doneReports(page)).toBe(1)
    state = await pageState(page)
    const { log } = state
    expect(reports(log)).toEqual([1, 2, "done"])
    expect(state.spoken).toEqual(["Guten Tag.", "Wie kann ich helfen?"])
    expect(log.filter((line) => line.type === "response.output_text.delta").map((line) => line.kind)).toEqual(["answer", "answer"])
    const responseDone = position(log, (line) => line.type === "response.done")
    const lastSentence = position(log, (line) => line.type === "zuruf.output_text.played" && line.sentences === 2)
    const done = position(log, (line) => line.type === "zuruf.output_text.played" && line.done === true)
    expect(done).toBeGreaterThan(responseDone)
    expect(done).toBeGreaterThan(lastSentence)
    // The transcript reaches the page; the level is the page's own measurement.
    expect(state.transcripts).toHaveLength(1)
    expect(state.peakLevel).toBeGreaterThan(-40)

    // No follow-up before the page said done.
    await expect.poll(async () => position((await pageState(page)).log, (line) => line.type === "zuruf.state" && line.follow_up === true)).toBeGreaterThan(done)
    let server = await serverState(request)
    expect(server.questions).toEqual(state.transcripts)
    expect(server.history).toEqual([
      { role: "user", content: state.transcripts[0] },
      { role: "assistant", content: "Guten Tag. Wie kann ich helfen?" },
    ])

    // The next activation, once the turn has ended, is a fresh turn.
    await ready(request)
    await ask(page)
    await expect.poll(() => doneReports(page)).toBe(2)
    server = await serverState(request)
    expect(server.history.at(-1)).toEqual({ role: "assistant", content: "Gern." })
    expect((await pageState(page)).errors).toEqual([])
  })

  test("keeps the call through long playback with a muted track; the turn waits for done", async ({ page, request }) => {
    // Zuruf sends a sentence once the next text arrives: "Eins." comes 3 s into the
    // answer and sounds before response.done; "Zwei." and "Drei." follow with
    // response.done and sound 5 s in one stretch with the track muted.
    await prepare(request, [{ sentences: ["Eins.", "Zwei.", "Drei."], pause: 3.0 }])
    await connect(page, request, { mock: { millis: 2500 } })
    await ask(page)
    await expect.poll(async () => (await pageState(page)).log.some((line) => line.type === "response.done"), { timeout: 15_000 }).toBe(true)
    let state = await pageState(page)
    expect(position(state.log, (line) => line.sentences === 1)).toBeGreaterThan(-1)
    expect(position(state.log, (line) => line.sentences === 1)).toBeLessThan(position(state.log, (line) => line.type === "response.done"))
    expect(reports(state.log)).not.toContain("done")
    // After response.done, while the page speaks: the session waits, the track is muted.
    await page.waitForTimeout(1000)
    state = await pageState(page)
    expect(state.speaking).toBe(true)
    expect(state.track).toEqual([{ readyState: "live", enabled: false }])
    expect((await serverState(request)).state).toBe("speaking")
    expect(state.log.some((line) => line.type === "zuruf.state" && line.follow_up === true)).toBe(false)

    await expect.poll(() => doneReports(page), { timeout: 15_000 }).toBe(1)
    state = await pageState(page)
    expect(reports(state.log)).toEqual([1, 2, 3, "done"])
    const stretches = state.log
      .filter((line) => line.type === "mic.live")
      .map((live) => live.at - state.log.filter((line) => line.type === "mic.muted" && line.at <= live.at).at(-1)!.at)
    expect(Math.max(...stretches)).toBeGreaterThan(4500)
    expect(state.status).toBe("connected")
    expect(state.log.some((line) => line.type.startsWith("connection.disconnected"))).toBe(false)
    await expect.poll(async () => (await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Eins. Zwei. Drei." })
  })

  test("interrupts halfway, ignores the late callback, keeps what was spoken and takes a fresh turn", async ({ page, request }) => {
    await prepare(request, [{ sentences: ["Eins.", "Zwei.", "Drei."], pause: 0.1 }, { sentences: ["Frisch."] }])
    await connect(page, request, { mock: { millis: 1000, lateEnd: true } })
    await ask(page)
    await page.waitForFunction(() => window.a3.state().spoken.length === 1)
    await page.waitForTimeout(300)
    await page.evaluate(() => window.a3.interrupt())
    await expect.poll(async () => (await pageState(page)).log.find((line) => line.type === "zuruf.output_text.stopped")?.reason).toBe("client")
    await page.waitForTimeout(500)
    let state = await pageState(page)
    expect(state.ignored).toBeGreaterThanOrEqual(1)
    expect(reports(state.log)).toEqual([1])
    await ready(request)
    expect((await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Eins. Zwei.", interrupted: true })

    await ask(page)
    await expect.poll(() => doneReports(page)).toBe(1)
    state = await pageState(page)
    expect(state.errors).toEqual([])
    expect((await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Frisch." })
  })

  test("the SDK's own interrupt() also stops a text answer after response.done", async ({ page, request }) => {
    await prepare(request, [{ sentences: ["Eins.", "Zwei.", "Drei."], pause: 0.1 }])
    await connect(page, request, { mock: { millis: 1000 } })
    await ask(page)
    await page.waitForFunction(() => window.a3.state().spoken.length === 1)
    await page.evaluate(() => window.a3.sdkInterrupt())
    await expect.poll(async () => (await pageState(page)).log.find((line) => line.type === "zuruf.output_text.stopped")?.reason).toBe("client")
    const { log, errors } = await pageState(page)
    expect(position(log, (line) => line.type === "sdk.interrupt")).toBeGreaterThan(position(log, (line) => line.type === "response.done"))
    expect(errors).toEqual([])
    await ready(request)
    expect((await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Eins. Zwei.", interrupted: true })
  })

  test("reports errors: early done, activation during a turn, silence and a failing answer", async ({ page, request }) => {
    await prepare(request, [{ sentences: ["Eins.", "Zwei.", "Drei."], pause: 1.0 }, { fail: "llm_connection" }])
    await connect(page, request, { mock: { millis: 300 } })
    await ask(page)
    await expect.poll(async () => (await pageState(page)).log.some((line) => line.type === "response.output_text.delta")).toBe(true)
    const item = (await pageState(page)).log.find((line) => line.type === "response.output_text.delta")!.item
    // done before response.done, a second activation and an unknown item are refused.
    await send(page, { type: "zuruf.output_text.played", item_id: item, done: true })
    await activate(page)
    await send(page, { type: "zuruf.output_text.played", item_id: "item_unknown", sentences: 1 })
    await expect.poll(async () => (await pageState(page)).errors).toEqual(["invalid_value", "turn_active", "item_not_found"])
    await expect.poll(() => doneReports(page)).toBe(2) // the refused early one, then the page's own
    await ready(request)
    expect((await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Eins. Zwei. Drei." })

    // An activation without speech: the no_speech phrase (vschroeter/Zuruf#631) comes as text and is spoken.
    await activate(page)
    await expect.poll(async () => (await pageState(page)).spoken, { timeout: 15_000 }).toContain("Ich habe leider nichts gehört.")
    await expect.poll(() => doneReports(page)).toBe(3)
    await ready(request)
    expect((await serverState(request)).events.map((event) => event.kind)).toContain("no_speech")

    // A failing answer: the error event, then the spoken feedback; the turn stays out of
    // the history.
    await ask(page)
    await expect.poll(async () => (await pageState(page)).errors).toContain("llm_connection")
    await expect.poll(() => doneReports(page)).toBe(4)
    const state = await pageState(page)
    expect(state.spoken.slice(-2)).toEqual(["Verbindung verloren.", "Versuch es gleich noch einmal."])
    await ready(request)
    expect((await serverState(request)).history).toHaveLength(2)
  })

  test("ignores repeated and late speaker callbacks and reports after delivery", async ({ page, request }) => {
    await prepare(request, [{ sentences: ["Eins.", "Zwei."], pause: 0.2 }])
    await connect(page, request, { mock: { millis: 300, duplicateEnd: true, lateEnd: true } })
    await ask(page)
    await expect.poll(() => doneReports(page)).toBe(1)
    await page.waitForTimeout(300)
    let state = await pageState(page)
    expect(reports(state.log)).toEqual([1, 2, "done"])
    expect(state.ignored).toBe(2)
    // A page that reports again after delivery changes nothing and gets no error.
    const item = state.log.find((line) => line.type === "response.output_text.delta")!.item
    await send(page, { type: "zuruf.output_text.played", item_id: item, sentences: 1 })
    await send(page, { type: "zuruf.output_text.played", item_id: item, done: true })
    await page.waitForTimeout(500)
    state = await pageState(page)
    expect(state.errors).toEqual([])
    await ready(request)
    expect((await serverState(request)).history.at(-1)).toEqual({ role: "assistant", content: "Eins. Zwei." })
  })

  test("speaks with the browser's own speech synthesis", async ({ page, request }) => {
    await page.goto(zuruf)
    await page.waitForFunction(() => "a3" in window)
    await expect.poll(async () => (await page.evaluate(() => window.a3.voices())).length, { timeout: 3_000 }).toBeGreaterThan(0).catch(() => {})
    const voices = await page.evaluate(() => window.a3.voices())
    test.skip(voices.length === 0, "this browser has no speech synthesis voice")
    await prepare(request, [{ sentences: ["Hallo.", "Ich bin NAO."], pause: 0.2 }])
    await connect(page, request, { speaker: "speechSynthesis" })
    await ask(page)
    await expect.poll(() => doneReports(page), { timeout: 20_000 }).toBe(1)
    const state = await pageState(page)
    test.info().annotations.push({ type: "voice", description: `${state.voice}; voices: ${voices.map((voice) => `${voice.name} (${voice.lang})`).join(", ")}` })
    expect(reports(state.log)).toEqual([1, 2, "done"])
    expect(state.log.filter((line) => line.type === "speaker.onstart")).toHaveLength(2)
    expect(state.errors).toEqual([])
  })

  test("a getUserMedia microphone track carries the call", async ({ page, request }) => {
    await prepare(request, [])
    await connect(page, request, { microphone: "device" })
    // A call whose media stops for 3 s ends: 5 s connected means the track flows.
    await page.waitForTimeout(5000)
    const state = await pageState(page)
    expect(state.status).toBe("connected")
    expect(state.peakLevel).toBeGreaterThan(-96)
    expect((await serverState(request)).clients).toEqual(["device"])
  })

  test("a stopped track instead of a muted one loses the call", async ({ page, request }) => {
    await prepare(request, [])
    await connect(page, request)
    // Once audio flowed, Zuruf ends a call whose audio stops for 3 s.
    await page.waitForTimeout(1000)
    await page.evaluate(() => window.a3.stopTrack())
    await expect.poll(async () => (await serverState(request)).clients, { timeout: 10_000 }).toEqual([])
    await expect.poll(async () => (await pageState(page)).status).toBe("disconnected")
  })

  // Last: it closes the session of the shared test server.
  test("shutdown: a closed page frees the device, a closed session ends the call", async ({ page, request }) => {
    await prepare(request, [])
    await connect(page, request)
    expect((await serverState(request)).clients).toEqual(["device"])
    await page.evaluate(() => window.a3.close())
    await expect.poll(async () => (await serverState(request)).clients).toEqual([])
    await connect(page, request)
    await expect.poll(async () => (await serverState(request)).clients).toEqual(["device"])
    expect((await request.post(`${zuruf}/test/close`)).ok()).toBe(true)
    await expect.poll(async () => (await pageState(page)).status).toBe("disconnected")
    expect((await pageState(page)).errors).toContain("session_closed")
    expect((await serverState(request)).state).toBe("closed")
  })
})
