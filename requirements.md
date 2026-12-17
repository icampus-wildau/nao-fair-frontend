# NAO Fair frontend requirements

Current UI scope, reconciled with the implementation on 2026-11-05. NAO Fair is
an operator app for one NAO, initially targeting v6 at university fairs. UI labels
are German; engineering documentation is English. Visitors do not operate it.

Domain definitions and runtime rules are owned by the server repository:
[GLOSSARY.md](https://github.com/icampus-wildau/nao-fair-server/blob/main/GLOSSARY.md),
[behavior](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md),
and [ADRs](https://github.com/icampus-wildau/nao-fair-server/tree/main/docs/adr).
In the combined checkout they are in `../nao-fair-server/`.
The dated [UX review](docs/ux-review-2026-10-29.md) and
[implementation report](docs/ux-implementation-2026-10-29.md) record earlier work.

## Shell and navigation

Four main areas: **Dashboard**, **Roboter**, **LLM-Studio**, **System**. The
persistent header contains the robot address, known-robot suggestions,
connect/disconnect controls, actual connected name, and backend connection state.
Navigation and configuration editing remain usable without a robot; hardware
actions explain their availability. Display backend reports rather than invented
robot names, battery levels, connection success, or sensor activity.

Studio contains **Szenario**, **System-Prompt**, **Hintergrundwissen**,
**Örtlicher Kontext**, **Persönlichkeit**, **TTS-Ersetzungen**, **STT-Vokabular**,
**Modell / Generierung**, **Interaktionen**, and **Dialoge**. The `/interaktionen` and
`/schluessel` paths redirect to their current locations. Presets and setups are gone
(vschroeter/Zuruf#500); `/setups` is no route any more.

Roboter contains **Sprache & Audio**, **Vorgefertigte Texte**, **Ansagen & Befehle**
(holding phrases, spoken error messages, voice commands; vschroeter/Zuruf#632),
**Bewegung** and **Sensoren**.

Keep the established compact visual system: charcoal header, neutral surfaces,
lime active states, thin dividers, squared controls, and IBM Plex typography.
Support smaller screens, keyboard navigation, visible focus, labels, and readable
contrast. Use shared controls and tokens from the existing app.

## Editing and commands

- Backend applied state, browser drafts, saved content, and selected scenario are
  separate. Indicate dirty state and applied content without confusing selection
  with activation. A selected scenario may differ from the draft and runtime.
- **Lokal speichern** applies configuration on the server when no robot is connected. **Speichern und übertragen** applies it and sends it to a connected robot. **Zurücksetzen** discards draft changes.
  Studio coordinates language/content and interactions through separate requests.
  Show interruption consequences for language/robot Apply; interaction-only Apply
  and direct audio controls preserve the conversation.
- Loading a scenario fills the Studio draft. Saving or **Aktualisieren** stores
  the combination without applying it. Handle unsaved edits before replacement;
  show comparisons on demand. Robot/audio settings remain outside scenarios.
- Speech, conversation, motion, and explicit action tests run immediately. Audio
  volume/speed sliders persist on release and show local save/error feedback.
  Mounting a component or reconnecting a socket does not execute hardware actions.
- Confirm leaving a main area with dirty edits. Optional local draft recovery
  requires explicit restoration; it never includes secret input. Server updates
  preserve dirty drafts and notify their window; clean drafts follow applied state.
- Use expected revisions for Apply, expose conflicts, and avoid reporting success
  when the backend rejects or cannot complete a command.

## Dashboard and Roboter

- Dashboard shows the Zuruf session's four display states (Schläft, Hört zu, Denkt,
  Spricht), the open follow-up window, the microphone level and service errors in
  German; context-sensitive conversation controls; sensor feedback; assigned
  gestures; direct speech and common motions; and direct volume/speed controls.
- Transcript shows the user and assistant lines of Zuruf's history plus the running
  turn (marked as not final; the highest revision wins; a cut answer is marked),
  with timestamps, manual scrollback, search, copy/export, and resizing. State and
  lines come only from Zuruf's operator channel `/api/zuruf` (`zuruf-client`,
  `src/stores/conversation.ts`), keyed by the picture's `zuruf_session`; Fair keeps
  no transcript. Opening/reconnecting a browser replaces its lines with
  `ready.snapshot`, so a transcription-only line (LLM off) may vanish. The app joins
  as `control` but sends no conversation commands over that channel: actions stay
  on Fair's HTTP routes. Retention follows the server's "Conversation transitions":
  a robot or language Apply, stop-and-clear, a spoken stop, the idle reset, a
  disconnect and a server restart empty the lines; stop, stop speech, interaction
  Apply, the sliders and a dialog reset keep them. Interim and transcription-only
  lines are shown live and not retained.
- A robot conversation starts only on an operator action (start button, typed
  message, bound sensor); there is no wakeword and no voice barge-in. The dashboard
  shows the follow-up window that opens after an answer. Spoken stop commands accept
  the robot's name and the aliases NAO, Nau and Now; the lines keep what the visitor
  said. Failed turns get Zuruf's default spoken feedback and an `action.failed`
  `conversation` notice; the app invents no messages of its own. See the server's
  [behavior at a glance](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md#conversation-behavior-at-a-glance)
  and [remaining limits](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md#remaining-limits).
- Sensor display uses the seven supported sensors, including the top-down head
  view. Press indicators are transient feedback, not event history.
- Roboter groups audio/speech, conversation controls and timers, recognition,
  direct motions, and speech tests. Use backend capabilities and validation ranges.
  Microphone sensitivity and alternate voices are currently unsupported.
- Expose listening, idle-context-reset, thinking, and microphone-unmute timing in
  seconds with help text. Keep rarely changed settings collapsible. Supported
  motions are wave left/right, nod, shake, sit, stand, and stop.

## Studio content and model settings

- Exactly one system prompt, one personality, an optional local context, and any number of
  knowledge items are selected. Manage Markdown items with search, sorting,
  duplication, editing, and a source/preview switch, using one active text editor.
- New installations contain generic system-prompt and personality items only.
  Knowledge, local context, TTS/STT lists, dialogs, scenarios, and gesture actions
  start empty; a saved scenario may have no local context selected.
- Applied content is protected from deletion. For content referenced by saved
  scenarios, show dependencies and require a compatible replacement. Keep
  deletion checks on the backend as well as in the UI.
- Show combined prompt size estimates on demand. Persist useful editor/list state
  and expose existing keyboard shortcuts through help.
- TTS rules have source, replacement, enabled state, ordered priority, preview,
  and overlap information. STT vocabulary supports enabled terms, deduplication,
  and bulk import. These feed separate speech-processing steps.
- Model settings target the existing OpenAI integration; recognition uses Gladia.
  Offer only settings supported by the adapters. Cloud keys belong under System.
- The settings contract comes from the server (`/api/robot/capabilities`: `timing_ranges`,
  `gladia_regions`, `language_pattern`; see the server's `docs/behavior.md`). Inputs
  take their min, max and step from it, the Gladia region is a choice between the
  server's regions, and languages are two-letter lowercase codes. The Studio checks
  before Apply and names the field and range; it never clamps. The built-in fallback
  ranges in `src/model/drafts.ts` apply only until the capabilities have loaded.
  The maximum utterance is a whole number of seconds (5 to 60).

## Studio interactions and dialogs

- Seven triggers each have tap, double-tap, and long-press bindings, independent
  enabled switches, one action per gesture, and an explicit test action. The
  chest button and arm chord are not assignable actions.
- Actions cover fixed speech, conversation controls, speech stop, supported
  motion/stop, and next/previous/repeat/reset of the active dialog. Show fields
  appropriate to the selected action, including delivery and next-line yield.
- Dialogs are a library with at most one active dialog. Lines have stable ids;
  robot lines have a delivery, while human planning lines are unspoken. Provide
  ordering, Wrap, idle reset in minutes, and tests of applied playback.
- The Armed switch controls Standby, separately from whether the app holds the
  triggers. Follow the robot-reported switch and assignment-sync status.
- Playback position, interruption rules, and gesture timing follow server behavior
  and its robot-side counterpart; the browser does not simulate those rules.

## System and browser microphone test

System contains NAO/bridge/autostart diagnostics, robot program installation,
OpenAI/Gladia key management, and tests. Key fields are write-only and report
presence/source without retrieving a stored value. SSH installation has explicit
host-key and password steps; assignment sync uses the existing NAOqi connection.

**Gespräch ohne NAO testen** opens the tests while disconnected. Only
**Mikrofontest starten** requests the microphone and starts the cloud pipeline.
**Test beenden** or leaving the test area releases it. Show transcript, input
level, and browser speech synthesis; **Weiter zuhören** opens the next turn once the answer has been played.
Provide clear errors for missing prerequisites (localhost/HTTPS, microphone,
keys) and for a server that refuses the test's extensions.
This browser test is distinct from the deterministic test-server driver.

## API, persistence, and checks

The frontend uses FastAPI HTTP commands, `/api/events` WebSocket reports and the
read-only use of Zuruf's operator channel `/api/zuruf`, never direct NAOqi access. Keep payloads aligned with server `models.py`/`app.py` and
client `src/model/types.ts`/`src/api/client.ts`. A picture replaces reported state
on open/reconnect. Config/content/scenarios and known robots persist on the
server; the transcript is Zuruf's session history only; optional draft/UI state is browser-local.

Reuse Vue, Pinia, CodeMirror and `zuruf-client`. The server embeds one Zuruf
conversation (no Pipecat of its own; see the server's
[architecture](https://github.com/icampus-wildau/nao-fair-server/blob/main/docs/behavior.md#architecture))
and uses SQLite directly. The app checks `GET /api/system` `api_version` (3 since
vschroeter/Zuruf#500) and asks for a server restart when it is older; there is no
fallback to an older protocol. The local operator app has no login and binds to localhost
by default; do not describe a LAN authentication layer as already implemented.
PDF/RAG ingestion, a visitor kiosk, fleets, and historical telemetry remain
outside current scope.

Changes should preserve these acceptance paths:

1. Edit and apply while disconnected, then connect and receive the applied values.
2. Load/save a scenario without applying; apply language versus interactions and
   observe their different interruption behavior.
3. Receive a picture after reconnect, preserve dirty edits, and handle stale Apply.
4. Display real reported conversation/sensor events; on disconnect show Idle,
   clear transcript/presses, and disable hardware controls.
5. Edit/test gestures and dialogs, including planning lines and active selection.
6. Start/stop the browser microphone test only through its explicit controls.

Run the model tests, type check, and relevant Playwright checks described in
[README.md](README.md#checks). Browser fixtures use a temporary server store;
hardware/cloud acceptance needs a separate explicit run.
