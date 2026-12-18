// Automatically uses the current origin (same Web App for frontend + FastAPI backend).
const BACKEND_BASE_URL = window.location.origin;
const POLL_INTERVAL_MS = 3000;
const TARGET_DURATION_SECONDS = 300;

const form = document.getElementById("upload-form");
const backendUrlInput = document.getElementById("backend-url");
const filenameInput = document.getElementById("input-filename");
const base64Input = document.getElementById("base64-input");
const sampleBtn = document.getElementById("sample-btn");
const submitBtn = document.getElementById("submit-btn");

const NGROK_HEADERS = { "ngrok-skip-browser-warning": "true" };

const statTotalEl = document.getElementById("stat-total");
const statQueuedEl = document.getElementById("stat-queued");
const statProcessingEl = document.getElementById("stat-processing");
const statCompletedEl = document.getElementById("stat-completed");

const resultPanel = document.getElementById("result-panel");
const statusBadge = document.getElementById("status-badge");
const statusText = document.getElementById("status-text");
const elapsedTimeEl = document.getElementById("elapsed-time");
const progressTrack = document.getElementById("progress-track");
const progressFill = document.getElementById("progress-fill");
const jobIdRow = document.getElementById("job-id-row");
const activeJobIdEl = document.getElementById("active-job-id");
const httpStatusRow = document.getElementById("http-status-row");
const httpStatusEl = document.getElementById("http-status");
const responseRow = document.getElementById("response-row");
const responseLabel = document.getElementById("response-label");
const responseBodyEl = document.getElementById("response-body");

const jobsTbody = document.getElementById("jobs-tbody");
const pollingIndicator = document.getElementById("polling-indicator");
const lookupInput = document.getElementById("lookup-job-id");
const lookupBtn = document.getElementById("lookup-btn");
const refreshBtn = document.getElementById("refresh-btn");

backendUrlInput.value = BACKEND_BASE_URL;

let jobs = [];
let selectedJobId = null;
let lastHttpStatus = "";
let pollTimer = null;
let tickTimer = null;
let isWaitingForUpload = false;

function getBaseUrl() {
  return backendUrlInput.value.trim().replace(/\/+$/, "");
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, "0");
  const secs = String(safe % 60).padStart(2, "0");
  return `${mins}:${secs} (${safe}s)`;
}

function computeElapsedSeconds(job) {
  if (job.status === "queued") return 0;
  const startStr = job.started_at || job.created_at;
  const start = Date.parse(startStr);
  if (Number.isNaN(start)) return 0;
  const end = job.completed_at ? Date.parse(job.completed_at) : Date.now();
  return Math.max(0, Math.floor((end - start) / 1000));
}

function updateProgressBar(job) {
  const elapsed = computeElapsedSeconds(job);
  if (job.status === "completed") {
    progressFill.className = "progress-fill success";
    progressFill.style.width = "100%";
  } else if (job.status === "failed") {
    progressFill.className = "progress-fill error";
    progressFill.style.width = `${Math.min(100, (elapsed / TARGET_DURATION_SECONDS) * 100).toFixed(1)}%`;
  } else {
    progressFill.className = "progress-fill";
    progressFill.style.width = `${Math.min(100, (elapsed / TARGET_DURATION_SECONDS) * 100).toFixed(1)}%`;
  }
}

