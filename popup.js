/**
 * popup.js — Mindful Break Reminder (v4)
 *
 * Fixes:
 *  1. Timer not syncing — popup now polls GET_STATUS every second while open,
 *     so the watch-time display ticks live without needing background monitoring.
 *
 *  2. Reset reverts on reopen — popup was sending RESET_TIMER without a tabId.
 *     Background couldn't find sender.tab (popup has no tab), so it fell through
 *     to the wrong branch and never actually cleared tabState. Fix: popup now
 *     fetches the active tab ID first and sends it explicitly in every message
 *     that requires per-tab state (RESET_TIMER, GET_STATUS).
 */

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

function formatTime(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

function formatMinutes(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

// ---------------------------------------------------------------------------
// Active tab ID — fetched once, reused everywhere
// ---------------------------------------------------------------------------

let activeTabId = null;

async function getActiveTabId() {
  if (activeTabId) return activeTabId;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab ? tab.id : null;
  return activeTabId;
}

// ---------------------------------------------------------------------------
// Live status polling
// ---------------------------------------------------------------------------

let pollInterval = null;

function startPolling() {
  // Render immediately, then every second
  renderStatus();
  pollInterval = setInterval(renderStatus, 1000);
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

// Stop polling when popup closes (important — avoids ghost intervals)
window.addEventListener("unload", stopPolling);

async function renderStatus() {
  const tabId = await getActiveTabId();
  if (!tabId) return;

  let status = { totalSeconds: 0, isPlaying: false, triggered: false };
  try {
    status = await chrome.runtime.sendMessage({ type: "GET_STATUS", tabId });
  } catch {
    // Background not ready yet
  }

  // Don't overwrite "Timer reset" text immediately after a reset click
  if (document.getElementById("watch-time").dataset.justReset === "true") return;

  document.getElementById("watch-time").textContent =
    status.totalSeconds > 0 ? formatTime(status.totalSeconds) : "0s";

  const pill     = document.getElementById("status-pill");
  const pillText = document.getElementById("status-text");

  if (status.triggered) {
    pill.className = "status-pill";
    pillText.textContent = "Break reminder shown";
  } else if (status.isPlaying) {
    pill.className = "status-pill";
    pillText.textContent = "Playing";
  } else {
    pill.className = "status-pill paused";
    pillText.textContent = status.totalSeconds > 0 ? "Paused" : "No media detected";
  }
}

// ---------------------------------------------------------------------------
// Toggle UI helpers
// ---------------------------------------------------------------------------

function applyEnabledUI(enabled) {
  document.body.classList.toggle("disabled", !enabled);
  document.getElementById("toggle-label").textContent = enabled ? "ON" : "OFF";

  if (!enabled) {
    const pill = document.getElementById("status-pill");
    pill.className = "status-pill off";
    document.getElementById("status-text").textContent = "Extension is off";
  }
}

// ---------------------------------------------------------------------------
// Timer setting helpers
// ---------------------------------------------------------------------------

let saveTimer = null;

function debouncedSave(minutes) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveThreshold(minutes), 400);
}

async function saveThreshold(minutes) {
  await chrome.storage.local.set({ thresholdMinutes: minutes });
  showSaveMsg();
  document.getElementById("footer-note").textContent =
    `Reminds you after ${formatMinutes(minutes)} of play`;
}

function showSaveMsg() {
  const el = document.getElementById("save-msg");
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 1800);
}

function syncPresets(minutes) {
  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.minutes) === minutes);
  });
}

function setSliderValue(minutes) {
  document.getElementById("timer-slider").value = minutes;
  document.getElementById("timer-display").textContent = formatMinutes(minutes);
  syncPresets(minutes);
}

// ---------------------------------------------------------------------------
// Main init
// ---------------------------------------------------------------------------

async function init() {
  // ── Preload active tab ID ───────────────────────────────────────────────
  await getActiveTabId();

  // ── Load settings ────────────────────────────────────────────────────────
  const stored = await chrome.storage.local.get(["enabled", "thresholdMinutes"]);
  const enabled = stored.enabled !== false;
  const savedMinutes =
    typeof stored.thresholdMinutes === "number" && stored.thresholdMinutes > 0
      ? stored.thresholdMinutes : 60;

  // ── Toggle ───────────────────────────────────────────────────────────────
  const toggleInput = document.getElementById("toggle-input");
  toggleInput.checked = enabled;
  applyEnabledUI(enabled);

  toggleInput.addEventListener("change", async () => {
    const nowEnabled = toggleInput.checked;
    await chrome.storage.local.set({ enabled: nowEnabled });
    applyEnabledUI(nowEnabled);
    if (nowEnabled) startPolling(); else stopPolling();
  });

  // ── Slider ───────────────────────────────────────────────────────────────
  setSliderValue(savedMinutes);
  document.getElementById("footer-note").textContent =
    `Reminds you after ${formatMinutes(savedMinutes)} of play`;

  document.getElementById("timer-slider").addEventListener("input", (e) => {
    const minutes = Number(e.target.value);
    document.getElementById("timer-display").textContent = formatMinutes(minutes);
    syncPresets(minutes);
    debouncedSave(minutes);
  });

  // ── Presets ──────────────────────────────────────────────────────────────
  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const minutes = Number(btn.dataset.minutes);
      setSliderValue(minutes);
      saveThreshold(minutes);
    });
  });

  // ── Reset button — sends tabId explicitly ────────────────────────────────
  document.getElementById("reset-btn").addEventListener("click", async () => {
    const tabId = await getActiveTabId();
    if (!tabId) return;

    await chrome.runtime.sendMessage({
      type        : "RESET_TIMER",
      tabId,                // ← key fix: background uses this when no sender.tab
      stillPlaying: false,
    });

    // Show "0s" and block the polling from overwriting it for 1.5s
    const watchEl = document.getElementById("watch-time");
    watchEl.textContent = "0s";
    watchEl.dataset.justReset = "true";
    setTimeout(() => { watchEl.dataset.justReset = "false"; }, 1500);

    const pill = document.getElementById("status-pill");
    pill.className = "status-pill paused";
    document.getElementById("status-text").textContent = "Timer reset";
  });

  // ── Start live polling ───────────────────────────────────────────────────
  if (enabled) startPolling();
}

init();