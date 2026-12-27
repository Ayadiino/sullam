// Run: node --test worker/test/core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_GUESSES_PER_ROUND, applyGuess, applyHint, baghdadDailyWindow,
  canReveal, canRevealRoom, claimDecision, consumeJti, createRoundState, joinRoundState,
  isRoomMember, normalizeBank, parseJsonBody, roomJoinError,
  pickDailyQuestion, publicQuestion, resultPayload, roundNotFound,
  selectStartQuestion, signResult, verifyResult,
} from '../src/core.js';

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
    { id: 'd1', category: 'gen', lang: 'ar', title: 'يومي ١', items: [{ rank: 1, name: 'أ' }] },
    { id: 'd2', category: 'gen', lang: 'ar', title: 'يومي ٢', items: [{ rank: 1, name: 'ب' }] },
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
});

test('hint cap 3, cost 50, requires score >= 50', () => {
  const st = soloRound();
  assert.equal(applyHint(st, 'uid:u1', NOW).error, 'hint_needs_50');
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW); // 30
  applyGuess(st, 'uid:u1', 'بيتزا', bank.universe, NOW); // +20 = 50
  const h1 = applyHint(st, 'uid:u1', NOW, () => 0);
  assert.equal(h1.scoreDelta, -50);
  assert.equal(h1.score, 0);
  assert.ok(h1.rank >= 3 && h1.firstLetter);
  // Earn back and burn remaining hints
  st.players['uid:u1'].score = 500;
  applyHint(st, 'uid:u1', NOW, () => 0);
  applyHint(st, 'uid:u1', NOW, () => 0);
  assert.equal(applyHint(st, 'uid:u1', NOW).error, 'hint_cap');
});

test('room scoring: combo + speed bonus parity', () => {
  const st = createRoundState({
    roundId: 'b'.repeat(32), mode: 'room', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, roomCode: 'SLABC123', timerSecs: 90, now: NOW,
  });
  const first = applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  // 30 + combo 0 + speed min(5, floor(90/18)=5) = 35
  assert.equal(first.scoreDelta, 35);
  const second = applyGuess(st, 'uid:u1', 'بيتزا', bank.universe, NOW);
  // 20 + combo min(10,1*2)=2 + speed 5 = 27
  assert.equal(second.scoreDelta, 27);
});

test('room hint cap is 1', () => {
  const st = createRoundState({
    roundId: 'c'.repeat(32), mode: 'room', lang: 'ar', question: q,
    playerKey: 'uid:u1', uid: 'u1', guest: false, roomCode: 'SLABC123', timerSecs: 60, now: NOW,
  });
  st.players['uid:u1'].score = 200;
  assert.ok(!applyHint(st, 'uid:u1', NOW, () => 0).error);
  assert.equal(applyHint(st, 'uid:u1', NOW).error, 'hint_cap');
});

test('daily window + deterministic pick; claim-once semantics in core terms', () => {
  const win = baghdadDailyWindow(Date.parse('2026-12-25T05:00:00Z')); // 08:00 Baghdad
  assert.equal(win.id, '2026-12-25-1');
  const a = pickDailyQuestion(bank.daily, win, 'ar');
  const b = pickDailyQuestion(bank.daily, win, 'ar');
  assert.equal(a.id, b.id);
  // One claim per window+uid is enforced by the claim DO in index.js;
  // here we pin that the window id is stable within the slot.
  const win2 = baghdadDailyWindow(Date.parse('2026-12-25T12:59:00Z')); // 15:59 Baghdad
  assert.equal(win2.id, win.id);
});

