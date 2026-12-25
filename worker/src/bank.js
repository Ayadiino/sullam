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
let health = { bankSource: 'none', verifierAuth: false, questions: 0, daily: 0 };
export function getBankHealth() { return { ...health }; }
const CACHE_MS = 60_000;

async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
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
  const origin = String(env.SITE_ORIGIN || 'https://sullam.mhamadfaruq28.workers.dev').replace(/\/$/, '');

  let rtQuestions = null, rtDaily = null;
  if (dbUrl && secret) {
    const auth = `?auth=${encodeURIComponent(secret)}`;
    [rtQuestions, rtDaily] = await Promise.all([
      fetchJson(`${dbUrl}/questions.json${auth}`).catch(() => null),
      fetchJson(`${dbUrl}/daily.json${auth}`).catch(() => null),
    ]);
  }
  const [staticQ, staticEn, staticDaily] = await Promise.all([
    fetchJson(`${origin}/data/questions.json`).catch(() => null),
    fetchJson(`${origin}/data/questions-en.json`).catch(() => null),
    fetchJson(`${origin}/data/daily.json`).catch(() => null),
  ]);

  const questions = mergeById(mergeById(rtQuestions || [], staticQ || []), staticEn || []);
  const daily = mergeById(rtDaily || [], staticDaily || []);
  const bank = normalizeBank({ questions, daily });
  if (!bank.questions.length && !bank.daily.length) {
    health = { ...health, bankSource: 'none', questions: 0, daily: 0 };
    throw new Error('bank_empty');
  }
  health = {
    ...health,
    bankSource: (rtQuestions || rtDaily) ? 'rtdb' : 'static',
    questions: bank.questions.length,
    daily: bank.daily.length,
  };
  cache = { at: now, bank };
  return bank;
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
