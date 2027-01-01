/* Sullam service worker v180: precache core shell; versioned css/js
   cache-first (immutable ?v= URLs), shells/unversioned assets
   network-first w/ timeout. CACHE and asset ?v= must match
   index/admin asset versions (v175).
   Publish gate: node scripts/check-publish.mjs (version consistency +
   js/css changed without a bump + ignore-denylist fixtures). */
const CACHE = 'sullam-v180';
const V = '?v=180';
// v147: CORE_SHELL (the canonical './' + './privacy' shells, every
// css/js they need, plus manifest) must ALL be cached before this
// worker may take over — a shell missing e.g. app.js must never
// replace/delete the old complete shell. Only images/avatars are
// optional: a missing icon or hero must not block an otherwise
// complete shell.
// Round10: canonical URLs only, never the .html forms. Cloudflare
// auto-trailing-slash (html_handling in wrangler.jsonc)
// 307-redirects /index.html -> / and /privacy.html -> /privacy, and
// cache.add() stores that redirected response under the .html key;
// WebKit refuses a redirected response for a navigation, so the
// old precache broke offline/slow/5xx navigations in Safari.
// Deliberately NOT precached (round10): auth-action html+js — the
// fetch handler bypasses the page (one-time oobCode, no-store), so
// it is not part of this shell and must not gate takeover (its js
// still runtime-caches on a real visit); and data/categories.json
// — every consumer fetches it cache:'no-store', which the fetch
// handler bypasses, so a precached copy could never be served and
// only gated takeover as dead weight.
// Audit100: './privacy' + privacy.js are OPTIONAL, not core — the
// game never loads them, so a privacy fetch failure must not gate
// shell takeover for every player (they background-precache below
// and runtime-cache on a real visit; the static summary in the
// privacy shell still renders if its js has not landed yet).
const CORE_SHELL = ['./', './manifest.webmanifest',
  './css/tailwind.css' + V, './css/styles.css' + V, './css/retention.css' + V,
  './js/theme-init.js' + V, './js/dialog.js' + V, './js/config.js' + V, './js/sound.js' + V, './js/validation.js' + V,
  './js/retention.js' + V, './js/vendor/firebase-app-compat.js' + V, './js/vendor/firebase-auth-compat.js' + V,
  './js/vendor/firebase-database-compat.js' + V, './js/verifier-config.js' + V, './js/verifier.js' + V,
  './js/app.js' + V, './js/multiplayer.js' + V, './js/i18n.js' + V];
// './404' (canonical, not ./404.html which Cloudflare redirects)
// is OPTIONAL (branded offline 404) — it must never gate takeover.
// Batch F: optional assets are precached in the background of
// activate, NOT in install: awaiting them in install's waitUntil
// delayed activation (skipWaiting only bypasses the waiting
// state, not installing), so a slow icon/404 fetch held up the
// whole shell update.
// Only the default/unlocked hero-01 and the small install icons are
// precached. The locked avatars (hero-02-student.webp through
// hero-08-king.webp, ~56KB) and icon-512.png (~76KB) are NOT:
// most players never unlock them, and precaching them delayed
// install/activation for everyone. They runtime-cache (network-
// first, /assets/ allowlist below) on first real use instead.
const OPTIONAL_SHELL = ['./404', './privacy', './js/privacy.js' + V,
  './assets/icon-180.png', './assets/icon-192.png', './assets/favicon.svg',
  './assets/avatars/hero-01-baby.webp'];
