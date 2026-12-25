// Firebase ID-token verification for the verifier Worker.
// RS256 against Google's securetoken JWKS; aud/iss pinned to sullam-c9522.
// Registered = not anonymous AND not a legacy guest-pin synthetic account,
// matching the strictest RTDB-rules definition.
const PROJECT_ID = 'sullam-c9522';
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let jwksCache = { at: 0, keys: null };
let lastForcedJwksAt = 0;

function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function getKeys(now, force = false) {
  if (!force && jwksCache.keys && now - jwksCache.at < 3600_000) return jwksCache.keys;
  if (force && jwksCache.keys && now - lastForcedJwksAt < 60_000) return jwksCache.keys; // unknown-kid DoS throttle
  if (force) lastForcedJwksAt = now;
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('jwks_fetch_failed');
  const data = await res.json();
  jwksCache = { at: now, keys: data.keys || [] };
  return jwksCache.keys;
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
  if (header.alg !== 'RS256' || !header.kid) return null;
  if (payload.aud !== PROJECT_ID) return null;
  if (payload.iss !== `https://securetoken.google.com/${PROJECT_ID}`) return null;
  const nowSec = Math.floor(now / 1000);
  if (!payload.sub || payload.exp <= nowSec || payload.iat > nowSec + 300) return null;

  let keys = await getKeys(now);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { // kid rotation: refetch JWKS exactly once
    keys = await getKeys(now, true);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;
  }
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!ok) return null;

  const provider = (payload.firebase && payload.firebase.sign_in_provider) || '';
  const email = String(payload.email || '');
  const emailVerified = payload.email_verified === true;
  const guest = provider === 'anonymous' || email.endsWith('@sullam-guest.local');
  // email_verified policy (explicit): registered = non-guest AND
  // (Google provider OR verified email). Unverified email/password
  // accounts are treated as guests for daily/leaderboard-bearing modes,
  // matching the anti-disposable-account rule; solo/room play still works.
  const registered = !guest && (provider === 'google.com' || emailVerified);
  return { uid: payload.sub, provider, email, emailVerified, guest, registered };
}
