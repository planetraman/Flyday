/**
 * content.js — Mindful Break Reminder (v4)
 *
 * Fixes:
 *
 * 1. YouTube video detection — YouTube's <video> element exists in the DOM
 *    before document.body is available when run_at=document_idle, meaning
 *    our MutationObserver on document.body misses the initial element.
 *    Fix: observe document.documentElement (the <html> tag) instead, which
 *    is always available. Also add a 1-second delayed re-scan as a safety net
 *    for any player that initialises after the content script runs.
 *
 * 2. If video is ALREADY playing when the content script injects (e.g. user
 *    had autoplay on), we now detect that and immediately send MEDIA_PLAYING.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let extensionEnabled = true;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function send(msg) {
  if (!extensionEnabled) return;
  chrome.runtime.sendMessage(msg).catch(() => {});
}

// ---------------------------------------------------------------------------
// Media observation
// ---------------------------------------------------------------------------

function attachListeners(el) {
  if (el.__mbr) return; // already attached

  const handlers = {
    play  : () => {
      console.log("[MBR] play detected on", el.src || el.currentSrc || "unknown");
      send({ type: "MEDIA_PLAYING" });
    },
    pause : () => send({ type: "MEDIA_PAUSED" }),
    ended : () => send({ type: "MEDIA_PAUSED" }),
  };

  el.addEventListener("play",  handlers.play);
  el.addEventListener("pause", handlers.pause);
  el.addEventListener("ended", handlers.ended);
  el.__mbr = handlers;

  // KEY FIX: if the video is already playing RIGHT NOW when we attach,
  // send MEDIA_PLAYING immediately — we would otherwise miss it entirely
  if (!el.paused) {
    console.log("[MBR] video already playing at attach time");
    send({ type: "MEDIA_PLAYING" });
  }
}

function detachListeners(el) {
  if (!el.__mbr) return;
  el.removeEventListener("play",  el.__mbr.play);
  el.removeEventListener("pause", el.__mbr.pause);
  el.removeEventListener("ended", el.__mbr.ended);
  delete el.__mbr;
}

function scanMedia() {
  const found = document.querySelectorAll("video, audio");
  console.log(`[MBR] scanMedia — found ${found.length} media element(s)`);
  found.forEach(attachListeners);
}

// Initial scan
scanMedia();

// Delayed re-scan safety net — catches players that mount 500-1000ms after
// the content script runs (common on YouTube, Twitch, Netflix)
setTimeout(scanMedia, 1000);
setTimeout(scanMedia, 3000); // second safety net for slow loaders

// ---------------------------------------------------------------------------
// MutationObserver — observe <html> not <body>
// ---------------------------------------------------------------------------
// Observing document.body misses elements added before body is parsed.
// Observing document.documentElement (<html>) catches everything from the start.

const domObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches("video, audio")) attachListeners(node);
      node.querySelectorAll?.("video, audio").forEach(attachListeners);
    }
    for (const node of mutation.removedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches("video, audio")) detachListeners(node);
      node.querySelectorAll?.("video, audio").forEach(detachListeners);
    }
  }
});

// Use document.documentElement so we catch mutations anywhere in the document
domObserver.observe(document.documentElement, { childList: true, subtree: true });

// ---------------------------------------------------------------------------
// ON/OFF handling
// ---------------------------------------------------------------------------

async function loadEnabledState() {
  try {
    const result = await chrome.storage.local.get("enabled");
    extensionEnabled = result.enabled !== false;
    console.log("[MBR] extensionEnabled:", extensionEnabled);
  } catch {
    extensionEnabled = true;
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !("enabled" in changes)) return;
  extensionEnabled = changes.enabled.newValue !== false;
  if (!extensionEnabled) {
    silentDismissOverlay();
    chrome.runtime.sendMessage({ type: "MEDIA_PAUSED" }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Overlay
// ---------------------------------------------------------------------------

let overlayVisible = false;

async function showOverlay() {
  if (!extensionEnabled) return;
  if (overlayVisible) return;
  overlayVisible = true;

  document.querySelectorAll("video, audio").forEach((el) => {
    if (!el.paused) el.pause();
  });

  const stored = await chrome.storage.local.get("thresholdMinutes");
  const minutes =
    typeof stored.thresholdMinutes === "number" && stored.thresholdMinutes > 0
      ? stored.thresholdMinutes : 60;

  const durationLabel =
    minutes < 60   ? `${minutes} minutes` :
    minutes === 60 ? "an hour"            :
                     `${minutes} minutes`;

  const overlay = document.createElement("div");
  overlay.id = "mbr-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Break reminder");

  const iconURL = chrome.runtime.getURL("icon/mylogo.png");
  console.log("[Flyday] icon URL:", iconURL);

  // Build DOM safely — no innerHTML — to satisfy Mozilla's security linter
  const card = document.createElement("div");
  card.id = "mbr-card";

  // Icon
  const iconWrap = document.createElement("div");
  iconWrap.id = "mbr-icon";
  iconWrap.setAttribute("aria-hidden", "true");

  const img = document.createElement("img");
  img.src = iconURL;
  img.alt = "";
  img.addEventListener("error", () => {
    img.style.display = "none";
    svgFallback.style.display = "block";
  });

  const svgNS = "http://www.w3.org/2000/svg";
  const svgFallback = document.createElementNS(svgNS, "svg");
  svgFallback.setAttribute("viewBox", "0 0 64 64");
  svgFallback.setAttribute("fill", "none");
  svgFallback.style.display = "none";
  const circle = document.createElementNS(svgNS, "circle");
  circle.setAttribute("cx", "32"); circle.setAttribute("cy", "32");
  circle.setAttribute("r", "28"); circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.5");
  const path = document.createElementNS(svgNS, "path");
  path.setAttribute("d", "M32 18 C 22 24, 20 36, 32 46 C 44 36, 42 24, 32 18 Z");
  path.setAttribute("stroke", "currentColor"); path.setAttribute("stroke-width", "1.5");
  path.setAttribute("fill", "none"); path.setAttribute("stroke-linejoin", "round");
  const line = document.createElementNS(svgNS, "line");
  line.setAttribute("x1", "32"); line.setAttribute("y1", "44");
  line.setAttribute("x2", "32"); line.setAttribute("y2", "50");
  line.setAttribute("stroke", "currentColor"); line.setAttribute("stroke-width", "1.5");
  line.setAttribute("stroke-linecap", "round");
  svgFallback.appendChild(circle);
  svgFallback.appendChild(path);
  svgFallback.appendChild(line);
  iconWrap.appendChild(img);
  iconWrap.appendChild(svgFallback);

  // Title
  const title = document.createElement("h1");
  title.id = "mbr-title";
  title.textContent = "Time to breathe.";

  // Body
  const body = document.createElement("p");
  body.id = "mbr-body";
  body.appendChild(document.createTextNode("You've been watching or listening for "));
  const strong = document.createElement("strong");
  strong.textContent = `over ${durationLabel}`;
  body.appendChild(strong);
  body.appendChild(document.createTextNode(". Step away, stretch, and rest your eyes for a few minutes. You'll come back feeling better."));

  // Button
  const actions = document.createElement("div");
  actions.id = "mbr-actions";
  const btn = document.createElement("button");
  btn.id = "mbr-btn-break";
  btn.className = "mbr-btn mbr-btn-primary";
  btn.textContent = "Take a break";
  btn.addEventListener("click", () => dismissOverlay({ snooze: false }));
  actions.appendChild(btn);

  // Tip
  const tip = document.createElement("p");
  tip.id = "mbr-tip";
  const tips = [
    "Try the 4-7-8 breath: inhale 4 s, hold 7 s, exhale 8 s.",
    "Look at something 20 feet away for 20 seconds — the 20-20-20 rule.",
    "Roll your shoulders back slowly three times.",
    "Drink a glass of water before you return.",
    "Stand up and take five slow, mindful steps.",
  ];
  tip.textContent = tips[Math.floor(Math.random() * tips.length)];

  card.appendChild(iconWrap);
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(actions);
  card.appendChild(tip);
  overlay.appendChild(card);

  document.body.appendChild(overlay);
  trapFocus(overlay);
  requestAnimationFrame(() => overlay.classList.add("mbr-visible"));
}

function dismissOverlay({ snooze }) {
  overlayVisible = false;
  const overlay = document.getElementById("mbr-overlay");
  if (!overlay) return;
  overlay.classList.remove("mbr-visible");
  overlay.addEventListener("transitionend", () => overlay.remove(), { once: true });

  const stillPlaying = [...document.querySelectorAll("video, audio")].some(
    (el) => !el.paused
  );
  chrome.runtime.sendMessage({
    type         : "RESET_TIMER",
    stillPlaying,
    snoozeSeconds: snooze ? 30 * 60 : 0,
  }).catch(() => {});
}

function silentDismissOverlay() {
  if (!overlayVisible) return;
  overlayVisible = false;
  const overlay = document.getElementById("mbr-overlay");
  if (!overlay) return;
  overlay.classList.remove("mbr-visible");
  overlay.addEventListener("transitionend", () => overlay.remove(), { once: true });
}

// ---------------------------------------------------------------------------
// Focus trap
// ---------------------------------------------------------------------------

function trapFocus(container) {
  const focusable = container.querySelectorAll("button, [tabindex]:not([tabindex='-1'])");
  const first = focusable[0];
  const last  = focusable[focusable.length - 1];
  first?.focus();
  container.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    if (e.shiftKey) {
      if (document.activeElement === first) { e.preventDefault(); last?.focus(); }
    } else {
      if (document.activeElement === last)  { e.preventDefault(); first?.focus(); }
    }
  });
}

// ---------------------------------------------------------------------------
// Message listener
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "SHOW_OVERLAY") showOverlay();
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

loadEnabledState();
console.log("[MBR] content.js loaded on", location.href);