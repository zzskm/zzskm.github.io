/* trip_2026_dec_china.sw.js - removes the offline worker of the Shanghai trip page.

   The page was archived on 2026-12-08 and now lives in archive/2026/trip_2026_dec_china/, where it
   registers no service worker. A browser that opened the page at its old address still has the old
   worker from this URL. That worker answers from its cache whenever the network does not return the
   page, so after the move it would keep showing the old copy for good.

   A visit to the old address makes the browser check this file for an update. This version takes over
   at once, deletes the page's caches, unregisters itself and reloads the tabs it controls. The reload
   reaches the network, gets 404.html, and 404.html sends the tab to the archived page (pages.json).

   Keep this file until every device that opened the Shanghai page has visited the old address once.
   If it is deleted earlier, the update check fails on such a device and the old worker stays.
   There is no fetch handler: this worker never answers a request. */
"use strict";

const CACHE_PREFIX = "trip-china-";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX)).map((key) => caches.delete(key)));
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: "window" });
      await Promise.all(clients.map((client) => client.navigate(client.url).catch(() => undefined)));
    })()
  );
});
