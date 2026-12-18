import os
import time
import requests

# Set BASE_URL="https://<your-app-name>.azurewebsites.net" when testing Azure Web App.
BASE_URL = os.getenv("BASE_URL", "http://localhost:8000").rstrip("/")
POLL_INTERVAL_SECONDS = int(os.getenv("POLL_INTERVAL_SECONDS", "5"))

payload = {
    "base64": "SGVsbG8gd29ybGQh",
    "filename": "sample.txt",
}
headers = {
    "Content-Type": "application/json",
}

print(f"Sending POST {BASE_URL}/upload (expecting 202 Accepted)...")

try:
    response = requests.post(
        f"{BASE_URL}/upload",
        json=payload,
        headers=headers,
        timeout=30,
    )
    print("POST Status Code:", response.status_code)
    response.raise_for_status()
    job = response.json()
    print("Queued Job:", job)

    job_id = job["job_id"]
    while job.get("status") in ("queued", "processing"):
        time.sleep(POLL_INTERVAL_SECONDS)
        poll_resp = requests.get(f"{BASE_URL}/jobs/{job_id}", timeout=30)
        poll_resp.raise_for_status()
        job = poll_resp.json()
        print(f"Status [{job_id}]: {job.get('status')}")

    print("Final Result:", job)
except requests.exceptions.Timeout:
    print("Request timed out.")
except requests.exceptions.RequestException as e:
    print("Request failed:", e)
