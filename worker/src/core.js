// Pure round logic for the sullam verifier Worker. No network, no storage:
// index.js owns HTTP/auth/bank/DO persistence and calls these transitions.
// Scoring mirrors js/app.js today exactly:
//   rank 1 = 30, rank 2 = 20, ranks 3-10 = 10 (max 130/question)
//   attempts 5/question; real-but-wrong word costs 1, unrecognized is free
//   hints: max 3, -20 points, requires score >= 20
//   Golden Minute: 60s continuous run, next question on finish/exhaust,
//   difficulty level rises every 10 correct, wrong answers cost no time.
import { buildUniverse, canonical, isRealWord, matchesAnswer } from './validation.js';

export const MODES = ['solo', 'daily', 'speed'];
export const ATTEMPTS_PER_QUESTION = 5;
export const HINT_COST = 20;
export const SPEED_RUN_MS = 60_000;
export const MAX_GUESSES_PER_ROUND = 60; // oracle cap: unrecognized/wrong count; Golden correct guesses excluded (v113)
export const MAX_GUESS_CHARS = 120;
export const MAX_BODY_BYTES = 8192; // v136: 100 excludeIds alone exceeded 2KB and 413'd solo start
export const RESULT_TOKEN_TTL_MS = 30 * 60_000; // replay is consume-guarded; 30m lets a pending record retry server-side