const SHELL = [...CORE_SHELL, ...OPTIONAL_SHELL];
// Round11 (audit #24/#25/#34): the private panel path is NOT named
// anywhere in this publicly served file. Instead of a slug regex,
// navigations are classified generically: only the known public
// shell routes below are ever runtime-cached or answered from the
// shell fallback; every other navigation (panel, typo, dead link)
// is network-first, never cached, and falls back offline to the
// branded 404 — so the panel is never stored, never served stale,
// and its path stays out of this file. auth-action keeps its
// explicit bypass (the name is not secret; its oobCode is).
const SHELL_NAV = /^\/(index(\.html)?\/?)?$|^\/privacy(\.html)?\/?$/;
// Round11 (audit #24 bug 4): a 200 with the wrong body (captive
// portal, challenge page, partial deploy serving HTML for a .js)
// must not count as a cached shell asset. Expected content types
// per extension; a missing header is tolerated (cannot validate),
// a clearly wrong one is not. HTML is only ever right for the two
// shell pages and the 404 page.
const expectedType = (url) => {
  const path = new URL(url, self.location.href).pathname;
  if (path.endsWith('.css')) return /^text\/css\b/;
  if (path.endsWith('.js')) return /^(text|application)\/(java|ecma)script\b/;
  if (path.endsWith('.png')) return /^image\/png\b/;
  if (path.endsWith('.svg')) return /^image\/svg\+xml\b/;
  if (path.endsWith('.webp')) return /^image\/webp\b/;
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return /^image\/jpeg\b/;
  if (path.endsWith('.ico')) return /^image\/(x-icon|vnd\.microsoft\.icon)\b/;
  if (path.endsWith('.webmanifest') || path.endsWith('.json')) return /^application\/(manifest\+)?json\b/;
  if (path.endsWith('.txt')) return /^text\/plain\b/;
  if (path.endsWith('.xml')) return /^(application|text)\/xml\b/;
  return /^text\/html\b/;
};
const typeOk = (url, res, requireCt) => {
  const ct = res.headers && res.headers.get ? res.headers.get('content-type') : null;
  if (!ct) return !requireCt; // precache/runtime writes require a CT
  return expectedType(url).test(ct);
};
// Shell body markers: a 200 HTML body that is not our shell
// (captive portal / challenge / wrong deploy) must never be
// precached, and old caches are only deleted after the new
// shell bodies validate.
const SHELL_MARKERS = [
  [/^\/(index(\.html)?\/?)?$/, 'id="login-gate"'],
  [/^\/privacy(\.html)?\/?$/, 'id="privacy-content"'],
  [/^\/404(\.html)?\/?$/, 'هذه الدرجة غير موجودة'],
];
const shellMarkerFor = (url) => {
  const path = new URL(url, self.location.href).pathname;
  const hit = SHELL_MARKERS.find(([re]) => re.test(path));
  return hit ? hit[1] : null;
};
const shellBodyOk = async (url, res) => {
  const marker = shellMarkerFor(url);
  if (!marker) return true;
  try {
    const body = await res.clone().text();
    // Version pin (deployment-safety): a stale-version shell (mixed/
    // partial deploy, edge propagation) references ?v=old assets that
    // are in no cache once activate deletes the old complete cache.
    // Requiring V here makes precache fail install and activate
    // preserve the old shell until a consistent deploy is served;
    // runtime shell writes already required V. All three shells
    // (index/privacy/404) carry ?v=NN asset references.
    return body.includes(marker) && body.includes(V);
  } catch (e) { return false; }
};
// Open CACHE only if it already exists, without resurrecting it.
// caches.open() CREATES the cache: an in-flight fetch from an old
// worker that passes has() before a newer activate deletes its
// cache would open()/put() after deletion, resurrecting the old
// cache with a stale entry (TOCTOU). A cache recreated that way is
// empty, while a live CACHE always holds precached core entries
// (install fills it before this worker controls pages) — so an
// empty opened cache is the recreated one: delete it and answer
// null. Deletion after this check is safe: puts/matches then go
// to the orphaned Cache handle, not back into Cache Storage.
// Tradeoff: runtime writes cannot rebuild a CACHE evicted to
// completely empty; the preserved old shell / network serve until
// the next SW update, which is the safe direction.
const openExistingCache = async () => {
  if (caches.has && !(await caches.has(CACHE))) return null;
  const cache = await caches.open(CACHE);
  try {
    if ((await cache.keys()).length === 0) {
      await caches.delete(CACHE).catch(() => {});
      return null;
    }
  } catch (e) { return null; }
  return cache;
};
// Round7: whether CACHE holds the COMPLETE core shell, memoised
// per SW instance (the script re-evaluates when the browser
// restarts the worker, so this cannot go stale for long; runtime
// writes gradually completing an incomplete cache are picked up
// on the next instance, never mid-session, so a session never
// mixes shells). The fetch fallback may prefer the current cache
// only when complete — an incomplete current shell must not
// shadow the preserved old complete shell that activate keeps
// for exactly that case. Computed lazily on first use
// (activate/fetch), never at install: a waiting worker's cache
// can be evicted before it activates, so install-time
// completeness must not be trusted later. One keys() scan, no
// response bodies read; exact pathname+search, so a stale ?v=
// asset never counts as this version's core file. Any error
// answers false, the safe direction: creation-order matching
// still finds current-cache entries when no old shell exists.
let coreCompletePromise = null;
const coreShellComplete = () => {
  if (!coreCompletePromise) {
    coreCompletePromise = (async () => {
      try {
        const existing = await openExistingCache();
        if (!existing) return false;
        const base = self.location.href || (self.location.origin + '/');
        const keys = await existing.keys();
        const have = new Set(keys.map((r) => {
          const u = new URL(r.url, base);
          return u.pathname + u.search;
        }));
        return CORE_SHELL.every((url) => {
          const u = new URL(url, base);
          return have.has(u.pathname + u.search);
        });
      } catch (e) { return false; }
    })();
  }
  return coreCompletePromise;
};

