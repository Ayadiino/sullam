// Run: node --test worker/test/core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  MAX_GUESSES_PER_ROUND, applyGuess, applyHint, baghdadDailyWindow,
  canReveal, claimDecision, consumeJti, createRoundState,
  MAX_BODY_BYTES, dailyPickHash, normalizeBank, parseJsonBody,
  pickDailyQuestion, publicQuestion, resultPayload, roundNotFound, roundView,
  dailyWindowEndAt, normalizeQuestion,
  APPLIED_JTI_RECENT_MAX, alreadyApplied, appliedJtiList, baghdadDateKey, baghdadWeekKey, boardNameFromProfile, canonicalNameKey, finishedRoundRetentionUntil, isOffensiveName, isReservedNameKey, pickSpeedQuestion, todayDailyTitles, withAppliedMarker,
  alreadyAppliedStatsMeta, dailyStreakAsOf,
  hintFirstLetter, nextDailyStreak, nextGoldenRow, nextPeriodRow, nextStats, recordDayWeek,
  markerForJti, recordPlan, selectStartQuestion, signResult, signingSecretConfigured, speedDifficulty, speedFinishAllowed, verifyResult,
  mergeExcludeIds, soloAbandonDecision, SOLO_ABANDON_CAP, xpCapFor,
} from '../src/core.js';
import { canonical, hasMixedScriptToken, matchDistance } from '../src/validation.js';

// Exactly-10 valid items per question (normalizeQuestion rejects else).
const tenItems = (prefix) => Array.from({ length: 10 }, (_, i) => (
  { rank: i + 1, name: `${prefix}${i + 1}`, aliases: [], fact: '' }));

const bank = normalizeBank({
  questions: [{
    id: 'food1', category: 'food', lang: 'ar', title: 'أشهر 10 أكلات',
    items: [
      { rank: 1, name: 'البرغر', aliases: ['برغر'], fact: 'أمريكي' },
      { rank: 2, name: 'البيتزا', aliases: ['بيتزا'], fact: 'إيطالي' },
      { rank: 3, name: 'بغداد', aliases: [], fact: '' },
      { rank: 4, name: 'الشاورما', aliases: ['شاورما'], fact: '' },
      { rank: 5, name: 'الفلافل', aliases: ['فلافل'], fact: '' },
      { rank: 6, name: 'الكباب', aliases: ['كباب'], fact: '' },
      { rank: 7, name: 'الدولمة', aliases: ['دولمه'], fact: '' },
      { rank: 8, name: 'الكبة', aliases: ['كبه'], fact: '' },
      { rank: 9, name: 'الكنافة', aliases: ['كنافه'], fact: '' },
      { rank: 10, name: 'البقلاوة', aliases: ['بقلاوه'], fact: '' },
    ],
    validPool: ['ملح', 'سكر', 'رز', 'خبز', 'جبن', 'لحم', 'دجاج'],
  }],
  daily: [
    { id: 'd1', category: 'gen', lang: 'ar', title: 'يومي ١', items: tenItems('جواب') },
    { id: 'd2', category: 'gen', lang: 'ar', title: 'يومي ٢', items: tenItems('رد') },
  ],
});
const q = bank.questions[0];
const NOW = 1_800_000_000_000;

function soloRound() {
  return createRoundState({
    roundId: 'a'.repeat(32), mode: 'solo', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
}

test('publicQuestion leaks no answers/aliases/facts/validPool', () => {
  const pub = publicQuestion(q);
  const s = JSON.stringify(pub);
  assert.equal(pub.total, 10);
  assert.ok(!s.includes('البرغر') && !s.includes('برغر') && !s.includes('ملح') && !s.includes('أمريكي'));
});

test('بركر accepted for البرغر with rank-1 points', () => {
  const st = soloRound();
  const out = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(out.result, 'correct');
  assert.equal(out.rank, 1);
  assert.equal(out.scoreDelta, 30);
  assert.equal(out.attemptsLeft, 5);
});

test('fragment بغدا rejected (not correct)', () => {
  const st = soloRound();
  const out = applyGuess(st, 'uid:u1', 'بغدا', bank.universe, NOW);
  assert.notEqual(out.result, 'correct');
  assert.equal(st.players['uid:u1'].found.length, 0);
});

test('unrecognized guess is free, real wrong word costs attempt', () => {
  const st = soloRound();
  let out = applyGuess(st, 'uid:u1', 'زقزقزق', bank.universe, NOW);
  assert.equal(out.result, 'unrecognized');
  assert.equal(out.attemptsLeft, 5);
  out = applyGuess(st, 'uid:u1', 'ملح', bank.universe, NOW);
  assert.equal(out.result, 'close-wrong');
  assert.equal(out.attemptsLeft, 4);
});

test('5 wrong real words exhaust attempts and finish player', () => {
  const st = soloRound();
  let out;
  for (const w of ['ملح', 'سكر', 'رز', 'خبز', 'جبن']) {
    out = applyGuess(st, 'uid:u1', w, bank.universe, NOW);
  }
  assert.equal(out.attemptsLeft, 0);
  assert.equal(out.done, true);
  const after = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(after.error, 'player_done');
});

test('already-found guess is free and does not double score', () => {
  const st = soloRound();
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  const out = applyGuess(st, 'uid:u1', 'البرغر', bank.universe, NOW);
  assert.equal(out.result, 'already_found');
  assert.equal(out.score, 30);
  assert.equal(out.attemptsLeft, 5);
  // Resync payload: client that lost the 'correct' response rebuilds ladder
  assert.equal(out.rank, 1);
  assert.ok(out.name);
  assert.deepEqual(out.foundItems.map((f) => f.rank), [1]);
});

test('hint cap 3, cost 20, requires score >= 20', () => {
  const st = soloRound();
  assert.equal(applyHint(st, 'uid:u1', NOW).error, 'hint_needs_20');
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW); // 30
  applyGuess(st, 'uid:u1', 'بيتزا', bank.universe, NOW); // +20 = 50
  const h1 = applyHint(st, 'uid:u1', NOW, () => 0);
  assert.equal(h1.scoreDelta, -20);
  assert.equal(h1.score, 30);
  assert.ok(h1.rank >= 3 && h1.firstLetter);
  // Earn back and burn remaining hints
  st.players['uid:u1'].score = 500;
  applyHint(st, 'uid:u1', NOW, () => 0);
  applyHint(st, 'uid:u1', NOW, () => 0);
  assert.equal(applyHint(st, 'uid:u1', NOW).error, 'hint_cap');
});

test('daily window + deterministic pick; claim-once semantics in core terms', () => {
  const win = baghdadDailyWindow(Date.parse('2026-12-25T05:00:00Z')); // 08:00 Baghdad
  assert.equal(win.id, '2026-12-25-0'); // 24h window
  const a = pickDailyQuestion(bank.daily, win, 'ar');
  const b = pickDailyQuestion(bank.daily, win, 'ar');
  assert.equal(a.id, b.id);
  // One claim per window+uid is enforced by the claim DO in index.js;
  // here we pin that the window id is stable within the Baghdad day.
  const win2 = baghdadDailyWindow(Date.parse('2026-12-25T20:59:00Z')); // 23:59 Baghdad, same day
  assert.equal(win2.id, win.id);
});

test('signed result verifies; forged/tampered token rejected', async () => {
  const st = soloRound();
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  const payload = { ...resultPayload(st, 'uid:u1', NOW), jti: st.roundId };
  const token = await signResult(payload, 'test-secret');
  const ok = await verifyResult(token, 'test-secret', NOW); // explicit now: no 2027 time bomb
  assert.equal(ok.score, 30);
  assert.equal(ok.uid, 'u1');
  assert.equal(await verifyResult(token, 'wrong-secret', NOW), null);
  const [body, sig] = token.split('.');
  const forgedBody = Buffer.from(JSON.stringify({ ...payload, score: 130 })).toString('base64url');
  assert.equal(await verifyResult(`${forgedBody}.${sig}`, 'test-secret', NOW), null);
  assert.equal(await verifyResult('deadbeef.deadbeef', 'test-secret'), null);
  assert.equal(await verifyResult('', 'test-secret'), null);
});

test('guess by non-joined player (forged round participation) rejected', () => {
  const st = soloRound();
  const out = applyGuess(st, 'uid:attacker', 'بركر', bank.universe, NOW);
  assert.equal(out.error, 'not_joined');
});

test('guess cap: 60 total incl unrecognized, then guess_cap', () => {
  const st = soloRound();
  for (let i = 0; i < MAX_GUESSES_PER_ROUND; i++) {
    const out = applyGuess(st, 'uid:u1', 'زقزق' + i, bank.universe, NOW);
    assert.equal(out.result, 'unrecognized');
  }
  const over = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(over.error, 'guess_cap');
  assert.equal(over.http, 429);
  assert.equal(st.players['uid:u1'].found.length, 0);
});

test('golden guess cap excludes new correct guesses (v113)', () => {
  const st = soloRound();
  st.mode = 'speed';
  const p = st.players['uid:u1'];
  p.guessCount = MAX_GUESSES_PER_ROUND - 1;
  const ok = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(ok.result, 'correct');
  assert.equal(p.guessCount, MAX_GUESSES_PER_ROUND - 1); // not consumed
  const again = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(again.result, 'already_found');
  assert.equal(p.guessCount, MAX_GUESSES_PER_ROUND - 1); // v139 repeat does not burn cap
  const burn = applyGuess(st, 'uid:u1', 'زقزق', bank.universe, NOW);
  assert.equal(burn.result, 'unrecognized');
  assert.equal(p.guessCount, MAX_GUESSES_PER_ROUND);
  const over = applyGuess(st, 'uid:u1', 'زقزق2', bank.universe, NOW);
  assert.equal(over.error, 'guess_cap');
  const repeatAtCap = applyGuess(st, 'uid:u1', 'زقزق', bank.universe, NOW);
  assert.equal(repeatAtCap.result, 'unrecognized'); // repeat recognised even at cap
});

test('oversized guess and body rejected; malformed JSON 400', () => {
  const st = soloRound();
  assert.equal(applyGuess(st, 'uid:u1', 'x'.repeat(121), bank.universe, NOW).error, 'guess_too_long');
  assert.throws(() => parseJsonBody('x'.repeat(MAX_BODY_BYTES + 1)), (e) => e.http === 413); // v136 8KB cap
  assert.throws(() => parseJsonBody('{nope'), (e) => e.http === 400 && e.message === 'bad_json');
  assert.throws(() => parseJsonBody('[1,2]'), (e) => e.http === 400);
  assert.deepEqual(parseJsonBody('{"a":1}'), { a: 1 });
});

test('uniform 404 shape for not-found vs not-owner', () => {
  assert.deepEqual(roundNotFound(), { error: 'round_not_found', http: 404 });
});

test('result token single-use: replay rejected, expiry enforced', async () => {
  const st = soloRound();
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  const payload = resultPayload(st, 'uid:u1', NOW);
  assert.equal(payload.exp - payload.iat, 30 * 60_000); // v106: pending-record retry window
  assert.ok(payload.jti.includes(st.roundId));
  const token = await signResult(payload, 'test-secret');
  const verified = await verifyResult(token, 'test-secret', NOW + 1000);
  assert.equal(verified.uid, 'u1');
  const seen = new Map();
  assert.equal(consumeJti(seen, verified.jti, verified.exp, NOW), true);
  assert.equal(consumeJti(seen, verified.jti, verified.exp, NOW), false); // replay
  assert.equal(await verifyResult(token, 'test-secret', payload.exp + 1), null); // expired
});

test('client questionId ignored: server selection has no such input', () => {
  const bank2 = normalizeBank({
    questions: [
      { id: 'a1', category: 'gen', lang: 'ar', title: 'أ', items: tenItems('س') },
      { id: 'a2', category: 'gen', lang: 'ar', title: 'ب', items: tenItems('ص') },
    ],
    daily: [],
  });
  // Even passing questionId in the options object cannot select it:
  const picked = selectStartQuestion(bank2, {
    mode: 'solo', lang: 'ar', category: 'gen', questionId: 'a2', excludeIds: [], rand: () => 0,
  });
  assert.equal(picked.id, 'a1');
  const picked2 = selectStartQuestion(bank2, {
    mode: 'solo', lang: 'ar', category: 'gen', questionId: 'a1', rand: () => 0.99,
  });
  assert.equal(picked2.id, 'a2');
});

test('excludeIds cannot force a target question (v105)', () => {
  const qs = Array.from({ length: 10 }, (_, i) => ({
    id: 'q' + i, category: 'gen', lang: 'ar', title: 't' + i, items: tenItems('x'),
  }));
  const bank3 = normalizeBank({ questions: qs, daily: [] });
  // Excluding 9 of 10 must NOT narrow to the target: pool stays whole,
  // so rand 0 picks q0, not the un-excluded q9.
  const forced = selectStartQuestion(bank3, {
    mode: 'solo', lang: 'ar', category: 'gen',
    excludeIds: qs.slice(0, 9).map((q) => q.id), rand: () => 0,
  });
  assert.equal(forced.id, 'q0');
  // A modest seen list (half the pool left) is still honoured.
  const fresh = selectStartQuestion(bank3, {
    mode: 'solo', lang: 'ar', category: 'gen',
    excludeIds: ['q0', 'q1', 'q2'], rand: () => 0,
  });
  assert.equal(fresh.id, 'q3');
});

test('daily double-start resumes same round (claim decision)', () => {
  const first = claimDecision(null, 'r'.repeat(32));
  assert.equal(first.ok, true);
  const second = claimDecision({ roundId: 'r'.repeat(32) }, 's'.repeat(32));
  assert.equal(second.ok, false);
  assert.equal(second.roundId, 'r'.repeat(32)); // resume, not a new attempt
  assert.equal(second.resumed, true);
  assert.equal(second.finished, false);
  assert.equal(claimDecision({ roundId: 'r'.repeat(32), finished: true }, 's'.repeat(32)).finished, true); // v98 finished flag returned
});

test('solo reveal farming gated; daily surrender reveals; golden expiry only', () => {
  const solo = createRoundState({ roundId: 'f'.repeat(32), mode: 'solo', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  assert.equal(canReveal(solo, 'uid:a', NOW), false); // surrender at 0 guesses: no items
  solo.players['uid:a'].attempts = 0;
  assert.equal(canReveal(solo, 'uid:a', NOW), true);
  const daily = createRoundState({ roundId: 'e'.repeat(32), mode: 'daily', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW, dailyWindowExpiresAt: NOW + 3600_000 });
  assert.equal(canReveal(daily, 'uid:a', NOW), true); // v94 surrender reveals, attempt consumed
  assert.equal(daily.expiresAt, NOW + 3600_000); // v96: daily deadline = window end
  assert.equal(applyGuess(daily, 'uid:a', 'x', new Set(), NOW + 3600_001).error, 'round_expired');
  const golden = createRoundState({ roundId: 'g'.repeat(32), mode: 'speed', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  golden.finished = true; // first finish call sets this before expiry
  assert.equal(canReveal(golden, 'uid:a', NOW + 1000), false); // v98 double-finish must not reveal early
  assert.equal(canReveal(golden, 'uid:a', golden.expiresAt), true);
});

test('finish handler: no canReveal const shadowing the import (TDZ 500 regression)', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.equal(/const canReveal\s*=/.test(src), false);
  assert.match(src, /const revealAllowed = body\.reveal \? canReveal\(/);
  assert.equal(src.includes('reveal_locked'), false); // early finisher: done + revealed:false, not 403
});

test('v101 retention: clampInt defined before loadState (TDZ) + 24h countdown', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../js/retention.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf('const clampInt') < src.indexOf('let state = loadState()'));
  assert.match(src, /24 \* 3600 - secsPassed/);
  assert.equal(src.includes('8 * 3600'), false);
});

test('v106 recordPlan: gating mirrors client (revealed-zero/guest/daily)', () => {
  assert.equal(recordPlan({ mode: 'room', score: 100, found: 5 }, true).skip, 'bad_mode'); // v122 rooms removed
  assert.deepEqual(recordPlan({ mode: 'daily', revealed: true, score: 0, found: 0, dailyWindowId: '2026-12-27-0' }, true).steps, ['stats','challenge']); // v109 daily zero records; round11 zero-score boards skipped
  assert.equal(recordPlan({ mode: 'solo', revealed: true, score: 0, found: 0 }, true).skip, 'revealed_zero');
  assert.deepEqual(recordPlan({ mode: 'solo', score: 999, found: 99 }, false),
    { skip: '', steps: ['stats'], mode: 'solo', score: 130, found: 10,
      xpEarned: 0, periodCaps: { daily: 40, weekly: 200 }, periodCounted: null });
  assert.deepEqual(recordPlan({ mode: 'speed', score: 700, found: 61 }, true).steps,
    ['stats', 'golden', 'daily', 'weekly']);
  assert.deepEqual(recordPlan({ mode: 'daily', score: 90, found: 7, dailyWindowId: '2026-12-27-0' }, true).steps,
    ['stats', 'daily', 'weekly', 'challenge']);
  assert.equal(recordPlan({ mode: 'nope' }, true).skip, 'bad_mode');
});

test('v106 record writers: stats sanitize+increment, golden best-only, period accumulate', () => {
  const out = nextStats(
    { games: 2, totalScore: 100, totalFound: 15, bestGolden: 80, junk: 1, days: { '2026-12-27': { games: 1, score: 50 }, bad: { games: 9, score: 9 } } },
    { mode: 'speed', score: 120, found: 12, day: '2026-12-27', now: 123 });
  assert.equal(out.prevFound, 15); assert.equal(out.newFound, 27);
  assert.deepEqual(out.value, { games: 3, totalScore: 220, totalFound: 27, lastPlayed: 123, bestGolden: 120,
    dailyStreak: 0, dailyBestStreak: 0, dailyFreezes: 1, lastDailyDate: '', // v137 streak fields preserved/init on non-daily
    days: { '2026-12-27': { games: 2, score: 170 } } });
  // v137: best score/date kept, name refreshed to current claimed username.
  assert.deepEqual(nextGoldenRow({ name: 'أ', score: 200, at: 5 }, { name: 'ب', score: 120, now: 9 }),
    { name: 'ب', score: 200, at: 5 });
  assert.deepEqual(nextPeriodRow({ name: 'أ', score: 50, games: 1, at: 5 }, { name: 'أ', score: 30, now: 9 }),
    { name: 'أ', score: 80, games: 2, at: 9 });
  // 2026-12-27 07:30 Baghdad = 04:30 UTC
  const ts = Date.UTC(2026, 11, 27, 4, 30);
  assert.equal(baghdadDateKey(ts), '2026-12-27');
  assert.equal(baghdadWeekKey(ts), '2026-W52');
});

test('v107 golden hint: stale questionId not charged, matching questionId hints', () => {
  const st = createRoundState({
    roundId: 'c'.repeat(32), mode: 'speed', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  st.players['uid:u1'].score = 200;
  const stale = applyHint(st, 'uid:u1', NOW, () => 0, 'some-other-question');
  assert.equal(stale.error, 'stale_question');
  assert.equal(st.players['uid:u1'].score, 200); // no -20 charge
  assert.equal(st.runHintsUsed, 0);
  const ok = applyHint(st, 'uid:u1', NOW, () => 0, st.questionId);
  assert.equal(ok.error, undefined);
  assert.equal(ok.questionId, st.questionId);
  assert.equal(st.players['uid:u1'].score, 180);
});

test('v107 reveal sets finished + suggestions auth + admin expiry clear (source guards)', async () => {
  const { readFile } = await import('node:fs/promises');
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /if \(!round\.finished\) \{\s+round\.finished = true;/); // round9: token-bearing round stamped finished for 7d retention
  assert.doesNotMatch(idx, /room-start-claim/); // v122 rooms removed
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  assert.match(rules.rules.suggestions.$id['.write'], /auth\.uid === '__VERIFIER_UID__'.*!data\.exists\(\)|!data\.exists\(\).*auth\.uid === '__VERIFIER_UID__'/); // verifier create-only (rate-limit endpoints)
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /saveSession\(null\);\s+broadcastAdminLogout\(\);\s+clearAdminState\(\);\s+showLogin\(\)/); // round11 cross-tab logout signal
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /SullamVerifier\.suggest\(payload\)/); // worker endpoint, no direct RTDB create
});

test('v108 daily needsFinish: done without result token is recoverable', () => {
  const st = createRoundState({
    roundId: 'e'.repeat(32), mode: 'daily', lang: 'ar', question: q,
    playerKey: 'uid:daily', uid: 'daily', guest: false,
    dailyWindowId: '2026-12-27-0', now: NOW,
  });
  let view = roundView(st, 'uid:daily');
  assert.equal(view.done, false);
  assert.equal(view.needsFinish, false);
  // Attempts exhausted in an earlier session, /finish never landed.
  st.players['uid:daily'].attempts = 0;
  st.players['uid:daily'].done = true;
  view = roundView(st, 'uid:daily');
  assert.equal(view.done, true);
  assert.equal(view.finished, false);
  assert.equal(view.needsFinish, true); // client finishes now, recovers result
  // Once a result token exists there is nothing to recover.
  st.players['uid:daily'].resultToken = 'tok';
  assert.equal(roundView(st, 'uid:daily').needsFinish, false);
});

test('v110 daily needsRecord: finished but unrecorded is recoverable', async () => {
  const st = createRoundState({
    roundId: 'f'.repeat(32), mode: 'daily', lang: 'ar', question: q,
    playerKey: 'uid:daily', uid: 'daily', guest: false,
    dailyWindowId: '2026-12-27-0', now: NOW,
  });
  assert.equal(roundView(st, 'uid:daily').needsRecord, false);
  st.players['uid:daily'].done = true;
  assert.equal(roundView(st, 'uid:daily').needsRecord, false); // needsFinish instead
  assert.equal(roundView(st, 'uid:daily').needsFinish, true);
  st.players['uid:daily'].resultToken = 'tok';
  const view = roundView(st, 'uid:daily');
  assert.equal(view.needsFinish, false);
  assert.equal(view.needsRecord, true); // client re-finishes + records
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /!view\.body\.done \|\| view\.body\.needsFinish/); assert.match(idx, /view\.body\.needsRecord/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.doesNotMatch(sw, /toLowerCase\(\) === 'room'\) return/); // invite shell
  assert.match(sw, /ignoreSearch: true/);
});

test('v111 batch P source guards', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // dailyLock whitelist strips resultToken before the RTDB write.
  assert.match(mp, /'date','windowId','questionId','claimId','completedAt','score','found','total','slots'/);
  assert.doesNotMatch(mp, /dailyLock`\)\.set\(lock\)/);
  assert.doesNotMatch(mp, /setBtnBusy/); // v122 room busy helper removed
  // Watchdog offers an enabled reload button.
  assert.match(mp, /btn-auth-reload/);
  const ti = await readFile(new URL('../../js/theme-init.js', import.meta.url), 'utf8');
  assert.match(ti, /sd-backdrop/); // SW reload defers for in-app dialogs
  assert.match(ti, /#question-form input/); // ...and admin editing
  const css = await readFile(new URL('../../css/styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(pointer:coarse\)/); // 16px inputs, landscape too
  assert.match(css, /#modal-end>div[^{]*\{margin:auto\}/); // landscape modal scroll
});

test('v112 batch Q source guards', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mp, /Creating room/); // v122 rooms removed
  // dailyLock carries recorded/submitted flags.
  assert.match(mp, /'slots','recorded','submittedLb','lbBoard'/);
  const ti = await readFile(new URL('../../js/theme-init.js', import.meta.url), 'utf8');
  assert.match(ti, /isOpen\(fields\[j\]\)/); // SW busy only for open inputs
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /target === 'screen-play' && !state\.active\)/); // Forward abandoned guard
  assert.match(app, /localDone\.recorded === true/); // needsRecord lock flag
  const dlg = await readFile(new URL('../../js/dialog.js', import.meta.url), 'utf8');
  assert.doesNotMatch(dlg, /current room will be kicked out/); // v122 rooms removed
  const rules = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  assert.match(rules, /"recorded": \{\s*"\.validate": "!newData\.exists\(\) \|\| newData\.isBoolean\(\)"/);
});

test('v114 golden player_done: question done, run advances (not ends)', async () => {
  const { advanceSpeedQuestion } = await import('../src/core.js');
  const st = createRoundState({
    roundId: 'a'.repeat(32), mode: 'speed', lang: 'ar', question: q,
    playerKey: 'uid:g1', uid: 'g1', guest: false, now: NOW,
  });
  // Exhausting wrong guess landed server-side, response lost: the
  // re-guess gets player_done while the run clock still runs.
  st.players['uid:g1'].attempts = 0;
  assert.equal(applyGuess(st, 'uid:g1', 'ملح', bank.validPool, NOW).error, 'player_done');
  assert.equal(st.finished, false); // run itself is NOT finished
  // Client advances via /next: fresh attempts, score/run preserved.
  st.players['uid:g1'].score = 120;
  assert.equal(advanceSpeedQuestion(st, q), true);
  assert.equal(st.players['uid:g1'].attempts, 5);
  assert.equal(st.players['uid:g1'].score, 120);
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  // Guess + hint player_done in speed advance while time remains.
  assert.match(app, /err\.code === 'player_done' && state\.mode === 'speed'\) \{\n\s+\/\/ Golden: player_done/);
  assert.match(app, /err\.code === 'player_done'\) \{\n\s+\/\/ Question\/round already done/); // v144 solo/daily finish too
});

test('v114 batch S source guards', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mp, /cancelSearch|leaveRoom|roomCode/); // v122 rooms removed
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /roomCode|leaveRoomIfNeeded|screen-friends/);
  // Gate labels sync from session language on sound toggles.
  assert.match(app, /function syncGateControls\(\) \{/);
  assert.match(app, /syncGateControls\(\);\n  \}\n  syncSoundIcons\(\);/);
  const i18n = await readFile(new URL('../../js/i18n.js', import.meta.url), 'utf8');
  assert.match(i18n, /#gate-btn-lang, #gate-btn-mute, #btn-lang/);
  assert.match(i18n, /window\.SullamGame\.syncGateControls\(\)/);
  const css = await readFile(new URL('../../css/styles.css', import.meta.url), 'utf8');
  // 44px tap targets: hint/reveal/header.
  assert.match(css, /#btn-hint, #btn-reveal, #btn-end-reveal,[\s\S]*?header button \{\n\s+min-width: 44px;\n\s+min-height: 44px;/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v115 batch T source guards', async () => {
  const css = await readFile(new URL('../../css/styles.css', import.meta.url), 'utf8');
  // Remaining tap targets: every button/input/select >=44px tall,
  // icon-only controls (modal close, underline links) >=44 wide.
  assert.match(css, /button,\nselect,\ninput:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="file"\]\):not\(\[type="hidden"\]\) \{\n  min-height: 44px;\n\}/);
  assert.match(css, /\[data-close\],/);
  assert.doesNotMatch(css, /data-emote/); // v122 emotes removed
  assert.match(css, /#btn-close-profile, #btn-forgot-password, #btn-guest-back,/);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // Forgot password: busy guard + 10s timeout + label restore.
  assert.match(mp, /await withTimeout\(auth\.sendPasswordResetEmail\(email, authActionSettings\(\)\), 10000, 'password reset'\)/);
  assert.match(mp, /btn\.textContent = 'جاري إرسال الرابط…'/);
  assert.doesNotMatch(mp, /hostAbsent/); // v122 rooms removed
  const i18n = await readFile(new URL('../../js/i18n.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  // EN end-modal strings.
  for (const s of ['النقاط', 'تجاهل النتيجة', 'عرض الترتيب', 'إعادة حفظ النتيجة', 'أنهيت الدقيقة الذهبية!', 'انتهى الوقت (60 ثانية)', 'انتهت جولة السرعة']) {
    assert.ok(i18n.includes(`'${s}':`), s);
  }
  assert.match(app, /Speed bonus: \+\$\{pointsPhraseIn\(speedBonus, true\)\}/); // v160 L() at write time
  assert.match(app, /Your best:'\} \$\{pointsPhraseIn\(best\.score, true\)\}/);
});

test('v116 batch U source guards', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  const ret = await readFile(new URL('../../js/retention.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../css/styles.css', import.meta.url), 'utf8');
  // Avatar pending reset on profile open/close, no header paint on pick.
  assert.match(mp, /window\.__sullamAvatar = currentAvatar;\n    paintAccountAvatar\(\);/);
  assert.match(mp, /currentAvatar = validatedAvatar\(\(avSnap && avSnap\.val\(\)\) \|\| currentAvatar \|\| '', st\.totalFound\);/); // round6 locked-avatar validation; v178 avatar read may fail alone
  assert.match(mp, /Preview in the drawer only; header paints on save/);
  // Recorded rounds per uid, legacy shared key dropped.
  assert.match(app, /sullam_recorded_rounds:\$\{uid\}/);
  assert.match(mp, /sullam_recorded_rounds:\$\{pending\.uid\}/);
  assert.doesNotMatch(app, /getItem\('sullam_recorded_rounds'\)/);
  // Retention legacy bucket: adopted+deleted only by a registered
  // account (round11), signed-out bucket separate.
  assert.match(ret, /BASE_KEY\}:none/);
  assert.match(ret, /if \(uid && opts && opts\.registered\)/);
  // rounds12-20: legacy bucket MERGED into uid bucket, deleted only after write
  assert.match(ret, /const legacyState = loadState\(adoptKey, false\);/); // legacy + :none buckets adopted
  assert.match(ret, /localStorage\.setItem\(key, JSON\.stringify\(merged\)\);\n          \/\/ Delete only after the merged write landed\.\n          localStorage\.removeItem\(adoptKey\);/);
  // Suggest history pop on button-close, no replacement push on Back.
  assert.match(app, /__sullamSuggestSuppressPop/);
  assert.match(app, /closeSuggestModal\(true\); return;/);
  // Narrow header: tightened gaps, wrap at fold width.
  assert.match(css, /@media \(max-width:340px\)\{\n  header>div\{flex-wrap:wrap/);
});

test('v117 batch V source guards', async () => {
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const theme = await readFile(new URL('../../js/theme-init.js', import.meta.url), 'utf8');
  // Suggest close: click event must not be passed as viaPop.
  assert.match(app, /on\('btn-close-sugg', 'click', \(\) => closeSuggestModal\(\)\);/);
  assert.match(app, /on\('btn-sugg-cancel', 'click', \(\) => closeSuggestModal\(\)\);/);
  assert.match(app, /on\('btn-sugg-done', 'click', \(\) => closeSuggestModal\(\)\);/);
  assert.doesNotMatch(app, /'click', closeSuggestModal\)/);
  // SW update reload defers during result review, flag set on finish and
  // cleared when a live round / another screen replaces it.
  assert.match(theme, /if \(window\.__sullamResultReview\) return true;/);
  assert.ok((app.match(/__sullamResultReview = true/g) || []).length >= 4);
  assert.match(app, /function loadQuestion\(q, mode, opts = \{\}\) \{\n    window\.__sullamResultReview = false;/);
  // Avatar render generation: newest render/save wins, stale loads skip.
  assert.match(mp, /let avatarRenderGen = 0;/);
  assert.match(mp, /const avatarGenAtOpen = avatarRenderGen;/); // round8 profileLoadGen split
  assert.match(mp, /renderGen !== profileLoadGen\) return;/); // round8 split gens
  assert.match(mp, /avatarGenA !== avatarRenderGen\) return;/);
  assert.ok((mp.match(/avatarRenderGen \+= 1;/g) || []).length >= 3);
  // Guest rollback signs out only its own uid, never a switched account.
  assert.ok((mp.match(/rollbackGuestSession\(key, cred\.user\.uid\)/g) || []).length >= 2); // v146 rollback release-with-retry, own uid only
  assert.doesNotMatch(mp, /^\s+await auth\.signOut\(\)\.catch\(\(\) => \{\}\);\n\s+throw eClaim;/m);
});

test('v118 batch W: Golden early-finish gate + profile Back + Daily uid guard', async () => {
  const golden = createRoundState({ roundId: 'h'.repeat(32), mode: 'speed', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  // Early finish blocked; expiry (with 2s skew grace) and guess cap allowed.
  assert.equal(speedFinishAllowed(golden, 'uid:a', NOW + 5_000), false);
  assert.equal(speedFinishAllowed(golden, 'uid:a', golden.expiresAt - 2_001), false);
  assert.equal(speedFinishAllowed(golden, 'uid:a', golden.expiresAt - 2_000), true);
  assert.equal(speedFinishAllowed(golden, 'uid:a', golden.expiresAt), true);
  golden.players['uid:a'].guessCount = MAX_GUESSES_PER_ROUND;
  assert.equal(speedFinishAllowed(golden, 'uid:a', NOW + 5_000), true);
  golden.players['uid:a'].guessCount = 0;
  golden.players['uid:a'].resultToken = 'tok';
  assert.equal(speedFinishAllowed(golden, 'uid:a', NOW + 5_000), true); // idempotent re-finish
  const solo = createRoundState({ roundId: 'i'.repeat(32), mode: 'solo', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  assert.equal(speedFinishAllowed(solo, 'uid:a', NOW), true); // gate is Golden-only

  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /if \(!speedFinishAllowed\(round, body\.playerKey, now\)\) \{\n\s+return Response\.json\(\{ error: 'round_not_expired'/);
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  // Client waits out the clock on the gate instead of failing the result.
  assert.match(app, /e\.code === 'round_not_expired'/);
  // Profile Back: unified close + explicit scroll-lock sync.
  assert.match(app, /window\.SullamMultiplayer\.closeProfile\(\); \/\/ hides \+ unlocks scroll/);
  assert.match(app, /document\.body\.classList\.toggle\('overlay-open', stillOpen\);/);
  // Daily submit uid guard in app layer.
  assert.match(app, /const uid0 = window\.SullamMultiplayer\.getUid \? window\.SullamMultiplayer\.getUid\(\) : '';/);
  assert.match(app, /window\.SullamMultiplayer\.getUid\(\) !== uid0\) return null;/);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /function closeProfile\(\) \{\n\s+const pd = \$\('profile-drawer'\);\n\s+if \(pd && !pd\.classList\.contains\('hidden'\)\) captureProfileNameDraft\(\);\n\s+if \(pd\) pd\.classList\.add\('hidden'\);\n\s+document\.body\.classList\.remove\('overlay-open'\);/);
  assert.match(mp, /window\.SullamMultiplayer = \{ closeProfile,/);
  assert.ok((mp.match(/reason: 'account_changed'/g) || []).length >= 2); // v135 legacy paths removed
  // Docs admin-UID placeholder count matches the rules file (23 after v122).
  const docs = await readFile(new URL('../../docs/FIREBASE_RULES.md', import.meta.url), 'utf8');
  const rules = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  assert.equal((rules.match(/__ADMIN_UID__/g) || []).length, 60);
  assert.match(docs, /60 `__ADMIN_UID__` and 21 `__VERIFIER_UID__`/);
  assert.doesNotMatch(docs, /16 occurrences/);
});

test('v119 batch X source guards', async () => {
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  // Admin idle expiry: 30min, activity listeners, wipe like logout,
  // restored idle-expired session discarded at boot.
  assert.match(admin, /const IDLE_MS = 30 \* 60 \* 1000;/);
  assert.match(admin, /\['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'\]/); // round11 wheel/scroll = activity
  assert.match(admin, /function expireIdleSession\(\) \{[\s\S]*?clearAdminState\(\);\n        showLogin\(\);/);
  assert.match(admin, /Date\.now\(\) - Number\(saved\.lastActivityAt\) > IDLE_MS/); // v120: missing timestamp also discarded
  assert.match(admin, /lastActivityAt: Date\.now\(\),/);
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  const i18n = await readFile(new URL('../../js/i18n.js', import.meta.url), 'utf8');
  // Category counts follow session language and re-render on toggle,
  // guarded so apply() sweeps don't loop.
  assert.match(app, /let categoryGridLang = '';/);
  assert.match(app, /categoryGridLang = lang;/);
  assert.match(app, /rerenderCategoryGridIfLangChanged\(\) \{[\s\S]*?categoryGridLang !== lang\) renderCategoryGrid\(\);/);
  assert.match(i18n, /rerenderCategoryGridIfLangChanged\(\)/);
  assert.doesNotMatch(app, /CATEGORIES\.forEach\(\(cat\) => \{\n      const lang = localStorage/);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // Pending records keyed per uid+round; success clears own slot only;
  // legacy single slot migrated, retry scans keyed slots.
  assert.match(mp, /`sullam_pending_record:\$\{uid\}:\$\{roundId \|\| mode \|\| 'result'\}`/);
  assert.equal((mp.match(/clearPendingRecord\(uid0, roundId, mode\);/g) || []).length, 5); // + expired/non-recoverable pending slots clear their own
  assert.match(mp, /e\.code === 'banned' \|\| e\.code === 'player_deleted'\)\) \{[\s\S]{0,400}clearPendingRecord\(uid0, roundId, mode\);/);
  assert.equal((mp.match(/savePendingRecord\(\{/g) || []).length, 2); // round9 queuePendingRecord helper owns re-queue saves
  assert.match(mp, /k\.startsWith\('sullam_pending_record:'\)/);
  assert.match(mp, /if \(legacy && legacy\.uid\) savePendingRecord\(legacy\);/);
  assert.doesNotMatch(mp, /setItem\('sullam_pending_record'/);
  // Docs verifier identity matches the rules file: UID placeholder (v138).
  const rules = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  assert.equal((rules.match(/auth\.uid === '__VERIFIER_UID__'/g) || []).length, 21); // + suggest/username/owner/tombstone grants
  assert.ok(!rules.includes('verifier@sullam'));
  const fr = await readFile(new URL('../../docs/FIREBASE_RULES.md', import.meta.url), 'utf8');
  const sv = await readFile(new URL('../../docs/SERVER_VERIFIER.md', import.meta.url), 'utf8');
  assert.match(fr, /60 `__ADMIN_UID__` and 21 `__VERIFIER_UID__`/);
  assert.match(fr, /__VERIFIER_UID__/);
  assert.match(sv, /\*\*Verifier identity:\*\*/);
  assert.doesNotMatch(sv, /rules grant that uid read/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v120 batch Y source guards', async () => {
  const i18n = await readFile(new URL('../../js/i18n.js', import.meta.url), 'utf8');
  // EN category rerender regression: rerender runs BEFORE the walker
  // inside applyInner, so fresh cards are translated in the same sweep
  // (observer is disconnected during apply and never saw them).
  const inner = i18n.slice(i18n.indexOf('function applyInner('));
  assert.ok(inner.indexOf('rerenderCategoryGridIfLangChanged') < inner.indexOf('createTreeWalker'));
  assert.equal((i18n.match(/rerenderCategoryGridIfLangChanged\(\)/g) || []).length, 1);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // Guest rollback timeout: claim release + rollback sign-out bounded.
  assert.match(mp, /return withTimeout\(\(async \(\) => \{[\s\S]*?username claim release/);
  assert.equal((mp.match(/withTimeout\(trackedSignOut\([^)]*\), 5000, 'guest rollback sign-out'\)/g) || []).length, 2); // round7 tracked sign-out
  assert.doesNotMatch(mp, /roomLang|queuePublicLobby|matchmaking/); // v122 rooms removed
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  // Admin idle elapsed check before activity reset + on tab return;
  // persist throttle keyed on last persist; missing timestamp discarded.
  assert.match(admin, /if \(lastActivityAt && now - lastActivityAt >= IDLE_MS\) \{ expireIdleSession\(\); return; \}/);
  assert.match(admin, /const persist = now - lastIdlePersistAt > 60000;/);
  assert.match(admin, /visibilitychange/);
  assert.match(admin, /if \(saved && \(!saved\.lastActivityAt \|\| Date\.now\(\) - Number\(saved\.lastActivityAt\) > IDLE_MS\)\)/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v122 rooms removed source guards', async () => {
  const i18n = await readFile(new URL('../../js/i18n.js', import.meta.url), 'utf8');
  assert.match(i18n, /Daily Challenge:<\/strong> verified-email players only/);
  assert.doesNotMatch(i18n, /Rooms:<\/strong>/);
  assert.match(i18n, /max 3 per round\./);
  assert.doesNotMatch(i18n, /1 online/);
  assert.match(i18n, /difficulty rises every 10 correct answers/);
  assert.match(i18n, /Signing in… \(1\/3\)/);
  assert.match(i18n, /Reserving your username… \(2\/3\)/);
  assert.match(i18n, /Setting up your account… \(3\/3\)/);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  const index = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const core = await readFile(new URL('../src/core.js', import.meta.url), 'utf8');
  for (const src of [mp, app, index, idx, core]) {
    assert.doesNotMatch(src, /screen-friends|go-friends|room-live-board|data-emote|matchmaking|createRoom|joinRoom|randomWorld|sendEmote/);
  }
  assert.doesNotMatch(index, /qrcode/);
  assert.match(core, /MODES = \['solo', 'daily', 'speed'\]/);
  assert.doesNotMatch(idx, /api\/round\/join/);
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  assert.equal(rules.rules.rooms, undefined);
  assert.equal(rules.rules.matchmaking, undefined);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
  assert.doesNotMatch(sw, /qrcode/);
});

test('v123 admin fixes source guards', async () => {
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  // Ban cleans current boards and names denied ones; unban does not.
  assert.match(admin, /const boards = target \? await cleanupPlayerBoards\(uid, gen, capturedKeys\) : \{ denied: \[\], unknown: \[\] \};/); // audit: captured+current periods (midnight rollover)
  assert.match(admin, /انحظر الحساب وانمسحت نقاطه من اللوحات/);
  // Delete/PIN-reset report partial success honestly (boards + claim).
  assert.match(admin, /return \(sawOtherOwner \? 'not-owner' : 'none'\) \+ suffix;/); // audit: multi-candidate claim keys + partial suffix
  assert.match(admin, /function claimCandidateKeys\(pl\)/);
  assert.match(admin, /انحذفت بيانات اللاعب جزئياً/);
  assert.match(admin, /انصفّر الـ PIN جزئياً/);
  // Duplicate question title warning across both pools, normalised.
  assert.match(admin, /function findDuplicateQuestions\(title, target, id\)/);
  assert.match(admin, /أكو سؤال بنفس العنوان تقريباً/);
  // Render caps: suggestions slice + players cached capped re-render.
  assert.match(admin, /const RENDER_CAP = 100;/);
  assert.match(admin, /list\.slice\(0, renderLimits\.suggestions\)/); // round11 show-more limits
  assert.match(admin, /matched\.slice\(0, renderLimits\.players\)/);
  assert.match(admin, /const debouncedRenderPlayers = debounce\(\(\) => \{/); // debounced search render
  assert.match(admin, /playersSearch\.addEventListener\('input', \(\) => \{\n        debouncedRenderPlayers\(\);/);
  // Non-admin account gets a plain rejection, UID kept for rule setup.
  assert.match(admin, /هذا الحساب ما عنده صلاحية أدمن/);
  assert.match(admin, /هذا الحساب مو حساب أدمن/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v125 leaderboard fallback source guards', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // Ordered query first, plain-read fallback (live rules may lack
  // .indexOn), client sort + slice, permission vs connection message.
  assert.match(mp, /async function fetchBoardEntries\(path, opts = \{\}\)/); // rounds12-20 cache/dedupe wrapper
  assert.match(mp, /orderByChild\('score'\)\.limitToLast\(200\)/); // round6 tie window
  assert.match(mp, /readEntries\(db\.ref\(path\), 1000\)/); // rounds12-20 bounded plain fallback, never on timeout
  assert.match(mp, /const top = rows\.slice\(0, tabAtStart === 'challenge' \? 20 : 10\);/); // challenge top-20, others top-10
  assert.match(mp, /The leaderboard is unavailable right now\./);
  assert.doesNotMatch(mp, /orderByChild\('score'\)\.limitToLast\(10\)/);
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /res\.reason === 'rules'/);
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  // Repo rules: all four board paths public-read with score index.
  assert.equal(rules.rules.leaderboardGolden['.read'], true);
  assert.deepEqual(rules.rules.leaderboardGolden['.indexOn'], ['score']);
  assert.equal(rules.rules.leaderboardDaily.$day['.read'], true);
  assert.equal(rules.rules.leaderboardWeekly.$week['.read'], true);
  assert.equal(rules.rules.leaderboardChallenge.$window['.read'], true);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v126 golden skip, hint -20, wrong dedupe, admin modal wipe, EN guest note', async () => {
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /تخطي السؤال/); assert.match(app, /serverNextSpeed\(0, true\)/);
  assert.match(app, /already_wrong/); assert.doesNotMatch(app, /-50 نقطة/);
  const idx = await readFile(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /body\.skip === true/);
  const core = await readFile(new URL('../../worker/src/core.js', import.meta.url), 'utf8');
  assert.match(core, /HINT_COST = 20/); assert.match(core, /already_wrong/);
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /\.modal-backdrop input/);
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /your points do not count on the leaderboard/);
});

test('v127 admin easy stats from existing data', async () => {
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /function renderPlayerStats\(\)/);
  assert.match(admin, /isGuestPlayer/);
  assert.match(admin, /stat-best-golden/);
  assert.match(admin, /stat-daily-coverage/);
  assert.match(admin, /dbRequest\('players', 'GET', undefined, false, gen[,)]/); // round11 gen-threaded
  const html = await readFile(new URL('../../management-ayad-7x9k.html', import.meta.url), 'utf8');
  for (const id of ['stat-players','stat-guests','stat-registered','stat-banned','stat-games','stat-score','stat-qs-ar','stat-qs-en','stat-daily-coverage']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v128 admin JSON import {questions,daily} merge-only', async () => {
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../../management-ayad-7x9k.html', import.meta.url), 'utf8');
  for (const id of ['json-import-file','btn-import-json','json-import-status']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /accept="\.json,application\/json"/);
  // Parse + full validation before any write; exactly 10 items.
  assert.match(admin, /function parseJsonImportFile\(root, allowedCategoryIds = null\)/); // round9 seed reuses import validation
  assert.match(admin, /function validateJsonImportPool\(list, pool, allowedCategoryIds = null\)/); // round9 seed categories
  assert.match(admin, /rawItems\.length !== 10/);
  assert.match(admin, /\['__proto__', 'constructor', 'prototype'\]\.includes\(id\)/);
  assert.match(admin, /عنوان مكرر داخل الملف/);
  // Merge-only: existing ID or duplicate title skipped, never overwritten.
  assert.match(admin, /existingIdsLower\.has\(rec\.id\.toLowerCase\(\)\)[\s\S]{0,120}existingTitles\.has\(normalizeTitle\(rec\.title\)\)/); // round11 case-insensitive merge-only
  assert.match(admin, /بدون استبدال/);
  // Backup first, chunked PATCH writes, honest partial failure.
  assert.match(admin, /const JSON_IMPORT_CHUNK = 50;/);
  assert.match(admin, /await downloadBackup\(\);/); // round6 awaited pre-import backup
  assert.match(admin, /await dbRequest\(path, 'PUT', rec, false, gen, ifMatch\(r\.etag\)\);/); // conditional per-record import PUT (merge-only, no chunk PATCH overwrite)
  assert.match(admin, /فشل بنص الاستيراد/);
  // Pending parsed file + status wiped on logout/expiry.
  assert.match(admin, /jsonImportPending = null;/);
  assert.match(admin, /json-import-status/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v130 offensive username filter', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const code = mp.slice(mp.indexOf('const OFFENSIVE_SUBSTRINGS'), mp.indexOf('// END offensive'));
  const isOffensiveName = new Function(`${code}; return isOffensiveName;`)();
  // Normal names, incl. religious names, must pass.
  for (const n of ['Abdullah', 'Mohammed', 'Ahmed', 'Ayad', 'عبدالله', 'محمد', 'أحمد', 'نور الإسلام', 'سبحان الله', 'سيف الإسلام', 'Hassan', 'Essex', 'زبير', 'نيكولاس', 'Scunthorpe', 'Grape', 'Dickens', 'Islam', 'حب الله', 'Fatima', 'علي', 'حسين']) {
    assert.equal(isOffensiveName(n), false, n);
  }
  // Profanity/insults and insults to God/Islam are blocked.
  for (const n of ['fuckyou', 'bitch123', 'fuuuck', 'fuckallah', 'antiislam', 'killmuslims', 'شرموطة', 'ابن الكلب', 'سب الله', 'لعن النبي', 'ضد الإسلام', 'محمد الكلب', 'كس امك', 'طيزك', 'sex', 'sharmouta', 'قحبة', 'منيوك', 'fuck islam', 'يكره الإسلام', 'كفر بالله', 'يا حمار', 'pornstar', 'زبالة']) {
    assert.equal(isOffensiveName(n), true, n);
  }
  // Wired into guest claim, profile rename and derived display name.
  assert.equal((mp.match(/isOffensiveName\(/g) || []).length, 4); // def + board read + safeDisplayName + shared validateUsername (round11)
  const rules = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  assert.match(rules, /!\$key\.matches\(\/administrator\|admin\|sullam/); // v139 reserved+offensive contains
  JSON.parse(rules);
});

test('v131 verification email language follows site language', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /auth\.languageCode = isEn\(\) \? 'en' : 'ar'/);
  // Set before both sendEmailVerification calls (register + resend)
  // and before sendPasswordResetEmail (v132).
  assert.equal((mp.match(/applyAuthLanguage\(\);/g) || []).length, 3);
  assert.equal((mp.match(/sendEmailVerification\(authActionSettings\(\)\)/g) || []).length, 2);
  assert.ok(mp.indexOf('applyAuthLanguage();') < mp.indexOf('regUser.sendEmailVerification(authActionSettings())'));
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v132 password reset email language follows site language', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.equal((mp.match(/sendPasswordResetEmail\(email, authActionSettings\(\)\)/g) || []).length, 1);
  assert.ok(mp.indexOf('applyAuthLanguage();') < mp.indexOf('auth.sendPasswordResetEmail(email, authActionSettings())'));
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v133 branded auth-action page handles verify/reset without leaking code', async () => {
  const page = await readFile(new URL('../../auth-action.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../../js/auth-action.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  const headers = await readFile(new URL('../../_headers', import.meta.url), 'utf8');
  // Both Firebase modes handled with the compat Auth API.
  assert.match(js, /mode !== 'verifyEmail' && mode !== 'resetPassword'/);
  assert.match(js, /auth\.applyActionCode\(code\)/);
  assert.match(js, /auth\.verifyPasswordResetCode\(code\)/);
  assert.match(js, /auth\.confirmPasswordReset\(code, next\)/);
  // Language from Firebase lang param, else site language.
  assert.match(js, /params\.get\('lang'\)/);
  assert.match(js, /localStorage\.getItem\('sullam_lang'\)/);
  assert.match(js, /auth\.languageCode = lang/);
  // Code stripped from URL, never logged or stored.
  assert.match(js, /history\.replaceState\(null, '', window\.location\.pathname \+ \(keepStr \? '\?' \+ keepStr : ''\)\)/); // round7 strip oobCode, keep mode
  assert.doesNotMatch(js, /console\./);
  assert.doesNotMatch(js, /localStorage\.setItem\([^)]*code/);
  // No timed auto-redirect on success (it yanked screen-reader
  // users away mid-read): the explicit home link is the way back.
  assert.doesNotMatch(js, /window\.location\.replace/);
  assert.doesNotMatch(js, /window\.location\.href\s*=/);
  assert.match(js, /No timed auto-redirect/);
  assert.match(js, /function showHome\(\)/);
  assert.match(page, /id="auth-home" href="\.\/"/);
  // Password form present.
  assert.match(page, /id="auth-reset-form"/);
  assert.match(page, /autocomplete="new-password"/);
  assert.match(page, /name="referrer" content="no-referrer"/);
  assert.match(page, /\?v=183/);
  // SW never intercepts code-bearing navigations; round10 dropped
  // auth-action from precache (dead CORE entry, no-store storage).
  assert.match(sw, /sullam-v183/);
  assert.doesNotMatch(sw, /'\.\/auth-action\.html'/);
  assert.doesNotMatch(sw, /management-ayad/); // round11 panel slug never in public SW\n  assert.match(sw, /auth-action\(\\.html\)\?/); // anchored extensionless bypass
  assert.match(headers, /\/auth-action\.html\n {2}Cache-Control: no-store/);
});

test('v134 email action links continue back to game home', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /const authActionSettings = \(\) => \(\{ url: location\.origin \+ '\/index\.html', handleCodeInApp: false \}\);/);
  assert.equal((mp.match(/authActionSettings\(\)/g) || []).length, 3); // 3 call sites
  assert.equal((mp.match(/sendEmailVerification\(authActionSettings\(\)\)/g) || []).length, 2);
  assert.equal((mp.match(/sendPasswordResetEmail\(email, authActionSettings\(\)\)/g) || []).length, 1);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/);
  assert.match(sw, /\?v=183/);
});

test('v135 audit fixes: no legacy recording, hint fact withheld, solo exclusion', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mp, /legacy fallback|legacy write below/);
  assert.doesNotMatch(mp, /stats`\)\.transaction|leaderboardChallenge\/\$\{done\.windowId\}/);
  assert.doesNotMatch(app, /nextSpeedQuestion\(\)/);
  assert.match(app, /advanceSpeedRun\(\); \/\/ v135 local Golden skip/);
  assert.doesNotMatch(app, /factPart/);
  assert.match(app, /excludeIds: excludeIdsPayload\(mode\)/); // v136 body-capped last-100
  // Hint response carries no fact.
  const st = soloRound(); st.players['uid:u1'].score = 100;
  const h = applyHint(st, 'uid:u1', NOW, () => 0);
  assert.equal('fact' in h, false);
  // Solo: excluding 60 of 100 still honours exclusion (fresh 40 >= floor 25).
  const bank135 = { questions: Array.from({ length: 100 }, (_, i) => ({ id: 'q' + i, lang: 'ar', category: 'gen', title: 't', items: [] })), daily: [] };
  const excl = Array.from({ length: 60 }, (_, i) => 'q' + i);
  for (let i = 0; i < 20; i++) {
    const picked = selectStartQuestion(bank135, { mode: 'solo', lang: 'ar', category: 'gen', excludeIds: excl, rand: () => i / 20 });
    assert.ok(!excl.includes(picked.id), 'excluded question picked: ' + picked.id);
  }
});

