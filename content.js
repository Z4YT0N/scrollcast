// Fortune ScrollCast — cinematic scroll engine (injected on demand, idempotent)
//
// Lifecycle driven by the service worker:
//   preflight       → quick page stats for the popup estimate
//   scroll-prepare  → normalize page, hide/redact, prewarm lazy content, readiness gate
//   scroll-start    → run the cinematic timeline (recording is already rolling)
//   scroll-pause / scroll-resume / scroll-stop
//   scroll-cleanup  → restore every page mutation (safety net for error paths)
if (!window.__scrollcast) {
  window.__scrollcast = { running: false, cancel: false, paused: false, recId: null };
  const S = window.__scrollcast;

  // ---------- easing styles ----------
  const EASINGS = {
    cinematic: { ease: (t) => -(Math.cos(Math.PI * t) - 1) / 2, mul: 1 },
    linear: { ease: (t) => t, mul: 1 },
    documentary: { ease: (t) => -(Math.cos(Math.PI * t) - 1) / 2, mul: 0.75 },
    energetic: {
      ease: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
      mul: 1.35,
    },
  };

  const now = () => performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // sleep that freezes while paused and aborts on cancel
  function sleepPausable(ms) {
    return new Promise((resolve) => {
      let remaining = ms;
      let last = now();
      const tick = () => {
        if (S.cancel) return resolve();
        const t = now();
        if (!S.paused) remaining -= t - last;
        last = t;
        if (remaining <= 0) return resolve();
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  const maxScroll = () =>
    Math.max(
      0,
      Math.max(
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      ) - window.innerHeight
    );

  // ---------- section stops ----------
  // Each stop: { y, pause (ms|null), speedMul }
  function collectStops() {
    const els = [
      ...document.querySelectorAll(
        "[data-scrollcast-stop], main section, body > section, main > section"
      ),
    ];
    const limit = maxScroll();
    const raw = els
      .map((el) => ({
        y: Math.min(
          Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY)),
          limit
        ),
        pause: el.hasAttribute("data-scrollcast-pause")
          ? Number(el.getAttribute("data-scrollcast-pause")) || null
          : null,
        speedMul: Number(el.getAttribute("data-scrollcast-speed")) || 1,
      }))
      .filter((s) => s.y > 10)
      .sort((a, b) => a.y - b.y);
    const minGap = Math.max(150, window.innerHeight * 0.4);
    const out = [];
    for (const s of raw) {
      if (!out.length || s.y - out[out.length - 1].y > minGap) out.push(s);
    }
    return out;
  }

  // ---------- per-site stop overrides (saved by the marker editor) ----------
  const OVERRIDES_KEY = "siteOverrides";
  const hostKey = () => location.hostname.replace(/^www\./, "");
  // positions are stored as a fraction of the scrollable height so they survive
  // viewport-width changes reasonably well
  const pctOf = (y) => (maxScroll() ? y / maxScroll() : 0);
  const nearPct = (a, b) => Math.abs(a - b) < 0.015;

  async function loadOverrides() {
    try {
      const all = await chrome.storage.sync.get(OVERRIDES_KEY);
      return (all[OVERRIDES_KEY] || {})[hostKey()] || { disabled: [], custom: [] };
    } catch (_) {
      return { disabled: [], custom: [] };
    }
  }

  async function saveOverrides(o) {
    try {
      const all = await chrome.storage.sync.get(OVERRIDES_KEY);
      const map = all[OVERRIDES_KEY] || {};
      map[hostKey()] = o;
      await chrome.storage.sync.set({ [OVERRIDES_KEY]: map });
    } catch (_) {}
  }

  async function stopsWithOverrides() {
    const o = await loadOverrides();
    const stops = collectStops().filter(
      (s) => !o.disabled.some((d) => nearPct(pctOf(s.y), d))
    );
    for (const c of o.custom) {
      const y = Math.round(c * maxScroll());
      if (!stops.some((s) => Math.abs(s.y - y) < 40)) {
        stops.push({ y, pause: null, speedMul: 1 });
      }
    }
    return stops.sort((a, b) => a.y - b.y);
  }

  // ---------- animated scrolling (pausable) ----------
  // overTime, when given, is polled every frame so a single leg can never run
  // past the max-duration budget — critical on infinite-scroll/lazy-load pages
  // where the target itself can be very far away.
  function animateTo(target, speedPxPerSec, ease, overTime) {
    return new Promise((resolve) => {
      const from = window.scrollY;
      const dist = target - from;
      if (Math.abs(dist) < 2) return resolve();
      const dur = Math.max(600, (Math.abs(dist) / speedPxPerSec) * 1000);
      let start = null;
      let last = null;
      function frame(ts) {
        if (S.cancel || (overTime && overTime())) return resolve();
        if (start === null) {
          start = ts;
          last = ts;
        }
        if (S.paused) start += ts - last; // freeze progress while paused
        last = ts;
        const t = Math.min(1, (ts - start) / dur);
        window.scrollTo(0, from + dist * ease(t));
        if (t < 1) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  // ---------- page preparation / normalization ----------
  let prepStyleEl = null;
  let prevScrollBehavior = "";
  let prepared = false;

  function validSelectors(text) {
    if (!text) return [];
    return String(text)
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((sel) => {
        try {
          document.querySelector(sel);
          return true;
        } catch (_) {
          return false;
        }
      });
  }

  function applyPrep(cfg) {
    if (prepared) return;
    prepared = true;
    prevScrollBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = "auto";

    let css =
      // capture normalization
      "html,body{scroll-snap-type:none!important;overscroll-behavior:none!important;scroll-behavior:auto!important}" +
      "*{caret-color:transparent!important}" +
      "::selection{background:transparent!important}";
    if (cfg.hideScrollbar) {
      css +=
        "html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important;width:0!important}" +
        "html,body{scrollbar-width:none!important;-ms-overflow-style:none!important}";
    }
    const hide = validSelectors(cfg.hideSelectors).concat(["[data-scrollcast-hide]"]);
    css += hide.join(",") + "{display:none!important}";
    const redact = validSelectors(cfg.redactSelectors).concat([
      "[data-scrollcast-redact]",
    ]);
    css += redact.join(",") + "{filter:blur(14px)!important}";

    prepStyleEl = document.createElement("style");
    prepStyleEl.textContent = css;
    document.documentElement.appendChild(prepStyleEl);
  }

  function cleanupPrep() {
    document.documentElement.style.scrollBehavior = prevScrollBehavior;
    if (prepStyleEl) {
      prepStyleEl.remove();
      prepStyleEl = null;
    }
    prepared = false;
  }

  // ---------- readiness gate ----------
  function domQuiet(quietMs, maxMs) {
    return new Promise((resolve) => {
      let timer;
      let hard;
      const done = () => {
        obs.disconnect();
        clearTimeout(timer);
        clearTimeout(hard);
        resolve();
      };
      const obs = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(done, quietMs);
      });
      obs.observe(document.body, { subtree: true, childList: true, attributes: true });
      timer = setTimeout(done, quietMs);
      hard = setTimeout(done, Math.max(quietMs, maxMs));
    });
  }

  async function readyGate(timeoutMs = 8000) {
    const deadline = now() + timeoutMs;
    // fonts
    try {
      await Promise.race([document.fonts.ready, sleep(3000)]);
    } catch (_) {}
    // explicit site marker: <html data-scrollcast-ready="false"> flips to "true"
    while (now() < deadline) {
      const el = document.querySelector("[data-scrollcast-ready]");
      if (!el || el.getAttribute("data-scrollcast-ready") === "true") break;
      await sleep(150);
    }
    // pending images
    const pending = [...document.images]
      .filter((i) => !i.complete)
      .slice(0, 20)
      .map(
        (i) =>
          new Promise((r) => {
            i.addEventListener("load", r, { once: true });
            i.addEventListener("error", r, { once: true });
          })
      );
    if (pending.length) await Promise.race([Promise.all(pending), sleep(3000)]);
    // DOM settles
    await domQuiet(400, Math.max(500, deadline - now()));
  }

  // ---------- lazy-content prewarm ----------
  async function prewarm() {
    // hard budget so infinite-scroll/lazy-load pages (where maxScroll() keeps
    // growing forever) can never stall the prepare phase indefinitely
    const deadline = now() + 12000;
    let prevMax = -1;
    let rounds = 0;
    while (rounds < 3 && maxScroll() !== prevMax && now() < deadline) {
      prevMax = maxScroll();
      // freeze this round's target — new content that loads mid-round is
      // picked up by the *next* round, not by extending this one forever
      const target = prevMax;
      const step = Math.max(200, window.innerHeight);
      for (let y = window.scrollY; y < target; y += step) {
        if (S.cancel) return;
        if (now() > deadline) break;
        window.scrollTo(0, y);
        await sleep(70);
      }
      window.scrollTo(0, target);
      await sleep(400);
      rounds++;
    }
    window.scrollTo(0, 0);
    await sleep(600);
  }

  // ---------- phases ----------
  async function prepare(cfg) {
    S.cancel = false;
    S.paused = false;
    markersHide();
    applyPrep(cfg);
    window.scrollTo(0, 0);
    if (cfg.prewarm) await prewarm();
    if (S.cancel) return { ok: false, error: "cancelled" };
    await readyGate();
    window.scrollTo(0, 0);
    return {
      ok: true,
      height: maxScroll(),
      stops: cfg.pauseAtSections ? (await stopsWithOverrides()).length : 0,
    };
  }

  function rampFor(i, n, enabled) {
    if (!enabled || n < 2) return 1;
    if (i === 0) return 0.7; // linger on the hero
    if (i === n - 1) return 0.85; // ease into the footer
    return 1.15; // move through the middle
  }

  async function run(cfg) {
    if (S.running) return;
    S.running = true;
    S.cancel = false;
    S.paused = false;
    S.recId = cfg.recId || null;
    const style = EASINGS[cfg.easing] || EASINGS.cinematic;
    const baseSpeed = cfg.speed * style.mul;
    const startedAt = now();
    const overTime = () =>
      cfg.maxDuration > 0 &&
      now() - startedAt > cfg.maxDuration * 1000 - (cfg.endHold || 0);
    try {
      window.scrollTo(0, 0);
      await sleepPausable(cfg.startHold);
      if (S.cancel) return;

      const stops = cfg.pauseAtSections ? await stopsWithOverrides() : [];
      for (let i = 0; i < stops.length; i++) {
        if (overTime()) break;
        const s = stops[i];
        const speed = baseSpeed * rampFor(i, stops.length, cfg.speedRamp) * s.speedMul;
        await animateTo(s.y, speed, style.ease, overTime);
        if (S.cancel) return;
        await sleepPausable(s.pause != null ? s.pause : cfg.sectionPause);
        if (S.cancel) return;
      }

      // final leg with stable-bottom: lazy content may keep growing the page.
      // On truly infinite-scroll/lazy-load pages maxScroll() never settles, so
      // this must advance in small bounded hops (each re-checked against
      // overTime()) instead of committing to one animateTo() aimed at a target
      // that can balloon mid-flight — that used to make the whole leg run for
      // many minutes regardless of the configured speed.
      const hop = Math.max(400, window.innerHeight);
      let hops = 0;
      while (hops < 60 && !overTime()) {
        const m = maxScroll();
        if (m - window.scrollY < 4) break;
        const next = Math.min(m, window.scrollY + hop);
        await animateTo(next, baseSpeed * (cfg.speedRamp ? 0.85 : 1), style.ease, overTime);
        if (S.cancel) return;
        await sleepPausable(150);
        if (S.cancel) return;
        hops++;
      }

      await sleepPausable(cfg.endHold);
      if (S.cancel) return;

      if (cfg.returnToTop) {
        await animateTo(0, baseSpeed * 3, style.ease, overTime);
        await sleepPausable(400);
      }
    } finally {
      cleanupPrep();
      const finished = !S.cancel;
      S.running = false;
      S.paused = false;
      try {
        chrome.runtime
          .sendMessage({
            type: finished ? "scroll-finished" : "scroll-cancelled",
            recId: S.recId,
          })
          .catch(() => {});
      } catch (_) {
        /* extension context gone */
      }
    }
  }

  // ---------- marker editor overlay ----------
  let markersRoot = null;
  let markersBar = null;

  function markersHide() {
    if (markersRoot) markersRoot.remove();
    if (markersBar) markersBar.remove();
    markersRoot = null;
    markersBar = null;
  }

  async function markersShow() {
    markersHide();

    const render = async () => {
      if (markersRoot) markersRoot.remove();
      markersRoot = document.createElement("div");
      Object.assign(markersRoot.style, {
        position: "absolute",
        top: "0",
        left: "0",
        width: "100%",
        height: document.documentElement.scrollHeight + "px",
        zIndex: "2147483646",
        pointerEvents: "none",
      });

      const o = await loadOverrides();
      const chip = (text, bg) => {
        const c = document.createElement("div");
        c.textContent = text;
        Object.assign(c.style, {
          position: "absolute",
          right: "14px",
          top: "0",
          transform: "translateY(-50%)",
          background: bg,
          color: "#fff",
          font: "600 12px/1 Tahoma, sans-serif",
          padding: "6px 10px",
          borderRadius: "999px",
          pointerEvents: "auto",
          cursor: "pointer",
          direction: "rtl",
          boxShadow: "0 2px 8px rgba(0,0,0,.4)",
        });
        return c;
      };
      const line = (y, color, dashed) => {
        const l = document.createElement("div");
        Object.assign(l.style, {
          position: "absolute",
          top: y + "px",
          left: "0",
          width: "100%",
          borderTop: `2px ${dashed ? "dashed" : "solid"} ${color}`,
        });
        return l;
      };

      // auto-detected stops (toggle on click)
      collectStops().forEach((s, i) => {
        const pct = pctOf(s.y);
        const off = o.disabled.some((d) => nearPct(pct, d));
        const l = line(s.y, off ? "#dc2626" : "#22c55e", off);
        const c = chip(
          off ? `وقفة ${i + 1} — معطلة (كليك للتفعيل)` : `وقفة ${i + 1} (كليك للتعطيل)`,
          off ? "#dc2626" : "#16a34a"
        );
        c.addEventListener("click", async () => {
          const cur = await loadOverrides();
          if (off) cur.disabled = cur.disabled.filter((d) => !nearPct(pct, d));
          else cur.disabled.push(pct);
          await saveOverrides(cur);
          render();
        });
        l.appendChild(c);
        markersRoot.appendChild(l);
      });

      // custom stops (remove on click)
      o.custom.forEach((cpct) => {
        const y = Math.round(cpct * maxScroll());
        const l = line(y, "#5a42e5", false);
        const c = chip("وقفة مخصوصة (كليك للحذف)", "#5a42e5");
        c.addEventListener("click", async () => {
          const cur = await loadOverrides();
          cur.custom = cur.custom.filter((d) => !nearPct(cpct, d));
          await saveOverrides(cur);
          render();
        });
        l.appendChild(c);
        markersRoot.appendChild(l);
      });

      document.documentElement.appendChild(markersRoot);
    };

    // floating toolbar
    markersBar = document.createElement("div");
    Object.assign(markersBar.style, {
      position: "fixed",
      bottom: "18px",
      right: "18px",
      zIndex: "2147483647",
      background: "#101011",
      border: "1px solid #2e2e2e",
      borderRadius: "12px",
      padding: "10px",
      display: "flex",
      gap: "8px",
      direction: "rtl",
      font: "600 12px Tahoma, sans-serif",
      boxShadow: "0 8px 24px rgba(0,0,0,.5)",
    });
    const btn = (text, bg) => {
      const b = document.createElement("button");
      b.textContent = text;
      Object.assign(b.style, {
        background: bg,
        color: "#fff",
        border: "none",
        borderRadius: "8px",
        padding: "8px 12px",
        cursor: "pointer",
        font: "inherit",
      });
      return b;
    };
    const addBtn = btn("+ وقفة عند مكاني", "#5a42e5");
    addBtn.addEventListener("click", async () => {
      const cur = await loadOverrides();
      cur.custom.push(pctOf(window.scrollY));
      await saveOverrides(cur);
      render();
    });
    const doneBtn = btn("تم ✓", "#16a34a");
    doneBtn.addEventListener("click", markersHide);
    markersBar.appendChild(addBtn);
    markersBar.appendChild(doneBtn);
    document.documentElement.appendChild(markersBar);

    await render();
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (markersRoot || markersBar) markersHide();
      else if (S.running || prepared) S.cancel = true;
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.type) {
      case "preflight": {
        sendResponse({
          height: maxScroll(),
          sections: collectStops().length,
          innerW: window.innerWidth,
          innerH: window.innerHeight,
        });
        break;
      }
      case "scroll-prepare": {
        if (S.running) {
          sendResponse({ ok: false, error: "already running" });
          break;
        }
        prepare(msg.settings)
          .then((info) => sendResponse(info))
          .catch((e) => sendResponse({ ok: false, error: String(e) }));
        return true; // async response
      }
      case "scroll-start":
        run(msg.settings);
        break;
      case "scroll-stop":
        S.cancel = true;
        break;
      case "scroll-pause":
        S.paused = true;
        break;
      case "scroll-resume":
        S.paused = false;
        break;
      case "scroll-cleanup":
        if (!S.running) cleanupPrep();
        break;
      case "markers-show":
        markersShow();
        break;
      case "markers-hide":
        markersHide();
        break;
    }
    return undefined;
  });
}