test('signed result verifies; forged/tampered token rejected', async () => {
  const st = soloRound();
  applyGuess(st, 'uid:u1', 'بركر', bank.universe, NOW);
  const payload = { ...resultPayload(st, 'uid:u1', NOW), jti: st.roundId };
  const token = await signResult(payload, 'test-secret');
  const ok = await verifyResult(token, 'test-secret');
  assert.equal(ok.score, 30);
  assert.equal(ok.uid, 'u1');
  assert.equal(await verifyResult(token, 'wrong-secret'), null);
  const [body, sig] = token.split('.');
  const forgedBody = Buffer.from(JSON.stringify({ ...payload, score: 130 })).toString('base64url');
  assert.equal(await verifyResult(`${forgedBody}.${sig}`, 'test-secret'), null);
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

test('oversized guess and body rejected; malformed JSON 400', () => {
  const st = soloRound();
  assert.equal(applyGuess(st, 'uid:u1', 'x'.repeat(121), bank.universe, NOW).error, 'guess_too_long');
  assert.throws(() => parseJsonBody('x'.repeat(2049)), (e) => e.http === 413);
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
  assert.equal(payload.exp - payload.iat, 5 * 60_000);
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
      { id: 'a1', category: 'gen', lang: 'ar', title: 'أ', items: [{ rank: 1, name: 'س' }] },
      { id: 'a2', category: 'gen', lang: 'ar', title: 'ب', items: [{ rank: 1, name: 'ص' }] },
    ],
    daily: [],
  });
  // Even passing questionId in the options object cannot select it:
  const picked = selectStartQuestion(bank2, {
    mode: 'solo', lang: 'ar', category: 'gen', questionId: 'a2', excludeIds: [], rand: () => 0,
  });
  assert.equal(picked.id, 'a1');
  const picked2 = selectStartQuestion(bank2, {
    mode: 'room', lang: 'ar', questionId: 'a1', rand: () => 0.99,
  });
  assert.equal(picked2.id, 'a2');
});

test('daily double-start resumes same round (claim decision)', () => {
  const first = claimDecision(null, 'r'.repeat(32));
  assert.equal(first.ok, true);
  const second = claimDecision({ roundId: 'r'.repeat(32) }, 's'.repeat(32));
  assert.equal(second.ok, false);
  assert.equal(second.roundId, 'r'.repeat(32)); // resume, not a new attempt
  assert.equal(second.resumed, true);
});

function roomRound(timerSecs = 90) {
  return createRoundState({
    roundId: 'd'.repeat(32), mode: 'room', lang: 'ar', question: q,
    playerKey: 'uid:host', uid: 'host', guest: false,
    roomCode: 'SLABC123', timerSecs, now: NOW,
  });
}

test('room per-player isolation: score/attempts/found do not leak', () => {
  const st = roomRound();
  joinRoundState(st, 'uid:guest', 'guest', false);
  applyGuess(st, 'uid:host', 'بركر', bank.universe, NOW); // host correct
  applyGuess(st, 'uid:guest', 'ملح', bank.universe, NOW); // guest wrong real
  assert.equal(st.players['uid:host'].found.length, 1);
  assert.equal(st.players['uid:host'].attempts, 5);
  assert.ok(st.players['uid:host'].score > 0);
  assert.equal(st.players['uid:guest'].found.length, 0);
  assert.equal(st.players['uid:guest'].attempts, 4);
  assert.equal(st.players['uid:guest'].score, 0);
  // Same answer still available to the guest (own found set).
  const out = applyGuess(st, 'uid:guest', 'بركر', bank.universe, NOW);
  assert.equal(out.result, 'correct');
});

test('room timer 60/90/120 server deadline + expiry rejects guess/hint/join', () => {
  for (const secs of [60, 90, 120]) {
    const st = roomRound(secs);
    assert.equal(st.expiresAt - st.startedAt, secs * 1000);
    assert.equal(applyGuess(st, 'uid:host', 'بركر', bank.universe, NOW + secs * 1000 - 1).result, 'correct');
    const late = roomRound(secs);
    assert.equal(applyGuess(late, 'uid:host', 'بركر', bank.universe, NOW + secs * 1000).error, 'round_expired');
    assert.equal(applyHint(late, 'uid:host', NOW + secs * 1000).error, 'round_expired');
    assert.equal(roomJoinError(late, 'uid:new', NOW + secs * 1000).error, 'round_expired');
  }
  // Invalid timer falls back to 90.
  assert.equal(roomRound(45).timerSecs, 90);
});