test('v136: pending at preserved + bad_token dropped, seen reorder, golden holds, record meta, daily hash', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/); assert.match(sw, /\?v=183/);
  // 1) pending: original at preserved, bad_token/expired dropped not requeued.
  assert.match(mp, /pendingAt: Number\(pending\.at\)/);
  assert.match(mp, /e\.code === 'bad_token' \|\| e\.code === 'expired'/);
  assert.doesNotMatch(mp, /token: opts\.token, at: Date\.now\(\)/);
  // 2) seen delete+add reorder; 100 long excludeIds fit the body cap.
  assert.match(app, /state\.seen\.delete\(id\); state\.seen\.add\(id\);/);
  const startBody = JSON.stringify({ mode: 'solo', lang: 'ar', category: 'gen', excludeIds: Array.from({ length: 100 }, (_, i) => 'q_' + 'x'.repeat(20) + i) });
  assert.ok(startBody.length > 2048, 'fixture must exceed old cap: ' + startBody.length);
  assert.equal(parseJsonBody(startBody).excludeIds.length, 100);
  // 3) Golden: nextBusy held across retry wait, guess blocked, stale finish guard.
  assert.match(app, /nextBusy \+ guess lock STAY held across the retry wait/);
  assert.match(app, /state\.verifierBusy \|\| state\.hintBusy \|\| state\.nextBusy/);
  assert.match(app, /if \(!state\.active \|\| state\.nextBusy \|\| state\.hintBusy\) return;/);
  assert.match(app, /state\.verifierRoundId !== roundId\) \{\n        if \(state\.speedFinishBusy === speedFinishToken\) state\.speedFinishBusy = false;\n        syncDiscardBtn\(\); return;\n      \}/); // round8 discard sync + round9 token guard
  // 4) record already/meta stored + returned.
  assert.match(idx, /already: true, stepsDone: begin\.body\.steps/);
  assert.match(idx, /prevFound: beginMeta\.prevFound, newFound: beginMeta\.newFound/);
  assert.match(idx, /\.\.\.\(streak != null \? \{ streak \} : \{\}\)/); // v137 meta carries streak; round11 omitted when unknown
  assert.match(idx, /cleanRecordMeta\(body\.meta\)/);
  // 5) daily hash: pool divisible by 3 no longer collapses to one index,
  // deterministic, and client carries the identical FNV-1a constants.
  const pool3 = [0, 1, 2].map((i) => ({ id: 'd' + i, lang: 'ar', category: 'gen', title: 't', items: [] }));
  const picks = new Set();
  for (let d = 1; d <= 31; d++) {
    const win = { date: `2027-01-${String(d).padStart(2, '0')}`, slot: 0 };
    const q = pickDailyQuestion(pool3, win, 'ar');
    assert.equal(q.id, pool3[dailyPickHash(win.date, 'ar', 0) % 3].id);
    picks.add(q.id);
  }
  assert.ok(picks.size > 1, 'daily pool of 3 collapsed: ' + [...picks]);
  assert.match(app, /0x811c9dc5/); assert.match(app, /0x01000193/);
  assert.doesNotMatch(app, /\* 3 \+ win\.slot/);
});

test('v137 name impersonation: canonical key, reserved leet/digits, claimed-only board name', async () => {
  // Canonicalisation: folds, tatweel/diacritics/invisibles, accents, digits.
  assert.equal(canonicalNameKey('Ayad'), 'ayad');
  assert.equal(canonicalNameKey('أياد'), 'اياد');
  assert.equal(canonicalNameKey('آياد'), canonicalNameKey('اياد'));
  assert.equal(canonicalNameKey('مُحَمَّد'), 'محمد');
  assert.equal(canonicalNameKey('محمــد'), 'محمد');
  assert.equal(canonicalNameKey('Émile'), 'emile');
  assert.equal(canonicalNameKey('a.y.a.d'), 'ayad');
  assert.equal(canonicalNameKey('Ayad\u200B'), 'ayad');
  assert.equal(canonicalNameKey('گيمر'), 'كيمر');
  // Non-Latin/Arabic scripts reject outright (lookalike impersonation).
  assert.equal(canonicalNameKey('аdmin'), ''); // Cyrillic а
  assert.equal(canonicalNameKey('ayadЖ'), '');
  assert.equal(canonicalNameKey('玩家'), '');
  // Reserved with leet and/or trailing digits (incl. Arabic-Indic).
  for (const n of ['admin', 'adm1n', '4dmin', 'admin123', 'support99', 'su11am', 'player1', 'ادمن', 'ادمن٩٩', 'لاعب']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, n);
  }
  for (const n of ['ayad', 'محمد', 'modern']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), false, n);
  }
  // v139 reserved-contains: adminx/playerone now reserved too.
  for (const n of ['adminx', 'playerone', 'xsullamx']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, n);
  }
  // Board name: only claimed username with matching key + ownership.
  assert.equal(boardNameFromProfile({ username: 'Ayad', usernameKey: 'ayad', name: 'Admin' }, 'u1', 'u1'), 'Ayad');
  assert.equal(boardNameFromProfile({ username: 'Ayad', usernameKey: 'ayad' }, 'u2', 'u1'), 'لاعب'); // not owner
  assert.equal(boardNameFromProfile({ username: 'Ayad', usernameKey: 'other' }, 'u1', 'u1'), 'لاعب'); // key mismatch
  assert.equal(boardNameFromProfile({ name: 'Ayad' }, 'u1', 'u1'), 'لاعب'); // prof.name never boards
  assert.equal(boardNameFromProfile({ username: 'admin', usernameKey: 'admin' }, 'u1', 'u1'), 'لاعب'); // reserved
  assert.equal(boardNameFromProfile({ username: 'аdmin', usernameKey: 'admin' }, 'u1', 'u1'), 'لاعب'); // lookalike
  assert.equal(boardNameFromProfile(null, 'u1', 'u1'), 'لاعب');
  // Client mirrors + no email-prefix fallback + no derived exceptions.
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /function isReservedNameKey\(key\)/);
  assert.doesNotMatch(mp, /split\('@'\)\[0\]/);
  assert.doesNotMatch(mp, /derivedName|derived0/);
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /boardNameFromProfile\(prof, owner, payload\.uid\)/);
  assert.match(idx, /usernames\/\$\{encodeURIComponent\(candKey\)\}/);
  assert.doesNotMatch(idx, /prof\.username \|\| prof\.name/);
  // Repo rules: usernames key 2-40 canonical charset + reserved denylist,
  // name/username reserved denylist, placeholders stay.
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  const uk = rules.rules.usernames.$key['.validate'];
  assert.match(uk, /\$key\.length >= 2 && \$key\.length <= 40/);
  assert.match(uk, /\$key\.matches\(\/\^\[a-z0-9/);
  assert.match(uk, /adm1n/);
  assert.match(rules.rules.players.$uid.name['.validate'], /matches/);
  assert.match(rules.rules.players.$uid.username['.validate'], /matches/);
  assert.match(rules.rules.players.$uid.usernameKey['.validate'], /length >= 2/);
  assert.ok(JSON.stringify(rules).includes('__ADMIN_UID__'));
});

test('v137 server streak: nextDailyStreak retention logic + nextStats + window date', async () => {
  // First daily, consecutive, freeze save, gap reset, perfect/7-day freeze.
  assert.deepEqual(nextDailyStreak({}, '2026-12-27'),
    { dailyStreak: 1, dailyBestStreak: 1, dailyFreezes: 1, lastDailyDate: '2026-12-27', dailyRecentDates: ['2026-12-27'],
      // round9: epoch anchor finalized 31 days behind the newest date
      dailyAnchorDate: '2026-11-26', dailyAnchorStreak: 0, dailyAnchorFreezes: 1, dailyAnchorBestStreak: 0 });
  assert.equal(nextDailyStreak({ dailyStreak: 3, dailyBestStreak: 5, dailyFreezes: 1, lastDailyDate: '2026-12-26' }, '2026-12-27').dailyStreak, 4);
  const frozen = nextDailyStreak({ dailyStreak: 3, dailyBestStreak: 3, dailyFreezes: 1, lastDailyDate: '2026-12-25' }, '2026-12-27');
  assert.deepEqual([frozen.dailyStreak, frozen.dailyFreezes], [4, 0]); // missed day burns shield
  const gap = nextDailyStreak({ dailyStreak: 9, dailyBestStreak: 9, dailyFreezes: 0, lastDailyDate: '2026-12-20' }, '2026-12-27');
  assert.deepEqual([gap.dailyStreak, gap.dailyBestStreak], [1, 9]);
  assert.equal(nextDailyStreak({ dailyStreak: 6, dailyBestStreak: 6, dailyFreezes: 0, lastDailyDate: '2026-12-26' }, '2026-12-27').dailyFreezes, 1); // 7th day earns freeze
  assert.equal(nextDailyStreak({ dailyStreak: 1, dailyBestStreak: 1, dailyFreezes: 0, lastDailyDate: '2026-12-26' }, '2026-12-27', true).dailyFreezes, 1); // perfect earns freeze
  // Same date is a no-op (retry cannot double-credit the streak).
  const same = nextDailyStreak({ dailyStreak: 4, dailyBestStreak: 4, dailyFreezes: 2, lastDailyDate: '2026-12-27' }, '2026-12-27');
  assert.deepEqual([same.dailyStreak, same.dailyFreezes, same.lastDailyDate], [4, 2, '2026-12-27']);
  // nextStats: daily advances, non-daily preserves.
  const d = nextStats({ games: 1, dailyStreak: 2, dailyBestStreak: 2, dailyFreezes: 1, lastDailyDate: '2026-12-26' },
    { mode: 'daily', score: 90, found: 7, day: '2026-12-27', now: Date.UTC(2026, 11, 27, 12) });
  assert.equal(d.streak, 3); assert.equal(d.value.lastDailyDate, '2026-12-27');
  const solo = nextStats(d.value, { mode: 'solo', score: 10, found: 1, day: '2026-12-28', now: Date.UTC(2026, 11, 28, 12) });
  assert.deepEqual([solo.value.dailyStreak, solo.value.lastDailyDate], [3, '2026-12-27']);
  // Record day/week come from the Daily window, not finish time.
  const afterMidnight = Date.UTC(2026, 11, 28, 22, 30); // 2026-12-29 01:30 Baghdad
  assert.deepEqual(recordDayWeek({ mode: 'daily', dailyWindowId: '2026-12-27-0', finishedAt: afterMidnight }, afterMidnight),
    { day: '2026-12-27', week: '2026-W52' });
  assert.equal(recordDayWeek({ mode: 'solo', finishedAt: afterMidnight }, afterMidnight).day, '2026-12-29');
  // Worker ignores body.streak; client sends none; rules validate fields.
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(idx, /Number\(body\.streak\)/);
  assert.match(idx, /streak: challengeStreak \?\? streak \?\? 0, submittedAt: Number\(payload\.finishedAt\)/); // round11 board row 0 when streak unknown, finish-time tiebreak
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mp, /retentionStreak/);
  assert.match(mp, /syncRetentionStreak\(resp\)/);
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  for (const f of ['dailyStreak', 'dailyBestStreak', 'dailyFreezes', 'lastDailyDate',
    'dailyRecentDates', 'dailyPerfectDates', 'dailyFreezeBurnDates',
    'dailyAnchorDate', 'dailyAnchorLastDate', 'dailyAnchorStreak',
    'dailyAnchorBestStreak', 'dailyAnchorFreezes']) {
    assert.ok(rules.rules.players.$uid.stats[f], f);
  }
  // round9 bounded lists: recent/perfect indices 0..30, burns 0..15.
  const statsRules = rules.rules.players.$uid.stats;
  for (const [list, max] of [['dailyRecentDates', 30], ['dailyPerfectDates', 30], ['dailyFreezeBurnDates', 15]]) {
    assert.ok(statsRules[list][String(max)], `${list}[${max}]`);
    assert.equal(statsRules[list][String(max + 1)], undefined, `${list} cap`);
    assert.equal(statsRules[list].$other['.validate'], false, `${list} $other`);
  }
});

test('v137 token re-mint + record lease + hint idempotency', async () => {
  // Hint replay: same hintRequestId charges once, returns same hint.
  const st = soloRound(); st.players['uid:u1'].score = 100;
  const h1 = applyHint(st, 'uid:u1', NOW, () => 0, st.questionId, 'req-1');
  const scoreAfter = st.players['uid:u1'].score;
  const h2 = applyHint(st, 'uid:u1', NOW, () => 0.9, st.questionId, 'req-1');
  assert.equal(h2.replayed, true);
  assert.equal(h2.rank, h1.rank);
  assert.equal(st.players['uid:u1'].score, scoreAfter);
  assert.equal(st.players['uid:u1'].hintsUsed, 1);
  const h3 = applyHint(st, 'uid:u1', NOW, () => 0, st.questionId, 'req-2');
  assert.equal(h3.replayed, undefined);
  assert.equal(st.players['uid:u1'].hintsUsed, 2);
  // Re-mint shape: same payload/jti/finishedAt, fresh iat/exp verifies.
  const payload = resultPayload(st, 'uid:u1', NOW);
  const reminted = { ...payload, iat: NOW + 3600_000, exp: NOW + 3600_000 + 30 * 60_000 };
  const token = await signResult(reminted, 'test-secret');
  const verified = await verifyResult(token, 'test-secret', NOW + 3600_000);
  assert.equal(verified.jti, payload.jti);
  assert.equal(verified.finishedAt, payload.finishedAt);
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /re-minted on re-finish/);
  assert.match(idx, /leaseId/);
  assert.match(idx, /lease_lost/);
  assert.match(idx, /monotonic/);
  assert.doesNotMatch(idx, /record-step', \{[\s\S]{0,200}\}\)\.catch\(\(\) => \{\}\)/);
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /hintRequestId/);
  assert.match(app, /openDaily[\s\S]*?done0\.resultToken/); // daily recovery
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  assert.match(mp, /addEventListener\('online'/);
  assert.match(mp, /queueChallengeRetry/);
});

test('v137 batch: sugg constants, titles auth, ban fail-closed, golden skip cap, validation tightening', async () => {
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /const SUGG_COOLDOWN_MS = 60 \* 1000;/);
  assert.match(app, /const SUGG_DAILY_MAX = 5;/);
  assert.match(app, /const SUGG_RATE_KEY = 'sullam_sugg_rate';/);
  assert.match(app, /let suggestMode = 'quick';/);
  assert.match(app, /auth_required/); // titles 401 quiet before sign-in
  assert.match(app, /skip_cap/);
  assert.match(app, /if \(mode === 'solo' \|\| mode === 'speed'\) markSeen\(q\.id/); // Golden counts as seen
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /titlesAuth/);
  assert.match(idx, /from_question_required/);
  assert.match(idx, /SPEED_SKIP_CAP/);
  assert.equal((idx.match(/playerIdentity\(request, env, \{/g) || []).length, 3); // start + actions + record, explicit ban modes
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /playerStatsError/);
  assert.match(admin, /buildJsonImportPlan/);
  assert.match(admin, /re-plan after confirm/);
  assert.match(admin, /معرّف مكرر بين الفردي واليومي/);
  // Validation: substring no longer real-word; short candidates exact-only.
  const { isRealWord, matchesAnswer, buildUniverse } = await import('../src/validation.js');
  const uni = buildUniverse([{ items: [{ name: 'البرغر', aliases: [] }], validPool: ['ملح'] }]);
  assert.equal(isRealWord('برغ', { validPool: [] }, uni), false); // fragment of برغر
  assert.equal(isRealWord('ملح', { validPool: [] }, uni), true);
  assert.equal(matchesAnswer('ملحا', { name: 'ملح', aliases: [] }), false); // 3-char candidate exact only
  assert.equal(matchesAnswer('بغداد', { name: 'بغداد', aliases: [] }), true);
  assert.equal(matchesAnswer('بغدا', { name: 'بغداد', aliases: [] }), false); // fragment
  // Canonical wrong-guess dedupe in worker guess path.
  const core = await readFile(new URL('../src/core.js', import.meta.url), 'utf8');
  assert.match(core, /const wrongKey = canonical\(raw\)/);
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /sullam-v183/); assert.match(sw, /\?v=183/);
});

