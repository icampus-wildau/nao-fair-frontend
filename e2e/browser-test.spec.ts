// System → Tests against the test server's real browser test (vschroeter/Zuruf#497): the
// page claims the test over /api/browser-test, the unmodified Agents SDK calls the test's
// Zuruf session over WebRTC, and the server answers with Zuruf's fake STT and scripted
// answers (nao_fair/test_server.py, no keys used). Chrome's fake media device stands in
// for the permission; the page gets a synthetic voice (sawtooth through vowel formants)
// so that Silero VAD hears speech. Speech output (#498): the page speaks with
// window.speechSynthesis. Here a double with the real event order stands in for it (a
// German voice, 55 ms per character, `error: interrupted` on cancel) so that the runs are
// the same everywhere; the project "browser-test-speech" instead runs the tests marked
// "real speech" with the browser's own speechSynthesis (Chromium needs
// --enable-speech-dispatcher on Linux). That proves the calls and the events, not that
// anything was audible: nobody listens in a headless run.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

test.use({ permissions: ["microphone"] })

const REAL_SPEECH_PROJECT = "browser-test-speech"

type Script = ({ sentences: string[]; pause?: number } | { fail: string })[]
type ServerTest = { running: boolean; state: string | null; history: { role: string; content: string; interrupted?: boolean }[]; clients: string[]; questions: string[] }
type Probe = {
  acquisitions: number
  tracks: () => { readyState: string; enabled: boolean }[]
  peers: () => number
  dropCall: () => void
  talk: (on: boolean) => void
  hold: boolean
  release: () => void
  deny: number
}
type SpeechProbe = {
  /** Every utterance handed to speechSynthesis (the double and the real one). */
  spoken: { text: string; lang: string; rate: number; volume: number; voice: string | null }[]
  counters: { cancels: number; voices: boolean }
}

declare global {
  interface Window { probe: Probe; speechProbe: SpeechProbe }
}

const serverTest = async (request: APIRequestContext): Promise<ServerTest> => (await request.get("/api/test/browser-test/state")).json()
const tracks = (page: Page) => page.evaluate(() => window.probe.tracks())
const allEnded = async (page: Page) => (await tracks(page)).every(track => track.readyState === "ended")
const status = (page: Page) => page.locator("[data-browser-microphone-status]")

async function script(request: APIRequestContext, answers: Script) {
  expect((await request.post("/api/test/browser-test/script", { data: answers })).ok()).toBe(true)
}

async function keys(request: APIRequestContext, present: boolean) {
  for (const slot of ["gladia", "openai"]) {
    const response = present ? await request.put(`/api/secrets/${slot}`, { data: { value: `test-${slot}-placeholder` } }) : await request.delete(`/api/secrets/${slot}`)
    expect(response.ok()).toBe(true)
  }
}

/** One spoken question: a little more than a second of synthetic voice. */
async function ask(page: Page) {
  await expect(status(page)).toHaveText("Mikrofon aktiv")
  await page.evaluate(() => window.probe.talk(true))
  await page.waitForTimeout(1200)
  await page.evaluate(() => window.probe.talk(false))
}

