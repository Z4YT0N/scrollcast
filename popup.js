// Fortune ScrollCast — popup
const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  speed: 140, // px per second
  easing: "cinematic",
  speedRamp: true,
  startHold: 1500, // ms
  endHold: 1500, // ms
  pauseAtSections: true,
  sectionPause: 900, // ms
  hideScrollbar: true,
  returnToTop: false,
  prewarm: true,
  aspect: "current",
  format: "auto",
  bitrate: 12_000_000,
  fps: 60,
  maxDuration: 120, // seconds, 0 = unlimited
  hideSelectors: "",
  redactSelectors: "",
};

const ASPECT_RATIOS = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };

let currentTab = null;
let preflight = null; // { height, sections, innerW, innerH }

// ---------- format options (real capability detection) ----------
function buildFormatOptions() {
  const sel = $("format");
  const opts = [["auto", "تلقائي (الأفضل المتاح)"]];
  if (
    ["video/mp4;codecs=avc1.42E01E", "video/mp4"].some((m) =>
      MediaRecorder.isTypeSupported(m)
    )
  ) {
    opts.push(["mp4", "MP4 (H.264)"]);
  }
  if (MediaRecorder.isTypeSupported("video/webm;codecs=h264")) {
    opts.push(["webm-h264", "WebM (H.264)"]);
  }
  if (MediaRecorder.isTypeSupported("video/webm;codecs=vp9")) {
    opts.push(["webm-vp9", "WebM (VP9)"]);
  }
  sel.innerHTML = "";
  for (const [value, label] of opts) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    sel.appendChild(o);
  }
}

// ---------- form ----------
function readForm() {
  return {
    speed: Number($("speed").value),
    easing: $("easing").value,
    speedRamp: $("speedRamp").checked,
    startHold: Math.round(Number($("startHold").value) * 1000),
    endHold: Math.round(Number($("endHold").value) * 1000),
    pauseAtSections: $("pauseAtSections").checked,
    sectionPause: Math.round(Number($("sectionPause").value) * 1000),
    hideScrollbar: $("hideScrollbar").checked,
    returnToTop: $("returnToTop").checked,
    prewarm: $("prewarm").checked,
    aspect: $("aspect").value,
    format: $("format").value,
    bitrate: Number($("bitrate").value),
    fps: Number($("fps").value),
    maxDuration: Number($("maxDuration").value) || 0,
    hideSelectors: $("hideSelectors").value.trim(),
    redactSelectors: $("redactSelectors").value.trim(),
  };
}

function fillForm(s) {
  $("speed").value = s.speed;
  $("easing").value = s.easing;
  $("speedRamp").checked = s.speedRamp;
  $("startHold").value = s.startHold / 1000;
  $("endHold").value = s.endHold / 1000;
  $("pauseAtSections").checked = s.pauseAtSections;
  $("sectionPause").value = s.sectionPause / 1000;
  $("hideScrollbar").checked = s.hideScrollbar;
  $("returnToTop").checked = s.returnToTop;
  $("prewarm").checked = s.prewarm;
  $("aspect").value = s.aspect;
  if ([...$("format").options].some((o) => o.value === s.format)) {
    $("format").value = s.format;
  }
  $("bitrate").value = String(s.bitrate);
  $("fps").value = String(s.fps);
  $("maxDuration").value = s.maxDuration;
  $("hideSelectors").value = s.hideSelectors;
  $("redactSelectors").value = s.redactSelectors;
  refreshUi();
}

function estimateSeconds(s) {
  if (!preflight) return null;
  const styleMul = { cinematic: 1, linear: 1, documentary: 0.75, energetic: 1.35 }[
    s.easing
  ] || 1;
  const scrollSec = preflight.height / (s.speed * styleMul);
  const pauses = s.pauseAtSections
    ? (preflight.sections * s.sectionPause) / 1000
    : 0;
  let est = scrollSec + pauses + s.startHold / 1000 + s.endHold / 1000;
  if (s.maxDuration > 0) est = Math.min(est, s.maxDuration);
  return Math.round(est);
}

function refreshUi() {
  $("speedVal").textContent = `${$("speed").value} px/s`;
  $("sectionPauseRow").style.display = $("pauseAtSections").checked ? "" : "none";
  if (preflight) {
    const s = readForm();
    const est = estimateSeconds(s);
    $("preflight").hidden = false;
    $("pfText").textContent =
      `الصفحة: ${preflight.height.toLocaleString()}px · ` +
      `${preflight.sections} سيكشن · الفيديو تقريبًا ${est} ثانية`;
  }
}

