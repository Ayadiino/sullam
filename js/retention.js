/* =========================================================
   سُلَّم — نظام الإدمان والعودة اليومية (الدفعة الأولى)
   ========================================================= */

(function (global) {
  'use strict';

  const BASE_KEY = 'sullam_retention_v1';
  // Per-uid once auth known (v102): accounts must not share streak/XP.
  // Start on a signed-out bucket so the legacy shared bucket is never
  // painted (or written) before the first auth event (v116).
  let storageKey = `${BASE_KEY}:none`;

  const RANKS = [
    { min: 0,    max: 500,      name: 'مبتدئ السلم', nameEn: 'Ladder Beginner', icon: '🌱' },
    { min: 500,  max: 1500,     name: 'متسلق', nameEn: 'Climber', icon: '🧗' },
    { min: 1500, max: 3500,     name: 'صائد العشرة', nameEn: 'Top-10 Hunter', icon: '🎯' },
    { min: 3500, max: Infinity, name: 'أسطورة السلم', nameEn: 'Ladder Legend', icon: '👑' }
  ];

  // Write-time language (no Arabic flash waiting for i18n sweep).
  const isEn = () => {
    // Session language is the truth (i18n state / <html lang> set
    // pre-paint), not localStorage: storage can be blocked, stale,
    // or changed by another tab mid-session.
    try {
      if (global.SullamI18n && global.SullamI18n.getLang) return global.SullamI18n.getLang() === 'en';
      if (global.document.documentElement.lang) return global.document.documentElement.lang === 'en';
      return localStorage.getItem('sullam_lang') === 'en';
    } catch (e) { return false; }
  };
  const L = (ar, en) => (isEn() ? en : ar);
  // Pluralisation mirror of app.js countPhrase (Arabic 1/2/3-10/11+,
  // English singular/plural) — no more "1 days" / "1 يوم".
  const fmtNum = (n) => {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    try { return new Intl.NumberFormat(isEn() ? 'en-US' : 'ar-IQ-u-nu-latn').format(num); }
    catch (e) { return String(Math.round(num)); }
  };
  function countPhrase(n, arForms, enOne, enMany, en) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (en === undefined ? isEn() : en) {
      return num === 1 ? `1 ${enOne}` : `${fmtNum(num)} ${enMany}`;
    }
    if (num === 1) return arForms[0];
    if (num === 2) return arForms[1];
    // Compound counts follow the last two digits (102 dual,
    // 103-110 plural, 0 plural, 100/111+ singular) — mirror app.js.
    const r = num % 100;
    if (num === 0 || (r >= 3 && r <= 10)) return `${fmtNum(num)} ${arForms[2]}`;
    if (r === 2) return `${fmtNum(num)} ${arForms[1]}`;
    return `${fmtNum(num)} ${arForms[3]}`;
  }
  const daysPhrase = (n, en) => countPhrase(n,
    ['يوم واحد', 'يومين', 'أيام', 'يوم'], 'day', 'days', en);
  const clampInt = (v, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : min;
  };

  let lastStoredRaw = null; // raw bucket this tab last read/wrote (external-change detection)
  let state = loadState();
  let comboCount = 0;
  let countdownInterval = null;

  function getBaghdadDateParts(date = new Date()) {
    // Follow app.js's server-clock offset when known (rounds12-20)
    // so streak dates agree with the Daily window on skewed clocks.
    let offset = 0;
    try {
      const g = global.SullamGame;
      if (g && g.getServerClockOffset) {
        offset = Math.max(-2 * 86400000, Math.min(2 * 86400000,
          Number(g.getServerClockOffset()) || 0));
      }
    } catch (e) {}
    const baghdadMs = date.getTime() + offset + (3 * 60 * 60 * 1000);
    const d = new Date(baghdadMs);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hours: d.getUTCHours(),
      minutes: d.getUTCMinutes(),
      seconds: d.getUTCSeconds()
    };
  }

  function getTodayKey() {
    const p = getBaghdadDateParts();
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  }

  function getDaysDiff(dateKeyA, dateKeyB) {
    const a = new Date(`${dateKeyA}T00:00:00Z`).getTime();
    const b = new Date(`${dateKeyB}T00:00:00Z`).getTime();
    return Math.round((b - a) / 86400000);
  }

  // Round11: a streak whose last Daily is too old to save (missed
  // 2+ days, or missed yesterday with no freeze) is dead — display
  // 0, not the stale stored count. diff 2 with a freeze is still
  // alive if the player plays today (the freeze burns).
  function effectiveStreak(st = state) {
    if (!st || !st.streak) return 0;
    if (!st.lastDailyDate) return st.streak;
    const diff = getDaysDiff(st.lastDailyDate, getTodayKey());
    if (diff <= 1) return st.streak;
    if (diff === 2 && st.freezes > 0) return st.streak;
    return 0;
  }

  function defaultState() {
    return {
      xp: 0,
      streak: 0,
      bestStreak: 0,
      freezes: 1,
      lastDailyDate: null,
      rev: 0, // authoritative-write revision (cross-tab streak decrease guard)
      xpRev: 0, // authoritative XP revision: a debit bumps it so other tabs adopt the decrease instead of max-merging XP back up
      streakRev: 0, // authoritative streak-rollback revision: date-reverting rollback must beat the rev branch's newer-date guard
      syncVersion: 0 // last applied server stats version (stale snapshot guard)
    };
  }

  // Round-trip date check: 2026-02-31 must not roll into March and
  // poison lastDailyDate (mirror of the worker check).
  function validDateKey(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const ms = Date.parse(`${v}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
  }
  function loadState(key = storageKey, track = true) {
    try {
      const raw = localStorage.getItem(key);
      if (track && key === storageKey) lastStoredRaw = raw;
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultState();
      const merged = { ...defaultState(), ...parsed };
      merged.xp = clampInt(merged.xp, 0, 1000000);
      merged.streak = clampInt(merged.streak, 0, 3650);
      merged.bestStreak = Math.max(clampInt(merged.bestStreak, 0, 3650), merged.streak);
      merged.freezes = clampInt(merged.freezes, 0, 3);
      merged.rev = clampInt(merged.rev, 0, 1000000000);
      merged.xpRev = clampInt(merged.xpRev, 0, 1000000000);
      merged.streakRev = clampInt(merged.streakRev, 0, 1000000000);
      merged.syncVersion = clampInt(merged.syncVersion, 0, 1000000000);
      merged.lastDailyDate = validDateKey(merged.lastDailyDate)
        ? merged.lastDailyDate : null;
      // Future date clamp (rounds12-20): a clock-skewed/tampered
      // future lastDailyDate froze the streak forever (every real
      // completion read as "older" and was ignored). Clamp to today.
      if (merged.lastDailyDate && merged.lastDailyDate > getTodayKey()) {
        merged.lastDailyDate = getTodayKey();
      }
      return merged;
    } catch (e) {
      return defaultState();
    }
  }

  // Round11 multi-tab: reload-merge before every write so a stale
  // tab (XP tick) cannot clobber another tab's newer Daily streak.
  // Newer lastDailyDate wins streak/freezes; equal date keeps the
  // higher streak; xp/bestStreak always merge by max.
  // External bucket deletion (v157): another tab (guest deletion,
  // sign-out purge) removed our bucket — in-memory state must reset
  // instead of resurrecting the deleted streak/XP on the next save.
  // Only a bucket this tab had actually read/written counts; a
  // never-written bucket with unsaved state is left alone.
  function externalBucketDeleted(raw) {
    if (raw !== null || lastStoredRaw === null) return false;
    state = defaultState();
    comboCount = 0;
    lastStoredRaw = null;
    return true;
  }
  function mergeStored() {
    let raw = null;
    let readOk = true;
    try { raw = localStorage.getItem(storageKey); } catch (e) { readOk = false; }
    if (readOk && externalBucketDeleted(raw)) return;
    // Only a bucket changed by ANOTHER tab/writer since this tab
    // last read/wrote it may overwrite in-memory streak/freezes:
    // shields are consumable, so an external equal-date write's
    // freezes are authoritative verbatim (a burned shield must not
    // resurrect from a stale tab, and a stale tab must not clobber
    // an earned one) — while this tab's own unsaved earn (raw
    // unchanged) is never merged away by saveState.
    const external = raw !== lastStoredRaw;
    const stored = loadState(storageKey, false);
    if (!stored) return;
    // Authoritative XP revision (a debit in another tab): adopt
    // the decreased XP verbatim — the max-merge below resurrected
    // debited XP on every save (debitXp was a no-op). A newer
    // local xpRev (stale tab clobbered our debit write) keeps our
    // XP; the next save re-asserts it with the higher xpRev.
    const xpAuthoritative = external && (stored.xpRev || 0) > (state.xpRev || 0);
    if (xpAuthoritative) {
      state.xp = stored.xp;
      state.xpRev = stored.xpRev;
    }
    // Streak rollback in another tab: adopt verbatim even though
    // lastDailyDate moved BACKWARDS (the rev branch below guards
    // against stale snapshots with its newer-date condition and
    // would keep the credited streak forever).
    if (external && (stored.streakRev || 0) > (state.streakRev || 0)) {
      state.streak = stored.streak;
      state.freezes = stored.freezes;
      state.lastDailyDate = stored.lastDailyDate;
      state.bestStreak = Math.max(stored.bestStreak, stored.streak);
      state.streakRev = stored.streakRev;
      state.rev = Math.max(state.rev || 0, stored.rev || 0);
      state.syncVersion = Math.max(state.syncVersion || 0, stored.syncVersion || 0);
      if (!xpAuthoritative && (state.xpRev || 0) <= (stored.xpRev || 0)) {
        state.xp = Math.max(state.xp, stored.xp);
      }
      lastStoredRaw = raw;
      return;
    }
    // Authoritative revision (server streak correction written by
    // another tab): adopt streak/freezes/date verbatim — the
    // equal-date max below resurrected a same-date decrease.
    if (external && (stored.rev || 0) > (state.rev || 0)
        && (stored.lastDailyDate || '') >= (state.lastDailyDate || '')) {
      state.streak = stored.streak;
      state.freezes = stored.freezes;
      state.lastDailyDate = stored.lastDailyDate;
      state.rev = stored.rev;
      state.syncVersion = Math.max(state.syncVersion || 0, stored.syncVersion || 0);
      if (!xpAuthoritative && (state.xpRev || 0) <= (stored.xpRev || 0)) {
        state.xp = Math.max(state.xp, stored.xp);
      }
      state.bestStreak = Math.max(state.bestStreak, stored.bestStreak, state.streak);
      lastStoredRaw = raw;
      return;
    }
    if (!stored.xp && !stored.streak && !stored.lastDailyDate) {
      // External reset/zeroed bucket (guest purge in another tab):
      // adopt the reset instead of resurrecting purged progress.
      if (external && lastStoredRaw !== null && raw !== null) {
        state = defaultState();
        comboCount = 0;
        lastStoredRaw = raw;
      }
      return;
    }
    if (!xpAuthoritative && (state.xpRev || 0) <= (stored.xpRev || 0)) {
      state.xp = Math.max(state.xp, stored.xp);
    }
    state.bestStreak = Math.max(state.bestStreak, stored.bestStreak, state.streak);
    const mine = state.lastDailyDate || '';
    const theirs = stored.lastDailyDate || '';
    if (theirs > mine) {
      state.streak = stored.streak;
      state.freezes = stored.freezes;
      state.lastDailyDate = stored.lastDailyDate;
    } else if (external && theirs && theirs === mine) {
      state.streak = Math.max(state.streak, stored.streak);
      state.freezes = stored.freezes; // consumable: verbatim, not max
    } else if (theirs && theirs === mine && stored.streak > state.streak) {
      state.streak = stored.streak;
      state.freezes = Math.max(state.freezes, stored.freezes);
    }
    state.bestStreak = Math.max(state.bestStreak, state.streak);
  }
  function saveState() {
    try {
      mergeStored();
      const raw = JSON.stringify(state);
      localStorage.setItem(storageKey, raw);
      lastStoredRaw = raw;
    } catch (e) {}
  }
  // Authoritative save (rounds12-20): a server streak snapshot must
  // not be merge-resurrected by a stale tab's higher local streak/
  // freezes (mergeStored's equal-date max did exactly that after a
  // server reset). Streak/freezes/date write verbatim; only the
  // monotonic xp/bestStreak still max-merge cross-tab.
  function saveAuthoritative(bumpRev) {
    try {
      // No external-deletion reset here: syncServerStreak has
      // already applied the server snapshot to state, and server
      // truth re-creating the bucket is correct. Deletion resets
      // run via the storage event / mergeStored instead.
      // Merge the stored bucket BEFORE any rev bump: bumping first
      // masked another tab's higher rev/streakRev, and this stale
      // tab then overwrote its streak/freezes/date (and rewound
      // rev/streakRev) with the pre-rollback values.
      const stored = loadState(storageKey, false);
      // A debit written by another tab (higher xpRev) wins over
      // this tab's stale higher XP / server max-adoption.
      if ((stored.xpRev || 0) > (state.xpRev || 0)) {
        state.xp = stored.xp;
        state.xpRev = stored.xpRev;
      } else if ((state.xpRev || 0) <= (stored.xpRev || 0)) {
        state.xp = Math.max(state.xp, stored.xp);
      }
      // Stored streak fields win when they carry a higher
      // streakRev (rollback in another tab — its date may have
      // moved backwards), a higher rev with a date at least ours
      // (server correction in another tab), or simply a newer
      // Daily date. An XP-only sync (no bumpRev) has no streak
      // authority at all: stored fields at our date or newer win
      // verbatim, so a stale tab cannot clobber a same-date Daily
      // credit or a burned/earned shield. Only a fresh server
      // streak snapshot (bumpRev) with no newer stored revision
      // writes its streak fields verbatim.
      const rollbackWins = (stored.streakRev || 0) > (state.streakRev || 0);
      const storedStreakWins = rollbackWins
        || ((stored.rev || 0) > (state.rev || 0)
          && (stored.lastDailyDate || '') >= (state.lastDailyDate || ''))
        || (stored.lastDailyDate || '') > (state.lastDailyDate || '')
        || (!bumpRev && stored.lastDailyDate
          && stored.lastDailyDate === state.lastDailyDate);
      if (storedStreakWins) {
        state.streak = stored.streak;
        state.freezes = stored.freezes;
        state.lastDailyDate = stored.lastDailyDate;
        // A rollback also restored bestStreak; max-merging our
        // stale higher value would resurrect it.
        if (rollbackWins) {
          state.bestStreak = Math.max(stored.bestStreak, stored.streak);
        }
      } else if (bumpRev) {
        // Rev bump ONLY on a streak-snapshot adoption: an XP-only
        // sync from a stale tab must not make its stale streak
        // authoritative over another tab's newer one.
        state.rev = (state.rev || 0) + 1;
      }
      // Revisions never rewind, whichever side's fields won.
      state.rev = Math.max(state.rev || 0, stored.rev || 0);
      state.streakRev = Math.max(state.streakRev || 0, stored.streakRev || 0);
      state.syncVersion = Math.max(state.syncVersion || 0,
        stored.syncVersion || 0);
      if (!rollbackWins) {
        state.bestStreak = Math.max(state.bestStreak,
          stored.bestStreak, state.streak);
      }
      const raw = JSON.stringify(state);
      localStorage.setItem(storageKey, raw);
      lastStoredRaw = raw;
    } catch (e) {}
  }
  // Another tab wrote our bucket: adopt-merge and repaint.
  if (global.addEventListener) {
    global.addEventListener('storage', (e) => {
      if (!e) return;
      // e.key === null is clear() (all buckets gone).
      if (e.key !== null && e.key !== storageKey) return;
      if (e.key === null || e.newValue === null) {
        // Bucket deleted externally: reset in-memory state too,
        // not just the repaint (mergeStored alone kept it alive).
        let raw = null;
        try { raw = localStorage.getItem(storageKey); } catch (err) {}
        if (raw === null) {
          state = defaultState();
          comboCount = 0;
          lastStoredRaw = null;
          renderStatusBar();
          return;
        }
      }
      mergeStored();
      renderStatusBar();
    });
  }

  function getRankInfo(xp) {
    const rank = RANKS.find((r) => xp >= r.min && xp < r.max) || RANKS[RANKS.length - 1];
    const progress = rank.max === Infinity
      ? 100
      : Math.min(100, Math.round(((xp - rank.min) / (rank.max - rank.min)) * 100));
    return { ...rank, progress, xp };
  }

  function renderStatusBar(containerSelector = '#ret-status-bar') {
    const el = document.querySelector(containerSelector);
    if (!el) return;
    const rank = getRankInfo(state.xp);
    // Label and fill share the within-rank basis (an empty bar at a
    // rank boundary no longer reads "500 / 1500 XP").
    // getRankInfo returns a spread copy, so RANKS.indexOf(rank) was
    // always -1 and the progressbar always announced the FIRST rank
    // as next. Derive the index from the rank bounds instead.
    const rankIdx = RANKS.findIndex((r) => r.min === rank.min && r.max === rank.max);
    const nextRank = rank.max === Infinity ? null : (RANKS[rankIdx + 1] || null);
    const nextLabel = rank.max === Infinity
      ? L(`الحد الأقصى · ${fmtNum(state.xp)} XP`, `Max · ${fmtNum(state.xp)} XP`)
      : `${fmtNum(state.xp - rank.min)} / ${fmtNum(rank.max - rank.min)} XP`;

    const prevFill = el.querySelector('.ret-xp-fill');
    const prevWidth = prevFill ? prevFill.style.width : '';
    el.innerHTML = `
      <div class="ret-status-bar">
        <span class="ret-pill streak" title="${L('سلسلتك تكبر بتحدي اليوم اليومي', 'Your streak grows with the Daily Challenge')}">🔥 ${L(`سلسلة اللعب: ${daysPhrase(effectiveStreak(), false)}${effectiveStreak() ? (state.lastDailyDate === getTodayKey() ? ' — تحدي اليوم خلص، سلسلتك بأمان اليوم' : ' — العب تحدي اليوم حتى ما تنكسر') : ''}`, `Play streak: ${daysPhrase(effectiveStreak(), true)}${effectiveStreak() ? (state.lastDailyDate === getTodayKey() ? ' — Daily done, streak safe today' : " — play today's Daily Challenge to keep it") : ''}`)}</span>
        <span class="ret-pill freeze" title="${L('الدرع يغطي يوم واحد فايتك بس إذا لعبت اليوم اللي بعده — الدروع ما تتكدس لأيام متتالية فايتة', 'A shield covers exactly one missed day, only if you play the next day — shields do not stack across consecutive missed days')}">🛡️ ${L(`دروع حماية السلسلة: ${state.freezes}`, `Streak shields: ${state.freezes}`)}</span>
        <span class="ret-pill">🏆 ${L(`أعلى سلسلة: ${state.bestStreak}`, `Best streak: ${state.bestStreak}`)}</span>
        <div class="ret-rank-wrap">
          <div class="ret-rank-top">
            <span>${rank.icon} ${L(rank.name, rank.nameEn || rank.name)}</span>
            <span>${nextLabel}</span>
          </div>
          <div class="ret-xp-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${rank.progress}" aria-label="${L(`تقدم XP: ${nextLabel}${nextRank ? `، الرتبة الجاية ${nextRank.name}` : ''}`, `XP progress: ${nextLabel}${nextRank ? `, next rank ${nextRank.nameEn}` : ''}`)}">
            <div class="ret-xp-fill" aria-hidden="true" style="width:${rank.progress}%"></div>
          </div>
        </div>
        <details class="ret-help" style="flex-basis:100%">
          <summary style="cursor:pointer;font-size:11px;font-weight:700">${L('شلون تشتغل السلسلة والدروع وXP؟', 'How do streak, shields and XP work?')}</summary>
          <p style="font-size:12px;line-height:1.6;margin:4px 0 0">${L('السلسلة تكبر بس بتحدي اليوم اليومي. الدرع يغطي يوم واحد فايتك إذا لعبت اليوم اللي بعده، وتكسب درع كل 7 أيام سلسلة وللإكمال المثالي، بحد أقصى 3 دروع. XP يجي من الإجابات الصحيحة (الكومبو يضاعفه) ومن إكمال تحدي اليوم، وهو غير نقاط الجولة.', 'Your streak grows only with the Daily Challenge. A shield covers one missed day if you play the next day; you earn a shield every 7 streak days and for a perfect Daily, up to 3. XP comes from correct answers (combo multiplies it) and completing the Daily, and is separate from round points.')}</p>
        </details>
      </div>
    `;
    // Rebuilt fill node is born at final width, so its CSS width
    // transition never ran: start from the previous width, then
    // rAF to the target.
    if (prevWidth && prevWidth !== `${rank.progress}%`) {
      const fill = el.querySelector('.ret-xp-fill');
      if (fill) {
        fill.style.width = prevWidth;
        requestAnimationFrame(() => { fill.style.width = `${rank.progress}%`; });
      }
    }
  }

  const toastQueue = [];
  let toastBusy = false;
  function showToast(text) {
    // Queue instead of overwriting: the freeze-saved toast was
    // replaced synchronously by the Daily notes toast before it
    // could be read or announced.
    if (!text || toastQueue.includes(text)) return;
    if (toastQueue.length >= 3) toastQueue.shift();
    toastQueue.push(text);
    showNextToast();
  }
  function showNextToast() {
    if (toastBusy || !toastQueue.length) return;
    const text = toastQueue.shift();
    toastBusy = true;
    let toast = document.querySelector('.ret-combo-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'ret-combo-toast';
      toast.setAttribute('role', 'status');
      toast.style.visibility = 'hidden';
      document.body.appendChild(toast);
    }
    // Clear-then-set so repeated identical combo text re-announces.
    toast.textContent = '';
    toast.style.visibility = 'visible';
    cancelAnimationFrame(toast._raf);
    toast._raf = requestAnimationFrame(() => { toast.textContent = text; });
    toast.classList.add('show');
    clearTimeout(toast._t); clearTimeout(toast._hideT);
    // Hold scales with length (fixed 2s cut long joined notes).
    const hold = Math.max(2600, Math.min(8000, String(text).length * 70));
    toast._t = setTimeout(() => {
      toast.classList.remove('show');
      cancelAnimationFrame(toast._raf);
      // Defer visibility/text-clear past the 250ms exit transition;
      // hiding in the same tick cancelled the fade/slide-out.
      const reduced = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } })();
      toast._hideT = setTimeout(() => {
        toast.style.visibility = 'hidden';
        toast.textContent = '';
        toastBusy = false;
        showNextToast();
      }, reduced ? 0 : 250);
    }, hold);
  }

  function launchConfetti(durationMs = 2600) {
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch (e) {}
    let canvas = document.getElementById('ret-confetti-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'ret-confetti-canvas';
      document.body.appendChild(canvas);
    }
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#C05638', '#B3882F', '#386B50', '#1E4E6E', '#F59E0B', '#EC4899'];
    const pieces = Array.from({ length: 110 }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * -canvas.height * 0.4,
      w: 7 + Math.random() * 7,
      h: 5 + Math.random() * 6,
      vx: (Math.random() - 0.5) * 4,
      vy: 3 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.2,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    // Generation token: a relaunch supersedes the previous loop
    // instead of two loops clearRect-ing each other's pieces.
    const gen = (canvas._confettiGen || 0) + 1;
    canvas._confettiGen = gen;
    const end = Date.now() + durationMs;
    let lastTs = null;
    function frame(ts) {
      if (canvas._confettiGen !== gen) return; // superseded
      // Delta-time normalised to 60fps units: per-frame constants
      // fell/rotated 2x as fast on 120Hz, half as fast at 30fps.
      const dt = lastTs == null ? 1 : Math.max(0.25, Math.min(3, (ts - lastTs) / 16.667));
      lastTs = ts;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pieces.forEach((p) => {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (Date.now() < end) requestAnimationFrame(frame);
      else if (canvas._confettiGen === gen) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(frame);
  }

  function setCombo(n) {
    const v = Number(n);
    if (Number.isFinite(v)) comboCount = Math.max(0, Math.min(1000, Math.floor(v)));
  }
  function onCorrectAnswer(baseXp = 25, serverCombo) {
    // Server combo is authoritative when supplied (resume/other
    // tab/lost response): local per-tab counting diverged and the
    // excess XP never reconciled down.
    if (serverCombo != null && Number.isFinite(Number(serverCombo))) setCombo(serverCombo);
    else comboCount += 1;
    const multiplier = comboCount >= 5 ? 3 : comboCount >= 3 ? 2 : 1;
    const nominal = clampInt(baseXp, 0, 100) * multiplier;
    mergeStored(); // adopt another tab's XP first: add only this delta
    // Report the ACTUAL delta after the 1,000,000 clamp: at the
    // cap the nominal gain never landed, and the caller's debit
    // tracker would otherwise debit XP that was never credited.
    const xpBefore = state.xp;
    state.xp = clampInt(state.xp + nominal, 0, 1000000);
    const gained = state.xp - xpBefore;
    saveState();
    renderStatusBar();

    if (comboCount >= 2) {
      showToast(multiplier > 1
        ? L(`🔥 كومبو ${comboCount} (x${multiplier})! +${gained} XP`, `🔥 Combo ${comboCount} (x${multiplier})! +${gained} XP`)
        : L(`🔥 كومبو ${comboCount}! +${gained} XP`, `🔥 Combo ${comboCount}! +${gained} XP`));
    }
    return { gained, comboCount, multiplier };
  }

  // Debit XP credited for a round that will never record
  // (abandoned/discarded): local XP otherwise diverges forever
  // above server XP, which only max-adopts.
  function debitXp(amount) {
    const n = clampInt(amount, 0, 1000000);
    if (!n) return;
    // Purged bucket (guest deletion / sign-out purge in another
    // tab): mergeStored would reset in-memory state, but the
    // authoritative write below then re-created the bucket
    // (default freezes and all). A debit must never resurrect it.
    let rawBefore = null;
    let readOk = true;
    try { rawBefore = localStorage.getItem(storageKey); } catch (e) { readOk = false; }
    if (readOk && rawBefore === null && lastStoredRaw !== null) {
      state = defaultState();
      comboCount = 0;
      lastStoredRaw = null;
      renderStatusBar();
      return;
    }
    mergeStored(); // adopt another tab's XP/debit first: debit from the freshest total
    state.xp = Math.max(0, state.xp - n);
    state.xpRev = (state.xpRev || 0) + 1;
    // Authoritative write, NOT saveState(): saveState's mergeStored
    // max-merged the stored (pre-debit) XP back up, making the
    // debit a no-op. The xpRev bump makes other tabs adopt the
    // decrease verbatim instead of resurrecting it.
    try {
      const raw = JSON.stringify(state);
      localStorage.setItem(storageKey, raw);
      lastStoredRaw = raw;
    } catch (e) {}
    renderStatusBar();
  }
  // Debit a named account's bucket directly. Sign-out switches the
  // current bucket to :none BEFORE app.js reset runs, so a plain
  // debitXp there would debit the signed-out bucket, not the
  // outgoing account's. No-op when that bucket was never written.
  function debitXpForUser(uid, amount) {
    const n = clampInt(amount, 0, 1000000);
    if (!n) return;
    const key = uid ? `${BASE_KEY}:${uid}` : storageKey;
    if (key === storageKey) { debitXp(n); return; }
    try {
      if (localStorage.getItem(key) == null) return;
      const bucket = loadState(key, false);
      bucket.xp = Math.max(0, bucket.xp - n);
      bucket.xpRev = (bucket.xpRev || 0) + 1;
      localStorage.setItem(key, JSON.stringify(bucket));
    } catch (e) {}
  }
  // Roll back a Daily streak credited locally for a result that
  // will never record (Discard/dead round): restore the snapshot
  // taken before onDailyComplete. Only while lastDailyDate is
  // still the credited date — a newer Daily built on it (or a
  // server sync) must not be rewound. Rev-bumped authoritative
  // write so other tabs adopt the rollback. uid targets a bucket
  // other than the current one (sign-out reset, see debitXpForUser).
  function restoreDailyStreak(snap, uid) {
    if (!snap || typeof snap !== 'object') return false;
    const creditedDate = validDateKey(snap.creditedDate) ? snap.creditedDate : null;
    if (!creditedDate) return false;
    const before = {
      streak: clampInt(snap.streak, 0, 3650),
      bestStreak: clampInt(snap.bestStreak, 0, 3650),
      freezes: clampInt(snap.freezes, 0, 3),
      lastDailyDate: validDateKey(snap.lastDailyDate) ? snap.lastDailyDate : null,
    };
    const key = uid ? `${BASE_KEY}:${uid}` : storageKey;
    try {
      if (key !== storageKey) {
        if (localStorage.getItem(key) == null) return false;
        const bucket = loadState(key, false);
        if (bucket.lastDailyDate !== creditedDate) return false;
        Object.assign(bucket, before);
        bucket.bestStreak = Math.max(bucket.bestStreak, bucket.streak);
        bucket.rev = (bucket.rev || 0) + 1;
        bucket.streakRev = (bucket.streakRev || 0) + 1;
        localStorage.setItem(key, JSON.stringify(bucket));
        return true;
      }
      mergeStored();
      if (state.lastDailyDate !== creditedDate) return false;
      Object.assign(state, before);
      state.bestStreak = Math.max(state.bestStreak, state.streak);
      state.rev = (state.rev || 0) + 1;
      state.streakRev = (state.streakRev || 0) + 1;
      const raw = JSON.stringify(state);
      localStorage.setItem(storageKey, raw);
      lastStoredRaw = raw;
      renderStatusBar();
      return true;
    } catch (e) { return false; }
  }
  function onWrongAnswer() {
    comboCount = 0;
  }

  // Combo breaks on more than a wrong answer: hint use, Golden skip
  // and starting a new round/mode all reset it (app.js calls this;
  // also exposed on window for any other caller).
  function resetCombo() {
    comboCount = 0;
  }

  function onDailyComplete({ solvedCount = 0, total = 10, perfect = false, dateKey = '' }) {
    total = clampInt(total, 1, 100);
    solvedCount = clampInt(solvedCount, 0, total);
    // Credit the Daily window's own Baghdad date, not finish time:
    // finishing after midnight must not steal tomorrow's streak day.
    // Overflow/future dates are rejected/clamped, never stored.
    let today = validDateKey(dateKey) ? dateKey : getTodayKey();
    if (today > getTodayKey()) today = getTodayKey();
    mergeStored(); // another tab may have credited today already
    if (state.lastDailyDate === today) { renderStatusBar(); if (total > 0 && solvedCount === total) launchConfetti(); return; }
    // v139 stale guard: an out-of-order/older Daily completion must
    // never move lastDailyDate backwards or re-credit freezes/XP.
    if (state.lastDailyDate && today < state.lastDailyDate) return;
    if (state.lastDailyDate !== today) {
      if (!state.lastDailyDate) {
        state.streak = 1;
      } else {
        const diff = getDaysDiff(state.lastDailyDate, today);
        if (diff === 1) {
          state.streak += 1;
        } else if (diff === 2 && state.freezes > 0) {
          state.freezes -= 1;
          state.streak += 1;
          showToast(L('🛡️ درع التجميد أنقذ سلسلتك!', '🛡️ A freeze shield saved your streak!'));
        } else if (diff > 1) {
          state.streak = 1;
        }
      }

      // Milestone and perfect are separate freeze earns (matches
      // worker nextDailyStreak round9 forward semantics); cap 3.
      // Late/out-of-order days are not credited locally (stale
      // guard above): the worker recomputes them chronologically
      // and syncServerStreak adopts the result.
      const shieldEarns = (state.streak % 7 === 0 ? 1 : 0) + (perfect ? 1 : 0);
      const shieldsBefore = state.freezes;
      state.freezes = Math.min(3, state.freezes + shieldEarns);
      const shieldsGained = state.freezes - shieldsBefore;
      const dailyXp = solvedCount * 10 + (perfect ? 100 : 0);
      const notes = [];
      if (shieldsGained > 0) notes.push(L(`🛡️ كسبت درع حماية! عندك ${countPhrase(state.freezes, ['درع واحد', 'درعين', 'دروع', 'درع'], 'shield', 'shields')}`, `🛡️ Shield earned! You now have ${countPhrase(state.freezes, ['درع واحد', 'درعين', 'دروع', 'درع'], 'shield', 'shields', true)}`));
      else if (shieldEarns > 0) notes.push(L('🛡️ دروعك ممتلئة (3) — الدرع الجديد ما انحفظ', '🛡️ Shields full (3) — the new shield was not kept'));
      if (dailyXp > 0) notes.push(L(`+${dailyXp} XP من تحدي اليوم`, `+${dailyXp} XP from the Daily Challenge`));
      if (notes.length) showToast(notes.join(' · '));

      state.bestStreak = Math.max(state.bestStreak, state.streak);
      state.lastDailyDate = today;
      state.xp = clampInt(state.xp + solvedCount * 10 + (perfect ? 100 : 0), 0, 1000000);
      saveState();
      renderStatusBar();
    }

    if (total > 0 && solvedCount === total) launchConfetti();
  }

  function buildEmojiGrid(slotsArray) {
    return (slotsArray || []).map((s) => {
      if (s === 'correct') return '🟩';
      if (s === 'hint') return '🟨';
      return '⬜';
    }).join('');
  }

  function getTimeUntilNextBaghdadMidnight() {
    const p = getBaghdadDateParts();
    const secsPassed = p.hours * 3600 + p.minutes * 60 + p.seconds;
    const secsLeft = Math.max(0, 24 * 3600 - secsPassed); // Daily renews at Baghdad midnight (24h)
    const h = String(Math.floor(secsLeft / 3600)).padStart(2, '0');
    const m = String(Math.floor((secsLeft % 3600) / 60)).padStart(2, '0');
    const s = String(secsLeft % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function copyFallback(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    return ok;
  }

  let lastResultCard = null; // repainted after a server streak sync
  function renderResultCard(containerSelector, opts = {}) {
    lastResultCard = { containerSelector, opts: { ...opts } };
    let { challengeNumber = 1, solvedCount = 0, total = 10, slots = [], shareUrl = '' } = opts;
    const el = document.querySelector(containerSelector);
    if (!el) return;

    // Canonical production URL (round11), never the preview origin.
    const cleanUrl = shareUrl || 'https://sullam.xyz/';
    // Clamp caller-supplied totals: a malformed persisted record
    // must not build an unbounded emoji grid / hang the tab.
    total = clampInt(total, 1, 10);
    solvedCount = clampInt(solvedCount, 0, total);
    slots = (Array.isArray(slots) ? slots : []).slice(0, total);
    const grid = buildEmojiGrid(slots.length ? slots : Array.from({ length: total }, (_, i) => (i < solvedCount ? 'correct' : 'empty')));
    // Share text is built at CLICK time (round11) so language and
    // streak are current, not whatever they were at render. Copied
    // text is not DOM, so the i18n walker cannot translate it.
    const buildShareText = () => {
      let enShare = false;
      enShare = isEn();
      const lines = enShare ? [
        `Sullam — Daily Challenge #${challengeNumber}`,
        `🪜 ${solvedCount}/${total} | 🔥 Streak: ${daysPhrase(effectiveStreak(), true)}`,
        grid,
        `Can you beat my score? ${cleanUrl}`
      ] : [
        `سُلَّم — تحدي اليوم #${challengeNumber}`,
        `🪜 ${solvedCount}/${total} | 🔥 سلسلة: ${daysPhrase(effectiveStreak(), false)}`,
        grid,
        `تكدر تكسر رقمي؟ ${cleanUrl}`
      ];
      return lines.join('\n');
    };

    el.innerHTML = `
      <div class="ret-result-card">
        <div style="font-weight:800;font-size:1rem;">${L(`مشاركة نتيجة تحدي اليوم #${challengeNumber}`, `Share Daily Challenge result #${challengeNumber}`)}</div>
        <div class="ret-emoji-grid">${grid}</div>
        <div style="font-weight:700;font-size:0.9rem;">${solvedCount}/${total} • 🔥 ${L(`سلسلة: ${daysPhrase(effectiveStreak(), false)}`, `Streak: ${daysPhrase(effectiveStreak(), true)}`)}</div>
        <div class="ret-countdown-box">⏳ ${L('التحدي القادم بعد:', 'Next challenge in:')} <span id="ret-countdown">${getTimeUntilNextBaghdadMidnight()}</span></div>
        <button type="button" class="ret-share-btn" id="ret-share-btn">📋 ${L('نسخ نتيجتي للمشاركة', 'Copy my result to share')}</button>
      </div>
    `;

    clearInterval(countdownInterval);
    countdownInterval = setInterval(() => {
      const span = document.getElementById('ret-countdown');
      if (!span) {
        clearInterval(countdownInterval);
        return;
      }
      span.textContent = getTimeUntilNextBaghdadMidnight();
    }, 1000);

    const btn = document.getElementById('ret-share-btn');
    if (btn) {
      btn.onclick = async () => {
        const shareText = buildShareText();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(shareText);
            showToast(L('✅ تم نسخ النتيجة! شاركها ويا أصدقائك', '✅ Result copied! Share it with your friends'));
            return;
          }
        } catch (e) {}
        if (copyFallback(shareText)) {
          showToast(L('✅ تم نسخ النتيجة! شاركها ويا أصدقائك', '✅ Result copied! Share it with your friends'));
        } else {
          await window.SullamDialog.prompt('انسخ النتيجة وشاركها:', shareText, { title: 'مشاركة النتيجة', confirmText: 'تم' });
        }
      };
    }
  }

  function reset() {
    state = defaultState();
    comboCount = 0;
    try { localStorage.removeItem(storageKey); localStorage.removeItem(BASE_KEY); } catch (e) {}
    lastStoredRaw = null;
    renderStatusBar();
  }
  // Switch to this account's own retention bucket; the legacy
  // shared bucket is adopted once by the first REGISTERED uid and
  // deleted then (round11) — never on sign-out or guest sign-in.
  function setUser(uid, opts = {}) {
    const key = uid ? `${BASE_KEY}:${uid}` : `${BASE_KEY}:none`;
    // Round11: the legacy shared bucket is adopted AND deleted only
    // by a REGISTERED account. Sign-out (setUser('')) and guest
    // sign-in must not destroy it — a guest session ending would
    // otherwise erase the streak a later registered login adopts.
    let adoptedLegacy = false;
    if (uid && opts && opts.registered) {
      // Adopt the legacy shared bucket AND the signed-out (:none)
      // bucket once into the first registered account, so XP shown
      // signed-out does not silently vanish on sign-in.
      for (const adoptKey of [BASE_KEY, `${BASE_KEY}:none`]) {
      if (adoptKey === key) continue;
      try {
        const legacy = localStorage.getItem(adoptKey);
        if (legacy) {
          // Merge, never just delete (rounds12-20): when the uid
          // bucket already existed (created empty by an earlier
          // session), the legacy streak/XP was deleted unmerged.
          // Newer lastDailyDate wins streak/freezes; xp/best max.
          const legacyState = loadState(adoptKey, false);
          const bucketState = loadState(key);
          const merged = { ...bucketState };
          // XP max-merges across buckets: each bucket's stored xp
          // is already post-debit, so a legacy debit cannot
          // resurrect pre-debit XP here. xpRev is only comparable
          // WITHIN one bucket — comparing the legacy bucket's
          // xpRev against the destination's let a debited legacy
          // bucket (high xpRev, low xp) wipe the destination
          // account's higher XP, and importing the foreign xpRev
          // then masked real debits by the destination's other
          // tabs. Keep the destination bucket's own xpRev.
          merged.xp = Math.max(bucketState.xp, legacyState.xp);
          merged.xpRev = bucketState.xpRev || 0;
          merged.bestStreak = Math.max(bucketState.bestStreak,
            legacyState.bestStreak, bucketState.streak, legacyState.streak);
          const mine = bucketState.lastDailyDate || '';
          const theirs = legacyState.lastDailyDate || '';
          if (theirs > mine || (theirs && theirs === mine
              && legacyState.streak > bucketState.streak)
              // Dateless legacy streak (supported shape): adopt it
              // when the bucket has no date/streak of its own,
              // instead of deleting it unmerged.
              || (!theirs && !mine && legacyState.streak > bucketState.streak)) {
            merged.streak = legacyState.streak;
            merged.freezes = legacyState.freezes;
            merged.lastDailyDate = legacyState.lastDailyDate;
          }
          merged.rev = Math.max(bucketState.rev || 0, legacyState.rev || 0);
          merged.streakRev = Math.max(bucketState.streakRev || 0, legacyState.streakRev || 0);
          merged.syncVersion = Math.max(bucketState.syncVersion || 0,
            legacyState.syncVersion || 0);
          localStorage.setItem(key, JSON.stringify(merged));
          // Delete only after the merged write landed.
          localStorage.removeItem(adoptKey);
          adoptedLegacy = true;
        }
      } catch (e) {}
      }
    }
    if (key === storageKey) {
      // Adoption into the CURRENT bucket (v157): reload + repaint
      // even though the key did not change, or the merged legacy
      // streak/XP stayed invisible (and stale in memory) until the
      // next write happened to merge it.
      if (adoptedLegacy) {
        state = loadState();
        renderStatusBar();
      }
      return;
    }
    storageKey = key;
    state = loadState(); comboCount = 0; renderStatusBar();
  }

  // v137: the server computes the Daily streak in stats and returns
  // it from /api/result/record; adopt it verbatim. Rounds12-20:
  // stats.xp syncs too (max-adopt, never decreases), a future
  // server date clamps to today, and the write is authoritative
  // (no merge-resurrection of a reset streak). XP-only snapshots
  // (non-Daily records, stats fetch) adopt XP without touching
  // the streak.
  function syncServerStreak(resp) {
    if (!resp || typeof resp !== 'object') return;
    // Strict presence: '', null, false and [] coerce to 0 under
    // Number() and must read as ABSENT, not as a real zero that
    // wipes local streak/shields.
    const hasNum = (v) => (typeof v === 'number' && Number.isFinite(v))
      || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));
    const hasStreak = hasNum(resp.streak);
    const hasXp = hasNum(resp.xp);
    if (!hasStreak && !hasXp) return;
    // Monotonic stats version (games count) when the payload
    // carries one: a stale same-date replay must not rewind
    // streak/shields. Versionless payloads keep prior behaviour.
    const version = hasNum(resp.statsGames) ? Number(resp.statsGames)
      : hasNum(resp.games) ? Number(resp.games)
      : hasNum(resp.version) ? Number(resp.version) : null;
    const staleVersion = version !== null && version <= (state.syncVersion || 0)
      && hasStreak && validDateKey(resp.lastDailyDate)
      && state.lastDailyDate && resp.lastDailyDate <= state.lastDailyDate
      && Number(resp.streak) < state.streak;
    if (version !== null && !staleVersion) {
      state.syncVersion = Math.max(state.syncVersion || 0, version);
    }
    if (hasXp) {
      state.xp = Math.max(state.xp, clampInt(resp.xp, 0, 1000000));
    }
    // A streak snapshot with no valid lastDailyDate is XP-only:
    // adopting its (possibly pre-Daily) streak/freezes verbatim
    // rewound a newer local streak that then never re-credited.
    if (!hasStreak || !validDateKey(resp.lastDailyDate) || staleVersion) {
      saveAuthoritative(); renderStatusBar(); return;
    }
    // v139 stale guard: an older server snapshot (retry of a previous
    // day) must not rewind a newer local streak.
    if (state.lastDailyDate && resp.lastDailyDate < state.lastDailyDate) {
      saveAuthoritative(); renderStatusBar(); return; // XP still adopted
    }
    // Round11 placeholder guard: a same-date streak of 0 while we
    // hold a real streak is an unknown/placeholder snapshot, not a
    // reset — adopting it wiped the displayed streak.
    if (state.lastDailyDate && resp.lastDailyDate === state.lastDailyDate
        && Number(resp.streak) === 0 && state.streak > 0) {
      saveAuthoritative(); renderStatusBar(); return;
    }
    state.streak = clampInt(resp.streak, 0, 3650);
    if (hasNum(resp.dailyBestStreak)) {
      state.bestStreak = Math.max(state.streak, clampInt(resp.dailyBestStreak, 0, 3650));
    } else {
      state.bestStreak = Math.max(state.bestStreak, state.streak);
    }
    if (hasNum(resp.dailyFreezes)) state.freezes = clampInt(resp.dailyFreezes, 0, 3);
    state.lastDailyDate = resp.lastDailyDate > getTodayKey()
      ? getTodayKey() : resp.lastDailyDate;
    saveAuthoritative(true);
    renderStatusBar();
    // Daily result/share card must agree with the synced streak.
    if (lastResultCard) {
      const el = document.querySelector(lastResultCard.containerSelector);
      if (el && el.innerHTML) {
        // Respect app.js's stale-window relabel: for a past window
        // it replaced the countdown box text ("new challenge
        // available now", no #ret-countdown span) and for a
        // future-dated record it removed the box entirely. A plain
        // re-render resurrects a countdown to tomorrow for a
        // challenge that is already available — capture and
        // reapply that state (and stop the new interval).
        const prevBox = el.querySelector('.ret-countdown-box');
        const prevRelabel = prevBox && !prevBox.querySelector('#ret-countdown')
          ? prevBox.textContent : null;
        renderResultCard(lastResultCard.containerSelector, lastResultCard.opts);
        const box = el.querySelector('.ret-countdown-box');
        if (box && prevRelabel !== null) {
          box.textContent = prevRelabel;
          clearInterval(countdownInterval);
        } else if (box && !prevBox) {
          box.remove();
          clearInterval(countdownInterval);
        }
      }
    }
  }

  global.SullamRetention = {
    syncServerStreak,
    renderStatusBar,
    reset,
    setUser,
    onCorrectAnswer,
    debitXp,
    debitXpForUser,
    restoreDailyStreak,
    setCombo,
    onWrongAnswer,
    resetCombo,
    onDailyComplete,
    renderResultCard,
    launchConfetti,
    getState: () => ({ ...state, effectiveStreak: effectiveStreak() }),
    getEffectiveStreak: () => effectiveStreak()
  };

  global.SullamResetCombo = resetCombo;

  document.addEventListener('DOMContentLoaded', () => renderStatusBar());
})(window);
