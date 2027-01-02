// sullam verifier Worker — Phase 1.
// Answers/aliases/facts/validPool never leave the server in the verified
// path: clients get title/category/lang/total and submit guesses here.
// Round state lives in a Durable Object per round (strongly consistent
// attempts/score); daily claims in a DO per window+uid.
//
// Deploy notes, secrets and cutover: worker/README.md + docs/SERVER_VERIFIER.md
import {
  MODES, SPEED_SKIP_CAP, applyGuess, applyHint, advanceSpeedQuestion,
  baghdadDailyWindow, boardNameFromProfile, canonicalNameKey, claimDecision, createRoundState,
  alreadyApplied, alreadyAppliedStatsMeta, finishedRoundRetentionUntil,
  nextGoldenRow, nextPeriodRow, nextStats,
  baghdadDateKey, dailyWindowEndAt, PERIOD_COUNTED_GAMES_CAP, recordDayWeek, todayDailyTitles, withAppliedMarker,
  MAX_BODY_BYTES, RESULT_TOKEN_TTL_MS, parseJsonBody, pickSpeedQuestion, publicQuestion, recordPlan, resultPayload,
  canReveal, revealItems, roundNotFound, roundView, selectStartQuestion, signResult,
  signingSecretConfigured, speedFinishAllowed, speedTotals, verifyResult,
  rateLimitDecision, suggestionCategoryKnown, suggestionExistingDecision, usernameExistingDecision,
  usernameOwnedDecision, validateSuggestion, validateUsernameClaim,
} from './core.js';
import * as coreModule from './core.js';
// v178 partial-publish guard: v175 index.js reached live before
// core.js, so these three named imports were undefined there and
// every Solo start died as "questions unavailable from the
// server". Prefer core's exports; fall back to identical local
// copies so a partial upload can never take Solo down again.
// Publish core.js + auth.js WITH index.js regardless (see
// docs/REMAINING-v2.0.md publish manifest).
const SOLO_SEEN_MAX = coreModule.SOLO_SEEN_MAX || 100;
const soloAbandonDecision = coreModule.soloAbandonDecision || ((abandons, now = Date.now()) => {
  const kept = (Array.isArray(abandons) ? abandons : [])
    .map(Number).filter((t) => Number.isFinite(t)
      && now - t < 3600_000 && t <= now + 60_000)
    .sort((a, b) => a - b);
  if (kept.length >= 15) {
    return { ok: false, abandons: kept,
      retryAfterMs: Math.max(1000, kept[0] + 3600_000 - now) };
  }
  return { ok: true, abandons: kept, retryAfterMs: 0 };
});
const mergeExcludeIds = coreModule.mergeExcludeIds || ((clientIds, serverIds) => {
  const clean = (list) => (Array.isArray(list) ? list : [])
    .map(String).filter((id) => id && id.length <= 80);
  const out = [];
  const seenAt = new Map();
  for (const id of [...clean(clientIds), ...clean(serverIds)]) {
    if (seenAt.has(id)) out[seenAt.get(id)] = '';
    seenAt.set(id, out.length);
    out.push(id);
  }
  return out.filter(Boolean).slice(-SOLO_SEEN_MAX);
});
import { bankMissingForMode, bankMissingQuestions, getBankHealth, getDbAuthToken, invalidateDbAuthToken, loadBank } from './bank.js';
import { verifyFirebaseToken } from './auth.js';

const ALLOWED_ORIGINS = new Set([
  'https://sullam.xyz',
  'https://www.sullam.xyz',
  'https://sullam.mhamadfaruq28.workers.dev',
  'https://feature-multiplayer-gmail-sullam.mhamadfaruq28.workers.dev',
]);
// Any branch preview of this same Worker: <branch>-sullam.mhamadfaruq28.workers.dev
const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+-sullam\.mhamadfaruq28\.workers\.dev$/;

function isAllowedOrigin(origin) {
  return ALLOWED_ORIGINS.has(origin) || PREVIEW_ORIGIN.test(origin);
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = isAllowedOrigin(origin);
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': origin } : {}),
    // Vary unconditionally: a cached disallowed-origin response
    // must never be served to an allowed origin (or vice versa).
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Expose-Headers': 'Retry-After',
    'Access-Control-Max-Age': '86400',
  };
}

// API responses are never documents: nosniff + a sandbox CSP +
// no-referrer on every JSON/OPTIONS response (round11).
const API_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...API_SECURITY_HEADERS,
      // Retry-After only where waiting helps: too_fast (200ms)
      // and guess_cap (never clears) must not claim 60s.
      ...(status === 429 && body && body.error === 'rate_limited'
        ? { 'Retry-After': String(Math.max(1, Math.ceil((Number(body.retryAfterMs) || 60_000) / 1000))) } : {}),
      ...corsHeaders(request),
    },
  });
}

// Best-effort per-isolate rate limit: a coarse shield that runs
// BEFORE auth/body work so a flood cannot force token verification
// / RTDB reads at full rate. It is NOT authoritative — buckets
// multiply across isolates and LRU-evict — so every limit that
// bounds an ACCOUNT (start/record/titles per uid, suggest/username
// per uid+IP) is enforced again in a Durable Object
// (identityRateAdmission / rateAdmitPair below), and per-round
// limits live in the round DO. IP-keyed shields stay per-isolate
// deliberately: making e.g. start-per-IP authoritative at the same
// number would 429 legitimate carrier-NAT users who today spread
// across isolates, and a DO-per-IP on the global/guess path would
// let an IP-rotating flood instantiate unbounded DOs. IPv6 keys
// are normalised to the /64 (normalizeIpKey) so rotating the low
// 64 bits does not mint a fresh bucket per request.
//
// Only ADMITTED hits are recorded: a rejected hit must not consume
// quota, or sustained retries behind a shared carrier-NAT IP keep
// the bucket permanently full and admitted throughput near zero
// instead of recovering at the limit rate. The bucket therefore
// holds at most `limit` timestamps (the admitted hits in-window).
// IP-keyed and identity-keyed buckets live in separate maps so an
// unauthenticated IP flood cannot LRU-evict identity limiters
// (and vice versa).
const buckets = new Map(); // IP-keyed: key -> {hits: number[], windowMs, lastAt}
const idBuckets = new Map(); // identity-keyed, same shape
const RATE_BUCKETS_MAX = 5000;
const RATE_PRUNE_INTERVAL_MS = 10_000;
let lastRatePruneAt = -Infinity;
const ID_BUCKET_PREFIXES = ['start-id:', 'action-id:', 'record:', 'titles-id:', 'suggest-id:', 'username-id:'];
function rateBucketExpired(b, now) {
  const lastAt = b.lastAt != null ? b.lastAt : b.hits[b.hits.length - 1];
  return lastAt == null || now - lastAt >= b.windowMs;
}
function rateLimited(key, limit, windowMs, now) {
  const map = ID_BUCKET_PREFIXES.some((pre) => key.startsWith(pre)) ? idBuckets : buckets;
  const lim = Math.max(0, Math.floor(limit) || 0);
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { hits: [], windowMs, lastAt: now };
    map.set(key, bucket);
  } else {
    map.delete(key); // refresh LRU position
    map.set(key, bucket);
    bucket.windowMs = windowMs;
    // Drop expired hits (at most `limit` kept, oldest first). A
    // bucket seeded with more (older code / tests) is trimmed to
    // the newest in-window entries.
    bucket.hits = bucket.hits.filter((t) => now - t < windowMs).slice(-Math.max(lim, 1));
  }
  const limited = bucket.hits.length >= lim;
  if (!limited) {
    bucket.hits.push(now);
    bucket.lastAt = now;
  }
  if (map.size > RATE_BUCKETS_MAX) {
    // Bound memory without scanning every bucket on every call:
    // the full expired-bucket prune runs at most once per
    // RATE_PRUNE_INTERVAL_MS, or sooner when the LRU bucket is
    // already expired. Between prunes, LRU eviction within this
    // map alone holds the cap. Never clear-all: that reset every
    // active limiter at once.
    const oldest = map.values().next().value;
    if (now - lastRatePruneAt >= RATE_PRUNE_INTERVAL_MS
      || (oldest && rateBucketExpired(oldest, now))) {
      lastRatePruneAt = now;
      for (const [k, b] of map) {
        if (k !== key && rateBucketExpired(b, now)) map.delete(k);
      }
    }
    while (map.size > RATE_BUCKETS_MAX) {
      const lru = map.keys().next().value;
      if (lru === key) break;
      map.delete(lru);
    }
  }
  return limited;
}
// v182 visit-source counter: ?src=<tag> on shared links (e.g.
// Facebook groups) so Ayad can see how many entered from each.
// Tag only — no IP, uid, or any PII is stored with the count.
export function validateVisitSrc(raw) {
  const src = String(raw || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(src) ? src : '';
}

export { rateLimited };
export const _rateBucketsForTests = buckets;
export const _idRateBucketsForTests = idBuckets;

// Rate-limit / IP-hash key for a client IP. IPv6 addresses are
// truncated to their /64 prefix: a single subscriber is typically
// delegated a whole /64 and can rotate the interface identifier
// per request, which used to defeat every IP-keyed bucket (and
// the suggest/username IP-hash DO buckets). IPv4, 'unknown' and
// anything unparseable pass through unchanged (CF-Connecting-IP is
// set by Cloudflare, not the client, so shape is trustworthy).
export function normalizeIpKey(ip) {
  const raw = String(ip || 'unknown').trim().toLowerCase();
  if (!raw.includes(':')) return raw || 'unknown';
  const addr = raw.split('%')[0]; // strip zone id if present
  // IPv4-mapped/embedded tail (::ffff:1.2.3.4): key on the IPv4.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (v4 && (addr.startsWith('::ffff:') || addr.startsWith('0:0:0:0:0:ffff:'))) {
    return v4[1];
  }
  let head = addr;
  let tail = '';
  if (addr.includes('::')) {
    [head, tail] = addr.split('::');
  }
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const tailParts = tail ? tail.split(':').filter(Boolean) : [];
  // Embedded IPv4 in the tail counts as two hextets.
  const tailCount = tailParts.reduce(
    (n, p) => n + (p.includes('.') ? 2 : 1), 0);
  const missing = Math.max(0, 8 - headParts.length - tailCount);
  const parts = [...headParts, ...Array(missing).fill('0'), ...tailParts]
    .slice(0, 8);
  if (parts.length < 4 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) {
    return raw;
  }
  const norm = parts.slice(0, 4).map((p) => parseInt(p, 16).toString(16));
  return `${norm.join(':')}::/64`;
}
function clientIpKey(request) {
  return normalizeIpKey(request.headers.get('CF-Connecting-IP') || 'unknown');
}

async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomRoundId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) throw Object.assign(new Error('body_too_large'), { http: 413 });
  // Stream with a hard byte cap: Content-Length is absent on chunked
  // bodies, so request.text() alone let an oversized chunked body be
  // fully buffered before parseJsonBody's length check ran.
  if (!request.body || typeof request.body.getReader !== 'function') {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      throw Object.assign(new Error('body_too_large'), { http: 413 });
    }
    return parseJsonBody(text);
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error('body_too_large'), { http: 413 });
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return parseJsonBody(new TextDecoder().decode(bytes)); // 8KB cap + strict JSON
}

// v136 record meta (display name + stats found totals) stored in the
// record DO so an already-recorded replay returns the same
// name/prevFound/newFound as the first success (avatar unlocks, board
// name) instead of blanks. Sanitised: internal callers only, but never
// trust the shape blindly.
export function cleanRecordMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const num = (v) => Math.max(0, Math.min(1000000, Math.round(Number(v) || 0)));
  return {
    name: String(meta.name || '').slice(0, 40).replace(/[\uD800-\uDBFF]$/, ''),
    prevFound: num(meta.prevFound),
    newFound: num(meta.newFound),
    // v137 server streak rides the meta so a resume (stats already
    // written) still boards/returns the computed streak. Round11:
    // an unknown streak stays ABSENT, never placeholder 0 — the
    // client adopts a numeric streak as a real reset.
    ...(meta.streak != null && Number.isFinite(Number(meta.streak))
      ? { streak: Math.min(3650, num(meta.streak)) } : {}),
    dailyBestStreak: Math.min(3650, num(meta.dailyBestStreak)),
    dailyFreezes: Math.min(3, num(meta.dailyFreezes)),
    xp: num(meta.xp),
    lastDailyDate: /^\d{4}-\d{2}-\d{2}$/.test(String(meta.lastDailyDate || '')) ? String(meta.lastDailyDate) : '',
  };
}

