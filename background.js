/**
 * background.js — Flyday (MV3)
 *
 * MV3 runs the background as a service worker — it is spun up on demand
 * and killed when idle. In-memory variables are wiped between events.
 *
 * Solution: every event handler loads tabState from storage at the top,
 * mutates it, then writes it back. Storage IS the source of truth.
 */

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

async function loadTabState() {
  const r = await chrome.storage.local.get("tabState");
  return r.tabState || {};
}

async function saveTabState(tabState) {
  await chrome.storage.local.set({ tabState });
}

async function getThresholdSeconds() {
  const r = await chrome.storage.local.get("thresholdMinutes");
  const m = (typeof r.thresholdMinutes === "number" && r.thresholdMinutes > 0)
    ? r.thresholdMinutes : 60;
  return m * 60;
}

async function isEnabled() {
  const r = await chrome.storage.local.get("enabled");
  return r.enabled !== false;
}

// ---------------------------------------------------------------------------
// State helpers
// ---------------------------------------------------------------------------

function getState(tabState, tabId) {
  const key = String(tabId);
  if (!tabState[key]) {
    tabState[key] = { accumulated: 0, startedAt: null, triggered: false };
  }
  return tabState[key];
}

function liveSeconds(state) {
  if (!state.startedAt) return 0;
  return (Date.now() - state.startedAt) / 1000;
}

function totalSeconds(state) {
  return state.accumulated + liveSeconds(state);
}

// ---------------------------------------------------------------------------
// Alarm — register on install and startup
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.alarms.clear("checkPlayback");
  chrome.alarms.create("checkPlayback", { periodInMinutes: 0.5 });
  console.log("[Flyday] alarm created on install");
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.clear("checkPlayback");
  chrome.alarms.create("checkPlayback", { periodInMinutes: 0.5 });
  console.log("[Flyday] alarm created on startup");
});

// ---------------------------------------------------------------------------
// Alarm tick
// ---------------------------------------------------------------------------

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "checkPlayback") return;

  const enabled = await isEnabled();
  const tabState = await loadTabState();

  if (!enabled) {
    // Freeze all running clocks
    for (const state of Object.values(tabState)) {
      if (state.startedAt) {
        state.accumulated += liveSeconds(state);
        state.startedAt = null;
      }
    }
    await saveTabState(tabState);
    return;
  }

  const threshold = await getThresholdSeconds();
  let dirty = false;

  for (const [tabIdStr, state] of Object.entries(tabState)) {
    if (state.triggered || !state.startedAt) continue;

    const total = totalSeconds(state);
    console.log(`[Flyday] tab ${tabIdStr} — ${total.toFixed(1)}s / ${threshold}s`);

    if (total >= threshold) {
      state.triggered = true;
      dirty = true;
      chrome.tabs.sendMessage(Number(tabIdStr), { type: "SHOW_OVERLAY" }).catch(() => {
        delete tabState[tabIdStr];
      });
    }
  }

  if (dirty) await saveTabState(tabState);
});

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  // ── GET_STATUS ────────────────────────────────────────────────────────────
  if (message.type === "GET_STATUS") {
    const tabId = message.tabId || (sender.tab && sender.tab.id);
    if (!tabId) {
      sendResponse({ totalSeconds: 0, isPlaying: false, triggered: false });
      return true;
    }
    loadTabState().then((tabState) => {
      const state = getState(tabState, tabId);
      sendResponse({
        totalSeconds: Math.floor(totalSeconds(state)),
        isPlaying   : !!state.startedAt,
        triggered   : state.triggered,
      });
    });
    return true; // async
  }

  // ── MEDIA_PLAYING ─────────────────────────────────────────────────────────
  if (message.type === "MEDIA_PLAYING") {
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) return;
    (async () => {
      if (!(await isEnabled())) return;
      const tabState = await loadTabState();
      const state = getState(tabState, tabId);
      if (!state.startedAt) {
        state.startedAt = Date.now();
        await saveTabState(tabState);
        console.log(`[Flyday] tab ${tabId} — clock STARTED`);
      }
    })();
    return;
  }

  // ── MEDIA_PAUSED ──────────────────────────────────────────────────────────
  if (message.type === "MEDIA_PAUSED") {
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) return;
    (async () => {
      const tabState = await loadTabState();
      const state = getState(tabState, tabId);
      if (state.startedAt) {
        state.accumulated += liveSeconds(state);
        state.startedAt = null;
        await saveTabState(tabState);
        console.log(`[Flyday] tab ${tabId} — PAUSED, banked ${state.accumulated.toFixed(1)}s`);
      }
    })();
    return;
  }

  // ── RESET_TIMER ───────────────────────────────────────────────────────────
  if (message.type === "RESET_TIMER") {
    const tabId = message.tabId || (sender.tab && sender.tab.id);
    if (!tabId) return;
    (async () => {
      const tabState = await loadTabState();
      tabState[String(tabId)] = {
        accumulated: 0,
        startedAt  : message.stillPlaying ? Date.now() : null,
        triggered  : false,
      };
      await saveTabState(tabState);
      console.log(`[Flyday] tab ${tabId} — RESET`);
    })();
    return;
  }
});

// ---------------------------------------------------------------------------
// Tab closed
// ---------------------------------------------------------------------------

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const tabState = await loadTabState();
  delete tabState[String(tabId)];
  await saveTabState(tabState);
});

console.log("[Flyday] background service worker loaded");