test('v138: recording ledger alarm only extends; /consume removed (round11)', async () => {
  const { RoundDO } = await import('../src/index.js');
  const store = new Map(); let alarmAt = null;
  const state = {
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      getAlarm: async () => alarmAt,
      setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { store.clear(); alarmAt = null; },
    },
    blockConcurrencyWhile: (fn) => fn(),
  };
  const doObj = new RoundDO(state, {});
  const call = async (path, body) => {
    const res = await doObj.fetch(new Request(`https://round.internal${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };
  const exp = Date.now() + 3600_000;
  const ledgerAlarm = exp + 7 * 24 * 3600_000; // round9: ledger matches 7d finished-round retention
  // Record fully: ledger alarm = token exp + 7d.
  const begin = await call('/record-begin', { exp });
  assert.equal(begin.body.state, 'new');
  assert.equal(alarmAt, ledgerAlarm);
  const end = await call('/record-end', { done: true, exp, leaseId: begin.body.leaseId });
  assert.equal(end.body.ok, true);
  assert.equal(alarmAt, ledgerAlarm);
  // /consume (the old result/verify path) is gone: it 404s and
  // cannot shorten the ledger alarm.
  const consumed = await call('/consume', { exp });
  assert.equal(consumed.status, 404);
  assert.equal(alarmAt, ledgerAlarm);
  // Ledger still here: a re-record reports done/already, never 'new'.
  const again = await call('/record-begin', { exp: exp + 3600_000 });
  assert.equal(again.body.state, 'done');
});

test('v138: .assetsignore excludes VCS/deps/secrets; auth-action classes compiled; rules UID-placeholder', async () => {
  const ignore = await readFile(new URL('../../.assetsignore', import.meta.url), 'utf8');
  for (const line of ['.git', '.git/**', '.*', '.wrangler', 'node_modules', '.env', '.env.*']) {
    assert.ok(ignore.split('\n').includes(line), `.assetsignore missing ${line}`);
  }
  const tw = await readFile(new URL('../../tailwind.config.js', import.meta.url), 'utf8');
  assert.match(tw, /auth-action\.html/);
  const css = await readFile(new URL('../../css/tailwind.css', import.meta.url), 'utf8');
  assert.ok(css.includes(String.raw`.bg-\[var\(--accent-2\)\]{background-color:var(--accent-2)}`));
  assert.ok(css.includes(String.raw`.min-h-\[48px\]{min-height:48px}`));
  const rules = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  JSON.parse(rules);
  assert.equal((rules.match(/__VERIFIER_UID__/g) || []).length, 21); // + suggest/username/owner/tombstone grants
  assert.ok(!rules.includes('verifier@sullam')); // no registrable email-claim grant
});

test('v139 board name: offensive + reserved-contains never boards', () => {
  assert.equal(isReservedNameKey('xadminx'), true);
  assert.equal(isReservedNameKey('sullamking'), true);
  assert.equal(isReservedNameKey('modern'), false); // mod exact-only
  assert.equal(isOffensiveName('fuckyou'), true);
  assert.equal(isOffensiveName('شرموط'), true);
  assert.equal(isOffensiveName('hassan'), false);
  assert.equal(isOffensiveName('عبدالله'), false);
  const prof = (username) => ({ username, usernameKey: canonicalNameKey(username) });
  assert.equal(boardNameFromProfile(prof('xadminx'), 'u1', 'u1'), 'لاعب');
  assert.equal(boardNameFromProfile(prof('fuckyou'), 'u1', 'u1'), 'لاعب');
  assert.equal(boardNameFromProfile(prof('ayad99'), 'u1', 'u1'), 'ayad99');
});

test('v139 repeat guesses do not burn the oracle cap', () => {
  const st = soloRound();
  const p = st.players['uid:u1'];
  applyGuess(st, 'uid:u1', 'زقزق', bank.universe, NOW);
  applyGuess(st, 'uid:u1', 'زقزق', bank.universe, NOW);
  assert.equal(p.guessCount, 1); // repeat unrecognized free
  applyGuess(st, 'uid:u1', 'ملح', bank.universe, NOW);
  const again = applyGuess(st, 'uid:u1', 'الملح', bank.universe, NOW);
  assert.equal(again.result, 'already_wrong');
  assert.equal(p.guessCount, 2); // repeat wrong free
  assert.equal(p.attempts, 4);
});

test('v139 solo recent fallback + Golden exclude seed + difficulty ceil', () => {
  const mk = (id, diff) => ({ id, category: 'gen', lang: 'ar', title: id, difficulty: diff, items: tenItems('x') });
  const many = normalizeBank({ questions: Array.from({ length: 20 }, (_, i) => mk(`q${i}`, i)), daily: [] });
  // Exclude 18 of 20: fresh=2 below floor(5) -> keep most recent excluded.
  const excludeIds = Array.from({ length: 18 }, (_, i) => `q${i}`); // newest q17
  for (let t = 0; t < 50; t++) {
    const picked = selectStartQuestion(many, { mode: 'solo', lang: 'ar', category: 'gen', excludeIds, rand: () => t / 50 });
    assert.ok(!['q17', 'q16', 'q15'].includes(picked.id), `recent repeat ${picked.id}`);
  }
  // Golden seed excludes seen when enough remain.
  const seen = Array.from({ length: 10 }, (_, i) => `q${i}`);
  for (let t = 0; t < 20; t++) {
    const picked = selectStartQuestion(many, { mode: 'speed', lang: 'ar', excludeIds: seen, rand: () => t / 20 });
    assert.ok(!seen.includes(picked.id));
  }
  // Ceil window: 10 questions, level 2 window is the hardest
  // ceil(10/3)=4. Explicit difficulty clamps to the [1,4] Golden
  // scale (round11), so the window is all clamped-4 questions.
  const pool = many.questions.slice(0, 10);
  const hardest = pickSpeedQuestion(pool, [], 2, '', () => 0.99);
  assert.ok(hardest.difficulty >= 4);
});

test('v139 validation folds: digits/Persian/accent/transposition/Allah', async () => {
  const v = await import('../src/validation.js');
  assert.equal(v.normalize('الله'), 'الله');
  assert.equal(v.normalize('Café'), 'cafe');
  assert.equal(v.normalize('١٢٣'), '123');
  assert.equal(v.normalize('۴۵۶'), '456');
  assert.equal(v.normalize('یکی'), 'يكي');
  assert.equal(v.editDistance('بغادد', 'بغداد'), 1); // transposition
  assert.equal(v.matchesAnswer('بغادد', { name: 'بغداد', aliases: [] }), true);
  assert.equal(v.matchesAnswer('الله', { name: 'الله', aliases: [] }, true), true);
  assert.equal(v.matchesAnswer('له', { name: 'الله', aliases: [] }, true), false);
});

test('v139 todayDailyTitles: only today picks, no answers', () => {
  const daily = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, category: 'gen', lang: 'ar', title: `يومي ${i}`, items: tenItems('سر') })),
    { id: 'e1', category: 'gen', lang: 'en', title: 'Daily EN', items: tenItems('secret') },
  ];
  const b = normalizeBank({ questions: [], daily });
  const titles = todayDailyTitles(b, NOW);
  assert.equal(titles.length, 2); // ar pick + en pick only
  assert.ok(!JSON.stringify(titles).includes('سر') && !JSON.stringify(titles).includes('secret'));
});

test('v139 applied-jti transforms are idempotent', () => {
  const jti = 'round1:uid:u1';
  const stats = nextStats(null, { mode: 'solo', score: 50, found: 5, day: '2026-12-30', now: NOW, jti });
  assert.equal(stats.value.appliedJti, markerForJti(jti));
  assert.equal(alreadyApplied(stats.value, jti), true);
  assert.equal(alreadyApplied(stats.value, 'other'), false);
  const row = nextPeriodRow(null, { name: 'a', score: 50, now: NOW, jti });
  assert.equal(row.appliedJti, markerForJti(jti));
  const golden = nextGoldenRow(null, { name: 'a', score: 50, now: NOW, jti });
  assert.equal(golden.appliedJti, markerForJti(jti));
  // Marker-less fallback shape unchanged for old rules.
  assert.equal(nextPeriodRow(null, { name: 'a', score: 1, now: NOW }).appliedJti, undefined);
});

test('v139 lease heartbeat extends only for the holder', async () => {
  const { RoundDO } = await import('../src/index.js');
  const store = new Map(); let alarmAt = null;
  const state = {
    storage: {
      get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); },
      getAlarm: async () => alarmAt, setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { store.clear(); },
    },
    blockConcurrencyWhile: (fn) => fn(),
  };
  const doObj = new RoundDO(state, {});
  const call = async (path, body) => {
    const res = await doObj.fetch(new Request(`https://round.internal${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };
  const begin = await call('/record-begin', { exp: Date.now() + 3600_000 });
  const before = store.get('record').leaseUntil;
  assert.ok(before - Date.now() > 60_000); // 90s lease, not 30s
  const bad = await call('/record-heartbeat', { leaseId: 'nope' });
  assert.equal(bad.status, 409);
  const ok = await call('/record-heartbeat', { leaseId: begin.body.leaseId });
  assert.equal(ok.body.ok, true);
  assert.ok(ok.body.leaseUntil >= before);
});

test('v139 source guards: titles/ban/categories/bad-token/admin/headers/sw/i18n', async () => {
  const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');
  const [idx, bankSrc, app, mp, admin, headers, sw, i18n, retention, rules, gitignore, assetsignore, styles, indexHtml] =
    await Promise.all([
      read('../src/index.js'), read('../src/bank.js'), read('../../js/app.js'), read('../../js/multiplayer.js'),
      read('../../js/admin.js'), read('../../_headers'), read('../../sw.js'), read('../../js/i18n.js'),
      read('../../js/retention.js'), read('../../database.rules.json'), read('../../.gitignore'),
      read('../../.assetsignore'), read('../../css/styles.css'), read('../../index.html'),
    ]);
  // Titles: fail-closed ban check + today-only daily + categories.
  assert.match(idx, /authenticate\(request, env, true\); \/\/ v139 fail-closed ban check/);
  assert.match(idx, /daily: titlesAuth\.registered \? todayDailyTitles\(bank, now\) : \[\]/); // round11 verified-only daily titles
  assert.match(idx, /categories: bank\.categories \|\| \[\]/);
  assert.match(bankSrc, /categories\.json/);
  assert.match(app, /titles\.categories/);
  // bannedUids tombstone everywhere.
  assert.match(idx, /bannedUids\/\$\{encodeURIComponent\(auth\.uid\)\}/);
  assert.match(rules, /"bannedUids"/);
  assert.ok((rules.match(/bannedUids/g) || []).length >= 13);
  assert.match(admin, /bannedUids\/\$\{encodeURIComponent\(uid\)\}/); // audit: uid path-encoded everywhere
  assert.doesNotMatch(admin, /bannedUids\/\$\{uid\}/);
  assert.match(rules, /"appliedJti"/);
  assert.match(idx, /dbTransactMarked/);
  assert.match(idx, /record-heartbeat/);
  // Daily bad-token recovery chain.
  assert.match(mp, /sullam:bad-token/);
  assert.match(app, /recoverDailyBadToken/);
  assert.match(app, /res\.reason === 'bad_token'/);
  assert.doesNotMatch(app, /sullam_result_token/); // dead token writes removed
  // Auth prevLocal capture + uid stamp.
  assert.match(mp, /prevLocalDaily/);
  assert.match(app, /uid: window\.SullamMultiplayer.*getUid.*v139 uid stamp/);
  // Streak stale guards + pending timer + leaderboard seq.
  assert.match(retention, /today < state\.lastDailyDate/);
  assert.match(retention, /resp\.lastDailyDate < state\.lastDailyDate/);
  assert.match(mp, /schedulePendingRetry/);
  assert.match(app, /dailyLbSeq/);
  // Gameplay client mirrors.
  assert.match(app, /appendHint/);
  assert.match(app, /Math\.ceil\(sorted\.length \/ 3\)/);
  // Admin/profile guards.
  assert.match(admin, /ما تقدر تحظر حسابك الأدمن نفسه/);
  assert.match(admin, /writeSuggestionStatus/); // round6 ETag-conditional status write
  assert.match(admin, /isValidDateKey/);
  assert.match(admin, /playerStatsError = false;/); // successful load clears error state
  assert.match(mp, /renameStage/);
  assert.doesNotMatch(mp, /isOffensiveName\(newName\) && key !== oldKey/);
  // Headers/forms/ignore/sw/css/a11y/i18n.
  assert.match(headers, /Referrer-Policy: no-referrer/);
  assert.doesNotMatch(headers, /strict-origin-when-cross-origin/);
  assert.match(indexHtml, /<form id="guess-form" method="post"/);
  assert.match(indexHtml, /id="feedback-note" role="status" aria-live="polite"/);
  assert.match(indexHtml, /id="hint-box" role="status" aria-live="polite"/);
  for (const line of ['*.pem', '*.key', 'id_rsa*', 'service-account*.json']) {
    assert.ok(gitignore.split('\n').includes(line), `.gitignore missing ${line}`);
    assert.ok(assetsignore.split('\n').includes(line), `.assetsignore missing ${line}`);
  }
  assert.match(sw, /data\/categories\.json/);
  assert.match(sw, /hero-08-king\.webp/);
  assert.match(styles, /v139 stale Tailwind/);
  assert.match(i18n, /rerenderDynamic/);
  assert.match(i18n, /#feedback-note, #hint-box/);
  assert.match(app, /goBackInApp/);
  assert.match(app, /history\.back\(\)/);
});

test('v143 verifier CORS allows custom domain sullam.xyz', async () => {
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /'https:\/\/sullam\.xyz'/);
  assert.match(idx, /'https:\/\/www\.sullam\.xyz'/);
});

test('batchA daily midnight: expiry never exceeds window end, no +2h fallback', async () => {
  const before = Date.UTC(2026, 11, 31, 20, 59); // 23:59 Baghdad
  const win = baghdadDailyWindow(before);
  const after = win.expiresAt + 60_000; // start landed after midnight
  const crossed = createRoundState({
    roundId: 'a'.repeat(32), mode: 'daily', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: after,
    dailyWindowId: win.id, dailyWindowExpiresAt: win.expiresAt,
  });
  assert.equal(crossed.expiresAt, win.expiresAt); // not after + 2h
  assert.equal(crossed.dailyWindowExpiresAt, win.expiresAt);
  assert.equal(applyGuess(crossed, 'uid:u1', 'بركر', bank.universe, after).error, 'round_expired');
  // A supplied expiry beyond the window end is capped to the window.
  const inflated = createRoundState({
    roundId: 'b'.repeat(32), mode: 'daily', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: before,
    dailyWindowId: win.id, dailyWindowExpiresAt: win.expiresAt + 2 * 3600_000,
  });
  assert.equal(inflated.expiresAt, win.expiresAt);
  // No window id: past supplied expiry stays past; missing expiry is
  // the current window end, never now + 2h past midnight.
  assert.equal(dailyWindowEndAt('', NOW - 1000, NOW), NOW - 1000);
  assert.equal(dailyWindowEndAt('', 0, NOW), baghdadDailyWindow(NOW).expiresAt);
  assert.equal(dailyWindowEndAt(win.id, 0, after), win.expiresAt);
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /daily_window_expired/); // start re-checks crossing before init
});

test('batchA normalizeQuestion: exactly 10 valid, no dup canonical, no punctuation names', () => {
  const base = { id: 't1', title: 'عنوان', lang: 'ar', category: 'gen' };
  assert.ok(normalizeQuestion({ ...base, items: tenItems('جواب') }));
  assert.equal(normalizeQuestion({ ...base, items: tenItems('جواب').slice(0, 9) }), null); // 9
  assert.equal(normalizeQuestion({ ...base, items: [...tenItems('جواب'), { rank: 11, name: 'زائد', aliases: [] }] }), null); // 11
  const punct = tenItems('جواب'); punct[0] = { rank: 1, name: '!!!؟؟', aliases: [] };
  assert.equal(normalizeQuestion({ ...base, items: punct }), null);
  const dupName = tenItems('جواب');
  dupName[0] = { rank: 1, name: 'البرغر', aliases: [] };
  dupName[1] = { rank: 2, name: 'بركر', aliases: [] }; // canonical duplicate of rank 1
  assert.equal(normalizeQuestion({ ...base, items: dupName }), null);
  const dupAlias = tenItems('جواب');
  dupAlias[0] = { rank: 1, name: 'أول', aliases: ['مشترك'] };
  dupAlias[1] = { rank: 2, name: 'مشترك', aliases: [] }; // alias claimed by another item
  assert.equal(normalizeQuestion({ ...base, items: dupAlias }), null);
  const ownAlias = tenItems('جواب');
  ownAlias[0] = { rank: 1, name: 'البرغر', aliases: ['برغر', '!!!'] }; // own-name alias ok, punct alias dropped
  const okQ = normalizeQuestion({ ...base, items: ownAlias });
  assert.ok(okQ);
  assert.deepEqual(okQ.items[0].aliases, ['برغر']);
  const b = normalizeBank({
    questions: [{ ...base, id: 'good', items: tenItems('جواب') }, { ...base, id: 'bad', items: tenItems('جواب').slice(0, 9) }],
    daily: [],
  });
  assert.equal(b.questions.length, 1);
  assert.equal(b.rejected.questions, 1);
});

test('batchA names: مضيف boards, مشرف/دعم reserved, ayad free, Kurdish ە allowed', async () => {
  const prof = (username) => ({ username, usernameKey: canonicalNameKey(username) });
  assert.equal(isReservedNameKey(canonicalNameKey('مضيف')), false); // ضيف exact-only
  assert.equal(boardNameFromProfile(prof('مضيف'), 'u1', 'u1'), 'مضيف');
  for (const n of ['ضيف', 'ضيف123', 'مشرف', 'دعم', 'مشرف123', 'دعم123', 'xمشرف', 'دعمي', 'المشرف', 'الدعم']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, n);
    assert.equal(boardNameFromProfile(prof(n), 'u1', 'u1'), 'لاعب', n);
  }
  assert.equal(isReservedNameKey(canonicalNameKey('ayad')), false); // owner left it available
  assert.equal(boardNameFromProfile(prof('ayad'), 'u1', 'u1'), 'ayad');
  assert.equal(canonicalNameKey('هەولێر'), 'هەولێر'); // ە U+06D5 survives
  assert.equal(canonicalNameKey('ئەحمەد'), 'يەحمەد'); // ئ folds to ي, ە preserved (not rejected)
  assert.equal(boardNameFromProfile(prof('هەولێر'), 'u1', 'u1'), 'هەولێر');
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  const uk = rules.rules.players.$uid.usernameKey['.validate'];
  const keys = rules.rules.usernames.$key['.validate'];
  for (const v of [uk, keys, rules.rules.players.$uid.name['.validate'], rules.rules.players.$uid.username['.validate']]) {
    assert.ok(v.includes('مشرف|المشرف|دعم|الدعم'), v.slice(0, 80));
  }
  for (const v of [uk, keys]) {
    const m = v.match(/\/(\^\[a-z0-9[^\]]+\]\+)\$/);
    assert.ok(m, 'charset regex present');
    assert.ok(new RegExp(m[1]).test('هەولێر'), 'rules charset allows ە');
  }
  const claim = rules.rules.dailyClaims.$window.$uid;
  assert.equal(claim['.write'], "(auth != null && auth.uid === '__ADMIN_UID__' && !newData.exists())"); // admin-delete only, no client create
  assert.match(claim.startedAt['.validate'], />= now - 300000/);
});

test('batchA offensive doubling bypass closed without breaking normal names', () => {
  for (const n of ['fuuck', 'fuuckyou', 'ffuuckk', 'شرمووط', 'seex', 'كسس',
    'bullshit', 'asshole', 'سب الله', 'killmuslim', 'fuuuck']) {
    assert.equal(isOffensiveName(n), true, n);
  }
  for (const n of ['hello', 'hassan', 'essex', 'assassin', 'shiitake', 'aaron',
    'bookkeeper', 'pass', 'miss', 'ball', 'عبدالله', 'سبحان الله', 'محمد', 'نور الإسلام', 'مضيف']) {
    assert.equal(isOffensiveName(n), false, n);
  }
});

test('batchA rate limit: prune expired, never clear-all active buckets', async () => {
  const { rateLimited, _rateBucketsForTests: buckets } = await import('../src/index.js');
  const now = NOW;
  buckets.clear();
  for (let i = 0; i < 5000; i++) buckets.set(`old:${i}`, { hits: [now - 120_000], windowMs: 60_000 });
  buckets.set('victim', { hits: Array(30).fill(now - 1000), windowMs: 60_000 });
  assert.equal(rateLimited('newkey', 30, 60_000, now), false);
  assert.ok(buckets.size <= 5000, `size ${buckets.size}`);
  assert.ok(buckets.has('victim'), 'active bucket survived pruning');
  assert.equal(rateLimited('victim', 30, 60_000, now), true); // 31st hit still limited
  // All-active flood: bounded by LRU eviction, newest kept.
  buckets.clear();
  for (let i = 0; i < 5001; i++) buckets.set(`ip:${i}`, { hits: [now - 1000], windowMs: 60_000 });
  rateLimited('newest', 30, 60_000, now);
  assert.ok(buckets.size <= 5000, `size ${buckets.size}`);
  assert.ok(buckets.has('newest'));
  assert.ok(!buckets.has('ip:0'), 'oldest evicted');
  buckets.clear();
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(idx, /buckets\.clear\(\)/);
  // /api/result/verify was removed (round11): no handler remains.
  assert.doesNotMatch(idx, /url\.pathname === '\/api\/result\/verify'/);
});

test('batchA partial bank failure is signalled, not masked', async () => {
  const bankMod = await import('../src/bank.js');
  const worker = (await import('../src/index.js')).default;
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app', VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
  const qPayload = { q1: { id: 'q1', title: 'سؤال', lang: 'ar', category: 'gen', items: tenItems('جواب') } };
  const dPayload = { d1: { id: 'd1', title: 'يومي', lang: 'ar', category: 'gen', items: tenItems('رد') } };
  const realFetch = globalThis.fetch;
  const mock = (dailyOk, questions = qPayload) => async (url) => {
    const u = String(url);
    if (u.includes('identitytoolkit')) return { ok: true, status: 200, json: async () => ({ idToken: 'tok', expiresIn: '3600' }) };
    if (u.includes('/daily.json')) {
      return dailyOk
        ? { ok: true, status: 200, json: async () => dPayload }
        : { ok: false, status: 500, json: async () => null };
    }
    if (u.includes('/questions.json')) return { ok: true, status: 200, json: async () => questions };
    return { ok: true, status: 200, json: async () => null }; // categories empty node
  };
  try {
    bankMod._resetBankCacheForTests();
    globalThis.fetch = mock(false); // daily source fails, questions fine
    const bank = await bankMod.loadBank(env, NOW);
    assert.equal(bank.questions.length, 1); // partial bank still serves
    assert.equal(bank.partial, true);
    assert.ok(bank.missing.includes('daily'));
    const h = bankMod.getBankHealth();
    assert.equal(h.partial, true);
    assert.ok(h.missing.includes('daily'));
    // Health endpoint reports degraded, not ok.
    bankMod._resetBankCacheForTests();
    const res = await worker.fetch(new Request('https://worker.invalid/api/health'), env);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.degraded, true);
    // Public health is coarse: no missing/warnings/counts/auth detail.
    assert.deepEqual(Object.keys(body).sort(), ['degraded', 'ok', 'service']);
    // Complete bank: not partial.
    bankMod._resetBankCacheForTests();
    globalThis.fetch = mock(true);
    const full = await bankMod.loadBank(env, NOW);
    assert.equal(full.partial, false);
    assert.deepEqual(full.missing, []);
    // Rejected (invalid) questions flag degraded, not partial (v147).
    bankMod._resetBankCacheForTests();
    globalThis.fetch = mock(true, {
      ...qPayload,
      bad: { id: 'bad', title: 'خربان', lang: 'ar', category: 'gen', items: tenItems('جواب').slice(0, 9) },
    });
    const rej = await bankMod.loadBank(env, NOW);
    assert.equal(rej.partial, false);
    assert.equal(rej.degraded, true);
    assert.equal(bankMod.getBankHealth().rejectedQuestions, 1);
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('v145 batch2: client دعم contains, worker pass-B collapsed lists, suggestion rules, dailyLock merge/save', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  // (1) Client reserved-contains mirrors worker/rules for دعم:
  // يدعم/دعمي blocked, normal names (مضيف/مسلم/modern/ayad) pass.
  const reservedLine = mp.match(/const RESERVED_NAMES = new Set\(\[.*\]\);/)[0];
  const charsetLine = mp.match(/const NAME_KEY_CHARSET = .*;/)[0];
  const usernameKeyCode = mp.slice(mp.indexOf('function usernameKey'), mp.indexOf('const leetDecode'));
  const containsLine = mp.match(/const RESERVED_CONTAINS = .*;/)[0];
  const collapseLine = mp.match(/const collapseRuns = .*;/)[0];
  const isReservedCode = mp.slice(mp.indexOf('const leetDecode'), mp.indexOf('// Display name'));
  const clientReserved = new Function(
    `${reservedLine}\n${containsLine}\n${collapseLine}\n${charsetLine}\n${usernameKeyCode}\n${isReservedCode}\nreturn (n) => isReservedNameKey(usernameKey(n));`,
  )();
  for (const n of ['دعم', 'يدعم', 'دعمي', 'الدعم', 'xدعم', 'مشرف123']) {
    assert.equal(clientReserved(n), true, `client reserved: ${n}`);
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, `worker reserved: ${n}`);
  }
  for (const n of ['مضيف', 'مسلم', 'modern', 'ayad', 'محمد', 'hassan', 'هەولێر']) {
    assert.equal(clientReserved(n), false, `client normal: ${n}`);
  }
  // (2) Worker offensive pass B collapses the lists too (client parity).
  const offCode = mp.slice(mp.indexOf('const OFFENSIVE_SUBSTRINGS'), mp.indexOf('// END offensive'));
  const clientOffensive = new Function(`${offCode}; return isOffensiveName;`)();
  for (const n of ['assholle', 'buullshit', 'faaggot', 'puussy', 'shitholle', 'nigger']) {
    assert.equal(isOffensiveName(n), true, `worker offensive: ${n}`);
    assert.equal(clientOffensive(n), true, `client offensive: ${n}`);
  }
  for (const n of ['hello', 'hassan', 'essex', 'assassin', 'shiitake', 'nigeria', 'الهام']) {
    assert.equal(isOffensiveName(n), false, `worker normal: ${n}`);
    assert.equal(clientOffensive(n), false, `client normal: ${n}`);
  }
  // (3) Suggestion rules mirror the client: title >= 5, createdAt fresh.
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  const sugg = rules.rules.suggestions.$id;
  assert.match(sugg.title['.validate'], /length >= 5/);
  assert.match(sugg.title['.validate'], /length <= 160/);
  assert.match(sugg.createdAt['.validate'], />= now - 300000/);
  assert.match(sugg.createdAt['.validate'], /<= now \+ 300000/);
  // (4a) Lock merge takes same-window token/flags from freshMatched too.
  assert.match(mp, /for \(const local of \[prevLocal, freshMatched\]\)/);
  assert.match(mp, /if \(!local \|\| local\.windowId !== lock\.windowId\) continue;/);
  // (4b) saveDailyLock read-compares: never overwrites a newer window.
  const saveCode = mp.slice(mp.indexOf('async function saveDailyLock'), mp.indexOf('window.SullamMultiplayer'));
  const makeSaver = (store, user = { uid: 'u1' }) => new Function('user', 'db', 'withTimeout',
    `${saveCode}; return saveDailyLock;`)(user, {
      ref: () => ({
        // Audit: saveDailyLock is a transaction (read-compare-set
        // raced across tabs). Model RTDB transaction semantics:
        // update fn sees current value, undefined aborts, a thrown
        // transaction writes nothing.
        transaction: async (fn) => {
          if (store.readFails) throw new Error('offline');
          const next = fn(store.value ?? null);
          if (next === undefined) return { committed: false };
          store.value = next; store.writes = (store.writes || 0) + 1;
          return { committed: true };
        },
      }),
    }, (p) => p);
  const newer = { value: { windowId: '2026-01-02-0', score: 90, found: 8, total: 10 } };
  await makeSaver(newer)({ windowId: '2026-01-01-0', score: 10, found: 1, total: 10, resultToken: 'tok' });
  assert.equal(newer.value.windowId, '2026-01-02-0'); // stale save skipped
  assert.equal(newer.writes || 0, 0);
  await makeSaver(newer)({ windowId: '2026-01-02-0', score: 90, found: 8, total: 10, recorded: true, resultToken: 'tok' });
  assert.equal(newer.value.recorded, true); // same window still updates flags
  assert.equal(newer.value.resultToken, undefined); // token never written
  await makeSaver(newer)({ windowId: '2026-01-03-0', score: 50, found: 5, total: 10 });
  assert.equal(newer.value.windowId, '2026-01-03-0'); // newer window overwrites
  const offline = { value: { windowId: '2026-01-02-0' }, readFails: true };
  await makeSaver(offline)({ windowId: '2026-01-02-0', score: 90, found: 8, total: 10 });
  assert.equal(offline.writes || 0, 0); // audit: failed transaction never blind-overwrites
  assert.equal(offline.value.windowId, '2026-01-02-0');
  // recorded/submittedLb merge monotonically within a window.
  const mono = { value: { windowId: '2026-01-02-0', score: 90, found: 8, total: 10, recorded: true, submittedLb: true } };
  await makeSaver(mono)({ windowId: '2026-01-02-0', score: 90, found: 8, total: 10, recorded: false, submittedLb: false });
  assert.equal(mono.value.recorded, true);
  assert.equal(mono.value.submittedLb, true);
});

test('v146 batch2 hint firstLetter: strip leading non-letter/digit, ال alone, surrogate-safe', () => {
  // Plain and article-prefixed names keep the old behaviour.
  assert.equal(hintFirstLetter('بغداد'), 'ب');
  assert.equal(hintFirstLetter('البرغر'), 'ب');
  // Leading punctuation/quotes/emoji/spaces are not the hint.
  assert.equal(hintFirstLetter('«البرغر»'), 'ب');
  assert.equal(hintFirstLetter('(تفاح)'), 'ت');
  assert.equal(hintFirstLetter('🍎تفاح'), 'ت');
  assert.equal(hintFirstLetter('  ...البيتزا'), 'ب');
  assert.equal(hintFirstLetter('"Pizza"'), 'P');
  assert.equal(hintFirstLetter('ال-برغر'), 'ب'); // punctuation after the article
  // Digits are a valid hint and are not skipped.
  assert.equal(hintFirstLetter('٣تفاح'), '٣');
  assert.equal(hintFirstLetter('...123'), '1');
  // ال alone (or with only punctuation) hints ا, never ''.
  assert.equal(hintFirstLetter('ال'), 'ا');
  assert.equal(hintFirstLetter('«ال»'), 'ا');
  assert.equal(hintFirstLetter('ال!!!'), 'ا');
  // Nothing letter/digit at all -> empty, no crash.
  assert.equal(hintFirstLetter('!!!؟؟'), '');
  assert.equal(hintFirstLetter(''), '');
  assert.equal(hintFirstLetter(null), '');
  // Astral letters come back whole, not as a lone surrogate half.
  const astral = hintFirstLetter('_𝐀bc');
  assert.equal(astral, '𝐀');
  assert.equal([...astral].length, 1);
  assert.equal(hintFirstLetter('𐍈abc'), '𐍈');
  // Wired into applyHint.
  const st = soloRound();
  st.question = { ...q, items: q.items.map((it, i) => (i === 0 ? { ...it, name: '🍎البرغر' } : it)) };
  st.players['uid:u1'].score = 100;
  assert.equal(applyHint(st, 'uid:u1', NOW, () => 0).firstLetter, 'ب');
});

// Minimal SW harness: evaluates sw.js against mocked self/caches/fetch
// so install/activate/fetch behaviour is tested, not just source text.
async function loadSw({ addFails = () => false, fetchImpl } = {}) {
  const sw = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
  const handlers = {};
  const stores = new Map(); // cache name -> Map(normalised key -> response)
  let skipWaitingCalls = 0;
  let claimCalls = 0;
  const norm = (input, ignoreSearch = false) => {
    const u = new URL(typeof input === 'string' ? input : input.url, 'https://example.test/');
    return u.pathname + (ignoreSearch ? '' : u.search);
  };
  const makeCache = (name) => ({
    add: async (req) => {
      if (addFails(norm(req))) throw new Error('precache failed: ' + norm(req));
      stores.get(name).set(norm(req), { status: 200, ok: true, body: norm(req), clone() { return this; } });
    },
    match: async (req, opts = {}) => {
      const key = norm(req, opts.ignoreSearch);
      for (const [k, v] of stores.get(name)) {
        if ((opts.ignoreSearch ? k.split('?')[0] : k) === key) return v;
      }
      return undefined;
    },
    keys: async () => [...stores.get(name).keys()].map((url) => ({ url })),
    put: async (req, res) => { stores.get(name).set(norm(req), res); },
  });
  const caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return makeCache(name);
    },
    match: async (req, opts = {}) => {
      for (const name of stores.keys()) {
        const hit = await makeCache(name).match(req, opts);
        if (hit) return hit;
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    has: async (name) => stores.has(name),
    delete: async (name) => stores.delete(name),
  };
  const self = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    location: { origin: 'https://example.test', href: 'https://example.test/sw.js' },
    skipWaiting: async () => { skipWaitingCalls += 1; },
    clients: { claim: async () => { claimCalls += 1; } },
  };
  class FakeRequest {
    constructor(url, opts = {}) {
      this.url = new URL(url, 'https://example.test/').href;
      this.cache = opts.cache;
    }
  }
  const run = new Function('self', 'caches', 'fetch', 'Request', 'console', 'setTimeout', sw);
  // Precache is fetch+put now (round11), so addFails also fails the
  // matching precache fetch, not just cache.add.
  const defaultFetch = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    if (addFails(norm(url))) return { status: 500, ok: false, clone() { return this; } };
    // CT + shell-marker bodies: precache requires both (rounds12-20).
    const path = new URL(url, 'https://example.test/').pathname;
    const ct = path.endsWith('.css') ? 'text/css'
      : path.endsWith('.js') ? 'text/javascript'
      : path.endsWith('.png') ? 'image/png'
      : path.endsWith('.svg') ? 'image/svg+xml'
      : path.endsWith('.webp') ? 'image/webp'
      : path.endsWith('.webmanifest') ? 'application/manifest+json'
      : 'text/html';
    const body = (path === '/privacy' ? '<div id="privacy-content"></div>'
      : path === '/404' ? 'هذه الدرجة غير موجودة'
      : '<div id="login-gate"></div>') + '<script src="/js/app.js?v=183"></script>'; // shell version pin
    return {
      status: 200, ok: true, body,
      headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? ct : null) },
      text: async () => body,
      clone() { return this; },
    };
  };
  run(self, caches, fetchImpl || defaultFetch,
    FakeRequest, { warn() {} }, () => 0); // timeout fallback never fires in these tests
  const fire = async (type, event = {}) => {
    const ev = { waitUntil(p) { this.done = p; }, respondWith(p) { this.response = p; }, ...event };
    handlers[type](ev);
    return ev.response !== undefined ? ev.response : ev.done; // fetch: respondWith wins over waitUntil (a67)
  };
  return {
    handlers, stores, fire,
    get skipWaitingCalls() { return skipWaitingCalls; },
    get claimCalls() { return claimCalls; },
  };
}

