import { defineConfig, devices } from "@playwright/test"
import { existsSync } from "node:fs"

const browserPath = process.env.CHROME_PATH || ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/brave.com/brave/brave"].find(existsSync)
const apiUrl = "http://127.0.0.1:8001"
const python = process.env.NAO_FAIR_TEST_PYTHON || (process.platform === "win32" ? "../nao-fair-server/.venv/Scripts/python.exe" : "../nao-fair-server/.venv/bin/python")
const realtime = "realtime-webrtc.spec.ts"

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4183",
    trace: "retain-on-failure",
    launchOptions: { ...(browserPath ? { executablePath: browserPath } : {}), args: ["--use-fake-device-for-media-stream"] },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: realtime, grepInvert: /real speech/ },
    {
      // The browser test's own speechSynthesis instead of the double (vschroeter/Zuruf#498).
      // Without voices the browser test reports that and the run still checks the delivery.
      name: "browser-test-speech",
      testMatch: "browser-test.spec.ts",
      grep: /real speech/,
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          ...(browserPath ? { executablePath: browserPath } : {}),
          args: ["--use-fake-device-for-media-stream", "--enable-speech-dispatcher"],
        },
      },
    },
    {
      // Realtime over WebRTC against an embedded Zuruf (vschroeter/Zuruf#483). Speech
      // dispatcher gives Chrome on Linux its speech synthesis voices.
      name: "realtime-webrtc",
      testMatch: realtime,
      use: {
        // No device preset: its user agent would hide the browser under test.
        permissions: ["microphone"],
        launchOptions: {
          ...(browserPath ? { executablePath: browserPath } : {}),
          args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--enable-speech-dispatcher"],
        },
      },
    },
  ],
  webServer: [
    {
      command: `"${python}" e2e/start-server.py`,
      url: `${apiUrl}/api/robot/status`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "pnpm run build && pnpm exec vite preview --host 127.0.0.1 --port 4183 --strictPort",
      url: "http://127.0.0.1:4183",
      env: { NAO_FAIR_API_URL: apiUrl },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `"${python}" e2e/realtime-webrtc/server.py`,
      url: "http://127.0.0.1:8002/test/state",
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
})
