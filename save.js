// Fortune ScrollCast — fallback saver tab.
// Re-fetches the offscreen document's blob (same-origin), then triggers a
// regular anchor download from a real tab context.
(async () => {
  try {
    const { url, filename } = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    const resp = await fetch(url);
    const blob = await resp.blob();
    const local = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = local;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    // give the download a moment to start, then close this tab
    setTimeout(async () => {
      URL.revokeObjectURL(local);
      try {
        const tab = await chrome.tabs.getCurrent();
        if (tab) chrome.tabs.remove(tab.id);
      } catch (_) {}
    }, 5000);
  } catch (e) {
    document.title = "ScrollCast save failed";
    document.body.textContent = "Save failed: " + e;
  }
})();
