// Pure round logic for the sullam verifier Worker. No network, no storage:
// index.js owns HTTP/auth/bank/DO persistence and calls these transitions.
// Scoring mirrors js/app.js today exactly:
//   rank 1 = 30, rank 2 = 20, ranks 3-10 = 10 (max 130/question)
//   room only: combo bonus min(10,(combo-1)*2) + speed min(5,floor(secsLeft/18))
//   attempts 5/question; real-but-wrong word costs 1, unrecognized is free
//   hints: max 3 (room: 1), -50 points, requires score >= 50
//   Golden Minute: 60s continuous run, next question on finish/exhaust,
//   difficulty level rises every 10 correct, wrong answers cost no time.
import { buildUniverse, isRealWord, matchesAnswer } from './validation.js';

export const MODES = ['solo', 'daily', 'speed', 'room'];
export const ATTEMPTS_PER_QUESTION = 5;
export const HINT_COST = 50;
export const SPEED_RUN_MS = 60_000;
export const MAX_GUESSES_PER_ROUND = 60; // incl. unrecognized: oracle cap
export const MAX_GUESS_CHARS = 120;
export const MAX_BODY_BYTES = 2048;
export const RESULT_TOKEN_TTL_MS = 5 * 60_000;

export function toList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((v) => v !== null && v !== undefined);
  if (typeof raw === 'object') {
    return Object.entries(raw)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => (typeof v === 'object' && !Array.isArray(v) ? { ...v, _key: k } : v));
  }
  return [];
}

