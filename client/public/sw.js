/** Service worker for offline shell + static asset caching | PWA অফলাইন শেল */
const SHELL_CACHE = "madrasah-erp-shell-v2";
const ASSET_CACHE = "madrasah-erp-assets-v2";

// Upper bound on hashed assets kept in ASSET_CACHE. Every deploy produces new
// hashed filenames, so without a cap old chunks pile up forever on a phone.
const MAX_ASSET_ENTRIES = 120;

// Pre-downloaded pages (docs/OFFLINE_FIRST_TESTING.md, "অফলাইনে সব পাতা"). Kept
// in its OWN cache so the 120-entry trim above can never evict it; its size is
// bounded by the build's file list (dist/precache-manifest.json), and entries
// no longer in that list are removed after every complete download.
const PRECACHE = "madrasah-erp-precache-v1";
const PRECACHE_CONCURRENCY = 4;
const PRECACHE_MAX_BYTES = 20 * 1024 * 1024; // safety valve: skip a group bigger than this (raw bytes)

// Pulls the hashed /assets/* files (main JS, CSS, modulepreload chunks) that
// a built index.html references.
function assetPathsFromHtml(html) {
  const paths = new Set();
  const re = /(?:src|href)="(\/assets\/[^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) paths.add(m[1]);
  return [...paths];
}

// Only real SPA shells are cached as the offline fallback — never an error
// page or some other HTML (e.g. a platform/marketing page) that happens to
// come back 200 for a navigation.
function isAppShell(html) {
  return html.includes('id="root"') && assetPathsFromHtml(html).length > 0;
}

// Stores the shell HTML and makes sure the hashed assets it references are in
// ASSET_CACHE, so the cached shell can actually boot while offline. Asset
// failures are tolerated (best effort) — the shell itself is what matters.
async function storeShell(html, alsoRoot) {
  const shell = await caches.open(SHELL_CACHE);
  const headers = { "content-type": "text/html; charset=utf-8" };
  await shell.put("/index.html", new Response(html, { headers }));
  if (alsoRoot) await shell.put("/", new Response(html, { headers }));

  const assets = await caches.open(ASSET_CACHE);
  await Promise.all(
    assetPathsFromHtml(html).map(async (path) => {
      try {
        if (await assets.match(path)) return;
        const res = await fetch(path);
        if (isValidAsset(res)) await assets.put(path, res);
      } catch {
        /* offline or transient — the asset will be cached on first use */
      }
    })
  );
}

// A missing hashed chunk can come back as the SPA's index.html with status
// 200 (server catch-all). Caching that as a .js/.css file would white-screen
// the app, so HTML is never accepted as a static asset.
function isValidAsset(res) {
  if (!res || !res.ok) return false;
  const type = res.headers.get("content-type") || "";
  return !type.includes("text/html");
}

async function shellAssetPaths() {
  try {
    const shell = await caches.open(SHELL_CACHE);
    const res = await shell.match("/index.html");
    return new Set(res ? assetPathsFromHtml(await res.text()) : []);
  } catch {
    return new Set();
  }
}

// Evicts the oldest entries beyond MAX_ASSET_ENTRIES, never touching the
// assets the currently cached shell needs to boot offline.
async function trimAssetCache(cache) {
  const keys = await cache.keys();
  let excess = keys.length - MAX_ASSET_ENTRIES;
  if (excess <= 0) return;
  const keep = await shellAssetPaths();
  for (const req of keys) {
    if (excess <= 0) break;
    if (keep.has(new URL(req.url).pathname)) continue;
    await cache.delete(req);
    excess--;
  }
}

self.addEventListener("install", (e) => {
  // No skipWaiting() here on purpose: a new version waits until the user
  // taps "refresh" in the app (see lib/swUpdate.ts), so a deploy never swaps
  // JS under someone who is mid-way through filling a form. On the very
  // first visit there is no older worker, so this one activates immediately.
  e.waitUntil(
    (async () => {
      const res = await fetch("/index.html", { cache: "reload" });
      const html = res.ok ? await res.text() : "";
      if (!isAppShell(html)) throw new Error("index.html is not an app shell");
      await storeShell(html, true);
    })()
  );
});

// The page asks the waiting worker to take over (after the user taps refresh).
// Downloads the pages of one audience ("staff" | "guardian") in the background so
// screens never opened while online still open offline. Best effort: a failure
// never affects the app, and the next request simply tries again (files already
// stored are skipped, so repeating is cheap).
async function precacheGroup(group) {
  const res = await fetch("/precache-manifest.json", { cache: "reload" });
  if (!res.ok) return { skipped: "no-manifest" };
  const manifest = await res.json();
  const groups = (manifest && manifest.groups) || {};
  const wanted = Array.isArray(groups[group]) ? groups[group] : Array.isArray(manifest.files) ? manifest.files : [];
  const bytes = manifest.bytes && manifest.bytes[group];
  if (typeof bytes === "number" && bytes > PRECACHE_MAX_BYTES) return { skipped: "too-large" };

  const known = new Set(Array.isArray(manifest.files) ? manifest.files : wanted);
  const queue = wanted.filter((p) => typeof p === "string" && p.startsWith("/assets/"));
  const total = queue.length;
  const cache = await caches.open(PRECACHE);
  const runtime = await caches.open(ASSET_CACHE);
  let failed = 0;

  async function worker() {
    for (;;) {
      const path = queue.shift();
      if (!path) return;
      try {
        if (await cache.match(path)) continue;
        const already = await runtime.match(path); // opened before? reuse, no download
        if (already) {
          await cache.put(path, already);
          continue;
        }
        const r = await fetch(path);
        if (isValidAsset(r)) await cache.put(path, r);
        else failed += 1;
      } catch {
        failed += 1; // offline / interrupted — try again next time
      }
    }
  }
  await Promise.all(Array.from({ length: PRECACHE_CONCURRENCY }, worker));

  // Only after a COMPLETE download: forget files an older deploy left behind.
  // (The list covers every audience, so the other audience's files stay.)
  if (failed === 0) {
    for (const req of await cache.keys()) {
      if (!known.has(new URL(req.url).pathname)) await cache.delete(req);
    }
  }
  return { total, failed };
}

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
  if (e.data && e.data.type === "PRECACHE" && (e.data.group === "staff" || e.data.group === "guardian")) {
    e.waitUntil(precacheGroup(e.data.group).catch(() => {}));
  }
});

