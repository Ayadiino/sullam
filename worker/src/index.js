// sullam verifier Worker — Phase 1.
// Answers/aliases/facts/validPool never leave the server in the verified
// path: clients get title/category/lang/total and submit guesses here.
// Round state lives in a Durable Object per round (strongly consistent
// attempts/score); daily claims in a DO per window+uid.
//
// Deploy notes, secrets and cutover: worker/README.md + docs/SERVER_VERIFIER.md
import {
  MAX_GUESSES_PER_ROUND, MODES, applyGuess, applyHint, advanceSpeedQuestion,
  baghdadDailyWindow, claimDecision, createRoundState, joinRoundState,
  baghdadDateKey, baghdadWeekKey, nextGoldenRow, nextPeriodRow, nextStats,
  parseJsonBody, pickSpeedQuestion, publicQuestion, recordPlan, resultPayload,
  canReveal, canRevealRoom, isRoomMember, roomAllDone, roomStartClaimDecision, revealItems, roomJoinError, roundNotFound, roundView, selectStartQuestion, signResult,
  speedFinishAllowed, speedTotals, verifyResult,
} from './core.js';
import { getBankHealth, getDbAuthToken, loadBank } from './bank.js';
import { verifyFirebaseToken } from './auth.js';

const ALLOWED_ORIGINS = new Set([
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
  if (declared > 2048) throw Object.assign(new Error('body_too_large'), { http: 413 });
  return parseJsonBody(await request.text()); // 2KB cap + strict JSON
}

const banCache = new Map();
async function dbGet(env, path, dbAuth) {
  // RTDB REST: Firebase ID tokens go in ?auth= (Authorization: Bearer is
  // for Google OAuth2 access tokens and is rejected for ID tokens, which
  // fail-closed every room start/join + daily ban check in v79).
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
  for (let attempt = 0; attempt < 4; attempt++) {
    const { value, etag } = await dbGetETag(env, path, dbAuth);
    const next = transform(value);
    if (next === null) return value;
    if (await dbPutIfMatch(env, path, dbAuth, next, etag)) return next;
  }
  throw Object.assign(new Error('db_write_conflict'), { http: 503 });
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
      const banned = (await dbGet(env, `players/${encodeURIComponent(auth.uid)}/banned`, dbAuth)) === true;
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
      if (url.pathname === '/room-start-peek') return this.roomStartPeek();
      if (url.pathname === '/room-start-claim') return this.roomStartClaim(body, now);
      if (url.pathname === '/room-start-release') return this.roomStartRelease(body);
      if (url.pathname === '/consume') return this.consume(body, now);
      if (url.pathname === '/record-begin') return this.recordBegin(body, now);
      if (url.pathname === '/record-step') return this.recordStep(body, now);
      if (url.pathname === '/record-end') return this.recordEnd(body, now);
      if (url.pathname === '/init') return this.init(body, now);
      const round = await this.state.storage.get('round');
      if (!round) return Response.json({ error: roundNotFound().error }, { status: 404 });
      if (url.pathname === '/meta') return Response.json({ roomCode: round.roomCode || '', mode: round.mode, joined: Boolean(round.players[body.playerKey]), finished: Boolean(round.finished), expiresAt: round.expiresAt });
      if (url.pathname === '/view') return this.view(round, body);
      if (url.pathname === '/join') return this.join(round, body);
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
    await this.state.storage.setAlarm(Math.max(now + 60_000, windowEnd + 2 * 3600 * 1000));
    return Response.json({ ...decision, finished: Boolean(existing && existing.finished) });
  }

  async claimFinish(body, now) {
    const existing = await this.state.storage.get('claim');
    if (!existing) return Response.json({ ok: false });
    existing.finished = true; existing.finishedAt = now;
    await this.state.storage.put('claim', existing);
    const windowEnd = Number(existing.windowExpiresAt) || now;
    await this.state.storage.setAlarm(Math.max(now + 60_000, windowEnd + 2 * 3600 * 1000));
    return Response.json({ ok: true });
  }

  // Room start claim: this DO is named room-start:<code>, so storage is
  // per-room and blockConcurrencyWhile serializes competing starts.
  async roomStartPeek() {
    const existing = await this.state.storage.get('roomStart');
    return Response.json(existing || {});
  }
  async roomStartClaim(body, now) {
    const existing = await this.state.storage.get('roomStart');
    const decision = roomStartClaimDecision(existing, body.roundId, now, Number(body.expiresAt) || now + 90_000, Boolean(body.force));
    if (decision.ok) {
      await this.state.storage.put('roomStart', { roundId: decision.roundId, hostUid: body.hostUid || '', at: now, expiresAt: decision.expiresAt });
      await this.state.storage.setAlarm(Math.max(now + 60_000, decision.expiresAt + 10 * 60_000));
    }
    return Response.json(decision);
  }
  async roomStartRelease(body) {
    const existing = await this.state.storage.get('roomStart');
    if (existing && existing.roundId === body.roundId) await this.state.storage.delete('roomStart');
    return Response.json({ ok: true });
  }

  async consume(body, now) {
    // Single-use result token: first verify wins, replay is rejected.
    // This DO is named result-jti:<jti>, so storage is per-token.
    const existing = await this.state.storage.get('consumed');
    if (existing) return Response.json({ ok: false, reason: 'replayed' }, { status: 401 });
    await this.state.storage.put('consumed', { at: now });
    await this.state.storage.setAlarm(Math.max(now + 60_000, Number(body.exp) || now + 3600_000));
    return Response.json({ ok: true });
  }

  // Server recording lease (v106): one recorder at a time per result
  // token; steps already written survive a failure so a retry resumes
  // instead of double-counting. Done = replay returns ok/already.
  async recordBegin(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (rec.done) return Response.json({ state: 'done', steps: rec.steps });
    if (rec.leaseUntil > now) return Response.json({ state: 'busy', steps: rec.steps });
    rec.leaseUntil = now + 30_000;
    await this.state.storage.put('record', rec);
    await this.state.storage.setAlarm(Math.max(now + 60_000, Number(body.exp) || now + 3600_000));
    return Response.json({ state: 'new', steps: rec.steps });
  }
  async recordStep(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    if (body.step && !rec.steps.includes(body.step)) rec.steps.push(String(body.step).slice(0, 20));
    rec.leaseUntil = now + 30_000;
    await this.state.storage.put('record', rec);
    return Response.json({ ok: true, steps: rec.steps });
  }
  async recordEnd(body, now) {
    const rec = (await this.state.storage.get('record')) || { steps: [], done: false, leaseUntil: 0 };
    rec.done = Boolean(body.done);
    rec.leaseUntil = 0;
    await this.state.storage.put('record', rec);
    await this.state.storage.setAlarm(Math.max(now + 60_000, Number(body.exp) || now + 3600_000));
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
      : state.expiresAt + 3600 * 1000;
    await this.state.storage.setAlarm(Math.max(now + 60_000, keepUntil));
    return Response.json(roundView(state, body.playerKey));
  }

  async save(round) { await this.state.storage.put('round', round); }

  view(round, body) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    return Response.json(roundView(round, body.playerKey));
  }

  async join(round, body) {
    const joinErr = roomJoinError(round, body.playerKey, Date.now());
    if (joinErr) return Response.json(joinErr, { status: joinErr.http });
    joinRoundState(round, body.playerKey, body.uid, body.guest);
    await this.save(round);
    return Response.json(roundView(round, body.playerKey));
  }

  async guess(round, body, now) {
    const p = round.players[body.playerKey];
    if (!p) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (now - p.lastGuessAt < 200) return Response.json({ error: 'too_fast' }, { status: 429 });
    if (p.guessCount >= MAX_GUESSES_PER_ROUND) return Response.json({ error: 'guess_cap' }, { status: 429 });
    const bank = await loadBank(this.env, now);
    const out = applyGuess(round, body.playerKey, body.guess, bank.universe, now);
    if (out.error) return Response.json(out, { status: out.http || 400 });
    await this.save(round);
    return Response.json({ ...out, roundId: round.roundId });
  }

  async hint(round, body, now) {
    if (!round.players[body.playerKey]) return Response.json({ error: 'round_not_found' }, { status: 404 });
    const out = applyHint(round, body.playerKey, now, Math.random, String(body.questionId || ''));
    if (out.error) return Response.json(out, { status: out.http || 400 });
    await this.save(round);
    return Response.json({ ...out, roundId: round.roundId });
  }

  async next(round, body, now) {
    if (round.mode !== 'speed') return Response.json({ error: 'not_speed' }, { status: 400 });
    if (body.playerKey !== round.hostKey) return Response.json({ error: 'round_not_found' }, { status: 404 });
    if (now >= round.expiresAt) return Response.json({ error: 'round_expired', expired: true }, { status: 409 });
    const p = round.players[body.playerKey];
    // Idempotent retry: asking to advance FROM a question the server
    // already advanced past (lost response) returns the current view
    // instead of question_not_done, which used to end the whole run.
    if (body.fromQuestionId && body.fromQuestionId !== round.questionId) {
      return Response.json({ ...roundView(round, body.playerKey), level: round.level, resynced: true });
    }
    const questionDone = p.found.length >= round.question.items.length || p.attempts <= 0;
    if (!questionDone) return Response.json({ ...roundView(round, body.playerKey), error: 'question_not_done', level: round.level }, { status: 409 });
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
    const expired = now >= round.expiresAt && (round.mode === 'speed' || round.mode === 'room');
    // Golden early-finish gate (v118): no token / finished flag before
    // the run ends (expiry or guess cap) — see speedFinishAllowed.
    if (!speedFinishAllowed(round, body.playerKey, now)) {
      return Response.json({ error: 'round_not_expired', expiresAt: round.expiresAt }, { status: 409 });
    }
    if ((round.mode === 'speed' || round.mode === 'room') && now > round.expiresAt + 10 * 60_000 && !p.resultToken) {
      return Response.json({ error: 'round_finished' }, { status: 409 });
    }
    // Room reveal gate: a player who finishes early must NOT receive the
    // answers while others still play (they could relay them). Items are
    // returned only when everyone is done or the timer expired.
    // revealAllowed, not canReveal: a same-name const shadows the imported
    // canReveal() in its own initializer (TDZ ReferenceError -> every
    // finish 500s, answers never reveal). v84 fix.
    const revealAllowed = body.reveal ? canReveal(round, body.playerKey, now, body.onlineKeys) : false;
    // Early finisher: mark done + issue result with revealed:false instead
    // of 403 before done (which left them not-done and blocked everyone).
    if (p.resultToken) {
      // Reveal closes the round (v107): answers are out, so a late joiner
      // must get round_finished instead of entering with fresh attempts.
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
    const allDone = roomAllDone(round, body.onlineKeys); // incl. expected not-yet-joined (v101)
    if (round.mode !== 'room' || allDone || expired || revealAllowed) {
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
  const identity = await playerIdentity(request, env, mode === 'room' || mode === 'daily');
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (rateLimited(`start:${ip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  if (rateLimited(`start-id:${identity.key}`, 20, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);

  if (mode === 'daily' && !identity.registered) {
    return json(request, { error: 'registered_only' }, 403);
  }
  if (mode === 'room' && !identity.uid) {
    return json(request, { error: 'auth_required' }, 401);
  }
  if (mode === 'room' && rateLimited(`room-start:${identity.uid}`, 10, 60_000, now)) {
    return json(request, { error: 'rate_limited' }, 429);
  }
  // Bind the server round to the real RTDB room when DB auth is available:
  // caller must be host, roster must meet the mode minimum. This stops
  // solo "room" rounds and most question rerolling. If DB auth is not
  // configured yet, fall back to client-declared visibility (documented).
  let roomVisibility = 'private';
  let roomLang = lang;
  let roomTimerSecs = 90;
  let roomExpectedKeys = [];
  if (mode === 'room') {
    // Fail closed: no DB auth / bad code / unverifiable room = no round.
    const code = String(body.roomCode || '');
    if (!/^SL[A-Z0-9]{6,8}$/.test(code)) return json(request, { error: 'bad_room_code' }, 400);
    if (!env.FIREBASE_DB_URL) return json(request, { error: 'room_check_failed' }, 503);
    const dbAuth = await getDbAuthToken(env, now).catch(() => '');
    if (!dbAuth) return json(request, { error: 'room_check_failed' }, 503);
    let room;
    try { room = await dbGet(env, `rooms/${encodeURIComponent(code)}`, dbAuth); }
    catch { return json(request, { error: 'room_check_failed' }, 503); }
    if (!room || room.hostUid !== identity.uid) return json(request, { error: 'not_room_host' }, 403);
    if (room.status !== 'lobby' && room.status !== 'finished') return json(request, { error: 'room_not_ready' }, 409);
    roomVisibility = room.visibility === 'public' ? 'public' : 'private';
    roomLang = room.lang === 'en' ? 'en' : 'ar'; // room's language, never the host body's
    roomTimerSecs = [60, 90, 120].includes(Number(room.timerSecs)) ? Number(room.timerSecs) : 90;
    roomExpectedKeys = Object.entries(room.players || {})
      .filter(([, pl]) => pl && pl.online !== false).map(([uid]) => `uid:${uid}`);
    const count = roomExpectedKeys.length; // ghosts (online:false) don't block min/cap
    const min = roomVisibility === 'public' ? 3 : 2;
    const cap = roomVisibility === 'public' ? 6 : 12;
    if (count < min || count > cap) return json(request, { error: 'room_not_ready' }, 409);
  }

  // Room start claim (v107): double-tap / second tab / lost-response
  // retry must resume the same round, never mint a second question.
  let roomClaimRoundId = '';
  let roomClaimName = '';
  if (mode === 'room') {
    const code = String(body.roomCode || '');
    roomClaimName = `room-start:${code}`;
    const peek = await doCall(env, roomClaimName, '/room-start-peek', {});
    let force = false;
    if (peek.body.roundId && Number(peek.body.expiresAt) > now) {
      const meta = await doCall(env, `round:${peek.body.roundId}`, '/meta', { playerKey: identity.key });
      if (meta.status === 200 && meta.body.finished) force = true; // early all-done: rematch may replace
      else if (meta.status === 404 && Number(peek.body.at) < now - 15_000) force = true; // init never landed
    }
    const candidate = randomRoundId();
    const claim = await doCall(env, roomClaimName, '/room-start-claim', {
      roundId: candidate, hostUid: identity.uid,
      expiresAt: now + roomTimerSecs * 1000 + 15_000, force,
    });
    if (!claim.body.ok) {
      // Another start won: return its round (poll briefly while its
      // /init is still in flight) instead of creating a rival round.
      for (let i = 0; i < 6; i += 1) {
        const view = await doCall(env, `round:${claim.body.roundId}`, '/view', { playerKey: identity.key });
        if (view.status === 200) return json(request, { ...view.body, resumed: true });
        await new Promise((r) => setTimeout(r, 300));
      }
      return json(request, { error: 'room_starting' }, 409);
    }
    roomClaimRoundId = candidate;
  }

  const bank = await loadBank(env, now);
  // Server picks the question for EVERY mode. body.questionId is never
  // read: solo category/lang only, daily server-derived window pick,
  // golden server sequence, room host cannot pick or reroll.
  const win = mode === 'daily' ? baghdadDailyWindow(now) : null;
  const dailyWindowId = win ? win.id : '';
  const effectiveLang = mode === 'room' ? roomLang : lang;
  const question = selectStartQuestion(bank, {
    mode, lang: effectiveLang, category: String(body.category || 'gen').slice(0, 40),
    excludeIds: body.excludeIds, win,
  });
  if (!question) {
    if (roomClaimRoundId) await doCall(env, roomClaimName, '/room-start-release', { roundId: roomClaimRoundId }).catch(() => {});
    return json(request, { error: 'no_questions' }, 404);
  }

  let roundId = roomClaimRoundId || randomRoundId();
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
    roomCode: mode === 'room' ? String(body.roomCode || '').slice(0, 16) : '',
    timerSecs: mode === 'room' ? roomTimerSecs : (Number(body.timerSecs) || 90),
    dailyWindowId,
    dailyWindowExpiresAt: win ? win.expiresAt : 0,
    visibility: roomVisibility,
    expectedKeys: roomExpectedKeys,
  });
  if (roomClaimRoundId && init.status !== 200) {
    await doCall(env, roomClaimName, '/room-start-release', { roundId: roomClaimRoundId }).catch(() => {});
  }
  return json(request, init.body, init.status);
}

async function handleRoundAction(request, env, path, now) {
  const body = await readBody(request);
  const roundId = String(body.roundId || '');
  if (!/^[a-f0-9]{32}$/.test(roundId)) return json(request, { error: 'bad_round_id' }, 400);
  const identity = await playerIdentity(request, env, path === '/join');
  if (path === '/join' && !identity.uid) return json(request, { error: 'auth_required' }, 401);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (rateLimited(`guess:${ip}`, 240, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
  if (path === '/join') {
    // Membership check: only RTDB room members (or roster) may join.
    const meta = await doCall(env, `round:${roundId}`, '/meta', { playerKey: identity.key });
    if (meta.status !== 200) return json(request, meta.body, meta.status);
    if (!meta.body.joined) {
      const code = String(meta.body.roomCode || '');
      if (!/^SL[A-Z0-9]{6,8}$/.test(code) || !env.FIREBASE_DB_URL) return json(request, { error: 'room_check_failed' }, 503);
      const dbAuth = await getDbAuthToken(env, now).catch(() => '');
      if (!dbAuth) return json(request, { error: 'room_check_failed' }, 503);
      let member = null, roster = null;
      try {
        member = await dbGet(env, `rooms/${encodeURIComponent(code)}/players/${encodeURIComponent(identity.uid)}`, dbAuth);
        if (!member) roster = await dbGet(env, `rooms/${encodeURIComponent(code)}/roster/${encodeURIComponent(identity.uid)}`, dbAuth);
      } catch { return json(request, { error: 'room_check_failed' }, 503); }
      if (!isRoomMember(member, roster)) return json(request, { error: 'not_room_member' }, 403);
    }
  }
  let onlineKeys;
  if (path === '/finish') {
    // Ghost exclusion from RTDB presence (server-read, not client-claimed).
    const meta = await doCall(env, `round:${roundId}`, '/meta', { playerKey: identity.key });
    const code = meta.status === 200 ? String(meta.body.roomCode || '') : '';
    if (/^SL[A-Z0-9]{6,8}$/.test(code) && env.FIREBASE_DB_URL) {
      const dbAuth = await getDbAuthToken(env).catch(() => '');
      if (dbAuth) {
        const players = await dbGet(env, `rooms/${encodeURIComponent(code)}/players`, dbAuth).catch(() => null);
        if (players) onlineKeys = Object.entries(players).filter(([, pl]) => pl && pl.online !== false).map(([uid]) => `uid:${uid}`);
      }
    }
  }
  const out = await doCall(env, `round:${roundId}`, path, {
    ...body, playerKey: identity.key, uid: identity.uid, guest: identity.guest, onlineKeys,
  });
  return json(request, out.body, out.status);
}

// POST /api/result/record {token, streak?} — consume the signed result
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
    await doCall(env, jtiName, '/record-end', { done: true, exp: payload.exp }).catch(() => {});
    return json(request, { ok: true, skipped: plan.skip, stepsDone: [] });
  }
  if (!env.FIREBASE_DB_URL) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  const dbAuth = await getDbAuthToken(env, now).catch(() => '');
  if (!dbAuth) return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  // Display name from the player's own profile (never client-supplied).
  let name = 'لاعب';
  try {
    const prof = await dbGet(env, `players/${encodeURIComponent(payload.uid)}`, dbAuth);
    const raw = prof && (prof.username || prof.name);
    if (raw) name = String(raw).replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'لاعب';
  } catch {
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [] }, 503);
  }
  const begin = await doCall(env, jtiName, '/record-begin', { exp: payload.exp });
  if (begin.body.state === 'done') return json(request, { ok: true, already: true, stepsDone: begin.body.steps || [] });
  if (begin.body.state === 'busy') return json(request, { ok: false, error: 'record_busy', stepsDone: begin.body.steps || [] }, 409);
  const doneSteps = new Set(begin.body.steps || []);
  const uid = encodeURIComponent(payload.uid);
  const day = baghdadDateKey(payload.finishedAt || now);
  const week = baghdadWeekKey(payload.finishedAt || now);
  const streak = Math.max(0, Math.min(3650, Math.round(Number(body.streak) || 0)));
  let prevFound = 0, newFound = 0;
  const writers = {
    stats: async () => {
      await dbTransact(env, `players/${uid}/stats`, dbAuth, (prev) => {
        const out = nextStats(prev, { mode: plan.mode, score: plan.score, found: plan.found, day, now });
        prevFound = out.prevFound; newFound = out.newFound;
        return out.value;
      });
    },
    golden: () => dbTransact(env, `leaderboardGolden/${uid}`, dbAuth,
      (prev) => nextGoldenRow(prev, { name, score: plan.score, now })),
    daily: () => dbTransact(env, `leaderboardDaily/${day}/${uid}`, dbAuth,
      (prev) => nextPeriodRow(prev, { name, score: plan.score, now })),
    weekly: () => dbTransact(env, `leaderboardWeekly/${week}/${uid}`, dbAuth,
      (prev) => nextPeriodRow(prev, { name, score: plan.score, now })),
    challenge: () => dbTransact(env, `leaderboardChallenge/${payload.dailyWindowId}/${uid}`, dbAuth,
      (prev) => (prev ? null : {
        name, score: plan.score, found: plan.found,
        total: Math.max(1, Math.min(10, Math.round(Number(payload.total) || 10))),
        streak, submittedAt: now,
      })),
  };
  try {
    for (const step of plan.steps) {
      if (doneSteps.has(step)) continue;
      await writers[step]();
      doneSteps.add(step);
      await doCall(env, jtiName, '/record-step', { step }).catch(() => {});
    }
  } catch {
    await doCall(env, jtiName, '/record-end', { done: false, exp: payload.exp }).catch(() => {});
    return json(request, { ok: false, error: 'record_unavailable', stepsDone: [...doneSteps] }, 503);
  }
  await doCall(env, jtiName, '/record-end', { done: true, exp: payload.exp }).catch(() => {});
  return json(request, { ok: true, stepsDone: [...doneSteps], prevFound, newFound, name });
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
          questions: h.questions, daily: h.daily,
          signingConfigured: Boolean(env.RESULT_SIGNING_SECRET),
        }, h.bankSource === 'none' ? 503 : 200);
      }
      if (request.method !== 'POST') return json(request, { error: 'method_not_allowed' }, 405);
      if (url.pathname === '/api/bank/titles') {
        // Titles only — category counts / daily title without any answers.
        const tip = request.headers.get('CF-Connecting-IP') || 'unknown';
        if (rateLimited(`titles:${tip}`, 30, 60_000, now)) return json(request, { error: 'rate_limited' }, 429);
        const bank = await loadBank(env, now);
        return json(request, {
          questions: bank.questions.map(publicQuestion),
          daily: bank.daily.map(publicQuestion),
        });
      }
      if (url.pathname === '/api/round/start') return await handleStart(request, env, now);
      if (url.pathname === '/api/round/join') return await handleRoundAction(request, env, '/join', now);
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