test('room join cap 12, existing player rejoins, unknown round is 404-shaped', () => {
  const st = roomRound();
  for (let i = 0; i < 11; i++) joinRoundState(st, `uid:p${i}`, `p${i}`, false);
  assert.equal(Object.keys(st.players).length, 12);
  assert.equal(roomJoinError(st, 'uid:extra', NOW).error, 'room_full');
  assert.equal(roomJoinError(st, 'uid:host', NOW), null); // resume allowed
  // DO layer returns this exact shape when the round does not exist.
  assert.deepEqual(roundNotFound(), { error: 'round_not_found', http: 404 });
  assert.equal(applyGuess(st, 'uid:nobody', 'بركر', bank.universe, NOW).error, 'not_joined');
});

test('room reveal gate: early finisher cannot see answers', () => {
  const st = roomRound();
  joinRoundState(st, 'uid:guest', 'guest', false);
  st.players['uid:host'].done = true;
  assert.equal(canRevealRoom(st, 'uid:host', NOW), false); // guest still playing
  st.players['uid:guest'].done = true;
  assert.equal(canRevealRoom(st, 'uid:host', NOW), true);
  const st2 = roomRound(60);
  joinRoundState(st2, 'uid:guest', 'guest', false);
  assert.equal(canRevealRoom(st2, 'uid:host', NOW + 60_000), true); // expired
});

test('room join: public cap 6, finished round closed to newcomers', () => {
  const st = createRoundState({
    roundId: 'e'.repeat(32), mode: 'room', lang: 'ar', question: q,
    playerKey: 'uid:host', uid: 'host', guest: false,
    roomCode: 'SLABC123', timerSecs: 90, visibility: 'public', now: NOW,
  });
  for (let i = 0; i < 5; i++) joinRoundState(st, `uid:p${i}`, `p${i}`, false);
  assert.equal(roomJoinError(st, 'uid:extra', NOW).error, 'room_full');
  const st2 = roomRound();
  st2.finished = true;
  assert.equal(roomJoinError(st2, 'uid:new', NOW).error, 'round_finished');
  assert.equal(roomJoinError(st2, 'uid:host', NOW + 999_000), null); // resume
});

test('room join: all-done host does not lock out lobby guest; solo reveal farming gated', () => {
  const st = roomRound(60);
  st.players['uid:host'].done = true;
  assert.equal(roomJoinError(st, 'uid:guest', NOW), null);
  const solo = createRoundState({ roundId: 'f'.repeat(32), mode: 'solo', lang: 'ar', question: q, playerKey: 'uid:a', uid: 'a', guest: false, now: NOW });
  assert.equal(canReveal(solo, 'uid:a', NOW), false); // surrender at 0 guesses: no items
  solo.players['uid:a'].attempts = 0;
  assert.equal(canReveal(solo, 'uid:a', NOW), true);
});

test('room membership: players node or roster alone suffices', () => {
  assert.equal(isRoomMember({ name: 'a' }, null), true); // roster write failed
  assert.equal(isRoomMember(null, true), true); // disconnected, roster remains
  assert.equal(isRoomMember({ name: 'a' }, true), true);
  assert.equal(isRoomMember(null, null), false);
  assert.equal(isRoomMember(null, false), false);
  assert.equal(isRoomMember(undefined, undefined), false);
});

test('finish handler: no canReveal const shadowing the import (TDZ 500 regression)', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.equal(/const canReveal\s*=/.test(src), false);
  assert.match(src, /const revealAllowed = body\.reveal \? canReveal\(/);
  assert.equal(src.includes('reveal_locked'), false); // early finisher: done + revealed:false, not 403
});

test('room reveal: offline ghost does not block reveal', () => {
  const st = roomRound();
  joinRoundState(st, 'uid:ghost', 'ghost', false);
  st.players['uid:host'].done = true;
  assert.equal(canRevealRoom(st, 'uid:host', NOW, ['uid:host']), true);
  assert.equal(canRevealRoom(st, 'uid:host', NOW, ['uid:host', 'uid:ghost']), false);
});