test('v146 batch2 SW: navigate/asset HTTP 404/500 fall back to cache', async () => {
  let status = 404;
  const env = await loadSw({
    fetchImpl: async () => ({ status, ok: status < 300, body: 'network-' + status, clone() { return this; } }),
  });
  const cachedIndex = { status: 200, ok: true, body: 'cached-index', clone() { return this; } };
  const cachedPrivacy = { status: 200, ok: true, body: 'cached-privacy', clone() { return this; } };
  const cachedAsset = { status: 200, ok: true, body: 'cached-asset', headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'text/javascript' : null) }, clone() { return this; } }; // headerless cached copy is not trusted (cache-first guard)
  env.stores.set('sullam-v183', new Map([
    ['/', cachedIndex], // round10 canonical shell keys (no .html redirects)
    ['/privacy', cachedPrivacy],
    ['/js/app.js?v=183', cachedAsset],
  ]));
  const nav = (url) => env.fire('fetch', { request: { method: 'GET', url, mode: 'navigate' } });
  const asset = (url) => env.fire('fetch', { request: { method: 'GET', url, mode: 'script' } });

  status = 404;
  assert.equal(await nav('https://example.test/'), cachedIndex); // navigate 404 -> shell
  assert.equal(await asset('https://example.test/js/app.js?v=183'), cachedAsset); // asset 404 -> cache
  status = 500;
  assert.equal(await nav('https://example.test/index.html'), cachedIndex); // navigate 500 -> shell
  assert.equal(await nav('https://example.test/privacy'), cachedPrivacy); // page-aware, not index
  assert.equal(await asset('https://example.test/js/app.js?v=183'), cachedAsset); // asset 500 -> cache
  // No cached copy: the original error response is returned unchanged
  // (unknown navigate paths never get the index shell).
  const unknown = await nav('https://example.test/no-such-page');
  assert.equal(unknown.status, 500);
  assert.equal(unknown.body, 'network-500');
  const missingAsset = await asset('https://example.test/js/nope.js?v=183');
  assert.equal(missingAsset.status, 500);
  // Healthy network still wins over cache.
  status = 200;
  const fresh = await nav('https://example.test/');
  assert.equal(fresh.body, 'network-200');
});

test('v146 batch2 SW install/activate: mostly-failed precache keeps old worker/cache', async () => {
  const seedOld = (env) => env.stores.set('sullam-v144',
    new Map([['/index.html', { status: 200, ok: true, body: 'old-shell', clone() { return this; } }]]));

  // Mostly fails (only index + 2 assets land): no skipWaiting, and
  // activate must not delete the old complete cache or claim clients.
  const partial = await loadSw({
    addFails: (key) => !['/', '/css/styles.css?v=183'].includes(key),
  });
  seedOld(partial);
  // Round11: incomplete core precache REJECTS install so update()
  // can retry, instead of activating a partial shell.
  await assert.rejects(partial.fire('install'), /core precache incomplete/);
  assert.equal(partial.skipWaitingCalls, 0);
  await partial.fire('activate');
  assert.ok(partial.stores.has('sullam-v144'), 'old cache preserved after mostly-failed precache');
  assert.equal(partial.claimCalls, 1); // audit a67: claim (no deletion) so tabs are not stuck on redundant worker

  // Majority lands but the shell index itself failed: still no
  // takeover and no old-cache cleanup.
  const noIndex = await loadSw({ addFails: (key) => key === '/' }); // round10 canonical index key
  seedOld(noIndex);
  await assert.rejects(noIndex.fire('install'), /core precache incomplete/);
  assert.equal(noIndex.skipWaitingCalls, 0);
  await noIndex.fire('activate');
  assert.ok(noIndex.stores.has('sullam-v144'), 'old cache preserved when shell index not cached');
  assert.equal(noIndex.claimCalls, 1); // audit a67 claim-without-deletion, as above

  // Healthy precache: skipWaiting, old cache deleted, clients claimed.
  const healthy = await loadSw();
  seedOld(healthy);
  await healthy.fire('install');
  assert.equal(healthy.skipWaitingCalls, 1);
  await healthy.fire('activate');
  assert.ok(!healthy.stores.has('sullam-v144'), 'old cache deleted after healthy precache');
  assert.ok(healthy.stores.has('sullam-v183'));
  assert.equal(healthy.claimCalls, 1);
});

test('v146 batch2 dbTransactMarked: marker denial fails closed, never marker-less (round8)', async () => {
  const { dbTransactMarked } = await import('../src/index.js');
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app' };
  const realFetch = globalThis.fetch;
  const transform = (prev, marker) => ({
    score: ((prev && prev.score) || 0) + 10,
    ...(marker ? { appliedJti: marker } : {}),
  });
  const getOk = () => new Response('null', { status: 200, headers: { ETag: 'e1' } });
  try {
    // Rules deny the marker ($other:false under older live rules):
    // fail closed with record_marker_denied, NO marker-less PUT
    // (a landed marker-less write could double-apply on retry).
    let puts = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (!opts.method) return getOk();
      puts.push(JSON.parse(opts.body));
      if (puts.length === 1) {
        return new Response(JSON.stringify({ error: 'Permission denied' }), { status: 401 });
      }
      return new Response(JSON.stringify(puts[1]), { status: 200 });
    };
    await assert.rejects(
      () => dbTransactMarked(env, 'players/u1/stats', 'tok', 'jti1', transform),
      /record_marker_denied/,
    );
    assert.equal(puts.length, 1);
    assert.equal(puts[0].appliedJti, 'jti1');

    // Timeout: propagates, no marker-less PUT (the marked write may
    // have landed; the record retry re-runs with the marker).
    puts = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (!opts.method) return getOk();
      puts.push(JSON.parse(opts.body));
      throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    };
    await assert.rejects(
      () => dbTransactMarked(env, 'players/u1/stats', 'tok', 'jti1', transform),
      /timed out/,
    );
    assert.equal(puts.length, 1);
    assert.equal(puts[0].appliedJti, 'jti1');

    // ETag conflict exhaustion: 6 marked attempts, then conflict —
    // never a 7th marker-less write.
    puts = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (!opts.method) return getOk();
      puts.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ error: 'ETag does not match' }), { status: 412 });
    };
    await assert.rejects(
      () => dbTransactMarked(env, 'players/u1/stats', 'tok', 'jti1', transform),
      /db_write_conflict/,
    );
    assert.equal(puts.length, 6);
    assert.ok(puts.every((p) => p.appliedJti === 'jti1'));

    // Expired token / RTDB 5xx are not rules denials: no fallback.
    for (const [status, error] of [[401, 'Auth token is expired.'], [500, 'Internal error']]) {
      puts = [];
      globalThis.fetch = async (url, opts = {}) => {
        if (!opts.method) return getOk();
        puts.push(JSON.parse(opts.body));
        return new Response(JSON.stringify({ error }), { status });
      };
      await assert.rejects(
        () => dbTransactMarked(env, 'players/u1/stats', 'tok', 'jti1', transform),
        /db_write_failed/,
      );
      assert.equal(puts.length, 1, `status ${status} must not fall back marker-less`);
    }

    // Read-side denial: marker is not the cause, no write attempted.
    puts = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (!opts.method) {
        return new Response(JSON.stringify({ error: 'Permission denied' }), { status: 401 });
      }
      puts.push(JSON.parse(opts.body));
      return new Response('{}', { status: 200 });
    };
    await assert.rejects(
      () => dbTransactMarked(env, 'players/u1/stats', 'tok', 'jti1', transform),
      /db_read_failed/,
    );
    assert.equal(puts.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('appliedJti bounded recent list: late replay behind newer games is a no-op', async () => {
  // A applied, then B applied on top: A is no longer the last marker
  // but must still read as applied (the last-only double-count hole).
  let node = nextStats(null, { mode: 'solo', score: 50, found: 5, day: '2026-12-30', now: NOW, jti: 'jtiA' }).value;
  node = nextStats(node, { mode: 'solo', score: 10, found: 1, day: '2026-12-30', now: NOW, jti: 'jtiB' }).value;
  assert.equal(node.appliedJti, markerForJti('jtiB')); // newest, hashed (public boards)
  assert.deepEqual(node.appliedJtis, [markerForJti('jtiA'), markerForJti('jtiB')]);
  assert.equal(alreadyApplied(node, 'jtiA'), true);
  assert.equal(alreadyApplied(node, 'jtiB'), true);
  assert.equal(alreadyApplied(node, 'jtiC'), false);

  // Backward compat: legacy string-only node honoured on read and
  // folded into the list on the next write.
  const legacy = { games: 3, totalScore: 90, totalFound: 9, appliedJti: 'oldJti' };
  assert.equal(alreadyApplied(legacy, 'oldJti'), true);
  const migrated = nextStats(legacy, { mode: 'solo', score: 10, found: 1, day: '2026-12-30', now: NOW, jti: 'newJti' }).value;
  assert.deepEqual(migrated.appliedJtis, [markerForJti('oldJti'), markerForJti('newJti')]); // legacy raw converted to hash
  assert.equal(migrated.appliedJti, markerForJti('newJti'));

  // RTDB may return the list as a numeric-keyed object; malformed
  // entries are dropped, never trusted.
  assert.deepEqual(appliedJtiList({ appliedJtis: { 1: 'b', 0: 'a', x: 'junk' }, appliedJti: 'b' }), [markerForJti('a'), markerForJti('b')]);
  assert.equal(alreadyApplied({ appliedJtis: { 0: 'a' } }, 'a'), true);
  assert.deepEqual(appliedJtiList({ appliedJtis: 'nope', appliedJti: 42 }), []);
  assert.deepEqual(appliedJtiList(null), []);

  // Re-applying a known jti moves it to newest without duplicating.
  assert.deepEqual(
    withAppliedMarker({}, 'a', { appliedJtis: ['a', 'b'], appliedJti: 'b' }).appliedJtis,
    [markerForJti('b'), markerForJti('a')],
  );
  // Marker-less fallback shape unchanged (old rules denial path).
  const bare = nextPeriodRow(null, { name: 'a', score: 1, now: NOW });
  assert.equal('appliedJti' in bare, false);
  assert.equal('appliedJtis' in bare, false);

  // Golden non-beaten path still appends to the recent list.
  const golden = nextGoldenRow(
    { name: 'a', score: 500, at: NOW, appliedJti: 'g1', appliedJtis: ['g1'] },
    { name: 'a', score: 10, now: NOW, jti: 'g2' },
  );
  assert.equal(golden.score, 500);
  assert.deepEqual(golden.appliedJtis, [markerForJti('g1'), markerForJti('g2')]);

  // Bounded: oldest evicted first, cap matches the rules indices.
  let row = null;
  for (let i = 0; i < APPLIED_JTI_RECENT_MAX + 4; i++) {
    row = nextPeriodRow(row, { name: 'a', score: 1, now: NOW, jti: `jti${i}` });
  }
  assert.equal(row.appliedJtis.length, APPLIED_JTI_RECENT_MAX);
  assert.equal(row.appliedJti, markerForJti(`jti${APPLIED_JTI_RECENT_MAX + 3}`));
  assert.equal(alreadyApplied(row, 'jti0'), false); // evicted
  assert.equal(alreadyApplied(row, 'jti4'), true); // oldest retained

  // Rules validate the list on every recorded node: indices
  // 0..MAX-1 only, each a bounded string ($idx validate bounds keys).
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8')).rules;
  const nodes = [
    rules.players.$uid.stats,
    rules.leaderboardGolden.$uid,
    rules.leaderboardDaily.$day.$uid,
    rules.leaderboardWeekly.$week.$uid,
    rules.leaderboardChallenge.$window.$uid,
  ];
  for (const recorded of nodes) {
    assert.ok(recorded.appliedJti, 'legacy appliedJti validate kept');
    const list = recorded.appliedJtis;
    assert.ok(list, 'appliedJtis validate present');
    assert.deepEqual(Object.keys(list).filter((k) => /^\d+$/.test(k)), []);
    assert.match(list.$idx['.validate'], /51\[01\]/);
    // Marker entries are bounded: hashed-marker format (current
    // rules) or the older length cap — never unbounded strings.
    assert.match(list.$idx['.validate'],
      /h:\[0-9a-f\]\{32\}|length <= 160/);
    assert.equal(list.$other, undefined, 'no $other sibling of $idx');
  }
});

test('round9 streak chronology: auditor divergences recompute in date order', () => {
  const J = (d) => `2026-01-${String(d).padStart(2, '0')}`;
  const run = (seq, from = {}) => seq.reduce(
    (st, [d, perfect]) => nextDailyStreak(st, J(d), Boolean(perfect)), from);
  const shape = (st) => [st.dailyStreak, st.dailyBestStreak, st.dailyFreezes,
    st.dailyFreezeBurnDates || []];
  // 1. Forward gap must not consume the freeze the older gap owns:
  // Jan2 burns, Jan4 unfunded, Jan5 resets.
  assert.deepEqual(shape(run([[1], [5], [3]])), [1, 2, 0, [J(2)]]);
  // 2. Jan5 perfect earn is after both gaps; it must not retro-fund Jan4.
  assert.deepEqual(shape(run([[1], [5, 1], [3]])), [1, 2, 1, [J(2)]]);
  // 3. Held freeze burns Jan2; Jan3 perfect earn then burns Jan4.
  assert.deepEqual(shape(run([[1], [5], [3, 1]])), [3, 3, 0, [J(2), J(4)]]);
  // 4. Jan8 late is day 7 of the joined chain: held freeze burns
  // Jan7, the joined milestone earn burns Jan9, streak 8.
  assert.deepEqual(shape(run([[1], [2], [3], [4], [5], [6], [10], [8]])),
    [8, 8, 0, [J(7), J(9)]]);
  // 5. Cap-3 waste is chronological: Jan6 perfect earn lands after
  // the Jan5 burn, so it is not wasted; final freezes 3 either order.
  assert.deepEqual(shape(run([[1, 1], [2, 1], [6, 1], [4, 1]])),
    [4, 4, 3, [J(3), J(5)]]);
  assert.deepEqual(shape(run([[1, 1], [2, 1], [4, 1], [6, 1]])),
    [4, 4, 3, [J(3), J(5)]]);
  // Perfect dates are persisted for the timeline; anchor is epoch.
  const st5 = run([[1, 1], [2, 1], [6, 1], [4, 1]]);
  assert.deepEqual(st5.dailyPerfectDates, [J(1), J(2), J(4), J(6)]);
  assert.equal(st5.dailyAnchorFreezes, 1);
  // Legacy seeded state (no anchor/perfect fields): anchor seeds at
  // lastDailyDate, so Jan10 + late Jan8 still joins exactly (case 4).
  const legacy4 = run([[10], [8]], {
    dailyStreak: 6, dailyBestStreak: 6, dailyFreezes: 1, lastDailyDate: J(6),
  });
  assert.deepEqual(shape(legacy4), [8, 8, 0, [J(7), J(9)]]);
  // Legacy late fill at/before the seeded anchor (case 1 shape with
  // stored recent dates): older gap owns the freeze.
  const legacy1 = nextDailyStreak({
    dailyStreak: 1, dailyBestStreak: 1, dailyFreezes: 1, lastDailyDate: J(5),
    dailyRecentDates: [J(1), J(5)],
  }, J(3));
  assert.deepEqual(shape(legacy1), [1, 2, 0, [J(2)]]);
  // Anchor folding: 46 consecutive days fold finalized dates into
  // the anchor 31 days behind the newest date; lists stay bounded.
  let folded = {};
  for (let d = 1; d <= 46; d++) {
    const key = new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10);
    folded = nextDailyStreak(folded, key, d % 5 === 0);
  }
  assert.equal(folded.dailyStreak, 46);
  assert.equal(folded.lastDailyDate, '2026-02-15');
  assert.equal(folded.dailyAnchorDate, '2026-01-15');
  assert.equal(folded.dailyAnchorStreak, 15);
  assert.equal(folded.dailyRecentDates.length, 31);
  assert.ok(folded.dailyPerfectDates.length <= 31);
  assert.ok(folded.dailyPerfectDates.every((d) => d >= '2026-01-16'));
  // A late date >30 days behind the newest is a no-op (finalized).
  const tooOld = nextDailyStreak(folded, '2026-01-10', true);
  assert.equal(tooOld.dailyStreak, 46);
  assert.equal(tooOld.lastDailyDate, '2026-02-15');
  // nextStats persists perfect dates; non-daily preserve keeps the
  // anchor/perfect state untouched for the next Daily recompute.
  const rec = nextStats({}, {
    mode: 'daily', score: 130, found: 10, day: J(1), now: Date.UTC(2026, 0, 1, 12), perfect: true,
  });
  assert.deepEqual(rec.value.dailyPerfectDates, [J(1)]);
  assert.deepEqual(rec.dailyPerfectDates, [J(1)]);
  const soloAfter = nextStats(rec.value, {
    mode: 'solo', score: 10, found: 1, day: J(2), now: Date.UTC(2026, 0, 2, 12),
  });
  assert.deepEqual(soloAfter.value.dailyPerfectDates, [J(1)]);
  assert.equal(soloAfter.value.dailyAnchorDate, rec.value.dailyAnchorDate);
});

