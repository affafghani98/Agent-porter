// Runs a converted network on this page before it is downloaded. The page writes the
// network's public JSON files to a cache, and a service worker scoped to preview/ serves
// them to the preview page, which boots the same runtime a hosted site uses.

export class LivePreview {
  static CACHE = "porter-preview";

  static supported() {
    return window.isSecureContext && "serviceWorker" in navigator && "caches" in window;
  }

  /** Publish the files for a fresh preview and return the preview page's URL. */
  static async start(files) {
    await LivePreview.worker();
    await caches.delete(LivePreview.CACHE);
    const cache = await caches.open(LivePreview.CACHE);
    const id = crypto.randomUUID();
    const base = new URL(`preview/data/${id}/`, document.baseURI);
    for (const [path, text] of files) {
      if (!path.endsWith(".json")) {
        continue;
      }
      await cache.put(new URL(path, base).href, new Response(text, {
        headers: { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
      }));
    }
    return new URL(`preview/index.html#${id}`, document.baseURI).href;
  }

  /** Register the preview worker and wait until it can answer requests. */
  static async worker() {
    const registration = await navigator.serviceWorker.register(new URL("preview/sw.js", document.baseURI), { scope: new URL("preview/", document.baseURI).href });
    const worker = registration.installing || registration.waiting || registration.active;
    if (worker.state !== "activated") {
      await new Promise((done) => {
        worker.addEventListener("statechange", () => worker.state === "activated" && done());
      });
    }
  }
}
