# nao-fair-frontend

*Operator UI for one NAO at a fair or exhibition.*

![Node](https://img.shields.io/badge/node-22.12%2B-blue?style=flat-square)
![CI](https://img.shields.io/github/actions/workflow/status/icampus-wildau/nao-fair-frontend/ci.yml?style=flat-square&label=CI)
![License: Apache 2.0](https://img.shields.io/badge/license-Apache%20License%202.0-blue)

Vue UI for one robot. Install, local start, and the production container are in the [nao-fair repository](https://github.com/icampus-wildau/nao-fair). A robot is not required to edit and apply configuration.

## Start

Needs Git, pnpm, and Node.js 22.12+.

```bash
git clone --recurse-submodules https://github.com/icampus-wildau/nao-fair.git
cd nao-fair
./install.sh

# Run the UI
./start-nao-fair.sh       # built UI at http://127.0.0.1:8000

# ... or start in development mode
./start-nao-fair-dev.sh   # http://127.0.0.1:5173, API stays on port 8000
```

This directory alone, when the server is already running:

```bash
pnpm install --frozen-lockfile
pnpm run dev     # proxies /api, including WebSocket, to the backend
pnpm run build   # writes dist/; the fair server serves it on the next start
```

`NAO_FAIR_API_URL` overrides the proxy target. The default is `http://127.0.0.1:8000`. `pnpm run dev` and `pnpm run build` run on the host, even when the server is in the Dev Container. The container shares the host network.

## Latency and announcement settings

**LLM-Studio → Modell / Generierung** sets the reasoning effort, preparing the request at activation, the history length and the limit per model request; **Roboter → Sprache & Audio** switches follow-up questions; **Roboter → Ansagen & Befehle** sets holding phrases, spoken error messages per error class and the voice commands with their German phrases (`src/model/announcements.ts`, `src/components/PhraseField.vue`). Empty fields use Zuruf's defaults, which `GET /api/config/zuruf-defaults` serves as placeholders; **Vorgabe bearbeiten** copies Zuruf's phrase into the field. A new feedback class is one entry in `FEEDBACK_CLASSES`.

## Advanced Zuruf settings

**System → Erweitert** edits Zuruf settings that have no form of their own (session timings, other phrases, another STT or LLM provider or model). `src/components/SchemaField.vue` renders the allowed part of Zuruf's schema that `GET /api/config/advanced` serves: tables, strings, numbers, booleans, enums, string lists and option maps; empty fields show the value that applies without them. The **TOML** view edits the same overlay with `smol-toml` (`src/model/advanced.ts`). The server checks each draft (`POST /api/config/advanced/check`) and refuses an Apply with errors; what may be set and why is in the server's [behavior](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md#advanced-zuruf-settings). The LLM and robot screens name each of their fields that the overlay overrides. An unapplied advanced draft is not kept in the local draft backup, as it may hold a key typed by mistake.

## Conversation without a NAO

Under **System → Tests**, **Mikrofontest starten** runs the applied pipeline with a transcript and input level. Opening the tests does not start the microphone. **Test beenden**, or leaving the test area, releases it. With no robot connected, **Gespräch ohne NAO testen** on the dashboard opens that screen.

The page (`src/api/browser-test.ts`) claims the test over the server's socket `/api/browser-test` and calls its Zuruf session with the OpenAI Agents SDK over WebRTC, text output and Zuruf's extensions `input.activate`, `state` and `output_text.played`. The browser speaks each sentence with speech synthesis (`src/api/browser-speech.ts`) and reports it as played when it ends.

The robot's conversation runs in the server as one embedded Zuruf session; this app only reads it over `/api/zuruf` and sends commands over Fair's HTTP routes. How the conversation starts (manual activation only), which name aliases stop commands accept, when the lines are kept or cleared, Zuruf's default spoken feedback and the remaining limits are in the server's [behavior: architecture](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md#architecture).

Requirements are the [server setup](https://github.com/icampus-wildau/nao-fair-server#test-the-conversation-without-a-nao), the API keys, and microphone permission on localhost or HTTPS.

## Zuruf client

`zuruf-client`, the TypeScript client of [Zuruf](https://github.com/vschroeter/Zuruf), is not on npm yet. `vendor/` holds the tarball packed from `clients/typescript` of Zuruf; the file name carries the full SHA it was packed at and `pnpm-lock.yaml` its integrity hash. That SHA may be older than the server's pin when `clients/typescript` did not change in between: the current file is from 5eb87027, and the server pins d6ee334f with the same client sources (`git diff 5eb87027 d6ee334f -- clients/typescript` is empty). Installing it needs no Git and runs no build script. To move the pin, pack the new commit and replace the file and the `package.json` entry:

```bash
git -C ../Zuruf archive <sha> clients/typescript | tar -x -C /tmp/zuruf-client
pnpm -C /tmp/zuruf-client/clients/typescript install --frozen-lockfile   # builds dist/
pnpm -C /tmp/zuruf-client/clients/typescript pack --pack-destination /tmp/zuruf-client
cp /tmp/zuruf-client/zuruf-client-0.1.0.tgz vendor/zuruf-client-0.1.0-<sha>.tgz
pnpm add --ignore-scripts zuruf-client@file:vendor/zuruf-client-0.1.0-<sha>.tgz   # then delete the old file
```

## Development documentation

[requirements.md](requirements.md) describes the current four main areas and
Studio workflow; [AGENTS.md](AGENTS.md) points to implementation boundaries.
The server owns the shared [glossary](https://github.com/icampus-wildau/nao-fair-server/blob/main/GLOSSARY.md),
[behavior rules](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md),
and [decisions](https://github.com/icampus-wildau/nao-fair-server/tree/main/docs/adr).
Dated reports under `docs/` are historical UX evidence.

## Checks

```bash
pnpm test
pnpm run typecheck
pnpm run test:e2e
```

`pnpm run test:e2e` builds the production client and starts a test server on port 8001, a preview on port 4183 and an embedded Zuruf on port 8002. All three ports must be free. The test server uses a temporary directory and no stored secrets. Its fake robot opens a real Zuruf session (fake speech recognition, scripted answers), so the specs read state and lines over `/api/zuruf`; the driver (`POST /api/test/driver`) plays turns with `{"type": "turn", "visitor", "nao", "hold"?}` and `{"type": "release"}`.

The project `realtime-webrtc` (`e2e/realtime-webrtc.spec.ts`) runs the unmodified OpenAI Agents SDK (`@openai/agents-realtime`, pinned to the version Zuruf tests) in Chromium against `e2e/realtime-webrtc/server.py`: a FastAPI app with `RemoteDevice(delivery="text")`, fake speech services and scripted answers. It covers text output over WebRTC, the extensions `input.activate`, `state` and `output_text.played`, playback reports after browser speech, interruptions, errors and shutdown. `pnpm exec playwright test --project realtime-webrtc` runs only it; `REALTIME_EVIDENCE=1` prints the sanitized event order. Chromium on Linux finds speech synthesis voices through speech-dispatcher; without a voice, the test of real synthesis is skipped and the others use a mock speaker with the same callbacks.

`e2e/browser-test.spec.ts` runs System → Tests against the test server's real browser test: its Zuruf session and WebRTC call, with Zuruf's fake STT and scripted answers (`/api/test/browser-test/*` in `nao_fair/test_server.py`) and placeholder keys. The page gets a synthetic voice instead of the fake device's tone, so that the voice activity detection hears speech.

It needs the Python environment of the neighboring `nao-fair-server` checkout and Chromium. Installed Chromium or Brave is detected. Otherwise set `CHROME_PATH`, or run `pnpm exec playwright install chromium`. `NAO_FAIR_TEST_PYTHON` overrides the Python path. The default is `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on Linux, in the neighboring server checkout. Run the browser check in WSL when the backend is in WSL.

```powershell
$env:NAO_FAIR_TEST_PYTHON = "C:\nao-fair\nao-fair-server\.venv\Scripts\python.exe"
pnpm run test:e2e
```
