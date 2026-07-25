// Fortune ScrollCast — service worker (orchestrator)
// NOTE: MV3 service workers can be killed and restarted mid-recording, so no
// in-memory state: everything lives in chrome.storage.session.
//
// Flow: popup(start) → offscreen consumes stream → content prepares the page
// (nothing recorded yet) → offscreen starts MediaRecorder → content scrolls.

const RESPONDING = new Set(["start-recording", "stop-recording", "query-state"]);

async function getSession() {
  const s = await chrome.storage.session.get([
    "recording",
    "starting",
    "paused",
    "tabId",
    "settings",
    "recId",
    "downloadId",
    "originalBounds",
  ]);
  return {
    recording: !!s.recording,
    starting: !!s.starting,
    paused: !!s.paused,
    tabId: s.tabId ?? null,
    settings: s.settings ?? null,
    recId: s.recId ?? null,
    downloadId: s.downloadId ?? null,
    originalBounds: s.originalBounds ?? null,
  };
}

async function hasOffscreen() {
  if (chrome.runtime.getContexts) {
    const ctxs = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    return ctxs.length > 0;
  }
  return chrome.offscreen.hasDocument();
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["USER_MEDIA"],
        justification: "Record the tab-capture stream with MediaRecorder",
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

function setBadge(mode) {
  // mode: "rec" | "paused" | "off"
  chrome.action.setBadgeText({ text: mode === "off" ? "" : mode === "rec" ? "REC" : "II" });
  if (mode !== "off") {
    chrome.action.setBadgeBackgroundColor({
      color: mode === "rec" ? "#dc2626" : "#d97706",
    });
  }
}

async function markStopped() {
  await chrome.storage.session.set({ recording: false, starting: false, paused: false });
  setBadge("off");
}

async function restoreWindow() {
  const { originalBounds } = await getSession();
  if (!originalBounds) return;
  await chrome.storage.session.remove("originalBounds");
  chrome.windows
    .update(originalBounds.windowId, {
      width: originalBounds.width,
      height: originalBounds.height,
    })
    .catch(() => {});
}

async function stopScrollInTab(cleanup = false) {
  const { tabId } = await getSession();
  if (tabId == null) return;
  chrome.tabs
    .sendMessage(tabId, { type: cleanup ? "scroll-cleanup" : "scroll-stop" })
    .catch(() => {});
}

// Fallback save path: a real (inactive) extension tab re-materializes the blob
// and triggers a plain <a download> — works where downloads.download cannot
// resolve the offscreen document's blob URL.
async function openSaveTab() {
  const { lastSave } = await chrome.storage.session.get("lastSave");
  if (!lastSave) return;
  const hash = encodeURIComponent(JSON.stringify(lastSave));
  chrome.tabs
    .create({ url: chrome.runtime.getURL("save.html") + "#" + hash, active: false })
    .catch(() => {});
}

async function togglePause() {
  const { recording, paused, tabId } = await getSession();
  if (!recording) return;
  const next = !paused;
  await chrome.storage.session.set({ paused: next });
  const scrollMsg = next ? "scroll-pause" : "scroll-resume";
  const recMsg = next ? "offscreen-pause" : "offscreen-resume";
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: scrollMsg }).catch(() => {});
  chrome.runtime.sendMessage({ type: recMsg }).catch(() => {});
  setBadge(next ? "paused" : "rec");
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case "start-recording": {
        const { starting, recording } = await getSession();
        if (starting || recording) {
          sendResponse({ ok: false, reason: "busy" });
          return;
        }
        await chrome.storage.session.set({
          starting: true,
          paused: false,
          tabId: msg.tabId,
          settings: msg.settings,
          recId: msg.settings.recId,
          originalBounds: msg.originalBounds ?? null,
        });
        await ensureOffscreen();
        chrome.runtime
          .sendMessage({
            type: "offscreen-start",
            streamId: msg.streamId,
            settings: msg.settings,
          })
          .catch(() => {});
        sendResponse({ ok: true });
        break;
      }

      // Offscreen consumed the stream → prepare the page (not recorded)
      case "capture-ready": {
        const { tabId, settings } = await getSession();
        try {
          const info = await chrome.tabs.sendMessage(tabId, {
            type: "scroll-prepare",
            settings,
          });
          if (!info || info.ok === false) {
            throw new Error((info && info.error) || "prepare failed");
          }
          chrome.runtime.sendMessage({ type: "offscreen-record" }).catch(() => {});
        } catch (e) {
          console.error("ScrollCast prepare failed:", e);
          chrome.runtime.sendMessage({ type: "offscreen-abort" }).catch(() => {});
          await markStopped();
          await restoreWindow();
          await stopScrollInTab(true);
        }
        break;
      }

      // Offscreen confirmed MediaRecorder is rolling → start the cinematic scroll
      case "recording-started": {
        await chrome.storage.session.set({ recording: true, starting: false });
        setBadge("rec");
        const { tabId, settings } = await getSession();
        if (tabId != null) {
          try {
            await chrome.tabs.sendMessage(tabId, {
              type: "scroll-start",
              settings,
            });
          } catch (_) {
            // content script unreachable — don't leave the recorder running forever
            chrome.runtime.sendMessage({ type: "offscreen-stop" }).catch(() => {});
          }
        }
        break;
      }

      case "scroll-finished":
      case "scroll-cancelled": {
        const { recId } = await getSession();
        if (msg.recId && recId && msg.recId !== recId) break; // stale message from a previous run
        chrome.runtime.sendMessage({ type: "offscreen-stop" }).catch(() => {});
        break;
      }

      case "stop-recording": {
        await stopScrollInTab();
        chrome.runtime.sendMessage({ type: "offscreen-stop" }).catch(() => {});
        sendResponse({ ok: true });
        break;
      }

      case "pause-recording": {
        await togglePause();
        break;
      }

      case "recording-saved": {
        await markStopped();
        await restoreWindow();
        // capture may have ended browser-side — make sure the page stops scrolling
        await stopScrollInTab();
        await stopScrollInTab(true);
        await chrome.storage.session.set({
          lastSave: { url: msg.url, filename: msg.filename },
        });
        try {
          const id = await chrome.downloads.download({
            url: msg.url,
            filename: msg.filename,
            saveAs: false,
          });
          await chrome.storage.session.set({ downloadId: id });
        } catch (e) {
          // blob URLs minted in the offscreen document are not always
          // resolvable by downloads.download — save via a real extension tab
          await chrome.storage.session.set({ lastError: "download: " + String(e) });
          await openSaveTab();
        }
        break;
      }

      case "recording-error": {
        await markStopped();
        await restoreWindow();
        await stopScrollInTab();
        await stopScrollInTab(true);
        console.error("ScrollCast recording error:", msg.error);
        break;
      }

      case "query-state": {
        const { recording, starting, paused } = await getSession();
        sendResponse({ recording: recording || starting, paused });
        break;
      }
    }
  })();
  return RESPONDING.has(msg.type); // keep the channel open only when a response is coming
});

// Keyboard shortcuts
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "stop-recording") {
    await stopScrollInTab();
    chrome.runtime.sendMessage({ type: "offscreen-stop" }).catch(() => {});
  } else if (command === "pause-resume") {
    await togglePause();
  }
});

// Track the download to a terminal state: release the blob URL on success,
// fall back to an in-document download on interruption.
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state) return;
  const { downloadId } = await getSession();
  if (downloadId == null || delta.id !== downloadId) return;
  if (delta.state.current === "complete") {
    await chrome.storage.session.remove("downloadId");
    chrome.runtime.sendMessage({ type: "offscreen-release" }).catch(() => {});
  } else if (delta.state.current === "interrupted") {
    await chrome.storage.session.remove("downloadId");
    await openSaveTab();
  }
});

// If the captured tab is closed mid-recording, stop and save what we have.
chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  const { recording, starting, tabId } = await getSession();
  if (closedTabId !== tabId) return;
  if (recording) {
    chrome.runtime.sendMessage({ type: "offscreen-stop" }).catch(() => {});
  } else if (starting) {
    chrome.runtime.sendMessage({ type: "offscreen-abort" }).catch(() => {});
    await markStopped();
  }
});