// Same normalization contract as js/app.js normalizeQuestion().
export function normalizeQuestion(raw, fallbackKey) {
  if (!raw || typeof raw !== 'object') return null;
  const items = toList(raw.items)
    .filter((it) => it && typeof it === 'object' && String(it.name || '').trim())
    .slice(0, 200)
    .map((it, idx) => ({
      rank: Number(it.rank) || idx + 1,
      name: String(it.name || '').trim().slice(0, 120),
      aliases: toList(it.aliases).slice(0, 20).map((a) => String(a).trim().slice(0, 120)).filter(Boolean),
      fact: String(it.fact || '').trim().slice(0, 500),
    }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 10)
    .map((it, idx) => ({ ...it, rank: idx + 1 }));
  const title = String(raw.title || '').trim().slice(0, 200);
  if (!title || !items.length) return null;
  const rawLang = String(raw.lang || '').trim().toLowerCase();
  const diff = (raw.difficulty == null || raw.difficulty === '') ? NaN : Number(raw.difficulty);
  return {
    id: String(raw.id || fallbackKey || '').trim().slice(0, 80),
    category: String(raw.category || 'gen').trim().slice(0, 40),
    lang: (rawLang === 'ar' || rawLang === 'en') ? rawLang : (/[؀-ۿ]/.test(title) ? 'ar' : 'en'),
    title,
    date: raw.date ? String(raw.date).trim().slice(0, 10) : '',
    difficulty: Number.isFinite(diff) ? Math.max(-10, Math.min(10, diff)) : undefined,
    items,
    validPool: toList(raw.validPool).slice(0, 200).map((v) => String(v).trim().slice(0, 120)).filter(Boolean),
  };
}

export function normalizeBank({ questions, daily }) {
  // RTDB key is canonical (admin forces id = key); a record whose embedded
  // id disagrees with its key is canonicalised to the key.
  const canon = (q) => {
    const n = normalizeQuestion(q, q && q._key);
    if (n && q && q._key) n.id = String(q._key).slice(0, 80);
    return n;
  };
  const qs = toList(questions).map(canon).filter(Boolean);
  const ds = toList(daily).map(canon).filter(Boolean)
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
  return { questions: qs, daily: ds, universe: buildUniverse([...qs, ...ds]) };
}

// What the browser may see before guessing: no names/aliases/facts/validPool.
export function publicQuestion(q) {
  return {
    id: q.id,
    title: q.title,
    category: q.category,
    lang: q.lang,
    total: q.items.length,
    ranks: q.items.map((it) => it.rank),
  };
}

export function baghdadDailyWindow(nowMs) {
  // 24-hour Daily: one window per Baghdad day (midnight to midnight).
  // Id keeps the -0 suffix for RTDB rules/regex compatibility.
  const baghdad = new Date(nowMs + 3 * 3600 * 1000);
  const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth() + 1).padStart(2, '0')}-${String(baghdad.getUTCDate()).padStart(2, '0')}`;
  const nextDayBaghdadMs = Date.UTC(
    baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate() + 1, 0, 0, 0
  );
  return {
    id: `${date}-0`,
    date,
    slot: 0,
    expiresAt: nowMs + Math.max(0, nextDayBaghdadMs - baghdad.getTime()),
  };
}

// Same deterministic Daily pick as js/app.js pickTodayDailyQuestion().
export function pickDailyQuestion(dailyPool, win, lang) {
  const pool0 = dailyPool.filter((q) => (q.lang || 'ar') === lang);
  if (!pool0.length) return null;
  if (win.slot === 0) {
    const scheduled = pool0.find((q) => q.date === win.date);
    if (scheduled) return scheduled;
  }
  const unscheduled = pool0.filter((q) => !q.date);
  const pool = unscheduled.length ? unscheduled : pool0;
  const seed = parseInt(win.date.replace(/-/g, ''), 10) * 3 + win.slot;
  return pool[seed % pool.length];
}

export function speedDifficulty(q) {
  if (typeof q.difficulty === 'number') return q.difficulty;
  const items = q.items || [];
  if (!items.length) return 0;
  return -(items.reduce((s, it) => s + ((it.aliases || []).length), 0) / items.length);
}

export function pickSpeedQuestion(pool, usedIds, level, lastId, rand = Math.random) {
  let candidates = pool.filter((q) => !usedIds.includes(q.id));
  if (!candidates.length) {
    candidates = pool.filter((q) => q.id !== lastId);
    if (!candidates.length) candidates = pool;
  }
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => speedDifficulty(a) - speedDifficulty(b));
  const third = Math.max(1, Math.floor(sorted.length / 3));
  const start = Math.min(sorted.length - third, level * third);
  const windowQs = sorted.slice(start, start + third);
  return windowQs[Math.floor(rand() * windowQs.length)];
}

function freshPlayer() {
  return {
    score: 0, combo: 0, attempts: ATTEMPTS_PER_QUESTION,
    found: [], hinted: [], hintsUsed: 0, done: false,
    guessCount: 0, lastGuessAt: 0,
  };
}

// Round state stored ONLY server-side (Durable Object). `question` holds the
// full answer snapshot; it is never serialized to the client except found
// items and the final reveal.
export function createRoundState({ roundId, mode, lang, category, question, playerKey, uid, guest, roomCode, timerSecs, dailyWindowId, dailyWindowExpiresAt, visibility, now }) {
  const isSpeed = mode === 'speed';
  const isRoom = mode === 'room';
  return {
    roundId, mode, lang, category: category || question.category,
    question, questionId: question.id,
    hostKey: playerKey, roomCode: roomCode || '',
    visibility: visibility === 'public' ? 'public' : 'private',
    timerSecs: isRoom ? ([60, 90, 120].includes(timerSecs) ? timerSecs : 90) : 0,
    dailyWindowId: dailyWindowId || '',
    startedAt: now,
    dailyWindowExpiresAt: mode === 'daily' ? (Number(dailyWindowExpiresAt) || 0) : 0,
    expiresAt: isSpeed ? now + SPEED_RUN_MS
      : isRoom ? now + ([60, 90, 120].includes(timerSecs) ? timerSecs : 90) * 1000
      : mode === 'daily' && Number(dailyWindowExpiresAt) > now ? Number(dailyWindowExpiresAt)
      : now + 2 * 3600 * 1000, // solo: generous idle expiry
    players: { [playerKey]: { ...freshPlayer(), uid: uid || '', guest: Boolean(guest) } },
    // Golden Minute run totals (mode 'speed' only)
    usedIds: [question.id], lastQuestionId: question.id,
    questionsDone: 0, correctItems: 0, level: 0, runHintsUsed: 0,
    finished: false, finishedAt: 0, resultToken: '',
  };
}

export function joinRoundState(state, playerKey, uid, guest) {
  if (!state.players[playerKey]) {
    state.players[playerKey] = { ...freshPlayer(), uid: uid || '', guest: Boolean(guest) };
  }
  return state.players[playerKey];
}

function playerView(state, p) {
  return {
    score: p.score,
    found: p.found.length,
    attemptsLeft: p.attempts,
    hintsUsed: state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed,
    done: p.done || state.finished,
    total: state.question.items.length,
  };
}

export function roundView(state, playerKey) {
  const p = state.players[playerKey];
  return {
    roundId: state.roundId,
    mode: state.mode,
    question: publicQuestion(state.question),
    expiresAt: state.expiresAt,
    startedAt: state.startedAt,
    serverNow: Date.now(),
    dailyWindowId: state.dailyWindowId || undefined,
    foundItems: p ? p.found.map((i) => ({
      rank: state.question.items[i].rank,
      name: state.question.items[i].name,
      fact: state.question.items[i].fact || '',
    })) : [],
    ...(p ? playerView(state, p) : {}),
  };
}

// Returns {status, body} style result; mutates state. Caller persists.
export function applyGuess(state, playerKey, rawGuess, universe, now) {
  const p = state.players[playerKey];
  if (!p) return { error: 'not_joined', http: 403 };
  if (state.finished) return { error: 'round_finished', http: 409 };
  if (now >= state.expiresAt && state.mode !== 'solo') {
    return { error: 'round_expired', http: 409, expired: true };
  }
  if (p.done || p.attempts <= 0 || p.found.length >= state.question.items.length) {
    return { error: 'player_done', http: 409 };
  }
  const raw = String(rawGuess || '').trim();
  if (!raw) return { error: 'empty_guess', http: 400 };
  if (raw.length > MAX_GUESS_CHARS) return { error: 'guess_too_long', http: 400 };
  if (p.guessCount >= MAX_GUESSES_PER_ROUND) return { error: 'guess_cap', http: 429 };
  p.guessCount += 1;
  p.lastGuessAt = now;

  const items = state.question.items;
  let idx = items.findIndex((it) => matchesAnswer(raw, it, true));
  if (idx === -1) idx = items.findIndex((it) => matchesAnswer(raw, it));

  if (idx !== -1) {
    if (p.found.includes(idx)) {
      return { result: 'already_found', rank: items[idx].rank, scoreDelta: 0, ...playerView(state, p) };
    }
    p.found.push(idx);
    p.combo += 1;
    let pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
    let comboBonus = 0, speedBonus = 0;
    if (state.mode === 'room') {
      comboBonus = Math.min(10, (p.combo - 1) * 2);
      const secsLeft = Math.max(0, Math.ceil((state.expiresAt - now) / 1000));
      speedBonus = Math.min(5, Math.floor(secsLeft / 18));
      pts += comboBonus + speedBonus;
    }
    p.score += pts;
    const questionDone = p.found.length >= items.length;
    if (questionDone && state.mode !== 'speed') p.done = true;
    return {
      result: 'correct', rank: items[idx].rank, name: items[idx].name,
      fact: items[idx].fact || '', scoreDelta: pts, comboBonus, speedBonus,
      questionDone, ...playerView(state, p),
    };
  }

  if (!isRealWord(raw, state.question, universe)) {
    return { result: 'unrecognized', scoreDelta: 0, ...playerView(state, p) };
  }

  p.attempts -= 1;
  p.combo = 0;
  const questionDone = p.attempts <= 0;
  if (questionDone && state.mode !== 'speed') p.done = true;
  return {
    result: 'close-wrong', scoreDelta: 0, questionDone,
    ...playerView(state, p),
  };
}

export function applyHint(state, playerKey, now, rand = Math.random) {
  const p = state.players[playerKey];
  if (!p) return { error: 'not_joined', http: 403 };
  if (state.finished) return { error: 'round_finished', http: 409 };
  if (now >= state.expiresAt && state.mode !== 'solo') {
    return { error: 'round_expired', http: 409, expired: true };
  }
  if (p.done || p.attempts <= 0 || p.found.length >= state.question.items.length) {
    return { error: 'player_done', http: 409 };
  }
  const cap = state.mode === 'room' ? 1 : 3;
  const used = state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed;
  if (used >= cap) return { error: 'hint_cap', http: 409, hintsUsed: used };
  if (p.score < HINT_COST) return { error: 'hint_needs_50', http: 409, score: p.score };
  const missing = state.question.items
    .map((it, i) => ({ it, i }))
    .filter((x) => !p.found.includes(x.i) && !p.hinted.includes(x.i));
  if (!missing.length) return { error: 'nothing_to_hint', http: 409 };
  const pick = missing[Math.floor(rand() * missing.length)];
  p.hinted.push(pick.i);
  p.hintsUsed += 1;
  if (state.mode === 'speed') state.runHintsUsed += 1;
  p.score -= HINT_COST;
  p.combo = 0;
  const firstLetter = pick.it.name.replace(/^ال/, '')[0] || '';
  return {
    rank: pick.it.rank, firstLetter, fact: pick.it.fact || '',
    scoreDelta: -HINT_COST, ...playerView(state, p),
  };
}

// Golden Minute: fold current question into run totals and load the next.
export function advanceSpeedQuestion(state, nextQuestion) {
  const p = state.players[state.hostKey];
  state.questionsDone += 1;
  state.correctItems += p.found.length;
  state.level = Math.min(2, Math.floor(state.correctItems / 10));
  if (!nextQuestion) return false;
  state.question = nextQuestion;
  state.questionId = nextQuestion.id;
  state.lastQuestionId = nextQuestion.id;
  if (!state.usedIds.includes(nextQuestion.id)) state.usedIds.push(nextQuestion.id);
  const keepScore = p.score;
  const keepHints = state.runHintsUsed;
  const keepGuesses = p.guessCount; // oracle cap is per RUN, not per question
  Object.assign(p, freshPlayer(), { score: keepScore, hintsUsed: keepHints, guessCount: keepGuesses, uid: p.uid, guest: p.guest });
  return true;
}

export function speedTotals(state) {
  const p = state.players[state.hostKey];
  return {
    score: p.score,
    found: state.correctItems + p.found.length,
    questions: state.questionsDone + 1,
  };
}

// Reveal/finish payload: full items only now that the round is over for
// this player (or everyone, in rooms — enforced by caller).
export function revealItems(state) {
  return state.question.items.map((it) => ({ rank: it.rank, name: it.name, fact: it.fact || '' }));
}

export function resultPayload(state, playerKey, now) {
  const p = state.players[playerKey];
  const totals = state.mode === 'speed'
    ? speedTotals(state)
    : { score: p.score, found: p.found.length, questions: 1 };
  return {
    v: 1,
    roundId: state.roundId,
    mode: state.mode,
    uid: p.uid || '',
    guest: Boolean(p.guest),
    score: totals.score,
    found: totals.found,
    total: state.question.items.length,
    questionId: state.questionId,
    dailyWindowId: state.dailyWindowId || '',
    roomCode: state.roomCode || '',
    visibility: state.visibility || '',
    playerCount: Object.keys(state.players).length,
    finishedAt: now,
    iat: now,
    exp: now + RESULT_TOKEN_TTL_MS,
    jti: `${state.roundId}:${playerKey}`,
  };
}

const enc = new TextEncoder();
function b64url(bytes) {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signResult(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function verifyResult(token, secret, now = Date.now()) {
  const raw = String(token || '');
  if (!raw || raw.length > 4096) return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify('HMAC', key, b64urlDecode(sig), enc.encode(body));
  if (!ok) return null; // subtle.verify is constant-time
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))); } catch { return null; }
  if (!payload || typeof payload !== 'object') return null;
  if (!payload.jti || !payload.mode || !Number.isFinite(payload.exp)) return null;
  if (payload.exp <= now || payload.exp - (payload.iat || 0) > RESULT_TOKEN_TTL_MS + 60_000) return null;
  return payload;
}

// --- Phase 1.1 pure helpers (unit-tested, used by index.js) ---

// Server-side question selection. Deliberately has NO questionId input:
// a client-supplied questionId is ignored by construction.
export function selectStartQuestion(bank, { mode, lang, category, excludeIds, win, rand = Math.random }) {
  if (mode === 'daily') return pickDailyQuestion(bank.daily, win, lang);
  if (mode === 'speed') {
    return pickSpeedQuestion(bank.questions.filter((q) => (q.lang || 'ar') === lang), [], 0, '', rand);
  }
  let pool = bank.questions.filter((q) => (q.lang || 'ar') === lang);
  if (mode === 'solo') {
    pool = pool.filter((q) => q.category === (category || 'gen'));
    const exclude = new Set((Array.isArray(excludeIds) ? excludeIds : []).slice(0, 100).map(String));
    const fresh = pool.filter((q) => !exclude.has(q.id));
    if (fresh.length) pool = fresh;
  }
  return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
}

// Daily claim decision: first start claims; repeat start resumes same round.
export function claimDecision(existing, roundId) {
  if (!existing) return { ok: true, roundId, resumed: false };
  return { ok: false, reason: 'already_claimed', roundId: existing.roundId, resumed: true };
}

// Single-use result-token consumption against a Map-like store
// (DO storage in production, Map in tests). Returns true exactly once.
export function consumeJti(seen, jti, exp, now) {
  for (const [k, v] of seen) if (v <= now) seen.delete(k);
  if (!jti || seen.has(jti)) return false;
  seen.set(jti, exp);
  return true;
}

// Uniform round-access error: not-found and not-owner are indistinguishable.
export function roundNotFound() {
  return { error: 'round_not_found', http: 404 };
}

// Strict JSON body parse with size cap; throws {http} errors, no stack leak.
export function parseJsonBody(text) {
  if (typeof text !== 'string' || text.length > MAX_BODY_BYTES) {
    throw Object.assign(new Error('body_too_large'), { http: 413 });
  }
  let body;
  try { body = JSON.parse(text || '{}'); } catch {
    throw Object.assign(new Error('bad_json'), { http: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('bad_json'), { http: 400 });
  }
  return body;
}

export const ROOM_JOIN_CAP = 12;
// Room membership proof for worker join: RTDB players node OR host-written
// roster. Either alone suffices — a denied/failed roster write must not
// lock out lobby members (and vice versa after disconnect removal).
export function isRoomMember(memberNode, rosterNode) {
  return Boolean(memberNode) || rosterNode === true;
}
// Room join gate (pure): existing players always rejoin/resume; new
// players only before expiry and under the cap.
export function roomJoinError(state, playerKey, now) {
  if (state.mode !== 'room') return { error: 'not_a_room_round', http: 400 };
  const existing = Boolean(state.players[playerKey]);
  if (!existing && state.finished) return { error: 'round_finished', http: 409 };
  // NOTE: all existing players being done must NOT lock out lobby members
  // whose join request arrives after a fast host finished (owner bug:
  // host enters, everyone else stranded). Reveal gate protects answers.
  // Existing players may rejoin/resume after expiry to finish/reveal;
  // new players may not enter an expired round with fresh attempts.
  if (!existing && now >= state.expiresAt) return { error: 'round_expired', http: 409 };
  const cap = state.visibility === 'public' ? 6 : ROOM_JOIN_CAP;
  if (!existing && Object.keys(state.players).length >= cap) {
    return { error: 'room_full', http: 409 };
  }
  return null;
}
// Room reveal gate (pure): answers only when everyone else is done or
// the timer expired — an early finisher must not relay answers.
export function canRevealRoom(state, playerKey, now, onlineKeys) {
  if (state.mode !== 'room') return true;
  if (now >= state.expiresAt) return true;
  // Ghosts (RTDB online:false, passed server-side as onlineKeys) must not
  // block reveal for everyone still present.
  const online = Array.isArray(onlineKeys) && onlineKeys.length ? new Set(onlineKeys) : null;
  return Object.entries(state.players)
    .every(([k, pl]) => k === playerKey || pl.done || (online && !online.has(k)));
}

// Solo/daily reveal-farming gate: surrendering early must not extract the
// bank. Items only when attempts exhausted, all found, or (room/speed)
// timer expired. Room additionally uses canRevealRoom.
export function canReveal(state, playerKey, now, onlineKeys) {
  const p = state.players[playerKey];
  if (!p) return false;
  if (state.mode === 'room') return canRevealRoom(state, playerKey, now, onlineKeys);
  if (state.mode === 'speed') return now >= state.expiresAt || state.finished;
  // Daily surrender reveals (owner decision v94): attempt is consumed
  // for the day, so the player sees answers and cannot replay.
  if (state.mode === 'daily') return true;
  return p.attempts <= 0 || p.found.length >= state.question.items.length;
}
