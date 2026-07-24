// Fortune ScrollCast — offscreen document: consumes the tab-capture stream and records it
//
// Two-phase start: `offscreen-start` consumes the stream immediately (streamIds
// expire within seconds) but does NOT record; `offscreen-record` starts the
// MediaRecorder once the page reports it is prepared. Nothing of the
// preparation phase ends up in the video.
let recorder = null;
let stream = null;
let chunks = [];
let starting = false; // guards the async getUserMedia window against double starts
let lastSave = null; // { url, filename } for fallback download
let backstopTimer = null;
let prepareTimer = null; // aborts if recording never starts after consuming the stream
let currentSettings = null;

function notifyError(error) {
  chrome.runtime.sendMessage({ type: "recording-error", error }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg) => {
  switch (msg.type) {
    case "offscreen-start":
      consume(msg.streamId, msg.settings);
      break;
    case "offscreen-record":
      record();
      break;
    case "offscreen-pause":
      if (recorder && recorder.state === "recording") recorder.pause();
      break;
    case "offscreen-resume":
      if (recorder && recorder.state === "paused") recorder.resume();
      break;
    case "offscreen-stop":
      stop();
      break;
    case "offscreen-abort":
      abort();
      break;
    case "offscreen-fallback-download":
      fallbackDownload();
      break;
    case "offscreen-release":
      release();
      break;
  }
});

const MIME_SETS = {
  mp4: ["video/mp4;codecs=avc1.640032", "video/mp4;codecs=avc1.42E01E", "video/mp4"],
  "webm-vp9": ["video/webm;codecs=vp9"],
  "webm-h264": ["video/webm;codecs=h264"],
};
const AUTO_ORDER = [
  ...MIME_SETS.mp4,
  ...MIME_SETS["webm-h264"],
  ...MIME_SETS["webm-vp9"],
  "video/webm",
];

function pickMime(format) {
  const preferred = (MIME_SETS[format] || []).find((m) =>
    MediaRecorder.isTypeSupported(m)
  );
  if (preferred) return preferred;
  return AUTO_ORDER.find((m) => MediaRecorder.isTypeSupported(m)) || "";
}

async function consume(streamId, settings) {
  if (starting || stream || (recorder && recorder.state !== "inactive")) return;
  starting = true;
  currentSettings = settings;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: streamId,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: settings.fps || 60,
        },
      },
    });

    chunks = [];
    recorder = new MediaRecorder(stream, {
      mimeType: pickMime(settings.format) || undefined,
      videoBitsPerSecond: settings.bitrate || 12_000_000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    recorder.onstop = save;
    // If capture ends from the browser side (tab closed / capture cancelled)
    stream.getVideoTracks()[0].addEventListener("ended", () => {
      if (recorder && recorder.state !== "inactive") {
        stop();
      } else {
        // ended during the prepare phase — the orchestrator must be told,
        // otherwise it waits for a recording that will never start
        abort();
        notifyError("capture ended before recording started");
      }
    });

    // if the prepare phase stalls (SW killed, content script stuck), never
    // hold a consumed capture stream forever
    prepareTimer = setTimeout(() => {
      abort();
      notifyError("prepare phase timed out");
    }, 60_000);

    chrome.runtime.sendMessage({ type: "capture-ready" }).catch(() => {});
  } catch (err) {
    cleanup();
    chrome.runtime
      .sendMessage({ type: "recording-error", error: String(err) })
      .catch(() => {});
  } finally {
    starting = false;
  }
}

function record() {
  if (!recorder || recorder.state !== "inactive") return;
  clearTimeout(prepareTimer);
  prepareTimer = null;
  recorder.start(1000); // gather data every second
  // safety net: never record unbounded if every stop signal is lost
  const maxSec = (currentSettings && currentSettings.maxDuration) || 0;
  if (maxSec > 0) backstopTimer = setTimeout(stop, (maxSec + 20) * 1000);
  chrome.runtime.sendMessage({ type: "recording-started" }).catch(() => {});
}

function stop() {
  clearTimeout(backstopTimer);
  backstopTimer = null;
  if (recorder && recorder.state !== "inactive") recorder.stop();
  else if (stream) abort(); // consumed but never recorded
}

// Discard the capture without saving (prepare failed / cancelled before start)
function abort() {
  clearTimeout(backstopTimer);
  backstopTimer = null;
  clearTimeout(prepareTimer);
  prepareTimer = null;
  if (recorder && recorder.state !== "inactive") {
    recorder.onstop = null; // don't save
    recorder.stop();
  }
  cleanup();
}

function save() {
  const mime = (recorder && recorder.mimeType) || "video/webm";
  const ext = mime.includes("mp4") ? "mp4" : "webm";
  const blob = new Blob(chunks, { type: mime });
  const url = URL.createObjectURL(blob);
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const host = (currentSettings && currentSettings.host) || "site";
  const filename = `scrollcast-${host}-${ts}.${ext}`;
  lastSave = { url, filename };
  chrome.runtime
    .sendMessage({ type: "recording-saved", url, filename, bytes: blob.size })
    .catch(() => {});
  cleanup();
}

function fallbackDownload() {
  if (!lastSave) return;
  const a = document.createElement("a");
  a.href = lastSave.url;
  a.download = lastSave.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Called once the download reached a terminal "complete" state.
function release() {
  if (lastSave) URL.revokeObjectURL(lastSave.url);
  lastSave = null;
}

function cleanup() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  recorder = null;
  chunks = [];
  currentSettings = null;
}
