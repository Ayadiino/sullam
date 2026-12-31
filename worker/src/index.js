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
  alreadyApplied, nextGoldenRow, nextPeriodRow, nextStats, recordDayWeek, todayDailyTitles,
  MAX_BODY_BYTES, RESULT_TOKEN_TTL_MS, parseJsonBody, pickSpeedQuestion, publicQuestion, recordPlan, resultPayload,
  canReveal, revealItems, roundNotFound, roundView, selectStartQuestion, signResult,
  speedFinishAllowed, speedTotals, verifyResult,
} from './core.js';
import { getBankHealth, getDbAuthToken, loadBank } from './bank.js';
import { verifyFirebaseToken } from './auth.js';

const ALLOWED_ORIGINS = new Set([
  'https://sullam.xyz',
  'https://www.sullam.xyz',
  'https://sullam.mhamadfaruq28.workers.dev',
  'https://feature-multiplayer-gmail-sullam.mhamadfaruq28.workers.dev',
]);
// Any branch preview of this same Worker: <branch>-sullam.mhamadfaruq28.workers.dev
const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+-sullam\.mhamadfaruq28\.workers\.dev$/;

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.has(origin) || PREVIEW_ORIGIN.test(origin);
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(request) },
  });
}

// Best-effort per-isolate rate limit (per-round limits in the DO are the
// authoritative ones). Keyed by IP; guest solo is the main abuse surface.
const buckets = new Map();
function rateLimited(key, limit, windowMs, now) {
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear();
  return hits.length > limit;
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
  return parseJsonBody(await request.text()); // v136 8KB cap (100 excludeIds) + strict JSON
}

// v136 record meta (display name + stats found totals) stored in the
// record DO so an already-recorded replay returns the same
// name/prevFound/newFound as the first success (avatar unlocks, board
// name) instead of blanks. Sanitised: internal callers only, but never
// trust the shape blindly.
function cleanRecordMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const num = (v) => Math.max(0, Math.min(1000000, Math.round(Number(v) || 0)));
  return {
    name: String(meta.name || '').slice(0, 40),
    prevFound: num(meta.prevFound),
    newFound: num(meta.newFound),
    // v137 server streak rides the meta so a resume (stats already
    // written) still boards/returns the computed streak.
    streak: Math.min(3650, num(meta.streak)),
    dailyBestStreak: Math.min(3650, num(meta.dailyBestStreak)),
    dailyFreezes: Math.min(3, num(meta.dailyFreezes)),
    lastDailyDate: /^\d{4}-\d{2}-\d{2}$/.test(String(meta.lastDailyDate || '')) ? String(meta.lastDailyDate) : '',
  };
}

const banCache = new Map();
async function dbGet(env, path, dbAuth) {
  // RTDB REST: Firebase ID tokens go in ?auth= (Authorization: Bearer is
  // for Google OAuth2 access tokens and is rejected for ID tokens, which
  // fail-closed the daily ban check in v79).
  const res = await fetch(`${String(env.FIREBASE_DB_URL).replace(/\/$/, '')}/${path}.json?auth=${encodeURIComponent(dbAuth)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Object.assign(new Error('db_check_failed'), { http: 503 });
  return res.json();
}
// RTDB REST conditional write (ETag): read-modify-write without clobbering
// a concurrent increment. Returns {value, etag}; put returns false on 412.
async function dbGetETag(env, path, dbAuth) {
  const res = await fetch(`${String(env.FIREBASE_DB_URL).replace(/\/$/, '')}/${path}.json?auth=${encodeURIComponent(dbAuth)}`, {
    headers: { 'X-Firebase-ETag': 'true' }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Object.assign(new Error('db_read_failed'), { http: 503 });
  return { value: await res.json(), etag: res.headers.get('ETag') || '' };
}
async function dbPutIfMatch(env, path, dbAuth, value, etag) {
  const res = await fetch(`${String(env.FIREBASE_DB_URL).replace(/\/$/, '')}/${path}.json?auth=${encodeURIComponent(dbAuth)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(etag ? { 'if-match': etag } : {}) },
    body: JSON.stringify(value), signal: AbortSignal.timeout(8000),
  });
  if (res.status === 412) return false;
  if (!res.ok) throw Object.assign(new Error('db_write_failed'), { http: 503 });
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

