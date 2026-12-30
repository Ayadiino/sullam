// Server-side question bank loader. Answers live here and in Durable Object
// storage only; publicQuestion() in core.js is the only client-bound shape.
//
// Source order (admin edits keep working):
//   1. RTDB questions/daily via REST authenticated as a DEDICATED verifier
//      Auth user (VERIFIER_EMAIL/VERIFIER_PASSWORD secrets + public
//      FIREBASE_API_KEY var; Identity Toolkit sign-in, ID token cached).
//      Rules grant that one uid read on questions/daily (+ players/*/banned)
//      and nothing else — least privilege. PREFERRED.
//      FIREBASE_DB_SECRET is only an interim fallback: a database secret is
//      FULL-ADMIN equivalent (bypasses all rules, read/write everything).
//      If it is ever set, treat the Worker as holding the whole database:
//      rotate it in Firebase console the moment the verifier user works.
//   2. Static data/*.json from SITE_ORIGIN as transition fallback (EN pool
//      currently exists only as data/questions-en.json). RTDB wins by id.
// At cutover the static files are redacted to titles-only and source 2 is
// removed (see docs/SERVER_VERIFIER.md).
import { normalizeBank } from './core.js';

let cache = { at: 0, bank: null };
// Health surface (no secrets): where the bank actually came from and
// whether the dedicated verifier-user sign-in worked. Silent fallback to
// static files must be visible on /api/health, not hidden.
let health = { bankSource: 'none', verifierAuth: false, questions: 0, daily: 0, categories: 0 };
export function getBankHealth() { return { ...health }; }
const CACHE_MS = 60_000;

async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`bank_fetch_${res.status}`);
  return res.json();
}

function mergeById(primary, secondary) {
  const seen = new Set();
  const out = [];
  for (const list of [primary, secondary]) {
    const arr = Array.isArray(list) ? list : Object.entries(list || {}).map(([k, v]) => ({ ...v, _key: k }));
    for (const q of arr) {
      const id = String((q && (q.id || q._key)) || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      out.push(q);
    }
  }
  return out;
}

export async function loadBank(env, now = Date.now()) {
  if (cache.bank && now - cache.at < CACHE_MS) return cache.bank;
  const dbUrl = String(env.FIREBASE_DB_URL || '').replace(/\/$/, '');
  const secret = await getDbAuthToken(env, now);

  let rtQuestions = null, rtDaily = null, rtCategories = null;
  if (dbUrl && secret) {
    const auth = `?auth=${encodeURIComponent(secret)}`;
    [rtQuestions, rtDaily, rtCategories] = await Promise.all([
      fetchJson(`${dbUrl}/questions.json${auth}`).catch(() => null),
      fetchJson(`${dbUrl}/daily.json${auth}`).catch(() => null),
      // v139 categories from RTDB (admin edits) in the verifier path;
      // the client falls back to static data/categories.json only
      // when this is empty. Categories are public-read in rules.
      fetchJson(`${dbUrl}/categories.json${auth}`).catch(() => null),
    ]);
  }
  // Static fallback removed at answer-lock cutover: redacted data/*.json
  // must never resurrect deleted/stale questions. RTDB is the only bank.
  const questions = rtQuestions || [];
  const daily = rtDaily || [];
  const bank = normalizeBank({ questions, daily });
  bank.categories = normalizeCategories(rtCategories);
  if (!bank.questions.length && !bank.daily.length) {
    health = { ...health, bankSource: 'none', questions: 0, daily: 0 };
    throw new Error('bank_empty');
  }
  health = {
    ...health,
    bankSource: (rtQuestions || rtDaily) ? 'rtdb' : 'none',
    questions: bank.questions.length,
    daily: bank.daily.length,
    categories: bank.categories.length,
  };
  cache = { at: now, bank };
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
      id: String(c.id || c._key || '').trim().slice(0, 40),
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

export function _resetBankCacheForTests() { cache = { at: 0, bank: null }; }

// --- DB auth: verifier user (preferred) > DB secret (interim fallback) ---
let tokenCache = { at: 0, token: '' };
export async function getDbAuthToken(env, now = Date.now()) {
  if (env.VERIFIER_EMAIL && env.VERIFIER_PASSWORD && env.FIREBASE_API_KEY) {
    if (tokenCache.token && now - tokenCache.at < 50 * 60_000) return tokenCache.token;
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
        if (data.idToken) { tokenCache = { at: now, token: data.idToken }; health = { ...health, verifierAuth: true }; return data.idToken; }
      }
    } catch { /* fall through to secret */ }
    health = { ...health, verifierAuth: false };
  }
  return env.FIREBASE_DB_SECRET || '';
}
export function _resetTokenCacheForTests() { tokenCache = { at: 0, token: '' }; }