test('round9 finished-round retention: finishedAt+7d all modes, unfinished short', async () => {
  const DAY = 24 * 3600_000;
  const win = baghdadDailyWindow(NOW);
  const mk = (mode) => createRoundState({
    roundId: 'd'.repeat(32), mode, lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
    dailyWindowId: win.id, dailyWindowExpiresAt: win.expiresAt,
  });
  // Unfinished rounds never get 7-day retention (abuse/storage).
  for (const mode of ['solo', 'daily', 'speed']) {
    assert.equal(finishedRoundRetentionUntil(mk(mode), NOW), 0, mode);
  }
  // Finished: finishedAt+7d in every mode; Daily floors at
  // windowEnd+48h only when finishedAt is corrupt/early.
  for (const mode of ['solo', 'daily', 'speed']) {
    const st = mk(mode); st.finished = true; st.finishedAt = NOW;
    assert.equal(finishedRoundRetentionUntil(st, NOW), NOW + 7 * DAY, mode);
  }
  const corruptDaily = mk('daily');
  corruptDaily.finished = true; corruptDaily.finishedAt = win.expiresAt - 10 * DAY;
  assert.equal(finishedRoundRetentionUntil(corruptDaily, NOW), win.expiresAt + 48 * 3600_000);
  // Retention is storage only: play deadline never moves, guesses
  // in the retention window are rejected, not playable again.
  const finishedDaily = mk('daily');
  finishedDaily.finished = true; finishedDaily.finishedAt = NOW;
  assert.equal(finishedDaily.expiresAt, win.expiresAt);
  const lateGuess = applyGuess(finishedDaily, 'uid:u1', 'البرغر', new Set(), win.expiresAt + DAY);
  assert.equal(lateGuess.error, 'round_finished');
  assert.equal(finishedDaily.players['uid:u1'].found.length, 0);

  // DO level: /finish moves the alarm to finishedAt+7d (all modes),
  // re-finish re-mints an expired token with the same jti and does
  // not extend retention, and only the round owner can re-finish.
  const { RoundDO } = await import('../src/index.js');
  const mkDO = (env = {}) => {
    const store = new Map(); let alarmAt = null;
    const state = {
      storage: {
        get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); },
        getAlarm: async () => alarmAt, setAlarm: async (t) => { alarmAt = t; },
        deleteAll: async () => { store.clear(); alarmAt = null; },
      },
      blockConcurrencyWhile: (fn) => fn(),
    };
    const doObj = new RoundDO(state, env);
    const call = async (path, body) => {
      const res = await doObj.fetch(new Request(`https://round.internal${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }));
      return { status: res.status, body: await res.json() };
    };
    return { store, call, alarm: () => alarmAt, setAlarm: (t) => { alarmAt = t; } };
  };
  const env = { RESULT_SIGNING_SECRET: 'test-secret-at-least-32-chars-long!!' };

  // Daily finish + claim tombstone follow the round to +7d.
  const today = baghdadDailyWindow(Date.now());
  const roundDO = mkDO(env);
  roundDO.store.set('round', createRoundState({
    roundId: 'e'.repeat(32), mode: 'daily', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: Date.now(),
    dailyWindowId: today.id, dailyWindowExpiresAt: today.expiresAt,
  }));
  roundDO.setAlarm(today.expiresAt + 2 * 3600_000); // init alarm (unfinished)
  const t0 = Date.now();
  const fin = await roundDO.call('/finish', { playerKey: 'uid:u1' });
  const t1 = Date.now();
  assert.equal(fin.status, 200);
  assert.ok(fin.body.resultToken);
  assert.ok(roundDO.alarm() >= t0 + 7 * DAY && roundDO.alarm() <= t1 + 7 * DAY,
    'daily alarm = finishedAt+7d');
  const dailyAlarm = roundDO.alarm();
  const refinish = await roundDO.call('/finish', { playerKey: 'uid:u1' });
  assert.equal(refinish.status, 200);
  assert.equal(roundDO.alarm(), dailyAlarm); // never shortened, not extended
  assert.equal(roundDO.store.get('round').expiresAt, today.expiresAt);

  const claimDO = mkDO();
  const futureEnd = Date.now() + 3600_000;
  const claim = await claimDO.call('/claim', { roundId: 'r1', uid: 'u1', windowExpiresAt: futureEnd });
  assert.equal(claim.body.ok, true);
  assert.equal(claimDO.alarm(), futureEnd + 7 * DAY); // claim tombstone retained to windowEnd+7d for recovery scan
  const c0 = Date.now();
  const claimFin = await claimDO.call('/claim-finish', {});
  const c1 = Date.now();
  assert.equal(claimFin.body.ok, true);
  assert.equal(claimDO.store.get('claim').finished, true);
  assert.equal(claimDO.alarm(), futureEnd + 7 * DAY,
    'claim tombstone = max(windowEnd+7d, finishedAt+7d), never shortened');

  // Solo: finish retains 7d; expired token re-mints same jti for
  // the owner only (wrong playerKey is uniform round_not_found).
  const soloDO = mkDO(env);
  soloDO.store.set('round', createRoundState({
    roundId: 'a'.repeat(32), mode: 'solo', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: Date.now(),
  }));
  const s0 = Date.now();
  const soloFin = await soloDO.call('/finish', { playerKey: 'uid:u1' });
  const s1 = Date.now();
  assert.equal(soloFin.status, 200);
  assert.ok(soloDO.alarm() >= s0 + 7 * DAY && soloDO.alarm() <= s1 + 7 * DAY);
  const soloStored = soloDO.store.get('round');
  const soloJti = soloStored.players['uid:u1'].resultPayload.jti;
  const soloFinishedAt = soloStored.players['uid:u1'].resultPayload.finishedAt;
  soloStored.players['uid:u1'].resultPayload.exp = Date.now() - 1000; // token expired
  soloStored.players['uid:u1'].resultToken = 'expired-token';
  const wrongOwner = await soloDO.call('/finish', { playerKey: 'uid:other' });
  assert.equal(wrongOwner.status, 404);
  assert.equal(wrongOwner.body.error, 'round_not_found');
  const guestKey = await soloDO.call('/finish', { playerKey: 'guest:abc' });
  assert.equal(guestKey.status, 404);
  const reminted = await soloDO.call('/finish', { playerKey: 'uid:u1' });
  assert.equal(reminted.status, 200);
  assert.equal(reminted.body.result.jti, soloJti); // same jti: ledger still guards
  assert.equal(reminted.body.result.finishedAt, soloFinishedAt); // preserved
  assert.ok(reminted.body.result.exp > Date.now());
  assert.notEqual(reminted.body.resultToken, 'expired-token');

  // Golden: >60m after expiry with NO token is dead
  // (round_finished); with an issued (expired) token it re-mints.
  const speedDO = mkDO(env);
  const speedState = createRoundState({
    roundId: 'b'.repeat(32), mode: 'speed', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: Date.now() - 3 * 3600_000,
  });
  speedDO.store.set('round', speedState);
  const deadSpeed = await speedDO.call('/finish', { playerKey: 'uid:u1' });
  assert.equal(deadSpeed.status, 409);
  assert.equal(deadSpeed.body.error, 'round_finished');
  speedState.finished = true;
  speedState.finishedAt = speedState.expiresAt + 1000;
  speedState.players['uid:u1'].resultToken = 'expired-token';
  speedState.players['uid:u1'].resultPayload = {
    ...resultPayload(speedState, 'uid:u1', speedState.finishedAt),
    exp: Date.now() - 1000,
  };
  const speedJti = speedState.players['uid:u1'].resultPayload.jti;
  const speedRemint = await speedDO.call('/finish', { playerKey: 'uid:u1' });
  assert.equal(speedRemint.status, 200);
  assert.equal(speedRemint.body.result.jti, speedJti);
  assert.equal(speedDO.alarm(), speedState.finishedAt + 7 * DAY);
});

test('round10 stale burns: post-anchor burns are derived, never unioned', () => {
  const J = (d) => `2026-01-${String(d).padStart(2, '0')}`;
  const run = (seq, from = {}) => seq.reduce(
    (st, d) => nextDailyStreak(st, J(d)), from);
  const shape = (st) => [st.dailyStreak, st.dailyBestStreak, st.dailyFreezes,
    st.dailyFreezeBurnDates || []];
  const streakFields = (st) => Object.fromEntries(Object.entries(st)
    .filter(([k]) => k.startsWith('daily') || k === 'lastDailyDate'));

  // Trigger 1: Jan3 burns Jan2, then late Jan2 fills the gap — the
  // burn is no longer derived and must leave the state (the freeze
  // is back), not linger beside a played Jan2.
  const t1 = run([1, 3, 2]);
  assert.deepEqual(shape(t1), [3, 3, 1, []]);
  // Trigger 2: Jan5 burns Jan4, then late Jan1 reallocates the only
  // freeze to the older Jan2 gap; Jan4 is unfunded and Jan5 resets.
  const t2 = run([3, 5, 1]);
  assert.deepEqual(shape(t2), [1, 2, 0, [J(2)]]);

  // Exact replay state equality: re-crediting any credited date, or
  // a non-daily record preserving the streak, is a fixed point —
  // no field (burns included) mutates on replay.
  for (const [st, dates] of [[t1, [1, 2, 3]], [t2, [1, 3, 5]]]) {
    for (const d of dates) assert.deepEqual(nextDailyStreak(st, J(d)), st);
    const solo = nextStats(
      { games: 3, totalScore: 100, totalFound: 20, ...st },
      { mode: 'solo', score: 10, found: 1, day: J(9), now: Date.UTC(2026, 0, 9, 12) });
    assert.deepEqual(streakFields(solo.value), streakFields(st));
  }

  // Legacy branch (late date at/before the anchor): the adjustment
  // burns Jan4 and spends the freeze, so the stored post-anchor
  // burn Jan6 is no longer funded — the window recompute must not
  // re-add it; Jan7 resets.
  const legacy = nextDailyStreak({
    dailyStreak: 2, dailyBestStreak: 2, dailyFreezes: 0, lastDailyDate: J(7),
    dailyRecentDates: [J(7)], dailyFreezeBurnDates: [J(6)],
    dailyAnchorDate: J(5), dailyAnchorStreak: 1, dailyAnchorFreezes: 1,
    dailyAnchorBestStreak: 1, dailyAnchorLastDate: J(5),
  }, J(3));
  assert.deepEqual(shape(legacy), [1, 2, 0, [J(4)]]);

  // Folded segment: Jan1 + Jan3 (burn Jan2) then consecutive to
  // Feb1 folds Jan1 into the anchor; the Jan2 burn is re-derived
  // from the anchor gap and retained at the prune floor. Folding
  // on to Feb3 finalizes Jan3 (burn spent in the anchor freezes)
  // and the burn leaves only via the bounded prune, streak intact.
  let folded = run([1, 3]);
  for (let d = 4; d <= 32; d++) {
    folded = nextDailyStreak(folded,
      new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10));
  }
  assert.equal(folded.lastDailyDate, '2026-02-01');
  assert.equal(folded.dailyAnchorDate, J(1));
  assert.deepEqual(folded.dailyFreezeBurnDates, [J(2)]);
  assert.equal(folded.dailyStreak, 31);
  folded = nextDailyStreak(folded, '2026-02-02');
  folded = nextDailyStreak(folded, '2026-02-03');
  assert.equal(folded.dailyAnchorDate, J(3));
  assert.equal(folded.dailyAnchorStreak, 2);
  assert.equal(folded.dailyStreak, 33);
  assert.equal(folded.dailyFreezeBurnDates, undefined);

  // Permutation sanity: every arrival order of the same credited
  // dates (perfect flags attached to their dates) lands on the
  // identical state, burns included.
  const credited = [[1, 0], [3, 1], [4, 0], [6, 0], [8, 1]];
  const perms = (xs) => (xs.length <= 1 ? [xs]
    : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)])
      .map((rest) => [x, ...rest])));
  const expected = credited.reduce(
    (st, [d, p]) => nextDailyStreak(st, J(d), Boolean(p)), {});
  for (const perm of perms(credited)) {
    assert.deepEqual(
      perm.reduce((st, [d, p]) => nextDailyStreak(st, J(d), Boolean(p)), {}),
      expected);
  }
});

test('round10 already-applied stats meta: as-of streak, no unlock mis-fire', async () => {
  const J = (d) => `2026-01-${String(d).padStart(2, '0')}`;
  // Daily Jan1, Jan2, Jan4 (burn Jan3), Jan5, Jan7 (unfunded, reset):
  // stored end streak is 1, but as-of values differ per window date.
  let st = {};
  for (const d of [1, 2, 4, 5, 7]) st = nextDailyStreak(st, J(d));
  assert.equal(st.dailyStreak, 1);
  assert.deepEqual(dailyStreakAsOf(st, J(2)),
    { streak: 2, dailyBestStreak: 2, dailyFreezes: 1, lastDailyDate: J(2) });
  assert.deepEqual(dailyStreakAsOf(st, J(4)),
    { streak: 3, dailyBestStreak: 3, dailyFreezes: 0, lastDailyDate: J(4) });
  assert.deepEqual(dailyStreakAsOf(st, J(5)),
    { streak: 4, dailyBestStreak: 4, dailyFreezes: 0, lastDailyDate: J(5) });
  assert.deepEqual(dailyStreakAsOf(st, J(7)),
    { streak: 1, dailyBestStreak: 4, dailyFreezes: 0, lastDailyDate: J(7) });

  // Recovery scenario: the Jan5 stats write landed (found 10, total
  // then 95), its ledger write failed, Jan7 Daily + more games
  // landed (totalFound now 110), then the Jan5 pending retry finds
  // the marker. Meta must board Jan5's streak (4, not current 1)
  // and prev = new = 110, so no avatar threshold (need > prev/10
  // && need <= new/10) can fire — the old prev = 110 - 10 = 100
  // re-crossed need 11.
  const statsNode = { ...st, games: 9, totalScore: 800, totalFound: 110 };
  const meta = alreadyAppliedStatsMeta(statsNode, { mode: 'daily', day: J(5) });
  assert.deepEqual(meta, {
    prevFound: 110, newFound: 110, streak: 4,
    dailyBestStreak: 4, dailyFreezes: 0, lastDailyDate: J(5), xp: 0,
  });
  // Non-daily recovery keeps the current streak bundle, same totals.
  assert.deepEqual(alreadyAppliedStatsMeta(statsNode, { mode: 'solo', day: J(8) }), {
    prevFound: 110, newFound: 110, streak: 1,
    dailyBestStreak: 4, dailyFreezes: 0, lastDailyDate: J(7), xp: 0,
  });

  // Legacy state (no anchor): run reconstruction from recent+burns
  // when the run start is inside the stored lists; a run reaching
  // the earliest stored date is not claimed (null), and the newest
  // day is exact from the stored end values.
  const legacy = {
    dailyStreak: 3, dailyBestStreak: 5, dailyFreezes: 0, lastDailyDate: J(5),
    dailyRecentDates: ['2025-12-28', J(1), J(3), J(5)],
    dailyFreezeBurnDates: [J(2), J(4)],
  };
  assert.deepEqual(dailyStreakAsOf(legacy, J(3)),
    { streak: 2, dailyBestStreak: 5, dailyFreezes: 0, lastDailyDate: J(3) });
  assert.equal(dailyStreakAsOf(legacy, '2025-12-28'), null);
  assert.deepEqual(dailyStreakAsOf(
    { dailyStreak: 4, dailyBestStreak: 6, dailyFreezes: 2, lastDailyDate: J(5) }, J(5)),
  { streak: 4, dailyBestStreak: 6, dailyFreezes: 2, lastDailyDate: J(5) });

  // Finalized/pruned beyond reconstruction: meta OMITS the streak
  // for that window (round11: never a later streak, never a
  // placeholder 0 the client adopts as a reset; the challenge
  // board row still writes 0), totals still prev=new,
  // lastDailyDate pinned to the window date for the client guard.
  let folded = {};
  for (let d = 1; d <= 46; d++) {
    folded = nextDailyStreak(folded,
      new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10));
  }
  assert.equal(dailyStreakAsOf(folded, J(10)), null);
  const prunedMeta = alreadyAppliedStatsMeta(
    { ...folded, totalFound: 460 }, { mode: 'daily', day: J(10) });
  assert.equal('streak' in prunedMeta, false);
  assert.equal(prunedMeta.prevFound, 460);
  assert.equal(prunedMeta.newFound, 460);
  assert.equal(prunedMeta.lastDailyDate, J(10));

  // Index wiring: recovery goes through the helper (no fabricated
  // split, no current-streak boarding) and only on a marker no-op.
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /alreadyAppliedStatsMeta\(statsRes, \{ mode: plan\.mode, day, today: baghdadDateKey\(now\) \}\)/);
  assert.doesNotMatch(idx, /newFound - plan\.found/);
  assert.match(idx, /alreadyApplied\(statsRes, jti\) && !statsTransformRan/);
});

// ---- Round11 worker fixes ----
test('round11 daily oracle: universe is solo-only, own validPool still counts', async () => {
  const { isRealWord } = await import('../src/validation.js');
  const dailyQ = {
    id: 'dq1', category: 'gen', lang: 'ar', title: 'يومي',
    items: [{ rank: 1, name: 'زعفران', aliases: [], fact: '' },
      ...tenItems('حشو').slice(1)],
    validPool: ['هيل'],
  };
  const dailyQ2 = {
    id: 'dq2', category: 'gen', lang: 'ar', title: 'يومي٢',
    items: [{ rank: 1, name: 'كمون', aliases: [], fact: '' },
      ...tenItems('رديف').slice(1)],
    validPool: [],
  };
  const b = normalizeBank({ questions: [bank.questions[0] && {
    id: 'food1', category: 'food', lang: 'ar', title: 'أشهر 10 أكلات',
    items: q.items, validPool: q.validPool,
  }], daily: [dailyQ, dailyQ2] });
  // Daily-only words are NOT in the universe...
  assert.equal(b.universe.exact.has('زعفران'), false);
  assert.equal(b.universe.exact.has('كمون'), false);
  assert.equal(b.universe.exact.has('هيل'), false);
  // ...so a Daily guess of another Daily question's answer is
  // unrecognized/free, not a real-but-wrong oracle deduction.
  const dq = b.daily.find((x) => x.id === 'dq1');
  const st = createRoundState({
    roundId: 'b'.repeat(32), mode: 'daily', lang: 'ar', question: dq,
    playerKey: 'uid:u1', uid: 'u1', guest: false,
    dailyWindowId: baghdadDailyWindow(NOW).id, dailyWindowExpiresAt: NOW + 3600_000, now: NOW,
  });
  let out = applyGuess(st, 'uid:u1', 'كمون', b.universe, NOW);
  assert.equal(out.result, 'unrecognized');
  assert.equal(out.attemptsLeft, 5);
  // The Daily question's OWN validPool still costs an attempt.
  out = applyGuess(st, 'uid:u1', 'هيل', b.universe, NOW);
  assert.equal(out.result, 'close-wrong');
  assert.equal(out.attemptsLeft, 4);
  assert.equal(isRealWord('هيل', dq, b.universe), true);
  assert.equal(isRealWord('هيل', b.questions[0], b.universe), false);
  // Perf shape: exact Set + canonical buckets by length.
  assert.ok(b.universe.exact instanceof Set);
  assert.ok(b.universe.byLength instanceof Map);
  assert.ok((b.universe.byLength.get(4) || []).includes('برغر'));
  assert.equal(isRealWord('بغدادد', { validPool: [] }, b.universe), true); // close, bucketed
  assert.equal(isRealWord('برغ', { validPool: [] }, b.universe), false); // fragment still free
});

test('round11 client validation mirror: bucketed universe', async () => {
  const code = await readFile(new URL('../../js/validation.js', import.meta.url), 'utf8');
  const win = {};
  const V = new Function('window', `${code}; return window.SullamValidation;`)(win);
  V.buildUniverse([{ items: [{ name: 'البرغر', aliases: [] }], validPool: ['ملح'] }]);
  assert.equal(V.isRealWord('ملح', { validPool: [] }), true);
  assert.equal(V.isRealWord('بركر', { validPool: [] }), true);
  assert.equal(V.isRealWord('برغ', { validPool: [] }), false);
  assert.match(code, /byLength/);
});

test('round11 close-match ambiguity: smallest wins, tie awards neither', async () => {
  const { buildUniverse } = await import('../src/validation.js');
  const mkQ = (names) => ({
    id: 'amb', category: 'gen', lang: 'en', title: 'amb',
    items: names.map((name, i) => ({ rank: i + 1, name, aliases: [], fact: '' })),
    validPool: [], validPoolNorm: [],
  });
  const fillers = ['zzzzzz', 'yyyyyy', 'xxxxxx', 'wwwwww', 'vvvvvv', 'uuuuuu', 'tttttt', 'ssssss'];
  const round = (names) => createRoundState({
    roundId: 'c'.repeat(32), mode: 'solo', lang: 'en', question: mkQ(names),
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  const uni = buildUniverse([]);
  // Tie: abcdeh is distance 1 from both abcdef and abcdeg.
  let st = round(['abcdef', 'abcdeg', ...fillers]);
  let out = applyGuess(st, 'uid:u1', 'abcdeh', uni, NOW);
  assert.equal(out.result, 'close-wrong'); // real-but-wrong, neither awarded
  assert.equal(out.attemptsLeft, 4);
  assert.equal(st.players['uid:u1'].found.length, 0);
  out = applyGuess(st, 'uid:u1', 'abcdeh', uni, NOW);
  assert.equal(out.result, 'already_wrong'); // repeat free
  assert.equal(out.attemptsLeft, 4);
  // Smallest wins: abcdeh is close to abcdef only (abcdegg is 2 away).
  st = round(['abcdef', 'abcdegg', ...fillers]);
  out = applyGuess(st, 'uid:u1', 'abcdeh', uni, NOW);
  assert.equal(out.result, 'correct');
  assert.equal(out.rank, 1);
  // Exact beats another item's close match.
  st = round(['abcdef', 'abcdeg', ...fillers]);
  out = applyGuess(st, 'uid:u1', 'abcdeg', uni, NOW);
  assert.equal(out.result, 'correct');
  assert.equal(out.rank, 2);
  // Bank warning, not rejection, for close item pairs.
  const b = normalizeBank({
    questions: [{ id: 'amb', category: 'gen', lang: 'en', title: 'amb',
      items: ['abcdef', 'abcdeg', ...fillers].map((name, i) => ({ rank: i + 1, name, aliases: [] })) }],
    daily: [],
  });
  assert.equal(b.questions.length, 1); // still loads
});

test('round11 canonical-empty guesses are empty_guess before the cap', () => {
  const st = soloRound();
  const p = st.players['uid:u1'];
  for (const g of ['!!!', '🍎🍎', '؟؟', '...']) {
    assert.equal(applyGuess(st, 'uid:u1', g, bank.universe, NOW).error, 'empty_guess', g);
  }
  assert.equal(p.guessCount, 0);
  assert.equal(p.attempts, 5);
  assert.deepEqual(p.seenGuesses, []);
});

test('round11 malformed result token returns null, never throws', async () => {
  for (const t of ['!!!.@@@', 'a.b', 'abcd.efg!', 'abcde.fghij', '.', 'x.', '.y',
    `${'A'.repeat(40)}.${'B'.repeat(43)}`, 'a b.c d']) {
    assert.equal(await verifyResult(t, 'test-secret', NOW), null, t);
  }
  assert.equal(await verifyResult('abcd.efgh', '', NOW), null);
});

test('round11 zero-score rows skip boards, keep stats/challenge', () => {
  assert.deepEqual(recordPlan({ mode: 'speed', score: 0, found: 0 }, true).steps, ['stats']);
  assert.deepEqual(recordPlan({ mode: 'solo', score: 0, found: 0 }, true).steps, ['stats']);
  assert.deepEqual(
    recordPlan({ mode: 'daily', score: 0, found: 0, dailyWindowId: '2026-12-27-0' }, true).steps,
    ['stats', 'challenge']);
  assert.deepEqual(recordPlan({ mode: 'speed', score: 10, found: 1 }, true).steps,
    ['stats', 'golden', 'daily', 'weekly']);
  assert.deepEqual(
    recordPlan({ mode: 'daily', score: 10, found: 1, dailyWindowId: '2026-12-27-0' }, true).steps,
    ['stats', 'daily', 'weekly', 'challenge']);
});

test('round11 normalizeBank warnings + validPool CSV/dedupe + difficultyLabel', () => {
  const far = ['alphaone', 'bravotwo', 'charlie3', 'deltafour', 'echofive',
    'foxtrot6', 'golfseven', 'hoteleight', 'indianine', 'julietten']
    .map((name, i) => ({ rank: i + 1, name, aliases: [] }));
  const nq = normalizeQuestion({
    id: 'x', title: 't', lang: 'ar', category: 'gen', items: tenItems('جواب'),
    validPool: 'ملح, سكر،ملح,!!!,الملح,؟؟',
    difficultyLabel: 'Hard', date: '2026-02-30',
  });
  assert.deepEqual(nq.validPool, ['ملح', 'سكر']); // CSV, canonical dedupe, punct dropped
  assert.ok(nq.validPoolNorm.includes('ملح'));
  assert.equal(nq.difficultyLabel, 'hard'); // preserved
  assert.equal(nq.difficulty, 3); // mapped
  assert.equal(nq.date, ''); // invalid date cleared
  const nq2 = normalizeQuestion({
    id: 'y', title: 't', lang: 'en', category: 'gen', items: far,
    difficulty: 5, difficultyLabel: 'easy', date: '2027-01-05',
  });
  assert.equal(nq2.difficulty, 5); // numeric wins
  assert.equal(nq2.difficultyLabel, 'easy');
  assert.equal(nq2.date, '2027-01-05');
  const b = normalizeBank({
    questions: [{ id: 'dup', title: 't', lang: 'en', category: 'bad cat!', items: far }],
    daily: [{ id: 'dup', title: 't', lang: 'en', category: 'orphan', items: far, date: 'not-a-date' }],
    categories: [{ id: 'gen' }],
  });
  assert.equal(b.questions.length, 1); // warnings never reject
  assert.equal(b.daily.length, 1);
  assert.equal(b.warningCounts.invalid_daily_date, 1);
  assert.equal(b.warningCounts.non_slug_category, 1);
  assert.equal(b.warningCounts.orphan_category, 1);
  assert.equal(b.warningCounts.cross_pool_duplicate_id, 1);
  assert.ok(b.warnings.includes('invalid_daily_date:1'));
});

test('round11 offensive variants + rules exact-segment + bannedUids own read', async () => {
  for (const n of ['fvck', 'fvckyou', 'fuk', 'phuck', 'phuckyou', 'sharmoota', 'sharmouta']) {
    assert.equal(isOffensiveName(n), true, `worker ${n}`);
  }
  for (const n of ['fukuoka', 'fukuda', 'hassan', 'essex', 'assassin']) {
    assert.equal(isOffensiveName(n), false, `worker ${n}`);
  }
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const offCode = mp.slice(mp.indexOf('const OFFENSIVE_SUBSTRINGS'), mp.indexOf('// END offensive'));
  const clientOffensive = new Function(`${offCode}; return isOffensiveName;`)();
  for (const n of ['fvckyou', 'fuk', 'phuck', 'sharmoota']) {
    assert.equal(clientOffensive(n), true, `client ${n}`);
  }
  for (const n of ['fukuoka', 'hassan']) assert.equal(clientOffensive(n), false, `client ${n}`);
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  assert.match(rules.rules.bannedUids.$uid['.read'], /auth\.uid === \$uid/);
  for (const v of [rules.rules.usernames.$key['.validate'],
    rules.rules.players.$uid.usernameKey['.validate']]) {
    assert.ok(v.includes('fvck|phuck|') && v.includes('sharmoota|sharmouta|'), v.slice(0, 60));
    const m = v.match(/\.matches\(\/(\^\(ass\|sex\|[^/]+)\/\)/);
    assert.ok(m, 'stem-segment denylist present');
    const segRe = new RegExp(m[1]);
    assert.equal(segRe.test('sex'), true);
    assert.equal(segRe.test('sex123'), true); // stem + digits
    assert.equal(segRe.test('shithead'), true); // stem + suffix
    assert.equal(segRe.test('داعش'), true);
    assert.equal(segRe.test('fuk'), true);
    assert.equal(segRe.test('essex'), false);
    assert.ok(v.includes('fukuoka|')); // allow-list exception overrides the fuk stem
    assert.equal(segRe.test('hassan'), false);
    assert.ok(v.includes('staff|') && v.includes('retard|isis|') && v.includes('qa7ba|'));
  }
  for (const v of [rules.rules.players.$uid.name['.validate'],
    rules.rules.players.$uid.username['.validate']]) {
    assert.ok(v.includes('[fF][vV][cC][kK]') && v.includes('[pP][hH][uU][cC][kK]'));
  }
});

test('round11 ban cache: negative 5s, positive 60s; streak meta omission', async () => {
  const idx = await import('../src/index.js');
  idx._banCacheForTests.clear();
  idx.banCacheSet('u-neg', false, NOW);
  assert.equal(idx.banCacheGet('u-neg', NOW + 4_999).banned, false);
  assert.equal(idx.banCacheGet('u-neg', NOW + 5_000), null); // fresh ban bites
  idx.banCacheSet('u-pos', true, NOW);
  assert.equal(idx.banCacheGet('u-pos', NOW + 59_999).banned, true);
  assert.equal(idx.banCacheGet('u-pos', NOW + 60_000), null);
  idx._banCacheForTests.clear();
  // Unknown streak omitted; a known zero is kept.
  assert.equal('streak' in idx.cleanRecordMeta({ name: 'x', prevFound: 1, newFound: 2 }), false);
  assert.equal(idx.cleanRecordMeta({ name: 'x', prevFound: 1, newFound: 2, streak: 0 }).streak, 0);
  const src = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /streak: 0/);
  assert.match(src, /streak: challengeStreak \?\? streak \?\? 0/); // challenge board row only
});

test('round11 bank/auth single-flight, negative cache, 401 re-sign-in once', async () => {
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  const qPayload = { q1: { id: 'q1', title: 'سؤال', lang: 'ar', category: 'gen', items: tenItems('جواب') } };
  const dPayload = { d1: { id: 'd1', title: 'يومي', lang: 'ar', category: 'gen', items: tenItems('رد') } };
  const okJson = (v) => ({ ok: true, status: 200, json: async () => v });
  try {
    // Single in-flight loadBank.
    bankMod._resetBankCacheForTests();
    let qFetches = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) return okJson({ idToken: 'tok', expiresIn: '3600' });
      if (u.includes('/questions.json')) { qFetches += 1; await new Promise((r) => setTimeout(r, 20)); return okJson(qPayload); }
      if (u.includes('/daily.json')) return okJson(dPayload);
      return okJson(null);
    };
    const envSecret = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app', VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
    const [b1, b2, b3] = await Promise.all([
      bankMod.loadBank(envSecret, NOW), bankMod.loadBank(envSecret, NOW), bankMod.loadBank(envSecret, NOW)]);
    assert.equal(qFetches, 1);
    assert.equal(b1, b2); assert.equal(b2, b3);
    // Single in-flight sign-in.
    bankMod._resetBankCacheForTests();
    let signIns = 0;
    globalThis.fetch = async () => {
      signIns += 1; await new Promise((r) => setTimeout(r, 20));
      return okJson({ idToken: 'tok1' });
    };
    const envAuth = { VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
    const toks = await Promise.all([
      bankMod.getDbAuthToken(envAuth, NOW), bankMod.getDbAuthToken(envAuth, NOW),
      bankMod.getDbAuthToken(envAuth, NOW)]);
    assert.deepEqual(toks, ['tok1', 'tok1', 'tok1']);
    assert.equal(signIns, 1);
    // Negative cache: failed sign-in not retried for 45s.
    bankMod._resetBankCacheForTests();
    signIns = 0;
    globalThis.fetch = async () => { signIns += 1; return { ok: false, status: 400, json: async () => ({}) }; };
    const envAuthSecret = { ...envAuth }; // round11: no DB-secret fallback, fail closed
    assert.equal(await bankMod.getDbAuthToken(envAuthSecret, NOW), '');
    assert.equal(await bankMod.getDbAuthToken(envAuthSecret, NOW + 10_000), '');
    assert.equal(signIns, 1);
    assert.equal(await bankMod.getDbAuthToken(envAuthSecret, NOW + 46_000), '');
    assert.equal(signIns, 2);
    // RTDB 401 with cached token: clear, re-sign-in once, retry.
    bankMod._resetBankCacheForTests();
    signIns = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) { signIns += 1; return okJson({ idToken: `tok${signIns}` }); }
      if (u.includes('auth=tok1')) return { ok: false, status: 401, json: async () => null };
      if (u.includes('/questions.json')) return okJson(qPayload);
      if (u.includes('/daily.json')) return okJson(dPayload);
      return okJson(null);
    };
    const bank401 = await bankMod.loadBank(
      { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app', ...envAuth }, NOW);
    assert.equal(bank401.questions.length, 1);
    assert.equal(bank401.partial, false);
    assert.equal(signIns, 2);
    // dbFetch (ban/record RTDB calls): 403 -> fresh token -> retry once.
    bankMod._resetBankCacheForTests();
    signIns = 0;
    globalThis.fetch = async () => { signIns += 1; return okJson({ idToken: `tok${signIns}` }); };
    const idx = await import('../src/index.js');
    idx._resetDbResignForTests(); // time-based resign throttle: isolate from earlier tests
    const first = await bankMod.getDbAuthToken(envAuth, NOW);
    const seenAuths = [];
    const res = await idx._dbFetchForTests(envAuth, first, async (auth) => {
      seenAuths.push(auth);
      return { status: auth === 'tok1' ? 403 : 200 };
    });
    assert.equal(res.status, 200);
    assert.deepEqual(seenAuths, ['tok1', 'tok2']);
    // Health warnings carry bank-integrity warnings (degraded, not partial).
    bankMod._resetBankCacheForTests();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) return okJson({ idToken: 'tok', expiresIn: '3600' });
      if (u.includes('/questions.json')) return okJson(qPayload);
      if (u.includes('/daily.json')) {
        return okJson({ d1: { ...dPayload.d1, date: '2026-02-30' } });
      }
      return okJson({ gen: { name: 'عام' } });
    };
    const warned = await bankMod.loadBank(envSecret, NOW);
    assert.equal(warned.partial, false);
    assert.equal(warned.degraded, true);
    assert.ok(bankMod.getBankHealth().warnings.includes('invalid_daily_date:1'));
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('round11 partial bank guess 503 solo/speed, Daily serves; init race/timing; finish ranks', async () => {
  const bankMod = await import('../src/bank.js');
  const { RoundDO } = await import('../src/index.js');
  const realFetch = globalThis.fetch;
  const fakeStorage = (init = {}) => {
    const map = new Map(Object.entries(init));
    return {
      map,
      get: async (k) => map.get(k),
      put: async (k, v) => { map.set(k, v); },
      getAlarm: async () => null,
      setAlarm: async () => {},
    };
  };
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app', VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k',
    RESULT_SIGNING_SECRET: 'test-secret-at-least-32-chars-long!!' };
  const qPayload = { q1: { id: 'q1', title: 'سؤال', lang: 'ar', category: 'gen', items: tenItems('جواب') } };
  const dPayload = { d1: { id: 'd1', title: 'يومي', lang: 'ar', category: 'gen',
    items: tenItems('رد'), validPool: ['هيل'] } };
  const okJson = (v) => ({ ok: true, status: 200, json: async () => v });
  try {
    // Partial bank: questions fetch fails, daily fine.
    bankMod._resetBankCacheForTests();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) return okJson({ idToken: 'tok', expiresIn: '3600' });
      if (u.includes('/questions.json')) return { ok: false, status: 500, json: async () => null };
      if (u.includes('/daily.json')) return okJson(dPayload);
      return okJson(null);
    };
    const solo = soloRound();
    let do_ = new RoundDO({ storage: fakeStorage({ round: solo }) }, env);
    let res = await do_.guess(solo, { playerKey: 'uid:u1', guess: 'ملح' }, NOW);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'bank_unavailable', retryable: true });
    assert.equal(solo.players['uid:u1'].guessCount, 0); // untouched
    // Daily guess still judged on its own validPool.
    const dailyBank = normalizeBank({ questions: [], daily: [dPayload.d1] });
    const daily = createRoundState({
      roundId: 'd'.repeat(32), mode: 'daily', lang: 'ar', question: dailyBank.daily[0],
      playerKey: 'uid:u1', uid: 'u1', guest: false,
      dailyWindowId: baghdadDailyWindow(NOW).id, dailyWindowExpiresAt: NOW + 3600_000, now: NOW,
    });
    do_ = new RoundDO({ storage: fakeStorage({ round: daily }) }, env);
    res = await do_.guess(daily, { playerKey: 'uid:u1', guess: 'هيل' }, NOW);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).result, 'close-wrong');

    // Init race: existing round + same player resumes, other 409s.
    const existing = soloRound();
    do_ = new RoundDO({ storage: fakeStorage({ round: existing }) }, env);
    res = await do_.init({ roundId: existing.roundId, mode: 'solo', playerKey: 'uid:u1' }, NOW);
    assert.equal(res.status, 200);
    const resumed = await res.json();
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.roundId, existing.roundId);
    res = await do_.init({ roundId: existing.roundId, mode: 'solo', playerKey: 'uid:other' }, NOW);
    assert.equal(res.status, 409);

    // Init clock after bank load: speed timer + daily window expiry.
    bankMod._resetBankCacheForTests();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) return okJson({ idToken: 'tok', expiresIn: '3600' });
      await new Promise((r) => setTimeout(r, 30));
      if (u.includes('/questions.json')) return okJson(qPayload);
      if (u.includes('/daily.json')) return okJson(dPayload);
      return okJson(null);
    };
    const storage = fakeStorage();
    do_ = new RoundDO({ storage }, env);
    const before = Date.now();
    res = await do_.init({
      roundId: 'e'.repeat(32), mode: 'speed', lang: 'ar', questionId: 'q1',
      playerKey: 'uid:u1', uid: 'u1', guest: false,
    }, before - 10_000); // stale pre-load now must not start the timer
    assert.equal(res.status, 200);
    const speedView = await res.json();
    assert.ok(speedView.startedAt >= before + 20, `startedAt ${speedView.startedAt} vs ${before}`);
    assert.equal(speedView.expiresAt - speedView.startedAt, 60_000);
    // Daily window already ended by post-load time: refused, no round.
    const storage2 = fakeStorage();
    do_ = new RoundDO({ storage: storage2 }, env);
    res = await do_.init({
      roundId: 'f'.repeat(32), mode: 'daily', lang: 'ar', questionId: 'd1',
      playerKey: 'uid:u1', uid: 'u1', guest: false,
      dailyWindowId: '2020-01-01-0', dailyWindowExpiresAt: Date.now() - 1000,
    }, Date.now());
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, 'daily_window_expired');
    assert.equal(storage2.map.has('round'), false);

    // Finish response carries found/hinted ranks (first + re-finish).
    const fin = soloRound();
    applyGuess(fin, 'uid:u1', 'بركر', bank.universe, NOW);
    fin.players['uid:u1'].hinted = [2];
    do_ = new RoundDO({ storage: fakeStorage({ round: fin }) }, env);
    res = await do_.finish(fin, { playerKey: 'uid:u1', reveal: false }, NOW);
    assert.equal(res.status, 200);
    let finBody = await res.json();
    assert.deepEqual(finBody.foundRanks, [1]);
    assert.deepEqual(finBody.hintedRanks, [3]);
    res = await do_.finish(fin, { playerKey: 'uid:u1', reveal: false }, NOW + 1000);
    finBody = await res.json();
    assert.deepEqual(finBody.foundRanks, [1]);
    assert.deepEqual(finBody.hintedRanks, [3]);
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

// --- FIX batch A (round11 worker) regression tests ---

test('batchA auth: RS256/JWKS strict claims, guest classification, JWKS 503', async () => {
  const auth = await import('../src/auth.js');
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  jwk.kid = 'test-kid'; jwk.alg = 'RS256'; jwk.use = 'sig';
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sign = async (payload, header = { alg: 'RS256', kid: 'test-kid', typ: 'JWT' }) => {
    const body = `${b64(header)}.${b64(payload)}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey,
      new TextEncoder().encode(body));
    return `${body}.${Buffer.from(sig).toString('base64url')}`;
  };
  const nowSec = Math.floor(NOW / 1000);
  const base = {
    aud: 'sullam-c9522', iss: 'https://securetoken.google.com/sullam-c9522',
    sub: 'uid1', iat: nowSec - 60, exp: nowSec + 3600, auth_time: nowSec - 60,
    email: 'a@example.invalid', email_verified: true,
    firebase: { sign_in_provider: 'password' },
  };
  const realFetch = globalThis.fetch;
  try {
    auth._resetJwksCacheForTests();
    let jwksFetches = 0;
    globalThis.fetch = async () => {
      jwksFetches += 1;
      return { ok: true, status: 200, headers: new Headers({ 'Cache-Control': 'public, max-age=3600' }),
        json: async () => ({ keys: [jwk] }) };
    };
    const ok = await auth.verifyFirebaseToken(await sign(base), NOW);
    assert.equal(ok.uid, 'uid1'); assert.equal(ok.registered, true); assert.equal(ok.guest, false);
    const unverified = await auth.verifyFirebaseToken(
      await sign({ ...base, email_verified: false }), NOW);
    assert.equal(unverified.registered, false);
    const anon = await auth.verifyFirebaseToken(await sign({
      ...base, email: '', email_verified: false, firebase: { sign_in_provider: 'anonymous' },
    }), NOW);
    assert.equal(anon.guest, true); assert.equal(anon.registered, false);
    const legacy = await auth.verifyFirebaseToken(
      await sign({ ...base, email: 'x@SULLAM-GUEST.LOCAL' }), NOW);
    assert.equal(legacy.guest, true);
    // Strict claims: missing exp, over-long lifetime, expired,
    // wrong aud, alg confusion, malformed signature.
    const noExp = { ...base }; delete noExp.exp;
    assert.equal(await auth.verifyFirebaseToken(await sign(noExp), NOW), null);
    assert.equal(await auth.verifyFirebaseToken(
      await sign({ ...base, exp: nowSec + 3 * 3600 }), NOW), null);
    assert.equal(await auth.verifyFirebaseToken(
      await sign({ ...base, exp: nowSec - 1 }), NOW), null);
    assert.equal(await auth.verifyFirebaseToken(
      await sign({ ...base, aud: 'other' }), NOW), null);
    assert.equal(await auth.verifyFirebaseToken(
      await sign(base, { alg: 'none', kid: 'test-kid' }), NOW), null);
    const good = await sign(base);
    assert.equal(await auth.verifyFirebaseToken(`${good.split('.').slice(0, 2).join('.')}.!!!`, NOW), null);
    assert.ok(jwksFetches >= 1);
    // JWKS outage is a retryable 503, not a 401.
    auth._resetJwksCacheForTests();
    globalThis.fetch = async () => ({ ok: false, status: 500, headers: new Headers(), json: async () => null });
    await assert.rejects(auth.verifyFirebaseToken(good, NOW),
      (e) => e.http === 503 && e.message === 'auth_unavailable');
  } finally {
    globalThis.fetch = realFetch;
    auth._resetJwksCacheForTests();
  }
});

