# Azure Async Job PDF Upload POC (Single Web App)

Single-app deployment combining the FastAPI backend and static frontend into **one Azure Web App**. Uses the **Async Request-Reply (`202 Accepted` + `job_id` + Status Table)** pattern with a 1-at-a-time FIFO queue.

## Project Structure

```text
azure-job-poc/
  main.py            # FastAPI API + static frontend mounted at "/"
  requirements.txt   # Python dependencies
  frontend/
    index.html
    style.css
    script.js
  README.md
```

## How It Works

1. `POST /upload` accepts a JSON body (`{"base64": "...", "filename": "optional"}`), validates and decodes the Base64 input, saves the job in SQLite (`jobs.db`) with `status = "queued"`, pushes it onto an `asyncio.Queue`, and immediately returns `202 Accepted` with a short `job_id` (e.g., `job-a1b2c3`).
2. A single background worker (`job_worker`) processes **one job at a time** in FIFO order (`queued` -> `processing` -> `completed`), waiting 300 seconds (5 minutes) per job.
3. FastAPI serves `frontend/` directly at `/`, so the UI and API share the same origin (`window.location.origin`) with no CORS configuration needed.
4. The frontend polls `GET /jobs` every 3 seconds while any job is `queued` or `processing`, and lets you click any row or paste any `job_id` (`GET /jobs/{job_id}`) to view its JSON metadata.

### Example API Request

```bash
curl -X POST "http://localhost:8000/upload" \
  -H "Content-Type: application/json" \
  -d '{"filename": "sample.txt", "base64": "SGVsbG8gd29ybGQh"}'
```

## Run Locally (1 Command)

```powershell
cd "d:\agent desk\azure-job-poc"
pip install -r requirements.txt
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

Open **`http://localhost:8000`**.

*(Optional quick test with 10-second processing instead of 5 minutes: `$env:PROCESSING_SECONDS="10"; python -m uvicorn main:app --host 0.0.0.0 --port 8000`)*

## Deploy to Azure App Service (1 Python Web App)

1. Deploy the `azure-job-poc/` folder to a **Linux Python Web App** (B1 Basic or higher):
   ```bash
   cd azure-job-poc
   az webapp up --name <your-app-name> --resource-group <rg-name> --runtime "PYTHON:3.12" --sku B1
   ```
2. **Startup Command** (Azure Portal -> **Configuration -> General settings -> Startup Command**):
   ```bash
   uvicorn main:app --host 0.0.0.0 --port 8000
   ```
   *(Keep 1 worker and Scale Out = 1 instance so the in-process `asyncio.Queue` handles jobs sequentially.)*
3. **Always On:** Set **Always On = On** so Azure does not idle the app during 5-minute background jobs.
4. Open **`https://<your-app-name>.azurewebsites.net`**—no URL edits or CORS settings needed.
