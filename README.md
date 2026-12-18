# Local Sync Job Base64 POC

Single-app FastAPI + static frontend running locally. Uses a **1-at-a-time FIFO queue** where `POST /upload` waits synchronously for the background job to complete (default **300 seconds / 5 minutes**) and returns `200 OK` with the finished job record.

## Project Structure

```text
azure-job-poc/
  main.py            # FastAPI API + static frontend mounted at "/"
  requirements.txt   # Python dependencies
  test_client.py     # Local Python test script (waits for 200 OK)
  frontend/
    index.html
    style.css
    script.js
  README.md
```

## How It Works

1. `POST /upload` accepts JSON (`{"base64": "...", "filename": "optional"}`), decodes/validates the Base64 input, inserts the job into SQLite (`jobs.db`) with `status = "queued"`, pushes it onto an `asyncio.Queue`, and holds the HTTP request open until completion.
2. A single background worker (`job_worker`) processes **one job at a time** in FIFO order (`queued` -> `processing` -> `completed`), waiting `PROCESSING_SECONDS` (default `300` seconds) per job.
3. Once finished, `POST /upload` returns `200 OK` with the completed job JSON.
4. `GET /jobs` and `GET /jobs/{job_id}` let you inspect recent and individual job records.

## Run Locally

```powershell
cd "d:\jobworkerapi\azure-job-poc"
pip install -r requirements.txt
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

Open **`http://localhost:8000`**.

*(Optional quick test with 10-second processing instead of 5 minutes:)*

```powershell
$env:PROCESSING_SECONDS="10"; python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

### Example Test Client / cURL

```powershell
python test_client.py
```

```bash
curl -X POST "http://localhost:8000/upload" \
  -H "Content-Type: application/json" \
  -d '{"filename": "sample.txt", "base64": "SGVsbG8gd29ybGQh"}'
```