test('batchA bank: no DB-secret fallback, negative cache, stale-if-error', async () => {
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  try {
    bankMod._resetBankCacheForTests();
    // Only a DB secret configured: fail closed, never escalate.
    assert.equal(await bankMod.getDbAuthToken({ FIREBASE_DB_SECRET: 'x' }, NOW), '');
    assert.equal(bankMod.getBankHealth().verifierAuth, false);
    // Empty bank negative-cached: second load does not refetch.
    const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app',
      VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
    let fetches = 0;
    globalThis.fetch = async (url) => {
      fetches += 1;
      if (String(url).includes('identitytoolkit')) {
        return { ok: true, status: 200, json: async () => ({ idToken: 'tok', expiresIn: '3600' }) };
      }
      return { ok: false, status: 500, json: async () => null };
    };
    await assert.rejects(bankMod.loadBank(env, NOW), /bank_empty/);
    const afterFirst = fetches;
    await assert.rejects(bankMod.loadBank(env, NOW + 1000), /bank_empty/);
    assert.equal(fetches, afterFirst);
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('batchA router: global rate cap, security headers, verify endpoint gone', async () => {
  const idx = await import('../src/index.js');
  const worker = idx.default;
  idx._rateBucketsForTests.clear();
  const opt = await worker.fetch(new Request('https://worker.invalid/api/round/start', {
    method: 'OPTIONS', headers: { Origin: 'https://evil.example' },
  }), {});
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(opt.headers.get('Vary'), 'Origin');
  assert.equal(opt.headers.get('Cache-Control'), 'no-store');
  assert.equal(opt.headers.get('X-Content-Type-Options'), 'nosniff');
  const verify = await worker.fetch(new Request('https://worker.invalid/api/result/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  }), {});
  assert.equal(verify.status, 404);
  // Round11 solo resume view route exists (bad id rejected, not 404).
  const view = await worker.fetch(new Request('https://worker.invalid/api/round/view', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"roundId":"nope"}',
  }), {});
  assert.equal(view.status, 400);
  // Global cap: unknown paths are limited too, with Retry-After.
  idx._rateBucketsForTests.clear();
  let last;
  for (let i = 0; i < 601; i++) {
    last = await worker.fetch(new Request('https://worker.invalid/nope', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }), {});
  }
  assert.equal(last.status, 429);
  assert.equal(last.headers.get('Retry-After'), '60');
  idx._rateBucketsForTests.clear();
});

test('batchA hints: full history replay, current view, view resync, speed binding', () => {
  const st = soloRound();
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW); // 30
  applyGuess(st, 'uid:u1', 'بيتزا', bank.universe, NOW); // 50
  const hA = applyHint(st, 'uid:u1', NOW, () => 0, q.id, 'reqA');
  assert.equal(hA.score, 30);
  const hB = applyHint(st, 'uid:u1', NOW, () => 0, q.id, 'reqB');
  assert.equal(hB.score, 10);
  // Retry of A after B: replayed free, CURRENT score, no re-charge.
  const replay = applyHint(st, 'uid:u1', NOW, () => 0, q.id, 'reqA');
  assert.equal(replay.replayed, true);
  assert.equal(replay.rank, hA.rank);
  assert.equal(replay.score, 10);
  assert.equal(replay.scoreDelta, 0);
  assert.equal(st.players['uid:u1'].hintsUsed, 2);
  // Round view carries both paid hints for reload/device resync.
  const view = roundView(st, 'uid:u1');
  assert.equal(view.hints.length, 2);
  assert.deepEqual(view.hints.map((h) => h.rank), [hA.rank, hB.rank]);
  // Replay after finish still returns the paid hint, finished=true.
  st.finished = true;
  const late = applyHint(st, 'uid:u1', NOW, () => 0, q.id, 'reqB');
  assert.equal(late.replayed, true);
  assert.equal(late.finished, true);
  // Golden hint without questionId is refused, not charged.
  const speed = createRoundState({
    roundId: 'c'.repeat(32), mode: 'speed', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  speed.players['uid:u1'].score = 100;
  assert.equal(applyHint(speed, 'uid:u1', NOW, () => 0, '', 'reqX').error, 'stale_question');
  assert.equal(speed.players['uid:u1'].score, 100);
});

test('batchA golden: difficulty scale, tie shuffle, exclusion floor, future daily', async () => {
  const { speedDifficulty } = await import('../src/core.js');
  assert.equal(speedDifficulty({ difficultyLabel: 'hard', items: [{ aliases: ['a', 'b'] }] }), 3);
  assert.equal(speedDifficulty({ difficultyLabel: 'easy', items: [] }), 1);
  assert.equal(speedDifficulty({ difficulty: 1, items: [] }), 1);
  assert.equal(speedDifficulty({ difficulty: 9, items: [] }), 4);
  assert.equal(speedDifficulty({ items: [{ aliases: [] }] }), 3);
  assert.equal(speedDifficulty({ items: [{ aliases: ['a', 'b'] }] }), 1);
  // Tied difficulty: seed window is not a fixed bank-order slice.
  const pool = Array.from({ length: 90 }, (_, i) => ({
    id: `q${i}`, category: 'gen', lang: 'ar', title: `q${i}`, items: tenItems('x'),
  }));
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const picks = new Set();
  for (let i = 0; i < 300; i++) picks.add(pickSpeedQuestion(pool, [], 0, '', rand).id);
  assert.ok(picks.size > 30, `tie picks ${picks.size}`);
  // Exclusion cannot shrink the seed window below the floor:
  // excluding 67 of 90 still leaves a wide pick set.
  const excl = pool.slice(1, 68).map((x) => x.id);
  const picks2 = new Set();
  for (let i = 0; i < 300; i++) picks2.add(pickSpeedQuestion(pool, [], 0, '', rand, excl).id);
  assert.ok(picks2.size >= 12, `exclusion picks ${picks2.size}`);
  // Scheduled-only Daily never serves a future question early.
  const future = normalizeBank({ questions: [], daily: [{
    id: 'fd', category: 'gen', lang: 'ar', title: 'مستقبلي', date: '2099-01-01',
    items: tenItems('جواب'),
  }] });
  assert.equal(pickDailyQuestion(future.daily, baghdadDailyWindow(NOW), 'ar'), null);
});

test('batchA record plan: surrendered vs exhausted zero, zero boards, jti cap', () => {
  assert.equal(recordPlan({ mode: 'solo', surrendered: true, revealed: false, score: 0, found: 0 }, true).skip, 'revealed_zero');
  assert.deepEqual(recordPlan({ mode: 'solo', surrendered: false, revealed: true, score: 0, found: 0 }, true).steps, ['stats']);
  assert.deepEqual(recordPlan({ mode: 'speed', score: 0, found: 0 }, true).steps, ['stats']);
  assert.deepEqual(recordPlan({ mode: 'solo', score: 0, found: 2 }, true).steps, ['stats']);
  assert.equal(APPLIED_JTI_RECENT_MAX, 512); // outlives 7-day retry window at 40 counted/day
});

test('batchA DO: claim-view, record-state, speed-claim, expanded record plan', async () => {
  const { RoundDO } = await import('../src/index.js');
  const mkDo = (init = {}) => {
    const map = new Map(Object.entries(init));
    let alarmAt = null;
    const storage = {
      get: async (k) => map.get(k),
      put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
      getAlarm: async () => alarmAt,
      setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { map.clear(); },
    };
    return new RoundDO({ storage, blockConcurrencyWhile: (fn) => fn() }, {});
  };
  const call = async (doObj, path, body) => {
    const res = await doObj.fetch(new Request(`https://round.internal${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };
  const claimDo = mkDo();
  assert.equal((await call(claimDo, '/claim-view', {})).body.claimed, false);
  await call(claimDo, '/claim', { roundId: 'a'.repeat(32), uid: 'u1', windowExpiresAt: Date.now() + 3600_000 });
  const peek = await call(claimDo, '/claim-view', {});
  assert.equal(peek.body.claimed, true);
  assert.equal(peek.body.roundId, 'a'.repeat(32));
  // One active Golden run.
  const speedDo = mkDo();
  const exp = Date.now() + 60_000;
  assert.equal((await call(speedDo, '/speed-claim', { roundId: 'b'.repeat(32), expiresAt: exp })).body.ok, true);
  const second = await call(speedDo, '/speed-claim', { roundId: 'c'.repeat(32), expiresAt: exp });
  assert.equal(second.body.ok, false);
  assert.equal(second.body.roundId, 'b'.repeat(32));
  await call(speedDo, '/speed-clear', { roundId: 'b'.repeat(32) });
  assert.equal((await call(speedDo, '/speed-claim', { roundId: 'c'.repeat(32), expiresAt: exp })).body.ok, true);
  // Expanded plan: done stats-only, then board steps appear.
  const recDo = mkDo();
  const begin = await call(recDo, '/record-begin', { exp, requiredSteps: ['stats'] });
  await call(recDo, '/record-step', { step: 'stats', leaseId: begin.body.leaseId });
  await call(recDo, '/record-end', { done: true, exp, leaseId: begin.body.leaseId });
  assert.equal((await call(recDo, '/record-state', {})).body.done, true);
  const expand = await call(recDo, '/record-begin', { exp, requiredSteps: ['stats', 'daily', 'weekly'] });
  assert.equal(expand.body.state, 'expand');
  assert.ok(expand.body.leaseId);
  await call(recDo, '/record-step', { step: 'daily', leaseId: expand.body.leaseId });
  await call(recDo, '/record-step', { step: 'weekly', leaseId: expand.body.leaseId });
  await call(recDo, '/record-end', { done: true, exp, leaseId: expand.body.leaseId });
  const done = await call(recDo, '/record-begin', { exp, requiredSteps: ['stats', 'daily', 'weekly'] });
  assert.equal(done.body.state, 'done');
  assert.deepEqual(done.body.steps, ['stats', 'daily', 'weekly']);
});

test('batchA username stems/arabizi/religion + validation folds', async () => {
  for (const n of ['sex123', 'hitler99', 'shithead', 'kalb123', 'yakalb',
    'الكلب', 'كلب123', 'سبالرسول', 'curseallah', 'hatejesus', 'burnmosque',
    'sharmoota', 'manyook', 'qa7ba', '6eez', 'pedo123', 'داعش', 'shït', 's e x']) {
    assert.equal(isOffensiveName(n), true, n);
  }
  for (const n of ['عبدالله', 'سبحانالله', 'abdullah', 'Hassan', 'therapist123',
    'Scunthorpe123', 'IslamSkill', 'MuslimWhatever', 'BombayMuslim', 'cocktail']) {
    assert.equal(isOffensiveName(n), false, n);
  }
  for (const n of ['modteam', 'staff', 'المدير', 'لعبةسلم', 'ayadino', 'addmin']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, n);
  }
  const v = await import('../src/validation.js');
  assert.notEqual(v.canonical('C++'), v.canonical('C#'));
  assert.equal(v.canonical('The Beatles'), v.canonical('Beatles'));
  assert.equal(v.canonical('Tom & Jerry'), v.canonical('Tom and Jerry'));
  assert.equal(v.canonical('ملح؟'), v.canonical('ملح'));
  assert.equal(v.matchesAnswer('Londn', { name: 'London', aliases: [] }), true);
  assert.equal(v.matchesAnswer('بغدا', { name: 'بغداد', aliases: [] }), false);
  // Round11 generic prefix: مدينة بغداد/نهر النيل/Mount Everest match
  // the bare answer; a bare prefix word never strips to empty.
  assert.equal(v.matchesAnswer('مدينة بغداد', { name: 'بغداد', aliases: [] }), true);
  assert.equal(v.canonical('نهر النيل'), v.canonical('النيل'));
  assert.equal(v.canonical('Mount Everest'), v.canonical('Everest'));
  assert.equal(v.canonical('مدينة'), 'مدينه');
  // Malformed / future result tokens are null, never a throw.
  assert.equal(await verifyResult('abc.!!!', 's', NOW), null);
  const future = await signResult({
    v: 1, mode: 'solo', jti: 'x', iat: NOW + 3600_000, exp: NOW + 3600_000 + 60_000,
  }, 's');
  assert.equal(await verifyResult(future, 's', NOW), null);
});

test('rounds12-20 worker: partial gates, view/alarm, etag, record-end, secret, late max', async () => {
  const bankMod = await import('../src/bank.js');
  assert.equal(bankMod.bankMissingForMode({ missing: ['questions'] }, 'solo'), true);
  assert.equal(bankMod.bankMissingForMode({ missing: ['questions'] }, 'daily'), false);
  assert.equal(bankMod.bankMissingForMode({ missing: ['daily:empty'] }, 'daily'), true);
  assert.equal(bankMod.bankMissingForMode({ missing: [] }, 'titles'), false);
  assert.equal(signingSecretConfigured('short'), false);
  assert.equal(signingSecretConfigured('x'.repeat(32)), true);
  assert.equal(signingSecretConfigured(''), false);
  // Late record never moves at/lastPlayed backwards.
  const st = nextStats({ games: 1, totalScore: 10, totalFound: 1, lastPlayed: NOW },
    { mode: 'solo', score: 10, found: 1, day: '2026-12-30', now: NOW - 1000, finishedAt: NOW - 5000 });
  assert.equal(st.value.lastPlayed, NOW);
  assert.equal(nextPeriodRow({ name: 'a', score: 10, games: 1, at: NOW },
    { name: 'a', score: 5, now: NOW - 5000 }).at, NOW);
  assert.equal(nextGoldenRow({ name: 'a', score: 10, at: NOW },
    { name: 'a', score: 50, now: NOW - 5000 }).at, NOW);
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  // Bank preload outside the DO concurrency lock.
  assert.ok(idx.indexOf('preloadedBank = await loadBank') < idx.indexOf('return this.state.blockConcurrencyWhile'));
  // Partial-bank 503 on start/titles/next/init, tokenless start gate,
  // daily recovery scan beyond yesterday before already_played,
  // record ban/delete recheck, stale ban mode for guesses.
  assert.match(idx, /bankMissingForMode\(bank, mode\)/);
  assert.match(idx, /bankMissingForMode\(bank, 'titles'\)/);
  assert.match(idx, /bankMissingForMode\(bank, 'speed'\)/);
  assert.match(idx, /if \(!identity\.uid\) return json\(request, \{ error: 'auth_required'/);
  assert.match(idx, /daysAgo <= 7/);
  assert.ok(idx.indexOf('alreadyPlayed = true') < idx.indexOf("error: 'already_played'"));
  assert.match(idx, /player_deleted/);
  assert.match(idx, /banMode: path === '\/finish' \? 'strict' : 'stale'/);
  const authSrc = await readFile(new URL('../src/auth.js', import.meta.url), 'utf8');
  assert.match(authSrc, /cryptoKeyCache/); // CryptoKey cache by kid
  // /view extends solo alarm; error guess does not.
  const { RoundDO } = await import('../src/index.js');
  const mkDo = (init = {}) => {
    const map = new Map(Object.entries(init));
    let alarmAt = null;
    const storage = {
      get: async (k) => map.get(k), put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
      getAlarm: async () => alarmAt, setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { map.clear(); },
    };
    return { do: new RoundDO({ storage, blockConcurrencyWhile: (fn) => fn() }, {}),
      map, alarm: () => alarmAt };
  };
  const solo = createRoundState({ roundId: 'a'.repeat(32), mode: 'solo', lang: 'ar',
    question: q, playerKey: 'uid:u1', uid: 'u1', guest: false, now: Date.now() - 3600_000 });
  const h = mkDo({ round: solo });
  const viewRes = await h.do.fetch(new Request('https://round.internal/view', {
    method: 'POST', body: JSON.stringify({ playerKey: 'uid:u1' }) }));
  assert.equal(viewRes.status, 200);
  assert.ok(h.alarm() > Date.now() + 3 * 3600_000, 'view extended solo alarm');
  const alarmAfterView = h.alarm();
  const errRes = await h.do.guess(h.map.get('round'),
    { playerKey: 'uid:u1', guess: '!!!' }, Date.now(), bank, false);
  assert.equal(errRes.status, 400);
  assert.equal(h.alarm(), alarmAfterView, 'error guess did not extend alarm');
  // Record-end expanding: done only when all required steps present.
  const rec = mkDo({ record: { steps: ['stats'], done: true, expanding: true, leaseUntil: 0, leaseId: '' } });
  await rec.do.fetch(new Request('https://round.internal/record-end', {
    method: 'POST', body: JSON.stringify({ done: true, requiredSteps: ['stats', 'daily'] }) }));
  assert.equal(rec.map.get('record').done, false);
  // Missing ETag = conflict, never unconditional PUT.
  const { dbTransactMarked } = await import('../src/index.js');
  const realFetch = globalThis.fetch;
  let puts = 0;
  try {
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'PUT') { puts += 1; return new Response('{}', { status: 200 }); }
      return new Response('null', { status: 200 }); // no ETag header
    };
    await assert.rejects(
      dbTransactMarked({ FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app' },
        'players/u1/stats', 'tok', 'jti-etag', (prev) => ({ score: 1 })),
      /db_write_conflict/);
    assert.equal(puts, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('rounds12-20 dbFetch: permission-denied no re-sign-in; same-token negative cache', async () => {
  const bankMod = await import('../src/bank.js');
  const idx = await import('../src/index.js');
  const realFetch = globalThis.fetch;
  let signIns = 0;
  try {
    bankMod._resetBankCacheForTests();
    idx._resetDbResignForTests();
    globalThis.fetch = async () => {
      signIns += 1;
      return { ok: true, status: 200, json: async () => ({ idToken: `tok${signIns}` }) };
    };
    const env = { VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
    const denied = {
      status: 403,
      clone() { return { json: async () => ({ error: 'Permission denied' }) }; },
    };
    const res1 = await idx._dbFetchForTests(env, 'tokA', async () => denied);
    assert.equal(res1.status, 403);
    assert.equal(signIns, 0, 'permission-denied must not re-sign-in');
    // Expired token: one re-sign-in + retry; same stale token again
    // inside the negative-cache window: no second sign-in.
    const expired = { status: 401, clone() { return { json: async () => ({ error: 'Auth token is expired' }) }; } };
    const seen = [];
    const res2 = await idx._dbFetchForTests(env, 'tokB', async (auth) => {
      seen.push(auth);
      return auth === 'tokB' ? expired : { status: 200 };
    });
    assert.equal(res2.status, 200);
    assert.equal(signIns, 1);
    const res3 = await idx._dbFetchForTests(env, 'tokB', async () => expired);
    assert.equal(res3.status, 401);
    assert.equal(signIns, 1, 'same-token re-sign-in negative-cached');
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
    idx._resetDbResignForTests();
  }
});

test('rounds12-20 data: warnings, invalid date, synthetic id, fact leak, canonical parity', async () => {
  const items = tenItems('جواب');
  const b = normalizeBank({
    questions: [
      { id: '__noid_q_1', title: 'Highest peaks', lang: 'en', category: 'gen', // title must not contain the Everest answer (quarantine)
        items: [{ rank: 1, name: 'Everest', aliases: [], fact: '' },
          ...tenItems('peak').slice(1)], validPool: ['Everest', 'basecamp'] },
      { id: '', title: 'highest PEAKS', lang: 'en', category: 'gen', items },
      { id: 'diff1', title: 'difficulty clash', lang: 'en', category: 'gen', items,
        difficulty: 1, difficultyLabel: 'hard' },
    ],
    daily: [
      { id: 'd-a', title: 'daily a', lang: 'ar', category: 'gen', items, date: '2026-12-31' },
      { id: 'd-b', title: 'daily b', lang: 'ar', category: 'gen', items, date: '2026-12-31' },
      { id: 'd-bad', title: 'daily bad', lang: 'ar', category: 'gen', items, date: '2026-02-30' },
    ],
    categories: [{ id: 'gen' }],
  });
  assert.equal(b.warningCounts.duplicate_daily_slot, 1);
  assert.ok(b.warningCounts.duplicate_title >= 1);
  assert.equal(b.warningCounts.difficulty_conflict, 1);
  assert.equal(b.warningCounts.valid_pool_duplicates_answer, 1);
  assert.deepEqual(b.questions[0].validPool, ['basecamp']); // answer dup stripped
  // Synthetic id never collides with the real __noid_q_1.
  assert.notEqual(b.questions[1].id, '__noid_q_1');
  assert.ok(b.questions[1].id.startsWith('__noid_q_'));
  // Numeric difficulty wins over label.
  assert.equal(speedDifficulty({ difficulty: 1, difficultyLabel: 'hard' }), 1);
  // Invalid-date daily never rotates: it is the only unscheduled-
  // looking record, so the pick must be a past-scheduled one/null,
  // never d-bad.
  const bad = b.daily.find((x) => x.id === 'd-bad');
  assert.equal(bad.invalidDate, true);
  const onlyBad = normalizeBank({ questions: [], daily: [
    { id: 'only-bad', title: 'x', lang: 'ar', category: 'gen', items, date: '2026-02-30' }] });
  assert.equal(pickDailyQuestion(onlyBad.daily, baghdadDailyWindow(NOW), 'ar'), null);
  // Canonical fact leak: بركر in a fact leaks البرغر; Everest leaks
  // Mount Everest (worker health warning + admin helper parity).
  const { canonical, canonicalLeaks, isRealWord, buildUniverse, closeAnswerPairCount } =
    await import('../src/validation.js');
  assert.equal(canonicalLeaks('يحب البركر كثيرا', 'البرغر'), true);
  assert.equal(canonicalLeaks('climbed Everest', 'Mount Everest'), true);
  assert.equal(canonicalLeaks('Mount Everest is tall', 'Everest'), true);
  assert.equal(canonicalLeaks('nothing here', 'Everest'), false);
  // isRealWord length-3 + deletion neighborhood; prefix fragment no.
  const uni = buildUniverse([{ items: [{ name: 'cat', aliases: [] },
    { name: 'البرغر', aliases: [] }], validPool: [] }]);
  assert.equal(isRealWord('cta', {}, uni), true);
  assert.equal(isRealWord('cot', {}, uni), true);
  assert.equal(isRealWord('برغ', {}, uni), false);
  assert.equal(closeAnswerPairCount(items), closeAnswerPairCount(items)); // cached, stable
  // Shared canonical parity: worker vs client validation vs admin.
  const valSrc = await readFile(new URL('../../js/validation.js', import.meta.url), 'utf8');
  const clientWin = {};
  new Function('window', valSrc)(clientWin);
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  const adminCode = admin.slice(admin.indexOf('function normalizeGameAnswer'),
    admin.indexOf('// Shared editor/import collision check'));
  const adminCanonical = new Function(`${adminCode}; return canonicalAnswer;`)();
  const vectors = [
    ['Mount Everest', 'Everest'], ['مدينة بغداد', 'بغداد'],
    ['The Beatles', 'Beatles'], ['straße', 'strasse'], ['æther', 'aether'],
    ['œuvre', 'oeuvre'], ['smør', 'smor'], ['هەولێر', 'ههولير'],
    ['ملح؟', 'ملح'], ['بركر', 'البرغر'], ['Tom & Jerry', 'Tom and Jerry'],
    ['C++', 'C++'],
  ];
  for (const [a, c] of vectors) {
    assert.equal(canonical(a), canonical(c), `worker ${a}`);
    assert.equal(clientWin.SullamValidation.canonical(a),
      clientWin.SullamValidation.canonical(c), `client ${a}`);
    assert.equal(adminCanonical(a), adminCanonical(c), `admin ${a}`);
    assert.equal(canonical(a), clientWin.SullamValidation.canonical(a), `parity ${a}`);
    assert.equal(canonical(a), adminCanonical(a), `admin parity ${a}`);
  }
  assert.notEqual(canonical('C++'), canonical('C#'));
  // Seed overwrite revalidation + redact strictness source guards.
  assert.match(admin, /Cross-pool id collision blocks even seed overwrite/);
  const redact = await readFile(new URL('../../scripts/redact-data.mjs', import.meta.url), 'utf8');
  assert.match(redact, /realpath/);
  assert.match(redact, /ranks must be exactly 1\.\.10/);
});

test('rounds12-20 offensive/reserved parity vectors client+worker+rules', async () => {
  const mp = await readFile(new URL('../../js/multiplayer.js', import.meta.url), 'utf8');
  const offCode = mp.slice(mp.indexOf('const OFFENSIVE_SUBSTRINGS'), mp.indexOf('// END offensive'));
  const clientOffensive = new Function(`${offCode}; return isOffensiveName;`)();
  for (const n of ['sex123', 'shithead', 'qa7ba', 'retard', 'isis', 'داعش', 'داعش123']) {
    assert.equal(isOffensiveName(n), true, `worker offensive ${n}`);
    assert.equal(clientOffensive(n), true, `client offensive ${n}`);
  }
  for (const n of ['sexton', 'essex', 'hassan', 'fukuoka', 'assassin']) {
    assert.equal(isOffensiveName(n), false, `worker normal ${n}`);
    assert.equal(clientOffensive(n), false, `client normal ${n}`);
  }
  for (const n of ['staff', 'staff123', 'addmin', 'xstaffx']) {
    assert.equal(isReservedNameKey(canonicalNameKey(n)), true, `worker reserved ${n}`);
  }
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8'));
  for (const v of [rules.rules.usernames.$key['.validate'],
    rules.rules.players.$uid.usernameKey['.validate']]) {
    assert.ok(v.includes('staff|') && v.includes('a+d+mi+n+') && v.includes('داعش'));
  }
});

test('rounds12-20 bank: partial merge over stale, categories degraded not partial', async () => {
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  const qPayload = { q1: { id: 'q1', title: 'سؤال', lang: 'ar', category: 'gen', items: tenItems('جواب') } };
  const dPayload = { d1: { id: 'd1', title: 'يومي', lang: 'ar', category: 'gen', items: tenItems('رد') } };
  const okJson = (v) => ({ ok: true, status: 200, json: async () => v });
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app', VERIFIER_EMAIL: 'v@example.invalid',
    VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
  let mode = 'full';
  try {
    bankMod._resetBankCacheForTests();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('identitytoolkit')) return okJson({ idToken: 'tok', expiresIn: '3600' });
      if (u.includes('/questions.json')) {
        return mode === 'qfail'
          ? { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
          : okJson(qPayload);
      }
      if (u.includes('/daily.json')) return okJson(dPayload);
      return mode === 'cfail'
        ? { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
        : okJson({ gen: { name: 'عام' } });
    };
    const full = await bankMod.loadBank(env, NOW);
    assert.equal(full.partial, false);
    mode = 'qfail';
    const merged = await bankMod.loadBank(env, NOW + 61_000);
    assert.equal(merged.questions.length, 1, 'stale questions merged over failed fetch');
    assert.equal(merged.partial, true);
    assert.ok(merged.missing.includes('questions'));
    bankMod._resetBankCacheForTests();
    mode = 'full';
    await bankMod.loadBank(env, NOW);
    mode = 'cfail';
    const degraded = await bankMod.loadBank(env, NOW + 61_000);
    assert.equal(degraded.partial, false, 'categories-missing is degraded, not partial');
    assert.ok(degraded.warnings.includes('categories_missing'));
    assert.equal(degraded.categories.length, 1, 'stale categories merged');
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('rounds12-20 canonical: 2-char remainder, prefix-of, repeated prefixes', async () => {
  const { canonical } = await import('../src/validation.js');
  assert.equal(canonical('مدينة قم'), canonical('قم'));
  assert.equal(canonical('Mount Io'), canonical('Io'));
  assert.equal(canonical('City of London'), canonical('London'));
  assert.equal(canonical('مدينة مدينة بغداد'), canonical('بغداد'));
  assert.equal(canonical('Mount Mount Everest'), canonical('Everest'));
  assert.equal(canonical('the the Beatles'), canonical('Beatles'));
  assert.equal(canonical('Republic of Iraq'), canonical('Iraq'));
  assert.equal(canonical('مدينة'), canonical('مدينة')); // bare prefix stays itself
  assert.notEqual(canonical('مدينة'), '');
});

test('rounds12-20 hint: الله/اللهم exempt from article strip', () => {
  assert.equal(hintFirstLetter('الله'), 'ا');
  assert.equal(hintFirstLetter('اللهم'), 'ا');
  assert.equal(hintFirstLetter('اللهب'), 'ل'); // whole-word only
  assert.equal(hintFirstLetter('البغداد'), 'ب');
});

test('rounds12-20 aliases filter-then-slice: junk cannot push out valid 21st', () => {
  const junk = Array.from({ length: 20 }, () => '!!!');
  const q2 = normalizeQuestion({
    id: 'alias1', category: 'gen', lang: 'ar', title: 'اختبار',
    items: tenItems('عنصر').map((it, i) => (i === 0
      ? { ...it, aliases: [...junk, 'بديل صحيح'] } : it)),
  }, 'alias1');
  assert.ok(q2, 'question normalized');
  assert.deepEqual(q2.items[0].aliases, ['بديل صحيح']);
});

test('rounds12-20 XP: recordPlan clamp, nextStats max-sync no double count', () => {
  // Mode+found caps (xpCapFor), not the old flat 1100/5400: a
  // found=1 round can earn at most 30 guess XP (solo), 40 with
  // the Daily completion bonus, 90 in Golden.
  assert.equal(recordPlan({ mode: 'solo', score: 10, found: 1, xpEarned: 99999 }, true).xpEarned, 30);
  assert.equal(recordPlan({ mode: 'daily', score: 10, found: 1, xpEarned: 99999, dailyWindowId: '2026-12-27-1' }, true).xpEarned, 40);
  assert.equal(recordPlan({ mode: 'speed', score: 10, found: 1, xpEarned: 99999 }, true).xpEarned, 90);
  assert.equal(recordPlan({ mode: 'solo', score: 10, found: 1, xpEarned: -5 }, true).xpEarned, 0);
  // server-earned adds; client claim already including it does not double.
  // found=1 caps earned at 30, so the claim ceiling is 1000+30.
  const a = nextStats({ xp: 1000 }, { mode: 'solo', score: 10, found: 1, day: '2026-12-27', now: 1, xpEarned: 200, xpClaimed: 1200 });
  assert.equal(a.xp, 1030); assert.equal(a.value.xp, 1030);
  // claim seeds pre-sync history
  const b = nextStats({}, { mode: 'solo', score: 10, found: 1, day: '2026-12-27', now: 1, xpEarned: 50, xpClaimed: 1500 });
  assert.equal(b.xp, 500); // first-sync seed cap (v169 audit)
  // cap + monotonic
  const c = nextStats({ xp: 999999 }, { mode: 'speed', score: 10, found: 1, day: '2026-12-27', now: 1, xpEarned: 5400, xpClaimed: 0 });
  assert.equal(c.xp, 1000000);
  const d = nextStats({ xp: 700 }, { mode: 'solo', score: 10, found: 1, day: '2026-12-27', now: 1, xpEarned: 0, xpClaimed: 10 });
  assert.equal(d.xp, 700);
  assert.equal(alreadyAppliedStatsMeta({ xp: 4321 }).xp, 4321);
});

test('rounds12-20 farming cap: period row freezes at cap, marker still stamps', () => {
  const capped = nextPeriodRow(
    { name: 'أ', score: 5000, games: 40, at: 5 },
    { name: 'ب', score: 600, now: 99, cap: 40, jti: 'j'.repeat(16) });
  assert.equal(capped.score, 5000);
  assert.equal(capped.games, 40);
  assert.equal(capped.at, 5);
  assert.equal(capped.name, 'ب'); // name still refreshes
  assert.equal(capped.appliedJti, markerForJti('j'.repeat(16)), 'applied marker stamped');
  const under = nextPeriodRow(
    { name: 'أ', score: 5000, games: 39, at: 5 },
    { name: 'أ', score: 600, now: 99, cap: 40 });
  assert.equal(under.score, 5600); assert.equal(under.games, 40); assert.equal(under.at, 99);
  assert.deepEqual(recordPlan({ mode: 'speed', score: 10, found: 1 }, true).periodCaps,
    { daily: 40, weekly: 200 });
});

test('sullam100 worker: constructor canonical, marks, exact gibberish, leak strip', async () => {
  const v = await import('../src/validation.js');
  assert.equal(v.canonical('constructor'), 'constructor');
  assert.equal(typeof v.canonical('toString'), 'string');
  assert.equal(v.canonical('ملح\u061C'), v.canonical('ملح'));
  assert.equal(v.canonical('بغداد\u06DD'), v.canonical('بغداد'));
  // Exact pool word with triple repeat / one char is a real word.
  const uni = v.buildUniverse([{ items: [{ name: 'aaa', aliases: [] }, { name: 'x', aliases: [] }], validPool: [] }]);
  assert.equal(v.isRealWord('aaa', { validPool: [] }, uni), true);
  assert.equal(v.isRealWord('x', { validPool: [] }, uni), true);
  assert.equal(v.isRealWord('aaab', { validPool: [] }, uni), false);
  // Fact naming another answer is stripped; CSV aliases split;
  // non-string name/title reject; bidi stripped from title.
  const items = tenItems('جواب');
  items[0] = { rank: 1, name: 'بغداد', aliases: 'بغداد العاصمة, مدينة السلام', fact: 'قريبة من جواب2' };
  const nq = normalizeQuestion({ id: 't1', title: 'مدن\u202E العراق', lang: 'ar', category: 'gen', items }, 't1');
  assert.ok(nq);
  assert.deepEqual(nq.items[0].aliases, ['بغداد العاصمة', 'مدينة السلام']);
  assert.equal(nq.items[0].fact, '');
  assert.ok(!nq.title.includes('\u202E'));
  assert.equal(normalizeQuestion({ id: 't2', title: '!!!', items: tenItems('x') }, 't2'), null);
  const badItems = tenItems('y'); badItems[0] = { rank: 1, name: { toString: () => 'y1' }, aliases: [], fact: '' };
  assert.equal(normalizeQuestion({ id: 't3', title: 'title', items: badItems }, 't3'), null);
});

test('sullam100 worker: homoglyph keys, symbol board names, hint letters', () => {
  assert.equal(canonicalNameKey('علی'), canonicalNameKey('علي')); // Persian ی
  assert.equal(canonicalNameKey('کتاب'), canonicalNameKey('كتاب')); // Persian ک
  assert.equal(boardNameFromProfile({ username: '$upport', usernameKey: 'upport' }, 'u1', 'u1'), 'لاعب');
  assert.equal(boardNameFromProfile({ username: '12345', usernameKey: '12345' }, 'u1', 'u1'), 'لاعب');
  assert.equal(boardNameFromProfile({ username: 'hassan', usernameKey: 'hassan' }, 'u1', 'u1'), 'hassan');
  assert.equal(hintFirstLetter('ٱلبرغر'), 'ب');
  assert.equal(hintFirstLetter('البرغـر'), 'ب');
  assert.equal(hintFirstLetter('بغـداد'), 'ب');
});

test('sullam100 worker: guess guards, ambiguous flag, combo/view totals', async () => {
  const st = soloRound();
  assert.equal(applyGuess(st, 'uid:u1', 42, bank.universe, NOW).error, 'empty_guess');
  assert.equal(applyGuess(st, 'uid:u1', null, bank.universe, NOW).error, 'empty_guess');
  assert.equal(applyGuess(st, 'uid:u1', 'ﷺ'.repeat(20), bank.universe, NOW).error, 'guess_too_long');
  const { advanceSpeedQuestion } = await import('../src/core.js');
  const speed = createRoundState({
    roundId: 'b'.repeat(32), mode: 'speed', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  speed.players['uid:u1'].combo = 4;
  speed.questionsDone = 2; speed.correctItems = 15; speed.skipsUsed = 1;
  const view = roundView(speed, 'uid:u1');
  assert.equal(view.combo, 4);
  assert.equal(view.questionsDone, 2);
  assert.equal(view.correctItems, 15);
  assert.equal(view.skipsUsed, 1);
  advanceSpeedQuestion(speed, q);
  assert.equal(speed.players['uid:u1'].combo, 4); // carries across advance
  speed.players['uid:u1'].combo = 4;
  advanceSpeedQuestion(speed, q, { resetCombo: true });
  assert.equal(speed.players['uid:u1'].combo, 0); // skip resets
});

test('sullam100 worker: XP claim bound and period-row clamp', () => {
  const seeded = nextStats({}, { mode: 'solo', score: 10, found: 1, day: '2026-12-27', now: Date.UTC(2026, 11, 27, 12), xpEarned: 50, xpClaimed: 1000000 });
  assert.equal(seeded.xp, 500); // first-sync seed cap
  const after = nextStats({ xp: 2000 }, { mode: 'solo', score: 10, found: 1, day: '2026-12-27', now: Date.UTC(2026, 11, 27, 12), xpEarned: 100, xpClaimed: 1000000 });
  assert.equal(after.xp, 2030); // found=1 caps earned at 30, claim ceiling follows
  // Legacy over-max row is PRESERVED frozen, not clamped down:
  // rules validate score/games monotonic, so a clamped write
  // would be denied forever and brick recording.
  const row = nextPeriodRow({ name: 'a', score: 99999999, games: 9999, at: 5 },
    { name: 'a', score: 600, now: 99, cap: 40 });
  assert.equal(row.score, 99999999);
  assert.equal(row.games, 9999);
});

test('sullam100 worker: rate limit rejected hits, ban verdict order, dbFetch sharing', async () => {
  const idx = await import('../src/index.js');
  idx._rateBucketsForTests.clear(); idx._idRateBucketsForTests.clear();
  const t0 = NOW;
  assert.equal(idx.rateLimited('start:9.9.9.9', 2, 60_000, t0), false);
  assert.equal(idx.rateLimited('start:9.9.9.9', 2, 60_000, t0 + 1), false);
  assert.equal(idx.rateLimited('start:9.9.9.9', 2, 60_000, t0 + 2), true);
  assert.equal(idx.rateLimited('start:9.9.9.9', 2, 60_000, t0 + 30_000), true);
  // Rejected retries did not consume quota: window drains from admitted hits.
  assert.equal(idx.rateLimited('start:9.9.9.9', 2, 60_000, t0 + 60_001), false);
  // Identity buckets are a separate map from IP buckets.
  idx.rateLimited('start-id:uid:u1', 2, 60_000, t0);
  assert.ok(idx._idRateBucketsForTests.has('start-id:uid:u1'));
  assert.ok(!idx._rateBucketsForTests.has('start-id:uid:u1'));
  idx._rateBucketsForTests.clear(); idx._idRateBucketsForTests.clear();
  // Ban verdict ordering: older-started check cannot overwrite fresher.
  idx._banCacheForTests.clear();
  idx.banCacheSet('u-ord', true, t0 + 2000, t0 + 1000);
  idx.banCacheSet('u-ord', false, t0 + 3000, t0); // started earlier, landed later
  assert.equal(idx.banCacheGet('u-ord', t0 + 3000).banned, true);
  idx._banCacheForTests.clear();
  // dbFetch: concurrent revoked-token callers share one re-sign-in;
  // a different fresh token failing inside the window does not re-sign-in.
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  let signIns = 0;
  try {
    bankMod._resetBankCacheForTests();
    idx._resetDbResignForTests();
    globalThis.fetch = async () => {
      signIns += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, status: 200, json: async () => ({ idToken: `fresh${signIns}` }) };
    };
    const env = { VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
    const expired = { status: 401, clone() { return { json: async () => ({ error: 'expired' }) }; } };
    const call = () => idx._dbFetchForTests(env, 'stale', async (auth) => (auth === 'stale' ? expired : { status: 200 }));
    const [r1, r2] = await Promise.all([call(), call()]);
    assert.equal(r1.status, 200); assert.equal(r2.status, 200);
    assert.equal(signIns, 1);
    const r3 = await idx._dbFetchForTests(env, 'fresh1', async () => expired);
    assert.equal(r3.status, 401);
    assert.equal(signIns, 1, 'time-throttled regardless of token value');
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
    idx._resetDbResignForTests();
  }
});

test('sullam100 rules draft: allowlist, banned release, verifier ban guard, suggestion id', async () => {
  const rules = JSON.parse(await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8')).rules;
  const keyValidate = rules.players.$uid.usernameKey['.validate'];
  assert.ok(keyValidate.includes('systematic[0-9]*|ecosystem[0-9]*|guesthouse[0-9]*|ownership[0-9]*'));
  assert.ok(!keyValidate.includes('!newData.val().matches(/^(sexton'));
  assert.equal(rules.usernames.$key['.read'], 'auth != null');
  assert.ok(rules.usernames.$key['.write'].includes("child('bannedUids')"));
  assert.ok(rules.leaderboardGolden.$uid['.write'].includes("child('bannedUids')"));
  assert.ok(rules.players.$uid.stats['.write'].includes("child('bannedUids')"));
  assert.ok(rules.suggestions.$id['.write'].includes('s_[a-z0-9]{6,10}_[a-z0-9]{5,14}'));
  assert.ok(rules.dailyClaims.$window.$uid['.validate'].startsWith('!newData.exists()'));
});

test('v157 coordination: discardedRoundIds, Golden guess questionId, homoglyph parity', async () => {
  const read = (rel) => readFile(new URL(rel, import.meta.url), 'utf8');
  const [app, mp, admin, idx, verifier] = await Promise.all([
    read('../../js/app.js'), read('../../js/multiplayer.js'), read('../../js/admin.js'),
    read('../src/index.js'), read('../../js/verifier.js'),
  ]);
  // Daily discard exclusion: client field name == worker field name
  // (worker also accepts the legacy discardRoundIds spelling).
  assert.match(app, /\{ discardedRoundIds: readDiscardedRounds/);
  assert.match(idx, /body\.discardedRoundIds/);
  assert.match(idx, /body\.discardRoundIds/);
  assert.match(idx, /isRecovery && discarded\.has\(String\(peek\.body\.roundId\)\)/);
  // Golden guess binding: client sends questionId, worker requires
  // it for speed and stale-rejects a mismatch; client resyncs.
  assert.match(app, /SullamVerifier\.guess\(roundId, raw, state\.question && state\.question\.id\)/);
  assert.match(verifier, /guess: \(roundId, guess, questionId\)/);
  assert.match(idx, /round\.mode === 'speed' && !guessQid/);
  assert.match(idx, /guessQid !== round\.questionId/);
  assert.match(app, /err\.code === 'stale_question' && state\.mode === 'speed'/);
  // Homoglyph/Latin folds: client usernameKey and admin
  // expectedUsernameKey must equal worker canonicalNameKey exactly.
  const charsetLine = mp.match(/const NAME_KEY_CHARSET = .*;/)[0];
  const usernameKeyCode = mp.slice(mp.indexOf('function usernameKey'), mp.indexOf('const leetDecode'));
  const clientKey = new Function(`${charsetLine}\n${usernameKeyCode}\nreturn usernameKey;`)();
  const adminCode = admin.slice(admin.indexOf('function expectedUsernameKey'),
    admin.indexOf('function playerSearchText'));
  const adminKey = new Function(`${adminCode}\nreturn expectedUsernameKey;`)();
  const vectors = ['علی', 'علي', 'ڪتاب', 'کتاب', 'ھassan', 'ہassan', 'ٲحمد', 'ٳحمد',
    'ڵاڵا', 'ڕەش', 'søren', 'SØREN', 'straße', 'Æsop', 'œuvre', 'łukasz', 'þór',
    'ıstanbul', 'هەولێر', 'محمد123', 'hassan', 'أحمد', 'аdmin', 'admin'];
  for (const n of vectors) {
    assert.equal(clientKey(n), canonicalNameKey(n), `client key: ${n}`);
    assert.equal(adminKey(n), canonicalNameKey(n), `admin key: ${n}`);
  }
  assert.equal(canonicalNameKey('علی'), canonicalNameKey('علي'));
  assert.equal(canonicalNameKey('SØREN'), 'soren');
  assert.equal(canonicalNameKey('аdmin'), ''); // Cyrillic lookalike still rejected
});

test('rate-limit endpoints: suggestion validation mirrors rules, forces server fields', async () => {
  const { validateSuggestion, suggestionExistingDecision } = await import('../src/core.js');
  const ok = validateSuggestion({
    id: 's_abc123_xy123', title: '  أفضل 10 مدن\u202E  ', category: 'geo',
    mode: 'top10', lang: 'ar', author: 'Ayad\u200B', note: 'ملاحظة',
    answers: 'بغداد\nالبصرة\nالموصل', items: ['بغداد', 'البصرة', 'الموصل'], // top10 needs >=3 items
    authorUid: 'spoofed', status: 'approved', createdAt: 1,
  }, 'uid1', 123456);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.authorUid, 'uid1'); // forced, client copy ignored
  assert.equal(ok.value.status, 'new');
  assert.equal(ok.value.createdAt, 123456);
  assert.ok(!ok.value.title.includes('\u202E')); // bidi stripped
  assert.equal(ok.value.author, 'Ayad');
  assert.equal(ok.value.answers, 'بغداد\nالبصرة\nالموصل'); // newline kept
  for (const bad of [
    { id: 'x_abc123_xy123', title: 'hello world', category: 'gen' },
    { id: 's_ABC123_xy123', title: 'hello world', category: 'gen' },
    { id: 's_abc123_xy123', title: 'hi', category: 'gen' },
    { id: 's_abc123_xy123', title: 'x'.repeat(161), category: 'gen' },
    { id: 's_abc123_xy123', title: 'hello world', category: 'bad cat!' },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', mode: 'solo' },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', lang: 'fr' },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', author: 'x'.repeat(61) },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', note: 'x'.repeat(401) },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', answers: 'x'.repeat(1001) },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', items: Array(11).fill('a') },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', items: ['x'.repeat(81)] },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', items: [''] },
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', items: 'بغداد' },
    null, 'nope',
  ]) assert.equal(validateSuggestion(bad, 'uid1', 1).ok, false, JSON.stringify(bad));
  // Defaults: mode quick, lang ar, empty optionals omitted.
  const dflt = validateSuggestion(
    { id: 's_abc123_xy123', title: 'hello world', category: 'gen', author: '  ' }, 'uid1', 5);
  assert.equal(dflt.value.mode, 'quick'); assert.equal(dflt.value.lang, 'ar');
  assert.ok(!('author' in dflt.value));
  assert.equal(suggestionExistingDecision(null, 'u1'), 'create');
  assert.equal(suggestionExistingDecision({ authorUid: 'u1' }, 'u1'), 'idempotent');
  assert.equal(suggestionExistingDecision({ authorUid: 'u2' }, 'u1'), 'conflict');
});

test('rate-limit endpoints: username claim validation + owned bound', async () => {
  const { validateUsernameClaim, usernameExistingDecision, usernameOwnedDecision } =
    await import('../src/core.js');
  assert.equal(validateUsernameClaim('hassan').ok, true);
  assert.deepEqual(validateUsernameClaim('علي').variants, ['علی', 'علے', 'عڵي', 'عڵی', 'عڵے']); // ی/ے + U+06B5 legacy keys
  assert.equal(validateUsernameClaim('Hassan').ok, false); // not canonical
  assert.equal(validateUsernameClaim('has san').ok, false);
  assert.equal(validateUsernameClaim('a').ok, false);
  assert.equal(validateUsernameClaim('x'.repeat(41)).ok, false);
  assert.equal(validateUsernameClaim('admin').error, 'username_reserved');
  assert.equal(validateUsernameClaim('xadminx').error, 'username_reserved');
  assert.equal(validateUsernameClaim('slut').error, 'username_reserved');
  assert.equal(validateUsernameClaim('12345').ok, false); // no letter
  assert.equal(usernameExistingDecision(null, 'u1'), 'free');
  assert.equal(usernameExistingDecision('u1', 'u1'), 'own');
  assert.equal(usernameExistingDecision('u2', 'u1'), 'taken');
  // Max 2 owned groups: rename (1 owned + new) ok, third rejected,
  // legacy Persian variant of an owned key does not double-count.
  assert.equal(usernameOwnedDecision([], 'newname').ok, true);
  assert.equal(usernameOwnedDecision(['oldname'], 'newname').ok, true);
  assert.equal(usernameOwnedDecision(['oldname', 'othername'], 'third').ok, false);
  assert.equal(usernameOwnedDecision(['oldname', 'othername'], 'oldname').already, true);
  assert.equal(usernameOwnedDecision(['علي', 'علی'], 'newname').ok, true);
});

test('rate-limit endpoints: rateLimitDecision windows, Baghdad day, no-consume rejects', async () => {
  const { rateLimitDecision } = await import('../src/core.js');
  const rules = [{ limit: 1, windowMs: 60_000 }, { limit: 5, baghdadDay: true }];
  const t0 = Date.UTC(2026, 11, 31, 10, 0, 0); // 13:00 Baghdad
  const first = rateLimitDecision([], rules, t0);
  assert.equal(first.ok, true); assert.deepEqual(first.hits, [t0]);
  const tooSoon = rateLimitDecision(first.hits, rules, t0 + 30_000);
  assert.equal(tooSoon.ok, false);
  assert.equal(tooSoon.retryAfterMs, 30_000);
  assert.deepEqual(tooSoon.hits, [t0]); // rejected hit consumed nothing
  assert.equal(rateLimitDecision(first.hits, rules, t0 + 60_000).ok, true);
  // Daily cap: 5 admitted today (spaced past the cooldown), 6th waits
  // for Baghdad midnight with violated=day.
  const five = [0, 1, 2, 3, 4].map((i) => t0 + i * 61_000);
  const sixth = rateLimitDecision(five, rules, t0 + 5 * 61_000);
  assert.equal(sixth.ok, false); assert.equal(sixth.violated, 'day');
  assert.ok(sixth.retryAfterMs > 3600_000);
  // Yesterday's hits do not count toward today.
  const yesterday = five.map((t) => t - 24 * 3600_000);
  assert.equal(rateLimitDecision(yesterday, rules, t0).ok, true);
  // Rolling hour cap retry points at the oldest in-window hit expiry.
  const hour = rateLimitDecision([t0, t0 + 1000], [{ limit: 2, windowMs: 3600_000 }], t0 + 2000);
  assert.equal(hour.ok, false); assert.equal(hour.retryAfterMs, 3600_000 - 2000);
});

test('rate-limit endpoints: DO rate-admit/refund + lease serialisation', async () => {
  const { RoundDO } = await import('../src/index.js');
  const mkDo = () => {
    const map = new Map(); let alarmAt = null;
    const storage = {
      get: async (k) => map.get(k), put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
      getAlarm: async () => alarmAt, setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { map.clear(); },
    };
    return new RoundDO({ storage, blockConcurrencyWhile: (fn) => fn() }, {});
  };
  const call = async (doObj, path, body) => {
    const res = await doObj.fetch(new Request(`https://round.internal${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };
  const rateDo = mkDo();
  const rules = [{ limit: 1, windowMs: 60_000 }];
  const admit = await call(rateDo, '/rate-admit', { rules });
  assert.equal(admit.body.ok, true);
  assert.equal((await call(rateDo, '/rate-admit', { rules })).body.ok, false);
  await call(rateDo, '/rate-refund', { at: admit.body.at });
  assert.equal((await call(rateDo, '/rate-admit', { rules })).body.ok, true);
  assert.equal((await call(rateDo, '/rate-admit', { rules: [] })).status, 400);
  const leaseDo = mkDo();
  assert.equal((await call(leaseDo, '/lease-acquire', { leaseId: 'a', ttlMs: 5000 })).body.ok, true);
  assert.equal((await call(leaseDo, '/lease-acquire', { leaseId: 'b', ttlMs: 5000 })).body.ok, false);
  await call(leaseDo, '/lease-release', { leaseId: 'b' }); // not the holder: no-op
  assert.equal((await call(leaseDo, '/lease-acquire', { leaseId: 'b', ttlMs: 5000 })).body.ok, false);
  await call(leaseDo, '/lease-release', { leaseId: 'a' });
  assert.equal((await call(leaseDo, '/lease-acquire', { leaseId: 'b', ttlMs: 5000 })).body.ok, true);
});

test('offensive fold union: Arabic + Latin homoglyph vectors', () => {
  for (const n of ['ڪلب', 'نےك', 'قحبہ', 'ٲرهابي', 'słut', 'aßhole', 'pußy', 'ßex']) {
    assert.equal(isOffensiveName(n), true, n);
  }
  for (const n of ['hassan', 'essex', 'soren', 'lukasz']) {
    assert.equal(isOffensiveName(n), false, n);
  }
});

test('alias canonical dedupe per item keeps first form', () => {
  const items = tenItems('عنصر');
  items[0] = { ...items[0], aliases: ['الملح', 'ملح', 'الملح', 'سكر'] };
  const nq = normalizeQuestion(
    { id: 'dedupe1', category: 'gen', lang: 'ar', title: 'اختبار', items }, 'dedupe1');
  assert.ok(nq);
  assert.deepEqual(nq.items[0].aliases, ['الملح', 'سكر']);
});

test('rate-limit endpoints: rules final state (verifier creates, no client creates)', async () => {
  const raw = await readFile(new URL('../../database.rules.json', import.meta.url), 'utf8');
  const rules = JSON.parse(raw).rules;
  // Suggestions: verifier create-only + single-read, admin stays.
  assert.ok(rules.suggestions.$id['.write'].includes("'__VERIFIER_UID__'"));
  assert.ok(rules.suggestions.$id['.write'].includes('!data.exists()'));
  assert.ok(!rules.suggestions.$id['.write'].includes("authorUid').val() === auth.uid"));
  assert.ok(rules.suggestions.$id['.read'].includes("'__VERIFIER_UID__'"));
  assert.ok(rules.suggestions.$id.authorUid['.validate'].includes("'__VERIFIER_UID__'"));
  // Usernames: verifier create-only, owner delete/rewrite stays,
  // by-value index + verifier parent read for the fallback query.
  assert.ok(rules.usernames.$key['.write'].includes("'__VERIFIER_UID__'"));
  assert.ok(rules.usernames.$key['.write'].includes('data.val() === auth.uid'));
  // Banned owner cannot delete/rewrite the key: ban guard precedes
  // the delete branch, and there is no client create clause.
  assert.ok(rules.usernames.$key['.write'].includes(
    "data.val() === auth.uid && root.child('players').child(auth.uid).child('banned').val() !== true"));
  assert.ok(!rules.usernames.$key['.write'].includes('(!newData.exists() || (newData.val() === auth.uid && root'));
  assert.deepEqual(rules.usernames['.indexOn'], ['.value']);
  assert.ok(rules.usernames['.read'].includes("'__VERIFIER_UID__'"));
  // Owner index + deleted tombstone are verifier/admin only.
  assert.ok(rules.usernameOwner.$uid['.write'].includes("'__VERIFIER_UID__'"));
  assert.ok(rules.deletedUids.$uid['.write'].includes("'__ADMIN_UID__'"));
  // dailyClaims: admin-delete only, no client create.
  assert.equal(rules.dailyClaims.$window.$uid['.write'],
    "(auth != null && auth.uid === '__ADMIN_UID__' && !newData.exists())");
  // Placeholder counts (docs must match): 60 admin / 21 verifier.
  assert.equal(raw.split('__ADMIN_UID__').length - 1, 60);
  assert.equal(raw.split('__VERIFIER_UID__').length - 1, 21);
  // Client surface.
  const verifier = await readFile(new URL('../../js/verifier.js', import.meta.url), 'utf8');
  assert.match(verifier, /suggest: \(payload\) => call\('\/api\/suggest'/);
  assert.match(verifier, /claimUsername: \(key\) => call\('\/api\/username\/claim'/);
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /url\.pathname === '\/api\/suggest'/);
  assert.match(idx, /url\.pathname === '\/api\/username\/claim'/);
});

test('mixed-script answer token rejected in bank validation, legit forms pass', () => {
  assert.equal(hasMixedScriptToken('الدodo'), true);
  assert.equal(hasMixedScriptToken('محمد Ali'), false); // separate tokens
  assert.equal(hasMixedScriptToken('C++'), false);
  assert.equal(hasMixedScriptToken('C#'), false);
  assert.equal(hasMixedScriptToken('H2O'), false);
  assert.equal(hasMixedScriptToken('بغداد 2024'), false);
  assert.equal(hasMixedScriptToken('Windows 11'), false);
  // Unguessable mixed-script name rejects the whole question and is
  // counted with a clear warning code, not silently dropped.
  const badItems = tenItems('جواب');
  badItems[0] = { rank: 1, name: 'الدodo', aliases: [], fact: '' };
  const bad = { id: 'bad1', category: 'gen', lang: 'ar', title: 'سؤال', items: badItems };
  assert.equal(normalizeQuestion(bad), null);
  const bankBad = normalizeBank({ questions: [bad], daily: [] });
  assert.equal(bankBad.questions.length, 0);
  assert.equal(bankBad.warningCounts.mixed_script_answer, 1);
  assert.ok(bankBad.warnings.includes('mixed_script_answer:1'));
  // Legitimate mixed-language answers still load: Latin+Arabic as
  // separate tokens, C++/C#, numbers attached to either script.
  const legit = normalizeQuestion({
    id: 'legit1', category: 'gen', lang: 'ar', title: 'أسئلة مشروعة',
    items: [
      { rank: 1, name: 'محمد Ali', aliases: [], fact: '' },
      { rank: 2, name: 'C++', aliases: [], fact: '' },
      { rank: 3, name: 'C#', aliases: [], fact: '' },
      { rank: 4, name: 'Windows 11', aliases: [], fact: '' },
      { rank: 5, name: 'بغداد 2024', aliases: [], fact: '' },
      { rank: 6, name: 'H2O', aliases: [], fact: '' },
      { rank: 7, name: 'iPhone 15', aliases: [], fact: '' },
      { rank: 8, name: 'البرغر', aliases: [], fact: '' },
      { rank: 9, name: 'Pizza بيتزا', aliases: [], fact: '' },
      { rank: 10, name: '3D', aliases: [], fact: '' },
    ],
    validPool: ['الدodo', 'ملح'],
  });
  assert.ok(legit);
  assert.equal(legit.items.length, 10);
  // Mixed-script validPool entry dropped + warned; clean entry kept.
  assert.deepEqual(legit.validPool, ['ملح']);
  assert.ok(legit.bankWarnings.includes('mixed_script_valid_pool'));
  // Mixed-script alias dropped + warned; question stays playable.
  const aliasItems = tenItems('رد');
  aliasItems[0] = { rank: 1, name: 'الدجاجة', aliases: ['الدodo', 'فرخة'], fact: '' };
  const aliasQ = normalizeQuestion({
    id: 'alias1', category: 'gen', lang: 'ar', title: 'سؤال', items: aliasItems,
  });
  assert.ok(aliasQ);
  assert.deepEqual(aliasQ.items[0].aliases, ['فرخة']);
  assert.ok(aliasQ.bankWarnings.includes('mixed_script_alias'));
});

test('C++/C# spoken forms canonicalize to the symbol form', () => {
  assert.equal(canonical('سي بلس بلس'), canonical('C++'));
  assert.equal(canonical('c plus plus'), canonical('C++'));
  assert.equal(canonical('سي شارب'), canonical('C#'));
  assert.equal(canonical('c sharp'), canonical('C#'));
  assert.equal(canonical('السي بلس بلس'), 'c++');
  assert.equal(canonical('لغة سي بلس بلس'), canonical('لغة C++'));
  // Single-plus / bare forms are different answers, never folded.
  assert.notEqual(canonical('c plus'), canonical('C++'));
  assert.notEqual(canonical('سي'), canonical('C++'));
  assert.notEqual(canonical('C'), canonical('C++'));
  assert.notEqual(canonical('C++'), canonical('C#'));
  // End to end: natural guesses score against C++/C# answers.
  const codeBank = normalizeBank({
    questions: [{
      id: 'code1', category: 'tech', lang: 'ar', title: 'لغات برمجة',
      items: [
        { rank: 1, name: 'C++', aliases: [], fact: '' },
        { rank: 2, name: 'C#', aliases: [], fact: '' },
        ...['بايثون', 'جافا', 'روبي', 'غولانغ', 'رست', 'سويفت', 'كوتلن', 'بيرل']
          .map((name, i) => ({ rank: i + 3, name, aliases: [], fact: '' })),
      ],
      validPool: [],
    }],
    daily: [],
  });
  const cq = codeBank.questions[0];
  assert.ok(cq);
  for (const [guess, rank] of [['سي بلس بلس', 1], ['c plus plus', 1], ['سي شارب', 2], ['c sharp', 2]]) {
    const st = createRoundState({
      roundId: 'd'.repeat(32), mode: 'solo', lang: 'ar', question: cq,
      playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
    });
    const out = applyGuess(st, 'uid:u1', guess, codeBank.universe, NOW);
    assert.equal(out.result, 'correct', guess);
    assert.equal(out.rank, rank, guess);
  }
});

test('exact validPool match is real-but-wrong before fuzzy correct matching', async () => {
  // شاورمه sits at edit distance 1 from الشاورما (canonical شاورما): without
  // a pool entry it fuzzy-scores; as an intended-wrong pool word it
  // must cost an attempt instead.
  const poolBank = normalizeBank({
    questions: [{
      id: 'pool1', category: 'food', lang: 'ar', title: 'أكلات',
      items: q.items.map((it) => ({ ...it })),
      validPool: ['شاورمه'],
    }],
    daily: [],
  });
  const pq = poolBank.questions[0];
  assert.ok(pq);
  // Normalize KEEPS a pool word within close-match distance of an
  // answer (admin allows close confusables): the exact pool match
  // is judged real-but-wrong before fuzzy matching, never
  // fuzzy-correct, and no close-to-answer warning is raised.
  assert.deepEqual(pq.validPool, ['شاورمه']);
  assert.equal(poolBank.warningCounts.valid_pool_close_to_answer, undefined);
  assert.ok(pq.validPoolCanon.includes(canonical('شاورمه')));
  const st = createRoundState({
    roundId: 'e'.repeat(32), mode: 'solo', lang: 'ar', question: pq,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  const out = applyGuess(st, 'uid:u1', 'شاورمه', poolBank.universe, NOW);
  assert.equal(out.result, 'close-wrong');
  assert.equal(out.attemptsLeft, 4);
  assert.equal(st.players['uid:u1'].found.length, 0);
  // Repeat is already_wrong, no second deduction.
  const again = applyGuess(st, 'uid:u1', 'شاورمه', poolBank.universe, NOW);
  assert.equal(again.result, 'already_wrong');
  assert.equal(again.attemptsLeft, 4);
  // Same guess with no pool entry still fuzzy-scores correct.
  const st2 = soloRound();
  assert.equal(applyGuess(st2, 'uid:u1', 'شاورمه', bank.universe, NOW).result, 'correct');
  // Exact answer still beats a legacy pool entry duplicating it.
  const legacyQ = { ...q, validPoolCanon: [canonical('البرغر')] };
  const st3 = createRoundState({
    roundId: 'f'.repeat(32), mode: 'solo', lang: 'ar', question: legacyQ,
    playerKey: 'uid:u1', uid: 'u1', guest: false, now: NOW,
  });
  assert.equal(applyGuess(st3, 'uid:u1', 'البرغر', bank.universe, NOW).result, 'correct');
  // Client parity: js/app.js normalizeQuestion must also KEEP
  // close confusables (no closeToAnswer drop), relying on its
  // exact validPoolCanon real-but-wrong check in the guess path.
  const app = await readFile(new URL('../../js/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /closeToAnswer/);
  assert.match(app, /Close confusables \(Paris\/Parish, فلفل\/فلافل\) are KEPT/);
  assert.match(app, /state\.question\.validPoolCanon\.includes\(norm\)/);
});

test('batchA fixes: bank authoritative-empty, prefix/synonym/mixed/title-leak, suggest category, rules guards', async () => {
  const { canonical: canon, hasMixedScriptToken: mixed } = await import('../src/validation.js');
  // Generic prefix: compounds keep identity, safe forms strip.
  assert.notEqual(canon('mountain lion'), canon('lion'));
  assert.notEqual(canon('sea turtle'), canon('turtle'));
  assert.notEqual(canon('جزيرة العرب'), canon('العرب'));
  assert.notEqual(canon('بحر العرب'), canon('العرب'));
  assert.equal(canon('Mount Everest'), canon('Everest'));
  assert.equal(canon('City of London'), canon('London'));
  assert.equal(canon('مدينة بغداد'), canon('بغداد'));
  assert.equal(canon('نهر النيل'), canon('النيل'));
  // Narrowed synonyms: distinct dishes / قص stay distinct.
  assert.notEqual(canon('باستا'), canon('سباغيتي'));
  assert.notEqual(canon('باستا'), canon('معكرونة'));
  assert.equal(canon('مكرونة'), canon('معكرونة'));
  assert.notEqual(canon('قص'), canon('شاورما'));
  assert.equal(canon('كص'), canon('شاورما'));
  // Foreign-script letters reject like mixed-script tokens.
  assert.equal(mixed('Москва'), true);
  assert.equal(mixed('北京'), true);
  assert.equal(mixed('محمد Ali'), false);
  // Title containing an answer quarantines the question + warns.
  const leakItems = tenItems('جواب');
  assert.equal(normalizeQuestion(
    { id: 'leak1', title: 'شنو جواب1 الصح؟', items: leakItems }), null);
  const leakBank = normalizeBank({ questions: [
    { id: 'leak1', title: 'شنو جواب1 الصح؟', items: leakItems }], daily: [] });
  assert.equal(leakBank.questions.length, 0);
  assert.equal(leakBank.warningCounts.title_answer_leak, 1);
  // Suggestion category existence + proposedCategory carry.
  const { validateSuggestion, suggestionCategoryKnown } = await import('../src/core.js');
  const sugg = validateSuggestion({
    id: 's_abc123_xy123', title: 'hello world', category: 'new_cat',
    proposedCategory: 'قسم جديد\u061C\u206A',
  }, 'uid1', 5);
  assert.equal(sugg.ok, true);
  assert.equal(sugg.value.proposedCategory, 'قسم جديد'); // bidi U+061C/U+206A stripped, field carried
  assert.equal(suggestionCategoryKnown('geo', [{ id: 'geo' }]), true);
  assert.equal(suggestionCategoryKnown('deleted_cat', [{ id: 'geo' }]), false);
  assert.equal(suggestionCategoryKnown('new_cat', [{ id: 'geo' }]), true);
  // Rules: hasChildren on board rows/stats, photo host, proposedCategory.
  const rules = JSON.parse(await readFile(
    new URL('../../database.rules.json', import.meta.url), 'utf8')).rules;
  assert.ok(rules.leaderboardGolden.$uid['.validate']
    .includes("newData.hasChildren(['name','score','at']) &&"));
  assert.ok(rules.leaderboardDaily.$day.$uid['.validate']
    .includes("newData.hasChildren(['name','score','games','at']) &&"));
  assert.ok(rules.leaderboardWeekly.$week.$uid['.validate']
    .includes("newData.hasChildren(['name','score','games','at']) &&"));
  assert.ok(rules.leaderboardChallenge.$window.$uid['.validate']
    .includes("newData.hasChildren(['name','score','found','total','streak','submittedAt']) &&"));
  assert.ok(rules.players.$uid.stats['.validate'].includes(
    "newData.hasChildren(['games','totalScore','totalFound','lastPlayed','dailyStreak','dailyBestStreak','dailyFreezes','lastDailyDate']) &&"));
  assert.ok(rules.players.$uid.photo['.validate'].includes('googleusercontent'));
  assert.ok(!rules.players.$uid.photo['.validate'].includes("beginsWith('https://')"));
  assert.ok(rules.suggestions.$id.proposedCategory['.validate'].includes('length <= 80'));
  // Bank authoritative-empty: deleted bank must not stale-serve.
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app',
    VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
  let mode = 'full';
  const qPayload = { food1: { id: 'food1', category: 'food', lang: 'ar',
    title: 'أشهر 10 أكلات', items: q.items, validPool: q.validPool } };
  const dPayload = { d1: { id: 'd1', category: 'gen', lang: 'ar',
    title: 'يومي', items: tenItems('جواب') } };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('identitytoolkit')) {
      return { ok: true, status: 200, json: async () => ({ idToken: 'tok', expiresIn: '3600' }) };
    }
    if (mode === 'empty') return { ok: true, status: 200, json: async () => null };
    if (u.includes('/daily.json')) return { ok: true, status: 200, json: async () => dPayload };
    if (u.includes('/questions.json')) return { ok: true, status: 200, json: async () => qPayload };
    return { ok: true, status: 200, json: async () => null };
  };
  try {
    bankMod._resetBankCacheForTests();
    const full = await bankMod.loadBank(env, NOW);
    assert.equal(full.questions.length, 1);
    mode = 'empty'; // admin deleted both pools: fetch OK, nodes null
    await assert.rejects(() => bankMod.loadBank(env, NOW + 61_000), /bank_empty/);
    // Negative-cache window also serves nothing stale.
    await assert.rejects(() => bankMod.loadBank(env, NOW + 62_000), /bank_empty/);
    assert.equal(bankMod.getBankHealth().bankSource, 'none');
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('questions audit: fuzzy identity guards (direction/number/model/confusable)', async () => {
  const { matchDistance } = await import('../src/validation.js');
  const no = [
    ['North Korea', 'South Korea'], ['South Korea', 'North Korea'],
    ['North America', 'South America'], ['East Timor', 'West Timor'],
    ['شرق أفريقيا', 'غرب أفريقيا'], ['شمال العراق', 'جنوب العراق'],
    ['Avatar 2', 'Avatar'], ['Avatar', 'Avatar 2'],
    ['Toy Story 4', 'Toy Story 3'], ['John Wick 3', 'John Wick 4'],
    ['المنتقمون 2', 'المنتقمون 3'], ['Demon Slayer Season 2', 'Demon Slayer Season 3'],
    ['PlayStation 4', 'PlayStation 5'], ['FIFA 23', 'FIFA 24'],
    ['iPhone 15', 'iPhone 16'], ['Windows 10', 'Windows 11'],
    ['Xbox Series S', 'Xbox Series X'], ['Dragon Ball Z', 'Dragon Ball'],
    ['photon', 'proton'], ['ethane', 'methane'], ['propene', 'propane'],
    ['فلفل', 'فلافل'], ['شبابة', 'ربابة'], ['lute', 'flute'],
    ['custard', 'mustard'], ['الخليفة', 'الحليفة'], ['الصحافة', 'السخافة'],
    ['Mega Man X', 'Mega Man 10'],
    // Word-merged forms must not slip past the token guards.
    ['NorthKorea', 'South Korea'], ['SouthKorea', 'North Korea'],
    ['EastTimor', 'West Timor'], ['XboxSeriesS', 'Xbox Series X'],
  ];
  for (const [g, a] of no) {
    assert.equal(matchDistance(g, { name: a }), Infinity, `${g} != ${a}`);
    assert.equal(matchDistance(a, { name: g }), Infinity, `${a} != ${g}`);
  }
  // Exact and ordinary typos still score.
  assert.equal(matchDistance('North Korea', { name: 'North Korea' }), 0);
  assert.equal(matchDistance('mincraft', { name: 'Minecraft' }), 1);
  assert.equal(matchDistance('Londn', { name: 'London' }), 1);
  assert.equal(matchDistance('بغدادد', { name: 'بغداد' }), 1);
  assert.equal(matchDistance('Lodz', { name: 'Łódź' }), 0); // ł fold
  // Guarded pairs are not close-answer-pair warnings.
  const { closeAnswerPairCount } = await import('../src/validation.js');
  assert.equal(closeAnswerPairCount(
    [{ name: 'North Korea' }, { name: 'South Korea' }]), 0);
  assert.equal(closeAnswerPairCount(
    [{ name: 'Toy Story 3' }, { name: 'Toy Story 4' }]), 0);
});

test('questions audit: canonical folds + worker/client parity', async () => {
  const valSrc = await readFile(new URL('../../js/validation.js', import.meta.url), 'utf8');
  const clientWin = {};
  new Function('window', valSrc)(clientWin);
  const client = clientWin.SullamValidation;
  const equal = [
    // ال exceptions + definite science forms + hamza seats + compounds
    ['الألمنيوم', 'ألمنيوم'], ['الإلكترون', 'إلكترون'], ['الألكان', 'ألكان'],
    ['مسؤول', 'مسئول'], ['شؤون', 'شئون'], ['رؤوس', 'رءوس'],
    ['عبد الرحمن', 'عبدالرحمن'], ['صلاح الدين', 'صلاحالدين'],
    ['شرم الشيخ', 'شرمالشيخ'], ['عبد الله', 'عبدالله'],
    ['آل سعود', 'سعود'], ['العراق', 'عراق'], ['شيء', 'شي'],
    // numeric punctuation / science notation
    ['١٫٥', '1.5'], ['٥٠٪', '50%'], ['1,000', '1000'], ['١٬٠٠٠', '1000'],
    ['U.S.A.', 'USA'], ['dotnet', '.NET'], ['dot net', '.NET'],
    ['f sharp', 'F#'], ['c sharp', 'C#'], ['سي بلس بلس', 'C++'],
    ['سي شارب', 'C#'], ['c plus plus', 'C++'],
    // generic prefix/suffix + official short forms
    ['مدينة بغداد', 'بغداد'], ['City of London', 'London'],
    ['Republic of Iraq', 'Iraq'], ['جمهورية العراق', 'العراق'],
    ['بريطانيا', 'المملكة المتحدة'], ['مصر', 'جمهورية مصر العربية'],
    ['السعودية', 'المملكة العربية السعودية'], ['USA', 'United States'],
    ['UK', 'United Kingdom'], ['UAE', 'United Arab Emirates'],
    ['Nile River', 'Nile'], ['River Nile', 'Nile'],
    ['New York City', 'New York'], ['جزر المالديف', 'المالديف'],
    ['الجزائر العاصمة', 'الجزائر'], ['عاصمة بغداد', 'بغداد'],
    ['إمارة دبي', 'دبي'], ['Capital of Baghdad', 'Baghdad'],
    // tech/games phrasing + cross-script + roman numerals
    ['لغة بايثون', 'Python'], ['تطبيق واتساب', 'WhatsApp'],
    ['WhatsApp app', 'WhatsApp'], ['ببجي', 'PUBG'], ['فيفا', 'FIFA'],
    ['ماينكرافت', 'Minecraft'], ['Frozen 2', 'Frozen II'],
    ['GTA 5', 'GTA V'], ['Toy Story III', 'Toy Story 3'],
    ['CS2', 'Counter-Strike 2'],
    // plurals both directions + Arabic collective/unit
    ['pears', 'pear'], ['grape', 'grapes'], ['strawberry', 'strawberries'],
    ['lion', 'lions'], ['taco', 'tacos'], ['تفاحة', 'تفاح'],
    ['موزة', 'موز'], ['بيضة', 'بيض'],
    // true synonyms (sport/food/music/animal)
    ['soccer', 'football'], ['ping pong', 'table tennis'],
    ['جولف', 'غولف'], ['رجبي', 'ركبي'], ['بوكس', 'ملاكمة'],
    ['فوتبول', 'كرة القدم'], ['مونديال', 'كأس العالم'],
    ['فيولين', 'كمان'], ['دربكة', 'طبلة'], ['راشي', 'طحينة'],
    ['aubergine', 'eggplant'], ['fiddle', 'violin'],
    ['hamburger', 'burger'], ['french fries', 'fries'],
    ['orca', 'killer whale'], ['puma', 'mountain lion'],
    ['الفهد', 'الشيتا'], ['النمر', 'الببر'], ['بركر', 'البرغر'],
  ];
  for (const [a, b] of equal) {
    assert.equal(canonical(a), canonical(b), `worker ${a} == ${b}`);
    assert.equal(client.canonical(a), client.canonical(b), `client ${a} == ${b}`);
    assert.equal(canonical(a), client.canonical(a), `parity ${a}`);
  }
  const notEqual = [
    ['ألمانيا', 'مانيا'], ['ألبانيا', 'بانيا'], ['إلياس', 'ياس'],
    ['ألفريد', 'فريد'], ['ألغاز', 'غاز'], ['ألعاب', 'عاب'],
    ['Republic of China', 'China'], ['Gulf of Mexico', 'Mexico'],
    ['State of New York', 'New York'], ['City of God', 'God'],
    ['مدينة الجزائر', 'الجزائر'], ['جزر القمر', 'القمر'],
    ['Kansas City', 'Kansas'], ['لعبة الحبار', 'الحبار'],
    ['mountain lion', 'lion'], ['sea turtle', 'turtle'],
    ['بحر العرب', 'العرب'], ['جبل طارق', 'طارق'],
    ['محافظة بغداد', 'بغداد'], ['Lake Chad', 'Chad'],
    ['1.5', '15'], ['3.14', '314'], ['-5', '5'], ['10^3', '103'],
    ['µm', 'm'], ['net', '.NET'], ['C', 'C++'], ['C++', 'C#'],
    ['سباغيتي', 'باستا'], ['معكرونة', 'باستا'], ['قص', 'شاورما'],
    ['glass', 'glas'], ['Paris', 'Pari'], ['سؤال', 'سال'],
  ];
  for (const [a, b] of notEqual) {
    assert.notEqual(canonical(a), canonical(b), `worker ${a} != ${b}`);
    assert.notEqual(client.canonical(a), client.canonical(b), `client ${a} != ${b}`);
    assert.equal(canonical(a), client.canonical(a), `parity ${a}`);
  }
  // Client answer-leak window parity: 5+-word titles leak.
  assert.equal(client.canonicalLeaks(
    'x one two three four five y', 'one two three four five'), true);
  assert.equal(client.hasMixedScriptToken('موسكو Москва'), true);
  assert.equal(client.matchDistance('North Korea', { name: 'South Korea' }), Infinity);
  assert.equal(client.matchDistance('NorthKorea', { name: 'South Korea' }), Infinity);
});

test('questions audit: check-question-bank lint flags seed duplicates', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = new URL('../../scripts/check-question-bank.mjs',
    import.meta.url).pathname;
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(run.status, 1); // den1/den2 duplicate en1/en3 titles
  assert.match(run.stdout, /den1: duplicate title/);
  assert.match(run.stdout, /den2: duplicate title/);
  assert.match(run.stdout, /no ar solo question in category "sport"/);
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
});

test('batchA2 hint: generic prefixes canonical strips are not the hint', () => {
  // Bare Mount/مدينة/نهر-type, GENERIC_OF+of, leading the —
  // repeatedly, remainder >= 2, then the ال strip (نهر النيل -> ن).
  assert.equal(hintFirstLetter('Mount Everest'), 'E');
  assert.equal(hintFirstLetter('مدينة بغداد'), 'ب');
  assert.equal(hintFirstLetter('نهر النيل'), 'ن');
  assert.equal(hintFirstLetter('City of London'), 'L');
  assert.equal(hintFirstLetter('Capital of France'), 'F');
  assert.equal(hintFirstLetter('The Beatles'), 'B');
  assert.equal(hintFirstLetter('The City of London'), 'L');
  assert.equal(hintFirstLetter('the the Beatles'), 'B');
  assert.equal(hintFirstLetter('مدينة مدينة بغداد'), 'ب');
  assert.equal(hintFirstLetter('Mount Mount Everest'), 'E');
  assert.equal(hintFirstLetter('عاصمة بغداد'), 'ب');
  assert.equal(hintFirstLetter('تطبيق واتساب'), 'و');
  assert.equal(hintFirstLetter('المدينة بغداد'), 'ب');
  assert.equal(hintFirstLetter('Mount النيل'), 'ن');
  // Remainder >= 2 (canonical parity): 2-char remainder strips,
  // 1-char remainder and a bare prefix stay themselves.
  assert.equal(hintFirstLetter('Mount Io'), 'I');
  assert.equal(hintFirstLetter('Mount I'), 'M');
  assert.equal(hintFirstLetter('مدينة قم'), 'ق');
  assert.equal(hintFirstLetter('مدينة ق'), 'م');
  assert.equal(hintFirstLetter('مدينة'), 'م');
  assert.equal(hintFirstLetter('City of Io'), 'I');
  assert.equal(hintFirstLetter('City of I'), 'C');
  // canonical() no-strip joined forms and non-bare generics stay.
  assert.equal(hintFirstLetter('City of God'), 'C');
  assert.equal(hintFirstLetter('مدينة الجزائر'), 'م');
  assert.equal(hintFirstLetter('جزر القمر'), 'ج');
  assert.equal(hintFirstLetter('Mountain Lion'), 'M');
  assert.equal(hintFirstLetter('River Phoenix'), 'R'); // no-strip joined
  assert.equal(hintFirstLetter('River Nile'), 'N'); // bare river strips
  assert.equal(hintFirstLetter('جزيرة العرب'), 'ج');
  // الله exemption survives a stripped generic prefix.
  assert.equal(hintFirstLetter('نهر الله'), 'ا');
  assert.equal(hintFirstLetter('الله'), 'ا');
});

test('batchA2 bank: single-flight followers stale-serve like the leader', async () => {
  const bankMod = await import('../src/bank.js');
  const realFetch = globalThis.fetch;
  const env = { FIREBASE_DB_URL: 'https://sullam-test-default-rtdb.europe-west1.firebasedatabase.app',
    VERIFIER_EMAIL: 'v@example.invalid', VERIFIER_PASSWORD: 'x', FIREBASE_API_KEY: 'k' };
  const qPayload = { q1: { id: 'q1', title: 'سؤال', lang: 'ar', category: 'gen', items: tenItems('جواب') } };
  const dPayload = { d1: { id: 'd1', title: 'يومي', lang: 'ar', category: 'gen', items: tenItems('رد') } };
  // Records present but all invalid (9 items): pools empty without
  // authoritative-empty, so loadBankOnce throws and stale-if-error
  // is the only thing between callers and bank_empty.
  const badPayload = { bad: { id: 'bad', title: 'خربان', lang: 'ar', category: 'gen',
    items: tenItems('جواب').slice(0, 9) } };
  let mode = 'full';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('identitytoolkit')) {
      return { ok: true, status: 200, json: async () => ({ idToken: 'tok', expiresIn: '3600' }) };
    }
    await new Promise((r) => setTimeout(r, 20)); // followers join mid-flight
    if (mode === 'invalid' && (u.includes('/questions.json') || u.includes('/daily.json'))) {
      return { ok: true, status: 200, json: async () => badPayload };
    }
    if (u.includes('/daily.json')) return { ok: true, status: 200, json: async () => dPayload };
    if (u.includes('/questions.json')) return { ok: true, status: 200, json: async () => qPayload };
    return { ok: true, status: 200, json: async () => null };
  };
  try {
    bankMod._resetBankCacheForTests();
    const full = await bankMod.loadBank(env, NOW);
    assert.equal(full.questions.length, 1);
    mode = 'invalid';
    const [b1, b2, b3] = await Promise.all([
      bankMod.loadBank(env, NOW + 61_000),
      bankMod.loadBank(env, NOW + 61_000),
      bankMod.loadBank(env, NOW + 61_000),
    ]);
    // Leader AND followers get the stale bank, none rejects.
    assert.equal(b1, full); assert.equal(b2, full); assert.equal(b3, full);
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
  }
});

test('batchA2 daily: unfinished round kept windowEnd+7d, finished claim never re-inits', async () => {
  const { RoundDO } = await import('../src/index.js');
  const map = new Map();
  let alarmAt = null;
  const storage = {
    get: async (k) => map.get(k),
    put: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
    getAlarm: async () => alarmAt,
    setAlarm: async (t) => { alarmAt = t; },
    deleteAll: async () => { map.clear(); },
  };
  const win = baghdadDailyWindow(Date.now());
  const doObj = new RoundDO({ storage, blockConcurrencyWhile: (fn) => fn() }, {});
  const res = await doObj.init({
    roundId: 'a'.repeat(32), mode: 'daily', lang: 'ar', questionId: 'd1',
    playerKey: 'uid:u1', uid: 'u1', guest: false,
    dailyWindowId: win.id, dailyWindowExpiresAt: win.expiresAt,
  }, Date.now(), bank, false);
  assert.equal(res.status, 200);
  const view = await res.json();
  // Play still closes at the window end; storage lives 7d past it
  // so the recovery scan can surface the unfinished Daily.
  assert.equal(view.expiresAt, win.expiresAt);
  assert.equal(alarmAt, win.expiresAt + 7 * 24 * 3600 * 1000);
  // Finished claim + missing round: already_played, no claimedRoundId
  // fall-through to a fresh init (source order in the scan loop).
  const idx = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const guardAt = idx.indexOf('if (peek.body.finished) {');
  assert.ok(guardAt > 0, 'finished-claim guard present');
  assert.ok(guardAt < idx.indexOf('claimedRoundId = peek.body.roundId'),
    'finished guard runs before claimedRoundId assignment');
  assert.match(idx.slice(guardAt, guardAt + 200), /alreadyPlayed = true/);
});

test('batchA2 speedClaim: takeover only on definitive prev verdict', async () => {
  const { RoundDO } = await import('../src/index.js');
  const mk = (prevStatus, prevBody) => {
    const map = new Map([['speedActive',
      { roundId: 'b'.repeat(32), expiresAt: Date.now() - 1000 }]]); // claim expired
    const storage = {
      get: async (k) => map.get(k),
      put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAll: async () => { map.clear(); },
    };
    const env = { ROUNDS: {
      idFromName: (n) => n,
      get: () => ({ fetch: async () => Response.json(prevBody, { status: prevStatus }) }),
    } };
    return { doObj: new RoundDO({ storage, blockConcurrencyWhile: (fn) => fn() }, env), map };
  };
  const claim = (doObj, extra = {}) => doObj.speedClaim({
    roundId: 'c'.repeat(32), expiresAt: Date.now() + 60_000,
    playerKey: 'uid:u1', ...extra,
  }, Date.now()).then(async (r) => ({ status: r.status, body: await r.json() }));
  // 5xx prev view: retryable speed_active, existing claim untouched.
  for (const status of [500, 503]) {
    const { doObj, map } = mk(status, { error: 'internal' });
    const out = await claim(doObj);
    assert.equal(out.body.ok, false, `status ${status}`);
    assert.equal(out.body.error, 'speed_active');
    assert.equal(out.body.retryable, true);
    assert.equal(map.get('speedActive').roundId, 'b'.repeat(32));
  }
  // No playerKey to verify with: fail closed too.
  {
    const { doObj, map } = mk(404, { error: 'round_not_found' });
    const out = await claim(doObj, { playerKey: '' });
    assert.equal(out.body.ok, false);
    assert.equal(out.body.retryable, true);
    assert.equal(map.get('speedActive').roundId, 'b'.repeat(32));
  }
  // Definitive verdicts take over: missing, finished, ancient.
  for (const [status, body] of [
    [404, { error: 'round_not_found' }],
    [200, { finished: true, expiresAt: Date.now() - 1000 }],
    [200, { finished: false, expiresAt: Date.now() - 61 * 60_000 }],
  ]) {
    const { doObj, map } = mk(status, body);
    const out = await claim(doObj);
    assert.equal(out.body.ok, true, `status ${status} ${JSON.stringify(body)}`);
    assert.equal(map.get('speedActive').roundId, 'c'.repeat(32));
  }
  // Unfinished inside its finish window: resume prev, no takeover.
  {
    const { doObj, map } = mk(200,
      { finished: false, expiresAt: Date.now() - 30 * 60_000 });
    const out = await claim(doObj);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.resumedPrev, true);
    assert.equal(map.get('speedActive').roundId, 'b'.repeat(32));
  }
});

test('batchA2 rules: allow-listed usernames pass, xp delta capped, README numbers', async () => {
  const rules = JSON.parse(await readFile(
    new URL('../../database.rules.json', import.meta.url), 'utf8')).rules;
  const validates = [
    rules.players.$uid.usernameKey['.validate'],
    rules.usernames.$key['.validate'],
  ];
  // Simulate each validate's allow || (!contains && !stem && !mod)
  // structure from the regexes actually in the rules file.
  const simulate = (validate, name) => {
    const patterns = [...validate.matchAll(/\.matches\(\/(.+?)\/\)/g)]
      .map((m) => m[1]);
    const allow = patterns.find((p) => p.includes('sexton'));
    const contains = patterns.find((p) => p.includes('administrator'));
    const stem = patterns.find((p) => p.startsWith('^(ass|'));
    const mod = patterns.find((p) => p.includes('^(mod|'));
    assert.ok(allow && contains && stem, 'rule regexes extracted');
    return new RegExp(allow).test(name)
      || (!new RegExp(contains).test(name) && !new RegExp(stem).test(name)
        && !(mod && new RegExp(mod).test(name)));
  };
  for (const name of ['scunthorpe', 'scunthorpe1', 'scunthorpe123',
    'snigger', 'snigger1', 'snigger123', 'cocktail', 'cocktail1234',
    'assess', 'assess1234', 'asset', 'asset1234']) {
    assert.equal(isOffensiveName(name), false, `core allows ${name}`);
    for (const v of validates) {
      assert.equal(simulate(v, name), true, `rules allow ${name}`);
    }
  }
  for (const name of ['admin', 'cunt123', 'cock123', 'ass123',
    'nigger123', 'fuck1']) {
    for (const v of validates) {
      assert.equal(simulate(v, name), false, `rules block ${name}`);
    }
  }
  // stats.xp: monotonic + delta cap like totalScore/totalFound.
  const xp = rules.players.$uid.stats.xp['.validate'];
  assert.ok(xp.includes('newData.val() >= (data.exists() ? data.val() : 0)'));
  assert.ok(xp.includes('newData.val() <= (data.exists() ? data.val() : 0) + 6000'));
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('60 `__ADMIN_UID__`'));
  assert.ok(readme.includes('0..511') && readme.includes('cap 512'));
});

test('v161 plural -ie and hint AL exceptions', () => {
  for (const [guess, name] of [['movies','movie'],['cookies','cookie'],
    ['zombies','zombie'],['selfies','selfie'],['strawberries','strawberry'],
    ['movie','movies']]) {
    assert.equal(matchDistance(guess, { name, aliases: [] }), 0, `${guess}=${name}`);
  }
  assert.equal(hintFirstLetter('المانيا'), 'ا');
  assert.equal(hintFirstLetter('مدينة المانيا'), 'ا');
  assert.equal(hintFirstLetter('ال مدينة بغداد'), 'ب');
});

// --- v173 worker/security batch: authoritative identity limits,
// IPv6 /64 keys, username quota-before-reads + ban race, solo
// abandon cap/server seen, Daily XP cap ---

test('v173 XP cap: mode+found bound at mint, plan and stats', () => {
  assert.deepEqual([0, 1, 2, 3, 5, 10].map((f) => xpCapFor('solo', f)),
    [0, 30, 50, 90, 170, 330]);
  assert.equal(xpCapFor('daily', 10, true), 530); // 330 guess + 100 found + 100 perfect
  assert.equal(xpCapFor('daily', 9, false), 390);
  assert.equal(xpCapFor('daily', 1, false), 40);
  assert.equal(xpCapFor('speed', 60), 5400);
  assert.equal(xpCapFor('speed', 1), 90);
  // Perfect Daily records at most 530 however inflated the token.
  assert.equal(recordPlan({ mode: 'daily', score: 130, found: 10, total: 10,
    xpEarned: 99999, dailyWindowId: '2026-12-27-1' }, true).xpEarned, 530);
  const dailyStats = nextStats({ xp: 1000 }, { mode: 'daily', score: 130,
    found: 10, day: '2026-12-27', now: 1, perfect: true,
    xpEarned: 99999, xpClaimed: 99999 });
  assert.equal(dailyStats.xp, 1530); // stored + capped earned; claim ceiling follows
  // Mint-time clamp: inflated round state cannot sign above cap.
  const daily = createRoundState({ roundId: 'd'.repeat(32), mode: 'daily',
    lang: 'ar', question: q, playerKey: 'uid:u1', uid: 'u1', guest: false,
    dailyWindowId: '2026-12-27-1', now: NOW });
  daily.players['uid:u1'].found = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  daily.xpEarned = 99999;
  assert.equal(resultPayload(daily, 'uid:u1', NOW).xpEarned, 530);
  const solo = soloRound();
  solo.players['uid:u1'].found = [0];
  solo.xpEarned = 99999;
  assert.equal(resultPayload(solo, 'uid:u1', NOW).xpEarned, 30);
  // Accumulation clamp in applyGuess.
  const st = soloRound();
  st.xpEarned = 99999;
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  assert.equal(st.xpEarned, 30);
});

test('v173 normalizeIpKey: IPv6 /64, mapped v4, passthrough', async () => {
  const { normalizeIpKey } = await import('../src/index.js');
  assert.equal(normalizeIpKey('203.0.113.7'), '203.0.113.7');
  assert.equal(normalizeIpKey('unknown'), 'unknown');
  assert.equal(normalizeIpKey(''), 'unknown');
  // Rotating the interface identifier stays in one bucket.
  assert.equal(normalizeIpKey('2001:db8:85a3:1:aaaa:bbbb:cccc:dddd'),
    normalizeIpKey('2001:db8:85a3:1:1111:2222:3333:4444'));
  assert.equal(normalizeIpKey('2001:0db8:85a3:0001::1'), '2001:db8:85a3:1::/64');
  assert.notEqual(normalizeIpKey('2001:db8:85a3:2::1'),
    normalizeIpKey('2001:db8:85a3:1::1'));
  assert.equal(normalizeIpKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(normalizeIpKey('::1'), '0:0:0:0::/64');
  assert.equal(normalizeIpKey('::ffff:203.0.113.7'), '203.0.113.7');
});

test('v173 solo abandon decision + server seen merge', () => {
  const now = NOW;
  const full = Array.from({ length: SOLO_ABANDON_CAP },
    (_, i) => now - (SOLO_ABANDON_CAP - i) * 60_000);
  const capped = soloAbandonDecision(full, now);
  assert.equal(capped.ok, false);
  assert.ok(capped.retryAfterMs > 0 && capped.retryAfterMs <= 3600_000);
  // Abandons older than the rolling hour no longer count.
  assert.equal(soloAbandonDecision(
    full.map((t) => t - 3600_000), now).ok, true);
  assert.equal(soloAbandonDecision(full.slice(1), now).ok, true);
  // Server seen rides last (newest), deduped, capped at 100.
  assert.deepEqual(mergeExcludeIds(['a', 'b', 'c'], ['b', 'd']),
    ['a', 'c', 'b', 'd']);
  assert.deepEqual(mergeExcludeIds(null, ['x']), ['x']);
  assert.equal(mergeExcludeIds(
    Array.from({ length: 80 }, (_, i) => `c${i}`),
    Array.from({ length: 80 }, (_, i) => `s${i}`)).length, 100);
});

test('v173 soloClaim DO: abandon counting, cap resume, fail-closed prev', async () => {
  const { RoundDO } = await import('../src/index.js');
  const now = Date.now();
  const mk = (seed, prevStatus, prevBody) => {
    const map = new Map([['soloActive', seed]]);
    let alarmAt = null;
    const storage = {
      get: async (k) => map.get(k),
      put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
      getAlarm: async () => alarmAt,
      setAlarm: async (t) => { alarmAt = t; },
      deleteAll: async () => { map.clear(); },
    };
    const env = { ROUNDS: {
      idFromName: (n) => n,
      get: () => ({ fetch: async () => Response.json(prevBody, { status: prevStatus }) }),
    } };
    return { doObj: new RoundDO(
      { storage, blockConcurrencyWhile: (fn) => fn() }, env), map };
  };
  const livePrev = { finished: false, done: false, expiresAt: now + 3600_000 };
  const claim = (doObj, roundId) => doObj.soloClaim(
    { roundId, playerKey: 'uid:u1' }, now)
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  // Live unfinished prev: abandon counted, seen returned, slot moves.
  {
    const { doObj, map } = mk(
      { roundId: 'a'.repeat(32), abandons: [], seen: ['q1', 'q2'] },
      200, livePrev);
    const out = await claim(doObj, 'b'.repeat(32));
    assert.equal(out.body.ok, true);
    assert.equal(out.body.abandons, 1);
    assert.deepEqual(out.body.seen, ['q1', 'q2']);
    assert.equal(map.get('soloActive').roundId, 'b'.repeat(32));
    // Note appends served id (deduped); clear only releases own slot.
    await doObj.soloNote({ roundId: 'b'.repeat(32), questionId: 'q3' }, now);
    await doObj.soloNote({ roundId: 'b'.repeat(32), questionId: 'q3' }, now);
    assert.deepEqual(map.get('soloActive').seen, ['q1', 'q2', 'q3']);
    await doObj.soloClear({ roundId: 'c'.repeat(32) }, now);
    assert.equal(map.get('soloActive').roundId, 'b'.repeat(32));
    await doObj.soloClear({ roundId: 'b'.repeat(32) }, now);
    assert.equal(map.get('soloActive').roundId, '');
    assert.deepEqual(map.get('soloActive').seen, ['q1', 'q2', 'q3']);
  }
  // At cap with a live prev: refused, active round untouched (resume it).
  {
    const abandons = Array.from({ length: SOLO_ABANDON_CAP },
      (_, i) => now - (i + 1) * 60_000);
    const { doObj, map } = mk(
      { roundId: 'a'.repeat(32), abandons, seen: [] }, 200, livePrev);
    const out = await claim(doObj, 'b'.repeat(32));
    assert.equal(out.body.ok, false);
    assert.equal(out.body.error, 'solo_abandon_cap');
    assert.equal(out.body.roundId, 'a'.repeat(32));
    assert.ok(out.body.retryAfterMs > 0);
    assert.equal(map.get('soloActive').roundId, 'a'.repeat(32));
    assert.equal(map.get('soloActive').abandons.length, SOLO_ABANDON_CAP);
  }
  // Finished / played-out / gone prev: no abandon counted.
  for (const [status, body] of [
    [200, { finished: true, done: true, expiresAt: now + 3600_000 }],
    [200, { finished: false, done: true, expiresAt: now + 3600_000 }],
    [404, { error: 'round_not_found' }],
  ]) {
    const { doObj, map } = mk(
      { roundId: 'a'.repeat(32), abandons: [], seen: [], claimedAt: now - 180000 }, status, body);
    const out = await claim(doObj, 'b'.repeat(32));
    assert.equal(out.body.ok, true, `status ${status}`);
    assert.equal(out.body.abandons, 0);
    assert.equal(map.get('soloActive').roundId, 'b'.repeat(32));
  }
  // Unreadable prev: fail closed retryable, nothing counted/moved.
  {
    const { doObj, map } = mk(
      { roundId: 'a'.repeat(32), abandons: [], seen: [] },
      503, { error: 'do_unavailable' });
    const out = await claim(doObj, 'b'.repeat(32));
    assert.equal(out.body.ok, false);
    assert.equal(out.body.error, 'solo_active');
    assert.equal(out.body.retryable, true);
    assert.equal(map.get('soloActive').roundId, 'a'.repeat(32));
  }
});

test('v173 integration: username/suggest quota+ban race, authoritative start limit', async () => {
  const idx = await import('../src/index.js');
  const bankMod = await import('../src/bank.js');
  const authMod = await import('../src/auth.js');
  const worker = idx.default;
  const realFetch = globalThis.fetch;
  // RS256 keypair + JWT minter for authenticate().
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  jwk.kid = 'v173-test';
  const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
  const jwtFor = async (uid) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const head = b64(JSON.stringify({ alg: 'RS256', kid: 'v173-test', typ: 'JWT' }));
    const body = b64(JSON.stringify({
      aud: 'sullam-c9522', iss: 'https://securetoken.google.com/sullam-c9522',
      sub: uid, iat: nowSec, exp: nowSec + 3600,
      email: `${uid}@example.com`, email_verified: true,
      firebase: { sign_in_provider: 'password' },
    }));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5',
      pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64(new Uint8Array(sig))}`;
  };
  // In-memory RTDB + read counting + ban-flip hooks.
  const db = new Map([
    ['questions', { gen1: { id: 'gen1', category: 'gen', lang: 'ar',
      title: 'سؤال عام', items: tenItems('جواب') } }],
    ['daily', { d1: { id: 'd1', category: 'gen', lang: 'ar',
      title: 'يومي', items: tenItems('رد') } }],
    ['categories', { gen: { name: 'General' } }],
  ]);
  const reads = [];
  const hooks = new Map(); // path -> fn run after the read answers
  let currentUid = '';
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'www.googleapis.com') {
      return Response.json({ keys: [jwk] });
    }
    if (u.hostname === 'identitytoolkit.googleapis.com') {
      if (u.pathname.includes('signInWithPassword')) {
        return Response.json({ idToken: 'verifier-token', expiresIn: '3600' });
      }
      return Response.json({ users: [{ localId: currentUid, disabled: false, emailVerified: true, validSince: '0' }] });
    }
    const path = decodeURIComponent(u.pathname).replace(/^\//, '')
      .replace(/\.json$/, '');
    if ((opts.method || 'GET') === 'PUT') {
      db.set(path, JSON.parse(opts.body));
      return Response.json(db.get(path));
    }
    reads.push(path);
    const value = u.searchParams.has('orderBy') ? {} : (db.get(path) ?? null);
    const hook = hooks.get(path);
    if (hook) { hooks.delete(path); hook(); }
    return Response.json(value, { headers: { ETag: '"v1"' } });
  };
  // Fake DO namespace: one RoundDO per name, shared env.
  const doStores = new Map();
  const env = {
    FIREBASE_DB_URL: 'https://sullam-test.europe-west1.firebasedatabase.app',
    FIREBASE_API_KEY: 'test-api-key',
    VERIFIER_EMAIL: 'verifier@example.com',
    VERIFIER_PASSWORD: 'test-password',
    RESULT_SIGNING_SECRET: 'v173-test-signing-secret-0123456789abcdef',
  };
  env.ROUNDS = {
    idFromName: (n) => n,
    get: (name) => ({
      fetch: (url, opts) => {
        if (!doStores.has(name)) doStores.set(name, new Map());
        const map = doStores.get(name);
        let alarmAt = null;
        const storage = {
          get: async (k) => map.get(k),
          put: async (k, v) => { map.set(k, v); },
          delete: async (k) => { map.delete(k); },
          getAlarm: async () => alarmAt,
          setAlarm: async (t) => { alarmAt = t; },
          deleteAll: async () => { map.clear(); },
        };
        const doObj = new idx.RoundDO(
          { storage, blockConcurrencyWhile: (fn) => fn() }, env);
        return doObj.fetch(new Request(url, opts));
      },
    }),
  };
  const call = async (path, uid, body) => {
    currentUid = uid;
    const res = await worker.fetch(new Request(`https://worker.invalid${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://sullam.xyz',
        Authorization: `Bearer ${await jwtFor(uid)}`,
        'CF-Connecting-IP': '203.0.113.9',
      },
      body: JSON.stringify(body),
    }), env);
    return { status: res.status, body: await res.json() };
  };
  const readsOf = (prefix) => reads.filter((p) => p.startsWith(prefix)).length;
  try {
    bankMod._resetBankCacheForTests();
    authMod._resetJwksCacheForTests();
    idx._rateBucketsForTests.clear();
    idx._idRateBucketsForTests.clear();
    idx._banCacheForTests.clear();

    // A. Already-own claim is cheap: canonical + index read only,
    // no variant/owned-scan reads, repeatable without quota.
    db.set('usernames/ownname', 'uidA');
    db.set('usernameOwner/uidA', { ownname: true });
    reads.length = 0;
    for (let i = 0; i < 2; i++) {
      const out = await call('/api/username/claim', 'uidA', { key: 'ownname' });
      assert.equal(out.status, 200);
      assert.equal(out.body.already, true);
    }
    assert.equal(readsOf('usernames/'), 2);
    assert.equal(readsOf('usernameOwner/'), 2);
    assert.equal(readsOf('players/uidA/usernameKey'), 0);

    // B. Quota exhausted: variant reads never happen.
    doStores.set('rate:username:uid:uidB', new Map([['rateHits',
      Array.from({ length: 20 }, (_, i) => Date.now() - i * 1000)]]));
    reads.length = 0;
    const capped = await call('/api/username/claim', 'uidB', { key: 'علي' });
    assert.equal(capped.status, 429);
    assert.equal(capped.body.error, 'rate_limited');
    assert.deepEqual(reads.filter((p) => p.startsWith('usernames/')),
      ['usernames/علي']); // canonical only; zero variant reads

    // C. Ban lands after authenticate, before the claim write:
    // fresh recheck blocks it, nothing written, quota refunded.
    hooks.set('usernames/newname1', () => db.set('bannedUids/uidC', true));
    const bannedClaim = await call('/api/username/claim', 'uidC',
      { key: 'newname1' });
    assert.equal(bannedClaim.status, 403);
    assert.equal(bannedClaim.body.error, 'banned');
    assert.equal(db.has('usernames/newname1'), false);
    assert.deepEqual(
      doStores.get('rate:username:uid:uidC').get('rateHits'), []);

    // D. Same ban race on suggest.
    hooks.set('suggestions/s_abc123_xyz99',
      () => db.set('bannedUids/uidD', true));
    const bannedSuggest = await call('/api/suggest', 'uidD', {
      id: 's_abc123_xyz99', title: 'أشهر عشرة أشياء', category: 'gen',
    });
    assert.equal(bannedSuggest.status, 403);
    assert.equal(bannedSuggest.body.error, 'banned');
    assert.equal(db.has('suggestions/s_abc123_xyz99'), false);
    assert.deepEqual(
      doStores.get('rate:suggest:uid:uidD').get('rateHits'), []);

    // E. Happy paths still land (reorder did not break claims).
    const claimed = await call('/api/username/claim', 'uidF',
      { key: 'freshname' });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.claimed, true);
    assert.equal(db.get('usernames/freshname'), 'uidF');
    assert.deepEqual(db.get('usernameOwner/uidF'), { freshname: true });
    const suggested = await call('/api/suggest', 'uidE', {
      id: 's_def456_abc12', title: 'أشهر عشرة أشياء', category: 'gen',
    });
    assert.equal(suggested.status, 200);
    assert.equal(suggested.body.created, true);

    // F. Authoritative start limit: 10 solo starts/min/uid in the
    // DO, 11th is 429 (solo abandon cap is 15/h, not yet hit).
    idx._rateBucketsForTests.clear();
    for (let i = 0; i < 10; i++) {
      const out = await call('/api/round/start', 'uidG',
        { mode: 'solo', lang: 'ar', category: 'gen', excludeIds: [] });
      assert.equal(out.status, 200, `start ${i}: ${JSON.stringify(out.body)}`);
      assert.ok(out.body.roundId);
    }
    const eleventh = await call('/api/round/start', 'uidG',
      { mode: 'solo', lang: 'ar', category: 'gen', excludeIds: [] });
    assert.equal(eleventh.status, 429);
    assert.equal(eleventh.body.error, 'rate_limited');
    // Server seen memory recorded the served question.
    const soloRec = doStores.get('solo-active:uid:uidG').get('soloActive');
    assert.deepEqual(soloRec.seen, ['gen1']);
    assert.equal(soloRec.abandons.length, 9);
  } finally {
    globalThis.fetch = realFetch;
    bankMod._resetBankCacheForTests();
    authMod._resetJwksCacheForTests();
    idx._rateBucketsForTests.clear();
    idx._idRateBucketsForTests.clear();
    idx._banCacheForTests.clear();
  }
});

test('v175 10-agent audit: period cap stamp, challenge streak as-of, days prune, Golden dead finish', () => {
  // Row already at cap never counts again, finish stamp or not.
  const capped = nextPeriodRow({ name: 'a', score: 5000, games: 40, at: 5 },
    { name: 'a', score: 130, now: 9, cap: 40, countedOverride: true });
  assert.equal(capped.games, 40);
  assert.equal(capped.score, 5000);
  // Late-recorded Monday Daily boards Monday's streak (1), not the
  // end-of-timeline streak after Tuesday (2).
  const prev = { games: 5, totalScore: 100, totalFound: 10, lastPlayed: 1,
    dailyStreak: 1, dailyBestStreak: 1, dailyFreezes: 1,
    lastDailyDate: '2026-12-29', dailyRecentDates: ['2026-12-29'] };
  const late = nextStats(prev, { mode: 'daily', score: 50, found: 5,
    day: '2026-12-28', now: Date.UTC(2026, 11, 30, 12) });
  assert.equal(late.streak, 2);
  assert.equal(late.challengeStreak, 1);
  // Pruned target day keeps its stored score (monotonic rules).
  const days = {};
  for (let i = 0; i < 65; i++) {
    days[new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10)] = { games: 1, score: 10 };
  }
  days['2026-12-28'] = { games: 2, score: 100 };
  const pruned = nextStats({ games: 5, totalScore: 100, totalFound: 10, lastPlayed: 1, days },
    { mode: 'solo', score: 50, found: 5, day: '2026-12-28', now: Date.UTC(2026, 11, 30, 12) });
  assert.deepEqual(pruned.value.days['2026-12-28'], { games: 3, score: 150 });
  assert.ok(Object.keys(pruned.value.days).length <= 60);
  // Golden dead question (skip budget spent, attempts gone, zero
  // found) is finishable early; with attempts left it is not.
  const golden = createRoundState({ roundId: 'j'.repeat(32), mode: 'speed', lang: 'ar',
    question: bank.questions[0], playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  golden.skipsUsed = 5;
  golden.players['uid:a'].attempts = 0;
  assert.equal(speedFinishAllowed(golden, 'uid:a', NOW + 5_000), true);
  golden.players['uid:a'].attempts = 3;
  assert.equal(speedFinishAllowed(golden, 'uid:a', NOW + 5_000), false);
});

test('v182 visit-source counter: tag validation + DO counts', async () => {
  const { validateVisitSrc, RoundDO } = await import('../src/index.js');
  assert.equal(validateVisitSrc('ipc'), 'ipc');
  assert.equal(validateVisitSrc('Gamers-Iraq'), 'gamers-iraq');
  assert.equal(validateVisitSrc('xbox_ar'), 'xbox_ar');
  assert.equal(validateVisitSrc(''), '');
  assert.equal(validateVisitSrc('-ipc'), '');
  assert.equal(validateVisitSrc('a b'), '');
  assert.equal(validateVisitSrc('a'.repeat(33)), '');
  assert.equal(validateVisitSrc('<script>'), '');
  const store = new Map();
  const state = { storage: {
    get: async (k) => store.get(k),
    put: async (k, v) => { store.set(k, v); },
    getAlarm: async () => null,
    setAlarm: async () => { throw new Error('visit counter must never set an alarm'); },
  } };
  const counter = new RoundDO(state, {});
  const hit = (src, day) => counter.visitHit({ src, day }, NOW);
  assert.equal((await hit('ipc', '2027-01-02')).status, 200);
  assert.equal((await hit('ipc', '2027-01-02')).status, 200);
  assert.equal((await hit('xbox-ar', '2027-01-03')).status, 200);
  assert.equal((await hit('bad tag!', '2027-01-02')).status, 400);
  const counts = await (await counter.visitCounts()).json();
  assert.deepEqual(counts.total, { ipc: 2, 'xbox-ar': 1 });
  assert.deepEqual(counts.days['2027-01-02'], { ipc: 2 });
  assert.deepEqual(counts.days['2027-01-03'], { 'xbox-ar': 1 });
});

test('v183 admin visit-sources tab reads verifier counts with admin token', async () => {
  const page = await readFile(new URL('../../management-ayad-7x9k.html', import.meta.url), 'utf8');
  const admin = await readFile(new URL('../../js/admin.js', import.meta.url), 'utf8');
  assert.match(page, /id="tabbtn-visits"[^>]*data-tab="visits"/);
  assert.match(page, /id="tab-visits" role="tabpanel"/);
  assert.match(page, /مصادر الزيارات/);
  assert.match(page, /id="btn-refresh-visits"/);
  assert.match(page, /verifier-config\.js\?v=183/);
  assert.match(admin, /'players', 'visits', 'tools'/);
  assert.match(admin, /async function loadVisitCounts\(\)/);
  assert.match(admin, /\/api\/visit\/counts/);
  assert.match(admin, /Authorization: `Bearer \$\{token\}`/);
  assert.match(admin, /getBaghdadDate\(\)/);
});