function showError(text) {
  const el = $("err");
  el.textContent = text;
  el.hidden = false;
}

// persist every change immediately (debounced) — closing the popup never loses settings
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.sync.set({ settings: readForm() });
  }, 250);
}

// ---------- preflight ----------
async function loadPreflight() {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      files: ["content.js"],
    });
    preflight = await chrome.tabs.sendMessage(currentTab.id, { type: "preflight" });
    refreshUi();
  } catch (_) {
    /* page not scriptable — start() will surface the error */
  }
}

// ---------- init ----------
async function init() {
  buildFormatOptions();
  const stored = await chrome.storage.sync.get("settings");
  fillForm({ ...DEFAULTS, ...(stored.settings || {}) });

  document.querySelectorAll("input, select, textarea").forEach((el) => {
    el.addEventListener("input", () => {
      refreshUi();
      persist();
    });
    el.addEventListener("change", persist);
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  if (tab && /^https?:/i.test(tab.url || "")) loadPreflight();

  try {
    const st = await chrome.runtime.sendMessage({ type: "query-state" });
    if (st && st.recording) showActiveState(st.paused);
  } catch (_) {}

  $("startBtn").addEventListener("click", start);
  $("markersBtn").addEventListener("click", async () => {
    if (!currentTab || !/^https?:/i.test(currentTab.url || "")) {
      showError("افتح صفحة ويب عادية (http/https) الأول.");
      return;
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: currentTab.id },
        files: ["content.js"],
      });
      await chrome.tabs.sendMessage(currentTab.id, { type: "markers-show" });
      window.close();
    } catch (err) {
      showError("معرفتش أفتح المحرر: " + String(err.message || err));
    }
  });
  $("stopBtn").addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "stop-recording" });
    window.close();
  });
  $("pauseBtn").addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "pause-recording" });
    window.close();
  });
}

function showActiveState(paused) {
  $("startBtn").hidden = true;
  $("activeBtns").hidden = false;
  $("pauseBtn").textContent = paused ? "▶ استكمال" : "⏸ إيقاف مؤقت";
}

// ---------- aspect presets ----------
async function applyAspect(settings) {
  if (settings.aspect === "current" || !preflight) return null;
  const ratio = ASPECT_RATIOS[settings.aspect];
  if (!ratio) return null;
  const win = await chrome.windows.get(currentTab.windowId);
  const deltaW = win.width - preflight.innerW;
  const deltaH = win.height - preflight.innerH;
  const targetInnerW = Math.round(preflight.innerH * ratio);
  const targetWidth = Math.max(320, targetInnerW + deltaW);
  if (Math.abs(targetWidth - win.width) < 8) return null; // already there
  await chrome.windows.update(win.id, { width: targetWidth, state: "normal" });
  await new Promise((r) => setTimeout(r, 450)); // let the page relayout
  return { windowId: win.id, width: win.width, height: win.height };
}

// ---------- start ----------
async function start() {
  const btn = $("startBtn");
  if (btn.disabled) return;
  btn.disabled = true; // guard against double-clicks during the async start

  const settings = readForm();
  await chrome.storage.sync.set({ settings });
  settings.recId = Date.now(); // per-run id, not persisted

  const tab = currentTab;
  if (!tab || !/^https?:/i.test(tab.url || "")) {
    showError("افتح صفحة ويب عادية (http/https) الأول — الصفحة دي مش مدعومة.");
    btn.disabled = false;
    return;
  }
  try {
    settings.host = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch (_) {
    settings.host = "site";
  }

  try {
    // inject the scroll engine (idempotent — may already be there from preflight)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });

    // resize the window for the chosen aspect BEFORE capturing
    const originalBounds = await applyAspect(settings);

    // must be called from the popup (extension was invoked on this tab)
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tab.id,
    });

    const res = await chrome.runtime.sendMessage({
      type: "start-recording",
      tabId: tab.id,
      streamId,
      settings,
      originalBounds,
    });
    if (res && res.ok === false) {
      showError("في تسجيل شغال بالفعل — أوقفه الأول.");
      showActiveState(false);
      return;
    }

    window.close();
  } catch (err) {
    showError("معرفتش أبدأ التسجيل: " + String(err.message || err));
    btn.disabled = false;
  }
}

init();
