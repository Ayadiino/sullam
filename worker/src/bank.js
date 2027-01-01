// Server-side question bank loader. Answers live here and in Durable Object
// storage only; publicQuestion() in core.js is the only client-bound shape.
//
// Source order (admin edits keep working):
//   1. RTDB questions/daily via REST authenticated as a DEDICATED verifier
//      Auth user (VERIFIER_EMAIL/VERIFIER_PASSWORD secrets + public
//      FIREBASE_API_KEY var; Identity Toolkit sign-in, ID token cached).
//      Rules grant that one uid read on questions/daily (+ players/*/banned)
//      and nothing else — least privilege.
//      Round11: there is NO FIREBASE_DB_SECRET fallback. A database
//      secret is FULL-ADMIN (bypasses all rules, read/write
//      everything); a verifier sign-in failure used to silently
//      escalate the Worker to it. Sign-in failure now fails closed
//      (empty auth -> bank_empty / ban-check 503 / record 503).
//      Delete that binding and rotate the secret in Firebase if it
//      was ever set. RTDB is the only bank source (static fallback
//      was removed at answer-lock cutover).
import { normalizeBank } from './core.js';

let cache = { at: 0, bank: null };
// Health surface (no secrets): where the bank actually came from and
// whether the dedicated verifier-user sign-in worked. A broken
// verifier sign-in must be visible on /api/health, not hidden.
let health = {
  bankSource: 'none', verifierAuth: false, questions: 0, daily: 0, categories: 0,
  partial: false, missing: [], rejectedQuestions: 0, rejectedDaily: 0,
  degraded: false, warnings: [],
};
export function getBankHealth() {
  return { ...health, missing: [...(health.missing || [])], warnings: [...(health.warnings || [])] };
}
const CACHE_MS = 60_000;
// Round11: one in-flight bank load per isolate — concurrent cold
// requests share it instead of each fetching the whole bank.
let bankInFlight = null;
// Solo/speed guesses need the questions pool (universe + next
// question); a partial bank missing it must 503 retryable rather
// than judge guesses against an empty universe.
export function bankMissingQuestions(bank) {
  return Boolean(bank && Array.isArray(bank.missing)
    && bank.missing.some((m) => m === 'questions' || m.startsWith('questions:')));
}
export function bankMissingDaily(bank) {
  return Boolean(bank && Array.isArray(bank.missing)
    && bank.missing.some((m) => m === 'daily' || m.startsWith('daily:')));
}
// Mode-relevant partial-bank gate (rounds12-20): start/next/init/
// titles 503 retryable like guesses already did, instead of
// no_questions/pool_empty 404/409 the client treats as final.
// Categories-missing is degraded only (static fallback), never here.
export function bankMissingForMode(bank, mode) {
  if (mode === 'daily') return bankMissingDaily(bank);
  if (mode === 'solo' || mode === 'speed') return bankMissingQuestions(bank);
  return bankMissingQuestions(bank) || bankMissingDaily(bank);
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    // Carry the RTDB error text: "Permission denied" (rules) must
    // not trigger a re-sign-in — a fresh token has the same rules.
    let dbError = '';
    try { dbError = String(((await res.json()) || {}).error || ''); } catch { /* bodyless */ }
    throw Object.assign(new Error(`bank_fetch_${res.status}`), { status: res.status, dbError });
  }
  return res.json();
}


let bankFailAt = 0;
let lastBankResignAt = 0;
const BANK_FAIL_CACHE_MS = 10_000;
export async function loadBank(env, now = Date.now()) {
  if (cache.bank && now - cache.at < CACHE_MS) return cache.bank;
  if (bankInFlight) return bankInFlight;
  // Negative cache: a down/empty bank must not make every request
  // re-hammer RTDB during the outage (health is unauthenticated).
  // A previously loaded bank is served stale instead of failing.
  if (bankFailAt && now - bankFailAt < BANK_FAIL_CACHE_MS) {
    if (cache.bank) return cache.bank;
    throw new Error('bank_empty');
  }
  const realStart = Date.now();
  // The single-flight promise IS the wrapped load (stale-if-error,
  // authoritative-empty, negative-cache stamp included): followers
  // awaiting bankInFlight used to get loadBankOnce's raw rejection
  // while only the leader stale-served, so concurrent requests
  // during an outage split into served-stale vs bank_empty.
  const flight = (async () => {
    try {
      const bank = await loadBankOnce(env, now);
      bankFailAt = 0;
      return bank;
    } catch (e) {
      // Stamp at failure time, not load start: a slow failure
      // (sign-in + fetch + re-sign-in + refetch) otherwise arrives
      // with its anti-hammer window already expired.
      bankFailAt = now + (Date.now() - realStart);
      // Authoritative-empty is NOT an error to stale-serve over: both
      // pools fetched OK and came back empty (admin deleted the
      // bank), so the deleted questions must not resurrect from the
      // stale cache. Drop the cache and fail closed.
      if (e && e.authoritativeEmpty) { cache = { at: 0, bank: null }; throw e; }
      if (cache.bank) return cache.bank; // stale-if-error
      throw e;
    } finally {
      if (bankInFlight === flight) bankInFlight = null;
    }
  })();
  bankInFlight = flight;
  return flight;
}