// Bounded ban cache: 60s TTL for a positive ban, only 5s for a
// negative (round11: a fresh ban must bite on start/record within
// seconds, not after a minute of cached "not banned") + LRU cap,
// so a flood of distinct uids cannot grow the isolate's memory
// without bound.
const banCache = new Map();
const BAN_CACHE_MAX = 5000;
const BAN_CACHE_TTL_MS = 60_000;
const BAN_CACHE_NEGATIVE_TTL_MS = 5_000;
export { BAN_CACHE_NEGATIVE_TTL_MS, BAN_CACHE_TTL_MS };
function banCacheGet(uid, now = Date.now()) {
  const entry = banCache.get(uid);
  if (!entry) return null;
  const ttl = entry.banned ? BAN_CACHE_TTL_MS : BAN_CACHE_NEGATIVE_TTL_MS;
  if (now - entry.at >= ttl) { banCache.delete(uid); return null; }
  banCache.delete(uid); // refresh LRU position
  banCache.set(uid, entry);
  return entry;
}
// Stale entry regardless of TTL (guess-path fallback, below).
function banCacheGetStale(uid) { return banCache.get(uid) || null; }
function banCacheSet(uid, banned, now = Date.now(), verdictAt = now) {
  // Out-of-order checks: a slow check that STARTED before a
  // fresher verdict landed must not overwrite it (a stale
  // pre-ban negative replacing a fresh positive, or vice versa).
  const existing = banCache.get(uid);
  if (existing && (existing.verdictAt || existing.at) > verdictAt) return;
  banCache.delete(uid);
  banCache.set(uid, { at: now, banned, verdictAt });
  if (banCache.size > BAN_CACHE_MAX) {
    for (const [k, v] of banCache) {
      if (now - v.at >= (v.banned ? BAN_CACHE_TTL_MS : BAN_CACHE_NEGATIVE_TTL_MS)) banCache.delete(k);
    }
    for (const k of banCache.keys()) {
      if (banCache.size <= BAN_CACHE_MAX) break;
      if (k !== uid) banCache.delete(k);
    }
  }
}
export { banCacheGet, banCacheGetStale, banCacheSet };
export const _banCacheForTests = banCache;
const banCheckInFlight = new Map(); // `${banMode}:${uid}` -> Promise<boolean banned>
// Account-status cache (disabled/deleted check below): uid ->
// {at, ok}. Brief TTL; a disabled account stops within a minute.
const accountStatusCache = new Map();
const accountStatusInFlight = new Map();
// Round11: an RTDB 401/403 clears the cached verifier token and
// re-signs-in ONCE, retrying the request with the fresh token —
// a revoked/expired token must not fail every ban check / record
// write until the 50-minute token cache aged out. No retry when
// re-sign-in yields the same credential (DB-secret fallback).
let lastDbResignAt = 0;
let dbResignInFlight = null;
async function dbFetch(env, dbAuth, makeFetch) {
  const res = await makeFetch(dbAuth);
  if (res.status !== 401 && res.status !== 403) return res;
  // Permission-denied is a rules verdict, not an expired token
  // (rounds12-20): a fresh token gets the same verdict, so
  // re-signing-in only amplifies Identity Toolkit calls — every
  // ban check/record while rules are unpublished used to sign in
  // again. Peek at a clone; the original body stays readable.
  try {
    const peek = res.clone ? await res.clone().json().catch(() => null) : null;
    if (peek && /permission denied/i.test(String(peek.error || ''))) return res;
  } catch { /* unreadable body: fall through to one re-sign-in */ }
  // One shared in-flight re-sign-in: concurrent requests with the
  // same revoked token all retry with the fresh token instead of
  // only the first succeeding. The throttle is by TIME, not token
  // value: persistently rejected fresh tokens must not cause a
  // sign-in per request.
  if (!dbResignInFlight) {
    const nowMs = Date.now();
    if (nowMs - lastDbResignAt < 60_000) return res;
    lastDbResignAt = nowMs;
    dbResignInFlight = (async () => {
      invalidateDbAuthToken(dbAuth);
      return getDbAuthToken(env).catch(() => '');
    })();
    dbResignInFlight.finally(() => { dbResignInFlight = null; }).catch(() => {});
  }
  const fresh = await dbResignInFlight.catch(() => '');
  if (!fresh || fresh === dbAuth) return res;
  return makeFetch(fresh);
}
export function _resetDbResignForTests() { lastDbResignAt = 0; dbResignInFlight = null; }
export { dbFetch as _dbFetchForTests };
// The verifier token must only ever travel to Firebase RTDB: a
// stray dashboard var must not redirect it to another host.
export function validDbUrl(env) {
  const url = String((env && env.FIREBASE_DB_URL) || '').replace(/\/$/, '');
  return /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.firebasedatabase\.app$/.test(url)
    || /^https:\/\/[a-z0-9-]+\.firebaseio\.com$/.test(url) ? url : '';
}
async function dbGet(env, path, dbAuth, timeoutMs = 8000) {
  // RTDB REST: Firebase ID tokens go in ?auth= (Authorization: Bearer is
  // for Google OAuth2 access tokens and is rejected for ID tokens, which
  // fail-closed the daily ban check in v79).
  const res = await dbFetch(env, dbAuth, (auth) => fetch(
    `${validDbUrl(env)}/${path}.json?auth=${encodeURIComponent(auth)}`,
    { signal: AbortSignal.timeout(timeoutMs) },
  ));
  if (!res.ok) throw Object.assign(new Error('db_check_failed'), { http: 503 });
  return res.json();
}
// RTDB REST conditional write (ETag): read-modify-write without clobbering
// a concurrent increment. Returns {value, etag}; put returns false on 412.
async function dbGetETag(env, path, dbAuth) {
  const res = await dbFetch(env, dbAuth, (auth) => fetch(
    `${validDbUrl(env)}/${path}.json?auth=${encodeURIComponent(auth)}`,
    { headers: { 'X-Firebase-ETag': 'true' }, signal: AbortSignal.timeout(8000) },
  ));
  if (!res.ok) throw Object.assign(new Error('db_read_failed'), { http: 503 });
  return { value: await res.json(), etag: res.headers.get('ETag') || '' };
}
async function dbPutIfMatch(env, path, dbAuth, value, etag) {
  // Missing ETag = conflict, never an unconditional PUT
  // (rounds12-20): without if-match a concurrent increment
  // between read and write is silently clobbered. Returning
  // false makes dbTransact re-read (and fail closed 503 after
  // its retries if ETags never arrive).
  if (!etag) return false;
  const res = await dbFetch(env, dbAuth, (auth) => fetch(
    `${validDbUrl(env)}/${path}.json?auth=${encodeURIComponent(auth)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'if-match': etag },
      body: JSON.stringify(value), signal: AbortSignal.timeout(8000),
    },
  ));
  if (res.status === 412) return false;
  if (!res.ok) {
    // Keep the RTDB status/error on the thrown error so callers can
    // tell a rules permission denial (401/403 "Permission denied",
    // e.g. $other:false rejecting appliedJti(s) under older live
    // rules) from an expired token, a 5xx, or anything else.
    let dbError = '';
    try { dbError = String(((await res.json()) || {}).error || ''); } catch { /* bodyless error */ }
    const permissionDenied = [400, 401, 403].includes(res.status)
      && /permission denied/i.test(dbError);
    throw Object.assign(new Error('db_write_failed'), {
      http: 503, dbStatus: res.status, dbError, permissionDenied,
    });
  }
  return true;
}
// One recorded node: transform(prev) -> next value (or null to skip write).
async function dbTransact(env, path, dbAuth, transform) {
  for (let attempt = 0; attempt < 6; attempt++) { // v139 more ETag retries under contention
    const { value, etag } = await dbGetETag(env, path, dbAuth);
    const next = transform(value);
    if (next === null) return value;
    if (await dbPutIfMatch(env, path, dbAuth, next, etag)) return next;
  }
  throw Object.assign(new Error('db_write_conflict'), { http: 503 });
}

// Recording write with applied-jti markers: transform(prev, jti)
// returns the next value (appliedJti + bounded appliedJtis list
// included) or null to skip. The marker is the ONLY idempotency
// stamp on the node, so there is deliberately NO marker-less
// fallback: if live RTDB rules still deny those fields
// ($other:false until the rules draft is published), a marker-less
// write that landed with its response lost (or whose step-ledger
// write then failed) would be indistinguishable from a write that
// never landed, and the record retry would apply the step again
// (score inflation). A DO-ledger fingerprint of the expected
// post-write value would only narrow that window, not close it:
// any intervening record for the same player changes the node, the
// fingerprint no longer matches, and the retry double-applies.
// Fail closed instead: the step stays unrecorded, handleRecord
// answers 503 record_marker_denied with the steps already done,
// and the client's pending-record retry re-runs the step WITH the
// marker once the rules are published (the record ledger/token
// re-mint window outlives the cutover). Publish the rules draft
// before/with this Worker or recording queues until it lands.
// Every other failure (timeout, ETag-conflict exhaustion, expired
// token, 5xx) likewise propagates: the retry re-runs with the
// marker, whose alreadyApplied check makes a landed write a no-op.
export async function dbTransactMarked(env, path, dbAuth, jti, transform) {
  try {
    return await dbTransact(env, path, dbAuth, (prev) => (
      alreadyApplied(prev, jti) ? null : transform(prev, jti)
    ));
  } catch (e) {
    if (!e || e.permissionDenied !== true) throw e;
    // Rules permission denial on the marked write: surface it as a
    // clear, retryable 503 instead of writing without the marker.
    // (The same denial covers a verifier write grant that is not
    // published yet; either way the fix is publishing the rules,
    // and no unmarked value is ever written.)
    throw Object.assign(new Error('record_marker_denied'), {
      http: 503, dbStatus: e.dbStatus, dbError: e.dbError,
      permissionDenied: true, markerDenied: true,
    });
  }
}

// Ban check modes (rounds12-20):
// - strict (start/finish/record/titles): fail closed, fresh read
//   when the cache entry aged out.
// - stale (guess/hint/next/view on an already-started round): the
//   round began under a strict check, so a slow/down RTDB must not
//   stall or kill guesses. The check races a short timeout; on
//   timeout/failure the stale cache entry decides (a stale
//   positive still blocks), and with no entry the guess proceeds
//   uncached — finish/record re-check strictly before any token
//   or board write, so nothing recordable escapes a fresh ban.
async function authenticate(request, env, opts = {}) {
  const { requireBanCheck = false, banMode = 'strict' } = typeof opts === 'object' && opts !== null
    ? opts : { requireBanCheck: Boolean(opts) };
  const header = request.headers.get('Authorization') || '';
  if (!header) return null;
  // A present-but-malformed Authorization header (lowercase
  // scheme is fine; garbage is not) is a 401, never a silent
  // downgrade to tokenless guest.
  const bearer = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  if (!bearer) throw Object.assign(new Error('invalid_token'), { http: 401 });
  const token = bearer[1];
  // A JWKS outage is a retryable 503, not a 401 that locks every
  // signed-in player out while tokenless guests keep playing.
  const auth = await verifyFirebaseToken(token).catch((e) => {
    if (e && e.http === 503) throw e;
    return null;
  });
  if (!auth) throw Object.assign(new Error('invalid_token'), { http: 401 });
  if (!validDbUrl(env)) {
    if (requireBanCheck && banMode === 'strict') {
      throw Object.assign(new Error('ban_check_failed'), { http: 503 });
    }
    return auth;
  }
  // Disabled/deleted Firebase accounts keep a valid ID token
  // until expiry (~1h): signature checks alone let them play and
  // record (writers recreate stats/boards for a deleted uid).
  // On strict paths verify account status via Identity Toolkit
  // accounts:lookup with the presented token, cached 60s per uid
  // and single-flighted. Skipped only when no API key is bound
  // (lookup impossible); a definitive disabled/missing verdict
  // rejects, a lookup outage fails closed like the ban check.
  if (banMode === 'strict' && requireBanCheck && env.FIREBASE_API_KEY) {
    const statusKey = `${auth.uid}:${auth.authTime || 0}`;
    const cachedStatus = accountStatusCache.get(statusKey);
    if (!cachedStatus || Date.now() - cachedStatus.at >= 60_000) {
      let flight = accountStatusInFlight.get(statusKey);
      if (!flight) {
        flight = (async () => {
          const res = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken: token }),
              signal: AbortSignal.timeout(8000) });
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            const msg = String((data && data.error && data.error.message) || '');
            if (/USER_NOT_FOUND|INVALID_ID_TOKEN|TOKEN_EXPIRED/i.test(msg)) return false;
            throw Object.assign(new Error('auth_unavailable'), { http: 503 });
          }
          const user = data && Array.isArray(data.users) ? data.users[0] : null;
          if (!user || user.disabled === true
              || String(user.localId || '') !== auth.uid) return false;
          // Revocation: password reset / refresh-token revocation sets
          // validSince (tokens-valid-after, seconds); an ID token
          // authenticated before it must not keep working until expiry.
          const validSince = Number(user.validSince);
          // v178: only compare when authTime is actually known.
          // An older auth.js (partial publish) returns no authTime;
          // treating that as 0 rejected EVERY player who had ever
          // reset their password (validSince set) from titles and
          // all round starts, while guests kept playing.
          if (Number.isFinite(validSince) && validSince > 0
              && Number(auth.authTime) > 0
              && Number(auth.authTime) < validSince) return false;
          // Stale email_verified claim: a token minted while verified
          // must not keep registered rights after un-verification.
          if (auth.registered && user.emailVerified !== true) return false;
          return true;
        })();
        accountStatusInFlight.set(statusKey, flight);
        const clearStatus = () => {
          if (accountStatusInFlight.get(statusKey) === flight) {
            accountStatusInFlight.delete(statusKey);
          }
        };
        flight.then(clearStatus, clearStatus);
      }
      let statusOk;
      try { statusOk = await flight; }
      catch (e) {
        if (e && e.http === 503) throw e;
        throw Object.assign(new Error('auth_unavailable'), { http: 503 });
      }
      if (accountStatusCache.size > 5000) accountStatusCache.clear();
      accountStatusCache.set(statusKey, { at: Date.now(), ok: statusOk });
      if (!statusOk) throw Object.assign(new Error('invalid_token'), { http: 401 });
    } else if (!cachedStatus.ok) {
      throw Object.assign(new Error('invalid_token'), { http: 401 });
    }
  }
  const cachedBan = banCacheGet(auth.uid);
  if (cachedBan) {
    if (cachedBan.banned) throw Object.assign(new Error('banned'), { http: 403 });
    return auth;
  }
  const staleBan = banMode === 'stale' ? banCacheGetStale(auth.uid) : null;
  const checkStartedAt = Date.now();
  // Single-flight per uid: a concurrent burst on a cold isolate
  // (or after the 5s negative-cache expiry) used to launch two
  // RTDB reads per request (~480 reads at the IP cap). Concurrent
  // callers share one in-flight check; the entry clears on settle.
  const flightKey = `${banMode}:${auth.uid}`;
  let check = banCheckInFlight.get(flightKey);
  if (!check) {
    check = (async () => {
    const dbAuth = await getDbAuthToken(env).catch(() => '');
    if (!dbAuth) throw Object.assign(new Error('ban_check_failed'), { http: 503 });
    // bannedUids tombstone: survives admin deletion of the player
    // node, so deleting a banned player cannot unban them. Both
    // reads must succeed (fail-closed in strict mode).
    const timeoutMs = banMode === 'stale' ? 1200 : 8000;
    const [playerBanned, tombstone] = await Promise.all([
      dbGet(env, `players/${encodeURIComponent(auth.uid)}/banned`, dbAuth, timeoutMs),
      dbGet(env, `bannedUids/${encodeURIComponent(auth.uid)}`, dbAuth, timeoutMs),
    ]);
    const banned = playerBanned === true || tombstone === true;
    // Edge timestamp: cache age runs from when the verdict landed
    // at this isolate, not from request start.
    banCacheSet(auth.uid, banned, Date.now(), checkStartedAt);
    return banned;
    })();
    banCheckInFlight.set(flightKey, check);
    const clearFlight = () => {
      if (banCheckInFlight.get(flightKey) === check) banCheckInFlight.delete(flightKey);
    };
    check.then(clearFlight, clearFlight);
  }
  try {
    const banned = banMode === 'stale'
      ? await Promise.race([check, new Promise((_, reject) => {
        setTimeout(() => reject(Object.assign(new Error('ban_check_timeout'), { http: 503 })), 1500);
      })])
      : await check;
    if (banned) throw Object.assign(new Error('banned'), { http: 403 });
  } catch (e) {
    if (e && e.http === 403) throw e;
    if (banMode === 'stale') {
      if (staleBan && staleBan.banned) throw Object.assign(new Error('banned'), { http: 403 });
      return auth; // stale-negative or unknown: guess proceeds
    }
    if (requireBanCheck) throw Object.assign(new Error('ban_check_failed'), { http: 503 });
  }
  return auth;
}

// Fresh ban recheck immediately before a verifier WRITE
// (suggest/username create): authenticate()'s strict check can be
// seconds old by write time (variant/owned reads, rate admission,
// lease waits) and its negative cache lives 5s, so a ban landing
// mid-request used to let the write through. This bypasses the
// cache and fails closed: banned -> {http:403, code:'banned'},
// unreadable -> {http:503, code:'ban_check_failed'}; callers
// refund any rate admission and write nothing. The remaining
// race is the milliseconds between this read and the RTDB write
// itself — closing that needs the ban checked inside the RTDB
// rules validate (rules publish, not worker-local).
async function assertNotBannedFresh(env, dbAuth, uid) {
  let playerBanned;
  let tombstone;
  try {
    [playerBanned, tombstone] = await Promise.all([
      dbGet(env, `players/${encodeURIComponent(uid)}/banned`, dbAuth),
      dbGet(env, `bannedUids/${encodeURIComponent(uid)}`, dbAuth),
    ]);
  } catch {
    throw Object.assign(new Error('ban_check_failed'),
      { http: 503, code: 'ban_check_failed' });
  }
  if (playerBanned === true || tombstone === true) {
    banCacheSet(uid, true, Date.now());
    throw Object.assign(new Error('banned'), { http: 403, code: 'banned' });
  }
}
export { assertNotBannedFresh as _assertNotBannedFreshForTests };

// HMAC with the signing secret (domain-separated), not a bare
// SHA-256 of the IP: an unsalted IPv4 hash is dictionary-reversible
// and the key rides in result-token jtis / DO instance names.
async function ipHashFor(request, env, domain) {
  const ip = clientIpKey(request);
  if (env.RESULT_SIGNING_SECRET) {
    const key = await crypto.subtle.importKey('raw',
      new TextEncoder().encode(env.RESULT_SIGNING_SECRET),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key,
      new TextEncoder().encode(`${domain}:${ip}`));
    return [...new Uint8Array(sig)]
      .map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  }
  return (await sha256Hex(`${domain}:${ip}`)).slice(0, 32);
}

async function playerIdentity(request, env, opts = {}) {
  const auth = await authenticate(request, env, opts);
  if (auth) return { key: `uid:${auth.uid}`, uid: auth.uid, guest: auth.guest, registered: auth.registered };
  // Rotating the secret orphans in-flight tokenless-guest rounds only.
  const ipHash = await ipHashFor(request, env, 'guest-ip');
  return { key: `guest:${ipHash}`, uid: '', guest: true, registered: false };
}

function doStub(env, name) {
  return env.ROUNDS.get(env.ROUNDS.idFromName(name));
}

async function doCall(env, name, path, payload) {
  let res;
  try {
    res = await doStub(env, name).fetch(`https://round.internal${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // A thrown stub fetch must surface as the same retryable 503,
    // not a bare 500 that skips caller cleanup (speed claim, solo
    // active pointer) in handleStart.
    return { status: 503, body: { error: 'do_unavailable', retryable: true } };
  }
  // A non-JSON DO response (runtime error page, truncated body)
  // must not throw a bare SyntaxError up as a 500 'internal' or,
  // worse, be read as a verdict: surface a synthetic retryable
  // 503 every caller already handles.
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!body || typeof body !== 'object') {
    return { status: 503, body: { error: 'do_unavailable', retryable: true } };
  }
  return { status: res.status, body };
}

// Daily claim-finish with retry: a single lost DO call used to leave
// the claim unfinished, so the next start resumed a finished Daily
// instead of answering already_played. Finish still returns its
// token if every retry fails (record re-asserts, below), but the
// common transient failure now self-heals here.
async function claimFinishWithRetry(env, dailyWindowId, uid) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await doCall(env, `daily-claim:${dailyWindowId}:${uid}`,
      '/claim-finish', {}).catch(() => null);
    if (out && out.status === 200 && out.body && out.body.ok) return true;
    if (attempt < 2) await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
  }
  return false;
}

