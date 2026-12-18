# Azure Async Job Base64 Upload POC (Single Web App)

Single-app deployment combining the FastAPI backend and static frontend into **one Azure Web App**. Uses the **Async Request-Reply (`202 Accepted` + `job_id` + Status Polling)** pattern with a 1-at-a-time FIFO queue so long-running (5-minute) jobs never hit Azure App Service's 230-second HTTP request timeout.

## Project Structure

```text
azure-job-poc/
  main.py            # FastAPI API + static frontend mounted at "/"
  requirements.txt   # Python dependencies
  test_client.py     # Async 202 + polling client
  frontend/
    index.html
    style.css
    script.js
  README.md
```

## How It Works

1. `POST /upload` accepts JSON (`{"base64": "...", "filename": "optional"}`), validates and decodes the Base64 input, saves the job in SQLite (`jobs.db` locally or `/home/azure-job-poc-jobs.db` on Azure) with `status = "queued"`, pushes it onto an `asyncio.Queue`, and **immediately returns `202 Accepted`** with a short `job_id` (e.g., `job-a1b2c3`).
2. A single background worker (`job_worker`) processes **one job at a time** in FIFO order (`queued` -> `processing` -> `completed`), waiting `PROCESSING_SECONDS` (default `300` seconds / 5 minutes) per job.
3. FastAPI serves `frontend/` directly at `/`, so the UI and API share the same origin (`window.location.origin`) with no CORS configuration needed.
4. The frontend polls `GET /jobs` every 3 seconds while any job is `queued` or `processing`, and lets you inspect any job (`GET /jobs/{job_id}`).

## Deploy to Azure App Service (1 Python Web App)

1. Deploy this `azure` branch via **Azure Portal → Deployment Center** (GitHub: `basileldo18/10xDS-Jobworker`, branch: `azure`) or Azure CLI:
   ```bash
   az webapp up --name <your-app-name> --resource-group <rg-name> --runtime "PYTHON:3.12" --sku B1
   ```
2. **Startup Command** (Azure Portal → **Configuration → General settings → Startup Command**):
   ```bash
   gunicorn -k uvicorn.workers.UvicornWorker -w 1 --bind 0.0.0.0:8000 main:app
   ```
   *(Keep 1 worker and Scale Out = 1 instance so the in-process `asyncio.Queue` handles jobs sequentially.)*
3. **Always On:** Set **Always On = On** (B1 Basic or higher) so Azure does not idle the app during 5-minute background jobs.
4. Open **`https://<your-app-name>.azurewebsites.net`**.

### Test Against Azure

```powershell
$env:BASE_URL="https://<your-app-name>.azurewebsites.net"
python test_client.py
```

```bash
curl -X POST "https://<your-app-name>.azurewebsites.net/upload" \
  -H "Content-Type: application/json" \
  -d '{"filename": "sample.txt", "base64": "SGVsbG8gd29ybGQh"}'
```
