import os
import requests

url = os.getenv("UPLOAD_URL", "http://localhost:8000/upload")
payload = {
    "base64": "SGVsbG8gd29ybGQh",
    "filename": "sample.txt",
}
headers = {
    "Content-Type": "application/json",
    "ngrok-skip-browser-warning": "true",
}

print("Sending POST /upload (waiting for 5-minute response)...")

try:
    response = requests.post(
        url,
        json=payload,
        headers=headers,
        timeout=(30, 900),  # 30 sec connection, 15 min read timeout
    )
    print("Status Code:", response.status_code)
    print("Response:")
    try:
        print(response.json())
    except ValueError:
        print(response.text)
    response.raise_for_status()
except requests.exceptions.Timeout:
    print("Request timed out.")
except requests.exceptions.RequestException as e:
    print("Request failed:", e)