export class RoundDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  // v138: alarms only ever move later. One DO instance can hold several
  // ledgers with different lifetimes (result-jti:<jti> holds both the
  // single-use 'consumed' marker, expiring with the token, and the
  // recording ledger, which must outlive it by 7d for re-finish
  // re-mints). alarm() deleteAll()s everything, so a plain setAlarm in
  // /consume (from /api/result/verify) used to shorten the recording
  // ledger's alarm to token expiry and erase it — a later re-finish
  // re-minted the same jti and recorded (double-counted) again.
  async extendAlarm(at) {
    const existing = await this.state.storage.getAlarm();
    // No write when the alarm already covers the horizon:
    // view/hint-replay/re-finish churned DO storage on every call.
    if (!existing || at > existing) await this.state.storage.setAlarm(at);
  }

  async fetch(request) {
    // Bank load OUTSIDE the concurrency lock (rounds12-20): a cold
    // bank fetch (seconds) inside blockConcurrencyWhile stalled
    // every queued guess/hint/view behind it. Preload for the
    // bank-needing paths, then serialize only the mutation.
    const path = new URL(request.url).pathname;
    let preloadedBank = null;
    let bankError = false;
    if (path === '/init' || path === '/guess' || path === '/next') {
      try { preloadedBank = await loadBank(this.env, Date.now()); }
      catch { bankError = true; }
    }
    // Serialize per-round mutations: handlers await (signing) between
    // load and save, so concurrent guess/hint/finish could otherwise
    // overwrite each other and resurrect attempts/score.
    return this.state.blockConcurrencyWhile(
      () => this.handle(request, preloadedBank, bankError));
  }

  async handle(request, preloadedBank = null, bankError = false) {
    const url = new URL(request.url);
    const body = await request.json().catch(() => ({}));
    const now = Date.now();
    try {
      if (url.pathname === '/claim') return this.claim(body, now);
      if (url.pathname === '/claim-view') return this.claimView(body, now);
      if (url.pathname === '/claim-finish') return this.claimFinish(body, now);
      if (url.pathname === '/claim-void') return this.claimVoid(body, now);
      if (url.pathname === '/record-state') return this.recordState(body, now);
      if (url.pathname === '/speed-claim') return this.speedClaim(body, now);
      if (url.pathname === '/speed-clear') return this.speedClear(body, now);
      if (url.pathname === '/solo-claim') return this.soloClaim(body, now);
      if (url.pathname === '/solo-note') return this.soloNote(body, now);
      if (url.pathname === '/solo-clear') return this.soloClear(body, now);
      if (url.pathname === '/period-admit') return this.periodAdmit(body, now);
      if (url.pathname === '/record-begin') return this.recordBegin(body, now);
      if (url.pathname === '/record-step') return this.recordStep(body, now);
      if (url.pathname === '/record-heartbeat') return this.recordHeartbeat(body, now);
      if (url.pathname === '/record-end') return this.recordEnd(body, now);
      if (url.pathname === '/visit-hit') return this.visitHit(body, now);
      if (url.pathname === '/visit-counts') return this.visitCounts();
      if (url.pathname === '/rate-admit') return this.rateAdmit(body, now);
      if (url.pathname === '/rate-refund') return this.rateRefund(body, now);
      if (url.pathname === '/lease-acquire') return this.leaseAcquire(body, now);
      if (url.pathname === '/lease-release') return this.leaseRelease(body, now);
      if (url.pathname === '/init') return this.init(body, now, preloadedBank, bankError);
      const round = await this.state.storage.get('round');
      if (!round) return Response.json({ error: roundNotFound().error }, { status: 404 });
      if (url.pathname === '/meta') return Response.json({ mode: round.mode, joined: Boolean(round.players[body.playerKey]), finished: Boolean(round.finished), expiresAt: round.expiresAt });
      if (url.pathname === '/view') return this.view(round, body, now);
      if (url.pathname === '/guess') return this.guess(round, body, now, preloadedBank, bankError);
      if (url.pathname === '/hint') return this.hint(round, body, now);
      if (url.pathname === '/next') return this.next(round, body, now, preloadedBank, bankError);
      if (url.pathname === '/finish') return this.finish(round, body, now);
      return Response.json({ error: 'not_found' }, { status: 404 });
    } catch (e) {
      return Response.json({ error: 'internal' }, { status: 500 });
    }
  }

  // v182 visit-source counts, on the reserved instance
  // 'visit-counts:v1' of this same class/binding (no new DO
  // class or migration). NEVER set an alarm here: alarm()
  // deleteAll()s the instance, and these counts must persist.
  // Shape: { total: {src: n}, days: {'YYYY-MM-DD': {src: n}} }
  // (Baghdad day, last 90 days kept). Distinct tags capped so a
  // flood of invented tags cannot grow storage unboundedly.
  async visitHit(body, now) {
    const src = validateVisitSrc(body.src);
    if (!src) return Response.json({ ok: false, error: 'bad_src' }, { status: 400 });
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || ''))
      ? String(body.day) : baghdadDateKey(now);
    const counts = (await this.state.storage.get('visitCounts'))
      || { total: {}, days: {} };
    if (!(src in counts.total) && Object.keys(counts.total).length >= 200) {
      return Response.json({ ok: false, error: 'too_many_sources' }, { status: 429 });
    }
    counts.total[src] = (Number(counts.total[src]) || 0) + 1;
    if (!counts.days[day]) counts.days[day] = {};
    counts.days[day][src] = (Number(counts.days[day][src]) || 0) + 1;
    const dayKeys = Object.keys(counts.days).sort();
    while (dayKeys.length > 90) delete counts.days[dayKeys.shift()];
    await this.state.storage.put('visitCounts', counts);
    return Response.json({ ok: true });
  }

  async visitCounts() {
    const counts = (await this.state.storage.get('visitCounts'))
      || { total: {}, days: {} };
    return Response.json({ ok: true, total: counts.total, days: counts.days });
  }

  // Authoritative rate limiting for /api/suggest + /api/username/claim.
  // Instances of this same class/binding keyed rate:<kind>:uid:<uid> /
  // rate:<kind>:ip:<ipHash> — no new DO class, binding or migration to
  // deploy, and blockConcurrencyWhile serialises admit decisions so
  // concurrent requests cannot both slip under a cap. Only admitted
  // hits are stored; /rate-refund removes one admitted timestamp when
  // the paired bucket or the RTDB write rejects the request, so a
  // rejected/failed hit never consumes quota. Alarm deletes the
  // instance once every stored hit has aged out of its windows.
  async rateAdmit(body, now) {
    const rules = (Array.isArray(body.rules) ? body.rules : []).slice(0, 4)
      .map((r) => (r && r.baghdadDay
        ? { limit: Math.min(1000, Math.max(0, Math.floor(Number(r.limit) || 0))), baghdadDay: true }
        : { limit: Math.min(1000, Math.max(0, Math.floor(Number(r && r.limit) || 0))),
            windowMs: Math.min(7 * 24 * 3600 * 1000, Math.max(0, Math.floor(Number(r && r.windowMs) || 0))) }))
      .filter((r) => r.limit > 0 && (r.baghdadDay || r.windowMs > 0));
    if (!rules.length) return Response.json({ ok: false, error: 'bad_rules' }, { status: 400 });
    const hits = await this.state.storage.get('rateHits');
    const decision = rateLimitDecision(Array.isArray(hits) ? hits : [], rules, now);
    await this.state.storage.put('rateHits', decision.hits);
    const horizon = Math.max(...rules.map((r) => (r.baghdadDay
      ? baghdadDailyWindow(now).expiresAt - now : r.windowMs)));
    await this.extendAlarm(now + horizon + 60_000);
    return Response.json(decision.ok
      ? { ok: true, at: decision.at }
      : { ok: false, retryAfterMs: decision.retryAfterMs, violated: decision.violated || 'window' });
  }

  async rateRefund(body, now) {
    const at = Number(body.at);
    const hits = await this.state.storage.get('rateHits');
    if (Number.isFinite(at) && Array.isArray(hits)) {
      const idx = hits.indexOf(at);
      if (idx !== -1) {
        hits.splice(idx, 1); // one admitted hit only, never a blanket clear
        await this.state.storage.put('rateHits', hits);
      }
    }
    return Response.json({ ok: true });
  }

  // Short per-uid lease serialising username claims (owned-key count
  // check + claim write + owner-index sync must not interleave with a
  // second claim for the same uid). Expiry-bounded: a crashed holder
  // never deadlocks the uid.
  async leaseAcquire(body, now) {
    const existing = await this.state.storage.get('lease');
    if (existing && existing.id !== body.leaseId && Number(existing.until) > now) {
      return Response.json({ ok: false, busy: true });
    }
    // Re-verify (requireExisting): only extend a lease this caller
    // still continuously holds. An expired lease re-acquired here
    // would hide an interleaving claim that ran after expiry.
    if (body.requireExisting
        && (!existing || existing.id !== body.leaseId || Number(existing.until) <= now)) {
      return Response.json({ ok: false, busy: true, leaseLost: true });
    }
    const ttlMs = Math.min(60_000, Math.max(1000, Math.floor(Number(body.ttlMs) || 20_000)));
    await this.state.storage.put('lease', { id: String(body.leaseId || ''), until: now + ttlMs });
    await this.extendAlarm(now + ttlMs + 60_000);
    return Response.json({ ok: true });
  }

  async leaseRelease(body, now) {
    const existing = await this.state.storage.get('lease');
    if (existing && existing.id === body.leaseId) {
      await this.state.storage.delete('lease');
    }
    return Response.json({ ok: true });
  }

  async claim(body, now) {
    // Daily claim: one per window+uid. Repeat start resumes the same round.
    const existing = await this.state.storage.get('claim');
    const decision = claimDecision(existing, body.roundId);
    if (!decision.ok) return Response.json({ ...decision, finished: Boolean(existing && existing.finished) });
    const windowEnd = Number(body.windowExpiresAt) || now + 24 * 3600 * 1000;
    await this.state.storage.put('claim', { roundId: decision.roundId || body.roundId, uid: body.uid, at: now, windowExpiresAt: windowEnd, finished: Boolean(existing && existing.finished) });
    // Tombstone retained to the finished-round horizon (window
    // end + 7d), not windowEnd+2h: if every claim-finish call
    // failed transiently, the claim DO died 2h after midnight and
    // the 7-day recovery scan never surfaced the still-retained
    // finished round. claimVoid still deletes uninitialised
    // claims, and an unfinished claim past its window only feeds
    // the recovery scan (round gone -> skipped).
    await this.extendAlarm(Math.max(now + 60_000, windowEnd + 7 * 24 * 3600 * 1000));
    return Response.json({ ...decision, finished: Boolean(existing && existing.finished) });
  }

  async claimFinish(body, now) {
    const existing = await this.state.storage.get('claim');
    if (!existing) return Response.json({ ok: false });
    if (existing.finished && existing.finishedAt) {
      // Already finished: no storage write on re-finish/replay.
      // Still ensure the retention alarm (a first finish whose
      // extendAlarm failed after the put must self-heal here);
      // extendAlarm itself no-ops when already covered.
      const windowEnd0 = Number(existing.windowExpiresAt) || now;
      await this.extendAlarm(Math.max(now + 60_000,
        windowEnd0 + 48 * 3600 * 1000,
        existing.finishedAt + 7 * 24 * 3600 * 1000));
      return Response.json({ ok: true });
    }
    existing.finished = true;
    existing.finishedAt = Number(existing.finishedAt) || now; // monotonic: first finish wins
    await this.state.storage.put('claim', existing);
    const windowEnd = Number(existing.windowExpiresAt) || now;
    // Finished Daily: tombstone retained like the finished round
    // DO — max(windowEnd+48h, finishedAt+7d) — so late
    // re-finish/record recovery and already-played answers
    // survive as long as the round itself. Play still ends at
    // the window end (round expiresAt is unchanged).
    await this.extendAlarm(Math.max(now + 60_000,
      windowEnd + 48 * 3600 * 1000,
      existing.finishedAt + 7 * 24 * 3600 * 1000));
    return Response.json({ ok: true });
  }


  // Void a claim whose round never initialised (midnight crossed
  // during start): the day must not be consumed by a tombstone
  // with no round to recover. Only the exact roundId, unfinished.
  async claimVoid(body, now) {
    const existing = await this.state.storage.get('claim');
    if (!existing || existing.roundId !== body.roundId || existing.finished) {
      return Response.json({ ok: false });
    }
    await this.state.storage.delete('claim');
    return Response.json({ ok: true });
  }

  // Peek at a Daily claim without claiming (round11): start must
  // resume an existing claim even when the requested language
  // pool is empty, and must find yesterday's unfinished claim for
  // cross-midnight recovery — both before question selection.
  async claimView(body, now) {
    const existing = await this.state.storage.get('claim');
    if (!existing) return Response.json({ ok: false, claimed: false });
    return Response.json({
      ok: true, claimed: true, roundId: existing.roundId,
      finished: Boolean(existing.finished),
    });
  }

  // Peek at a record ledger without taking the lease.
  async recordState(body, now) {
    const rec = await this.state.storage.get('record');
    if (!rec) return Response.json({ exists: false, done: false, steps: [] });
    // An expanding ledger (board steps being added after a
    // stats-only record) is NOT done: reporting done hid the
    // incomplete boards from Daily recovery (already_played).
    return Response.json({ exists: true,
      done: Boolean(rec.done) && !rec.expanding,
      expanding: Boolean(rec.expanding), steps: rec.steps || [] });
  }

  // One active Golden run per identity (round11): parallel runs
  // were answer-harvesting + period-board farming. The claim
  // lives until the run's expiry; a second start resumes the
  // live run instead of minting a parallel one. Only used for
  // uid identities (tokenless IP guests share NAT addresses).
  async speedClaim(body, now) {
    const existing = await this.state.storage.get('speedActive');
    if (existing && existing.roundId !== body.roundId
        && Number(existing.expiresAt) > now) {
      return Response.json({ ok: false, roundId: existing.roundId, expiresAt: existing.expiresAt });
    }
    // Expired-claim takeover guard: if the previous run is still
    // unfinished inside its finish window (claim extension failed, or
    // the claim simply aged out), taking over would mint a parallel
    // recordable run. Hand the previous round back for resume and
    // re-extend its claim instead. Takeover ONLY on a definitive
    // verdict — prev round missing (404), finished, or ancient
    // (unfinished past expiresAt+60m). A 5xx/unreachable/malformed
    // prev view is unknown, not dead: fail closed with a retryable
    // speed_active and leave the existing claim untouched, instead
    // of minting a parallel run over a possibly-live one.
    if (existing && existing.roundId && existing.roundId !== body.roundId) {
      const retryable = () => Response.json({
        ok: false, error: 'speed_active', retryable: true,
        roundId: existing.roundId, expiresAt: existing.expiresAt,
      });
      if (!body.playerKey || !this.env || !this.env.ROUNDS) return retryable();
      const prev = await doCall(this.env, `round:${existing.roundId}`, '/view',
        { playerKey: body.playerKey }).catch(() => null);
      if (prev && prev.status === 200 && !prev.body.finished
          && Number(prev.body.expiresAt) > 0
          && now < Number(prev.body.expiresAt) + 60 * 60_000) {
        const expiresAt = Number(prev.body.expiresAt) + 15 * 60_000;
        await this.state.storage.put('speedActive', { roundId: existing.roundId, expiresAt });
        await this.extendAlarm(Math.max(now + 60_000, expiresAt + 60_000));
        return Response.json({ ok: false, roundId: existing.roundId, expiresAt, resumedPrev: true });
      }
      const definitiveTakeover = prev && (prev.status === 404
        || (prev.status === 200 && (prev.body.finished
          || (Number(prev.body.expiresAt) > 0
            && now >= Number(prev.body.expiresAt) + 60 * 60_000))));
      if (!definitiveTakeover) return retryable();
    }
    await this.state.storage.put('speedActive', {
      roundId: body.roundId, expiresAt: Number(body.expiresAt) || now + 60_000,
    });
    await this.extendAlarm(Math.max(now + 60_000, (Number(body.expiresAt) || now) + 60_000));
    return Response.json({ ok: true, roundId: body.roundId });
  }

  // Period counted-games counter (finish-time cap): one DO per
  // uid+period. Admit is idempotent per jti (a finish that
  // crashed after admitting but before saving its token retries
  // into the same verdict, never a second slot). Only the first
  // `cap` distinct finishes count; discarded/held results still
  // consumed their slot here.
  async periodAdmit(body, now) {
    const cap = Math.min(1000, Math.max(0, Math.floor(Number(body.cap) || 0)));
    const jti = String(body.jti || '').slice(0, 160);
    if (!cap || !jti) return Response.json({ ok: false, error: 'bad_period_admit' }, { status: 400 });
    const rec = (await this.state.storage.get('periodCount'))
      || { count: 0, verdicts: {} };
    if (Object.hasOwn(rec.verdicts, jti)) {
      return Response.json({ ok: true, counted: Boolean(rec.verdicts[jti]), count: rec.count });
    }
    rec.count += 1;
    const counted = rec.count <= cap;
    rec.verdicts[jti] = counted;
    // Bound stored verdicts (crash-retry dedupe only needs recent
    // finishes; the round's resultToken guards ordinary re-finish).
    const keys = Object.keys(rec.verdicts);
    if (keys.length > 500) {
      for (const k of keys.slice(0, keys.length - 500)) delete rec.verdicts[k];
    }
    await this.state.storage.put('periodCount', rec);
    await this.extendAlarm(Math.max(now + 60_000,
      (Number(body.expiresAt) || now) + 7 * 24 * 3600 * 1000));
    return Response.json({ ok: true, counted, count: rec.count });
  }

  async speedClear(body, now) {
    const existing = await this.state.storage.get('speedActive');
    if (existing && existing.roundId === body.roundId) {
      await this.state.storage.delete('speedActive');
    }
    return Response.json({ ok: true });
  }

  // Solo abandon/harvest bound (one DO per uid identity,
  // solo-active:<playerKey>): remembers the live solo round, the
  // rolling-hour abandon timestamps, and the last served solo
  // question ids. Starting while the previous solo round is live
  // and unfinished counts an abandon; past SOLO_ABANDON_CAP/hour
  // the claim refuses and handleStart resumes the live round
  // instead of minting a fresh attempts/guess-cap oracle.
  // Finished / played-out (done) / gone previous rounds never
  // count. An unreadable previous round fails closed retryable
  // (unknown is not dead — same rule as speedClaim takeover).
  async soloClaim(body, now) {
    const rec = (await this.state.storage.get('soloActive'))
      || { roundId: '', abandons: [], seen: [] };
    const seen = (Array.isArray(rec.seen) ? rec.seen : [])
      .map(String).filter((id) => id && id.length <= 80)
      .slice(-SOLO_SEEN_MAX);
    const decision = soloAbandonDecision(rec.abandons, now);
    const abandons = decision.abandons;
    if (rec.roundId && rec.roundId === body.roundId) {
      return Response.json({ ok: true, seen, abandons: abandons.length });
    }
    if (rec.roundId) {
      if (!body.playerKey || !this.env || !this.env.ROUNDS) {
        return Response.json({ ok: false, error: 'solo_active',
          retryable: true, roundId: rec.roundId, seen });
      }
      const prev = await doCall(this.env, `round:${rec.roundId}`, '/view',
        { playerKey: body.playerKey }).catch(() => null);
      if (prev && prev.status === 200 && !prev.body.finished
          && !prev.body.done
          && Number(prev.body.expiresAt) + 2 * 3600 * 1000 > now) {
        // Live unfinished solo round: this start abandons it.
        if (!decision.ok) {
          // Persist the pruned window so retryAfter stays honest;
          // the live round stays the active one (resume it).
          await this.state.storage.put('soloActive',
            { roundId: rec.roundId, abandons, seen });
          await this.extendAlarm(now + 24 * 3600 * 1000);
          return Response.json({ ok: false, error: 'solo_abandon_cap',
            roundId: rec.roundId, seen,
            retryAfterMs: decision.retryAfterMs });
        }
        abandons.push(now);
      } else if (!prev || (prev.status !== 404 && prev.status !== 200)
          || (prev.status === 404 && now - Number(rec.claimedAt || now) < 120000)) {
        // 404 within 2min of claim = winner claimed, init not landed
        // yet (parallel-start race), not a gone round.
        return Response.json({ ok: false, error: 'solo_active',
          retryable: true, roundId: rec.roundId, seen });
      }
      // 404 (gone), finished, played-out, or idle-expired past the
      // round DO retention: no abandon counted.
    }
    await this.state.storage.put('soloActive',
      { roundId: String(body.roundId || ''), abandons, seen, claimedAt: now });
    // Seen/abandon memory outlives a day of inactivity only via
    // fresh starts pushing the alarm; a week idle resets it (the
    // client's own seen list still applies then).
    await this.extendAlarm(now + 7 * 24 * 3600 * 1000);
    return Response.json({ ok: true, seen, abandons: abandons.length });
  }

  // Record a served solo question id (after successful init).
  // Appended even if a concurrent start already superseded this
  // round as active: the question WAS served to this uid, so it
  // belongs in the server-side exclusion memory either way.
  async soloNote(body, now) {
    const rec = (await this.state.storage.get('soloActive'))
      || { roundId: '', abandons: [], seen: [] };
    const qid = String(body.questionId || '');
    if (qid && qid.length <= 80) {
      const seen = (Array.isArray(rec.seen) ? rec.seen : [])
        .map(String).filter((id) => id && id !== qid);
      seen.push(qid);
      rec.seen = seen.slice(-SOLO_SEEN_MAX);
      await this.state.storage.put('soloActive', rec);
      await this.extendAlarm(now + 7 * 24 * 3600 * 1000);
    }
    return Response.json({ ok: true });
  }

  // Release the active pointer when a claimed start never
  // initialised (bank/signing/init failure). Seen/abandon memory
  // is kept: the abandon, if any, already happened by intent.
  async soloClear(body, now) {
    const rec = await this.state.storage.get('soloActive');
    if (rec && rec.roundId === body.roundId) {
      rec.roundId = '';
      await this.state.storage.put('soloActive', rec);
    }
    return Response.json({ ok: true });
  }

  // Server recording lease (v106): one recorder at a time per result
  // token; steps already written survive a failure so a retry resumes
  // instead of double-counting. Done = replay returns ok/already.
  // Steps/meta outlive the token by 7d (round9; was 48h) — an
  // expired token is re-minted on re-finish (same jti) for up to
  // finishedAt+7d (finished-round retention, all modes), and the
  // recorded-steps ledger must still be here then or the retry
  // would double-count. Ledger death (last token exp + 7d) is
  // always after the round DO death (finishedAt + 7d), so no
  // re-mint can ever land after the ledger is gone.
  recordAlarmAt(body, now) {
    return Math.max(now + 60_000, (Number(body.exp) || now + 3600_000) + 7 * 24 * 3600_000);
  }
  async recordBegin(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done) {
      // Expanded plan (round11): recorded stats-only while
      // unverified, verified since — the board steps in the new
      // plan were never written and `done` must not short-circuit
      // them. Grant a lease to write only the missing steps.
      const required = Array.isArray(body.requiredSteps) ? body.requiredSteps : [];
      const missing = required.filter((step) => !(rec.steps || []).includes(step));
      if (!missing.length && !rec.expanding) {
        return Response.json({ state: 'done', steps: rec.steps, meta: rec.meta || null });
      }
      // Expanding with no missing steps for THIS plan: another
      // recorder's expansion is in flight (or crashed mid-expand).
      // Busy while its lease lives; past expiry fall through and
      // take the expand lease so record-end clears `expanding`. 
      if (rec.leaseUntil > now && rec.leaseId) {
        return Response.json({ state: 'busy', steps: rec.steps, meta: rec.meta || null });
      }
      rec.leaseId = [...crypto.getRandomValues(new Uint8Array(12))]
        .map((b) => b.toString(16).padStart(2, '0')).join('');
      rec.leaseUntil = now + 90_000;
      rec.expanding = true;
      await this.state.storage.put('record', rec);
      await this.extendAlarm(this.recordAlarmAt(body, now));
      return Response.json({ state: 'expand', steps: rec.steps, meta: rec.meta || null, leaseId: rec.leaseId });
    }
    if (rec.leaseUntil > now) return Response.json({ state: 'busy', steps: rec.steps, meta: rec.meta || null });
    // v137 lease ownership: only the leaseId holder may step/end, so a
    // stalled recorder whose lease expired cannot clobber the new one.
    rec.leaseId = [...crypto.getRandomValues(new Uint8Array(12))]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    rec.leaseUntil = now + 90_000; // v139 longer lease (was 30s: slow RTDB writes could outlive it)
    await this.state.storage.put('record', rec);
    await this.extendAlarm(this.recordAlarmAt(body, now));
    return Response.json({ state: 'new', steps: rec.steps, meta: rec.meta || null, leaseId: rec.leaseId });
  }
  async recordStep(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done && !rec.expanding) return Response.json({ ok: true, already: true, steps: rec.steps }); // monotonic done
    if (!body.leaseId || body.leaseId !== rec.leaseId) {
      return Response.json({ ok: false, error: 'lease_lost' }, { status: 409 });
    }
    if (body.step && !rec.steps.includes(body.step)) rec.steps.push(String(body.step).slice(0, 20));
    const meta = cleanRecordMeta(body.meta); // v136 e.g. stats totals, survives partial failure
    if (meta) rec.meta = meta;
    rec.leaseUntil = now + 90_000; // v139 longer lease (was 30s: slow RTDB writes could outlive it)
    await this.state.storage.put('record', rec);
    return Response.json({ ok: true, steps: rec.steps });
  }
  // v139 lease heartbeat: the recorder extends its lease while RTDB
  // writers run, so a slow-but-alive recorder is never displaced.
  async recordHeartbeat(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done && !rec.expanding) return Response.json({ ok: true, already: true });
    if (!body.leaseId || body.leaseId !== rec.leaseId) {
      return Response.json({ ok: false, error: 'lease_lost' }, { status: 409 });
    }
    rec.leaseUntil = now + 90_000;
    await this.state.storage.put('record', rec);
    return Response.json({ ok: true, leaseUntil: rec.leaseUntil });
  }
  async recordEnd(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done && !rec.expanding) {
      // v137 monotonic: done never flips back to false, whoever asks.
      const meta = cleanRecordMeta(body.meta);
      if (meta && !rec.meta) { rec.meta = meta; await this.state.storage.put('record', rec); }
      return Response.json({ ok: true, already: true, steps: rec.steps });
    }
    // The skip path (plan.skip) ends without a begin/lease; allow it
    // only when no lease is held. Otherwise the holder must match.
    const leaseHeld = rec.leaseUntil > now && rec.leaseId;
    if (leaseHeld && body.leaseId !== rec.leaseId) {
      return Response.json({ ok: false, error: 'lease_lost' }, { status: 409 });
    }
    // Expanding (or any) done only when every required step is
    // present (rounds12-20): an expanding end that raced a failed
    // board step used to mark done and lose those boards forever.
    const required = Array.isArray(body.requiredSteps) ? body.requiredSteps : [];
    const allPresent = required.every((step) => (rec.steps || []).includes(step));
    rec.done = Boolean(body.done) && allPresent;
    rec.expanding = false;
    const meta = cleanRecordMeta(body.meta); // v136 store on success for already-replays
    if (meta) rec.meta = meta;
    rec.leaseUntil = 0;
    rec.leaseId = '';
    await this.state.storage.put('record', rec);
    await this.extendAlarm(this.recordAlarmAt(body, now));
    return Response.json({ ok: true, steps: rec.steps });
  }

  async init(body, now, preloadedBank = null, bankError = false) {
    const existing = await this.state.storage.get('round');
    if (existing) {
      // Round11 Daily concurrent-start race: both starts claim the
      // same roundId and race /init; the loser is the SAME player
      // and must resume the winner's round, not 409 round_exists.
      if (existing.players && existing.players[body.playerKey]) {
        return Response.json({ ...roundView(existing, body.playerKey), resumed: true });
      }
      return Response.json({ error: 'round_exists' }, { status: 409 });
    }
    let bank = preloadedBank;
    if (!bank) {
      if (bankError) return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
      try {
        bank = await loadBank(this.env, now);
      } catch {
        return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
      }
    }
    // Partial bank: daily-init/solo/speed init 503 retryable when
    // their pool failed to load (not question_not_found 404).
    if (bankMissingForMode(bank, body.mode)) {
      return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
    }
    const question = (body.mode === 'daily' ? bank.daily : bank.questions)
      .find((q) => q.id === body.questionId);
    // Cross-isolate bank-cache skew: the start isolate selected
    // from its 60s cache, this DO's fresher bank no longer has
    // the question (admin edit/delete). Retryable: a fresh start
    // re-selects from the current bank.
    if (!question) return Response.json({ error: 'question_not_found', retryable: true }, { status: 404 });
    // Bank changed between selection and init: never snapshot a
    // different language/category than the one selected.
    if (body.lang && question.lang && body.lang !== question.lang) {
      return Response.json({ error: 'question_mismatch', retryable: true }, { status: 409 });
    }
    if (body.mode === 'solo' && body.category && question.category !== body.category) {
      return Response.json({ error: 'question_mismatch', retryable: true }, { status: 409 });
    }
    // Round11: the round clock starts AFTER the bank load — a slow
    // load must not eat the Golden 60s, and a Daily whose window
    // ended during the load is refused (daily_window_expired)
    // instead of being born expired / playable into the next day.
    const initNow = Date.now();
    if (body.mode === 'daily'
        && initNow >= dailyWindowEndAt(body.dailyWindowId, body.dailyWindowExpiresAt, initNow)) {
      return Response.json(
        { error: 'daily_window_expired', dailyWindowId: body.dailyWindowId || '' },
        { status: 409 },
      );
    }
    const state = createRoundState({ ...body, question, now: initNow });
    await this.state.storage.put('round', state);
    // Unfinished solo/speed rounds: expiresAt+2h only. Unfinished
    // Daily: windowEnd+7d, matching the claim tombstone and the
    // 7-day recovery scan — deleting it at windowEnd+2h defeated
    // cross-midnight recovery of a played-but-unfinished Daily
    // (the claim survived, the round it pointed at did not).
    // Storage only: expiresAt stays the window end, so guesses/
    // hints after midnight stay round_expired, never playable.
    // Finishing extends the alarm to finishedAt+7d
    // (extendFinishedRoundAlarm).
    const keepUntil = state.mode === 'daily'
      ? Math.max(state.expiresAt, Number(state.dailyWindowExpiresAt) || 0)
        + 7 * 24 * 3600 * 1000
      : state.expiresAt + 2 * 3600 * 1000; // v139 covers the 60m Golden finish window + re-finish
    await this.extendAlarm(Math.max(initNow + 60_000, keepUntil));
    return Response.json(roundView(state, body.playerKey));
  }

  async save(round) { await this.state.storage.put('round', round); }

  // Solo activity extends the idle deadline (round11): solo
  // guesses/hints are exempt from expiresAt, but the DO alarm
  // deleted an actively-played round at start+4h. Activity now
  // pushes expiresAt/alarm out by the same 2h idle window; an
  // idle round still dies on schedule.
  async extendSoloAlarm(round, now) {
    // Hard cap startedAt+24h: activity (guess/hint/view) extends the
    // idle deadline, but a round kept alive by periodic /view polls
    // must not live forever.
    const cap = (Number(round.startedAt) || now) + 24 * 3600 * 1000;
    const target = Math.min(Math.max(round.expiresAt, now + 2 * 3600 * 1000), cap);
    // Conditional extension: /view polls and hint replays used to
    // save + setAlarm on EVERY call even with ~2h already left.
    // Only persist when the deadline actually moves meaningfully;
    // the alarm from init/last extension already covers the rest.
    if (target - round.expiresAt < 5 * 60_000) return;
    round.expiresAt = target;
    await this.save(round);
    await this.extendAlarm(Math.min(round.expiresAt + 2 * 3600 * 1000, cap + 2 * 3600 * 1000));
  }

  // Finished-round retention (all modes): keep the DO until
  // finishedAt+7d for re-finish/re-mint/record recovery.
  // Storage only — expiresAt never moves, so guesses after it
  // stay expired/finished, never playable again.
  async extendFinishedRoundAlarm(round, now) {
    const until = finishedRoundRetentionUntil(round, now);
    if (until) await this.extendAlarm(Math.max(now + 60_000, until));
  }

  async view(round, body, now = Date.now()) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    // /view is solo activity (refresh/resume): extend the idle
    // alarm like an accepted guess, or a resumed round died at
    // the original start+4h while the player was looking at it.
    if (round.mode === 'solo' && !round.finished) await this.extendSoloAlarm(round, now);
    return Response.json(roundView(round, body.playerKey));
  }

  async guess(round, body, now, preloadedBank = null, bankError = false) {
    const p = round.players[body.playerKey];
    if (!p) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (now - p.lastGuessAt < 200) return Response.json({ error: 'too_fast' }, { status: 429 });
    // Golden guess binding: when the client names its question, a
    // guess typed for a question another tab already skipped past
    // is stale, never judged on the unseen current question.
    const guessQid = String(body.questionId || body.fromQuestionId || '');
    // Speed guesses MUST name the question (like hints): a bare
    // guess could be judged on a question another tab advanced to.
    if ((round.mode === 'speed' && !guessQid)
        || (guessQid && guessQid !== round.questionId)) {
      return Response.json({ ...roundView(round, body.playerKey),
        error: 'stale_question', questionId: round.questionId }, { status: 409 });
    }
    // Stamp the throttle BEFORE validation: empty/oversized
    // guesses count toward the 200ms limit too.
    p.lastGuessAt = now;
    // v139 no cap pre-check here: applyGuess recognises repeats
    // before the cap, so a repeat at the cap still resyncs.
    let bank = preloadedBank;
    if (!bank) {
      if (bankError) { await this.save(round); return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 }); }
      try {
        bank = await loadBank(this.env, now);
      } catch {
        await this.save(round);
        return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
      }
    }
    // Round11 partial bank: solo/speed guesses against a bank whose
    // questions pool failed to load would judge real words against
    // an empty universe (free attempts / wrong deductions). 503
    // retryable instead; the round state is untouched. Daily keeps
    // serving on its own validPool (solo-only universe by design).
    if ((round.mode === 'solo' || round.mode === 'speed') && bankMissingQuestions(bank)) {
      await this.save(round);
      return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
    }
    const out = applyGuess(round, body.playerKey, body.guess, bank.universe, now);
    // Persist even on error: lastGuessAt mutations on cap/empty
    // paths used to evaporate, resetting the 200ms throttle.
    await this.save(round);
    // Alarm extends only on ACCEPTED activity: an error guess
    // (cap/empty/done) must not keep an idle round alive forever.
    if (!out.error && round.mode === 'solo' && !round.finished) {
      await this.extendSoloAlarm(round, now);
    }
    if (out.error) return Response.json(out, { status: out.http || 400 });
    // Fresh expiry + server clock ride every accepted guess
    // (rounds12-20): solo activity extends expiresAt server-side,
    // and the client's resume record must re-stamp savedAt/
    // expiresAt from this or it judged an actively-played round
    // stale from its start time.
    return Response.json({ ...out, roundId: round.roundId,
      expiresAt: round.expiresAt, serverNow: Date.now() });
  }

  async hint(round, body, now) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    const out = applyHint(round, body.playerKey, now, Math.random, String(body.questionId || ''), String(body.hintRequestId || ''),
      body.expectedHintsUsed == null ? null : Number(body.expectedHintsUsed)); // v137 idempotent replay
    if (out.error) return Response.json(out, { status: out.http || 400 });
    // Idempotent replay mutated nothing: no DO write.
    if (!out.replayed) await this.save(round);
    if (round.mode === 'solo' && !round.finished) await this.extendSoloAlarm(round, now);
    return Response.json({ ...out, roundId: round.roundId,
      expiresAt: round.expiresAt, serverNow: Date.now() });
  }

  async next(round, body, now, preloadedBank = null, bankError = false) {
    if (round.mode !== 'speed') return Response.json({ error: 'not_speed' }, { status: 400 });
    if (body.playerKey !== round.hostKey) return Response.json({ error: 'round_not_found' }, { status: 404 });
    const p = round.players[body.playerKey];
    // v137: no advancing a finished run (token already issued).
    if (round.finished || (p && p.resultToken)) return Response.json({ error: 'round_finished' }, { status: 409 });
    if (now >= round.expiresAt) return Response.json({ error: 'round_expired', expired: true }, { status: 409 });
    // v137: a skip must name the question being skipped — a bare skip
    // could burn whatever question the server had advanced to.
    if (body.skip === true && !body.fromQuestionId) {
      return Response.json({ error: 'from_question_required', questionId: round.questionId }, { status: 400 });
    }
    // Idempotent retry: asking to advance FROM a question the server
    // already advanced past (lost response) returns the current view
    // instead of question_not_done, which used to end the whole run.
    if (body.fromQuestionId && body.fromQuestionId !== round.questionId) {
      return Response.json({ ...roundView(round, body.playerKey), level: round.level, resynced: true });
    }
    const questionDone = body.skip === true || p.found.length >= round.question.items.length || p.attempts <= 0; // v126 Golden skip
    if (!questionDone) return Response.json({ ...roundView(round, body.playerKey), error: 'question_not_done', level: round.level }, { status: 409 });
    // v137 skip cap: at most SPEED_SKIP_CAP skips per run (only counts
    // when the question was not already done by play).
    const isSkip = body.skip === true && p.found.length < round.question.items.length && p.attempts > 0;
    // Burning all attempts with zero found to shop questions
    // counts against the same skip budget AND is capped by it:
    // past the cap the advance is refused (skip_cap), otherwise
    // 5 reusable wrong words shop ~40 questions per run. The dead
    // question state is finishable early (speedFinishAllowed).
    const exhaustedZero = !isSkip && p.attempts <= 0 && p.found.length === 0;
    if ((isSkip || exhaustedZero) && (Number(round.skipsUsed) || 0) >= SPEED_SKIP_CAP) {
      return Response.json({ ...roundView(round, body.playerKey), error: 'skip_cap', skipsUsed: round.skipsUsed, level: round.level }, { status: 409 });
    }
    let bank = preloadedBank;
    if (!bank) {
      if (bankError) return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
      try {
        bank = await loadBank(this.env, now);
      } catch {
        return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
      }
    }
    // Partial bank: Golden /next 503 retryable, not pool_empty
    // 409 (which ended the run client-side).
    if (bankMissingForMode(bank, 'speed')) {
      return Response.json({ error: 'bank_unavailable', retryable: true }, { status: 503 });
    }
    const pool = bank.questions.filter((q) => (q.lang || 'ar') === round.lang);
    const level = Math.min(2, Math.floor((round.correctItems + p.found.length) / 10));
    // Recently-seen exclusions apply to every Golden question,
    // not only the seed (round11).
    const nextQ = pickSpeedQuestion(pool, round.usedIds, level, round.lastQuestionId,
      Math.random, round.excludeIds || []);
    // pool_empty mutates nothing (no skip burned, no totals folded,
    // nothing saved): a retry once the pool loads folds exactly once.
    if (!nextQ) return Response.json({ error: 'pool_empty' }, { status: 409 });
    if (isSkip || exhaustedZero) round.skipsUsed = (Number(round.skipsUsed) || 0) + 1;
    const advanced = advanceSpeedQuestion(round, nextQ, { resetCombo: isSkip });
    if (!advanced) return Response.json({ error: 'pool_empty' }, { status: 409 });
    await this.save(round);
    return Response.json({ ...roundView(round, body.playerKey), level: round.level });
  }

  async finish(round, body, now) {
    // Identity binding: body.playerKey is server-derived in
    // handleRoundAction (uid:<auth uid> or guest:<ip hash>; any
    // client-supplied playerKey is overridden), and only that
    // round owner's player entry can finish/re-finish — anyone
    // else gets the uniform round_not_found.
    const p = round.players[body.playerKey];
    if (!p) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (!signingSecretConfigured(this.env.RESULT_SIGNING_SECRET)) {
      return Response.json({ error: 'signing_secret_missing' }, { status: 500 });
    }
    const expired = now >= round.expiresAt && round.mode === 'speed';
    // Golden early-finish gate (v118): no token / finished flag before
    // the run ends (expiry or guess cap) — see speedFinishAllowed.
    if (!speedFinishAllowed(round, body.playerKey, now)) {
      return Response.json({ error: 'round_not_expired', expiresAt: round.expiresAt }, { status: 409 });
    }
    if (round.mode === 'speed' && now > round.expiresAt + 60 * 60_000 && !p.resultToken) { // v139 finish window 10m -> 60m (tab asleep / network drop)
      return Response.json({ error: 'round_finished' }, { status: 409 });
    }
    const revealAllowed = body.reveal ? canReveal(round, body.playerKey, now) : false;
    // Early finisher: mark done + issue result with revealed:false instead
    // of 403 before done (which left them not-done and blocked everyone).
    if (p.resultToken) {
      // An expired result token is re-minted on re-finish (any
      // mode) with the SAME payload/jti (finishedAt preserved,
      // only iat/exp move) so a result finished days ago but
      // unrecorded can still record instead of dying as
      // bad_token. The record lease ledger (same jti, exp+7d)
      // still prevents double-counting.
      if (!p.resultPayload || Number(p.resultPayload.exp) <= now) {
        const base = p.resultPayload && typeof p.resultPayload === 'object'
          ? p.resultPayload
          : resultPayload(round, body.playerKey, Number(round.finishedAt) || now, revealAllowed);
        p.resultPayload = { ...base, iat: now, exp: now + RESULT_TOKEN_TTL_MS };
        p.resultToken = await signResult(p.resultPayload, this.env.RESULT_SIGNING_SECRET);
        await this.save(round);
      }
      // A token-bearing round is finished by definition; stamp
      // the flag/finishedAt if an older write left them unset so
      // the 7-day retention below actually applies (finishedAt
      // from the payload, never moved later by a re-finish).
      if (!round.finished) {
        round.finished = true;
        round.finishedAt = Number(p.resultPayload && p.resultPayload.finishedAt) || now;
        await this.save(round);
      }
      await this.extendFinishedRoundAlarm(round, now);
      if (round.mode === 'daily' && round.dailyWindowId && p.uid) {
        await claimFinishWithRetry(this.env, round.dailyWindowId, p.uid);
      }
      return Response.json({
        roundId: round.roundId, items: revealAllowed ? revealItems(round) : [],
        revealed: revealAllowed,
        // Round11: ladder resync ranks/items ride every finish.
        foundRanks: p.found.map((i) => round.question.items[i].rank),
        foundItems: p.found.map((i) => ({
          rank: round.question.items[i].rank, name: round.question.items[i].name,
          fact: round.question.items[i].fact || '',
        })),
        hintedRanks: (p.hinted || []).map((i) => round.question.items[i].rank),
        resultToken: p.resultToken, result: p.resultPayload,
        ...(round.mode === 'speed' ? speedTotals(round) : { score: p.score, found: p.found.length }),
      });
    }
    // Surrendered = finished early with attempts left and answers
    // unfound (solo/daily); exhausted/all-found is played-out.
    // Golden finishedAt is the run expiry when finished after it,
    // so a run ending before Baghdad midnight boards that day.
    const surrendered = round.mode !== 'speed'
      && p.attempts > 0 && p.found.length < round.question.items.length;
    const effectiveFinishedAt = round.mode === 'speed'
      ? Math.min(now, round.expiresAt) : now;
    // Period counted-games slots are consumed HERE, at finish,
    // in finish order — not at record. Withholding/discarding a
    // low result no longer refunds its slot (best-40 cherry-pick),
    // and every board-eligible (registered-at-start) finish
    // consumes a slot, INCLUDING zero-score surrenders: exempting
    // score 0 let a player surrender every imperfect solo round
    // for free and fill counted slots only with cherry-picked
    // near-perfect rounds. Legacy rounds (registered unknown)
    // keep the old record-time row cap: periodCounted stays null.
    let periodCounted = null;
    const finishScore = round.mode === 'speed'
      ? speedTotals(round).score : p.score;
    if (p.registered === true && p.uid
        && this.env && this.env.ROUNDS) {
      const { day, week } = recordDayWeek(
        { mode: round.mode, dailyWindowId: round.dailyWindowId,
          finishedAt: effectiveFinishedAt }, now);
      const jti = `${round.roundId}:${body.playerKey}`;
      const [dayOut, weekOut] = await Promise.all([
        doCall(this.env, `period-count:${p.uid}:d:${day}`, '/period-admit',
          { jti, cap: PERIOD_COUNTED_GAMES_CAP.daily,
            expiresAt: baghdadDailyWindow(effectiveFinishedAt).expiresAt })
          .catch(() => null),
        doCall(this.env, `period-count:${p.uid}:w:${week}`, '/period-admit',
          { jti, cap: PERIOD_COUNTED_GAMES_CAP.weekly,
            expiresAt: effectiveFinishedAt + 7 * 24 * 3600 * 1000 })
          .catch(() => null),
      ]);
      if (!dayOut || dayOut.status !== 200 || !weekOut || weekOut.status !== 200) {
        // Fail closed retryable: minting without the stamp would
        // reopen the cherry-pick hole for this result.
        return Response.json({ error: 'period_count_unavailable', retryable: true },
          { status: 503 });
      }
      periodCounted = { daily: Boolean(dayOut.body.counted),
        weekly: Boolean(weekOut.body.counted) };
    } else if (p.registered === false) {
      periodCounted = { daily: false, weekly: false };
    }
    p.done = true;
    round.finished = true;
    round.finishedAt = effectiveFinishedAt;
    const payload = resultPayload(round, body.playerKey, now, revealAllowed, {
      surrendered, finishedAt: effectiveFinishedAt, periodCounted,
    }); // jti+exp inside
    p.resultPayload = payload;
    p.resultToken = await signResult(payload, this.env.RESULT_SIGNING_SECRET);
    await this.save(round);
    await this.extendFinishedRoundAlarm(round, now);
    if (round.mode === 'daily' && round.dailyWindowId && p.uid) {
      await claimFinishWithRetry(this.env, round.dailyWindowId, p.uid);
    }
    return Response.json({
      roundId: round.roundId,
      items: revealAllowed ? revealItems(round) : [],
      revealed: revealAllowed,
      foundRanks: p.found.map((i) => round.question.items[i].rank),
      foundItems: p.found.map((i) => ({
        rank: round.question.items[i].rank, name: round.question.items[i].name,
        fact: round.question.items[i].fact || '',
      })),
      hintedRanks: (p.hinted || []).map((i) => round.question.items[i].rank),
      resultToken: p.resultToken,
      result: payload,
      ...(round.mode === 'speed' ? speedTotals(round) : { score: p.score, found: p.found.length }),
    });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

async function handleStart(request, env, now) {
  // IP limit BEFORE body parse / auth / ban DB reads, so an
  // unauthenticated flood cannot make the Worker verify tokens and
  // query RTDB at full rate.
  const ip = clientIpKey(request);
  if (rateLimited(`start:${ip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const body = await readBody(request);
  const mode = String(body.mode || 'solo');
  if (!MODES.includes(mode)) return json(request, { error: 'bad_mode' }, 400);
  const lang = body.lang === 'en' ? 'en' : 'ar';
  const identity = await playerIdentity(request, env, { requireBanCheck: true }); // fail-closed ban check (all modes)
  // Tokenless guests must hold an anonymous uid (rounds12-20):
  // Golden's one-active-run claim and solo resume key on identity;
  // an IP-hash identity is shared behind carrier NAT and cannot
  // be banned/resumed safely. The client gate always provisions
  // an anonymous guest uid before play.
  if (!identity.uid) return json(request, { error: 'auth_required', retryable: true }, 401);
  // 10/min/uid, authoritative in a DO (was a per-isolate bucket
  // whose limit multiplied across isolates): restart-farming
  // bound; legit play never starts 10 rounds a minute. Fail
  // closed retryable if the rate DO is unreachable — minting
  // rounds unlimited during a DO outage is the harvest path.
  let startAdmission;
  try {
    startAdmission = await identityRateAdmission(env, 'start', identity.uid, 10, 60_000);
  } catch {
    return json(request, { error: 'rate_unavailable', retryable: true }, 503);
  }
  if (!startAdmission.ok) {
    return json(request, { error: 'rate_limited',
      retryAfterMs: startAdmission.retryAfterMs }, 429);
  }

  if (mode === 'daily' && !identity.registered) {
    return json(request, { error: 'registered_only' }, 403);
  }
  const win = mode === 'daily' ? baghdadDailyWindow(now) : null;
  const dailyWindowId = win ? win.id : '';

  // Daily claim lookup BEFORE question selection (round11): an
  // empty pool in the requested language used to block resuming /
  // recovering an already-claimed Daily in the other language.
  // Yesterday's claim is checked too: an unfinished or
  // unrecorded yesterday Daily is handed back for finish/record
  // (recovery:true, its own dailyWindowId) instead of being lost
  // at midnight; a recorded one never blocks today.
  let claimedRoundId = '';
  if (mode === 'daily') {
    // Recovery scan over every retained window (rounds12-20):
    // finished claims/rounds are retained 7 days, so an
    // unrecorded Daily from up to a week ago is still recoverable
    // — not only yesterday's. Recovery is checked BEFORE
    // answering already_played for today: a recorded today must
    // not bury an unrecorded older result.
    let alreadyPlayed = false;
    // Client-discarded recovery rounds are skipped, not returned
    // forever: discarding an unrecorded prior Daily must not
    // block today's Daily for the whole 7-day scan window.
    // Field name is discardedRoundIds (client, js/app.js);
    // discardRoundIds accepted too so an older cached client/worker
    // pairing still skips discarded recovery rounds (v157).
    const discarded = new Set([
      ...(Array.isArray(body.discardedRoundIds) ? body.discardedRoundIds : []),
      ...(Array.isArray(body.discardRoundIds) ? body.discardRoundIds : []),
    ].slice(0, 40).map((id) => String(id).slice(0, 80)));
    const windows = [[dailyWindowId, false]];
    for (let daysAgo = 1; daysAgo <= 7; daysAgo++) {
      windows.push([baghdadDailyWindow(win.expiresAt - daysAgo * 24 * 3600 * 1000 - 1).id, true]);
    }
    // Peek all 8 windows in parallel (read-only): sequential DO
    // calls + a cold bank load could exceed the client's 8s start
    // timeout. Processing below stays in window order.
    const peeks = await Promise.all(windows.map(([windowId]) =>
      doCall(env, `daily-claim:${windowId}:${identity.uid}`, '/claim-view', {})
        .catch(() => null)));
    for (let wi = 0; wi < windows.length; wi++) {
      const [windowId, isRecovery] = windows[wi];
      const peek = peeks[wi];
      if (!peek || !peek.body.claimed) continue;
      if (isRecovery && discarded.has(String(peek.body.roundId))) continue;
      const view = await doCall(env, `round:${peek.body.roundId}`, '/view', { playerKey: identity.key })
        .catch(() => null);
      if (view && view.status === 200) {
        if (!view.body.done || view.body.needsFinish) {
          return json(request, {
            ...view.body, resumed: true,
            ...(isRecovery ? { recovery: true } : {}),
          });
        }
        if (view.body.needsRecord) {
          const jti = `${peek.body.roundId}:${identity.key}`;
          const rec = await doCall(env, `result-jti:${jti}`, '/record-state', {})
            .catch(() => null);
          if (!rec || !rec.body.done) {
            return json(request, {
              ...view.body, resumed: true,
              ...(isRecovery ? { recovery: true } : {}),
            });
          }
        }
        if (!isRecovery) alreadyPlayed = true; // keep scanning recovery
        continue;
      }
      // Finished claim but the round is gone/unreadable (view not
      // 200): the day WAS played — never fall through to re-init a
      // fresh Daily under the finished claim's roundId. Today
      // answers already_played (after the recovery scan, like the
      // recorded-today path above); a past window is simply not
      // recoverable and must not block today.
      if (peek.body.finished) {
        if (!isRecovery) alreadyPlayed = true;
        continue;
      }
      // Claim exists but round init never completed.
      if (!isRecovery) claimedRoundId = peek.body.roundId;
      // Past claim with no round: nothing to recover.
    }
    if (alreadyPlayed && !claimedRoundId) {
      return json(request, { error: 'already_played', dailyWindowId }, 409);
    }
  }

  let bank;
  try {
    bank = await loadBank(env, now);
  } catch {
    return json(request, { error: 'bank_unavailable', retryable: true }, 503);
  }
  // Partial bank start 503 retryable (rounds12-20), not
  // no_questions 404: the mode's pool failed to load.
  if (bankMissingForMode(bank, mode)) {
    return json(request, { error: 'bank_unavailable', retryable: true }, 503);
  }
  // Solo abandon/harvest bound: claim the uid's solo slot BEFORE
  // selection so the server-remembered served ids join the
  // exclusion list (client excludeIds alone could be dropped to
  // re-roll a question with reset attempts). Past the abandon cap
  // the live round is resumed instead of a fresh round minted.
  // Signing gate first: a config-broken start must not consume
  // an abandon or the solo slot.
  let soloClaimed = false;
  let soloRoundId = '';
  let serverSeen = [];
  if (mode === 'solo') {
    if (!signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
      return json(request, { error: 'signing_secret_missing', retryable: true }, 503);
    }
    soloRoundId = randomRoundId();
    const claim = await doCall(env, `solo-active:${identity.key}`, '/solo-claim', {
      roundId: soloRoundId, playerKey: identity.key,
    }).catch(() => null);
    if (!claim || claim.status !== 200 || !claim.body) {
      return json(request, { error: 'solo_claim_unavailable', retryable: true }, 503);
    }
    if (!claim.body.ok) {
      if (claim.body.roundId) {
        const view = await doCall(env, `round:${claim.body.roundId}`, '/view',
          { playerKey: identity.key }).catch(() => null);
        if (view && view.status === 200 && !view.body.finished) {
          return json(request, { ...view.body, resumed: true,
            ...(claim.body.error === 'solo_abandon_cap'
              ? { abandonCap: true, retryAfterMs: claim.body.retryAfterMs } : {}) });
        }
      }
      return json(request, { error: 'solo_active', retryable: true,
        ...(claim.body.retryAfterMs
          ? { retryAfterMs: claim.body.retryAfterMs } : {}) }, 409);
    }
    soloClaimed = true;
    serverSeen = Array.isArray(claim.body.seen) ? claim.body.seen : [];
  }
  const soloClear = async () => {
    if (soloClaimed) {
      await doCall(env, `solo-active:${identity.key}`, '/solo-clear',
        { roundId: soloRoundId }).catch(() => {});
    }
  };
  // Server picks the question for EVERY mode. body.questionId is never
  // read: solo category/lang only, daily server-derived window pick,
  // golden server sequence.
  const question = selectStartQuestion(bank, {
    mode, lang, category: String(body.category || 'gen').slice(0, 40),
    excludeIds: mode === 'solo'
      ? mergeExcludeIds(body.excludeIds, serverSeen) : body.excludeIds,
    win,
  });
  if (!question) {
    // Keep solo slot claimed (do not clear): clearing orphaned the
    // previous live round and allowed a parallel mint.
    return json(request, { error: 'no_questions' }, 404);
  }

  let roundId = claimedRoundId || soloRoundId || randomRoundId();
  let dailyClaimedHere = false;
  if (mode === 'daily' && !claimedRoundId && Date.now() >= win.expiresAt) {
    return json(request, { error: 'daily_window_expired', dailyWindowId }, 409);
  }
  // Signing-secret gate BEFORE consuming the Daily claim (and
  // before init below): with a missing/short secret the player
  // could claim and play but never finish/record, losing the
  // day. Resume/view of an existing round above stays allowed.
  if (mode !== 'speed' && !signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
    return json(request, { error: 'signing_secret_missing', retryable: true }, 503);
  }
  if (mode === 'daily' && !claimedRoundId) {
    const claim = await doCall(env, `daily-claim:${dailyWindowId}:${identity.uid}`, '/claim', {
      roundId, uid: identity.uid, windowExpiresAt: win.expiresAt,
    }).catch(() => null);
    // A claim DO internal error is retryable, never a lost race:
    // treating its body as already-claimed resumed round
    // 'round:undefined' and initialised a bogus shared round.
    if (!claim || claim.status !== 200 || !claim.body
        || (!claim.body.ok && !/^[a-f0-9]{32}$/.test(String(claim.body.roundId || '')))) {
      return json(request, { error: 'daily_claim_unavailable', retryable: true }, 503);
    }
    if (claim.body.ok) dailyClaimedHere = true;
    if (!claim.body.ok) {
      // Lost a concurrent-start race: resume the winner's round.
      const view = await doCall(env, `round:${claim.body.roundId}`, '/view', { playerKey: identity.key });
      if (view.status === 200) return json(request, { ...view.body, resumed: true });
      if (view.status !== 404 || claim.body.finished) {
        return json(request, { error: 'already_played', dailyWindowId }, 409);
      }
      roundId = claim.body.roundId;
    }
  }

  // One active Golden run per uid identity (round11): a second
  // start while a run is live resumes that run. Tokenless IP
  // guests are exempt (shared NAT would hand one guest another's
  // run); they stay bounded by the start rate limits.
  let speedClaimed = false;
  if (mode === 'speed' && identity.uid) {
    const claim = await doCall(env, `speed-active:${identity.key}`, '/speed-claim', {
      // Initial claim 180s (was 75s): covers a slow bank load/init
      // plus the post-init extension retries below, so the claim
      // cannot lapse before the round's own expiry is known.
      roundId, expiresAt: Date.now() + 180_000, playerKey: identity.key,
    }).catch(() => null);
    if (!claim) {
      // Fail closed: proceeding without the claim mints parallel runs.
      return json(request, { error: 'speed_active', retryable: true }, 409);
    }
    if (!claim.body.ok && claim.body.roundId) {
      const view = await doCall(env, `round:${claim.body.roundId}`, '/view', { playerKey: identity.key })
        .catch(() => null);
      if (view && view.status === 200 && !view.body.finished) {
        return json(request, { ...view.body, resumed: true });
      }
      if (!view || view.status !== 200 || !view.body.finished) {
        // 404 = winner claimed but has not finished /init yet; any
        // other outcome is unknown — never take over a possibly-live run.
        const claimExp = Number(claim.body.expiresAt) || 0;
        return json(request, { error: 'speed_active', retryable: true,
          ...(claimExp > Date.now() ? { retryAfterMs: claimExp - Date.now() } : {}) }, 409);
      }
      // Finished BEFORE its expiry (guess-cap early finish): the
      // claim holds until the run would have ended, so cap-finish
      // cannot cycle runs faster than the 60s timer.
      if (Number(view.body.expiresAt) > Date.now()) {
        return json(request, { error: 'speed_active', retryable: true,
          retryAfterMs: Number(view.body.expiresAt) - Date.now() }, 409);
      }
      // Live claim points at a finished round: take over.
      await doCall(env, `speed-active:${identity.key}`, '/speed-clear', {
        roundId: claim.body.roundId,
      }).catch(() => {});
      const retry = await doCall(env, `speed-active:${identity.key}`, '/speed-claim', {
        roundId, expiresAt: Date.now() + 180_000, playerKey: identity.key,
      }).catch(() => null);
      if (!retry || !retry.body.ok) {
        return json(request, { error: 'speed_active', retryable: true }, 409);
      }
      speedClaimed = true;
    } else {
      speedClaimed = Boolean(claim.body.ok);
      if (!speedClaimed) {
        const claimExp = Number(claim.body.expiresAt) || 0;
        return json(request, { error: 'speed_active', retryable: true,
          ...(claimExp > Date.now() ? { retryAfterMs: claimExp - Date.now() } : {}) }, 409);
      }
    }
  }

  // Midnight crossed while this start was in flight (bank load /
  // claim): do not init a round for the ended window. The client
  // retries start and lands in the new window.
  if (mode === 'daily' && Date.now() >= win.expiresAt) {
    // Void a claim created by THIS start so the ended window is
    // not consumed by a round that never initialised.
    if (dailyClaimedHere) {
      await doCall(env, `daily-claim:${dailyWindowId}:${identity.uid}`,
        '/claim-void', { roundId }).catch(() => {});
    }
    return json(request, { error: 'daily_window_expired', dailyWindowId }, 409);
  }
  // Speed resume returned above; a NEW round (any mode) never
  // initialises without a signing secret (see gate above).
  if (!signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
    if (speedClaimed) {
      await doCall(env, `speed-active:${identity.key}`, '/speed-clear', { roundId })
        .catch(() => {});
    }
    if (dailyClaimedHere) {
      await doCall(env, `daily-claim:${dailyWindowId}:${identity.uid}`,
        '/claim-void', { roundId }).catch(() => {});
    }
    await soloClear();
    return json(request, { error: 'signing_secret_missing', retryable: true }, 503);
  }
  const init = await doCall(env, `round:${roundId}`, '/init', {
    roundId, mode, lang,
    category: String(body.category || question.category).slice(0, 40),
    questionId: question.id,
    playerKey: identity.key, uid: identity.uid, guest: identity.guest,
    registered: identity.registered,
    dailyWindowId,
    dailyWindowExpiresAt: win ? win.expiresAt : 0,
    excludeIds: body.excludeIds,
  });
  if (speedClaimed && init.status !== 200) {
    await doCall(env, `speed-active:${identity.key}`, '/speed-clear', { roundId })
      .catch(() => {});
  }
  // init failure: keep solo slot (clearing orphans prev live round)
  if (soloClaimed && init.status === 200) {
    // Remember the served question server-side (exclusion memory).
    // Best-effort with retries like the Golden claim extension:
    // the round is live either way, a lost note only weakens the
    // next start's exclusion, never voids play.
    for (let attempt = 0; attempt < 3; attempt++) {
      const noted = await doCall(env, `solo-active:${identity.key}`,
        '/solo-note', { roundId, questionId: question.id }).catch(() => null);
      if (noted && noted.body && noted.body.ok) break;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  if (dailyClaimedHere && init.status !== 200
      && init.body && init.body.error === 'daily_window_expired') {
    await doCall(env, `daily-claim:${dailyWindowId}:${identity.uid}`,
      '/claim-void', { roundId }).catch(() => {});
  }
  // Extend the Golden claim past the round's real expiry (+15m
  // recovery window): an expired-but-unfinished run is resumed
  // for finish/record instead of silently replaced, and a slow
  // start cannot leave a parallel-run gap before expiry.
  if (speedClaimed && init.status === 200 && init.body && init.body.expiresAt) {
    // Retry the extension; if every attempt fails the 180s initial
    // claim plus the DO expired-claim takeover guard (speedClaim
    // hands an unfinished previous run back for resume) still close
    // the parallel-run gap — the run itself is never voided for a
    // claim-bookkeeping failure.
    for (let attempt = 0; attempt < 3; attempt++) {
      const ext = await doCall(env, `speed-active:${identity.key}`, '/speed-claim', {
        roundId, expiresAt: Number(init.body.expiresAt) + 15 * 60_000,
        playerKey: identity.key,
      }).catch(() => null);
      if (ext && ext.body && ext.body.ok) break;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  return json(request, init.body, init.status);
}

async function handleRoundAction(request, env, path, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`guess:${ip}`, 240, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const body = await readBody(request);
  const roundId = String(body.roundId || '');
  if (!/^[a-f0-9]{32}$/.test(roundId)) return json(request, { error: 'bad_round_id' }, 400);
  // Guess/hint/next/view: stale-tolerant ban check (round began
  // under a strict check; RTDB slowness must not stall guesses).
  // Finish mints a recordable token: strict fail-closed.
  const identity = await playerIdentity(request, env, {
    requireBanCheck: true, banMode: path === '/finish' ? 'strict' : 'stale',
  });
  // Tokenless IP-guest identity is not a round owner: start
  // requires an anonymous uid, so no legitimate tokenless round
  // action exists. Without this, unauthenticated callers could
  // instantiate arbitrary round DOs / trigger bank loads, and a
  // same-IP third party could act on a legacy IP-guest round.
  if (!identity.uid) return json(request, { error: 'auth_required', retryable: true }, 401);
  // Per-isolate shield only, deliberately: a DO admission hop on
  // every guess/hint/view would serialize cross-round play on one
  // hot rate DO and fail guesses when it hiccups. The oracle is
  // already bounded authoritatively per round (200ms throttle,
  // 60-guess cap, attempts) and per account at start (DO
  // 10/min + solo abandon cap + one Golden/Daily), so this bucket
  // only blunts raw request floods.
  if (rateLimited(`action-id:${identity.key}`, 240, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const out = await doCall(env, `round:${roundId}`, path, {
    ...body, playerKey: identity.key, uid: identity.uid, guest: identity.guest,
  });
  return json(request, out.body, out.status);
}

// --- POST /api/suggest + POST /api/username/claim ---
// Server-side replacements for the direct RTDB creates (rules Phase B
// removes the client creates): strict auth+ban, pure validation from
// core.js, authoritative DO rate limits keyed by uid AND IP hash, and
// create-only verifier writes via dbTransact ETags. Rejected/failed
// hits refund their admitted timestamps; idempotent retries (same
// suggestion id+author, already-owned username) never consume
// quota and stay cheap (one/two reads — expensive variant/owned
// reads run only after admission, and a fresh ban recheck gates
// the write itself).
async function rateAdmitOne(env, name, rules) {
  const out = await doCall(env, name, '/rate-admit', { rules }).catch(() => null);
  if (!out || out.status !== 200) {
    throw Object.assign(new Error('rate_unavailable'), { http: 503 });
  }
  return out.body;
}
async function rateRefundOne(env, name, at) {
  if (at == null) return;
  await doCall(env, name, '/rate-refund', { at }).catch(() => {});
}
// Admit uid bucket then IP bucket; an IP rejection refunds the uid
// hit so the rejected request consumes nothing on either bucket.
async function rateAdmitPair(env, kind, uid, ipHash, uidRules, ipRules) {
  const uidName = `rate:${kind}:uid:${uid}`;
  const ipName = `rate:${kind}:ip:${ipHash}`;
  const uidOut = await rateAdmitOne(env, uidName, uidRules);
  if (!uidOut.ok) {
    return { ok: false, scope: 'uid', retryAfterMs: uidOut.retryAfterMs,
      daily: uidOut.violated === 'day' };
  }
  let ipOut;
  try {
    ipOut = await rateAdmitOne(env, ipName, ipRules);
  } catch (e) {
    await rateRefundOne(env, uidName, uidOut.at);
    throw e;
  }
  if (!ipOut.ok) {
    await rateRefundOne(env, uidName, uidOut.at);
    return { ok: false, scope: 'ip', retryAfterMs: ipOut.retryAfterMs,
      daily: ipOut.violated === 'day' };
  }
  return {
    ok: true,
    refund: async () => {
      await rateRefundOne(env, uidName, uidOut.at);
      await rateRefundOne(env, ipName, ipOut.at);
    },
  };
}
// Authoritative per-uid admission for start/record/titles: the
// same DO rate buckets suggest/username use, keyed
// rate:<kind>:uid:<uid>. Replaces the per-isolate identity
// buckets, whose limit multiplied across isolates (an account
// could start/record far past the cap by spreading requests).
// Throws rate_unavailable on DO failure — callers fail closed
// retryable, never silently unlimited. Only admitted hits
// consume quota (rateLimitDecision), same as the old buckets.
async function identityRateAdmission(env, kind, uid, limit, windowMs) {
  const out = await rateAdmitOne(env, `rate:${kind}:uid:${uid}`,
    [{ limit, windowMs }]);
  return out.ok
    ? { ok: true }
    : { ok: false, retryAfterMs: out.retryAfterMs };
}
function rateLimitedJson(request, admission) {
  return json(request, {
    error: 'rate_limited', retryAfterMs: admission.retryAfterMs,
    scope: admission.scope, ...(admission.daily ? { daily: true } : {}),
  }, 429);
}

async function handleSuggest(request, env, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`suggest:${ip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const body = await readBody(request);
  const auth = await authenticate(request, env, { requireBanCheck: true }); // strict, guest counts
  if (!auth) return json(request, { error: 'auth_required' }, 401);
  const validated = validateSuggestion(body, auth.uid, Date.now());
  if (!validated.ok) return json(request, { error: validated.error }, 400);
  if (!validDbUrl(env)) return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  const dbAuth = await getDbAuthToken(env, now).catch(() => '');
  if (!dbAuth) return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  const value = validated.value;
  // Idempotent retry / id conflict resolve BEFORE rate admission: a
  // re-send of an already-landed suggestion must not eat the 60s
  // cooldown or a daily slot.
  let existing;
  try {
    existing = await dbGet(env, `suggestions/${encodeURIComponent(value.id)}`, dbAuth);
  } catch {
    return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  }
  const prior = suggestionExistingDecision(existing, auth.uid);
  if (prior === 'idempotent') return json(request, { ok: true, id: value.id, created: false, already: true });
  if (prior === 'conflict') return json(request, { error: 'suggestion_conflict' }, 409);
  // IP-hash rate buckets are HMACs under the signing secret; with
  // no (or a too-short) secret the fallback is a dictionary-
  // reversible unsalted IP hash in DO names. Fail closed instead.
  if (!signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
    return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  }
  // Category must exist (or be 'new_cat'): an unknown slug files
  // the suggestion under a deleted/typo'd category the admin
  // conversion then has to guess at. Checked after the idempotent
  // resolve so a landed retry still succeeds if its category was
  // deleted since; a bank that cannot load 503s retryable.
  let bank;
  try { bank = await loadBank(env, now); }
  catch { return json(request, { error: 'suggest_unavailable', retryable: true }, 503); }
  if (!suggestionCategoryKnown(value.category, bank.categories || [])) {
    return json(request, { error: 'bad_suggestion_category' }, 400);
  }
  // Client copy: 1 per 60s, 5 per Baghdad day per uid. Per-IP is the
  // anonymous-account flood bound, generous for carrier NAT.
  const ipHash = await ipHashFor(request, env, 'rate-ip');
  let admission;
  try {
    admission = await rateAdmitPair(env, 'suggest', auth.uid, ipHash,
      [{ limit: 1, windowMs: 60_000 }, { limit: 5, baghdadDay: true }],
      [{ limit: 10, windowMs: 3600_000 }, { limit: 30, baghdadDay: true }]);
  } catch {
    return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  }
  if (!admission.ok) return rateLimitedJson(request, admission);
  // Ban race: recheck fresh immediately before the write — the
  // authenticate() check predates the existing/category/admission
  // round-trips, and a ban landing in between must not let the
  // suggestion land. Refund: a banned/failed request consumes
  // no quota (and writes nothing).
  try {
    await assertNotBannedFresh(env, dbAuth, auth.uid);
  } catch (e) {
    await admission.refund();
    if (e && e.code === 'banned') return json(request, { error: 'banned' }, 403);
    return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  }
  value.createdAt = Date.now(); // server stamp at write time (rules freshness)
  let outcome = 'created';
  try {
    await dbTransact(env, `suggestions/${encodeURIComponent(value.id)}`, dbAuth, (prev) => {
      const decision = suggestionExistingDecision(prev, auth.uid);
      outcome = decision === 'create' ? 'created' : decision;
      return decision === 'create' ? value : null; // create-only
    });
  } catch {
    await admission.refund(); // failed write consumes no quota; retry is free
    return json(request, { error: 'suggest_unavailable', retryable: true }, 503);
  }
  if (outcome === 'idempotent') {
    await admission.refund(); // lost a same-id race: the retry landed already
    return json(request, { ok: true, id: value.id, created: false, already: true });
  }
  if (outcome === 'conflict') {
    await admission.refund(); // lost a same-id race: no quota consumed
    return json(request, { error: 'suggestion_conflict' }, 409);
  }
  return json(request, { ok: true, id: value.id, created: true });
}

// Reverse username index: usernameOwner/<uid> = {key:true,...},
// verifier-only, maintained by the claim handler; the indexed
// usernames-by-value query (rules .indexOn [".value"]) and the
// profile usernameKey are fallbacks for claims that predate the
// index. Every candidate is verified against usernames/<key> itself
// before it counts toward the owned bound.
async function dbQueryUsernamesByOwner(env, uid, dbAuth) {
  const res = await dbFetch(env, dbAuth, (auth) => fetch(
    `${validDbUrl(env)}/usernames.json`
    + `?orderBy=${encodeURIComponent('"$value"')}`
    + `&equalTo=${encodeURIComponent(JSON.stringify(uid))}`
    + `&limitToFirst=4&auth=${encodeURIComponent(auth)}`,
    { signal: AbortSignal.timeout(8000) },
  ));
  if (!res.ok) throw Object.assign(new Error('db_check_failed'), { http: 503 });
  const data = await res.json();
  return data && typeof data === 'object' ? Object.keys(data) : [];
}
async function ownedUsernameKeys(env, dbAuth, uid) {
  // Fail-closed: every source must answer. Swallowing an RTDB
  // error into "no candidates" read as zero owned keys and let a
  // claim straight past the owned bound during an outage.
  const candidates = new Set();
  const [ownerNode, queried, profileKey] = await Promise.all([
    dbGet(env, `usernameOwner/${encodeURIComponent(uid)}`, dbAuth),
    dbQueryUsernamesByOwner(env, uid, dbAuth),
    dbGet(env, `players/${encodeURIComponent(uid)}/usernameKey`, dbAuth),
  ]);
  if (ownerNode && typeof ownerNode === 'object') {
    Object.keys(ownerNode).slice(0, 20).forEach((k) => candidates.add(k));
  }
  if (Array.isArray(queried)) queried.forEach((k) => candidates.add(k));
  if (typeof profileKey === 'string' && profileKey) candidates.add(profileKey);
  const verified = await Promise.all([...candidates].slice(0, 20).map(async (key) => {
    const owner = await dbGet(env, `usernames/${encodeURIComponent(key)}`, dbAuth);
    return owner === uid ? key : null;
  }));
  return verified.filter(Boolean);
}
async function syncUsernameOwner(env, dbAuth, uid, key, verifiedOwned) {
  // Best-effort index maintenance: the claim node is authoritative
  // and the by-value query fallback covers a missing index entry, so
  // a failed sync never fails a landed claim.
  const next = {};
  for (const k of verifiedOwned) next[k] = true;
  next[key] = true;
  await dbTransact(env, `usernameOwner/${encodeURIComponent(uid)}`, dbAuth, (prev) => {
    const prevKeys = prev && typeof prev === 'object' ? Object.keys(prev) : [];
    const same = prevKeys.length === Object.keys(next).length
      && prevKeys.every((k) => next[k] === true);
    return same ? null : next;
  }).catch(() => {});
}

async function handleUsernameClaim(request, env, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`username:${ip}`, 60, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const body = await readBody(request);
  const auth = await authenticate(request, env, { requireBanCheck: true }); // strict, guest counts
  if (!auth) return json(request, { error: 'auth_required' }, 401);
  const validated = validateUsernameClaim(body && body.key);
  if (!validated.ok) return json(request, { error: validated.error }, 400);
  const { key, variants } = validated;
  if (!validDbUrl(env)) return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
  const dbAuth = await getDbAuthToken(env, now).catch(() => '');
  if (!dbAuth) return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
  // Serialise claims per uid (owned-count check + write + index sync).
  const leaseId = randomRoundId();
  let leased = false;
  for (let attempt = 0; attempt < 6 && !leased; attempt++) {
    const out = await doCall(env, `username-claim:${auth.uid}`, '/lease-acquire',
      { leaseId, ttlMs: 20_000 }).catch(() => null);
    if (out && out.body && out.body.ok) leased = true;
    else if (attempt < 5) await new Promise((r) => setTimeout(r, 200));
  }
  if (!leased) return json(request, { error: 'username_claim_busy', retryable: true }, 409);
  try {
    // ONE cheap read first: the canonical key itself. Everything
    // expensive (up to 63 homoglyph-variant reads, the ~25-read
    // owned scan) happens only AFTER quota admission below — it
    // used to run before admission, so a quota-exhausted caller
    // still amplified one request into dozens of RTDB reads, and
    // the already-own path ran the full owned scan + index sync
    // with no quota at all, loopable at the per-isolate IP cap.
    let existing;
    try {
      existing = await dbGet(env, `usernames/${encodeURIComponent(key)}`, dbAuth);
    } catch {
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    if (usernameExistingDecision(existing, auth.uid) === 'own') {
      // Idempotent (rename/rollback/sign-in re-claim): already
      // owning the canonical key succeeds even if a legacy
      // variant is held by someone else, and never consumes
      // quota or blocks on it. Index repair is the only
      // expensive part, so: one index read, and only when the
      // index actually lacks the key (legacy claim) does the
      // owned scan run — under quota admission, best-effort.
      // Steady state is 2 reads; a repair that lands makes every
      // later retry cheap, and a repair that cannot land is
      // quota-bounded instead of loopable. The by-value query
      // fallback covers a skipped repair.
      let indexHasKey = false;
      try {
        const ownerNode = await dbGet(env,
          `usernameOwner/${encodeURIComponent(auth.uid)}`, dbAuth);
        indexHasKey = Boolean(ownerNode && typeof ownerNode === 'object'
          && ownerNode[key] === true);
      } catch { indexHasKey = true; /* repair is best-effort; skip it */ }
      if (!indexHasKey && signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
        const ipHash = await ipHashFor(request, env, 'rate-ip');
        const repairAdmission = await rateAdmitPair(env, 'username',
          auth.uid, ipHash,
          [{ limit: 20, windowMs: 3600_000 }],
          [{ limit: 60, windowMs: 3600_000 }]).catch(() => null);
        if (repairAdmission && repairAdmission.ok) {
          try {
            await assertNotBannedFresh(env, dbAuth, auth.uid);
            const owned = await ownedUsernameKeys(env, dbAuth, auth.uid);
            await syncUsernameOwner(env, dbAuth, auth.uid, key, owned);
          } catch (e) {
            await repairAdmission.refund();
            if (e && e.code === 'banned') {
              return json(request, { error: 'banned' }, 403);
            }
            /* other repair failures stay best-effort */
          }
        }
        // Quota exhausted / rate DO down: skip repair, still own.
      }
      return json(request, { ok: true, claimed: true, already: true, taken: false, key });
    }
    // IP-hash buckets need the signing secret (see handleSuggest).
    if (!signingSecretConfigured(env.RESULT_SIGNING_SECRET)) {
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    // Quota BEFORE variant/owned reads. Taken answers and new
    // claims both consume quota (name probing is the flood);
    // generous uid cap for rename/rollback retries.
    const ipHash = await ipHashFor(request, env, 'rate-ip');
    let admission;
    try {
      admission = await rateAdmitPair(env, 'username', auth.uid, ipHash,
        [{ limit: 20, windowMs: 3600_000 }],
        [{ limit: 60, windowMs: 3600_000 }]);
    } catch {
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    if (!admission.ok) return rateLimitedJson(request, admission);
    if (usernameExistingDecision(existing, auth.uid) === 'taken') {
      // Canonical key already someone else's: taken without
      // spending variant reads on a decided answer.
      return json(request, { ok: true, claimed: false, taken: true, key });
    }
    // Legacy homoglyph-variant check, fail-closed, now under
    // quota: a variant owned by someone else reads as taken, and
    // an unreadable variant check 503s (quota refunded) instead
    // of claiming over a lookalike.
    try {
      const variantOwners = await Promise.all(variants.map((variant) =>
        dbGet(env, `usernames/${encodeURIComponent(variant)}`, dbAuth)));
      if (variantOwners.some((o) => o && o !== auth.uid)) {
        return json(request, { ok: true, claimed: false, taken: true, key });
      }
    } catch {
      await admission.refund();
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    let owned;
    try {
      owned = await ownedUsernameKeys(env, dbAuth, auth.uid);
    } catch {
      // Owned bound unverifiable: fail closed, consume no quota.
      await admission.refund();
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    const ownedDecision = usernameOwnedDecision(owned, key);
    if (!ownedDecision.ok) {
      await admission.refund(); // a limit rejection consumes no quota
      return json(request, { error: 'username_limit', claimed: false, taken: false, key }, 429);
    }
    // Lease re-verify immediately before the claim write: variant +
    // owned reads can outlive the 20s lease, and a claim that ran
    // after expiry may have changed the owned count this decision
    // rests on. requireExisting only extends a continuously-held
    // lease; a lost lease aborts retryable, quota refunded.
    const reverify = await doCall(env, `username-claim:${auth.uid}`, '/lease-acquire',
      { leaseId, ttlMs: 20_000, requireExisting: true }).catch(() => null);
    if (!reverify || !reverify.body || !reverify.body.ok) {
      await admission.refund();
      return json(request, { error: 'username_claim_busy', retryable: true }, 409);
    }
    // Ban race: fresh recheck immediately before the claim write
    // (authenticate predates lease/variant/owned round-trips).
    try {
      await assertNotBannedFresh(env, dbAuth, auth.uid);
    } catch (e) {
      await admission.refund();
      if (e && e.code === 'banned') return json(request, { error: 'banned' }, 403);
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    let outcome = 'claimed';
    try {
      await dbTransact(env, `usernames/${encodeURIComponent(key)}`, dbAuth, (prev) => {
        const decision = usernameExistingDecision(prev, auth.uid);
        outcome = decision === 'free' ? 'claimed' : decision;
        return decision === 'free' ? auth.uid : null; // create-only
      });
    } catch {
      await admission.refund();
      return json(request, { error: 'username_claim_unavailable', retryable: true }, 503);
    }
    if (outcome === 'taken') {
      return json(request, { ok: true, claimed: false, taken: true, key });
    }
    if (outcome === 'own') await admission.refund(); // same-uid race retry
    await syncUsernameOwner(env, dbAuth, auth.uid, key, owned);
    return json(request, {
      ok: true, claimed: true, taken: false, key,
      ...(outcome === 'own' ? { already: true } : {}),
    });
  } finally {
    await doCall(env, `username-claim:${auth.uid}`, '/lease-release', { leaseId })
      .catch(() => {});
  }
}

// POST /api/result/record {token} — consume the signed result (v137: streak computed server-side, body.streak ignored)
// token and write stats/boards as the verifier user. Until the live RTDB
// rules grant the verifier those writes including the applied-jti
// marker fields, writes fail closed 503 (record_marker_denied when
// the rules deny the marked write, else record_unavailable) and the
// client queues the token for pending retry — there are no legacy
// direct writes and no marker-less writes to double-count on the
// retry. Partial failure reports stepsDone so the pending retry
// skips nodes already written.
async function handleRecord(request, env, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`record-ip:${ip}`, 60, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const body = await readBody(request);
  if (!signingSecretConfigured(env.RESULT_SIGNING_SECRET)) return json(request, { error: 'signing_secret_missing' }, 500);
  const payload = await verifyResult(body.token, env.RESULT_SIGNING_SECRET, now);
  if (!payload || !payload.uid) return json(request, { ok: false, error: 'bad_token' }, 401);
  // Per-uid cap BEFORE auth/ban DB reads, authoritative in a DO
  // (was per-isolate: spreading one token across isolates/IPs
  // multiplied it): one token from many IPs must not force
  // repeated RSA + RTDB reads at full rate. DO failure is the
  // ordinary retryable record failure, so the client queues the
  // pending record instead of dropping it.
  let recordAdmission;
  try {
    recordAdmission = await identityRateAdmission(env, 'record', payload.uid, 30, 60_000);
  } catch {
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  }
  if (!recordAdmission.ok) {
    return json(request, { error: 'rate_limited',
      retryAfterMs: recordAdmission.retryAfterMs }, 429);
  }
  const identity = await playerIdentity(request, env, { requireBanCheck: true }); // ban check fail-closed
  // No ID token at all is auth_required, not bad_token: conflating
  // them sent the client into bad-token recovery, which deleted
  // the pending slot for a transient auth-refresh failure.
  if (!identity.uid) return json(request, { ok: false, error: 'auth_required', retryable: true }, 401);
  if (identity.uid !== payload.uid) return json(request, { ok: false, error: 'bad_token' }, 401);
  // Daily recorded while currently unverified used to land
  // stats-only, mark the ledger done, and lose the boards
  // forever. Retryable instead: verify, then the pending retry
  // records everything. (Solo/Golden unverified still record
  // stats; the expanded-plan lease boards them after verifying.)
  if (payload.mode === 'daily'
      && !(payload.registered === true
        || (payload.registered == null && identity.registered))) {
    return json(request, { ok: false, error: 'registered_only', retryable: true, stepsDone: [] }, 403);
  }
  // Daily claim-finish re-assert (record recovery): if the finish-time
  // claim-finish exhausted its retries, recording a Daily result
  // proves the round finished — stamp the claim here too so the next
  // start answers already_played instead of resuming a finished round.
  if (payload.mode === 'daily'
      && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(payload.dailyWindowId || ''))) {
    await claimFinishWithRetry(env, payload.dailyWindowId, payload.uid);
  }
  const plan = recordPlan(payload, identity.registered);
  const jtiName = `result-jti:${payload.jti}`;
  if (plan.skip) {
    // v137: do not swallow the end error — if the ledger write fails
    // the client must retry instead of believing it recorded.
    const endRes = await doCall(env, jtiName, '/record-end', { done: true, exp: payload.exp }).catch(() => null);
    if (!endRes || endRes.status !== 200) {
      return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
    }
    // No streak key: a skipped record computed none (round11 placeholder).
    return json(request, { ok: true, skipped: plan.skip, stepsDone: [] });
  }
  if (!validDbUrl(env)) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  const dbAuth = await getDbAuthToken(env, now).catch(() => '');
  if (!dbAuth) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  // v137 board name ONLY from the claimed username: canonical(username)
  // must equal the stored usernameKey AND usernames/<key> must belong
  // to this uid. prof.name / email prefix are never consulted (they
  // were unclaimed free text = impersonation). Else boards as لاعب.
  let name = 'لاعب';
  let hadClaimedName = false;
  try {
    // Child-level reads only (username/usernameKey): the verifier
    // must not pull the whole players/<uid> node (email, photo,
    // dailyLock, stats...). Draft rules grant the verifier read on
    // exactly these children + banned + stats, not the parent.
    const [username, usernameKey] = await Promise.all([
      dbGet(env, `players/${encodeURIComponent(payload.uid)}/username`, dbAuth),
      dbGet(env, `players/${encodeURIComponent(payload.uid)}/usernameKey`, dbAuth),
    ]);
    hadClaimedName = Boolean(username || usernameKey);
    const prof = { username, usernameKey };
    const candKey = prof && typeof prof.username === 'string' ? canonicalNameKey(prof.username) : '';
    let owner = null;
    if (candKey && prof.usernameKey === candKey) {
      owner = await dbGet(env, `usernames/${encodeURIComponent(candKey)}`, dbAuth);
    }
    name = boardNameFromProfile(prof, owner, payload.uid);
  } catch {
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  }
  const begin = await doCall(env, jtiName, '/record-begin', { exp: payload.exp, requiredSteps: plan.steps }).catch(() => null);
  if (!begin || begin.status !== 200) {
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  }
  const beginMeta = cleanRecordMeta(begin.body.meta); // v136 stored on first success
  if (begin.body.state === 'done') {
    return json(request, {
      ok: true, already: true, stepsDone: begin.body.steps || [],
      name: (beginMeta && beginMeta.name) || name,
      ...(beginMeta ? {
        prevFound: beginMeta.prevFound, newFound: beginMeta.newFound,
        // Round11: unknown streak omitted, never placeholder 0.
        ...(beginMeta.streak != null ? { streak: beginMeta.streak } : {}),
        dailyBestStreak: beginMeta.dailyBestStreak,
        dailyFreezes: beginMeta.dailyFreezes, lastDailyDate: beginMeta.lastDailyDate, xp: beginMeta.xp || 0,
      } : {}),
    });
  }
  if (begin.body.state === 'busy') return json(request, { ok: false, error: 'record_busy', stepsDone: begin.body.steps || [] }, 409);
  const leaseId = begin.body.leaseId || '';
  const doneSteps = new Set(begin.body.steps || []);
  const uid = encodeURIComponent(payload.uid);
  // v137: Daily boards/streak on the window date; body.streak ignored.
  const { day, week } = recordDayWeek(payload, now);
  let prevFound = 0, newFound = 0;
  let streak = beginMeta ? beginMeta.streak : undefined; // undefined = unknown (round11)
  let challengeStreak = beginMeta ? beginMeta.streak : undefined; // as-of Daily date, for the challenge row
  let dailyBestStreak = beginMeta ? beginMeta.dailyBestStreak : 0;
  let dailyFreezes = beginMeta ? beginMeta.dailyFreezes : 0;
  let lastDailyDate = beginMeta ? beginMeta.lastDailyDate : '';
  let xp = beginMeta ? (beginMeta.xp || 0) : 0;
  const statsWasDone = doneSteps.has('stats'); // v136 resume: totals only in stored meta
  if (statsWasDone && beginMeta) {
    prevFound = beginMeta.prevFound; newFound = beginMeta.newFound;
  }
  if (statsWasDone && plan.mode === 'daily' && !lastDailyDate) {
    // Legacy partial record (no meta, or pre-v137 meta without streak):
    // recover the meta from stats so the challenge row does not
    // board streak 0 — as of this payload's window date, not the
    // current streak (later Dailies may have landed since), and
    // prev/newFound only when the stored meta has no exact split.
    try {
      const st = await dbGet(env, `players/${uid}/stats`, dbAuth);
      if (st && typeof st === 'object') {
        const meta = alreadyAppliedStatsMeta(st, { mode: plan.mode, day, today: baghdadDateKey(now) });
        streak = meta.streak; dailyBestStreak = meta.dailyBestStreak;
        dailyFreezes = meta.dailyFreezes; lastDailyDate = meta.lastDailyDate; xp = meta.xp || xp;
        if (!prevFound && !newFound) {
          prevFound = meta.prevFound; newFound = meta.newFound;
        }
      }
    } catch {
      await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId }).catch(() => {});
      return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
    }
  }
  const metaNow = () => ({
    name, prevFound, newFound,
    ...(streak != null ? { streak } : {}),
    dailyBestStreak, dailyFreezes, lastDailyDate, xp,
  });
  const jti = String(payload.jti || '');
  const writers = {
    stats: async () => {
      let statsTransformRan = false;
      const statsRes = await dbTransactMarked(env, `players/${uid}/stats`, dbAuth, jti, (prev, marker) => {
        statsTransformRan = true;
        const out = nextStats(prev, {
          mode: plan.mode, score: plan.score, found: plan.found, day, now, finishedAt: payload.finishedAt, jti: marker,
          xpEarned: plan.xpEarned, xpClaimed: body.xp,
          perfect: plan.mode === 'daily' && plan.found >= Math.max(1, Math.min(10, Math.round(Number(payload.total) || 10))),
        });
        prevFound = out.prevFound; newFound = out.newFound;
        streak = out.streak; challengeStreak = out.challengeStreak;
        dailyBestStreak = out.dailyBestStreak;
        dailyFreezes = out.dailyFreezes; lastDailyDate = out.lastDailyDate; xp = out.xp || xp;
        return out.value;
      });
      // Already-applied replay: transform never ran (the stats PUT
      // landed on an earlier attempt whose step-ledger write then
      // failed; later games/Dailies may have landed since). Recover
      // meta from the stamped stats node without fabricating it:
      // prevFound = newFound = current total (the exact split is
      // unknowable, and a fabricated split can mis-fire an avatar
      // unlock), Daily streak as of this window date (the challenge
      // row must not board a later day's streak). The jti may sit
      // in the recent list behind newer games, not last. No
      // double-count: the marker made the write itself a no-op,
      // and the challenge writer below stays create-only.
      if (statsRes && alreadyApplied(statsRes, jti) && !statsTransformRan) {
        const meta = alreadyAppliedStatsMeta(statsRes, { mode: plan.mode, day, today: baghdadDateKey(now) });
        prevFound = meta.prevFound; newFound = meta.newFound;
        streak = meta.streak; challengeStreak = meta.streak;
        dailyBestStreak = meta.dailyBestStreak;
        dailyFreezes = meta.dailyFreezes; lastDailyDate = meta.lastDailyDate; xp = meta.xp || xp;
      }
    },
    golden: () => dbTransactMarked(env, `leaderboardGolden/${uid}`, dbAuth, jti,
      (prev, marker) => nextGoldenRow(prev, { name, score: plan.score, now: Number(payload.finishedAt) || now, jti: marker })),
    daily: () => dbTransactMarked(env, `leaderboardDaily/${day}/${uid}`, dbAuth, jti,
      (prev, marker) => nextPeriodRow(prev, { name, score: plan.score, now: Number(payload.finishedAt) || now, jti: marker, cap: plan.periodCaps.daily,
        countedOverride: plan.periodCounted ? plan.periodCounted.daily : null })),
    weekly: () => dbTransactMarked(env, `leaderboardWeekly/${week}/${uid}`, dbAuth, jti,
      (prev, marker) => nextPeriodRow(prev, { name, score: plan.score, now: Number(payload.finishedAt) || now, jti: marker, cap: plan.periodCaps.weekly,
        countedOverride: plan.periodCounted ? plan.periodCounted.weekly : null })),
    challenge: () => dbTransactMarked(env, `leaderboardChallenge/${payload.dailyWindowId}/${uid}`, dbAuth, jti,
      (prev, marker) => (prev ? null : withAppliedMarker({
        name, score: plan.score, found: plan.found,
        total: Math.max(1, Math.min(10, Math.round(Number(payload.total) || 10))),
        streak: challengeStreak ?? streak ?? 0, submittedAt: Number(payload.finishedAt) || now, // finish time tiebreak; row 0 when streak unknown
      }, marker, prev))),
  };
  // Ban/delete recheck immediately before the writers
  // (rounds12-20): the start-of-record ban check may be minutes
  // old by now (name reads, lease, meta recovery), and a ban or
  // player deletion landing in between must not board. Fresh
  // reads bypass the ban cache. A claimed name that has vanished
  // means the player node was deleted — do not resurrect it with
  // stats/board writes.
  try {
    const [playerBanned, tombstone, usernameNow, usernameKeyNow, deletedTombstone, nameNow] = await Promise.all([
      dbGet(env, `players/${uid}/banned`, dbAuth),
      dbGet(env, `bannedUids/${uid}`, dbAuth),
      dbGet(env, `players/${uid}/username`, dbAuth),
      dbGet(env, `players/${uid}/usernameKey`, dbAuth),
      // deletedUids tombstone (admin-written on player deletion):
      // best-effort read — until the rules grant exists this is null
      // and the hadClaimedName guard below is the only delete check.
      // An absent players node alone is NOT proof of deletion (a
      // first-ever record can precede the profile write), so it
      // never blocks on its own.
      dbGet(env, `deletedUids/${uid}`, dbAuth).catch(() => null),
      dbGet(env, `players/${uid}/name`, dbAuth).catch(() => null),
    ]);
    if (playerBanned === true || tombstone === true) {
      banCacheSet(payload.uid, true, Date.now());
      await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId, requiredSteps: plan.steps }).catch(() => {});
      return json(request, { ok: false, error: 'banned', retryable: false, stepsDone: [...doneSteps] }, 403);
    }
    // Tombstone blocks only while the profile is actually gone: the
    // Auth account survives admin data-deletion and may return and
    // rebuild a fresh profile (name/username present again), which
    // must record normally — a permanent block would brick it.
    if ((deletedTombstone === true && !usernameNow && !usernameKeyNow && !nameNow)
        || (hadClaimedName && !usernameNow && !usernameKeyNow)) {
      await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId, requiredSteps: plan.steps }).catch(() => {});
      // Permanent: retryable:false so the client drops the
      // pending slot instead of re-queueing it for 7 days.
      return json(request, { ok: false, error: 'player_deleted', retryable: false, stepsDone: [...doneSteps] }, 403);
    }
  } catch {
    await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId, requiredSteps: plan.steps }).catch(() => {});
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
  }
  // v139 heartbeat while writers run (lease is 90s; writers are
  // normally seconds, this covers RTDB stalls).
  const heartbeat = setInterval(() => {
    doCall(env, jtiName, '/record-heartbeat', { leaseId }).catch(() => {});
  }, 20_000);
  try {
    for (const step of plan.steps) {
      if (doneSteps.has(step)) continue;
      await writers[step]();
      doneSteps.add(step);
      // v137: a failed step-ledger write is NOT swallowed — surface
      // 503 with stepsDone so the retry knows this step landed.
      const stepRes = await doCall(env, jtiName, '/record-step', {
        step, leaseId,
        ...(step === 'stats' ? { meta: metaNow() } : {}), // v136/v137
      });
      if (stepRes.status !== 200) throw Object.assign(new Error('record_step_failed'), { http: 503 });
    }
  } catch (e) {
    clearInterval(heartbeat);
    await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId, requiredSteps: plan.steps }).catch(() => {});
    // Marker denied by live rules: keep the clear error code so the
    // cutover state is visible; the client treats it like any other
    // retryable record failure and queues the pending retry.
    const error = e && e.markerDenied ? 'record_marker_denied' : 'record_unavailable';
    return json(request, { ok: false, error, stepsDone: [...doneSteps] }, 503);
  }
  clearInterval(heartbeat);
  const endRes = await doCall(env, jtiName, '/record-end', {
    done: true, exp: payload.exp, leaseId, meta: metaNow(), requiredSteps: plan.steps,
  }).catch(() => null);
  if (!endRes || endRes.status !== 200) {
    // Writers all landed; only the done flag failed. Retry resumes,
    // skips every step, and re-ends — never double-counts.
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
  }
  return json(request, {
    ok: true, stepsDone: [...doneSteps], prevFound, newFound, name,
    ...(streak != null ? { streak } : {}),
    dailyBestStreak, dailyFreezes, lastDailyDate, xp,
  });
}