// Fetch + validate + put, never cache.add (round11): a redirected
// or wrong-content-type 200 is a failure, not a shell asset.
// Default cache mode (not 'reload'): the page that just loaded
// already holds the shell + versioned assets in the HTTP cache
// (shells are no-cache, so they revalidate; ?v= assets are
// immutable), and 'reload' re-downloaded all of it on every
// install. Safety is kept by validation, not by bypassing the
// HTTP cache: a stale/poisoned HTTP-cache entry fails the checks
// below (marker + version pin in shellBodyOk, content type, ok,
// not redirected) — including an immutable-cached 404 for a ?v=
// asset (see _headers negative-cache note) — and exactly one
// cache:'reload' retry then bypasses the HTTP cache. Only if the
// fresh response also fails validation is the asset rejected, so
// install still fails closed on a genuinely broken deploy.
const fetchIntoCache = async (cache, url, forceReload) => {
  // Per-asset timeout covering headers AND body (both attempts +
  // put): clearing it when fetch() resolves let a stalled body
  // wedge install in shellBodyOk()/cache.put() forever (audit a68).
  // Audit100: 30s, not 12s — on very slow links large core files
  // were aborting while still progressing, failing install.
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 30000) : null;
  try {
    const attempt = async (cacheMode) => {
      const res = await fetch(new Request(url, cacheMode
        ? { cache: cacheMode, signal: ctl ? ctl.signal : undefined }
        : { signal: ctl ? ctl.signal : undefined }));
      const ok = res.ok && !res.redirected && typeOk(url, res, true)
        && res.headers.get('content-length') !== '0'
        && await shellBodyOk(url, res);
      return { res, ok };
    };
    let result = await attempt(forceReload ? 'reload' : undefined);
    if (!result.ok && !forceReload) {
      // Free the rejected body/connection before retrying.
      if (result.res.body && result.res.body.cancel) {
        result.res.body.cancel().catch(() => {});
      }
      result = await attempt('reload');
    }
    if (!result.ok) {
      throw new Error('precache rejected ' + url + ' (' + result.res.status + ')');
    }
    await cache.put(url, result.res);
  } finally { if (timer) clearTimeout(timer); }
};
// Optional precache, phase 1 (local only, no network): copy
// unversioned icons/hero-01 from a previous cache when present
// (byte-stable across versions; a real visit runtime-refreshes
// them network-first anyway) instead of re-downloading them every
// release (audit #24 bug 7). Returns the URLs still missing; the
// version-pinned ./404 always needs a fetch. Run before activate
// deletes the old caches so an offline activation keeps them.
const copyOptionalFromPrevious = async (cache) => {
  const missing = [];
  await Promise.all(OPTIONAL_SHELL.map(async (url) => {
    if (!shellMarkerFor(url)) {
      const prev = await caches.match(url).catch(() => undefined);
      if (prev && !prev.redirected && typeOk(url, prev, true)
          && prev.headers.get('content-length') !== '0') {
        try { await cache.put(url, prev.clone()); return; } catch (e) { /* fetch below */ }
      }
    }
    missing.push(url);
  }));
  return missing;
};
// Optional precache, phase 2 (network): fetch whatever phase 1
// could not copy. Failures are only logged — optional assets
// runtime-cache on first real use instead.
const fetchOptional = async (cache, urls, forceReload) => {
  const results = await Promise.allSettled(urls.map((url) => fetchIntoCache(cache, url, forceReload)));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) console.warn('[sw] precache: ' + failed + '/' + urls.length + ' optional assets failed');
};
// Audit100: optional assets copied from the previous cache are
// unversioned (icons/favicon/hero-01) and were never revalidated —
// icon-180 is never fetched by the page, so an in-place replacement
// could stay stale across every release. After the offline-safe
// copy, revalidate the copied set from the network in the
// background (failures keep the copied copy).
const revalidateCopiedOptional = async (cache, missing) => {
  const copied = OPTIONAL_SHELL.filter((url) => !missing.includes(url) && !shellMarkerFor(url));
  if (copied.length) await fetchOptional(cache, copied, true);
};
// Whole optional precache for activate paths that preserve the
// old caches (incomplete core / marker failure): copy source is
// still there after claim, so both phases run in the background.
// openExistingCache: never resurrect a deleted/evicted CACHE
// just to hold optional assets.
const precacheOptionalInBackground = async () => {
  const cache = await openExistingCache();
  if (!cache) return;
  const missing = await copyOptionalFromPrevious(cache);
  await fetchOptional(cache, missing);
  await revalidateCopiedOptional(cache, missing);
};
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Core only (batch F): optional assets moved to activate's
    // background so they neither compete with core for a slow
    // connection nor gate install/activation. Versioned
    // (?v=NN) core assets already in THIS cache are reused
    // without re-downloading — their URL's bytes never change
    // (immutable convention), and this is what makes an install
    // retry after a transient failure cheap. The unversioned
    // shells/manifest go through fetchIntoCache (HTTP-cache revalidate,
    // marker+version validated) on every install.
    // Audit100: bounded concurrency (6) — firing all core fetches
    // at once on a very slow link starved each file past its abort.
    const coreResults = [];
    let coreNext = 0;
    await Promise.all(Array.from({ length: Math.min(6, CORE_SHELL.length) }, async () => {
      while (coreNext < CORE_SHELL.length) {
        const url = CORE_SHELL[coreNext++];
        try {
          await (async () => {
      if (url.includes('?v=')) {
        // Cache-first for versioned assets: the ?v= URL's bytes
        // are immutable, so an unchanged copy in this or a
        // previous cache is reused without re-downloading.
        const have = await cache.match(url);
        if (have && !have.redirected && typeOk(url, have, true)) return;
        const prev = await caches.match(url).catch(() => undefined);
        if (prev && !prev.redirected && typeOk(url, prev, true)) {
          await cache.put(url, prev.clone());
          return;
        }
      }
      await fetchIntoCache(cache, url);
          })();
          coreResults.push({ status: 'fulfilled' });
        } catch (e) { coreResults.push({ status: 'rejected', reason: e }); }
      }
    }));
    const coreFailed = coreResults.filter((r) => r.status === 'rejected').length;
    if (coreFailed) {
      // Round11 (audit #24 bug 2): FAIL the install instead of
      // sitting in waiting forever. A byte-identical waiting
      // worker is never re-installed, so one transient failure
      // wedged the update until every client closed; rejecting
      // makes this worker redundant and the next update() check
      // retries the precache fresh (reusing the versioned assets
      // already cached above). The old worker keeps serving its
      // complete shell throughout.
      console.warn('[sw] precache core incomplete (' + coreFailed + '/' + CORE_SHELL.length + ' core failed); failing install so update() can retry');
      throw new Error('core precache incomplete');
    }
    // Core is complete: take over now. Optional assets are
    // precached in the background of activate (batch F) — install
    // must not await them.
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => {
  // Optional precache (batch F) runs in the background of
  // activate: registered synchronously via waitUntil so the
  // worker stays alive for it, but validation, old-cache
  // deletion and clients.claim() below never await its network
  // fetches. finishOptional is called even if the main path
  // throws before starting it, so activating cannot hang.
  let finishOptional;
  let optionalStarted = false;
  const optionalWork = new Promise((resolve) => { finishOptional = resolve; });
  event.waitUntil(optionalWork);
  const startOptional = (work) => {
    optionalStarted = true;
    Promise.resolve().then(work).catch(() => {})
      .then(finishOptional, finishOptional);
  };
  event.waitUntil((async () => {
    try {
      // Cleanup (deleting old caches + claiming clients) only when
      // this cache actually holds ALL of the core shell (v147: both
      // canonical shells + css/js + manifest; images/avatars optional).
      // A waiting worker whose precache failed a core file eventually
      // activates when old clients close; deleting the old complete
      // cache then would strand offline users on a partial shell.
      // Preserving it costs only storage — fetch matches across all
      // caches (round7: creation-order while incomplete, so the
      // preserved shell actually wins; see coreShellComplete).
      if (!(await coreShellComplete())) {
        console.warn('[sw] core shell incomplete in ' + CACHE + '; preserving old caches');
        // Still claim: early-returning without clients.claim() left
        // open tabs controlled by the old (possibly redundant) worker
        // until reload (audit a67). Preserving caches is the safety
        // property; claiming does not delete anything.
        await self.clients.claim().catch(() => {});
        startOptional(precacheOptionalInBackground);
        return;
      }
      // Body-marker validation before any cache deletion: a
      // complete-looking but wrong-body shell (portal/challenge
      // page cached under './') must not evict the old shell.
      let cache;
      try {
        cache = await caches.open(CACHE);
        for (const url of ['./']) { // privacy is optional (audit100)
          const res = await cache.match(url);
          if (!res || res.redirected || !typeOk(url, res, true)
              || !(await shellBodyOk(url, res))) {
            console.warn('[sw] shell body marker failed for ' + url + '; preserving old caches');
            await self.clients.claim().catch(() => {});
            startOptional(precacheOptionalInBackground);
            return;
          }
        }
      } catch (e) {
        console.warn('[sw] shell validation error; preserving old caches');
        await self.clients.claim().catch(() => {});
        startOptional(precacheOptionalInBackground);
        return;
      }
      // Copy optional assets out of the old caches (local reads
      // only) before deleting them; the network fetch for any
      // still missing runs after claim, in the background.
      const missingOptional = await copyOptionalFromPrevious(cache)
        .catch(() => [...OPTIONAL_SHELL]);
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('sullam-')).map((k) => caches.delete(k)));
      await self.clients.claim();
      startOptional(async () => {
        await fetchOptional(cache, missingOptional);
        await revalidateCopiedOptional(cache, missingOptional);
      });
    } finally {
      if (!optionalStarted) finishOptional();
    }
  })());
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // Caller explicitly demanded a fresh network response
  // (cache:'no-store'/'no-cache'): do not intercept at all — no
  // runtime-cache write and no timeout/error cache fallback, either
  // of which would silently defeat that demand (round6).
  if (event.request.cache === 'no-store' || event.request.cache === 'no-cache') return;
  const reqUrl = new URL(event.request.url);
  const path = reqUrl.pathname;
  // Round11 (audit #24 bug 3): never intercept cross-origin GETs.
  // Runtime caching is same-origin only, so the lookup could never
  // hit — it only made the render-blocking font stylesheet (and
  // Firebase long-polls, profile photos) wait on this handler,
  // defeating the 2.5s shell fallback on a hanging connection.
  if (reqUrl.origin !== self.location.origin) return;
  // Never intercept, cache, or answer with a fallback:
  // - auth-action (extensionless AND .html): links carry a one-time
  //   oobCode in the query; caching that URL or answering it with the
  //   index fallback would swallow the code (v133). Note the anchored
  //   regex: ./js/auth-action.js?v=NN is a normal versioned asset and
  //   must NOT match here.
  // - the panel script and any bare /admin path: always fresh
  //   network (anchored, round11 — the old substring check also
  //   bypassed any future legit path containing "admin").
  if (/\/auth-action(\.html)?\/?$/.test(path)
      || path.endsWith('/js/admin.js')
      || /\/admin(\.html)?\/?$/.test(path)
      || path.startsWith('/api/')) return;
  const isNav = event.request.mode === 'navigate';
  const isShellNav = isNav && SHELL_NAV.test(path);
  // Cache fallback, page-aware for navigations: /privacy (either
  // form) gets the precached privacy page, never the index shell;
  // auth-action was bypassed above and never reaches here. Unknown
  // navigations (typo, dead link, panel offline) get the branded
  // 404 rebuilt with a real 404 status, never the index shell
  // (no SPA soft-404, audit #35). Assets match exactly (versioned
  // ?v=NN), so a stale-version asset is never substituted for the
  // requested one.
  // Which cache wins depends on core completeness (round7,
  // refining round6). Complete current shell: current cache
  // first, older caches only on a miss — caches.match() searches
  // in cache-creation order, so a preserved old shell would
  // otherwise shadow this version's copy of the same
  // (unversioned) URL. Incomplete current shell: plain
  // creation-order caches.match(), so the preserved old complete
  // shell wins navigations and unversioned URLs instead of the
  // partial new shell defeating it; versioned ?v= assets exist
  // only in their own version's cache, so old-shell assets come
  // from the old cache and a new asset present in the partial
  // cache is still found when the old cache lacks it. Runtime
  // writes below already go to CACHE only.
  const matchShell = async (request, options) => {
    let res;
    // caches.open() CREATES the cache: after a newer activate
    // deleted this worker's cache, opening it here resurrects an
    // empty shell cache and defeats the runtime-put guard (a67).
    if (await coreShellComplete()) {
      const existing = await openExistingCache();
      if (existing) res = await existing.match(request, options).catch(() => undefined);
    }
    if (!res) res = await caches.match(request, options);
    // Round10: never hand a redirected cached response to a
    // navigation — WebKit refuses it, blanking the page exactly
    // when the fallback is needed (offline/slow/5xx). Canonical
    // precache keys stop new entries being stored redirected, but
    // a preserved pre-round10 cache still holds ./index.html /
    // ./privacy.html entries stored through Cloudflare's 307, and
    // the fallback's own-URL lookup below can find one. Rebuild a
    // clean response (same status/headers/body, redirected flag
    // dropped) so that preserved shell still serves offline
    // instead of erroring. Content-encoding/length are dropped:
    // the cached body is already decoded, so they would no
    // longer describe it. A rebuild failure answers undefined
    // (network/error path), never the refused redirected entry.
    if (res && res.redirected && isNav) {
      try {
        const headers = new Headers(res.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');
        return new Response(await res.clone().arrayBuffer(), {
          status: res.status, statusText: res.statusText, headers,
        });
      } catch (e) { return undefined; }
    }
    return res;
  };
  // Exact canonical key first, ignoreSearch only as a second
  // attempt (round11, audit #24 bug 6): runtime caching used to
  // store every query variant (/?fbclid=…), and an ignoreSearch
  // match returns the first inserted, which could be a stale
  // variant ahead of the refreshed canonical copy.
  const matchCanonical = async (url) =>
    (await matchShell(url)) || matchShell(url, { ignoreSearch: true });
  const fallback404 = async () => {
    const res = (await matchCanonical('./404'))
      || (await matchCanonical('./404.html')); // legacy preserved cache
    if (!res) return undefined;
    try {
      const headers = new Headers(res.headers);
      headers.delete('content-encoding');
      headers.delete('content-length');
      return new Response(await res.clone().arrayBuffer(), {
        status: 404, statusText: 'Not Found', headers,
      });
    } catch (e) { return undefined; }
  };
  const fallback = async () => {
    if (!isNav) return matchShell(event.request);
    // Round10: canonical shell keys ('./privacy', './'), matching
    // CORE_SHELL — the .html keys held redirected responses.
    // Round11 (audit #24 bug 5): while the current shell is
    // incomplete, try the legacy .html keys FIRST — a preserved
    // pre-round10 complete shell holds only those, and the
    // partial new canonical shell must not shadow it.
    const complete = await coreShellComplete();
    if (/^\/privacy(\.html)?\/?$/.test(path)) {
      if (!complete) {
        const legacy = await matchCanonical('./privacy.html');
        if (legacy) return legacy;
      }
      return (await matchCanonical('./privacy'))
        || matchShell(event.request, { ignoreSearch: true });
    }
    if (path === '/' || /^\/index(\.html)?\/?$/.test(path)) {
      if (!complete) {
        const legacy = await matchCanonical('./index.html');
        if (legacy) return legacy;
      }
      return (await matchCanonical('./'))
        || matchShell(event.request, { ignoreSearch: true });
    }
    // Unknown navigation: its own cached copy if one exists
    // (none should — non-shell navigations are never cached),
    // else the branded 404 with a real 404 status.
    return (await matchShell(event.request, { ignoreSearch: true }))
      || fallback404();
  };
  // Runtime-cache only what is safe to serve later: same-origin
  // (cross-origin bypassed above), and — for navigations — only
  // the known shell routes without a query string. The panel,
  // unknown paths and query-variant shells (/?fbclid=…) are never
  // stored. Allowlist: shell routes + versioned/static asset
  // trees only — never arbitrary same-origin GETs (data files,
  // exports, unknown paths) into the shell cache. Query
  // discipline (a66/a70): versioned js/css only under this
  // worker's exact ?v=, unversioned assets/manifest/favicon only
  // bare. Unlimited ?x=N variants flooded the cache and trim then
  // evicted the optional shell first.
  const runtimeAllowed = isNav
    ? (isShellNav && !reqUrl.search)
    : ((/^\/(css|js)\//.test(path) && reqUrl.search === V
          && !path.endsWith('/js/admin.js'))
      || (/^\/assets\//.test(path) && !reqUrl.search)
      || ((path === '/manifest.webmanifest' || path === '/favicon.ico') && !reqUrl.search));
  // Runtime-cache write, OFF the response path: validation
  // (ok/not-redirected/content-type/shell marker+version pin),
  // cache.put and the trim keys() scan all run in the background
  // under waitUntil (registered below), never awaited before the
  // response is handed to the page. waitUntil — not fire-and-
  // forget — is what keeps the worker alive until the put lands
  // (a67/a68). The clone is taken synchronously here, before the
  // caller returns/consumes the original response.
  let backgroundWork = null;
  const queueRuntimeCache = (res) => {
    if (!runtimeAllowed) return;
    let copy;
    try { copy = res.clone(); } catch (e) { return; }
    backgroundWork = (async () => {
      // P1 (a67/a70): runtime writes get the SAME shell-body
      // validation as precache (marker + version pin). Without it
      // a wrong-body/empty 200 (captive portal, challenge, partial
      // deploy, newer shell whose ?v= assets this cache lacks)
      // overwrote the validated precached shell and poisoned
      // every later offline load.
      if (!copy.ok || copy.redirected || !typeOk(event.request.url, copy, true)
          || copy.headers.get('content-length') === '0'
          || !(await shellBodyOk(event.request.url, copy))) return;
      // Resurrect guard: an old worker whose cache was deleted by
      // a newer activate must not recreate it via runtime put
      // (openExistingCache closes the has()->open() TOCTOU).
      const c = await openExistingCache();
      if (!c) return;
      await c.put(event.request, copy);
      // Cap: trim oldest non-shell entries beyond 140 so runtime
      // caching cannot grow storage without bound. Optional shell
      // (404/small icons/hero-01) is protected like core (a70);
      // runtime-cached locked avatars/icon-512 are trim-eligible.
      const keys = await c.keys();
      if (keys.length > 140) {
        const keep = new Set(SHELL.map((u) => new URL(u, self.location.href).href));
        let excess = keys.length - 140;
        for (const k of keys) {
          if (excess <= 0) break;
          if (keep.has(k.url)) continue;
          await c.delete(k);
          excess -= 1;
        }
      }
    })().catch(() => { /* cache write failure must not fail the response */ });
  };
  // Versioned css/js (?v=NN, this worker's exact version — query
  // discipline; admin.js already bypassed above): CACHE-FIRST.
  // A ?v= URL's bytes never change (immutable convention, bumped
  // every release), so network-first only added a round trip —
  // plus the awaited put/trim — to every asset on every load.
  // A cached copy is served only if it still passes the guards
  // (not redirected, a present and correct content type — batch
  // F: a headerless cached copy is not trusted, it falls through
  // to the network and is overwritten — and non-empty);
  // a poisoned entry falls through to the network and is
  // overwritten by the validated response. On a miss, an invalid
  // network response (404/5xx/wrong type — e.g. an immutable-
  // cached 404 from a partial deploy, see _headers) gets one
  // cache:'reload' retry bypassing the HTTP cache before the
  // error is handed back, so negative-cache poisoning self-heals
  // instead of sticking for the immutable year. No timeout race:
  // a hit is immediate, a miss has no valid copy to fall back to.
  if (!isNav && /^\/(css|js)\//.test(path) && reqUrl.search === V) {
    const work = (async () => {
      const cached = await caches.match(event.request).catch(() => undefined);
      if (cached && !cached.redirected && typeOk(event.request.url, cached, true)
          && !(cached.headers && cached.headers.get
            && cached.headers.get('content-length') === '0')) {
        return cached;
      }
      let res = await fetch(event.request);
      if (!res.ok || (!res.redirected && (!typeOk(event.request.url, res, true)
          || (res.headers && res.headers.get
            && res.headers.get('content-length') === '0')))) {
        try {
          const fresh = await fetch(new Request(event.request.url, { cache: 'reload' }));
          if (fresh) res = fresh;
        } catch (e) { /* keep the first response */ }
      }
      queueRuntimeCache(res);
      return res;
    })();
    event.waitUntil(work.then(() => backgroundWork).then(() => undefined, () => undefined));
    event.respondWith(work);
    return;
  }
  const network = fetch(event.request).then(async (res) => {
    // Round11 (audit #24 bug 1, HIGH): the Safari redirect bug on
    // the NETWORK path. A navigation to a .html/trailing-slash
    // URL is 307-redirected by Cloudflare; fetch follows it and
    // the response carries redirected=true, which WebKit refuses
    // for a navigation. Hand back a real redirect to the final
    // same-origin URL instead (lands on the canonical URL), and
    // never runtime-cache the redirected response under the
    // requested key (that perpetuated the poisoned .html entry).
    if (isNav && res.redirected) {
      const finalUrl = new URL(res.url);
      // Audit100: ANY https final URL (incl. cross-origin, e.g. a
      // future www -> apex 301) gets a real redirect — returning
      // the redirected response itself is what WebKit refuses.
      if (finalUrl.protocol === 'https:' && finalUrl.href !== reqUrl.href) {
        return Response.redirect(finalUrl.href, 302);
      }
      // Same-URL redirect loop: hand back a clean rebuilt response
      // (redirected flag dropped), never the refused original, and
      // never runtime-cache it.
      try {
        const headers = new Headers(res.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');
        return new Response(await res.clone().arrayBuffer(), {
          status: res.status, statusText: res.statusText, headers,
        });
      } catch (e) { return res; }
    }
    // Queue the runtime-cache write in the background (validated
    // there, under waitUntil); the response below is not delayed
    // by cache.put or the trim scan.
    queueRuntimeCache(res);
    // An HTTP 404/5xx is a failed deploy/origin, not content: serve
    // the cached copy when there is one instead of the error page
    // (network-first previously returned the error as-is, so a
    // broken deploy blanked the game despite a complete precache).
    // For an unknown navigation the fallback is the branded 404
    // (same body Cloudflare's 404-page handling serves). No
    // cached copy -> the original error response, unchanged.
    if (res.status === 404 || (res.status >= 500 && !(isNav && !isShellNav))) {
      const cached = await fallback().catch(() => undefined);
      if (cached) return cached;
    }
    return res;
  });
  // Network-first (shells/unversioned assets; versioned css/js
  // returned cache-first above), but a hanging connection must
  // not blank-hang the cold start: after 2.5s fall back to the
  // precached page/asset. Unknown navigations never time out
  // into the 404: a slow panel or deep link must get its real
  // network answer, however late.
  const timeout = new Promise((resolve) => setTimeout(
    () => resolve(isNav && !isShellNav ? undefined : fallback()), 2500));
  // Keep the worker alive for the post-timeout network leg and
  // its background runtime-cache write (backgroundWork is queued
  // before network settles) after the 2.5s cached response has
  // already been handed to the page (a67).
  event.waitUntil(network.then(() => backgroundWork).then(() => undefined, () => undefined));
  event.respondWith(Promise.race([network, timeout]).then((res) => res || network).catch(fallback));
});