// v139 recording write with applied-jti marker: transform(prev, jti)
// returns the next value (marker included) or null to skip. If live
// RTDB rules still deny the appliedJti field ($other:false until the
// v139 rules draft is published), retry marker-less — but the retry
// transform first checks the marker, so a write that actually landed
// before a network failure is never double-applied.
async function dbTransactMarked(env, path, dbAuth, jti, transform) {
  try {
    return await dbTransact(env, path, dbAuth, (prev) => (
      alreadyApplied(prev, jti) ? null : transform(prev, jti)
    ));
  } catch (e) {
    return dbTransact(env, path, dbAuth, (prev) => (
      alreadyApplied(prev, jti) ? null : transform(prev, '')
    ));
  }
}

async function authenticate(request, env, requireBanCheck = false) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const auth = await verifyFirebaseToken(token).catch(() => null);
  if (!auth) throw Object.assign(new Error('invalid_token'), { http: 401 });
  if (env.FIREBASE_DB_URL) {
    const cachedBan = banCache.get(auth.uid);
    if (cachedBan && Date.now() - cachedBan.at < 60_000) {
      if (cachedBan.banned) throw Object.assign(new Error('banned'), { http: 403 });
      return auth;
    }
    const dbAuth = await getDbAuthToken(env).catch(() => '');
    if (!dbAuth) {
      if (requireBanCheck) throw Object.assign(new Error('ban_check_failed'), { http: 503 });
      return auth;
    }
    try {
      // v139 bannedUids tombstone: survives admin deletion of the
      // player node, so deleting a banned player cannot unban them.
      // Best-effort read: until the v139 rules draft is published the
      // node may be unreadable, and players/<uid>/banned (fail-closed
      // below) remains authoritative in the meantime.
      const [playerBanned, tombstone] = await Promise.all([
        dbGet(env, `players/${encodeURIComponent(auth.uid)}/banned`, dbAuth),
        dbGet(env, `bannedUids/${encodeURIComponent(auth.uid)}`, dbAuth).catch(() => null),
      ]);
      const banned = playerBanned === true || tombstone === true;
      banCache.set(auth.uid, { at: Date.now(), banned });
      if (banned) throw Object.assign(new Error('banned'), { http: 403 });
    } catch (e) {
      if (e && e.http === 403) throw e;
      if (requireBanCheck) throw Object.assign(new Error('ban_check_failed'), { http: 503 });
    }
  } else if (requireBanCheck) {
    throw Object.assign(new Error('ban_check_failed'), { http: 503 });
  }
  return auth;
}

async function playerIdentity(request, env, requireBanCheck = false) {
  const auth = await authenticate(request, env, requireBanCheck);
  if (auth) return { key: `uid:${auth.uid}`, uid: auth.uid, guest: auth.guest, registered: auth.registered };
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = (await sha256Hex(ip)).slice(0, 24);
  return { key: `guest:${ipHash}`, uid: '', guest: true, registered: false };
}

function doStub(env, name) {
  return env.ROUNDS.get(env.ROUNDS.idFromName(name));
}