test.beforeEach(async ({ page, request }, testInfo) => {
  await request.post("/api/robot/disconnect")
  await keys(request, true)
  await script(request, [])
  const realSpeech = testInfo.project.name === REAL_SPEECH_PROJECT
  await page.addInitScript((real: boolean) => {
    const spoken: SpeechProbe["spoken"] = []
    const counters = { cancels: 0, voices: true }
    const record = (utterance: SpeechSynthesisUtterance) => spoken.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate, volume: utterance.volume, voice: utterance.voice?.name ?? null })
    if (real) {
      const original = window.speechSynthesis.speak.bind(window.speechSynthesis)
      const cancel = window.speechSynthesis.cancel.bind(window.speechSynthesis)
      window.speechSynthesis.speak = utterance => { record(utterance); original(utterance) }
      window.speechSynthesis.cancel = () => { counters.cancels += 1; cancel() }
    } else {
      const voice = { name: "Test Deutsch", lang: "de-DE", localService: true, default: true, voiceURI: "test-de" } as SpeechSynthesisVoice
      let timer: ReturnType<typeof setTimeout> | undefined
      let running: SpeechSynthesisUtterance | null = null
      const fake = {
        getVoices: () => (counters.voices ? [voice] : []),
        addEventListener() {},
        removeEventListener() {},
        speak(utterance: SpeechSynthesisUtterance) {
          record(utterance)
          running = utterance
          setTimeout(() => utterance.onstart?.(new Event("start") as SpeechSynthesisEvent), 10)
          timer = setTimeout(() => { running = null; utterance.onend?.(new Event("end") as SpeechSynthesisEvent) }, Math.max(400, utterance.text.length * 55))
        },
        cancel() {
          counters.cancels += 1
          clearTimeout(timer)
          const interrupted = running
          running = null
          // Chrome fires `error` (interrupted) on the cancelled utterance.
          if (interrupted) setTimeout(() => interrupted.onerror?.({ error: "interrupted" } as SpeechSynthesisErrorEvent), 0)
        },
      }
      Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true })
      // The real class refuses a voice that is not one of the browser's own.
      class FakeUtterance {
        lang = ""
        voice: SpeechSynthesisVoice | null = null
        rate = 1
        volume = 1
        onstart: ((event: SpeechSynthesisEvent) => void) | null = null
        onend: ((event: SpeechSynthesisEvent) => void) | null = null
        onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null
        constructor(public text: string) {}
      }
      Object.defineProperty(window, "SpeechSynthesisUtterance", { value: FakeUtterance, configurable: true })
    }
    Object.defineProperty(window, "speechProbe", { value: { spoken, counters }, configurable: true })
  }, realSpeech)
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const streams: MediaStream[] = []
    const peers: RTCPeerConnection[] = []
    let output: GainNode | null = null
    let context: AudioContext | null = null
    let releaseHeld: () => void = () => {}

    /** Synthetic speech for Silero VAD; silent until talk(true). */
    function voice() {
      context ??= new AudioContext()
      const destination = context.createMediaStreamDestination()
      const glottis = context.createOscillator()
      glottis.type = "sawtooth"
      glottis.frequency.value = 125
      const vowels = [[730, 1090, 2440], [270, 2290, 3010], [530, 1840, 2480], [300, 870, 2240], [570, 840, 2410]]
      const syllables = context.createGain()
      syllables.gain.value = 0.55
      const rhythm = context.createOscillator()
      rhythm.frequency.value = 4
      const depth = context.createGain()
      depth.gain.value = 0.45
      rhythm.connect(depth).connect(syllables.gain)
      const filters = [1, 0.5, 0.25].map(weight => {
        const filter = context!.createBiquadFilter()
        filter.type = "bandpass"
        filter.Q.value = 9
        const gain = context!.createGain()
        gain.gain.value = weight * 6
        glottis.connect(filter).connect(gain).connect(syllables)
        return filter
      })
      output = context.createGain()
      output.gain.value = 0
      syllables.connect(output).connect(destination)
      let vowel = 0
      setInterval(() => {
        vowel = (vowel + 1) % vowels.length
        filters.forEach((filter, index) => filter.frequency.setTargetAtTime(vowels[vowel]![index]!, context!.currentTime, 0.03))
      }, 170)
      glottis.start()
      rhythm.start()
      void context.resume()
      return destination.stream
    }

    const probe: Probe = {
      acquisitions: 0,
      hold: false,
      deny: 0,
      tracks: () => streams.flatMap(stream => stream.getTracks()).map(track => ({ readyState: track.readyState, enabled: track.enabled })),
      peers: () => peers.length,
      dropCall() {
        // What the browser sees when the network goes: the peer connection fails.
        const peer = peers.at(-1)!
        peer.close()
        peer.onconnectionstatechange?.(new Event("connectionstatechange"))
      },
      talk(on) {
        output?.gain.setTargetAtTime(on ? 0.5 : 0, context!.currentTime, 0.01)
      },
      release: () => releaseHeld(),
    }
    window.probe = probe
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      probe.acquisitions += 1
      if (probe.hold) await new Promise<void>(resolve => { releaseHeld = resolve })
      if (probe.deny > 0) {
        probe.deny -= 1
        throw new DOMException("denied", "NotAllowedError")
      }
      // The real call (Chrome's fake device) exercises the permission; the call carries the voice.
      const real = await original(constraints)
      streams.push(real)
      real.getTracks().forEach(track => track.stop())
      const stream = voice()
      streams.push(stream)
      return stream
    }
    const Native = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Native {
      constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) {
        super(...args)
        peers.push(this)
      }
    } as typeof RTCPeerConnection
  })
})