function toListCount(raw) {
  if (Array.isArray(raw)) return raw.filter((v) => v != null).length;
  if (raw && typeof raw === 'object') return Object.keys(raw).length;
  return 0;
}

async function loadBankOnce(env, now) {
  const realStart = Date.now();
  const dbUrl = String(env.FIREBASE_DB_URL || '').replace(/\/$/, '');
  let secret = await getDbAuthToken(env, now);

  // Fetch failure is distinguished from an empty node (RTDB null):
  // a failed questions/daily/categories read must surface as partial
  // on health, never masquerade as a complete bank. Serving the part
  // that loaded keeps solo/golden up when only Daily failed.
  const attempt = (url) => fetchJson(url)
    .then((value) => ({ ok: true, value, status: 200 }))
    .catch((e) => {
      const m = /bank_fetch_(\d+)/.exec(String((e && e.message) || ''));
      return {
        ok: false, value: null, status: m ? Number(m[1]) : 0,
        permissionDenied: /permission denied/i.test(String((e && e.dbError) || '')),
      };
    });
  const fetchAll = (authToken) => {
    const auth = `?auth=${encodeURIComponent(authToken)}`;
    return Promise.all([
      attempt(`${dbUrl}/questions.json${auth}`),
      attempt(`${dbUrl}/daily.json${auth}`),
      // v139 categories from RTDB (admin edits) in the verifier path;
      // the client falls back to static data/categories.json only
      // when this is empty. Categories are public-read in rules.
      attempt(`${dbUrl}/categories.json${auth}`),
    ]);
  };
  let qRes = { ok: false, value: null, status: 0 };
  let dRes = { ok: false, value: null, status: 0 };
  let cRes = { ok: false, value: null, status: 0 };
  if (dbUrl && secret) {
    [qRes, dRes, cRes] = await fetchAll(secret);
    // Round11: a 401/403 from RTDB means the cached verifier token
    // is stale/revoked — clear it, re-sign-in ONCE, retry once,
    // instead of serving a partial bank until the token cache aged
    // out.
    // Permission-denied is a rules verdict, not an expired token:
    // re-signing-in cannot change it and only amplifies Identity
    // Toolkit calls on every bank load while rules are unpublished.
    const authFailed = [qRes, dRes, cRes].some((r) => (r.status === 401 || r.status === 403)
      && !r.permissionDenied);
    if (authFailed && now - lastBankResignAt >= 60_000) {
      // Throttle bank re-sign-ins by time like dbFetch: fresh
      // tokens RTDB keeps rejecting must not sign in per load.
      lastBankResignAt = now;
      invalidateDbAuthToken(secret);
      const fresh = await getDbAuthToken(env, Date.now());
      if (fresh && fresh !== secret) {
        secret = fresh;
        [qRes, dRes, cRes] = await fetchAll(secret);
      }
    }
  }
  // Diagnostic: statuses only, never tokens or URLs.
  if (!qRes.ok || !dRes.ok || !cRes.ok) {
    console.warn('bank_read_failed', JSON.stringify({
      signedIn: Boolean(secret),
      questions: [qRes.status, Boolean(qRes.permissionDenied)],
      daily: [dRes.status, Boolean(dRes.permissionDenied)],
      categories: [cRes.status, Boolean(cRes.permissionDenied)],
    }));
  }
  // Static fallback removed at answer-lock cutover: redacted data/*.json
  // must never resurrect deleted/stale questions. RTDB is the only bank.
  const categories = normalizeCategories(cRes.value);
  const bank = normalizeBank({
    questions: qRes.value || [], daily: dRes.value || [], categories,
  });
  bank.categories = categories;
  // Partial-bank merge over the stale cache (rounds12-20): a pool
  // whose FETCH failed keeps its last good copy in the bank object
  // instead of emptying. An authoritative empty node (fetch ok, no
  // records) is NOT merged over — admin deletion stays deleted.
  // FAIL-CLOSED, deliberately: the merge does NOT clear `missing`
  // below, so the partial gates (start/titles/next/guess) still 503
  // retryable while a source fetch is failing, even though a stale
  // copy exists. Serving rounds from a bank that may have been
  // edited/deleted since the copy was taken (answers changed under
  // in-flight rounds, removed questions resurrecting) is worse than
  // a retryable 503; the stale copy only keeps the bank non-empty
  // (no bank_empty throw, health counts stay meaningful) until the
  // source recovers. Do not "fix" this by clearing missing on merge.
  const stale = cache.bank;
  if (stale) {
    if (!qRes.ok && stale.questions && stale.questions.length) {
      bank.questions = stale.questions;
      bank.universe = stale.universe;
    }
    if (!dRes.ok && stale.daily && stale.daily.length) bank.daily = stale.daily;
    if (!cRes.ok && stale.categories && stale.categories.length) {
      bank.categories = stale.categories;
    }
  }
  const missing = [];
  if (!qRes.ok) missing.push('questions');
  else if (!bank.questions.length) missing.push('questions:empty');
  if (!dRes.ok) missing.push('daily');
  else if (!bank.daily.length) missing.push('daily:empty');
  // Categories-missing is DEGRADED, not partial (rounds12-20):
  // the client falls back to static categories, so a categories
  // read failure must not 503 health / block titles like a lost
  // questions/daily pool does. It rides warnings below.
  const rejectedQuestions = (bank.rejected && bank.rejected.questions) || 0;
  const rejectedDaily = (bank.rejected && bank.rejected.daily) || 0;
  // Two different severities, kept apart:
  // - partial (missing): a source fetch failed / a pool came back
  //   empty. Health 503 + short cache so recovery is picked up fast.
  // - degraded (rejected): individual invalid questions were dropped
  //   but the bank that loaded is complete and serving. Warning in
  //   the health body only — NOT 503 and NOT the short-cache penalty,
  //   otherwise one permanently-bad record would pin health at 503
  //   and force a full RTDB refetch every few seconds forever.
  //   (If rejection empties a pool, missing catches it above.)
  const warnings = [];
  if (!cRes.ok) warnings.push('categories_missing');
  if (rejectedQuestions > 0) warnings.push(`rejected_questions:${rejectedQuestions}`);
  if (rejectedDaily > 0) warnings.push(`rejected_daily:${rejectedDaily}`);
  // Round11 bank-integrity warnings (invalid daily date, orphan /
  // non-slug category, cross-pool duplicate id, close answer pairs).
  for (const w of bank.warnings || []) warnings.push(w);
  bank.missing = missing;
  bank.partial = missing.length > 0;
  bank.degraded = bank.partial || warnings.length > 0;
  bank.warnings = warnings;
  if (!bank.questions.length && !bank.daily.length) {
    health = {
      ...health, bankSource: 'none', questions: 0, daily: 0, categories: bank.categories.length,
      partial: true, missing, rejectedQuestions, rejectedDaily,
      degraded: true, warnings,
    };
    // Both source fetches OK + both pools empty = authoritative
    // deletion, distinct from a fetch failure (stale-if-error) and
    // from all-records-rejected (fetch OK but records present:
    // qRes/dRes values non-empty, still stale-serve + warn).
    const authoritativeEmpty = qRes.ok && dRes.ok
      && !toListCount(qRes.value) && !toListCount(dRes.value);
    if (authoritativeEmpty) cache = { at: 0, bank: null };
    throw Object.assign(new Error('bank_empty'), { authoritativeEmpty });
  }
  health = {
    ...health,
    bankSource: 'rtdb',
    questions: bank.questions.length,
    daily: bank.daily.length,
    categories: bank.categories.length,
    partial: bank.partial,
    missing,
    rejectedQuestions,
    rejectedDaily,
    degraded: bank.degraded,
    warnings,
  };
  // A partial (fetch-missing) bank is cached only briefly so a
  // recovered source is picked up in seconds, not after the full
  // cache window. Rejected-only (degraded) keeps the full window.
  const doneAt = now + (Date.now() - realStart); // completion, not load start
  cache = { at: bank.partial ? doneAt - CACHE_MS + 5_000 : doneAt, bank };
  return bank;
}

