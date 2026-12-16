"""Embedded Zuruf for the Realtime WebRTC browser test (vschroeter/Zuruf#483).

One FastAPI app, as the fair server will embed it: a ``ZurufSession`` with
``RemoteDevice(delivery="text")`` and fake speech services, a scripted answer backend,
and a ``ZurufGateway`` whose Realtime endpoints the unmodified OpenAI Agents SDK calls
over WebRTC. Only Zuruf's public API. No keys, no network, no operator data.

``/test/*`` drives and observes the session for the Playwright test; the page and the
SDK bundle are served from the same origin, so no CORS is needed.
"""

from __future__ import annotations

import asyncio
import os
import sys
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from zuruf import (
    Answer,
    RemoteDevice,
    ServiceError,
    ZurufGateway,
    ZurufProject,
    ZurufSession,
)

HERE = Path(__file__).resolve().parent
SDK = HERE.parents[1] / "node_modules" / "@openai" / "agents-realtime" / "dist" / "bundle"
PORT = int(os.environ.get("NAO_FAIR_REALTIME_TEST_PORT", "8002"))

PROJECT = {
    "name": "Realtime browser test",
    "language": "de",
    "services": {"stt": {"provider": "fake"}, "tts": {"provider": "fake"}},
    "session": {
        "activation": "manual",
        "turn_end": "speech",
        "turn_detection": "vad",
        "silence_seconds": 0.6,
        "listen_seconds": 3.0,
        "follow_up": True,
        "delivery_timeout_seconds": 60.0,
        "feedback": {"cooldown_seconds": 0.0},
    },
}


class ScriptedAnswers:
    """The answer backend: each turn takes the next scripted answer.

    The fake STT hears the same demo text in every turn, so the test queues what the
    model says: sentences streamed ``pause`` seconds apart, or a service failure.
    """

    def __init__(self) -> None:
        self.script: list[dict] = []
        self.questions: list[str] = []

    async def reply(self, question, *, on_text=None, **_):
        self.questions.append(question)
        step = self.script.pop(0) if self.script else {"sentences": ["Ja."]}
        if step.get("fail"):
            raise ServiceError(step["fail"])
        sentences = step["sentences"]
        for index, sentence in enumerate(sentences):
            if index:
                await asyncio.sleep(step.get("pause", 0.0))
            if on_text is not None:
                # The space after a sentence tells Zuruf it is complete, as a model's
                # stream does; the streamed text must stay the start of the answer.
                last = index == len(sentences) - 1
                await on_text(sentence if last else sentence + " ")
        return Answer(text=" ".join(sentences), model="scripted", language="de")


answers = ScriptedAnswers()
events: list[dict] = []
state: dict = {}


async def record(session: ZurufSession) -> None:
    """Keeps the session's events, without text, for the evidence of the event order."""
    with session.subscribe() as queue:
        while True:
            event = await queue.get()
            details = event.details or {}
            entry = {"kind": event.kind, "state": str(event.state), "phase": str(event.phase)}
            if reason := details.get("reason"):
                entry["reason"] = reason
            events.append(entry)


@asynccontextmanager
async def lifespan(app: FastAPI):
    project = ZurufProject.model_validate(PROJECT)
    async with ZurufSession.open(
        project, credentials={}, device=RemoteDevice(delivery="text"), backend=answers
    ) as session:
        gateway = ZurufGateway(session)
        state["session"], state["gateway"] = session, gateway
        recorder = asyncio.create_task(record(session))
        try:
            yield
        finally:
            recorder.cancel()
            with suppress(asyncio.CancelledError):
                await recorder


app = FastAPI(lifespan=lifespan)


@app.post("/v1/realtime/calls")
async def calls(request: Request):
    return await state["gateway"].webrtc_fastapi(request)


@app.post("/v1/realtime/client_secrets")
async def client_secrets(request: Request):
    return await state["gateway"].client_secrets_fastapi(request)


@app.get("/")
async def page():
    return FileResponse(HERE / "page.html", headers={"Cache-Control": "no-store"})


@app.get("/page.js")
async def script():
    return FileResponse(HERE / "page.js", media_type="text/javascript")


@app.get("/sdk/{name}")
async def sdk(name: str):
    path = SDK / name
    if path.suffix != ".mjs" or path.parent != SDK or not path.is_file():
        return Response(status_code=404)
    return FileResponse(path, media_type="text/javascript")


@app.post("/test/script")
async def script_answers(request: Request):
    """Queues the next answers: ``[{"sentences": [...], "pause": s} | {"fail": code}]``."""
    answers.script.extend(await request.json())
    return {"queued": len(answers.script)}


@app.get("/test/state")
async def observe():
    session: ZurufSession = state["session"]
    return JSONResponse(
        {
            "state": str(session.state),
            "history": [dict(message) for message in session.history],
            "clients": [client.role for client in state["gateway"].clients],
            "events": events,
            "questions": answers.questions,
        }
    )


@app.post("/test/reset")
async def reset():
    session: ZurufSession = state["session"]
    await session.interrupt()
    await asyncio.wait_for(session.wait_until_ready(), 10)
    session.clear_history()
    answers.script.clear()
    answers.questions.clear()
    events.clear()
    return {"ok": True}


@app.post("/test/close")
async def close():
    """Closes the session as the host's shutdown does; its WebRTC calls end with it."""
    await state["session"].close()
    return {"ok": True}


if __name__ == "__main__":
    if not SDK.is_dir():
        sys.exit(f"The Agents SDK bundle is missing: run pnpm install ({SDK}).")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