test.afterEach(async ({ request }) => {
  await expect.poll(async () => (await serverTest(request)).running, { timeout: 15_000 }).toBe(false)
  await keys(request, false)
})

test("starts only on request, hears a question, shows input, level and answer, and relistens", async ({ page, request }) => {
  test.setTimeout(60_000)
  await script(request, [{ sentences: ["Guten Tag.", "Wie kann ich helfen?"], pause: 0.2 }, { sentences: ["Gern geschehen."] }])
  await page.goto("/system?abschnitt=tests")
  await expect(page.getByRole("button", { name: "Mikrofontest starten" })).toBeEnabled()
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.probe.acquisitions)).toBe(0)
  expect((await serverTest(request)).running).toBe(false)

  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(status(page)).toHaveText("Mikrofon aktiv", { timeout: 15_000 })
  expect((await serverTest(request)).clients).toEqual(["device"])
  await page.evaluate(() => window.probe.talk(true))
  await expect.poll(() => page.getByRole("meter", { name: "Mikrofonpegel" }).evaluate(meter => (meter as HTMLMeterElement).value)).toBeGreaterThan(0.3)
  await page.waitForTimeout(1000)
  await page.evaluate(() => window.probe.talk(false))

  await expect(page.locator(".line").filter({ hasText: "Guten Tag. Wie kann ich helfen?" })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(".line")).toHaveCount(2)
  // Delivered only after the page's playback: the history keeps the whole answer.
  await expect.poll(async () => (await serverTest(request)).history.filter(message => message.role === "assistant").map(message => message.content), { timeout: 15_000 }).toEqual(["Guten Tag. Wie kann ich helfen?"])

  // Follow-up stays Zuruf's; after its window the button opens the next turn.
  const relisten = page.getByRole("button", { name: "Weiter zuhören" })
  await expect(relisten).toBeEnabled({ timeout: 15_000 })
  await relisten.click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Gern geschehen." })).toBeVisible({ timeout: 15_000 })
  expect((await serverTest(request)).questions).toHaveLength(2)

  await page.getByRole("searchbox", { name: "Transkript durchsuchen" }).fill("Gern")
  await expect(page.locator(".line")).toHaveCount(1)

  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect(status(page)).toHaveText("Mikrofon aus")
  await expect.poll(() => allEnded(page)).toBe(true)
  await expect.poll(async () => (await serverTest(request)).running).toBe(false)
})