// --- v137 claimed-username identity ---
// Canonical username key: the ONLY identity a board name may come from.
// NFKC + Latin accent fold, strip tatweel/diacritics/invisibles, Arabic
// letter folds, lowercase, strip every non letter/digit. A letter from
// any script other than Latin/Arabic rejects the whole name ('') so
// lookalike-script impersonation (Cyrillic аdmin) cannot claim a key
// that merely looks like someone else's. Mirrored in js/multiplayer.js
// usernameKey(); keep the two in sync.
const NAME_KEY_CHARSET = /^[a-z0-9\u0621-\u064A\u066E-\u06D3\u06FA-\u06FC\u06FF]+$/;
export function canonicalNameKey(raw) {
  let s = String(raw || '').normalize('NFKC').normalize('NFD')
    .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .normalize('NFC')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
    .toLowerCase();
  // Reject non-Latin/Arabic/digit scripts outright (before stripping,
  // so a foreign letter cannot hide inside an otherwise clean key).
  for (const ch of s) {
    if (/\p{L}/u.test(ch) && !NAME_KEY_CHARSET.test(ch)) return '';
  }
  return s.replace(/[^a-z0-9\u0621-\u064A\u066E-\u06D3\u06FA-\u06FC\u06FF]/g, '');
}
const RESERVED_NAME_KEYS = new Set(['admin','administrator','sullam','ayadiino','support','moderator','mod','owner','system','official','guest','player','ادمن','المشرف','الدعم','سلم','ضيف','لاعب']);
// v139: reserved as a SUBSTRING too (xadminx, sullamking) for words long
// enough not to false-positive ('mod' stays exact-only: modern/mohammed).
const RESERVED_CONTAINS = [...RESERVED_NAME_KEYS].filter((w) => w.length >= 4);
// v139 offensive board-name filter, mirrored from js/multiplayer.js
// isOffensiveName: unambiguous substrings + whole-segment short words +
// religion+hostility. Board names come only from claimed usernames, but
// a claim made before a filter existed (or via direct RTDB writes under
// older rules) must still never board.
const OFFENSIVE_SUBSTRINGS = ['fuck','bitch','bastard','whore','slut','cunt','pussy','asshole','bullshit','shithole','motherfuck','faggot','nigger','nigga','porn','pedophile','paedophile','terrorist','rapist','sharmout','sharmuta','qahba','kahba','manyouk','manyuk','khaneeth','ibnalkalb','شرموط','قحبه','عاهره','منيوك','خنيث','لواطي','طيز','كسامك','كساختك','ابنالكلب','ابنالحمار','ياكلب','ياحمار','ينيك'];
const OFFENSIVE_SEGMENTS = new Set(['ass','sex','cum','tit','tits','dick','cock','shit','piss','fck','btch','rape','nazi','hitler','kalb','himar','teez','tiz','كس','زب','عير','نيك','كلب','حمار','غبي','احمق','وسخ','قذر','حقير','سافل','منحط','تافه','خنزير','قرد','زباله','خره','خرا','قحبه','شرموطه','عاهره']);
const NAME_ALLOW_SEGMENTS = new Set(['scunthorpe','essex','sexton','cumberland','hassan','kassem','qassem','assassin','mashita','dickens','cockburn','titus','analysis','grape','shiitake','زبير','نيكولاس','كساب']);
const RELIGION_TERMS = ['allah','islam','muhammad','mohammed','muslim','quran','prophet','الله','الاسلام','اسلام','النبي','محمد','القران','الرسول','مسلم'];
const HOSTILE_TERMS = ['fuck','hate','kill','anti','stupid','shit','bitch','dog','pig','death','burn','bomb','terror','ضد','عدو','يكره','كاره','اهانه','اساءه','قتل','حرق','كلب','حمار','غبي','وسخ','قذر','حقير','تافه','خنزير'];
const RELIGION_INSULT_PHRASES = ['سبالله','سبالنبي','شتمالله','لعنالله','لعنالنبي','كفربالله','ضدالاسلام','عدوالاسلام','يكرهالاسلام','اهانهالاسلام','اساءهالاسلام','ضدالنبي','عدوالنبي','fuckallah','fuckislam','fuckmuhammad','fuckmuslim','antiislam','antimuslim','hateislam','killmuslim'];
export function isOffensiveName(raw) {
  const norm = String(raw || '').normalize('NFKC').toLowerCase()
    .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't').replace(/\$/g, 's');
  const segments = norm.replace(/[^a-z0-9؀-ۿ]+/g, ' ').split(' ')
    .filter(Boolean).map((x) => x.replace(/(.)\1{2,}/g, '$1'));
  if (!segments.length) return false;
  if (segments.some((x) => OFFENSIVE_SEGMENTS.has(x))) return true;
  const joined = segments.filter((x) => !NAME_ALLOW_SEGMENTS.has(x)).join('');
  if (OFFENSIVE_SUBSTRINGS.some((w) => joined.includes(w))) return true;
  if (RELIGION_INSULT_PHRASES.some((w) => joined.includes(w))) return true;
  return RELIGION_TERMS.some((w) => joined.includes(w))
    && HOSTILE_TERMS.some((w) => joined.includes(w));
}
const leetDecode = (k) => k.replace(/0/g,'o').replace(/[1!|]/g,'i').replace(/3/g,'e').replace(/4/g,'a').replace(/5/g,'s').replace(/7/g,'t').replace(/8/g,'b');
// Reserved even with leet substitutions and/or trailing digits:
// admin, adm1n, 4dmin, admin123, ادمن٩٩ all count as reserved.
export function isReservedNameKey(key) {
  const k = String(key || '');
  if (!k) return true;
  const noTrail = k.replace(/\d+$/, '');
  const leetL = (v) => leetDecode(v.replace(/1/g, 'l')); // su11am -> sullam
  const variants = [k, noTrail, leetDecode(k), leetDecode(noTrail), leetL(k), leetL(noTrail)];
  return variants.some((c) => RESERVED_NAME_KEYS.has(c))
    || variants.some((c) => RESERVED_CONTAINS.some((w) => c.includes(w))); // v139 contains
}
// Board display name (v137): ONLY the claimed username, and only when
// canonical(username) === stored usernameKey AND usernames/<key> is
// owned by this uid. Never prof.name, never an email prefix: both are
// unclaimed free text and were the impersonation hole. Anything else
// boards as لاعب.
export function boardNameFromProfile(prof, ownerUid, uid) {
  if (!prof || typeof prof.username !== 'string' || !uid) return 'لاعب';
  const key = canonicalNameKey(prof.username);
  if (key.length < 2 || key.length > 40 || isReservedNameKey(key) || isOffensiveName(prof.username)) return 'لاعب'; // v139 offensive/reserved-contains never boards
  if (prof.usernameKey !== key) return 'لاعب';
  if (ownerUid !== uid) return 'لاعب';
  const display = prof.username.normalize('NFKC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return display || 'لاعب';
}
export const SPEED_SKIP_CAP = 5; // v137 Golden skips per run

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
  return pool[dailyPickHash(win.date, lang, win.slot) % pool.length];
}