// Sanitised category list for the titles response: id/name/colour/
// icon/order only, same allowlists the client applies.
export function normalizeCategories(raw) {
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === 'object'
      ? Object.entries(raw).map(([k, v]) => (v && typeof v === 'object' ? { ...v, _key: k } : v))
      : [];
  return list
    .filter((c) => c && typeof c === 'object' && String(c.name || '').trim())
    .map((c) => ({
      // RTDB key is canonical (like questions in normalizeBank): an
      // embedded id disagreeing with its key must not shadow/rename
      // the category. Array-form entries have no _key and keep id.
      id: String(c._key || c.id || '').trim().slice(0, 40),
      name: String(c.name).trim().slice(0, 80),
      color: ['var(--accent)', 'var(--accent-2)', 'var(--brass)', 'var(--sage)'].includes(String(c.color || '').trim())
        ? String(c.color).trim() : 'var(--accent-2)',
      icon: String(c.icon || '').slice(0, 600),
      order: Number.isFinite(Number(c.order)) ? Number(c.order) : 999,
    }))
    .filter((c) => /^[A-Za-z0-9_-]{1,40}$/.test(c.id))
    .sort((a, b) => a.order - b.order)
    .slice(0, 100);
}

export function _resetBankCacheForTests() {
  cache = { at: 0, bank: null };
  bankInFlight = null;
  bankFailAt = 0;
  lastBankResignAt = 0;
  _resetTokenCacheForTests();
  health = {
    bankSource: 'none', verifierAuth: false, questions: 0, daily: 0, categories: 0,
    partial: false, missing: [], rejectedQuestions: 0, rejectedDaily: 0,
    degraded: false, warnings: [],
  };
}

