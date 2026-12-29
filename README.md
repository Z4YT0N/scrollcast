# Fortune ScrollCast

Chrome extension that records a cinematic auto-scroll video of any website — for social media content.

## What it does

1. Captures the current tab (`chrome.tabCapture`, no browser chrome in the frame).
2. **Prepares the page first — none of it is recorded**: normalizes CSS (scroll-snap, smooth-scroll, caret, selection), hides/blurs configured elements, prewarms lazy content with a fast pre-scroll, then waits for a readiness gate (fonts, images, DOM-quiet).
3. Smooth-scrolls with the chosen easing style (cinematic / documentary / linear / energetic), optional speed ramp (slower hero, faster middle), per-section overrides, pauses at each section, stable-bottom handling for growing pages, and a hard max-duration cutoff.
4. Saves the recording automatically to your Downloads folder — **MP4 (H.264)** when Chrome supports MediaRecorder MP4 muxing (Chrome 126+), otherwise WebM. Filename includes the site hostname.

Extras: pause/resume (popup or `Alt+Shift+P`), stop & save (`Alt+Shift+S`), Esc cancels, aspect-ratio presets (9:16 / 1:1 / 4:5 / 16:9) that resize the window before capture and restore it after, live pre-recording estimate (page height, sections, expected duration) in the popup.

## Marker editor (v1.2)

"🎯 معاينة وتعديل نقاط الوقوف" in the popup overlays every detected stop on the page:
click a green chip to disable that stop, scroll anywhere and hit "+ وقفة عند مكاني" to add
a custom stop, "تم ✓" or Esc to close. Overrides are saved per-site (synced) and applied
to every future recording. All settings changes in the popup are saved instantly.

## Site-control attributes (for your own sites)

- `data-scrollcast-stop` — force a pause point
- `data-scrollcast-pause="2000"` — custom pause (ms) at that section
- `data-scrollcast-speed="0.5"` — speed multiplier approaching that section
- `data-scrollcast-hide` — element hidden during recording
- `data-scrollcast-redact` — element blurred during recording
- `data-scrollcast-ready="false→true"` — recording waits until it flips to `true`

## Install (unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (`scrollcast`).

## Usage

1. Open the page you want to film. Size the window the way you want the video framed (the capture matches the tab size × device pixel ratio, up to 4K).
2. Click the ScrollCast icon, tune the settings, press **⏺ ابدأ التصوير**.
3. The popup closes, recording starts, and the page auto-scrolls cinematically.
4. When the scroll finishes (or you press **Esc** / open the popup and press stop), the video downloads automatically.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| Scroll speed | 140 px/s | 100–160 feels cinematic; up to 1200 px/s for long or infinite-scroll pages |
| Pause at sections | on, 0.9 s | detects `main section`, `body > section`, or any element with `data-scrollcast-stop` |
| Start / end hold | 1.5 s each | hero + footer breathing room |
| Hide scrollbar | on | injected CSS, restored after |
| Quality | 12 Mbps | 20 Mbps for crisp text, 8 Mbps for lighter files |
| FPS | 60 | 30 for smaller files |

## Tips

- Add `data-scrollcast-stop` to any element to force a pause point on your own sites.
- For vertical (9:16) reels: open DevTools device toolbar or resize the window to a narrow tall shape before recording — the capture follows the tab.
- If your Chrome outputs WebM and the platform rejects it, convert with ffmpeg: `ffmpeg -i in.webm -c:v libx264 -crf 18 -pix_fmt yuv420p out.mp4`.
- Infinite-scroll / lazy-load feeds (marketplaces, social feeds): the scroll now chases new content in small bounded hops instead of one long jump, and always respects **Max duration** — set that field explicitly so the recording ends where you want on a page that never truly "ends".

## Files

- `manifest.json` — MV3 manifest
- `popup.*` — settings UI (Arabic, RTL)
- `background.js` — service worker orchestrating capture ↔ scroll
- `offscreen.*` — offscreen document that runs `getUserMedia` + `MediaRecorder`
- `content.js` — cinematic scroll engine (injected on demand)

## License

[MIT](LICENSE)