// POST /api/visit {src} — anonymous, once per browser session
// (client-side), counts an entry from a tagged shared link.
// No auth, no PII stored; per-IP shield + tag allowlist only.
async function handleVisit(request, env, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`visit:${ip}`, 30, 60_000, now)) {
    return json(request, { error: 'rate_limited' }, 429);
  }
  const body = await readBody(request).catch(() => ({}));
  const src = validateVisitSrc(body && body.src);
  if (!src) return json(request, { error: 'bad_src' }, 400);
  const out = await doCall(env, 'visit-counts:v1', '/visit-hit',
    { src, day: baghdadDateKey(now) });
  if (out.status !== 200) {
    return json(request, { error: (out.body && out.body.error) || 'visit_unavailable' },
      out.status === 429 ? 429 : 503);
  }
  return json(request, { ok: true });
}

// POST /api/visit/counts — admin-only read of the counters.
// Admin proof mirrors js/admin.js probeIsAdmin: the caller's own
// Firebase token can shallow-read the admin-only 'suggestions'
// node in RTDB rules. No admin UID is hard-coded here.
async function handleVisitCounts(request, env, now) {
  const ip = clientIpKey(request);
  if (rateLimited(`visit-counts:${ip}`, 30, 60_000, now)) {
    return json(request, { error: 'rate_limited' }, 429);
  }
  const auth = await authenticate(request, env, { requireBanCheck: true });
  if (!auth) return json(request, { error: 'auth_required' }, 401);
  const bearer = /^Bearer[ ]+(\S+)$/i.exec(
    (request.headers.get('Authorization') || '').trim());
  const dbUrl = validDbUrl(env);
  if (!bearer || !dbUrl) return json(request, { error: 'counts_unavailable' }, 503);
  let probe;
  try {
    probe = await fetch(
      `${dbUrl}/suggestions.json?shallow=true&auth=${encodeURIComponent(bearer[1])}`,
      { signal: AbortSignal.timeout(8000) });
  } catch {
    return json(request, { error: 'counts_unavailable' }, 503);
  }
  if (probe.status === 401 || probe.status === 403) {
    return json(request, { error: 'not_admin' }, 403);
  }
  if (!probe.ok) return json(request, { error: 'counts_unavailable' }, 503);
  const out = await doCall(env, 'visit-counts:v1', '/visit-counts', {});
  if (out.status !== 200) return json(request, { error: 'counts_unavailable' }, 503);
  return json(request, { ok: true, total: out.body.total || {}, days: out.body.days || {} });
}