async function doCall(env, name, path, payload) {
  const res = await doStub(env, name).fetch(`https://round.internal${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

export class RoundDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  // v138: alarms only ever move later. One DO instance can hold several
  // ledgers with different lifetimes (result-jti:<jti> holds both the
  // single-use 'consumed' marker, expiring with the token, and the
  // recording ledger, which must outlive it by 48h for re-finish
  // re-mints). alarm() deleteAll()s everything, so a plain setAlarm in
  // /consume (from /api/result/verify) used to shorten the recording
  // ledger's alarm to token expiry and erase it — a later re-finish
  // re-minted the same jti and recorded (double-counted) again.
  async extendAlarm(at) {
    const existing = await this.state.storage.getAlarm();
    await this.state.storage.setAlarm(Math.max(at, existing || 0));
  }

  async fetch(request) {
    // Serialize per-round mutations: handlers await (bank/signing) between
    // load and save, so concurrent guess/hint/finish could otherwise
    // overwrite each other and resurrect attempts/score.
    return this.state.blockConcurrencyWhile(() => this.handle(request));
  }

  async handle(request) {
    const url = new URL(request.url);
    const body = await request.json().catch(() => ({}));
    const now = Date.now();
    try {
      if (url.pathname === '/claim') return this.claim(body, now);
      if (url.pathname === '/claim-finish') return this.claimFinish(body, now);
      if (url.pathname === '/consume') return this.consume(body, now);
      if (url.pathname === '/record-begin') return this.recordBegin(body, now);
      if (url.pathname === '/record-step') return this.recordStep(body, now);
      if (url.pathname === '/record-heartbeat') return this.recordHeartbeat(body, now);
      if (url.pathname === '/record-end') return this.recordEnd(body, now);
      if (url.pathname === '/init') return this.init(body, now);
      const round = await this.state.storage.get('round');
      if (!round) return Response.json({ error: roundNotFound().error }, { status: 404 });
      if (url.pathname === '/meta') return Response.json({ mode: round.mode, joined: Boolean(round.players[body.playerKey]), finished: Boolean(round.finished), expiresAt: round.expiresAt });
      if (url.pathname === '/view') return this.view(round, body);
      if (url.pathname === '/guess') return this.guess(round, body, now);
      if (url.pathname === '/hint') return this.hint(round, body, now);
      if (url.pathname === '/next') return this.next(round, body, now);
      if (url.pathname === '/finish') return this.finish(round, body, now);
      return Response.json({ error: 'not_found' }, { status: 404 });
    } catch (e) {
      return Response.json({ error: 'internal' }, { status: 500 });
    }
  }

  async claim(body, now) {
    // Daily claim: one per window+uid. Repeat start resumes the same round.
    const existing = await this.state.storage.get('claim');
    const decision = claimDecision(existing, body.roundId);
    if (!decision.ok) return Response.json({ ...decision, finished: Boolean(existing && existing.finished) });
    const windowEnd = Number(body.windowExpiresAt) || now + 24 * 3600 * 1000;
    await this.state.storage.put('claim', { roundId: decision.roundId || body.roundId, uid: body.uid, at: now, windowExpiresAt: windowEnd, finished: Boolean(existing && existing.finished) });
    // Tombstone lives until window end + 2h grace: deleting it earlier
    // (old 9h alarm) let a finished Daily be replayed the same day.
    await this.extendAlarm(Math.max(now + 60_000, windowEnd + 2 * 3600 * 1000));
    return Response.json({ ...decision, finished: Boolean(existing && existing.finished) });
  }

  async claimFinish(body, now) {
    const existing = await this.state.storage.get('claim');
    if (!existing) return Response.json({ ok: false });
    existing.finished = true; existing.finishedAt = now;
    await this.state.storage.put('claim', existing);
    const windowEnd = Number(existing.windowExpiresAt) || now;
    await this.extendAlarm(Math.max(now + 60_000, windowEnd + 2 * 3600 * 1000));
    return Response.json({ ok: true });
  }

  async consume(body, now) {
    // Single-use result token: first verify wins, replay is rejected.
    // This DO is named result-jti:<jti>, so storage is per-token.
    const existing = await this.state.storage.get('consumed');
    if (existing) return Response.json({ ok: false, reason: 'replayed' }, { status: 401 });
    await this.state.storage.put('consumed', { at: now });
    await this.extendAlarm(Math.max(now + 60_000, Number(body.exp) || now + 3600_000));
    return Response.json({ ok: true });
  }

  // Server recording lease (v106): one recorder at a time per result
  // token; steps already written survive a failure so a retry resumes
  // instead of double-counting. Done = replay returns ok/already.
  // v137: steps/meta outlive the token by 48h — an expired token is
  // re-minted on re-finish (same jti), and the recorded-steps ledger
  // must still be here then or the retry would double-count.
  recordAlarmAt(body, now) {
    return Math.max(now + 60_000, (Number(body.exp) || now + 3600_000) + 48 * 3600_000);
  }
  async recordBegin(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done) return Response.json({ state: 'done', steps: rec.steps, meta: rec.meta || null }); // v136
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
    if (rec.done) return Response.json({ ok: true, already: true, steps: rec.steps }); // monotonic done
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
    if (rec.done) return Response.json({ ok: true, already: true });
    if (!body.leaseId || body.leaseId !== rec.leaseId) {
      return Response.json({ ok: false, error: 'lease_lost' }, { status: 409 });
    }
    rec.leaseUntil = now + 90_000;
    await this.state.storage.put('record', rec);
    return Response.json({ ok: true, leaseUntil: rec.leaseUntil });
  }
  async recordEnd(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done) {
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
    rec.done = Boolean(body.done);
    const meta = cleanRecordMeta(body.meta); // v136 store on success for already-replays
    if (meta) rec.meta = meta;
    rec.leaseUntil = 0;
    rec.leaseId = '';
    await this.state.storage.put('record', rec);
    await this.extendAlarm(this.recordAlarmAt(body, now));
    return Response.json({ ok: true, steps: rec.steps });
  }

  async init(body, now) {
    const existing = await this.state.storage.get('round');
    if (existing) return Response.json({ error: 'round_exists' }, { status: 409 });
    const bank = await loadBank(this.env, now);
    const question = (body.mode === 'daily' ? bank.daily : bank.questions)
      .find((q) => q.id === body.questionId);
    if (!question) return Response.json({ error: 'question_not_found' }, { status: 404 });
    const state = createRoundState({ ...body, question, now });
    await this.state.storage.put('round', state);
    const keepUntil = state.mode === 'daily'
      ? Math.max(state.expiresAt, Number(state.dailyWindowExpiresAt) || 0) + 2 * 3600 * 1000
      : state.expiresAt + 2 * 3600 * 1000; // v139 covers the 60m Golden finish window + re-finish
    await this.extendAlarm(Math.max(now + 60_000, keepUntil));
    return Response.json(roundView(state, body.playerKey));
  }

  async save(round) { await this.state.storage.put('round', round); }

  view(round, body) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    return Response.json(roundView(round, body.playerKey));
  }

  async guess(round, body, now) {
    const p = round.players[body.playerKey];
    if (!p) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (now - p.lastGuessAt < 200) return Response.json({ error: 'too_fast' }, { status: 429 });
    // v139 no cap pre-check here: applyGuess recognises repeats
    // before the cap, so a repeat at the cap still resyncs.
    const bank = await loadBank(this.env, now);
    const out = applyGuess(round, body.playerKey, body.guess, bank.universe, now);
    if (out.error) return Response.json(out, { status: out.http || 400 });
    await this.save(round);
    return Response.json({ ...out, roundId: round.roundId });
  }

  async hint(round, body, now) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    const out = applyHint(round, body.playerKey, now, Math.random, String(body.questionId || ''), String(body.hintRequestId || '')); // v137 idempotent replay
    if (out.error) return Response.json(out, { status: out.http || 400 });
    await this.save(round);
    return Response.json({ ...out, roundId: round.roundId });
  }

  async next(round, body, now) {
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
    if (isSkip && (Number(round.skipsUsed) || 0) >= SPEED_SKIP_CAP) {
      return Response.json({ ...roundView(round, body.playerKey), error: 'skip_cap', skipsUsed: round.skipsUsed, level: round.level }, { status: 409 });
    }
    if (isSkip) round.skipsUsed = (Number(round.skipsUsed) || 0) + 1;
    const bank = await loadBank(this.env, now);
    const pool = bank.questions.filter((q) => (q.lang || 'ar') === round.lang);
    const level = Math.min(2, Math.floor((round.correctItems + p.found.length) / 10));
    const nextQ = pickSpeedQuestion(pool, round.usedIds, level, round.lastQuestionId);
    const advanced = advanceSpeedQuestion(round, nextQ);
    await this.save(round);
    if (!advanced) return Response.json({ error: 'pool_empty' }, { status: 409 });
    return Response.json({ ...roundView(round, body.playerKey), level: round.level });
  }

  async finish(round, body, now) {
    const p = round.players[body.playerKey];
    if (!p) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (!this.env.RESULT_SIGNING_SECRET) {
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
      // v137: an expired result token is re-minted on re-finish with
      // the SAME payload/jti (finishedAt preserved, only iat/exp move)
      // so a Daily finished yesterday-but-unrecorded can still record
      // on its window date instead of dying as bad_token. The record
      // lease ledger (same jti) still prevents double-counting.
      if (!p.resultPayload || Number(p.resultPayload.exp) <= now) {
        const base = p.resultPayload && typeof p.resultPayload === 'object'
          ? p.resultPayload
          : resultPayload(round, body.playerKey, Number(round.finishedAt) || now, revealAllowed);
        p.resultPayload = { ...base, iat: now, exp: now + RESULT_TOKEN_TTL_MS };
        p.resultToken = await signResult(p.resultPayload, this.env.RESULT_SIGNING_SECRET);
        await this.save(round);
      }
      // Reveal closes the round: answers are out.
      if (revealAllowed && !round.finished) {
        round.finished = true; round.finishedAt = now;
        await this.save(round);
      }
      return Response.json({
        roundId: round.roundId, items: revealAllowed ? revealItems(round) : [],
        revealed: revealAllowed,
        resultToken: p.resultToken, result: p.resultPayload,
        ...(round.mode === 'speed' ? speedTotals(round) : { score: p.score, found: p.found.length }),
      });
    }
    p.done = true;
    if (true) {
      round.finished = true;
      round.finishedAt = now;
    }
    const payload = resultPayload(round, body.playerKey, now, revealAllowed); // jti+exp inside
    p.resultPayload = payload;
    p.resultToken = await signResult(payload, this.env.RESULT_SIGNING_SECRET);
    await this.save(round);
    if (round.mode === 'daily' && round.dailyWindowId && p.uid) {
      await doCall(this.env, `daily-claim:${round.dailyWindowId}:${p.uid}`, '/claim-finish', {}).catch(() => {});
    }
    return Response.json({
      roundId: round.roundId,
      items: revealAllowed ? revealItems(round) : [],
      revealed: revealAllowed,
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
  const body = await readBody(request);
  const mode = String(body.mode || 'solo');
  if (!MODES.includes(mode)) return json(request, { error: 'bad_mode' }, 400);
  const lang = body.lang === 'en' ? 'en' : 'ar';
  const identity = await playerIdentity(request, env, true); // v137 fail-closed ban check for authenticated start (all modes)
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (rateLimited(`start:${ip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  if (rateLimited(`start-id:${identity.key}`, 20, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);

  if (mode === 'daily' && !identity.registered) {
    return json(request, { error: 'registered_only' }, 403);
  }
  const bank = await loadBank(env, now);
  // Server picks the question for EVERY mode. body.questionId is never
  // read: solo category/lang only, daily server-derived window pick,
  // golden server sequence.
  const win = mode === 'daily' ? baghdadDailyWindow(now) : null;
  const dailyWindowId = win ? win.id : '';
  const effectiveLang = lang;
  const question = selectStartQuestion(bank, {
    mode, lang: effectiveLang, category: String(body.category || 'gen').slice(0, 40),
    excludeIds: body.excludeIds, win,
  });
  if (!question) {
    return json(request, { error: 'no_questions' }, 404);
  }

  let roundId = randomRoundId();
  if (mode === 'daily') {
    const claim = await doCall(env, `daily-claim:${dailyWindowId}:${identity.uid}`, '/claim', {
      roundId, uid: identity.uid, windowExpiresAt: win.expiresAt,
    });
    if (!claim.body.ok) {
      // Resume the already-claimed round instead of minting a second attempt.
      const view = await doCall(env, `round:${claim.body.roundId}`, '/view', { playerKey: identity.key });
      if (view.status === 200 && !view.body.done) {
        return json(request, { ...view.body, resumed: true });
      }
      if (view.status === 200 && (view.body.needsFinish || view.body.needsRecord)) {
        // Done playing but finish/recording may never have landed (tab
        // died after finish, before record): hand the round back so the
        // client re-finishes (idempotent) and records score/board/streak
        // instead of already_played with nothing recorded (v108/v110).
        return json(request, { ...view.body, resumed: true });
      }
      if (view.status !== 404 || claim.body.finished) {
        return json(request, { error: 'already_played', dailyWindowId }, 409);
      }
      // Claim exists but round init never completed: create it now under
      // the claimed id instead of locking the player out of the window.
      roundId = claim.body.roundId;
    }
  }

  const init = await doCall(env, `round:${roundId}`, '/init', {
    roundId, mode, lang: effectiveLang,
    category: String(body.category || question.category).slice(0, 40),
    questionId: question.id,
    playerKey: identity.key, uid: identity.uid, guest: identity.guest,
    dailyWindowId,
    dailyWindowExpiresAt: win ? win.expiresAt : 0,
  });
  return json(request, init.body, init.status);
}

async function handleRoundAction(request, env, path, now) {
  const body = await readBody(request);
  const roundId = String(body.roundId || '');
  if (!/^[a-f0-9]{32}$/.test(roundId)) return json(request, { error: 'bad_round_id' }, 400);
  const identity = await playerIdentity(request, env, true); // v137 fail-closed ban check for authenticated actions
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (rateLimited(`guess:${ip}`, 240, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const out = await doCall(env, `round:${roundId}`, path, {
    ...body, playerKey: identity.key, uid: identity.uid, guest: identity.guest,
  });
  return json(request, out.body, out.status);
}

// POST /api/result/record {token} — consume the signed result (v137: streak computed server-side, body.streak ignored)
// token and write stats/boards as the verifier user. Until the live RTDB
// rules grant the verifier those writes (docs/FIREBASE_RULES.md v106
// delta), writes fail 503 record_unavailable with stepsDone=[] and the
// client falls back to its legacy direct writes, so recording never
// breaks during cutover. Partial failure reports stepsDone so the
// fallback/pending retry skips nodes already written.
async function handleRecord(request, env, now) {
  const body = await readBody(request);
  if (!env.RESULT_SIGNING_SECRET) return json(request, { error: 'signing_secret_missing' }, 500);
  const payload = await verifyResult(body.token, env.RESULT_SIGNING_SECRET, now);
  if (!payload || !payload.uid) return json(request, { ok: false, error: 'bad_token' }, 401);
  const identity = await playerIdentity(request, env, true); // ban check fail-closed
  if (identity.uid !== payload.uid) return json(request, { ok: false, error: 'bad_token' }, 401);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (rateLimited(`record:${identity.uid}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  if (rateLimited(`record-ip:${ip}`, 60, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  const plan = recordPlan(payload, identity.registered);
  const jtiName = `result-jti:${payload.jti}`;
  if (plan.skip) {
    // v137: do not swallow the end error — if the ledger write fails
    // the client must retry instead of believing it recorded.
    const endRes = await doCall(env, jtiName, '/record-end', { done: true, exp: payload.exp }).catch(() => null);
    if (!endRes || endRes.status !== 200) {
      return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
    }
    return json(request, { ok: true, skipped: plan.skip, stepsDone: [], streak: 0 });
  }
  if (!env.FIREBASE_DB_URL) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  const dbAuth = await getDbAuthToken(env, now).catch(() => '');
  if (!dbAuth) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  // v137 board name ONLY from the claimed username: canonical(username)
  // must equal the stored usernameKey AND usernames/<key> must belong
  // to this uid. prof.name / email prefix are never consulted (they
  // were unclaimed free text = impersonation). Else boards as لاعب.
  let name = 'لاعب';
  try {
    const prof = await dbGet(env, `players/${encodeURIComponent(payload.uid)}`, dbAuth);
    const candKey = prof && typeof prof.username === 'string' ? canonicalNameKey(prof.username) : '';
    let owner = null;
    if (candKey && prof.usernameKey === candKey) {
      owner = await dbGet(env, `usernames/${encodeURIComponent(candKey)}`, dbAuth);
    }
    name = boardNameFromProfile(prof, owner, payload.uid);
  } catch {
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  }
  const begin = await doCall(env, jtiName, '/record-begin', { exp: payload.exp }).catch(() => null);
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
        streak: beginMeta.streak, dailyBestStreak: beginMeta.dailyBestStreak,
        dailyFreezes: beginMeta.dailyFreezes, lastDailyDate: beginMeta.lastDailyDate,
      } : { streak: 0 }),
    });
  }
  if (begin.body.state === 'busy') return json(request, { ok: false, error: 'record_busy', stepsDone: begin.body.steps || [] }, 409);
  const leaseId = begin.body.leaseId || '';
  const doneSteps = new Set(begin.body.steps || []);
  const uid = encodeURIComponent(payload.uid);
  // v137: Daily boards/streak on the window date; body.streak ignored.
  const { day, week } = recordDayWeek(payload, now);
  let prevFound = 0, newFound = 0;
  let streak = beginMeta ? beginMeta.streak : 0;
  let dailyBestStreak = beginMeta ? beginMeta.dailyBestStreak : 0;
  let dailyFreezes = beginMeta ? beginMeta.dailyFreezes : 0;
  let lastDailyDate = beginMeta ? beginMeta.lastDailyDate : '';
  const statsWasDone = doneSteps.has('stats'); // v136 resume: totals only in stored meta
  if (statsWasDone && beginMeta) {
    prevFound = beginMeta.prevFound; newFound = beginMeta.newFound;
  }
  if (statsWasDone && plan.mode === 'daily' && !lastDailyDate) {
    // Legacy partial record (no meta, or pre-v137 meta without streak):
    // recover the computed streak from stats so the challenge row
    // does not board streak 0.
    try {
      const st = await dbGet(env, `players/${uid}/stats`, dbAuth);
      if (st && typeof st === 'object') {
        streak = Math.min(3650, Math.max(0, Math.round(Number(st.dailyStreak) || 0)));
        dailyBestStreak = Math.min(3650, Math.max(0, Math.round(Number(st.dailyBestStreak) || 0)));
        dailyFreezes = Math.min(3, Math.max(0, Math.round(Number(st.dailyFreezes) || 0)));
        lastDailyDate = /^\d{4}-\d{2}-\d{2}$/.test(String(st.lastDailyDate || '')) ? String(st.lastDailyDate) : '';
      }
    } catch {
      await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId }).catch(() => {});
      return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
    }
  }
  const metaNow = () => ({ name, prevFound, newFound, streak, dailyBestStreak, dailyFreezes, lastDailyDate });
  const jti = String(payload.jti || '');
  const writers = {
    stats: async () => {
      const statsRes = await dbTransactMarked(env, `players/${uid}/stats`, dbAuth, jti, (prev, marker) => {
        const out = nextStats(prev, {
          mode: plan.mode, score: plan.score, found: plan.found, day, now, jti: marker,
          perfect: plan.mode === 'daily' && plan.found >= Math.max(1, Math.min(10, Math.round(Number(payload.total) || 10))),
        });
        prevFound = out.prevFound; newFound = out.newFound;
        streak = out.streak; dailyBestStreak = out.dailyBestStreak;
        dailyFreezes = out.dailyFreezes; lastDailyDate = out.lastDailyDate;
        return out.value;
      });
      // v139 already-applied replay: transform never ran, recover
      // meta (found totals/streak) from the stamped stats node.
      if (statsRes && statsRes.appliedJti === jti && !prevFound && !newFound) {
        newFound = Math.max(0, Math.round(Number(statsRes.totalFound) || 0));
        prevFound = Math.max(0, newFound - plan.found);
        streak = Math.min(3650, Math.max(0, Math.round(Number(statsRes.dailyStreak) || 0)));
        dailyBestStreak = Math.min(3650, Math.max(0, Math.round(Number(statsRes.dailyBestStreak) || 0)));
        dailyFreezes = Math.min(3, Math.max(0, Math.round(Number(statsRes.dailyFreezes) || 0)));
        lastDailyDate = /^\d{4}-\d{2}-\d{2}$/.test(String(statsRes.lastDailyDate || '')) ? String(statsRes.lastDailyDate) : lastDailyDate;
      }
    },
    golden: () => dbTransactMarked(env, `leaderboardGolden/${uid}`, dbAuth, jti,
      (prev, marker) => nextGoldenRow(prev, { name, score: plan.score, now, jti: marker })),
    daily: () => dbTransactMarked(env, `leaderboardDaily/${day}/${uid}`, dbAuth, jti,
      (prev, marker) => nextPeriodRow(prev, { name, score: plan.score, now, jti: marker })),
    weekly: () => dbTransactMarked(env, `leaderboardWeekly/${week}/${uid}`, dbAuth, jti,
      (prev, marker) => nextPeriodRow(prev, { name, score: plan.score, now, jti: marker })),
    challenge: () => dbTransactMarked(env, `leaderboardChallenge/${payload.dailyWindowId}/${uid}`, dbAuth, jti,
      (prev, marker) => (prev ? null : {
        name, score: plan.score, found: plan.found,
        total: Math.max(1, Math.min(10, Math.round(Number(payload.total) || 10))),
        streak, submittedAt: now, // v137 computed streak, never body.streak
        ...(marker ? { appliedJti: marker } : {}),
      })),
  };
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
  } catch {
    clearInterval(heartbeat);
    await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp, leaseId }).catch(() => {});
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
  }
  clearInterval(heartbeat);
  const endRes = await doCall(env, jtiName, '/record-end', {
    done: true, exp: payload.exp, leaseId, meta: metaNow(),
  }).catch(() => null);
  if (!endRes || endRes.status !== 200) {
    // Writers all landed; only the done flag failed. Retry resumes,
    // skips every step, and re-ends — never double-counts.
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
  }
  return json(request, {
    ok: true, stepsDone: [...doneSteps], prevFound, newFound, name,
    streak, dailyBestStreak, dailyFreezes, lastDailyDate,
  });
}

export default {
  async fetch(request, env) {
    const now = Date.now();
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    try {
      if (url.pathname === '/api/health') {
        if (request.method !== 'GET') return json(request, { error: 'method_not_allowed' }, 405);
        const hip = request.headers.get('CF-Connecting-IP') || 'unknown';
        if (rateLimited(`health:${hip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
        // Surface bank source + verifier-auth status (booleans/counts only,
        // never secret values) so a silent static fallback is visible.
        try { await loadBank(env, now); } catch { /* health reports none */ }
        const h = getBankHealth();
        return json(request, {
          ok: h.bankSource !== 'none', service: 'sullam-verifier',
          bankSource: h.bankSource, verifierAuth: h.verifierAuth,
          questions: h.questions, daily: h.daily, categories: h.categories || 0,
          signingConfigured: Boolean(env.RESULT_SIGNING_SECRET),
        }, h.bankSource === 'none' ? 503 : 200);
      }
      if (request.method !== 'POST') return json(request, { error: 'method_not_allowed' }, 405);
      if (url.pathname === '/api/bank/titles') {
        // v137 titles require a signed-in player (guest counts): the
        // full title list is no longer an anonymous scrape surface.
        const titlesAuth = await authenticate(request, env, true); // v139 fail-closed ban check
        if (!titlesAuth) return json(request, { error: 'auth_required' }, 401);
        // Titles only — solo titles for category counts, and ONLY
        // today's Daily picks (v139: full daily pool titles leaked
        // future scheduled questions). Categories ride along from
        // RTDB so admin category edits reach the verifier path.
        const tip = request.headers.get('CF-Connecting-IP') || 'unknown';
        if (rateLimited(`titles:${tip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
        const bank = await loadBank(env, now);
        return json(request, {
          questions: bank.questions.map(publicQuestion),
          daily: todayDailyTitles(bank, now),
          categories: bank.categories || [],
        });
      }
      if (url.pathname === '/api/round/start') return await handleStart(request, env, now);
      if (url.pathname === '/api/round/guess') return await handleRoundAction(request, env, '/guess', now);
      if (url.pathname === '/api/round/hint') return await handleRoundAction(request, env, '/hint', now);
      if (url.pathname === '/api/round/next') return await handleRoundAction(request, env, '/next', now);
      if (url.pathname === '/api/round/finish') return await handleRoundAction(request, env, '/finish', now);
      if (url.pathname === '/api/result/record') return await handleRecord(request, env, now);
      if (url.pathname === '/api/result/verify') {
        const body = await readBody(request);
        if (!env.RESULT_SIGNING_SECRET) return json(request, { error: 'signing_secret_missing' }, 500);
        const payload = await verifyResult(body.token, env.RESULT_SIGNING_SECRET, now);
        if (!payload) return json(request, { ok: false }, 401);
        if (payload.uid) { // token bound to its player
          const identity = await playerIdentity(request, env);
          if (identity.uid !== payload.uid) return json(request, { ok: false }, 401);
        }
        const consumed = await doCall(env, `result-jti:${payload.jti}`, '/consume', { exp: payload.exp });
        if (!consumed.body.ok) return json(request, { ok: false, error: 'result_replayed' }, 401);
        return json(request, { ok: true, result: payload });
      }
      return json(request, { error: 'not_found' }, 404);
    } catch (e) {
      const http = (e && e.http) || 500;
      return json(request, { error: http < 500 ? e.message : 'internal' }, http);
    }
  },
};
