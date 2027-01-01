// Firebase ID-token verification for the verifier Worker.
// RS256 against Google's securetoken JWKS; aud/iss pinned to sullam-c9522.
// Registered = not anonymous AND not a legacy guest-pin synthetic account,
// matching the strictest RTDB-rules definition.
const PROJECT_ID = 'sullam-c9522';
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let jwksCache = { at: 0, keys: null };
let jwksInFlight = null;
let lastForcedJwksAt = 0;
// Imported CryptoKey cache by kid (rounds12-20): importKey per
// request was pure overhead; keys are immutable per kid. Bounded,
// cleared whenever the JWKS document is refetched.
const cryptoKeyCache = new Map();
export function _resetJwksCacheForTests() {
  jwksCache = { at: 0, keys: null };
  jwksInFlight = null;
  lastForcedJwksAt = 0;
  cryptoKeyCache.clear();
}
async function importedKey(jwk) {
  let pending = cryptoKeyCache.get(jwk.kid);
  if (!pending) {
    if (cryptoKeyCache.size >= 8) cryptoKeyCache.clear();
    pending = crypto.subtle.importKey(
      'jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
    );
    cryptoKeyCache.set(jwk.kid, pending);
    pending.catch(() => cryptoKeyCache.delete(jwk.kid));
  }
  return pending;
}

function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function getKeys(now, force = false) {
  const ttl = jwksCache.ttlMs || 3600_000;
  if (!force && jwksCache.keys && now - jwksCache.at < ttl) return jwksCache.keys;
  if (force && jwksCache.keys && now - lastForcedJwksAt < 60_000) return jwksCache.keys; // unknown-kid DoS throttle
  if (jwksInFlight) return jwksInFlight; // single-flight: no cold stampede
  if (force) lastForcedJwksAt = now;
  const realStart = Date.now();
  jwksInFlight = (async () => {
    try {
      const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw Object.assign(new Error('auth_unavailable'), { http: 503 });
      const data = await res.json().catch(() => null);
      const keys = data && Array.isArray(data.keys)
        ? data.keys.filter((k) => k && typeof k.kid === 'string' && k.kty === 'RSA')
        : [];
      if (!keys.length) throw Object.assign(new Error('auth_unavailable'), { http: 503 });
      // Honour Cache-Control max-age, clamped to [60s, 1h].
      const cc = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
      const ttlMs = cc ? Math.max(60_000, Math.min(3600_000, Number(cc[1]) * 1000)) : 3600_000;
      jwksCache = { at: now + (Date.now() - realStart), keys, ttlMs };
      cryptoKeyCache.clear(); // rotation: drop keys from the old document
      return keys;
    } catch (e) {
      // A failed forced refetch must not suppress rotation retries
      // for a full minute: allow the next attempt after ~5s.
      if (force) lastForcedJwksAt = now - 55_000;
      if (e && e.http === 503) throw e;
      throw Object.assign(new Error('auth_unavailable'), { http: 503 });
    } finally {
      jwksInFlight = null;
    }
  })();
  return jwksInFlight;
}

// Returns {uid, provider, email, registered, guest} or null.
export async function verifyFirebaseToken(token, now = Date.now()) {
  const raw = String(token || '');
  if (!raw || raw.length > 8192) return null; // token size cap
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch { return null; }
  if (!header || typeof header !== 'object' || header.alg !== 'RS256'
      || typeof header.kid !== 'string' || !header.kid || header.kid.length > 128) return null;
  if (header.typ != null && String(header.typ).toUpperCase() !== 'JWT') return null;
  if (!payload || typeof payload !== 'object') return null;
  if (payload.aud !== PROJECT_ID) return null;
  if (payload.iss !== `https://securetoken.google.com/${PROJECT_ID}`) return null;
  const nowSec = Math.floor(now / 1000);
  // Strict numeric claims: missing/non-numeric exp/iat used to pass
  // every comparison (undefined <= n is false). Lifetime is capped
  // at 2h (Firebase issues ~1h) so a long-lived forged-shape token
  // cannot outlive revocation windows by design.
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  if (!Number.isFinite(payload.exp) || !Number.isFinite(payload.iat)) return null;
  if (payload.exp <= nowSec || payload.iat > nowSec + 300) return null;
  if (payload.exp - payload.iat <= 0 || payload.exp - payload.iat > 2 * 3600) return null;
  if (payload.auth_time != null
      && (!Number.isFinite(payload.auth_time) || payload.auth_time > nowSec + 300)) return null;
  if (payload.email != null && (typeof payload.email !== 'string' || payload.email.length > 320)) return null;

  let keys = await getKeys(now);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { // kid rotation: refetch JWKS exactly once
    keys = await getKeys(now, true);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;
  }
  let ok = false;
  try {
    const key = await importedKey(jwk);
    ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
  } catch { return null; } // malformed sig/JWK: invalid token, never 500
  if (!ok) return null;

  const provider = (payload.firebase && payload.firebase.sign_in_provider) || '';
  // Owner decision: email/password or anonymous guest only. Any
  // other provider enabled in the console (Google, phone, custom)
  // must not become a Daily/board identity through the API.
  if (provider !== 'password' && provider !== 'anonymous') return null;
  const email = String(payload.email || '');
  const emailVerified = payload.email_verified === true;
  const guest = provider === 'anonymous' || email.toLowerCase().endsWith('@sullam-guest.local');
  // Owner decision v92: Daily requires a VERIFIED email. Registered =
  // non-guest email login whose token carries email_verified=true.
  const registered = !guest && Boolean(email) && emailVerified;
  return { uid: payload.sub, provider, email, emailVerified, guest, registered,
    authTime: Number.isFinite(payload.auth_time) ? payload.auth_time : payload.iat };
}