function statusVariant(jobStatus) {
  if (jobStatus === "completed") return "success";
  if (jobStatus === "failed") return "error";
  if (jobStatus === "queued") return "queued";
  return "progress";
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function updateStats() {
  statTotalEl.textContent = String(jobs.length);
  statQueuedEl.textContent = String(
    jobs.filter((j) => j.status === "queued").length
  );
  statProcessingEl.textContent = String(
    jobs.filter((j) => j.status === "processing").length
  );
  statCompletedEl.textContent = String(
    jobs.filter((j) => j.status === "completed").length
  );
}

function showJobDetails(job, httpStatusText = "") {
  if (!job) return;
  selectedJobId = job.job_id;
  if (httpStatusText) {
    lastHttpStatus = httpStatusText;
  }

  resultPanel.classList.remove("hidden");
  const variant = statusVariant(job.status);
  statusBadge.className = `badge badge-${variant}`;

  if (job.status === "queued") {
    statusText.textContent = "Queued (waiting for worker)";
  } else if (job.status === "processing") {
    statusText.textContent = "Processing in background";
  } else if (job.status === "completed") {
    statusText.textContent = "Completed";
  } else {
    statusText.textContent = "Failed";
  }

  elapsedTimeEl.textContent = formatSeconds(computeElapsedSeconds(job));
  progressTrack.classList.remove("hidden");
  updateProgressBar(job);

  jobIdRow.classList.remove("hidden");
  activeJobIdEl.textContent = job.job_id;

  if (lastHttpStatus) {
    httpStatusRow.classList.remove("hidden");
    httpStatusEl.textContent = lastHttpStatus;
  } else {
    httpStatusRow.classList.add("hidden");
  }

  responseRow.classList.remove("hidden");
  responseLabel.textContent = job.status === "failed" ? "Error" : "Job Payload";
  responseBodyEl.textContent = JSON.stringify(job, null, 2);

  renderTable();
}

function showErrorBanner(title, message, httpStatusText = "") {
  resultPanel.classList.remove("hidden");
  statusBadge.className = "badge badge-error";
  statusText.textContent = title;
  elapsedTimeEl.textContent = "—";
  progressTrack.classList.add("hidden");
  jobIdRow.classList.add("hidden");

  if (httpStatusText) {
    httpStatusRow.classList.remove("hidden");
    httpStatusEl.textContent = httpStatusText;
  } else {
    httpStatusRow.classList.add("hidden");
  }

  responseRow.classList.remove("hidden");
  responseLabel.textContent = "Error";
  responseBodyEl.textContent = message;
}

function renderTable() {
  updateStats();

  if (jobs.length === 0) {
    jobsTbody.innerHTML =
      '<tr id="empty-row"><td colspan="5" class="empty-cell">No jobs submitted yet.</td></tr>';
    return;
  }

  jobsTbody.innerHTML = jobs
    .map((job) => {
      const variant = statusVariant(job.status);
      const elapsed = formatSeconds(computeElapsedSeconds(job));
      const shortId =
        job.job_id.length > 14 ? `${job.job_id.slice(0, 12)}...` : job.job_id;
      const resultText =
        job.result_message ||
        job.error ||
        (job.status === "queued"
          ? "Queued — waiting for worker..."
          : "Processing...");
      const rowClass = job.job_id === selectedJobId ? "active-row" : "";

      return `
        <tr class="${rowClass}" data-job-id="${escapeHtml(job.job_id)}">
          <td class="nowrap">
            <button type="button" class="job-id-btn" data-job-id="${escapeHtml(job.job_id)}" title="${escapeHtml(job.job_id)}">
              ${escapeHtml(shortId)}
            </button>
          </td>
          <td class="file-cell" title="${escapeHtml(job.filename)}">${escapeHtml(job.filename)}</td>
          <td class="nowrap">
            <span class="badge badge-${variant}">
              <span class="dot"></span>
              <span>${escapeHtml(job.status)}</span>
            </span>
          </td>
          <td class="mono nowrap">${escapeHtml(elapsed)}</td>
          <td>${escapeHtml(resultText)}</td>
        </tr>
      `;
    })
    .join("");
}

function syncTimers() {
  const hasActive = jobs.some(
    (j) => j.status === "queued" || j.status === "processing"
  );

  if (hasActive) {
    pollingIndicator.textContent = "Auto-checking status every 3s...";
    if (pollTimer === null) {
      pollTimer = setInterval(fetchJobs, POLL_INTERVAL_MS);
    }
    if (tickTimer === null) {
      tickTimer = setInterval(() => {
        renderTable();
        if (selectedJobId) {
          const active = jobs.find((j) => j.job_id === selectedJobId);
          if (active) {
            elapsedTimeEl.textContent = formatSeconds(computeElapsedSeconds(active));
            updateProgressBar(active);
          }
        }
      }, 1000);
    }
  } else {
    pollingIndicator.textContent =
      jobs.length > 0 ? "All jobs finished" : "Idle";
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }
}

async function fetchJobs() {
  const baseUrl = getBaseUrl();
  if (!baseUrl) return;

  try {
    const response = await fetch(`${baseUrl}/jobs`, {
      headers: NGROK_HEADERS,
    });
    if (!response.ok) return;
    const data = await response.json();
    jobs = Array.isArray(data.jobs) ? data.jobs : [];

    if (isWaitingForUpload) {
      renderTable();
    } else if (!selectedJobId && jobs.length > 0) {
      showJobDetails(jobs[0], `${response.status} ${response.statusText}`.trim());
    } else if (selectedJobId) {
      const updated = jobs.find((j) => j.job_id === selectedJobId);
      if (updated) {
        const statusLabel =
          updated.status === "queued" || updated.status === "processing"
            ? lastHttpStatus
            : `${response.status} ${response.statusText}`.trim();
        showJobDetails(updated, statusLabel);
      } else {
        renderTable();
      }
    } else {
      renderTable();
    }
    syncTimers();
  } catch {
    pollingIndicator.textContent = "Unable to reach backend";
  }
}

async function fetchSingleJob(jobId) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    showErrorBanner("Validation error", "Please enter a valid FastAPI backend URL.");
    return;
  }

  try {
    const response = await fetch(`${baseUrl}/jobs/${encodeURIComponent(jobId)}`, {
      headers: NGROK_HEADERS,
    });
    const httpLabel = `${response.status} ${response.statusText}`.trim();
    const rawText = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      showErrorBanner(
        "Job lookup failed",
        parsed && parsed.detail ? parsed.detail : rawText || "Job not found",
        httpLabel
      );
      return;
    }

    const existingIdx = jobs.findIndex((j) => j.job_id === parsed.job_id);
    if (existingIdx >= 0) {
      jobs[existingIdx] = parsed;
    } else {
      jobs.unshift(parsed);
    }
    lookupInput.value = parsed.job_id;
    showJobDetails(parsed, httpLabel);
    syncTimers();
  } catch (error) {
    showErrorBanner(
      "Network error",
      error && error.message ? error.message : String(error)
    );
  }
}