export default {
  async fetch(request, env) {
    const now = Date.now();
    const url = new URL(request.url);
    // Preflights skip the global limiter (a 429 preflight surfaces
    // in browsers as an opaque network error and triggers immediate
    // retries) but carry their own generous per-IP bucket: CORS
    // max-age is 86400, so legitimate preflights are rare and an
    // OPTIONS flood is pure abuse. Endpoint limiters still gate
    // the actual POST.
    if (request.method === 'OPTIONS') {
      const oip = clientIpKey(request);
      if (rateLimited(`options:${oip}`, 600, 60_000, now)) {
        return json(request, { error: 'rate_limited' }, 429);
      }
      return new Response(null, {
        status: 204,
        headers: { ...API_SECURITY_HEADERS, ...corsHeaders(request) },
      });
    }
    // Global per-IP cap BEFORE routing (round11): unknown paths
    // used to bypass every endpoint limiter. Generous for shared
    // carrier NAT; endpoint caps still apply.
    const globalIp = clientIpKey(request);
    if (rateLimited(`global:${globalIp}`, 600, 60_000, now)) {
      return json(request, { error: 'rate_limited' }, 429);
    }
    try {
      if (url.pathname === '/api/health') {
        if (request.method !== 'GET') return json(request, { error: 'method_not_allowed' }, 405);
        const hip = clientIpKey(request);
        if (rateLimited(`health:${hip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
        // Surface bank source + verifier-auth status (booleans/counts only,
        // never secret values) so a silent static fallback is visible.
        if (url.searchParams.get('deep') === '1') { try { await loadBank(env, now); } catch { /* health reports none */ } } // default health is zero-work (Gemini audit CPU fix); ?deep=1 loads bank
        const h = getBankHealth();
        // Only a fetch-partial/missing bank (a source failed/empty,
        // e.g. Daily silently empty) or no bank at all is down:
        // ok=false + 503. Rejected invalid questions alone are a
        // degraded WARNING in the body (degraded/warnings + the
        // rejected counts, still visible) with ok=true + 200 — the
        // loaded bank is complete and serving, and one bad record
        // must not pin health at 503 permanently.
        // v181: a cold isolate that never loaded the bank is
        // UNKNOWN, not down — zero-work health must not 503 on
        // every fresh isolate. Only a checked failure is down.
        const coldUnknown = !h.checked && h.bankSource === 'none';
        const unavailable = (!coldUnknown && h.bankSource === 'none') || Boolean(h.partial)
          || (h.missing || []).length > 0
          || !signingSecretConfigured(env.RESULT_SIGNING_SECRET)
          || (!coldUnknown && h.verifierAuth === false);
        const warnings = h.warnings || [];
        const degraded = unavailable || coldUnknown || warnings.length > 0 || Boolean(h.degraded);
        // Public health is coarse only (ok/degraded): bank counts,
        // missing pools, warning codes and which secret/auth leg is
        // down are operator detail an unauthenticated caller does
        // not need. getBankHealth() keeps the full picture in-code.
        return json(request, {
          ok: !unavailable, service: 'sullam-verifier', degraded,
        }, unavailable ? 503 : 200);
      }
      if (request.method !== 'POST') return json(request, { error: 'method_not_allowed' }, 405);
      // CSRF gate for every POST (guest rounds carry no token, so
      // SameSite cookies are not the defence here): the real client
      // (js/verifier.js) always sends application/json, which a
      // cross-site simple request cannot set without a CORS
      // preflight this Worker only grants to allowed origins.
      // A present-but-disallowed Origin is rejected outright;
      // no-Origin non-browser clients still work (they must send
      // JSON). Health GET above is unaffected.
      const reqOrigin = request.headers.get('Origin') || '';
      if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
        return json(request, { error: 'bad_origin' }, 403);
      }
      const reqContentType = (request.headers.get('Content-Type') || '')
        .split(';', 1)[0].trim().toLowerCase();
      if (reqContentType !== 'application/json') {
        return json(request, { error: 'unsupported_media_type' }, 415);
      }
      if (url.pathname === '/api/visit') return await handleVisit(request, env, now);
      if (url.pathname === '/api/visit/counts') return await handleVisitCounts(request, env, now);
      if (url.pathname === '/api/bank/titles') {
        const tip = clientIpKey(request);
        if (rateLimited(`titles:${tip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
        // v137 titles require a signed-in player (guest counts): the
        // full title list is no longer an anonymous scrape surface.
        const titlesAuth = await authenticate(request, env, true); // v139 fail-closed ban check
        if (!titlesAuth) return json(request, { error: 'auth_required' }, 401);
        // Per-uid titles cap authoritative in a DO (was
        // per-isolate): the full title list is a scrape surface
        // and one account must not multiply it across isolates.
        let titlesAdmission;
        try {
          titlesAdmission = await identityRateAdmission(
            env, 'titles', titlesAuth.uid, 30, 60_000);
        } catch {
          return json(request, { error: 'rate_unavailable', retryable: true }, 503);
        }
        if (!titlesAdmission.ok) {
          return json(request, { error: 'rate_limited',
            retryAfterMs: titlesAdmission.retryAfterMs }, 429);
        }
        // Titles only — solo titles for category counts, and ONLY
        // today's Daily picks (v139: full daily pool titles leaked
        // future scheduled questions). Categories ride along from
        // RTDB so admin category edits reach the verifier path.
        let bank;
        try {
          bank = await loadBank(env, now);
        } catch {
          return json(request, { error: 'bank_unavailable', retryable: true }, 503);
        }
        // Partial bank titles 503 retryable (rounds12-20): a
        // titles list missing a whole pool silently shrinks the
        // category grid / Daily preview. Categories-missing alone
        // is degraded (static fallback) and still serves.
        if (bankMissingForMode(bank, 'titles')) {
          return json(request, { error: 'bank_unavailable', retryable: true }, 503);
        }
        return json(request, {
          // Server clock for the client's Daily window (rounds12-20):
          // a skewed device clock painted the wrong day/countdown
          // until a round start happened to resync the offset.
          serverNow: Date.now(),
          questions: bank.questions.map(publicQuestion),
          // Today's Daily titles only for verified players: guests
          // could preview/research the Daily before verifying.
          daily: titlesAuth.registered ? todayDailyTitles(bank, now) : [],
          categories: bank.categories || [],
        });
      }
      if (url.pathname === '/api/round/start') return await handleStart(request, env, now);
      if (url.pathname === '/api/round/guess') return await handleRoundAction(request, env, '/guess', now);
      if (url.pathname === '/api/round/hint') return await handleRoundAction(request, env, '/hint', now);
      if (url.pathname === '/api/round/next') return await handleRoundAction(request, env, '/next', now);
      if (url.pathname === '/api/round/finish') return await handleRoundAction(request, env, '/finish', now);
      if (url.pathname === '/api/round/view') return await handleRoundAction(request, env, '/view', now); // round11 solo refresh resume
      if (url.pathname === '/api/result/record') return await handleRecord(request, env, now);
      if (url.pathname === '/api/suggest') return await handleSuggest(request, env, now);
      if (url.pathname === '/api/username/claim') return await handleUsernameClaim(request, env, now);
      // /api/result/verify was REMOVED (round11): the shipped
      // client never called it, guest tokens were unbound bearer
      // tokens there (anyone holding one could burn the jti), and
      // verify/record consumption were independent (double-count
      // for any consumer crediting on verify). Recording is the
      // only consumption path.
      return json(request, { error: 'not_found' }, 404);
    } catch (e) {
      const http = (e && e.http) || 500;
      // Safe, player-meaningful 503 codes pass through instead of
      // 'internal' (which the client maps to "questions are
      // unavailable", misdiagnosing an auth/ban-check outage).
      const SAFE_503 = new Set(['auth_unavailable', 'ban_check_failed', 'rate_unavailable']);
      const code = http < 500 || SAFE_503.has(e && e.message) ? e.message : 'internal';
      return json(request, { error: code }, http);
    }
  },
};
