# ScrollCast Roadmap — merged after Claude × Codex debate (2026-07-24)

Debate verdict: **the moat is DOM-directed capture** — things OBS/Screen Studio can't do because
they see pixels while we see the DOM. Compositing/transcoding/cloud come later.

## Tier 1 — quick wins (hours each)

| # | Feature | Notes |
| --- | --- | --- |
| T1-1 | **Capture-ready gate** | wait for `document.fonts.ready`, image `decode()`, DOM-quiet via MutationObserver + timeout, before recording starts |
| T1-2 | **Preflight report** | before recording: expected duration, stop count, est. file size, sticky-element warnings |
| T1-3 | **Stable-bottom policy** | recompute page height per leg (lazy content), hard max-duration cutoff for infinite feeds |
| T1-4 | **Capture normalization** | temporarily neutralize scroll-snap / CSS smooth-scroll / text caret / selection, restore after |
| T1-5 | Filename templates | `{site}-{date}-{preset}` |
| T1-6 | Keyboard shortcut | `chrome.commands` start/stop without opening popup |
| T1-7 | **Intro/outro cards** | injected fullscreen overlay (logo + project name) — captured naturally |
| T1-8 | Noise hiding (manual rules) | per-site selector blocklist (cookie bars, chat widgets) with preview; heuristics opt-in only |
| T1-9 | **Redaction mode** | blur/hide `[data-scrollcast-redact]`, inputs, configured selectors — client-privacy safe demos |
| T1-10 | Easing style picker | cinematic / linear / documentary / energetic |
| T1-11 | Per-site profiles | saved settings per domain, export/import JSON |
| T1-12 | **Site capture contract** | events `scrollcast:prepare/sceneenter/sceneleave/cleanup` + attributes (`data-scrollcast-stop/pause/speed/hide/ready`) baked into FortuneCode sites |
| T1-13 | Scene-manifest sidecar | JSON next to each video: URL, viewport, headings, timestamps, settings |

## Tier 2 — a day or two each

| # | Feature | Notes |
| --- | --- | --- |
| T2-1 | **Section-marker editor** | preview overlay, drag/toggle stop points before recording |
| T2-2 | **Speed ramping** | slow hero, faster mid-page, per-section overrides |
| T2-3 | Clip-range picker | click start + end element, record only that range |
| T2-4 | Lazy-content prewarm | fast hidden pre-scroll to force-load everything, then reset + record |
| T2-5 | **Animation director** | `document.getAnimations()` pause/rewind, resume per section entry |
| T2-6 | Sticky/fixed director | per-element keep / hide / demote-to-static |
| T2-7 | Nested/horizontal scroll | via explicit `[data-scrollcast-scroll]` markers first |
| T2-8 | Pause/resume | needs pausable timeline (replace raw sleeps with a state machine) |
| T2-9 | Recording history | metadata + thumbnails in IndexedDB (never store videos in chrome.storage) |
| T2-10 | Headings → captions | auto lower-thirds or SRT/JSON export |
| T2-11 | Layout-shift-aware scrolling | delay next leg until layout is stable |
| T2-12 | Deterministic-content mode | freeze carousels/timestamps/counters for clean takes |
| T2-13 | Spotlight mode | dim page, highlight current section |
| T2-14 | Visual cursor (fake pointer only) | real `:hover` needs site-contract class toggling — synthetic events won't trigger CSS hover |
| T2-15 | Background music | Web Audio mix → MediaRecorder audio track (no ffmpeg needed) |
| T2-16 | Capability-based codec picker | `MediaCapabilities.encodingInfo()` + `isTypeSupported()`, only show what works |
| T2-17 | Social presets v1 | window-resize approximation for 9:16/1:1 (exact crop needs T3 compositor) |

## Tier 3 — ambitious

| # | Feature | Notes |
| --- | --- | --- |
| T3-1 | **DOM-aware auto-reframe** ⭐ | canvas/WebCodecs compositor: 9:16 crop that pans/zooms following the focal element's bounding rect — the killer reels feature nothing else can do |
| T3-2 | Device-frame compositor | MacBook/iPhone mockup around the capture (same compositor) |
| T3-3 | Compositor Ken Burns zoom | zoom on frames, not `body` transform (breaks fixed/sticky) |
| T3-4 | Interaction recipes | declarative `{action, locator, timeout}` steps replayed during capture |
| T3-5 | Multi-page tours | keep one capture stream across navigations, re-inject per load |
| T3-6 | Batch capture | one captured tab navigated serially, new MediaRecorder per URL (streamIds are single-use) |
| T3-7 | Frame/shadow-DOM coordination | stops inside iframes/shadow roots |
| T3-8 | Webcam PiP | camera permission flow + compositor |
| T3-9 | Cloud delivery | Drive/Dropbox OAuth upload |
| T3-10 | WhatsApp delivery | Claude disagrees with Codex here: Fortune already runs a send-whatsapp Supabase edge fn — needs media-upload support only, not a new WA Business integration |

## Dropped / demoted after debate

- **ffmpeg.wasm as core** — native MP4 muxing exists since Chrome 126; huge WASM bundle unjustified. Keep only if a hard requirement appears.
- **GIF export** — large files, low social value.
- **Auto-retakes ×3** — expensive before preview/scoring exists; deterministic capture (T1 bundle) makes takes reproducible instead.
- **Auto-hide heuristics as default** — too destructive; manual rules first.

## Recommended next release

T1 bundle ("deterministic capture") → then T2-1 marker editor + T2-2 speed ramps + T2-5 animation director.

## Shipped 2026-07-24 (v1.1 — "deterministic capture")

Owner directive: everything directly affecting capture & the resulting video; no in-video additions (logo/intro/captions excluded).

T1-1 ready gate · T1-3 stable bottom + max duration · T1-4 normalization · T1-5 hostname filenames ·
T1-6 shortcuts (Alt+Shift+S/P) · T1-8 hide selectors · T1-9 redaction · T1-10 easing picker ·
T1-12 site attributes (stop/pause/speed/hide/ready) · T1-2 preflight estimate (popup) ·
T2-2 speed ramp + per-section speeds · T2-4 lazy prewarm · T2-8 pause/resume ·
T2-16 capability-based format picker · T2-17 aspect presets v1 (window resize + restore).

Architecture change: two-phase capture — stream consumed at click (streamIds expire in seconds),
MediaRecorder starts only after the page reports prepared, so preparation never appears in the video.
Skipped deliberately: T2-5 animation director (risk of fighting framer-motion replay-on-entry), nested/horizontal scroll (needs marker design).
