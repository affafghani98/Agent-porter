// Serves the live preview's files from the cache Agent Porter's page filled, and nothing
// else: any request outside preview/data/ goes to the network untouched.
const CACHE = "porter-preview";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const data = new URL("data/", self.registration.scope);
  if (event.request.method !== "GET" || url.origin !== data.origin || !url.pathname.startsWith(data.pathname)) {
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(url.origin + url.pathname);
    return hit || new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  })());
});
