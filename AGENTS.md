# NAO Fair frontend

Read [requirements.md](requirements.md) for current UI scope and [README.md](README.md)
for setup and checks. For configuration, dialogs, or lifecycle changes, read the
sibling server's [glossary](../nao-fair-server/GLOSSARY.md) and relevant
[behavior section](../nao-fair-server/docs/behavior.md). In a standalone clone,
these documents are in the `icampus-wildau/nao-fair-server` repository.

- UI labels are German; engineering terminology follows the glossary.
- `src/stores/console.ts` handles API actions and draft state; `src/model/` holds
  pure state/comparison logic; `src/api/` holds transport and API calls.
- The backend supplies connection and applied state on `/api/events`; the
  conversation's display state and lines come from Zuruf's operator channel
  (`src/stores/conversation.ts`, `src/model/conversation.ts`).
  Keep editable drafts separate from those reports. Selecting a scenario fills
  drafts; Apply changes runtime configuration.
- The four main areas are Dashboard, Roboter, LLM-Studio, and System. Interactions,
  dialogs, and scenarios live within Studio; legacy paths redirect there.
- One conversation implementation: the server's embedded Zuruf session. The app
  joins `/api/zuruf` as `control` only, never as a device. Presets, setups, the transcript
  relay and the browser PCM socket are gone (vschroeter/Zuruf#500); do not add
  fallbacks for old payloads or an older `api_version`.
- Update `src/model/types.ts`, `src/api/client.ts`, and server payloads together
  when changing the API, and raise the server's `api_version` with a removal. Keep
  tests for reconnects and revision conflicts relevant.
- `docs/ux-*-2026-10-29.md` are historical reports, not current requirements.

Run the checks listed in the README for the affected layer. Browser tests use a
temporary server store; use those fixtures rather than operator data or keys.