test("a long answer keeps the call: the muted live track carries it past the 3 s media watchdog", async ({ page, request }) => {
  test.setTimeout(60_000)
  const long = [
    "Der NAO ist ein humanoider Roboter, der auf Messen Besucher begrüßt und Fragen beantwortet.",
    "Er hört über ein Mikrofon zu, versteht die Frage und spricht seine Antwort Satz für Satz.",
  ]
  await script(request, [{ sentences: long }])
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect(status(page)).toHaveText("Antwort wird wiedergegeben", { timeout: 15_000 })
  // Both sentences take about 5 s each with the timing stand-in; the track stays live and muted.
  await page.waitForTimeout(3500)
  const during = await tracks(page)
  expect(during.at(-1)).toEqual({ readyState: "live", enabled: false })
  await expect.poll(async () => (await serverTest(request)).history.filter(message => message.role === "assistant").map(message => message.content), { timeout: 20_000 }).toEqual([long.join(" ")])
  const after = await serverTest(request)
  expect(after.history.some(message => message.interrupted)).toBe(false)
  expect(after.clients).toEqual(["device"])
  expect(await page.evaluate(() => window.probe.peers())).toBe(1)
  expect((await tracks(page)).at(-1)).toEqual({ readyState: "live", enabled: true })
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("speaks the spoken copy with the applied voice settings and ends the speech with the test", async ({ page, request }) => {
  test.setTimeout(60_000)
  const applied = (await (await request.get("/api/config/applied")).json()).applied
  await script(request, [{ sentences: ["Erster Satz.", "Zweiter Satz, der etwas länger ist."], pause: 0.2 }])
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect.poll(() => page.evaluate(() => window.speechProbe.spoken.length)).toBeGreaterThan(0)
  const [first] = await page.evaluate(() => window.speechProbe.spoken)
  expect(first).toMatchObject({ text: "Erster Satz.", lang: "de-DE", voice: "Test Deutsch", rate: applied.speech_speed / 100, volume: applied.volume / 100 })
  // The second sentence follows only after the first ended locally.
  await expect.poll(() => page.evaluate(() => window.speechProbe.spoken.map(utterance => utterance.text)), { timeout: 10_000 }).toEqual(["Erster Satz.", "Zweiter Satz, der etwas länger ist."])
  const before = await page.evaluate(() => window.speechProbe.counters.cancels)
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.speechProbe.counters.cancels)).toBeGreaterThan(before)
  await expect.poll(() => allEnded(page)).toBe(true)
  await expect.poll(async () => (await serverTest(request)).running, { timeout: 15_000 }).toBe(false)
  // Nothing was delivered as heard after the cut: the history keeps no complete answer.
  expect((await serverTest(request)).history.filter(message => message.role === "assistant" && !message.interrupted).map(message => message.content)).not.toContain("Erster Satz. Zweiter Satz, der etwas länger ist.")
})