sampleBtn.addEventListener("click", () => {
  if (!filenameInput.value.trim()) {
    filenameInput.value = "sample.txt";
  }
  base64Input.value = btoa("Hello from 10xDS Azure Job POC!");
});

jobsTbody.addEventListener("click", (event) => {
  const row = event.target.closest("tr[data-job-id]");
  if (!row) return;
  const jobId = row.dataset.jobId;
  if (jobId) {
    fetchSingleJob(jobId);
  }
});

lookupBtn.addEventListener("click", () => {
  const id = lookupInput.value.trim();
  if (id) {
    fetchSingleJob(id);
  }
});

refreshBtn.addEventListener("click", () => {
  fetchJobs();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const base64Value = base64Input.value.trim();
  if (!base64Value) {
    showErrorBanner("Validation error", "Please enter a Base64 string before submitting.");
    return;
  }

  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    showErrorBanner("Validation error", "Please enter a valid FastAPI backend URL.");
    return;
  }

  const filename = filenameInput.value.trim() || "input.b64";

  submitBtn.disabled = true;
  submitBtn.textContent = "Waiting for 5-min response...";
  isWaitingForUpload = true;

  const requestStart = Date.now();
  resultPanel.classList.remove("hidden");
  statusBadge.className = "badge badge-progress";
  statusText.textContent = "Request in progress (waiting for response...)";
  elapsedTimeEl.textContent = formatSeconds(0);
  progressTrack.classList.remove("hidden");
  progressFill.className = "progress-fill";
  progressFill.style.width = "0%";
  jobIdRow.classList.add("hidden");
  httpStatusRow.classList.add("hidden");
  responseRow.classList.add("hidden");
  selectedJobId = null;

  const waitTimer = setInterval(() => {
    const secs = Math.floor((Date.now() - requestStart) / 1000);
    elapsedTimeEl.textContent = formatSeconds(secs);
    progressFill.style.width = `${Math.min(100, (secs / TARGET_DURATION_SECONDS) * 100).toFixed(1)}%`;
  }, 500);

  // Refresh the Jobs Table shortly after submitting so the queued row appears live.
  setTimeout(fetchJobs, 500);

  try {
    const response = await fetch(`${baseUrl}/upload`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...NGROK_HEADERS,
      },
      body: JSON.stringify({
        filename,
        base64: base64Value,
      }),
    });

    clearInterval(waitTimer);
    isWaitingForUpload = false;
    const httpLabel = `${response.status} ${response.statusText}`.trim();
    const rawText = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    if (!response.ok || !parsed || !parsed.job_id) {
      showErrorBanner(
        "Request failed (HTTP error)",
        parsed ? JSON.stringify(parsed, null, 2) : rawText || "Upload failed",
        httpLabel
      );
      elapsedTimeEl.textContent = formatSeconds(Math.floor((Date.now() - requestStart) / 1000));
      fetchJobs();
      return;
    }

    jobs = [parsed, ...jobs.filter((j) => j.job_id !== parsed.job_id)];
    lookupInput.value = parsed.job_id;
    showJobDetails(parsed, httpLabel);
    syncTimers();
  } catch (error) {
    clearInterval(waitTimer);
    isWaitingForUpload = false;
    showErrorBanner(
      "Request failed / timed out",
      error && error.message ? `${error.name || "Error"}: ${error.message}` : String(error)
    );
    elapsedTimeEl.textContent = formatSeconds(Math.floor((Date.now() - requestStart) / 1000));
    fetchJobs();
  } finally {
    isWaitingForUpload = false;
    submitBtn.disabled = false;
    submitBtn.textContent = "Submit Base64";
  }
});

// Load existing jobs from backend on initial page open
fetchJobs();
