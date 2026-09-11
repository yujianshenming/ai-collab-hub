from __future__ import annotations

import io
import os
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

try:
    import docx
    import pypdf
    from fastapi import FastAPI, File, Form, HTTPException, UploadFile
    from fastapi.responses import FileResponse
    from fastapi.staticfiles import StaticFiles
except ImportError as exc:  # pragma: no cover - startup guidance
    raise SystemExit(
        "Missing dependencies. Install them with: python -m pip install fastapi uvicorn python-multipart python-docx pypdf"
    ) from exc

from hermes_agent import HermesAgent, result_to_dict
from hermes.llm.client import LLMUnavailable


ROOT = Path(__file__).parent
STATIC_DIR = ROOT / "static"
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
DEBUG_INPUT_ENABLED_ENV = "HERMES_DEBUG_INPUT"
MAX_DEBUG_INPUT_BYTES = 4 * 1024

app = FastAPI(title="Hermes Agent", version="0.1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# In-process job store. This is intentionally local / single-instance: the
# harness run state lives in the API process so horizontal scaling is still a
# later-phase concern. Phase 4 of the architecture plan externalizes run state
# to PostgreSQL (see artifacts/backend-architecture-spec.md, section 3.2) so
# multiple API workers behind a load balancer can share it.
jobs: dict[str, dict] = {}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(ROOT / "index.html")


def parse_file_content(filename: str, content: bytes) -> str:
    suffix = Path(filename).suffix.lower()
    buffer = io.BytesIO(content)

    if suffix == ".docx":
        document = docx.Document(buffer)
        return "\n".join(paragraph.text for paragraph in document.paragraphs if paragraph.text.strip())

    if suffix == ".pdf":
        reader = pypdf.PdfReader(buffer)
        pages = [page.extract_text() or "" for page in reader.pages]
        return "\n".join(page.strip() for page in pages if page.strip())

    return content.decode("utf-8-sig", errors="ignore")


def _debug_input_enabled() -> bool:
    return os.getenv(DEBUG_INPUT_ENABLED_ENV, "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def _bounded_debug_payload(body: str) -> bytes:
    raw = body.encode("utf-8", errors="replace")
    if len(raw) <= MAX_DEBUG_INPUT_BYTES:
        return raw

    marker = b"\n[truncated]"
    if MAX_DEBUG_INPUT_BYTES <= len(marker):
        return marker[:MAX_DEBUG_INPUT_BYTES]

    prefix = raw[: MAX_DEBUG_INPUT_BYTES - len(marker)]
    prefix = prefix.decode("utf-8", errors="ignore").encode("utf-8")
    return prefix + marker


def _write_debug_input(body: str) -> None:
    if not _debug_input_enabled():
        return

    try:
        debug_dir = Path(os.getenv("HERMES_DEBUG_DIR", ROOT / "debug"))
        debug_dir.mkdir(parents=True, exist_ok=True)
        debug_file = debug_dir / "debug_input.txt"
        debug_file.write_bytes(_bounded_debug_payload(body))
        print(f"[DEBUG] Received document/text of length: {len(body)} chars, saved to {debug_file}")
    except Exception as e:
        print(f"[DEBUG] Failed to save debug input: {e}")


@app.post("/api/start-harness")
async def start_harness(
    document: UploadFile | None = File(default=None),
    text: str = Form(default=""),
    threshold: int = Form(default=85),
    student_persona: str = Form(default="auto"),
    transition_word: str = Form(default="下个阶段"),
) -> dict:
    """Queue a harness run and return immediately.

    The previous implementation called ``HermesAgent.run`` synchronously here,
    which blocked the entire event loop for the duration of dozens of LLM
    calls - the root cause of the "卡死" (hang) symptom. We now register a job
    and schedule the work on a dedicated daemon worker thread, so the
    request returns a ``run_id`` in milliseconds and the API stays responsive.
    Clients poll ``GET /api/runs/{run_id}`` for the outcome.
    """
    body = text
    if document and document.filename:
        if document.size is not None and document.size > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="uploaded file exceeds the size limit")

        raw = await document.read(MAX_UPLOAD_BYTES + 1)
        if len(raw) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="uploaded file exceeds the size limit")
        body = parse_file_content(document.filename, raw) or body

    _write_debug_input(body)

    run_id = uuid.uuid4().hex
    jobs[run_id] = {
        "run_id": run_id,
        "status": "pending",
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "result": None,
        "error": None,
    }
    # Run the harness on a dedicated daemon thread. This keeps the API event
    # loop completely free - even the synchronous ``harness.run`` (whose
    # ``chat()`` spins up its own ``asyncio.run`` internally) executes on the
    # worker thread, so request handling can never be blocked/"卡死".
    # Phase 4 upgrades this to a proper DB-backed worker pool for horizontal
    # scaling; for a single-machine tool a thread is the pragmatic choice.
    worker = threading.Thread(
        target=_run_job,
        args=(run_id, body, threshold, student_persona, transition_word),
        daemon=True,
    )
    worker.start()
    return {"run_id": run_id, "status": "pending"}


def _run_job(
    run_id: str,
    body: str,
    threshold: int,
    student_persona: str,
    transition_word: str,
) -> None:
    """Execute the (I/O-blocking) harness off the event loop. Failures are
    recorded as a ``failed`` job rather than crashing the process."""
    try:
        harness = HermesAgent()
        result = harness.run(body, threshold, student_persona, transition_word)
        payload = result_to_dict(result)
        if result.status == "failed":
            error = next(
                (
                    item.evaluation.error
                    for item in result.rounds
                    if item.evaluation.status == "failed" and item.evaluation.error
                ),
                "harness run failed",
            )
            jobs[run_id].update(status="failed", result=payload, error=error)
        else:
            jobs[run_id].update(status="completed", result=payload)
    except LLMUnavailable as exc:
        jobs[run_id].update(status="failed", error=f"LLM 不可用（重试/熔断后仍失败）: {exc}")
    except Exception as exc:  # noqa: BLE001 - record any failure instead of crashing
        jobs[run_id].update(status="failed", error=str(exc))


@app.get("/api/runs/{run_id}")
def get_run(run_id: str) -> dict:
    """Poll the status/outcome of a harness run started via /api/start-harness."""
    job = jobs.get(run_id)
    if job is None:
        raise HTTPException(status_code=404, detail="run not found")
    return job


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server:app", host="127.0.0.1", port=8000, reload=False)