self.addEventListener("activate", (e) => {
  // Drop caches from older versions of this service worker so upgrades
  // don't leave stale assets sitting around forever.
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== SHELL_CACHE && k !== ASSET_CACHE && k !== PRECACHE).map((k) => caches.delete(k))
        )
      )
  );
  self.clients.claim();
});

function isStaticAsset(request) {
  const url = new URL(request.url);
  return (
    url.origin === self.location.origin &&
    (/\.(js|css|woff2?|ttf|otf|png|jpe?g|svg|webp|avif|ico)$/i.test(url.pathname) ||
      url.pathname.startsWith("/assets/"))
  );
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;

  const url = new URL(e.request.url);

  // Cross-origin requests (Cloudinary images, Google Fonts, etc.) should
  // never be re-fetched from inside the service worker: a fetch() issued
  // here is checked against the page's connect-src CSP directive (not
  // img-src/style-src), so unless every third-party host is also added to
  // connect-src, the SW's own fetch gets CSP-blocked and the resource
  // appears broken even though the browser could have loaded it directly.
  // Simplest, most future-proof fix: don't intercept these at all — let
  // the browser handle them natively.
  if (url.origin !== self.location.origin) return;

  // API responses must always be fresh (attendance, fees, dashboard data
  // etc.) — never let the service worker serve a cached copy of these.
  if (url.pathname.startsWith("/api/")) return;

  if (isStaticAsset(e.request)) {
    // Cache-first with stale-while-revalidate: hashed JS/CSS/image assets
    // load instantly from cache on repeat visits, while a background
    // refetch keeps the cache updated for the *next* visit.
    e.respondWith(
      (async () => {
        const cache = await caches.open(ASSET_CACHE);
        // Vite's /assets/ files carry a content hash in their name, so a stored
        // copy can never be stale: serve it with no network trip at all (saves
        // mobile data; the stale-while-revalidate below is for icons etc.).
        if (url.pathname.startsWith("/assets/")) {
          const pre = await (await caches.open(PRECACHE)).match(e.request);
          if (pre) return pre;
          const hit = await cache.match(e.request);
          if (hit) return hit;
        }
        const cached = await cache.match(e.request);
        const refresh = fetch(e.request)
          .then(async (res) => {
            if (isValidAsset(res)) {
              await cache.put(e.request, res.clone());
              await trimAssetCache(cache);
            }
            return res;
          })
          .catch(() => cached);
        e.waitUntil(refresh);
        return cached || refresh;
      })()
    );
    return;
  }

  // Navigations/HTML: network-first, falling back to the cached shell when
  // offline. A successful online navigation also refreshes the cached shell
  // (and its hashed assets), so the offline copy tracks the latest deploy.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (
          e.request.mode === "navigate" &&
          res.ok &&
          !url.pathname.startsWith("/platform") &&
          (res.headers.get("content-type") || "").includes("text/html")
        ) {
          const copy = res.clone();
          e.waitUntil(
            copy
              .text()
              .then((html) => (isAppShell(html) ? storeShell(html, url.pathname === "/") : undefined))
              .catch(() => {})
          );
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html")))
  );
});

// ---------------------------------------------------------------------------
// Guardian Push Notifications (docs/PUSH_NOTIFICATION_PLAN.md — Phase 3).
// The payload is whatever JSON lib/guardianPush.js's notifyGuardians()
// sent — { title, body, url }. This listener never talks to the app's own
// fetch/cache logic above; a push can arrive even with the app fully
// closed, which is the entire point.
// ---------------------------------------------------------------------------

self.addEventListener("push", (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    // Not valid JSON — fall back to an empty payload rather than crash the
    // event, so at minimum no notification silently disappears.
  }
  const title = data.title || "নোটিফিকেশন";
  const options = {
    body: data.body || "",
    // data.icon is the institution's own logo (set by guardianPush.js from
    // Settings), so each madrasah's guardians see their own branding — the
    // static /icon.svg here is only a fallback for institutions that
    // haven't uploaded a logo yet.
    icon: data.icon || "/icon.svg",
    // badge is the small monochrome status-bar glyph Android draws while
    // the full icon above only appears once the notification is expanded.
    badge: "/icon.svg",
    // A short two-beat buzz (buzz-pause-buzz) reads as "a message arrived"
    // rather than a single flat vibration, without being obnoxious.
    vibrate: [200, 80, 200],
    // Explicit so a future change elsewhere can't accidentally force
    // notifications to stay pinned until the guardian dismisses them —
    // they should behave like a normal notification.
    requireInteraction: false,
    timestamp: Date.now(),
    data: { url: data.url || "/" },
  };
  e.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const targetUrl = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientsList) => {
      // Reuse an already-open tab if one exists (same-origin), instead of
      // always opening a new one — same-origin `focus()` + `navigate()` is
      // allowed from a service worker without extra permissions.
      for (const client of clientsList) {
        if (client.url.includes(self.location.origin) && "focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});