// v136 FNV-1a hash of date+lang+slot — identical to js/app.js
// pickTodayDailyQuestion(). Old YYYYMMDD*3 seed collapsed to index 0
// whenever the pool size was divisible by 3 (slot is 0).
export function dailyPickHash(date, lang, slot) {
  const s = `${date}:${lang || 'ar'}:${slot || 0}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

// v139 titles endpoint: ONLY today's Daily picks (ar+en) leave the
// server — the full daily pool titles were a future-question scrape.
export function todayDailyTitles(bank, now = Date.now()) {
  const win = baghdadDailyWindow(now);
  const picks = ['ar', 'en'].map((lang) => pickDailyQuestion(bank.daily, win, lang)).filter(Boolean);
  const seen = new Set();
  return picks.filter((q) => !seen.has(q.id) && seen.add(q.id)).map(publicQuestion);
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
  const third = Math.max(1, Math.ceil(sorted.length / 3)); // v139 ceil: floor stranded the hardest tail out of every window
  const start = Math.min(sorted.length - third, level * third);
  const windowQs = sorted.slice(start, start + third);
  return windowQs[Math.floor(rand() * windowQs.length)];
}

function freshPlayer() {
  return {
    score: 0, combo: 0, attempts: ATTEMPTS_PER_QUESTION,
    found: [], hinted: [], wrongGuesses: [], seenGuesses: [], hintsUsed: 0, done: false,
    guessCount: 0, lastGuessAt: 0,
  };
}

// Round state stored ONLY server-side (Durable Object). `question` holds the
// full answer snapshot; it is never serialized to the client except found
// items and the final reveal.
export function createRoundState({ roundId, mode, lang, category, question, playerKey, uid, guest, dailyWindowId, dailyWindowExpiresAt, now }) {
  const isSpeed = mode === 'speed';
  return {
    roundId, mode, lang, category: category || question.category,
    question, questionId: question.id,
    hostKey: playerKey,
    dailyWindowId: dailyWindowId || '',
    startedAt: now,
    dailyWindowExpiresAt: mode === 'daily' ? (Number(dailyWindowExpiresAt) || 0) : 0,
    expiresAt: isSpeed ? now + SPEED_RUN_MS
      : mode === 'daily' && Number(dailyWindowExpiresAt) > now ? Number(dailyWindowExpiresAt)
      : now + 2 * 3600 * 1000, // solo: generous idle expiry
    players: { [playerKey]: { ...freshPlayer(), uid: uid || '', guest: Boolean(guest) } },
    // Golden Minute run totals (mode 'speed' only)
    usedIds: [question.id], lastQuestionId: question.id,
    questionsDone: 0, correctItems: 0, level: 0, runHintsUsed: 0, skipsUsed: 0, lastHint: null,
    finished: false, finishedAt: 0, resultToken: '',
  };
}

function playerView(state, p) {
  return {
    score: p.score,
    found: p.found.length,
    attemptsLeft: p.attempts,
    hintsUsed: state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed,
    done: p.done || state.finished,
    finished: Boolean(state.finished),
    // Player exhausted attempts / found all but /finish never landed
    // (lost response, reload): client must call finish to recover the
    // score/token instead of being told already_played (v108).
    needsFinish: Boolean(p.done && !p.resultToken),
    // Finish landed (token issued) but recording/board submit may have
    // died with the tab: hand the round back so the client re-finishes
    // (idempotent, same token) and records instead of already_played
    // with the result silently unrecorded (v110).
    needsRecord: Boolean(p.done && p.resultToken),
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
  p.lastGuessAt = now;

  const items = state.question.items;
  let idx = items.findIndex((it) => matchesAnswer(raw, it, true));
  if (idx === -1) idx = items.findIndex((it) => matchesAnswer(raw, it));
  // v139: repeats never burn the oracle cap — already-found, already-
  // wrong and repeat-unrecognized are recognised BEFORE the cap check
  // and cap increment, so re-sending a guess (lost response, double
  // tap) cannot truncate a legitimate round at 60.
  const wrongKey = canonical(raw); // v137 canonical dedupe: الملح/ملح/بركر variants count once
  if (!Array.isArray(p.wrongGuesses)) p.wrongGuesses = [];
  if (!Array.isArray(p.seenGuesses)) p.seenGuesses = [];
  if (idx !== -1 && p.found.includes(idx)) {
    // Include name/fact + full foundItems so a client that lost the
    // original 'correct' response can resync its ladder (v104).
    // No leak: these are answers this player already found.
    return { result: 'already_found', rank: items[idx].rank, name: items[idx].name, fact: items[idx].fact || '', scoreDelta: 0,
      foundItems: p.found.map((i) => ({ rank: items[i].rank, name: items[i].name, fact: items[i].fact || '' })),
      ...playerView(state, p) };
  }
  if (idx === -1 && p.wrongGuesses.includes(wrongKey)) {
    return { result: 'already_wrong', scoreDelta: 0, ...playerView(state, p) }; // v126 repeat wrong: no attempt deducted
  }
  if (idx === -1 && p.seenGuesses.includes(wrongKey)) {
    return { result: 'unrecognized', scoreDelta: 0, ...playerView(state, p) }; // repeat gibberish: free
  }
  if (p.guessCount >= MAX_GUESSES_PER_ROUND) return { error: 'guess_cap', http: 429 };
  if (wrongKey) p.seenGuesses.push(wrongKey);

  if (idx !== -1) {
    // Golden (speed): a new correct guess does not consume the oracle
    // cap — a fast legitimate run must not truncate at 60 total guesses
    // with time left (v113). Solo/daily keep counting every new guess.
    if (state.mode !== 'speed') p.guessCount += 1;
    p.found.push(idx);
    p.combo += 1;
    let pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
    const comboBonus = 0, speedBonus = 0;
    p.score += pts;
    const questionDone = p.found.length >= items.length;
    if (questionDone && state.mode !== 'speed') p.done = true;
    return {
      result: 'correct', rank: items[idx].rank, name: items[idx].name,
      fact: items[idx].fact || '', scoreDelta: pts, comboBonus, speedBonus,
      questionDone, ...playerView(state, p),
    };
  }

  p.guessCount += 1; // new unrecognized + real-wrong both feed the oracle cap
  if (!isRealWord(raw, state.question, universe)) {
    return { result: 'unrecognized', scoreDelta: 0, ...playerView(state, p) };
  }

  p.wrongGuesses.push(wrongKey);
  p.attempts -= 1;
  p.combo = 0;
  const questionDone = p.attempts <= 0;
  if (questionDone && state.mode !== 'speed') p.done = true;
  return {
    result: 'close-wrong', scoreDelta: 0, questionDone,
    ...playerView(state, p),
  };
}

export function applyHint(state, playerKey, now, rand = Math.random, questionId = '', hintRequestId = '') {
  const p = state.players[playerKey];
  if (!p) return { error: 'not_joined', http: 403 };
  // v137 hint idempotency: a retry carrying the same hintRequestId
  // (lost response) replays the stored hint instead of charging -20
  // and burning another hint. Only the latest hint is kept.
  const reqId = String(hintRequestId || '').slice(0, 80);
  if (reqId && state.lastHint && state.lastHint.requestId === reqId
      && state.lastHint.playerKey === playerKey) {
    return { ...state.lastHint.response, replayed: true };
  }
  // Golden hint must name the question it was tapped on: a hint sent for
  // question A that lands after /next advanced to B must not charge -20
  // and burn a hint on a question the player has not seen yet (v107).
  if (questionId && questionId !== state.questionId) {
    return { error: 'stale_question', http: 409, questionId: state.questionId };
  }
  if (state.finished) return { error: 'round_finished', http: 409 };
  if (now >= state.expiresAt && state.mode !== 'solo') {
    return { error: 'round_expired', http: 409, expired: true };
  }
  if (p.done || p.attempts <= 0 || p.found.length >= state.question.items.length) {
    return { error: 'player_done', http: 409 };
  }
  const cap = 3;
  const used = state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed;
  if (used >= cap) return { error: 'hint_cap', http: 409, hintsUsed: used };
  if (p.score < HINT_COST) return { error: 'hint_needs_20', http: 409, score: p.score };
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
  const response = {
    rank: pick.it.rank, firstLetter, questionId: state.questionId, // v135 fact withheld from hints (often names answer)
    scoreDelta: -HINT_COST, ...playerView(state, p),
  };
  if (reqId) state.lastHint = { requestId: reqId, playerKey, response };
  return response;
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

// Golden early-finish gate (v118): a result token must not be issued
// before the 60s run actually ends — an early /finish used to mint a
// recordable token (and mark the round finished) seconds in. Allowed
// at/after expiry (2s grace for client/server clock skew), or once the
// guess cap is hit (run is effectively over, client finishes then).
export function speedFinishAllowed(state, playerKey, now) {
  if (state.mode !== 'speed') return true;
  const p = state.players[playerKey];
  if (!p) return false;
  if (p.resultToken) return true; // idempotent re-finish / reveal
  if (now >= state.expiresAt - 2000) return true;
  return p.guessCount >= MAX_GUESSES_PER_ROUND;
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
// this player.
export function revealItems(state) {
  return state.question.items.map((it) => ({ rank: it.rank, name: it.name, fact: it.fact || '' }));
}

export function resultPayload(state, playerKey, now, revealed = false) {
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
    playerCount: Object.keys(state.players).length,
    revealed: Boolean(revealed),
    finishedAt: now,
    iat: now,
    exp: now + RESULT_TOKEN_TTL_MS,
    jti: `${state.roundId}:${playerKey}`,
  };
}


// --- Server-side result recording (v106) pure helpers ---
// The signed payload is the only score source; these decide what gets
// written and compute each node's next value. index.js does the RTDB
// REST read/conditional-write loop and the single-use consume lease.
const recNum = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };

export function baghdadDateKey(nowMs) { return baghdadDailyWindow(nowMs).date; }

export function baghdadWeekKey(nowMs) { return baghdadWeekKeyForDate(baghdadDateKey(nowMs)); }
export function baghdadWeekKeyForDate(dateKey) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dow = (date.getUTCDay() + 6) % 7; // Mon=0
  date.setUTCDate(date.getUTCDate() - dow + 3); // Thursday of this week
  const isoYear = date.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const janDow = (jan4.getUTCDay() + 6) % 7;
  jan4.setUTCDate(jan4.getUTCDate() - janDow + 3);
  const week = 1 + Math.round((date - jan4) / (7 * 86400000));
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

// v137: a Daily result boards/streaks on its WINDOW date, not the
// finish/record date — finishing or retrying after Baghdad midnight
// must not move it onto tomorrow's boards or streak day.
export function recordDayWeek(payload, now) {
  const win = String((payload && payload.dailyWindowId) || '');
  if (payload && payload.mode === 'daily' && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(win)) {
    const day = win.slice(0, 10);
    if (!Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return { day, week: baghdadWeekKeyForDate(day) };
  }
  const at = Number(payload && payload.finishedAt) || now;
  return { day: baghdadDateKey(at), week: baghdadWeekKey(at) };
}

// v137 server-side Daily streak, replicating js/retention.js
// onDailyComplete: consecutive day +1; one missed day burns a freeze
// shield and still +1; longer gap resets to 1; every 7th streak day
// or a perfect Daily earns a freeze (cap 3). Same/earlier date is a
// no-op (already credited / out-of-order retry), never moves back.
export function nextDailyStreak(prev, dateKey, perfect = false) {
  const st = prev && typeof prev === 'object' ? prev : {};
  let streak = Math.min(3650, recNum(st.dailyStreak));
  let best = Math.max(streak, Math.min(3650, recNum(st.dailyBestStreak)));
  let freezes = st.dailyFreezes == null ? 1 : Math.min(3, recNum(st.dailyFreezes));
  const last = typeof st.lastDailyDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(st.lastDailyDate)
    ? st.lastDailyDate : '';
  const date = typeof dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : '';
  if (!date || (last && date <= last)) {
    return { dailyStreak: streak, dailyBestStreak: best, dailyFreezes: freezes, lastDailyDate: last };
  }
  if (!last) streak = 1;
  else {
    const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86400000);
    if (diff === 1) streak += 1;
    else if (diff === 2 && freezes > 0) { freezes -= 1; streak += 1; }
    else streak = 1;
  }
  streak = Math.min(3650, streak);
  if (streak % 7 === 0 || perfect) freezes = Math.min(3, freezes + 1);
  best = Math.max(best, streak);
  return { dailyStreak: streak, dailyBestStreak: best, dailyFreezes: freezes, lastDailyDate: date };
}

// Mirrors the client's old recordResult gating exactly, so switching to
// server recording changes who writes, not what counts:
// - revealed-with-zero-found never records
// - stats for every signed-in uid (guests included)
// - boards (golden/daily/weekly) registered-only; challenge daily-only
export function recordPlan(payload, registered) {
  const mode = String((payload && payload.mode) || '');
  if (!MODES.includes(mode)) return { skip: 'bad_mode', steps: [] };
  if (payload.revealed && recNum(payload.found) === 0 && mode !== 'speed' && mode !== 'daily') return { skip: 'revealed_zero', steps: [] };
  const cap = mode === 'speed' ? 600 : 130;
  const score = Math.min(cap, recNum(payload.score));
  const found = Math.min(mode === 'speed' ? 60 : 10, recNum(payload.found));
  const steps = ['stats'];
  if (registered) {
    if (mode === 'speed') steps.push('golden');
    steps.push('daily', 'weekly');
    if (mode === 'daily' && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(payload.dailyWindowId || ''))) steps.push('challenge');
  }
  return { skip: '', steps, mode, score, found };
}

// v139 applied-jti marker: each recorded node carries the result jti
// that last applied to it, so a transform replayed after a lost
// response / lease expiry is a no-op instead of a double count. The
// rules draft allows appliedJti on every recorded node; index.js
// falls back to a marker-less write if live rules still deny it.
export function alreadyApplied(prev, jti) {
  return Boolean(jti && prev && typeof prev === 'object' && prev.appliedJti === jti);
}
const withMarker = (value, jti) => (jti ? { ...value, appliedJti: String(jti).slice(0, 160) } : value);

export function nextStats(prev, { mode, score, found, day, now, perfect = false, jti = '' }) {
  const st = prev && typeof prev === 'object' ? prev : {};
  const days = {};
  const rawDays = st.days && typeof st.days === 'object' ? st.days : {};
  Object.keys(rawDays).sort().slice(-59).forEach((k) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
    const v = rawDays[k] && typeof rawDays[k] === 'object' ? rawDays[k] : {};
    days[k] = { games: recNum(v.games), score: recNum(v.score) };
  });
  const d = days[day] || { games: 0, score: 0 };
  d.games = recNum(d.games) + 1; d.score = recNum(d.score) + score; days[day] = d;
  // v137 streak lives in stats: Daily advances it (date = window
  // date via recordDayWeek), every other mode preserves it untouched.
  const streakFields = mode === 'daily'
    ? nextDailyStreak(st, day, perfect)
    : nextDailyStreak(st, '', false);
  const out = {
    games: recNum(st.games) + 1,
    totalScore: recNum(st.totalScore) + score,
    totalFound: recNum(st.totalFound) + found,
    days, lastPlayed: now,
    ...streakFields,
  };
  const best = Math.min(600, Math.max(recNum(st.bestGolden), mode === 'speed' ? score : 0));
  if (best > 0 || mode === 'speed') out.bestGolden = best;
  return { value: withMarker(out, jti), prevFound: recNum(st.totalFound), newFound: out.totalFound, streak: out.dailyStreak, dailyBestStreak: out.dailyBestStreak, dailyFreezes: out.dailyFreezes, lastDailyDate: out.lastDailyDate };
}

export function nextGoldenRow(prev, { name, score, now, jti = '' }) {
  const prevScore = Math.min(600, recNum(prev && prev.score));
  if (!prev || score > prevScore) return withMarker({ name, score, at: now }, jti);
  // v137: keep the best score/date but refresh the name to the current
  // claimed username — a stale (possibly impersonated) name must not
  // persist on the board just because the score was not beaten.
  return withMarker({ name, score: prevScore, at: recNum(prev.at) || now }, jti);
}

export function nextPeriodRow(prev, { name, score, now, jti = '' }) {
  return withMarker({
    name,
    score: recNum(prev && prev.score) + score,
    games: recNum(prev && prev.games) + 1,
    at: now,
  }, jti);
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
    // v139 Golden seed excludes recently-seen questions (client sends
    // its seen list with every start), so a new run does not open on
    // the question the player just finished. Anti-targeting floor
    // mirrors solo: at least a quarter (min 5) stays in play.
    const pool0 = bank.questions.filter((q) => (q.lang || 'ar') === lang);
    const exclude = new Set((Array.isArray(excludeIds) ? excludeIds : []).slice(-100).map(String).filter((id) => id && id.length <= 80));
    const fresh = pool0.filter((q) => !exclude.has(q.id));
    const pool = fresh.length >= Math.max(5, Math.ceil(pool0.length / 4)) ? fresh : pool0;
    return pickSpeedQuestion(pool, [], 0, '', rand);
  }
  let pool = bank.questions.filter((q) => (q.lang || 'ar') === lang);
  if (mode === 'solo') {
    pool = pool.filter((q) => q.category === (category || 'gen'));
    // v135: honour up to 100 seen ids (was 20, so solo repeats returned
    // after half the category). Anti-targeting floor: at least a quarter
    // of the pool (min 5) must stay in play, so a harvester cannot force
    // one specific question.
    const excludeList = (Array.isArray(excludeIds) ? excludeIds : []).slice(-100).map(String).filter((id) => id && id.length <= 80); // v136, oldest -> newest
    const floor = Math.max(5, Math.ceil(pool.length / 4));
    const fresh = pool.filter((q) => !excludeList.includes(q.id));
    if (fresh.length >= floor) pool = fresh;
    else if (pool.length > floor) {
      // v139 recent fallback: below the floor, drop the OLDEST
      // exclusions first and keep excluding the most recent ones, so
      // a long seen list still prevents immediate repeats instead of
      // falling back to the whole pool (which repeated at once).
      for (let keep = excludeList.length; keep > 0; keep--) {
        const recent = new Set(excludeList.slice(-keep));
        const cand = pool.filter((q) => !recent.has(q.id));
        if (cand.length >= floor) { pool = cand; break; }
      }
    }
    // Pool at/below the floor stays whole: exclusion cannot force a target.
  }
  return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
}

// Daily claim decision: first start claims; repeat start resumes same round.
export function claimDecision(existing, roundId) {
  if (!existing) return { ok: true, roundId, resumed: false };
  return { ok: false, reason: 'already_claimed', roundId: existing.roundId, resumed: true, finished: Boolean(existing.finished) };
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

// Solo/daily reveal-farming gate: surrendering early must not extract the
// bank. Items only when attempts exhausted, all found, or speed timer expired.
export function canReveal(state, playerKey, now) {
  const p = state.players[playerKey];
  if (!p) return false;
  // Golden: expiry only — state.finished is set by the first finish call,
  // so including it let a double-finish reveal answers before 60s.
  if (state.mode === 'speed') return now >= state.expiresAt;
  // Daily surrender reveals (owner decision v94): attempt is consumed
  // for the day, so the player sees answers and cannot replay.
  if (state.mode === 'daily') return true;
  return p.attempts <= 0 || p.found.length >= state.question.items.length;
}