test("without a voice the answer is shown, counted as heard and the test is told", async ({ page, request }) => {
  test.skip(test.info().project.name === REAL_SPEECH_PROJECT, "needs the double")
  test.setTimeout(60_000)
  await script(request, [{ sentences: ["Guten Tag.", "Wie kann ich helfen?"], pause: 0.2 }])
  await page.addInitScript(() => { window.speechProbe.counters.voices = false })
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Guten Tag. Wie kann ich helfen?" })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("keine Sprachausgabe-Stimme")).toBeVisible()
  expect(await page.evaluate(() => window.speechProbe.spoken)).toEqual([])
  await expect.poll(async () => (await serverTest(request)).history.filter(message => message.role === "assistant").map(message => message.content), { timeout: 15_000 }).toEqual(["Guten Tag. Wie kann ich helfen?"])
  await expect(page.getByRole("button", { name: "Weiter zuhören" })).toBeEnabled({ timeout: 15_000 })
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("real speech: the browser's own speechSynthesis speaks an answer and the delivery completes", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== REAL_SPEECH_PROJECT, "runs in the project browser-test-speech")
  test.setTimeout(90_000)
  await script(request, [{ sentences: ["Guten Tag.", "Wie kann ich helfen?"], pause: 0.2 }])
  await page.goto("/system?abschnitt=tests")
  const voices = await page.evaluate(() => new Promise<string[]>(resolve => {
    const list = () => speechSynthesis.getVoices().map(voice => `${voice.name} (${voice.lang})`)
    if (list().length) { resolve(list()); return }
    speechSynthesis.addEventListener("voiceschanged", () => resolve(list()), { once: true })
    setTimeout(() => resolve(list()), 3_000)
  }))
  testInfo.annotations.push({ type: "voices", description: voices.join("; ") || "none" })
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Guten Tag. Wie kann ich helfen?" })).toBeVisible({ timeout: 15_000 })
  await expect.poll(async () => (await serverTest(request)).history.filter(message => message.role === "assistant").map(message => message.content), { timeout: 45_000 }).toEqual(["Guten Tag. Wie kann ich helfen?"])
  const spoken = await page.evaluate(() => window.speechProbe.spoken)
  if (voices.length) {
    expect(spoken.map(utterance => utterance.text)).toEqual(["Guten Tag.", "Wie kann ich helfen?"])
    testInfo.annotations.push({ type: "voice used", description: spoken.map(utterance => utterance.voice ?? `default (${utterance.lang})`).join("; ") })
  } else {
    await expect(page.getByText("keine Sprachausgabe-Stimme")).toBeVisible()
    expect(spoken).toEqual([])
  }
  testInfo.annotations.push({ type: "audible", description: "not proven: a headless run cannot hear the output" })
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("a dropped call reconnects with a fresh secret and the conversation goes on", async ({ page, request }) => {
  test.setTimeout(60_000)
  await script(request, [{ sentences: ["Erste Antwort."] }, { sentences: ["Nach dem Neuaufbau."] }])
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Erste Antwort." })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("button", { name: "Weiter zuhören" })).toBeEnabled({ timeout: 15_000 })

  await page.evaluate(() => window.probe.dropCall())
  await expect(page.getByText("Die Audioverbindung wurde unterbrochen. Neuer Verbindungsversuch …")).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.probe.peers()), { timeout: 10_000 }).toBe(2)
  await expect(status(page)).toHaveText("Mikrofon bereit", { timeout: 10_000 })
  await expect.poll(async () => (await serverTest(request)).clients, { timeout: 10_000 }).toEqual(["device"])
  expect((await tracks(page)).at(-1)?.readyState).toBe("live")

  await page.getByRole("button", { name: "Weiter zuhören" }).click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Nach dem Neuaufbau." })).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("a denied microphone is explained, claims nothing, and a retry works", async ({ page, request }) => {
  await page.goto("/system?abschnitt=tests")
  await page.evaluate(() => { window.probe.deny = 1 })
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Mikrofonzugriff verweigert" })).toBeVisible()
  expect((await serverTest(request)).running).toBe(false)
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(status(page)).toHaveText("Mikrofon aktiv", { timeout: 15_000 })
  await expect(page.getByRole("alert")).toHaveCount(0)
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("missing keys come back as the server's message and release the microphone", async ({ page, request }) => {
  await keys(request, false)
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Schlüssel" })).toBeVisible()
  await expect.poll(() => allEnded(page)).toBe(true)
  await expect(page.getByRole("button", { name: "Mikrofontest starten" })).toBeEnabled()
  await keys(request, true)
})

test("leaving the tests during the permission prompt or the setup ends everything", async ({ page, request }) => {
  await page.goto("/system?abschnitt=tests")
  await page.evaluate(() => { window.probe.hold = true })
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(page.getByRole("button", { name: "Start abbrechen" })).toBeVisible()
  await page.getByRole("navigation", { name: "Systembereiche" }).getByRole("link", { name: "Übersicht" }).click()
  await page.evaluate(() => window.probe.release())
  await expect.poll(() => allEnded(page)).toBe(true)
  expect((await serverTest(request)).running).toBe(false)

  await page.evaluate(() => { window.probe.hold = false })
  await page.getByRole("navigation", { name: "Systembereiche" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect.poll(async () => (await serverTest(request)).running, { timeout: 10_000 }).toBe(true)
  await page.getByRole("navigation", { name: "Systembereiche" }).getByRole("link", { name: "Übersicht" }).click()
  await expect(page.getByRole("heading", { name: "Betriebsbereitschaft" })).toBeVisible()
  await expect.poll(() => allEnded(page)).toBe(true)
  await expect.poll(async () => (await serverTest(request)).running, { timeout: 15_000 }).toBe(false)
})

test("repeated starts and stops leave one test and a fresh transcript", async ({ page, request }) => {
  test.setTimeout(60_000)
  await script(request, [{ sentences: ["Erster Lauf."] }, { sentences: ["Zweiter Lauf."] }])
  await page.goto("/system?abschnitt=tests")
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await page.getByRole("button", { name: "Start abbrechen" }).click()
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Erster Lauf." })).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(async () => (await serverTest(request)).running, { timeout: 15_000 }).toBe(false)
  await page.getByRole("button", { name: "Mikrofontest starten" }).click()
  await expect(page.locator(".line")).toHaveCount(0)
  await ask(page)
  await expect(page.locator(".line").filter({ hasText: "Zweiter Lauf." })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(".line").filter({ hasText: "Erster Lauf." })).toHaveCount(0)
  const live = (await tracks(page)).filter(track => track.readyState === "live")
  expect(live).toHaveLength(1)
  await page.getByRole("button", { name: "Test beenden", exact: true }).click()
  await expect.poll(() => allEnded(page)).toBe(true)
})

test("browser test controls fit desktop, tablet and phone", async ({ page }) => {
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/")
    await expect(page.getByRole("link", { name: "Gespräch ohne NAO testen" })).toBeVisible()
    await expect(page.getByRole("searchbox", { name: "Transkript durchsuchen" })).toHaveCount(0)
    await page.getByRole("link", { name: "Gespräch ohne NAO testen" }).click()
    await expect(page.getByRole("button", { name: "Mikrofontest starten" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Übernommene Konfiguration" })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  }
})

test("the disconnected dashboard opens tests without starting a microphone", async ({ page, request }) => {
  const applied = (await (await request.get("/api/config/applied")).json()).applied
  await page.goto("/")
  await expect(page.getByRole("combobox", { name: "Audioquelle" })).toHaveCount(0)
  await page.getByRole("link", { name: "Gespräch ohne NAO testen" }).click()
  await expect(page).toHaveURL(/system\?abschnitt=tests$/)
  await expect(page.getByRole("navigation", { name: "Systembereiche" }).getByRole("link", { name: "Tests" })).toHaveAttribute("aria-current", "page")
  await expect(page.locator(".test-configuration-list")).toContainText(`Revision ${applied.revision}`)
  await expect(page.locator(".test-configuration-list")).toContainText(applied.llm_model)
  expect(await page.evaluate(() => window.probe.acquisitions)).toBe(0)
  await expect(status(page)).toHaveText("Mikrofon aus")
})

test("a connected NAO keeps the dashboard focused on the robot", async ({ page, request }) => {
  await page.goto("/")
  await expect(page.getByRole("button", { name: "Gespräch starten", exact: true })).toBeDisabled()
  await request.post("/api/test/driver", { data: { events: [{ type: "picture", connection: { state: "connected", address: "192.0.2.10" }, conversation_state: "idle" }] } })
  await expect(page.getByRole("button", { name: "Gespräch starten", exact: true })).toBeEnabled()
  await expect(page.getByRole("link", { name: "Gespräch ohne NAO testen" })).toHaveCount(0)
  await page.getByRole("link", { name: "System", exact: true }).click()
  await page.getByRole("navigation", { name: "Systembereiche" }).getByRole("link", { name: "Tests" }).click()
  await expect(page.getByRole("button", { name: "Mikrofontest starten" })).toBeDisabled()
  await expect(page.getByText("Für den Browser-Test zuerst den Roboter trennen.")).toBeVisible()
  expect((await (await request.get("/api/robot/status")).json()).state).toBe("connected")
  await request.post("/api/robot/disconnect")
})
