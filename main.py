import asyncio
import base64
import binascii
import logging
import os
import sqlite3
import uuid
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("azure-job-poc")

BASE_DIR = Path(__file__).parent
FRONTEND_DIR = BASE_DIR / "frontend"
PROCESSING_SECONDS = int(os.getenv("PROCESSING_SECONDS", "300"))


def _default_db_path() -> Path:
    if env_path := os.getenv("JOBS_DB_PATH"):
        return Path(env_path)
    # On Azure App Service Linux, /home is persistent and writable even when wwwroot is read-only.
    azure_home = Path("/home")
    if os.getenv("WEBSITE_SITE_NAME") and azure_home.is_dir():
        return azure_home / "azure-job-poc-jobs.db"
    return BASE_DIR / "jobs.db"


DB_PATH = _default_db_path()

job_queue: asyncio.Queue[tuple[str, str, int]] | None = None
worker_task: asyncio.Task | None = None
job_events: dict[str, asyncio.Event] = {}


@contextmanager
def get_db():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                started_at TEXT,
                completed_at TEXT,
                result_message TEXT,
                error TEXT
            )
            """
        )
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
        if "started_at" not in cols:
            conn.execute("ALTER TABLE jobs ADD COLUMN started_at TEXT")


def row_to_dict(row: sqlite3.Row) -> dict:
    return {
        "job_id": row["job_id"],
        "filename": row["filename"],
        "size_bytes": row["size_bytes"],
        "status": row["status"],
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "completed_at": row["completed_at"],
        "result_message": row["result_message"],
        "error": row["error"],
    }


async def process_job(job_id: str, filename: str, delay_seconds: int) -> None:
    started_at = datetime.now(timezone.utc).isoformat()
    with get_db() as conn:
        conn.execute(
            "UPDATE jobs SET status = ?, started_at = ? WHERE job_id = ?",
            ("processing", started_at, job_id),
        )

    logger.info(
        "[3/4 STARTED] job_id=%s | filename=%s | waiting=%ds",
        job_id,
        filename,
        delay_seconds,
    )

    try:
        await asyncio.sleep(delay_seconds)

        completed_at = datetime.now(timezone.utc).isoformat()
        message = (
            "Document processed successfully after 5 minutes"
            if delay_seconds == 300
            else f"Document processed successfully after {delay_seconds} seconds"
        )
        with get_db() as conn:
            conn.execute(
                """
                UPDATE jobs
                SET status = ?, completed_at = ?, result_message = ?
                WHERE job_id = ?
                """,
                ("completed", completed_at, message, job_id),
            )
        logger.info(
            "[4/4 DONE]    job_id=%s | status=completed | result=%s",
            job_id,
            message,
        )
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        completed_at = datetime.now(timezone.utc).isoformat()
        logger.exception("Job %s failed: %s", job_id, exc)
        with get_db() as conn:
            conn.execute(
                """
                UPDATE jobs
                SET status = ?, completed_at = ?, error = ?
                WHERE job_id = ?
                """,
                ("failed", completed_at, str(exc), job_id),
            )
    finally:
        if ev := job_events.get(job_id):
            ev.set()


async def job_worker() -> None:
    """Process queued jobs strictly one at a time in FIFO order."""
    assert job_queue is not None
    while True:
        job_id, filename, delay_seconds = await job_queue.get()
        try:
            await process_job(job_id, filename, delay_seconds)
        finally:
            job_queue.task_done()


def requeue_pending_jobs(queue: asyncio.Queue[tuple[str, str, int]]) -> None:
    """Re-enqueue any unfinished jobs left in SQLite after a server restart."""
    with get_db() as conn:
        pending = conn.execute(
            """
            SELECT job_id, filename FROM jobs
            WHERE status IN ('queued', 'processing')
            ORDER BY created_at ASC
            """
        ).fetchall()
        if pending:
            conn.execute(
                """
                UPDATE jobs SET status = 'queued', started_at = NULL
                WHERE status = 'processing'
                """
            )
    for row in pending:
        queue.put_nowait((row["job_id"], row["filename"], PROCESSING_SECONDS))
        logger.info("Re-queued pending job %s on startup", row["job_id"])


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global job_queue, worker_task
    init_db()
    job_queue = asyncio.Queue()
    requeue_pending_jobs(job_queue)
    worker_task = asyncio.create_task(job_worker())
    try:
        yield
    finally:
        if worker_task is not None:
            worker_task.cancel()
            try:
                await worker_task
            except asyncio.CancelledError:
                pass


class LoggingRoute(APIRoute):
    """Log incoming request bodies for POST/PUT/PATCH routes before validation."""

    def get_route_handler(self):
        original_route_handler = super().get_route_handler()

        async def custom_route_handler(request: Request):
            if request.method in ("POST", "PUT", "PATCH"):
                body_bytes = await request.body()
                preview = body_bytes.decode("utf-8", errors="replace")
                if len(preview) > 2000:
                    preview = f"{preview[:2000]}... [truncated, total {len(body_bytes)} bytes]"
                logger.info(
                    "[1/4 REQUEST] %s %s | client=%s | content_type=%s | body=%s",
                    request.method,
                    request.url.path,
                    request.client.host if request.client else "unknown",
                    request.headers.get("content-type", ""),
                    preview,
                )
            return await original_route_handler(request)

        return custom_route_handler


app = FastAPI(title="Azure Async Job POC (Single Web App)", lifespan=lifespan)
app.router.route_class = LoggingRoute


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    logger.warning(
        "Validation error (422) on %s %s | errors=%s",
        request.method,
        request.url.path,
        exc.errors(),
    )
    return JSONResponse(status_code=422, content={"detail": exc.errors()})

raw_origins = os.getenv("ALLOWED_ORIGINS", "*").strip()
allowed_origins = (
    ["*"]
    if raw_origins == "*"
    else [origin.strip() for origin in raw_origins.split(",") if origin.strip()]
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "queued_count": job_queue.qsize() if job_queue is not None else 0,
    }


class UploadBase64Request(BaseModel):
    base64: str = Field(..., min_length=1, description="Base64-encoded content (raw or data URL)")
    filename: str = Field(default="input.b64", min_length=1, description="Optional label or filename")


def decode_base64_payload(raw_value: str) -> bytes:
    cleaned = raw_value.strip()
    if cleaned.startswith("data:") and "," in cleaned:
        cleaned = cleaned.split(",", 1)[1].strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Base64 input cannot be empty.")
    try:
        return base64.b64decode(cleaned, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 input.") from exc


@app.post("/upload", status_code=status.HTTP_200_OK)
async def upload_base64(payload: UploadBase64Request):
    decoded = decode_base64_payload(payload.base64)
    size_bytes = len(decoded)
    filename = payload.filename.strip() or "input.b64"
    job_id = f"job-{uuid.uuid4().hex[:6]}"
    created_at = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO jobs (job_id, filename, size_bytes, status, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (job_id, filename, size_bytes, "queued", created_at),
        )

    done_event = asyncio.Event()
    job_events[job_id] = done_event

    assert job_queue is not None
    await job_queue.put((job_id, filename, PROCESSING_SECONDS))

    logger.info(
        "[2/4 QUEUED]  job_id=%s | filename=%s | size=%d bytes | queue_size=%d (waiting for completion)",
        job_id,
        filename,
        size_bytes,
        job_queue.qsize(),
    )

    try:
        await done_event.wait()
    finally:
        job_events.pop(job_id, None)

    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        ).fetchone()

    if row is None:
        raise HTTPException(status_code=500, detail="Job record missing after completion")

    result = row_to_dict(row)
    if result["status"] == "failed":
        raise HTTPException(status_code=500, detail=result.get("error") or "Job failed")
    return result


@app.get("/jobs")
async def list_jobs():
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50"
        ).fetchall()
    return {"jobs": [row_to_dict(r) for r in rows]}


@app.get("/jobs/{job_id}")
async def get_job(job_id: str):
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return row_to_dict(row)


class SafeStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        try:
            return await super().get_response(path, scope)
        except OSError as exc:
            raise HTTPException(status_code=404, detail="Not found") from exc


# Mount frontend last so API routes (/health, /upload, /jobs) take precedence.
app.mount("/", SafeStaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")