// --- DB auth: dedicated verifier user only (fail closed) ---
let tokenCache = { at: 0, token: '' };
// Round11: one in-flight sign-in per isolate (concurrent cold
// requests used to each sign in), and a failed sign-in is
// negative-cached 45s so a broken verifier password cannot make
// every request pay an Identity Toolkit round-trip.
let tokenInFlight = null;
let tokenFailAt = 0;
const TOKEN_FAIL_CACHE_MS = 45_000;
export function invalidateDbAuthToken(stale = '') {
  if (!stale || tokenCache.token === stale) tokenCache = { at: 0, token: '' };
  // tokenFailAt is NOT cleared: invalidation must not bypass the
  // failed-sign-in negative cache.
}
export async function getDbAuthToken(env, now = Date.now()) {
  if (env.VERIFIER_EMAIL && env.VERIFIER_PASSWORD && env.FIREBASE_API_KEY) {
    if (tokenCache.token && now - tokenCache.at < (tokenCache.ttlMs || 50 * 60_000)) return tokenCache.token;
    if (tokenFailAt && now - tokenFailAt < TOKEN_FAIL_CACHE_MS) {
      return ''; // fail closed: never escalate to a DB secret
    }
    if (tokenInFlight) return tokenInFlight;
    const realStart = Date.now();
    tokenInFlight = (async () => {
      try {
        const res = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: env.VERIFIER_EMAIL, password: env.VERIFIER_PASSWORD, returnSecureToken: true }),
            signal: AbortSignal.timeout(8000),
          }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.idToken) {
            // Respect the returned expiresIn (minus a minute of
            // skew), capped at the old 50-minute cache.
            const ttlMs = Math.max(60_000, Math.min(50 * 60_000,
              (Number(data.expiresIn) || 3600) * 1000 - 60_000));
            tokenCache = { at: now + (Date.now() - realStart), token: data.idToken, ttlMs };
            tokenFailAt = 0;
            health = { ...health, verifierAuth: true };
            return data.idToken;
          }
        } else {
          // Diagnostic: Firebase's error string only, never credentials.
          const err = await res.json().catch(() => null);
          console.warn('verifier_signin_failed', res.status, String(err?.error?.message || ''));
        }
      } catch (e) { console.warn('verifier_signin_error', String(e?.name || '')); }
      tokenFailAt = now + (Date.now() - realStart);
      health = { ...health, verifierAuth: false };
      return ''; // fail closed
    })();
    try { return await tokenInFlight; } finally { tokenInFlight = null; }
  }
  health = { ...health, verifierAuth: false };
  return ''; // verifier bindings missing: fail closed, no fallback
}
export function _resetTokenCacheForTests() {
  tokenCache = { at: 0, token: '' };
  tokenInFlight = null;
  tokenFailAt = 0;
}
