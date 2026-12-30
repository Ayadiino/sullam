(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  // Guarded so one missing element/script cannot halt all init.
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  const Sound = window.SullamSound || new Proxy({}, { get: () => () => {} });
  const Validation = window.SullamValidation || {};
  const normalize = Validation.normalize || ((s) => String(s || '').trim().toLowerCase());
  const buildUniverse = Validation.buildUniverse || (() => {});
  const isRealWord = Validation.isRealWord || (() => true);
  const matchesAnswer = Validation.matchesAnswer
    || ((raw, item) => String(raw || '').trim() === String((item && item.name) || '').trim());
  const Config = window.SullamConfig;
  const getRetention = () => window.SullamRetention || null;

  let CATEGORIES = [];
  let QUESTION_BANK = [];
  let DAILY_QUESTIONS = [];
  let dataLoaded = false;

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.style.visibility = 'visible';
    el.style.opacity = '1';
    clearTimeout(el._t);
    const hold = Math.max(3200, Math.min(7000, String(msg).length * 70));
    el._t = setTimeout(() => { el.style.opacity = '0'; el.style.visibility = 'hidden'; }, hold);
  }

  function hintCap() { return state.mode === 'room' ? 1 : 3; }
  function updateHintLabel() {
    const lab = $('hint-label'); const btn = $('btn-hint');
    if (!lab || !btn) return;
    const left = Math.max(0, hintCap() - state.hintsUsed);
    const en = localStorage.getItem('sullam_lang') === 'en';
    lab.textContent = left > 0 ? (en ? `Hint (-50 pts) · ${left} left` : `تلميح (-50 نقطة) · باقي ${left}`) : (en ? 'No hints left' : 'خلصت التلميحات');
    btn.disabled = left <= 0 || state.hintBusy || state.nextBusy;
    btn.style.opacity = left <= 0 ? '0.55' : '';
  }
  function hintStoreKey() {
    return 'sullam_hint_' + (state.verifierRoundId || state.mode) + '_' + (state.question ? state.question.id : ''); // per-question: golden next must not carry stale hint
  }
  function persistHint(text) {
    try { sessionStorage.setItem(hintStoreKey(), JSON.stringify({ text, hintsUsed: state.hintsUsed, hinted: [...state.hinted] })); } catch (e) {}
  }
  function restoreHint() {
    try {
      const raw = sessionStorage.getItem(hintStoreKey());
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && saved.text) {
        $('hint-box').textContent = saved.text;
        $('hint-box').classList.remove('hidden');
        (saved.hinted || []).forEach((i) => state.hinted.add(i));
        if (Number(saved.hintsUsed) > state.hintsUsed) state.hintsUsed = Number(saved.hintsUsed);
      }
    } catch (e) {}
    updateHintLabel();
  }
  let dailyBusy = false;
  function updateDailyCard() {
    const badge = $('home-daily-badge'); const cta = $('home-daily-cta'); const card = $('go-daily');
    if (!badge) return;
    const done = getDailyDone();
    const mp = window.SullamMultiplayer;
    const authState = mp && mp.authState ? mp.authState() : 'none';
    const en = localStorage.getItem('sullam_lang') === 'en';
    if (dailyBusy) { badge.textContent = en ? 'Opening challenge…' : 'جارٍ فتح التحدي…'; if (cta) cta.textContent = en ? 'Wait a moment…' : 'انتظر لحظة…'; }
    else if (done) { badge.textContent = en ? `Done · new question at midnight Baghdad (in ${formatDailyRenewal(getDailyWindow().msUntilNext)})` : `أكملته · سؤال جديد منتصف الليل بتوقيت بغداد (بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)})`; if (cta) cta.textContent = en ? 'See your result & rank' : 'شوف نتيجتك وترتيبك'; }
    else if (authState === 'guest') { badge.textContent = en ? 'Verified email only' : 'للإيميل المؤكد فقط'; if (cta) cta.textContent = en ? 'Sign in with email to play' : 'سجل بالإيميل حتى تلعب'; }
    else if (authState === 'unverified') { badge.textContent = en ? 'Verify your email first' : 'أكد إيميلك أول'; if (cta) cta.textContent = en ? 'Verify your email to play' : 'أكد إيميلك حتى تلعب'; }
    else if (authState === 'none') { badge.textContent = en ? 'Sign in first' : 'سجل دخولك أول'; if (cta) cta.textContent = en ? 'Enter challenge' : 'ادخل التحدي'; }
    else { badge.textContent = en ? `Available · renews at midnight Baghdad (in ${formatDailyRenewal(getDailyWindow().msUntilNext)})` : `متاح · يتجدد منتصف الليل بتوقيت بغداد (بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)})`; if (cta) cta.textContent = en ? 'Enter challenge' : 'ادخل التحدي'; }
    if (card) { card.setAttribute('aria-busy', dailyBusy ? 'true' : 'false'); card.style.opacity = dailyBusy ? '0.7' : ''; }
  }

  function safeParseSet(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed
        .filter((v) => typeof v === 'string' && v.length <= 80)
        .slice(-1000));
    } catch (e) {
      return new Set();
    }
  }

  function toList(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw.filter((v) => v !== null && v !== undefined);
    if (typeof raw === 'object') {
      return Object.entries(raw)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => (typeof v === 'object' && !Array.isArray(v) ? { ...v, _key: k } : v));
    }
    return [];
  }

  function normalizeQuestion(raw, fallbackKey) {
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

    // Trust an explicit valid lang; infer from title script only if absent.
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

  function sanitizeIcon(icon) {
    const fallback = '<circle cx="12" cy="12" r="9"/>';
    const raw = String(icon || '').trim();
    if (!raw || raw.length > 600) return fallback;
    if (/<(script|animate|a|image|use|foreignObject)|on\w+\s*=|href|javascript:|url\(/i.test(raw)) return fallback;
    const tags = raw.match(/<\/?([a-zA-Z]+)/g) || [];
    const allowed = ['circle','path','rect','polygon','line','polyline','ellipse'];
    if (!tags.length || tags.some((t) => !allowed.includes(t.replace(/[<\/]/g, '').toLowerCase()))) return fallback;
    return raw;
  }

  function normalizeCategory(raw, fallbackKey) {
    if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) return null;
    return {
      id: String(raw.id || fallbackKey || '').trim(),
      name: String(raw.name).trim(),
      color: ['var(--accent)','var(--accent-2)','var(--brass)','var(--sage)'].includes(String(raw.color || '').trim()) ? String(raw.color).trim() : 'var(--accent-2)',
      icon: sanitizeIcon(raw.icon),
      order: typeof raw.order === 'number' ? raw.order : Number(raw.order) || 999,
    };
  }

  /* -------------------------------------------------------------------
     STATE
     ------------------------------------------------------------------- */
  const state = {
    mode: 'home', // 'solo' | 'daily' | 'speed' | 'room'
    category: 'gen',
    playerName: (() => { try { return localStorage.getItem('sullam_name') || 'لاعب'; } catch (e) { return 'لاعب'; } })(),
    seen: safeParseSet('sullam_seen'),
    question: null,
    found: new Set(),
    hinted: new Set(),
    attempts: 5,
    score: 0,
    active: false,
    roomCode: null,
    rivals: [],
    rivalTimer: null,
    speedTimer: null,
    speedEndAt: 0,
    speedTimeLeft: 60,
    speedDuration: 60,
    lastSpeedQId: '',
    speedRun: null, // { usedIds:Set, questionsDone, correctItems, level }
    combo: 0,
    hintsUsed: 0,
    roomEndsAt: 0,
    roomDuration: 90,
    roomVisibility: 'private',
    roomTimer: null,
    roomPlayers: {},
    myUid: '',
    dailyWindowId: '',
    dailyDate: '',
    dailyQuestionId: '',
    dailyClaimId: '',
    verifierRoundId: '',
    finishedRoundId: '',
    resultToken: '',
    finishBusy: false,
    startBusy: false,
    hintBusy: false,
    sessionGen: 0, // bumped on sign-out/switch; stale async work aborts
    serverClockOffset: 0, // serverNow - Date.now(), for Golden timer
    finishFailed: false,
  };

  const saveSeen = () => {
    try { localStorage.setItem('sullam_seen', JSON.stringify([...state.seen].slice(-1000))); } catch (e) {}
  };

  function getBaghdadDate() {
    const b = new Date(Date.now() + 3 * 3600 * 1000);
    return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}-${String(b.getUTCDate()).padStart(2, '0')}`;
  }

  function getDailyChallengeNumber() {
    const epochMs = Date.parse('2026-12-24T00:00:00Z');
    const todayMs = Date.parse(`${getBaghdadDate()}T00:00:00Z`);
    const diffDays = Math.floor((todayMs - epochMs) / 86400000);
    return Math.max(1, diffDays + 1);
  }

  function getCleanShareUrl() {
    return location.protocol && location.protocol.startsWith('http')
      ? `${location.origin}${location.pathname}`
      : '';
  }

  function buildRetentionSlots(total, foundSet, hintedSet) {
    return Array.from({ length: total }, (_, i) => {
      if (foundSet.has(i)) return hintedSet.has(i) ? 'hint' : 'correct';
      return 'empty';
    });
  }

  // Daily challenge renews every 24 hours at Baghdad midnight.
  // Window id keeps the -0 suffix for RTDB rules/regex compatibility.
  function getDailyWindow() {
    const baghdad = new Date(Date.now() + 3 * 3600 * 1000);
    const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth()+1).padStart(2,'0')}-${String(baghdad.getUTCDate()).padStart(2,'0')}`;
    const nextDayUtcMs = Date.UTC(
      baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate() + 1, 0, 0, 0
    );
    return {
      id: `${date}-0`,
      date,
      slot: 0,
      msUntilNext: Math.max(0, nextDayUtcMs - baghdad.getTime()),
    };
  }

  function formatDailyRenewal(ms) {
    const totalMins = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    const en = localStorage.getItem('sullam_lang') === 'en';
    if (en) return h > 0 ? `${h}h ${m}m` : `${m}m`;
    return h > 0 ? `${h}س ${m}د` : `${m}د`;
  }

  function getDailyDone() {
    try {
      const r = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
      if (!r) return null;
      const win = getDailyWindow();
      if (r.windowId) return r.windowId === win.id ? r : null;
      // Legacy daily record: lock only the current day.
      return r.date === win.date ? { ...r, windowId: win.id } : null;
    } catch (e) {
      return null;
    }
  }

  /* -------------------------------------------------------------------
     DAILY CHALLENGE LEADERBOARD
     (Firebase RTDB: /leaderboardChallenge/{windowId}/{uid}, create-only,
      registered players only, name from profile — see js/multiplayer.js)
     ------------------------------------------------------------------- */
  function sanitizeLbName(raw) {
    // RTDB rules measure .length in UTF-16 units: slice by units (never
    // splitting a surrogate pair) so emoji names pass client AND rules.
    let out = String(raw || '').normalize('NFKC')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (out.length > 40) { out = out.slice(0, 40); if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1); }
    return out.trim();
  }

  async function fetchChallengeLeaderboard(windowId) {
    if (window.SullamMultiplayer && window.SullamMultiplayer.fetchChallengeLeaderboard) {
      return window.SullamMultiplayer.fetchChallengeLeaderboard(windowId);
    }
    return { ok: false, reason: 'offline', rows: [], myUid: '' };
  }

  function renderLbRowsHtml(res, highlightId) {
    if (!res.ok) {
      if (res.reason === 'offline') {
        return '<p class="text-xs text-center text-[var(--ink-muted)] py-3">الربط الأونلاين غير مفعّل حالياً.</p>';
      }
      return '<p class="text-xs text-center text-[var(--accent)] font-semibold py-3">تعذر تحميل الترتيب حالياً — تأكد من الاتصال بالإنترنت.</p>';
    }
    if (!res.rows.length) {
      return '<p class="text-xs text-center text-[var(--ink-muted)] py-3">لا توجد نتائج مسجّلة بهذه الفترة بعد — كن أول متصدر!</p>';
    }
    return `<div class="space-y-1.5 mt-2">${res.rows.map((r, i) => {
      const rankTxt = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
      const isMe = highlightId && r._key === highlightId;
      const streakBadge = r.streak > 0
        ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-[#FFF0D4] text-[#9A3412] border border-[#C2410C]/40 font-bold">🔥${r.streak}</span>`
        : '';
      return `
        <div class="lb-row ${isMe ? 'me' : ''} ${i === 0 ? 'top1' : ''}">
          <span class="lb-rank">${rankTxt}</span>
          <span class="lb-name i18n-skip">${escapeHtml(r.name)}</span>${isMe ? '<span class="text-[10px] text-[var(--accent-2)]">(أنت)</span>' : ''}
          <div class="lb-meta">
            ${streakBadge}
            <span class="text-[var(--ink-muted)]">${r.found}/${r.total}</span>
            <span class="lb-score">${r.score}</span>
          </div>
        </div>
      `;
    }).join('')}</div>`;
  }

  // Submit the finished Daily result to the challenge board. Sets the local
  // submitted flag only after the server confirms (or an own entry exists).
  let challengeSubmitting = false;
  async function submitChallengeScore(done) {
    if (challengeSubmitting || !done) return null;
    if (!window.SullamMultiplayer || !window.SullamMultiplayer.submitChallengeResult) return null;
    challengeSubmitting = true;
    // Uid guard (v118): an account switch mid-submit must not write the
    // old account's result into the new account's local done/dailyLock.
    const uid0 = window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '';
    try {
      const ret = getRetention();
      const retState = ret && typeof ret.getState === 'function' ? ret.getState() : null;
      const res = await window.SullamMultiplayer.submitChallengeResult({
        ...done,
        streak: Math.max(0, Math.min(3650, Math.round(Number(retState && retState.streak) || 0))),
      });
      if (!uid0 || !window.SullamMultiplayer.getUid || window.SullamMultiplayer.getUid() !== uid0) return null;
      if (res && res.ok) {
        let current = null;
        try { current = JSON.parse(localStorage.getItem('sullam_daily') || 'null'); } catch (e) {}
        const updated = { ...done, ...(current && current.windowId === done.windowId ? current : {}), submittedLb: true, lbBoard: 'challenge', lbEntryId: res.uid, lbName: res.name };
        try { localStorage.setItem('sullam_daily', JSON.stringify(updated)); } catch (e) {}
        // Carry submittedLb into dailyLock for cross-device needsRecord (v112).
        if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(updated);
        return updated;
      }
      return null;
    } finally {
      challengeSubmitting = false;
    }
  }

  async function renderDailyLeaderboardCard(done) {
    const host = $('daily-leaderboard-card');
    if (!host) return;
    const windowId = (done && done.windowId) || getDailyWindow().id;
    // Only a submission to the new uid-keyed board counts; a legacy
    // free-text submission must not claim registration here.
    const submitted = Boolean(done && done.submittedLb && done.lbBoard === 'challenge');
    const isGuest = !window.SullamMultiplayer || window.SullamMultiplayer.isGuest();

    let submitBlock = '';
    if (done && submitted) {
      submitBlock = `
        <div class="text-xs font-bold text-[var(--sage)] bg-[var(--sage)]/10 border border-dashed border-[var(--sage)] rounded-lg px-3 py-2 mb-2.5 text-center">
          ✓ نتيجتك مسجّلة بهذه الفترة باسم «<span class="i18n-skip">${escapeHtml(done.lbName || 'لاعب')}</span>»
        </div>
      `;
    } else if (done && done.unknown) {
      submitBlock = '<p class="text-[11px] font-bold mb-2 text-center text-[var(--ink-muted)]">نتيجتك مو محفوظة على هذا الجهاز، فما نگدر نرسلها للوحة من هنا.</p>';
    } else if (done && isGuest) {
      submitBlock = '<p class="text-[11px] font-bold mb-2 text-center text-[var(--ink-muted)]">لوحة تحدي اليوم للمسجلين فقط.</p>';
    } else if (done) {
      submitBlock = `
        <button id="lb-submit-btn" type="button" class="sketch-btn btn-blue w-full px-3.5 py-2 text-xs mb-2">أرسل نتيجتي للوحة تحدي اليوم</button>
        <p id="lb-submit-msg" class="hidden text-[11px] font-bold mb-2 text-center"></p>
      `;
    }

    host.innerHTML = `
      <div class="flex items-center justify-between gap-2 mb-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-hand text-xl font-bold leading-none">🏆 متصدرو تحدي اليوم</span>
          <span class="text-[10px] font-mono text-[var(--ink-muted)]">${escapeHtml(windowId)}</span>
        </div>
        <button id="btn-lb-refresh" type="button" class="sketch-btn btn-paper px-2.5 py-1 text-[11px] shrink-0">تحديث</button>
      </div>
      ${submitBlock}
      <div id="lb-rows-wrap"><p class="text-xs text-center text-[var(--ink-muted)] py-3">جارٍ تحميل الترتيب...</p></div>
    `;

    const loadRows = async () => {
      const wrap = $('lb-rows-wrap');
      if (!wrap) return;
      wrap.innerHTML = '<p class="text-xs text-center text-[var(--ink-muted)] py-3">جارٍ تحميل الترتيب...</p>';
      const res = await fetchChallengeLeaderboard(windowId);
      const latestDone = getDailyDone() || done;
      const highlight = (latestDone && latestDone.lbBoard === 'challenge' && latestDone.lbEntryId)
        || res.myUid || '';
      if ($('lb-rows-wrap')) $('lb-rows-wrap').innerHTML = renderLbRowsHtml(res, highlight);
    };

    const refBtn = $('btn-lb-refresh');
    if (refBtn) refBtn.addEventListener('click', () => { loadRows(); });

    const submitBtn = $('lb-submit-btn');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        const msg = $('lb-submit-msg');
        submitBtn.disabled = true;
        submitBtn.textContent = 'جارٍ الإرسال...';
        const currentDone = getDailyDone() || done;
        const updated = await submitChallengeScore(currentDone);
        if (updated) {
          Sound.correct(1);
          toast('تم تسجيل نتيجتك في لوحة تحدي اليوم! 🏆');
          renderDailyLeaderboardCard(updated);
        } else {
          if (msg) {
            msg.textContent = 'تعذر تسجيل النتيجة حالياً — تأكد من الاتصال وحاول مرة ثانية.';
            msg.className = 'text-[11px] font-bold mb-2 text-center text-[var(--accent)]';
          }
          submitBtn.disabled = false;
          submitBtn.textContent = 'أرسل نتيجتي للوحة تحدي اليوم';
        }
      });
    }

    await loadRows();
  }

  async function openLeaderboardModal() {
    const modal = $('modal-leaderboard');
    const body = $('modal-lb-body');
    const dateEl = $('modal-lb-date');
    if (!modal || !body) return;
    const windowId = getDailyWindow().id;
    if (dateEl) dateEl.textContent = windowId;
    body.innerHTML = '<p class="text-xs text-center text-[var(--ink-muted)] py-5">جارٍ تحميل ترتيب تحدي اليوم...</p>';
    modal.classList.remove('hidden');
    const done = getDailyDone();
    const res = await fetchChallengeLeaderboard(windowId);
    const highlight = (done && done.lbBoard === 'challenge' && done.lbEntryId) || res.myUid || '';
    body.innerHTML = renderLbRowsHtml(res, highlight);
  }

  function getDbBaseUrl() {
    const configured = (Config.online && Config.online.firebaseDbUrl) ||
      (Config.firebase && Config.firebase.databaseURL) ||
      '';
    return String(configured).replace(/\/+$/, '');
  }

  /* -------------------------------------------------------------------
     SPEED MODE (الدقيقة الذهبية — 60 ثانية، مؤقت وحالة معزولة تماماً)
     ------------------------------------------------------------------- */
  const SPEED_DURATION_SECS = 60;
  const SPEED_BEST_KEY = 'sullam_speed_best';

  function getSpeedBest() {
    try {
      const r = JSON.parse(localStorage.getItem(SPEED_BEST_KEY) || 'null');
      if (!r || typeof r !== 'object' || !Number.isFinite(Number(r.score))) return null;
      return {
        score: Math.max(0, Math.min(600, Math.round(Number(r.score) || 0))),
        found: Math.max(0, Math.min(60, Math.round(Number(r.found) || 0))),
        total: Math.max(0, Math.min(100, Math.round(Number(r.total) || 0))),
        timeLeft: Math.max(0, Math.min(60, Math.round(Number(r.timeLeft) || 0))),
        won: Boolean(r.won),
        updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : 0,
      };
    } catch (e) {
      return null;
    }
  }

  function saveSpeedBest(entry) {
    const prev = getSpeedBest();
    const isBetter = !prev
      || entry.score > prev.score
      || (entry.score === prev.score && entry.timeLeft > (prev.timeLeft || 0));
    if (isBetter) {
      try { localStorage.setItem(SPEED_BEST_KEY, JSON.stringify(entry)); } catch (e) {}
      return { best: entry, isNewBest: true };
    }
    return { best: prev, isNewBest: false };
  }

  function updateHomeSpeedBadge() {
    const el = $('home-speed-best');
    if (!el) return;
    const best = getSpeedBest();
    el.textContent = best ? `أعلى: ${best.score}` : '60 ثانية';
  }

  function stopSpeedTimer() {
    if (state.speedTimer) {
      clearInterval(state.speedTimer);
      state.speedTimer = null;
    }
    state.speedEndAt = 0;
  }

  function renderSpeedTimer(remainingMs) {
    const wrap = $('speed-timer-wrap');
    const txt = $('speed-time-text');
    const fill = $('speed-bar-fill');
    if (!wrap || !txt || !fill) return;
    const totalMs = state.speedDuration * 1000;
    const clamped = Math.max(0, Math.min(totalMs, remainingMs));
    const secs = Math.ceil(clamped / 1000);
    state.speedTimeLeft = secs;
    txt.textContent = (localStorage.getItem('sullam_lang') === 'en') ? `${secs}s` : `${secs} ث`;
    fill.style.width = `${(clamped / totalMs) * 100}%`;
    wrap.classList.toggle('urgent', secs <= 10);
  }

  function startSpeedTimer() {
    stopSpeedTimer();
    state.speedDuration = SPEED_DURATION_SECS;
    state.speedTimeLeft = SPEED_DURATION_SECS;
    state.speedEndAt = Date.now() + SPEED_DURATION_SECS * 1000;
    renderSpeedTimer(SPEED_DURATION_SECS * 1000);
    state.speedTimer = setInterval(() => {
      if (!state.active || state.mode !== 'speed') {
        stopSpeedTimer();
        return;
      }
      const remainingMs = Math.max(0, state.speedEndAt - Date.now());
      renderSpeedTimer(remainingMs);
      if (remainingMs <= 0) {
        stopSpeedTimer();
        state.speedTimeLeft = 0;
        Sound.wrong();
        const ret = getRetention();
        if (ret) ret.onWrongAnswer();
        finishSpeedRun();
      }
    }, 200);
  }

  // Golden Minute: keep answering question after question until 60s end.
  // Wrong answers cost no time. Difficulty rises as more is solved:
  // questions whose items have fewer aliases are treated as harder.
  function speedQuestionDifficulty(q) {
    if (typeof q.difficulty === 'number') return q.difficulty;
    const items = q.items || [];
    if (!items.length) return 0;
    const avgAliases = items.reduce((sum, it) => sum + ((it.aliases || []).length), 0) / items.length;
    return -avgAliases;
  }

  function byLang(list) {
    const lang = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar';
    const filtered = list.filter((q) => (q.lang || 'ar') === lang);
    return filtered;
  }

  function pickSpeedQuestion() {
    const pool = byLang(QUESTION_BANK.length ? QUESTION_BANK : DAILY_QUESTIONS);
    if (!pool.length) return null;
    const run = state.speedRun;
    let candidates = pool.filter((q) => !run.usedIds.has(q.id));
    if (!candidates.length) {
      run.usedIds.clear();
      candidates = pool.filter((q) => q.id !== state.lastSpeedQId);
      if (!candidates.length) candidates = pool;
    }
    const sorted = [...candidates].sort(
      (a, b) => speedQuestionDifficulty(a) - speedQuestionDifficulty(b)
    );
    // Level 0 picks from the easiest third; each level shifts the window harder.
    const third = Math.max(1, Math.floor(sorted.length / 3));
    const start = Math.min(sorted.length - third, run.level * third);
    const windowQs = sorted.slice(start, start + third);
    const q = windowQs[Math.floor(Math.random() * windowQs.length)];
    run.usedIds.add(q.id);
    state.lastSpeedQId = q.id;
    return q;
  }

  async function startSpeedRound() {
    if (verifierOn()) { startServerRound('speed'); return; }
    if (!(await ensureDataReady())) return;
    state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0 };
    state.score = 0;
    const q = pickSpeedQuestion();
    if (!q) {
      toast('لا توجد أسئلة متاحة حالياً');
      return;
    }
    loadQuestion(q, 'speed');
  }

  function advanceSpeedRun() {
    const run = state.speedRun;
    if (!run) return;
    run.questionsDone += 1;
    run.correctItems += state.found.size;
    run.level = Math.min(2, Math.floor(run.correctItems / 10));
    const q = pickSpeedQuestion();
    if (!q) {
      finishSpeedRun();
      return;
    }
    toast(`السؤال التالي! أكملت ${run.questionsDone} — المستوى ${run.level + 1}`);
    loadQuestion(q, 'speed', { keepScore: true, keepTimer: true });
  }

  // Recorded-rounds list is per-uid (v116): the shared list let one
  // account's recorded round suppress another account's recording on
  // the same device. Legacy shared key is dropped, never adopted —
  // server token single-use + dailyLock flag cover re-recording.
  function recordedKey() {
    const uid = window.SullamMultiplayer && window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '';
    try { localStorage.removeItem('sullam_recorded_rounds'); } catch (e) {}
    return uid ? `sullam_recorded_rounds:${uid}` : '';
  }
  function isRoundRecorded(roundId) {
    const key = recordedKey(); if (!key || !roundId) return false;
    try { return JSON.parse(localStorage.getItem(key) || '[]').includes(roundId); } catch (e) { return false; }
  }
  function markRoundRecorded(roundId) {
    const key = recordedKey(); if (!key || !roundId) return;
    try {
      const recorded = JSON.parse(localStorage.getItem(key) || '[]');
      if (!recorded.includes(roundId)) localStorage.setItem(key, JSON.stringify([...recorded, roundId].slice(-50)));
    } catch (e) {}
  }
  function recordAndMark(mode, score, found, roundId) {
    const token = roundId && roundId === state.finishedRoundId ? state.resultToken : '';
    if (!window.SullamMultiplayer) return;
    const gen = state.sessionGen;
    Promise.resolve(window.SullamMultiplayer.recordResult(mode, score, found, roundId, { token })).then((ok) => {
      if (!ok || !roundId || gen !== state.sessionGen) return;
      try {
        markRoundRecorded(roundId);
        // Daily: stamp recorded on the lock too, so needsRecord recovery
        // on another device sees it and does not re-finish/re-credit (v112).
        if (mode === 'daily') {
          const done = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
          if (done && done.windowId) {
            const updated = { ...done, recorded: true };
            localStorage.setItem('sullam_daily', JSON.stringify(updated));
            if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(updated);
          }
        }
      } catch (e) {}
    }).catch(() => {});
  }
  function finishSpeedRun(opts = {}) {
    if (state.verifierRoundId && !opts.serverDone) { finishServerSpeed(); return; }
    if (!state.active && !state.speedRun) return;
    const run = state.speedRun || { questionsDone: 0, correctItems: 0, level: 0 };
    const totalCorrect = run.correctItems + state.found.size;
    const totalQuestions = run.questionsDone + 1;
    state.active = false;
    stopSpeedTimer();
    clearInterval(state.rivalTimer);
    clearInterval(state.roomTimer);
    if (state.mode === 'room' && window.SullamMultiplayer) window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, true);
    renderLadder(true);
    const { best, isNewBest } = saveSpeedBest({
      score: state.score,
      found: totalCorrect,
      total: totalQuestions,
      timeLeft: 0,
      won: false,
      updatedAt: Date.now(),
    });
    updateHomeSpeedBadge();
    const ret = getRetention();
    if (isNewBest && ret) ret.launchConfetti();
    const extraNote = $('end-extra-note');
    if (extraNote) {
      extraNote.textContent = `أكملت ${totalQuestions} سؤال وجمعت ${totalCorrect} إجابة صحيحة • ${isNewBest ? 'رقم قياسي جديد!' : 'أعلى رقم لك:'} ${best.score} نقطة`;
      extraNote.classList.remove('hidden');
    }
    const endNextBtn = $('btn-end-next');
    if (endNextBtn) endNextBtn.textContent = opts.noRecord ? 'إعادة حفظ النتيجة' : 'جولة سرعة جديدة';
    $('end-kicker').textContent = 'انتهت الدقيقة الذهبية';
    $('end-title').textContent = totalCorrect >= 20 ? 'سرعة رهيبة!' : 'محاولة حلوة';
    $('end-score').textContent = String(state.score);
    $('end-found').textContent = `${totalCorrect}`;
    state.speedRun = null;
    if (!opts.noRecord) recordAndMark('speed', state.score, totalCorrect, opts.recordRoundId || '');
    window.__sullamResultReview = true; // closing the modal to review the ladder must not let an SW update reload yank it (v117)
    $('modal-end').classList.remove('hidden');
  }

  let currentScreen = 'screen-home';
  let navFromPop = false;
  function showScreen(id) {
    if (id !== currentScreen && !navFromPop) {
      try { history.pushState({ sullamScreen: id }, '', location.pathname + location.search); } catch (e) {}
    }
    currentScreen = id;
    if (id !== 'screen-play') { window.__sullamInGame = false; window.__sullamResultReview = false; }
    if (window.__sullamScreenReady) { if (id === 'screen-home') Sound.exit(); else Sound.enter(); }
    clearInterval(state.rivalTimer);
    // Keep the Golden Minute clock running while advancing between questions.
    if (!(id === 'screen-play' && state.mode === 'speed' && state.speedRun && state.speedEndAt > Date.now())) {
      stopSpeedTimer();
    }
    ['screen-home', 'screen-categories', 'screen-friends', 'screen-play'].forEach((s) => {
      $(s).classList.toggle('active', s === id);
    });
    if (id === 'screen-home') {
      updateDailyCard();
      updateHomeSpeedBadge();
      const ret = getRetention();
      if (ret) ret.renderStatusBar();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* -------------------------------------------------------------------
     DATA LOADING (Firebase Realtime DB first, local /data/*.json fallback)
     ------------------------------------------------------------------- */
  async function fetchJsonSafe(url, timeoutMs = 5500) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function loadGameData() {
    const banner = $('data-error-banner');
    if (window.SullamVerifier && window.SullamVerifier.enabled()) {
      // Verified path: titles only. Answers/aliases/facts never download.
      try {
        const [catsRaw, titles] = await Promise.all([
          fetchJsonSafe(Config.dataPaths.categories),
          window.SullamVerifier.titles(),
        ]);
        CATEGORIES = toList(catsRaw).map((c) => normalizeCategory(c, c && c._key)).filter(Boolean)
          .sort((a, b) => a.order - b.order);
        const toPlaceholder = (pub) => ({
          id: pub.id, category: pub.category, lang: pub.lang, title: pub.title, date: '',
          items: (pub.ranks || []).map((rank) => ({ rank, name: '', aliases: [], fact: '' })),
          validPool: [],
        });
        QUESTION_BANK = (titles.questions || []).map(toPlaceholder);
        DAILY_QUESTIONS = (titles.daily || []).map(toPlaceholder)
          .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
        if (!CATEGORIES.length || !QUESTION_BANK.length) throw new Error('titles_empty');
        dataLoaded = true;
        populateSuggestCategories();
        if (banner) banner.classList.add('hidden');
        handleInviteLinkFromUrl();
      } catch (e) {
        if (banner) banner.classList.remove('hidden');
        toast('تعذر تحميل الأسئلة حالياً — تأكد من الاتصال بالإنترنت');
      }
      return;
    }
    const dbUrl = getDbBaseUrl();
    let catsRaw = null;
    let qsRaw = null;
    let dailyRaw = null;
    let usingFirebase = false;

    if (dbUrl && dbUrl.startsWith('https://')) {
      const [fbCats, fbQs, fbDaily] = await Promise.all([
        fetchJsonSafe(`${dbUrl}/categories.json`),
        fetchJsonSafe(`${dbUrl}/questions.json`),
        fetchJsonSafe(`${dbUrl}/daily.json`),
      ]);
      if (fbCats && toList(fbCats).length) { catsRaw = fbCats; usingFirebase = true; }
      if (fbQs && toList(fbQs).length) { qsRaw = fbQs; usingFirebase = true; }
      if (fbDaily && toList(fbDaily).length) { dailyRaw = fbDaily; usingFirebase = true; }
    }

    // Fallback to local static JSON for any missing collection
    const fallbackTasks = [];
    if (!catsRaw) fallbackTasks.push(fetchJsonSafe(Config.dataPaths.categories).then((d) => { catsRaw = d; }));
    if (!qsRaw) fallbackTasks.push(fetchJsonSafe(Config.dataPaths.questions).then((d) => { qsRaw = d; }));
    if (!dailyRaw) fallbackTasks.push(fetchJsonSafe(Config.dataPaths.daily).then((d) => { dailyRaw = d; }));
    if (fallbackTasks.length) await Promise.all(fallbackTasks);

    const parsedCats = toList(catsRaw)
      .map((c) => normalizeCategory(c, c && c._key))
      .filter(Boolean)
      .sort((a, b) => a.order - b.order);

    const parsedQs = toList(qsRaw)
      .map((q) => normalizeQuestion(q, q && q._key))
      .filter(Boolean);

    const parsedDaily = toList(dailyRaw)
      .map((q) => normalizeQuestion(q, q && q._key))
      .filter(Boolean);

    if (!parsedCats.length || (!parsedQs.length && !parsedDaily.length)) {
      if (banner) banner.classList.remove('hidden');
      toast('تعذر تحميل الأسئلة حالياً — تأكد من الاتصال بالإنترنت');
      return;
    }

    CATEGORIES = parsedCats;
    QUESTION_BANK = parsedQs;
    try {
      const enQs = await fetchJsonSafe('./data/questions-en.json');
      if (enQs) { const have = new Set(QUESTION_BANK.map((q) => q.id)); QUESTION_BANK = QUESTION_BANK.concat(toList(enQs).map((x) => normalizeQuestion(x, x && x._key)).filter((q) => q && !have.has(q.id))); }
    } catch (e) {}
    DAILY_QUESTIONS = parsedDaily;
    try {
      const staticDaily = await fetchJsonSafe(Config.dataPaths.daily);
      if (staticDaily) { const haveD = new Set(DAILY_QUESTIONS.map((q) => q.id)); DAILY_QUESTIONS = DAILY_QUESTIONS.concat(toList(staticDaily).map((x) => normalizeQuestion(x, x && x._key)).filter((q) => q && !haveD.has(q.id))); }
    } catch (e) {}
    // Deterministic Daily pool order on every client (same question per slot).
    DAILY_QUESTIONS.sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
    buildUniverse([...QUESTION_BANK, ...DAILY_QUESTIONS]);
    dataLoaded = true;

    populateSuggestCategories();

    if (banner) banner.classList.add('hidden');
    if (usingFirebase) {
      if ($('fb-dot')) $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
    }
    handleInviteLinkFromUrl();
  }

  let dataLoadPromise = null;
  async function ensureDataReady() {
    if (dataLoaded) return true;
    toast('الأسئلة قيد التحميل...');
    if (!dataLoadPromise) dataLoadPromise = loadGameData().finally(() => { dataLoadPromise = null; });
    await Promise.race([dataLoadPromise, new Promise((r) => setTimeout(r, 9000))]);
    if (!dataLoaded) {
      toast('تعذر تحميل الأسئلة — تأكد من الإنترنت وحاول مرة ثانية');
      return false;
    }
    return true;
  }

  /* -------------------------------------------------------------------
     RENDERING
     ------------------------------------------------------------------- */
  let categoryGridLang = '';
  function renderCategoryGrid() {
    const grid = $('category-grid');
    grid.textContent = '';
    // Session language (v119), not stored pref: counts must follow the
    // toggle / room language actually on screen.
    const lang = (window.SullamI18n && window.SullamI18n.getLang)
      ? window.SullamI18n.getLang()
      : (localStorage.getItem('sullam_lang') || 'ar');
    categoryGridLang = lang;
    CATEGORIES.forEach((cat) => {
      const count = QUESTION_BANK.filter((q) => q.category === cat.id && (q.lang || 'ar') === lang).length;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'sketch-card sketch-card-hover p-4 text-center flex flex-col items-center justify-center gap-2.5 min-h-[132px]';
      card.innerHTML = `
        <div class="w-11 h-11 rounded-xl border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center" style="color:${escapeHtml(cat.color)}">
          <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${cat.icon}</svg>
        </div>
        <div class="font-bold text-sm leading-snug">${escapeHtml(cat.name)}</div>
        <div class="text-[11px] text-[var(--ink-muted)]">${count} سؤال</div>
      `;
      card.addEventListener('click', () => {
        if (!count) { toast('ما متوفرة أسئلة بهذا القسم بهذه اللغة بعد'); return; }
        state.category = cat.id;
        pickNextSolo();
      });
      grid.appendChild(card);
    });
  }

  function renderDots() {
    const w = $('attempts-dots');
    w.textContent = '';
    for (let i = 0; i < 5; i++) {
      const on = i < state.attempts;
      const d = document.createElement('span');
      d.className = `w-3.5 h-3.5 rounded-full border-2 transition-all ${on ? 'bg-[var(--accent)] border-[var(--border)] scale-100' : 'bg-transparent border-[var(--ink-muted)]/40 scale-90'}`;
      w.appendChild(d);
    }
  }

  function renderLadder(revealAll = false) {
    const el = $('ladder');
    el.textContent = '';
    state.question.items.forEach((it, idx) => {
      const found = state.found.has(idx);
      const step = document.createElement('div');
      step.className = 'sullam-step';
      if (found) step.classList.add('revealed');
      else if (revealAll) step.classList.add('missed');

      const ptsLabel = idx === 0 ? '+30' : idx === 1 ? '+20' : '+10';
      const titleText = (found || revealAll) && it.name ? escapeHtml(it.name) : found ? 'إجابة صحيحة' : '— — —';
      const factHtml = (found || revealAll) && it.fact
        ? `<div class="i18n-skip text-[11px] opacity-80 truncate">${escapeHtml(it.fact)}</div>`
        : '';

      step.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <span class="w-7 h-7 rounded-md border border-current flex items-center justify-center font-hand font-bold text-sm shrink-0 ${found ? 'bg-[#FAF5EB] text-[#2B2620]' : 'bg-[var(--bg-soft)]'}">${it.rank}</span>
          <div class="min-w-0">
            <div class="i18n-skip font-bold text-sm sm:text-base truncate">${titleText}</div>
            ${factHtml}
          </div>
        </div>
        <span class="text-xs font-bold opacity-85 shrink-0">${found ? 'صح ✓' : revealAll ? 'فاتتك' : ptsLabel}</span>
      `;
      el.appendChild(step);
    });
  }

  function setFeedback(text, kind) {
    const box = $('feedback-note');
    box.textContent = text;
    const cls = {
      ok: 'border-[var(--sage)] text-[var(--sage)] bg-[var(--sage)]/10',
      bad: 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10',
      warn: 'border-[var(--amber)] text-[var(--amber)] bg-[var(--amber)]/10',
    }[kind];
    box.className = `mt-3 max-w-xl mx-auto text-center text-xs sm:text-sm font-bold px-3.5 py-2 rounded-xl border-2 border-dashed ${cls}`;
  }

  function buildDailyChart(myScore) {
    // Honest player-only state: no invented distribution. A real chart can
    // be derived later from leaderboardChallenge once enough results exist.
    const score = Math.max(0, Math.min(130, Math.round(Number(myScore) || 0)));
    const pct = Math.round((score / 130) * 100);
    return `<div class="text-center py-2">
      <p class="text-xs font-bold mb-2">نتيجتك: ${score} من 130 نقطة</p>
      <div class="h-3 rounded-full bg-[var(--bg-paper)] border border-[var(--border)] overflow-hidden max-w-[320px] mx-auto">
        <div class="h-full rounded-full" style="width:${pct}%;background:var(--accent)"></div>
      </div>
      <p class="text-[11px] text-[var(--ink-muted)] mt-2">توزيع نتائج اللاعبين يظهر هنا من تتوفر بيانات حقيقية كافية.</p>
    </div>`;
  }

  /* -------------------------------------------------------------------
     GAMEPLAY
     ------------------------------------------------------------------- */
  function loadQuestion(q, mode, opts = {}) {
    window.__sullamResultReview = false; // a live round replaces any result review (v117)
    if (!opts.keepTimer) stopSpeedTimer();
    clearInterval(state.rivalTimer);
    state.mode = mode;
    state.finishedRoundId = '';
    state.finishFailed = false;
    state.question = q;
    state.verifierRoundId = opts.verifierRoundId || '';
    state.found = new Set();
    state.hinted = new Set();
    state.attempts = 5;
    state.combo = 0;
    if (!(mode === 'speed' && opts.keepTimer)) state.hintsUsed = 0;
    if (!opts.keepScore) state.score = 0;
    state.active = true;

    if (mode === 'solo') {
      state.seen.add(q.id);
      saveSeen();
    }

    if (mode === 'daily') {
      // Capture the window/question at start: finishing after a slot
      // boundary must still lock the window that was actually played.
      const win = getDailyWindow();
      state.dailyWindowId = win.id;
      state.dailyDate = win.date;
      state.dailyQuestionId = q.id;
      // Local claim marker at start (server-side claim needs RTDB rules;
      // this only records that the attempt began in this window).
      try {
        if (!getDailyDone()) {
          const prev = JSON.parse(localStorage.getItem('sullam_daily_claim') || 'null');
          if (!prev || prev.windowId !== win.id) {
            localStorage.setItem('sullam_daily_claim', JSON.stringify({
              windowId: win.id, questionId: q.id, startedAt: Date.now(),
            }));
          }
        }
      } catch (e) {}
    }

    const cat = CATEGORIES.find((c) => c.id === q.category);
    const total = q.items.length;
    $('play-mode-pill').textContent = mode === 'daily' ? 'تحدي اليوم' : mode === 'speed' ? 'الدقيقة الذهبية' : mode === 'room' ? 'غرفة جماعية' : 'اللعب الفردي';
    $('play-back-label').textContent = mode === 'solo' ? 'تغيير القسم' : 'الرئيسية';
    $('q-badge').textContent = mode === 'daily' ? 'اليومي' : (cat ? cat.name : 'عام');
    $('q-title').textContent = q.title;
    $('q-progress-text').textContent = `0 / ${total}`;
    $('score-val').textContent = String(state.score);
    $('guess-input').value = '';
    $('guess-form').classList.remove('hidden'); $('btn-hint').classList.remove('hidden');
    { const gi=$('guess-input'); gi.readOnly=false; const gb=$('btn-guess'); if(gb) gb.disabled=false; }
    $('feedback-note').classList.add('hidden');
    $('hint-box').classList.add('hidden');
    updateHintLabel(); restoreHint();
    $('wrong-wrap').classList.add('hidden');
    $('wrong-list').textContent = '';
    $('daily-done-card').classList.add('hidden');
    if ($('ret-result-card')) $('ret-result-card').innerHTML = '';
    $('btn-new-q').classList.toggle('hidden', mode === 'daily' || mode === 'speed');
    // Golden Minute: no reveal button — revealing must not farm new questions.
    // A question only ends by completing it or exhausting attempts.
    if ($('btn-reveal')) { $('btn-reveal').classList.toggle('hidden', mode === 'speed');
      $('btn-reveal').textContent = mode === 'daily' ? 'استسلام وكشف الإجابات' : mode === 'room' ? 'إنهاء جولتي' : 'استسلام'; }
    window.__sullamInGame = true;
    $('room-live-board').classList.toggle('hidden', mode !== 'room');
    if ($('speed-timer-wrap')) $('speed-timer-wrap').classList.toggle('hidden', mode !== 'speed' && mode !== 'room');
    if ($('daily-leaderboard-card')) $('daily-leaderboard-card').innerHTML = '';

    renderDots();
    renderLadder(false);
    $('modal-end').classList.add('hidden');
    showScreen('screen-play');

    if (mode === 'room') {
      $('active-room-code').textContent = String(state.roomCode).replace(/^(SL)(.+)$/, '$1-$2');
      $('btn-new-q').textContent = 'ريماتش';
      renderRoomBoard();
      startRivals();
      state.roomDuration = Number(opts.timerSecs) || 90;
      startRoomTimer(opts.startedAt);
    } else {
      $('btn-new-q').textContent = 'سؤال غيره';
      clearInterval(state.roomTimer);
      if (mode === 'speed' && !opts.keepTimer) startSpeedTimer();
    }
  }

  function startRoomTimer(startedAt) {
    clearInterval(state.roomTimer);
    const start = Number(startedAt) > 0 ? Number(startedAt) : Date.now();
    state.roomEndsAt = start + state.roomDuration * 1000;
    const tick = () => {
      const leftMs = Math.max(0, state.roomEndsAt - Date.now());
      const left = Math.ceil(leftMs / 1000);
      const en = localStorage.getItem('sullam_lang') === 'en';
      const el = $('room-timer');
      if (el) el.textContent = en ? left + 's' : left + ' ث';
      const txt = $('speed-time-text');
      const fill = $('speed-bar-fill');
      const wrap = $('speed-timer-wrap');
      if (txt) txt.textContent = en ? left + 's' : left + ' ث';
      if (fill) fill.style.width = Math.min(100, (leftMs / (state.roomDuration * 1000)) * 100) + '%';
      if (wrap) wrap.classList.toggle('urgent', left <= 10);
      if (left <= 0 && state.active && state.mode === 'room') {
        clearInterval(state.roomTimer);
        toast('انتهى وقت الجولة');
        if (state.verifierRoundId) finishServerRound(false);
        else finishRound(false);
      }
    };
    tick();
    state.roomTimer = setInterval(tick, 500);
  }


  /* -------------------------------------------------------------------
     SERVER VERIFIER (optional; js/verifier-config.js flag, off by default)
     When enabled, solo/daily/golden guesses are checked by worker/ and
     this browser only ever holds placeholder items until reveal.
     ------------------------------------------------------------------- */
  function verifierOn() {
    return Boolean(window.SullamVerifier && window.SullamVerifier.enabled());
  }
  function placeholderQuestion(pub) {
    return {
      id: pub.id, category: pub.category, lang: pub.lang, title: pub.title, date: '',
      items: (pub.ranks || []).map((rank) => ({ rank, name: '', aliases: [], fact: '' })),
      validPool: [],
    };
  }
  function applyServerView(resp, mode, opts = {}) {
    const q = placeholderQuestion(resp.question);
    loadQuestion(q, mode, { ...opts, verifierRoundId: resp.roundId });
    state.score = Number(resp.score) || 0;
    state.attempts = Number(resp.attemptsLeft == null ? 5 : resp.attemptsLeft);
    state.hintsUsed = Number(resp.hintsUsed) || 0;
    updateHintLabel(); restoreHint();
    (resp.foundItems || []).forEach((fi) => {
      const idx = fi.rank - 1;
      if (state.question.items[idx]) {
        state.question.items[idx].name = fi.name;
        state.question.items[idx].fact = fi.fact || '';
        state.found.add(idx);
      }
    });
    $('score-val').textContent = String(state.score);
    $('q-progress-text').textContent = `${state.found.size} / ${q.items.length}`;
    renderDots();
    renderLadder(false);
    if (mode === 'daily' && resp.dailyWindowId) {
      state.dailyWindowId = resp.dailyWindowId;
      state.dailyDate = resp.dailyWindowId.slice(0, 10);
      state.dailyQuestionId = q.id;
    }
    if (resp.serverNow) state.serverClockOffset = Number(resp.serverNow) - Date.now();
    if (mode === 'speed' && resp.expiresAt) state.speedEndAt = resp.expiresAt - state.serverClockOffset;
    if (mode === 'room') syncRoomFromServer(resp.done);
    return q;
  }
  function syncRoomFromServer(done) {
    if (state.mode === 'room' && window.SullamMultiplayer) {
      window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, Boolean(done));
      renderRoomBoard();
    }
  }
  // Completed Daily must not leave live-looking dead controls behind
  // (guess/hint/surrender do nothing once state.active=false).
  function hideDailyControls() {
    ['guess-form','btn-hint','btn-new-q','btn-reveal','btn-leave-room-play','room-live-board','speed-timer-wrap']
      .forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    window.__sullamInGame = false;
  }
  function showDailyAlreadyPlayed() {
    // Server says this window is consumed (maybe finished on another
    // device / response was lost): show done state + leaderboard instead
    // of a dead-end toast. Local record may not exist on this device.
    const win = getDailyWindow();
    const local = getDailyDone();
    const done = local || { windowId: win.id, date: win.date, score: null, found: 0, total: 10, slots: [], unknown: true };
    state.mode = 'daily'; state.active = false; state.finishedRoundId = '';
    window.__sullamInGame = false; window.__sullamResultReview = true; // reviewing today's result (v117)
    showScreen('screen-play');
    $('play-mode-pill').textContent = 'تحدي اليوم';
    $('q-title').textContent = 'أكملت تحدي اليوم';
    if ($('ladder')) $('ladder').innerHTML = '';
    hideDailyControls();
    ['feedback-note','hint-box','wrong-wrap'].forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    $('daily-done-card').classList.remove('hidden');
    $('daily-done-score').textContent = done.score == null ? '—' : String(done.score);
    const note = $('daily-done-note');
    if (note) note.textContent = done.unknown
      ? `محاولتك اليوم انحسبت (يمكن من جهاز ثاني) ونتيجتها مو محفوظة على هذا الجهاز. يتجدد التحدي بعد ${formatDailyRenewal(win.msUntilNext)} منتصف الليل بتوقيت بغداد.`
      : `يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — بعد ${formatDailyRenewal(win.msUntilNext)}.`;
    $('daily-chart-holder').innerHTML = done.score == null ? '' : buildDailyChart(done.score);
    renderDailyLeaderboardCard(done);
    toast(done.unknown ? 'أكملت تحدي اليوم — محاولتك انحسبت، يتجدد منتصف الليل' : 'أكملت تحدي اليوم — يتجدد منتصف الليل');
  }
  async function startServerRound(mode) {
    if (state.finishFailed) { toast('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً'); $('modal-end').classList.remove('hidden'); return false; }
    if (state.startBusy) return false;
    state.startBusy = true;
    const gen = state.sessionGen;
    try {
      const resp = await window.SullamVerifier.start({
        mode,
        lang: localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar',
        category: state.category,
        excludeIds: [...state.seen].slice(-20),
      });
      if (gen !== state.sessionGen) return false; // signed out / switched mid-start
      if (mode === 'speed') {
        state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0 };
        state.score = 0;
      }
      applyServerView(resp, mode);
      if (mode === 'solo') { state.seen.add(resp.question.id); saveSeen(); }
      if (resp.needsFinish || resp.needsRecord) {
        // Daily recovery (v108/v110): done in an earlier session but
        // /finish or the recording/board submit never landed. Re-finish
        // now (idempotent) so result, board entry and streak recover.
        // Skip only when this device already recorded + submitted it.
        const localDone = getDailyDone();
        const recorded = isRoundRecorded(resp.roundId);
        if (resp.needsRecord && localDone && localDone.submittedLb && (recorded || localDone.recorded === true)) { // dailyLock recorded flag covers other devices (v112)
          showDailyAlreadyPlayed();
        } else {
          await finishServerRound(state.found.size >= state.question.items.length);
        }
      }
      return true;
    } catch (e) {
      if (gen !== state.sessionGen) return false;
      const code = e && e.code;
      if (code === 'already_played') showDailyAlreadyPlayed();
      else if (code === 'registered_only') toast(window.SullamMultiplayer && !window.SullamMultiplayer.isGuest() ? 'أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم' : 'لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم');
      else if (code === 'ban_check_failed' || code === 'banned') toast('حسابك موقوف حالياً — ما تقدر تبدي جولة');
      else if (code === 'rate_limited') toast('محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية');
      else if (code === 'no_questions') toast(mode === 'daily' ? 'لا يوجد سؤال لتحدي اليوم بهاي اللغة حالياً' : 'لا توجد أسئلة بهذا القسم حالياً');
      else toast('تعذر بدء الجولة — تأكد من الإنترنت وحاول مرة ثانية');
      return false;
    } finally { state.startBusy = false; }
  }
  async function tryRevealFinished() {
    const roundId = state.finishedRoundId;
    if (!roundId || !state.question) return false;
    if (state.revealDoneForRound === roundId || state.revealBusyForRound === roundId) return state.revealDoneForRound === roundId;
    state.revealBusyForRound = roundId;
    try {
      const resp = await window.SullamVerifier.finish(roundId, true);
      if (resp.items && resp.items.length) {
        resp.items.forEach((it) => { const slot = state.question.items[it.rank - 1]; if (slot) { slot.name = it.name; slot.fact = it.fact || ''; } });
        state.revealDoneForRound = roundId;
        renderLadder(true);
        const b = $('btn-end-reveal'); if (b) b.classList.add('hidden');
        toast('انكشفت الإجابات');
        return true;
      }
      toast('الكشف بعد ما يخلص الكل أو يخلص الوقت');
    } catch (e) { toast(`تعذر كشف الإجابات (${(e && e.code) || 'network'}) — حاول مرة ثانية`); }
    finally { if (state.revealBusyForRound === roundId) state.revealBusyForRound = ''; }
    return false;
  }
  function setFinishFailedUI(failed) {
    state.finishFailed = Boolean(failed);
    if (failed) window.__sullamResultReview = true; // unrecorded result on screen: SW reload must not yank retry/discard (v117)
    const next = $('btn-end-next'); if (next) next.disabled = Boolean(failed);
    const retry = $('btn-end-retry'); if (retry) retry.classList.toggle('hidden', !failed);
    const discard = $('btn-end-discard'); if (discard) discard.classList.toggle('hidden', !failed);
  }
  async function finishServerRound(won, opts = {}) {
    const roundId = state.verifierRoundId || state.finishedRoundId;
    if (!roundId) { finishRound(won, opts); return; }
    if (state.finishBusy) return;
    state.finishBusy = true;
    const gen = state.sessionGen;
    try {
      const resp = await window.SullamVerifier.finish(roundId, true);
      if (gen !== state.sessionGen) return; // session changed: never credit/resurrect
      if (state.verifierRoundId && state.verifierRoundId !== roundId) return; // a newer round started meanwhile
      if (resp.items && state.question) {
        resp.items.forEach((it) => { const slot = state.question.items[it.rank - 1]; if (slot) { slot.name = it.name; slot.fact = it.fact || ''; } });
      }
      if (typeof resp.score === 'number') state.score = resp.score;
      state.resultToken = resp.resultToken || '';
      try { localStorage.setItem('sullam_result_token', state.resultToken); } catch (e) {}
      state.finishedRoundId = roundId;
      state.verifierRoundId = '';
      // Mark recorded only once recordResult confirms (finishRound passes
      // recordRoundId); a failed RTDB write stays retryable via the
      // pending-record queue in multiplayer.js.
      const alreadyRecorded = isRoundRecorded(roundId);
      if (alreadyRecorded) opts = { ...opts, noRecord: true };
      const revealed = resp.revealed !== false && Boolean(resp.items && resp.items.length);
      const keepHidden = state.mode === 'room' && !revealed;
      const noReveal = !revealed && state.mode !== 'room';
      setFinishFailedUI(false);
      if (noReveal && opts.revealed) toast('انتهت الجولة بدون كشف الإجابات — نقاط اللي لقيتها بس تنحسب');
      if (!state.active && keepHidden) { renderLadder(false); const b = $('btn-end-reveal'); if (b) b.classList.remove('hidden'); return; }
      finishRound(won, { ...opts, keepHidden, noReveal, recordRoundId: roundId });
    } catch (e) {
      if (gen !== state.sessionGen) return;
      if (state.verifierRoundId && state.verifierRoundId !== roundId) return; // stale round error
      if (e && e.code === 'reveal_locked') toast('الكشف بعد ما يخلص الكل أو يخلص الوقت');
      else {
        // Keep roundId, block Next: retry or explicitly discard, so a
        // server-committed finish is never silently abandoned.
        state.verifierRoundId = state.verifierRoundId || roundId;
        toast(`تعذر إنهاء الجولة (${(e && e.code) || 'network'}) — اضغط «إعادة إنهاء الجولة» أو «تجاهل النتيجة»`);
        setFinishFailedUI(true);
        $('modal-end').classList.remove('hidden');
        $('end-score').textContent = String(state.score);
        if (state.question) $('end-found').textContent = `${state.found.size}/${state.question.items.length}`;
      }
    } finally { state.finishBusy = false; }
  }
  async function finishServerSpeed(attempt = 0) {
    const roundId = state.verifierRoundId;
    if (!roundId) { finishSpeedRun({ serverDone: true }); return; }
    if (state.speedFinishBusy) return;
    state.speedFinishBusy = true;
    const gen = state.sessionGen;
    try {
      const resp = await window.SullamVerifier.finish(roundId, true);
      if (gen !== state.sessionGen) { state.speedFinishBusy = false; return; }
      if (resp.items && state.question) {
        resp.items.forEach((it) => {
          const slot = state.question.items[it.rank - 1];
          if (slot) { slot.name = it.name; slot.fact = it.fact || ''; }
        });
      }
      state.score = Number(resp.score) || 0;
      const totalFound = Number(resp.found) || 0;
      const totalQuestions = Math.max(1, Number(resp.questions) || 1);
      state.found = new Set();
      state.speedRun = { usedIds: new Set(), questionsDone: totalQuestions - 1, correctItems: totalFound, level: 0 };
      state.resultToken = resp.resultToken || '';
      try { localStorage.setItem('sullam_result_token', state.resultToken); } catch (e) {}
      state.finishedRoundId = roundId;
      state.verifierRoundId = '';
      const alreadyRecorded = isRoundRecorded(roundId);
      if (alreadyRecorded) { state.speedFinishBusy = false; return; }
      state.speedFinishFailed = false;
      state.speedFinishBusy = false;
      finishSpeedRun({ serverDone: true, recordRoundId: roundId });
    } catch (e) {
      state.speedFinishBusy = false;
      if (gen !== state.sessionGen) return;
      // Server early-finish gate (v118): run not over yet (e.g. next
      // question failed early) — wait out the clock, then finish.
      if (e && e.code === 'round_not_expired') {
        const waitMs = Math.max(500, state.speedEndAt - Date.now() + 300);
        setTimeout(() => { if (gen === state.sessionGen && state.verifierRoundId === roundId) finishServerSpeed(0); }, waitMs);
        return;
      }
      // Fail CLOSED: never record the client-side score. Keep the round
      // and retry; the result only counts once the server confirms it.
      if (attempt < 3) {
        toast('تعذر حفظ نتيجة الدقيقة الذهبية — نعيد المحاولة...');
        setTimeout(() => { if (gen === state.sessionGen && state.verifierRoundId === roundId) finishServerSpeed(attempt + 1); }, 2000 * (attempt + 1));
        return;
      }
      state.speedFinishFailed = true;
      toast('تعذر حفظ النتيجة — اضغط «إعادة حفظ النتيجة» حتى نعيد المحاولة، نتيجتك ما انحسبت بعد');
      if (!state.speedRun) state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: state.found.size, level: 0 };
      finishSpeedRun({ serverDone: true, noRecord: true });
    }
  }
  function setGuessLocked(locked) {
    const inp = $('guess-input'); const btn = $('btn-guess');
    if (inp) { inp.readOnly = Boolean(locked); inp.setAttribute('aria-disabled', locked ? 'true' : 'false'); }
    if (btn) btn.disabled = Boolean(locked);
  }
  async function serverNextSpeed(attempt = 0) {
    if (state.nextBusy && attempt === 0) return;
    state.nextBusy = true;
    setGuessLocked(true); // no guess into the finished question while next loads
    const gen = state.sessionGen;
    const roundId = state.verifierRoundId;
    try {
      const resp = await window.SullamVerifier.next(roundId, state.question && state.question.id);
      state.nextBusy = false;
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) { setGuessLocked(false); return; }
      const keepScore = state.score;
      applyServerView(resp, 'speed', { keepScore: true, keepTimer: true });
      state.score = Number(resp.score == null ? keepScore : resp.score);
      $('score-val').textContent = String(state.score);
      setGuessLocked(false);
      const gi = $('guess-input'); if (gi && state.active) gi.focus();
      toast('السؤال التالي!');
    } catch (e) {
      state.nextBusy = false;
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) { setGuessLocked(false); return; }
      if (e && e.code === 'question_not_done' && e.data && e.data.question) {
        // Server view resync: we were out of step, adopt its question.
        applyServerView(e.data, 'speed', { keepScore: true, keepTimer: true });
        setGuessLocked(false);
        return;
      }
      if (attempt < 3 && state.speedEndAt > Date.now()) {
        toast('تعذر جلب السؤال التالي — نعيد المحاولة...');
        setTimeout(() => { if (gen === state.sessionGen && state.verifierRoundId === roundId) serverNextSpeed(attempt + 1); }, 1200 * (attempt + 1));
        return;
      }
      setGuessLocked(false);
      finishServerSpeed();
    }
  }

  function pickNextSolo() {
    if (state.finishFailed) { toast('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً'); $('modal-end').classList.remove('hidden'); return false; }
    if (verifierOn()) return startServerRound('solo');
    const pool = byLang(QUESTION_BANK.filter((q) => q.category === state.category));
    if (!pool.length) {
      toast('لا توجد أسئلة في هذا القسم حالياً');
      return;
    }
    let fresh = pool.filter((q) => !state.seen.has(q.id));
    if (!fresh.length) {
      pool.forEach((q) => state.seen.delete(q.id));
      saveSeen();
      fresh = pool;
      toast('أكملت أسئلة هذا القسم — نبدأ من جديد!');
    }
    const freshLang = byLang(fresh);
    loadQuestion(freshLang[Math.floor(Math.random() * freshLang.length)], 'solo');
  }

  function pickTodayDailyQuestion() {
    const dailyPool = byLang(DAILY_QUESTIONS);
    if (!dailyPool.length) return null;
    const win = getDailyWindow();
    // A date-scheduled question serves its day; other days rotate
    // deterministically through the pool.
    if (win.slot === 0) {
      const scheduled = dailyPool.find((q) => q.date === win.date);
      if (scheduled) return scheduled;
    }
    const unscheduled = dailyPool.filter((q) => !q.date);
    const pool = unscheduled.length ? unscheduled : dailyPool;
    const seed = parseInt(win.date.replace(/-/g, ''), 10) * 3 + win.slot;
    return pool[seed % pool.length];
  }

  function finishRound(won, opts = {}) {
    if (!state.active) return;

    // Golden Minute: finishing a question moves straight to the next one
    // while time remains; the run ends only when the 60 seconds end.
    if (state.mode === 'speed' && state.speedRun && !(state.speedEndAt > Date.now())) { finishSpeedRun(); return; }
    if (state.mode === 'speed' && state.speedRun && state.speedEndAt > Date.now()) {
      if (won) Sound.win();
      advanceSpeedRun();
      return;
    }
    state.active = false; window.__sullamInGame = false;

    const isSpeed = state.mode === 'speed';
    let speedBonus = 0;
    let remainingSecs = 0;
    if (isSpeed) {
      remainingSecs = (won && state.speedEndAt > 0)
        ? Math.max(0, Math.ceil((state.speedEndAt - Date.now()) / 1000))
        : (opts.timedOut ? 0 : state.speedTimeLeft);
      state.speedTimeLeft = remainingSecs;
    }
    stopSpeedTimer();
    clearInterval(state.rivalTimer);
    clearInterval(state.roomTimer);
    if (state.mode === 'room' && window.SullamMultiplayer) window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, true);

    renderLadder(!(opts.keepHidden || opts.noReveal));
    if (won) Sound.win();

    const extraNote = $('end-extra-note');
    if (extraNote) {
      extraNote.textContent = '';
      extraNote.classList.add('hidden');
    }

    const ret = getRetention();
    if (state.mode === 'daily') {
      const totalItems = state.question.items.length;
      const slots = buildRetentionSlots(totalItems, state.found, state.hinted);
      const dailyObj = {
        date: state.dailyDate || getBaghdadDate(),
        windowId: state.dailyWindowId || getDailyWindow().id,
        questionId: state.dailyQuestionId || (state.question && state.question.id) || '',
        claimId: state.dailyClaimId || '',
        completedAt: Date.now(),
        score: state.score,
        found: state.found.size,
        total: totalItems,
        slots,
        resultToken: opts.recordRoundId ? state.resultToken : '',
      };
      try {
        localStorage.setItem('sullam_daily', JSON.stringify(dailyObj));
        localStorage.removeItem('sullam_daily_claim');
        if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(dailyObj);
      } catch (e) {}
      if (ret) { // daily zero-found still counts: attempt consumed, streak/board aligned with server
        ret.onDailyComplete({ solvedCount: state.found.size, total: totalItems, perfect: won, dateKey: dailyObj.date });
      }
      hideDailyControls();
      $('daily-done-card').classList.remove('hidden');
      $('daily-done-score').textContent = String(state.score);
      $('daily-chart-holder').innerHTML = buildDailyChart(state.score);
      if (ret) {
        ret.renderResultCard('#ret-result-card', {
          challengeNumber: getDailyChallengeNumber(),
          solvedCount: state.found.size,
          total: totalItems,
          slots,
          shareUrl: getCleanShareUrl(),
        });
      }
      renderDailyLeaderboardCard(dailyObj);
      // Auto-register on the challenge board (registered players only);
      // failure leaves the retry button in the card, never a false success.
      if (true) {
        submitChallengeScore(dailyObj).then((updated) => {
          if (updated) renderDailyLeaderboardCard(updated);
        });
      }
    } else if (isSpeed) {
      if (won && remainingSecs > 0) {
        speedBonus = remainingSecs * 2;
        state.score += speedBonus;
        $('score-val').textContent = String(state.score);
      }
      const { best, isNewBest } = saveSpeedBest({
        score: state.score,
        found: state.found.size,
        total: state.question.items.length,
        timeLeft: remainingSecs,
        won: Boolean(won),
        updatedAt: Date.now(),
      });
      updateHomeSpeedBadge();
      if (won && ret) ret.launchConfetti();
      if (extraNote) {
        const parts = [];
        if (speedBonus > 0) {
          parts.push(`مكافأة السرعة: +${speedBonus} نقطة (${remainingSecs} ث متبقية)`);
        } else if (opts.timedOut) {
          parts.push('انتهت الـ 60 ثانية');
        }
        parts.push(`${isNewBest ? 'رقم قياسي جديد!' : 'أعلى رقم لك:'} ${best.score} نقطة`);
        extraNote.textContent = parts.join(' • ');
        extraNote.classList.remove('hidden');
      }
    } else if (won && ret) {
      ret.launchConfetti();
    }

    const endNextBtn = $('btn-end-next');
    if (endNextBtn) {
      endNextBtn.textContent = state.mode === 'daily'
        ? 'عرض الترتيب'
        : isSpeed
          ? 'جولة سرعة جديدة'
          : state.mode === 'room' ? 'ريماتش — رجوع للوبي' : 'سؤال ثاني';
    }

    if (isSpeed) {
      $('end-kicker').textContent = won
        ? 'أنهيت الدقيقة الذهبية!'
        : opts.timedOut
          ? 'انتهى الوقت (60 ثانية)'
          : 'انتهت جولة السرعة';
      $('end-title').textContent = won ? 'سرعة رهيبة!' : opts.timedOut ? 'راحت الثواني!' : 'محاولة حلوة';
    } else {
      $('end-kicker').textContent = won ? 'صعدت السُلَّم كاملاً!' : 'انتهت الجولة';
      $('end-title').textContent = won ? 'عاشت إيدك يا بطل!' : 'محاولة حلوة';
    }
    $('end-score').textContent = String(state.score);
    $('end-found').textContent = `${state.found.size}/${state.question.items.length}`;
    if (!opts.noRecord && !(opts.revealed && state.found.size === 0 && state.mode !== 'daily') && !(state.mode === 'room' && state.roomVisibility !== 'public')) recordAndMark(state.mode, state.score, state.found.size, opts.recordRoundId || '');
    const endRevealBtn = $('btn-end-reveal');
    if (endRevealBtn) endRevealBtn.classList.toggle('hidden', !(opts.keepHidden && state.finishedRoundId));
    window.__sullamResultReview = true; // result review on the play screen is busy for SW update reload (v117)
    $('modal-end').classList.remove('hidden');
  }

  async function serverGuess(raw) {
    if (state.verifierBusy) { const i0 = $('guess-input'); if (i0 && !i0.value) i0.value = raw; return; }
    state.verifierBusy = true;
    const btn = $('btn-guess');
    if (btn) btn.disabled = true; // input stays enabled: disabling it closes the mobile keyboard
    try { await serverGuessInner(raw); }
    finally {
      state.verifierBusy = false;
      const b2 = $('btn-guess');
      if (b2 && !state.nextBusy) b2.disabled = false;
    }
  }
  async function serverGuessInner(raw) {
    const gen = state.sessionGen;
    const roundId = state.verifierRoundId;
    let resp;
    try {
      resp = await window.SullamVerifier.guess(roundId, raw);
    } catch (err) {
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) return; // stale round error
      if (err && err.code === 'player_done' && state.mode === 'speed') {
        // Golden: player_done means THIS question is done (attempts out
        // or all found — e.g. the exhausting guess response was lost),
        // not the run. Advance while time remains (v114).
        if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed();
      } else if (err && ['round_expired', 'player_done', 'round_finished', 'guess_cap'].includes(err.code)) {
        if (state.mode === 'speed') finishServerSpeed(); else finishServerRound(false);
      } else if (err && err.code === 'too_fast') {
        toast('على كيفك — انتظر لحظة');
      } else {
        toast('تعذر إرسال التخمين — تأكد من الإنترنت');
        const inp = $('guess-input'); if (inp && !inp.value) inp.value = raw;
      }
      return;
    }
    if (gen !== state.sessionGen || state.verifierRoundId !== roundId) return;
    state.score = Number(resp.score == null ? state.score : resp.score);
    state.attempts = Number(resp.attemptsLeft == null ? state.attempts : resp.attemptsLeft);
    $('score-val').textContent = String(state.score);
    if (resp.result === 'correct') {
      const idx = resp.rank - 1;
      if (state.question.items[idx]) {
        state.question.items[idx].name = resp.name;
        state.question.items[idx].fact = resp.fact || '';
      }
      state.found.add(idx);
      $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
      Sound.correct(resp.rank);
      const ret = getRetention();
      if (ret) ret.onCorrectAnswer(resp.scoreDelta || 0);
      renderLadder(false);
      setFeedback(`صح! الدرجة #${resp.rank}: ${resp.name} (+${resp.scoreDelta})${(resp.comboBonus || resp.speedBonus) ? ` (كومبو +${resp.comboBonus || 0} · سرعة +${resp.speedBonus || 0})` : ''}`, 'ok');
    } else if (resp.result === 'already_found') {
      // Resync: server has this answer found but our ladder may not
      // (lost 'correct' response). Apply every foundItem, not just warn.
      (resp.foundItems || [{ rank: resp.rank, name: resp.name, fact: resp.fact }]).forEach((fi) => {
        if (!fi || !fi.rank) return;
        const i2 = fi.rank - 1;
        if (state.question.items[i2]) { state.question.items[i2].name = fi.name || state.question.items[i2].name; state.question.items[i2].fact = fi.fact || ''; }
        state.found.add(i2);
      });
      $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
      renderLadder(false); renderDots();
      syncRoomFromServer(resp.done);
      Sound.invalid();
      setFeedback('هذه الإجابة مكتشفة مسبقاً!', 'warn');
      if (state.found.size >= state.question.items.length || resp.done) {
        if (state.mode === 'speed') { if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed(); }
        else finishServerRound(state.found.size >= state.question.items.length);
      }
      return;
    } else if (resp.result === 'unrecognized') {
      Sound.invalid();
      setFeedback('هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'warn');
      return;
    } else {
      Sound.wrong();
      const ret = getRetention();
      if (ret) ret.onWrongAnswer();
      const inp = $('guess-input');
      inp.classList.remove('shake');
      void inp.offsetWidth;
      inp.classList.add('shake');
      renderDots();
      setFeedback(`إجابة خاطئة — «${raw}» ليست ضمن العشرة الكبار (باقي ${state.attempts} محاولات)`, 'bad');
      $('wrong-wrap').classList.remove('hidden');
      const chip = document.createElement('span');
      chip.className = 'text-xs px-2.5 py-0.5 rounded-full border border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/5 max-w-full break-words';
      chip.textContent = raw;
      $('wrong-list').appendChild(chip);
    }
    renderDots();
    syncRoomFromServer(resp.done || resp.questionDone);
    if (resp.questionDone) {
      const won = state.found.size >= state.question.items.length;
      if (state.mode === 'speed') {
        if (state.speedEndAt > Date.now()) serverNextSpeed();
        else finishServerSpeed();
      } else {
        finishServerRound(won);
      }
    }
  }

  async function serverHint() {
    if (state.hintBusy || state.verifierBusy || state.nextBusy) return; // hint must not land on the question being replaced
    state.hintBusy = true; const hb = $('btn-hint'); if (hb) hb.disabled = true;
    const gen = state.sessionGen;
    const hintRoundId = state.verifierRoundId;
    const hintQuestionId = state.question ? state.question.id : '';
    try {
      const resp = await window.SullamVerifier.hint(hintRoundId, hintQuestionId);
      if (gen !== state.sessionGen || state.verifierRoundId !== hintRoundId) return;
      if (!state.question || state.question.id !== hintQuestionId) return; // Golden advanced: stale hint, never paint on new question
      state.score = Number(resp.score == null ? state.score : resp.score);
      state.hintsUsed = Number(resp.hintsUsed == null ? state.hintsUsed + 1 : resp.hintsUsed);
      $('score-val').textContent = String(state.score);
      Sound.hint();
      const factPart = resp.fact ? ` — ${resp.fact}` : '';
      $('hint-box').textContent = `تلميح لدرجة #${resp.rank}: يبدأ بحرف «${resp.firstLetter}»${factPart} (-50 نقطة)`;
      $('hint-box').classList.remove('hidden');
      if (resp.rank) state.hinted.add(resp.rank - 1);
      persistHint($('hint-box').textContent); updateHintLabel();
      syncRoomFromServer(resp.done);
    } catch (err) {
      if (gen !== state.sessionGen || state.verifierRoundId !== hintRoundId) return; // stale round error
      if (err && err.code === 'stale_question') return; // hint tapped on previous Golden question: not charged
      if (err && err.code === 'player_done' && state.mode === 'speed') {
        // Question already done server-side: advance the run (v114).
        if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed();
      }
      else if (err && err.code === 'round_expired') { if (state.mode === 'speed') finishServerSpeed(); else finishServerRound(false); }
      else if (err && err.code === 'hint_cap') toast(state.mode === 'room' ? 'بالأونلاين تلميح واحد بس بالجولة' : 'خلصت التلميحات بهذه الجولة');
      else if (err && err.code === 'hint_needs_50') toast('تحتاج 50 نقطة حتى تستخدم التلميح');
      else toast('تعذر التلميح — تأكد من الإنترنت');
    } finally { state.hintBusy = false; updateHintLabel(); }
  }

  on('guess-form', 'submit', (e) => {
    e.preventDefault();
    if (!state.active || state.nextBusy) return;
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    if (state.mode === 'room' && state.roomEndsAt && Date.now() >= state.roomEndsAt) { if (state.verifierRoundId) finishServerRound(false); else finishRound(false); return; }
    const inp = $('guess-input');
    const raw = inp.value.trim();
    if (!raw) return;
    inp.value = '';
    if (state.verifierRoundId) { serverGuess(raw); return; }
    const norm = normalize(raw);

    // Tier 1: Correct answer in Top 10
    let idx = state.question.items.findIndex((it) => matchesAnswer(raw, it, true));
    if (idx === -1) idx = state.question.items.findIndex((it) => matchesAnswer(raw, it));
    if (idx !== -1) {
      if (state.found.has(idx)) {
        Sound.invalid();
        setFeedback('هذه الإجابة مكتشفة مسبقاً!', 'warn');
        return;
      }
      state.found.add(idx);
      state.combo += 1;
      let pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
      let bonusNote = '';
      if (state.mode === 'room') {
        const comboBonus = Math.min(10, (state.combo - 1) * 2);
        const secsLeft = Math.max(0, Math.ceil((state.roomEndsAt - Date.now()) / 1000));
        const speedBonus = Math.min(5, Math.floor(secsLeft / 18));
        pts += comboBonus + speedBonus;
        if (comboBonus || speedBonus) bonusNote = ` (كومبو +${comboBonus} · سرعة +${speedBonus})`;
      }
      state.score += pts;
      $('score-val').textContent = String(state.score);
      $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
      Sound.correct(idx + 1);
      const ret = getRetention();
      if (ret) ret.onCorrectAnswer(pts);
      renderLadder(false);
      setFeedback(`صح! الدرجة #${idx + 1}: ${state.question.items[idx].name} (+${pts})${bonusNote}`, 'ok');
      if (state.mode === 'room') {
        renderRoomBoard();
        if (window.SullamMultiplayer) window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, false);
      }
      if (state.found.size === state.question.items.length) finishRound(true);
      return;
    }

    // Tier 2: Unrecognized / gibberish word — NO penalty
    if (!isRealWord(raw, state.question)) {
      Sound.invalid();
      setFeedback('هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'warn');
      return;
    }

    // Tier 3: Real word, NOT in Top 10 — deduct 1 attempt
    state.attempts -= 1;
    state.combo = 0;
    if (state.mode === 'room' && window.SullamMultiplayer) window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, state.attempts <= 0);
    Sound.wrong();
    const ret = getRetention();
    if (ret) ret.onWrongAnswer();
    inp.classList.remove('shake');
    void inp.offsetWidth;
    inp.classList.add('shake');
    renderDots();
    setFeedback(`إجابة خاطئة — «${raw}» ليست ضمن العشرة الكبار (باقي ${state.attempts} محاولات)`, 'bad');
    $('wrong-wrap').classList.remove('hidden');
    const chip = document.createElement('span');
    chip.className = 'text-xs px-2.5 py-0.5 rounded-full border border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/5 max-w-full break-words';
    chip.textContent = raw;
    $('wrong-list').appendChild(chip);
    if (state.attempts <= 0) finishRound(false);
  });

  on('btn-hint', 'click', () => {
    if (!state.active) return;
    if (state.verifierRoundId) { serverHint(); return; }
    if (state.mode === 'room' && state.hintsUsed >= 1) { toast('بالأونلاين تلميح واحد بس بالجولة'); return; }
    if (state.mode !== 'room' && state.hintsUsed >= 3) { toast('خلصت التلميحات بهذه الجولة'); return; }
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    if (state.mode === 'room' && state.roomEndsAt && Date.now() >= state.roomEndsAt) { if (state.verifierRoundId) finishServerRound(false); else finishRound(false); return; }
    const missing = state.question.items.map((it, i) => ({ it, i })).filter((x) => !state.found.has(x.i) && !state.hinted.has(x.i));
    if (!missing.length) return;
    if (state.score < 50) { toast('تحتاج 50 نقطة حتى تستخدم التلميح'); return; }
    state.hintsUsed += 1;
    const pick = missing[Math.floor(Math.random() * missing.length)];
    state.hinted.add(pick.i);
    state.score -= 50;
    state.combo = 0;
    if (state.mode === 'room' && window.SullamMultiplayer) window.SullamMultiplayer.syncScore(state.score, state.found.size, state.attempts, false);
    $('score-val').textContent = String(state.score);
    Sound.hint();
    const ch = pick.it.name.replace(/^ال/, '')[0];
    const factPart = pick.it.fact ? ` — ${pick.it.fact}` : '';
    $('hint-box').textContent = `تلميح لدرجة #${pick.it.rank}: يبدأ بحرف «${ch}»${factPart} (-50 نقطة)`;
    $('hint-box').classList.remove('hidden');
    persistHint($('hint-box').textContent); updateHintLabel();
  });

  on('btn-new-q', 'click', async (ev) => {
    if (state.mode === 'room') {
      if (window.SullamMultiplayer) window.SullamMultiplayer.rematch();
      return;
    }
    if (state.mode !== 'solo' || state.newQBusy) return;
    if (state.startBusy || state.verifierBusy || state.finishBusy || state.hintBusy || state.nextBusy) { toast('انتظر لحظة — جارٍ إرسال إجابتك'); return; }
    const hasProgress = state.active && (state.found.size > 0 || state.score > 0 || state.attempts < 5 || state.hintsUsed > 0);
    if (hasProgress && !(await window.SullamDialog.confirm('تترك هاي الجولة وتروح لسؤال غيره؟ تقدمك بيها راح يضيع.', { title: 'سؤال غيره', confirmText: 'سؤال غيره', danger: true }))) return;
    state.newQBusy = true;
    const btn = ev.currentTarget; btn.disabled = true;
    try { await pickNextSolo(); } finally { state.newQBusy = false; btn.disabled = false; }
  });

  on('btn-reveal', 'click', async () => {
    if (state.mode === 'speed') { finishSpeedRun(); return; }
    if ((state.mode === 'solo' || state.mode === 'daily') && state.active && state.verifierRoundId
        && !(await window.SullamDialog.confirm(state.mode === 'daily' ? 'الاستسلام ينهي تحدي اليوم ويكشف الإجابات، ومحاولتك اليوم تنحسب عليك وما تقدر تعيدها. متأكد؟' : 'الاستسلام ينهي الجولة بدون كشف الإجابات. نقاط اللي لقيتها بس تنحسب. متأكد؟', { title: 'الاستسلام', confirmText: 'استسلام', danger: true }))) return;
    const ret = getRetention();
    if (ret) ret.onWrongAnswer();
    if (state.verifierRoundId || state.finishedRoundId) { finishServerRound(false, { revealed: true }); return; }
    finishRound(false, { revealed: true });
  });
  on('btn-end-reveal', 'click', () => tryRevealFinished());
  on('btn-end-retry', 'click', () => finishServerRound(false));
  on('btn-end-discard', 'click', async () => {
    if (!(await window.SullamDialog.confirm('تجاهل نتيجة هاي الجولة نهائياً؟ ما راح تنحسب.', { danger: true }))) return;
    state.verifierRoundId = ''; state.finishedRoundId = ''; state.active = false;
    setFinishFailedUI(false);
    $('modal-end').classList.add('hidden');
    showScreen('screen-home');
  });
  on('btn-end-home', 'click', async () => {
    // End-modal Home is a lobby exit too (v121): confirm leaving a
    // populated room before hiding the modal / leaving.
    if (state.mode === 'room' && !(await leaveRoomIfNeeded())) return;
    $('modal-end').classList.add('hidden');
    clearInterval(state.roomTimer); state.active = false; showScreen('screen-home');
  });

  on('btn-end-next', 'click', () => {
    if (state.finishFailed) { toast('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً'); return; }
    $('modal-end').classList.add('hidden');
    if (state.mode === 'solo') pickNextSolo();
    else if (state.mode === 'speed' && state.speedFinishFailed && state.verifierRoundId) finishServerSpeed(0);
    else if (state.mode === 'speed') startSpeedRound();
    else if (state.mode === 'daily') {
      const lb = $('daily-leaderboard-card');
      if (lb) lb.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (state.mode === 'room') {
      if (window.SullamMultiplayer) window.SullamMultiplayer.rematch();
    }
  });

  /* -------------------------------------------------------------------
     MULTIPLAYER (Local demo until live room sync step)
     ------------------------------------------------------------------- */
  function genCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'SL';
    for (let i = 0; i < 3; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function getInviteUrl(code) {
    return `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
  }

  function setupCreateLobby() {
    // Real rooms only: no ghost players. Room is created in Firebase
    // by js/multiplayer.js after sign-in.
    if (state.roomCode || (window.SullamMultiplayer && window.SullamMultiplayer.getRoomCode && window.SullamMultiplayer.getRoomCode())) { if(window.SullamMultiplayer&&window.SullamMultiplayer.refreshLobby) window.SullamMultiplayer.refreshLobby(); return; }
    state.rivals = [];
    state.roomPlayers = {};
    $('room-code-display').textContent = '------';
    const qr = $('qr-image');
    if (qr) { qr.removeAttribute('src'); qr.style.display = 'none'; }
    $('lobby-count').textContent = '0';
    $('lobby-players').innerHTML = '<span class="text-xs text-[var(--ink-muted)]">سجل دخولك واضغط «ابدأ الجولة الآن» لإنشاء غرفة حقيقية</span>';
  }

  function renderRoomBoard() {
    const box = $('room-live-list');
    if (!box) return;
    box.textContent = '';
    const total = state.question ? state.question.items.length : 10;
    const real = Object.entries(state.roomPlayers || {}).map(([uid, rawP]) => { const p = rawP && typeof rawP === 'object' ? rawP : {}; return {
      name: String(p.name || 'لاعب').slice(0, 40),
      avatar: /^assets\/avatars\/[a-z0-9\-]+\.webp$/.test(String(p.avatar || '')) ? p.avatar : '',
      score: uid === state.myUid ? state.score : (Number(p.score) || 0),
      found: uid === state.myUid ? state.found.size : (Number(p.found) || 0),
      done: uid === state.myUid ? !state.active : Boolean(p.done),
      me: uid === state.myUid,
    }; });
    const all = (real.length ? real : [
      { name: state.playerName, avatar: '', score: state.score, found: state.found.size, done: false, me: true },
    ]).sort((a, b) => b.score - a.score);
    all.forEach((p, i) => {
      const pct = Math.min(100, (p.found / total) * 100);
      const d = document.createElement('div');
      d.className = `p-2 rounded-lg border border-[var(--border)] text-xs ${p.me ? 'bg-[var(--accent-2)]/10 font-bold' : 'bg-[var(--bg-soft)]'}`;
      d.innerHTML = `<div class="flex items-center justify-between gap-2 mb-1">
          <span class="flex items-center gap-1.5 min-w-0">${p.avatar ? `<img src="${escapeHtml(p.avatar)}" class="w-6 h-6 rounded-full object-cover" alt="" />` : ''}<span class="truncate">${i === 0 && p.score > 0 ? '👑 ' : ''}<span class="i18n-skip">${escapeHtml(p.name)}</span>${p.me ? ' (أنت)' : ''}${p.done ? ' ✓' : ''}</span></span>
          <span class="text-[var(--accent-2)] font-bold shrink-0">${p.score} (${p.found}/${total})</span>
        </div>
        <div class="h-2 rounded-full bg-[var(--bg-paper)] border border-[var(--border)] overflow-hidden"><div class="h-full rounded-full" style="width:${pct}%;background:var(--accent);transition:width .4s"></div></div>`;
      box.appendChild(d);
    });
  }

  function startRivals() {
    // Real players only — scores arrive live from Firebase.
    clearInterval(state.rivalTimer);
    renderRoomBoard();
  }

  function copyText(txt, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => toast(okMsg)).catch(() => fallbackCopy(txt, okMsg));
    } else {
      fallbackCopy(txt, okMsg);
    }
  }

  function fallbackCopy(txt, okMsg) {
    const t = document.createElement('textarea');
    t.value = txt;
    document.body.appendChild(t);
    t.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
    t.remove();
    toast(copied ? okMsg : 'تعذر النسخ — انسخ الكود يدوياً');
  }

  function switchFriendsTab(tab) {
    const isCreate = tab === 'create';
    $('tab-create').className = `sketch-btn ${isCreate ? 'btn-blue' : 'btn-paper'} flex-1 min-w-0 px-2 py-2.5 text-xs sm:text-sm`;
    $('tab-join').className = `sketch-btn ${!isCreate ? 'btn-blue' : 'btn-paper'} flex-1 min-w-0 px-2 py-2.5 text-xs sm:text-sm`;
    $('pane-create').classList.toggle('hidden', !isCreate);
    $('pane-join').classList.toggle('hidden', isCreate);
  }

  on('tab-create', 'click', () => switchFriendsTab('create'));
  on('tab-join', 'click', () => switchFriendsTab('join'));
  on('btn-regen-code', 'click', async () => {
    if (!window.SullamMultiplayer) return;
    const others = Object.values(state.roomPlayers || {}).filter((pl) => pl && pl.online !== false).length - 1;
    if (state.roomCode && !(await window.SullamDialog.confirm(others > 0 ? `كود جديد يعني غرفة جديدة، و${others} لاعب بالغرفة الحالية راح ينطردون والكود القديم يبطل. متأكد؟` : 'كود جديد يعني غرفة جديدة، والكود القديم يبطل. متأكد؟', { title: 'كود جديد', confirmText: 'كود جديد', danger: others > 0 }))) return;
    window.SullamMultiplayer.createRoom(undefined, { createFirst: true });
  });
  function roomReady() {
    if (!state.roomCode) { toast('أنشئ الغرفة أولاً بزر ابدأ الجولة'); return false; }
    return true;
  }
  on('btn-copy-code', 'click', () => { if (roomReady()) copyText(state.roomCode, `تم نسخ الكود: ${state.roomCode}`); });
  on('btn-copy-link', 'click', () => { if (roomReady()) copyText(getInviteUrl(state.roomCode), 'تم نسخ رابط الدعوة'); });
  on('btn-share-room', 'click', async () => {
    if (!roomReady()) return;
    const url = getInviteUrl(state.roomCode);
    const text = `تعال نلعب سُلَّم أونلاين! كود الغرفة: ${state.roomCode}`;
    if (navigator.share) {
      try { await navigator.share({ title: 'سُلَّم', text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    copyText(`${text}\n${url}`, 'تم نسخ الدعوة');
  });
  on('btn-start-created-room', 'click', () => {
    if (window.SullamMultiplayer) window.SullamMultiplayer.startRoom();
  });

  on('btn-join-room', 'click', () => {
    const raw = $('input-join-code').value.trim().toUpperCase();
    const m = raw.match(/ROOM=(SL-?[A-Z0-9]{6})/) || raw.match(/(SL-?[A-Z0-9]{6})/) || raw.match(/^([A-Z0-9]{6})$/);
    let code = m ? m[1].replace(/[^A-Z0-9]/g, '') : '';
    if (code && !code.startsWith('SL')) code = 'SL' + code;
    if (!/^SL[A-Z0-9]{6}$/.test(code)) {
      toast('اكتب كود غرفة صحيح (6 أحرف/أرقام بعد SL-)');
      return;
    }
    $('input-join-code').value = code.slice(2);
    if (window.SullamMultiplayer) window.SullamMultiplayer.joinRoom(code);
  });

  on('input-join-code', 'input', (e) => {
    const v = e.target.value.toUpperCase();
    if (!v.includes('ROOM=') && !v.includes('HTTP')) e.target.value = v.replace(/^SL-?/, '').replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  on('input-join-code', 'keydown', (e) => {
    if (e.key === 'Enter') $('btn-join-room').click();
  });

  on('btn-random-world', 'click', () => {
    if (window.SullamMultiplayer) window.SullamMultiplayer.randomWorld();
  });

  function handleInviteLinkFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const room = (params.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (/^SL[A-Z0-9]{6}$/.test(room)) {
        $('input-player-name').value = state.playerName;
        $('input-join-code').value = room.replace(/^SL/, '');
        showScreen('screen-friends');
        switchFriendsTab('join');
        toast(`تم تجهيز كود الغرفة: ${room.replace(/^(SL)(.+)$/, '$1-$2')}`);
      }
    } catch (e) {}
  }


  /* -------------------------------------------------------------------
     FOLLOWERS SUGGESTIONS (Dual-Mode Modal + Anti-Spam + Firebase PUT)
     Injected automatically — no edits required to index.html
     ------------------------------------------------------------------- */
  const SUGG_COOLDOWN_MS = 60 * 1000; // 60s between submissions per browser
  const SUGG_DAILY_MAX = 5;           // Max 5 submissions per day per browser
  const SUGG_RATE_KEY = 'sullam_sugg_rate';
  let suggestMode = 'quick'; // 'quick' | 'top10'

  function getSuggestRate() {
    const today = getBaghdadDate();
    try {
      const r = JSON.parse(localStorage.getItem(SUGG_RATE_KEY) || '{}');
      return {
        date: r.date === today ? today : today,
        count: r.date === today ? (Number(r.count) || 0) : 0,
        lastAt: Number(r.lastAt) || 0,
      };
    } catch (e) {
      return { date: today, count: 0, lastAt: 0 };
    }
  }

  function recordSuggestSent() {
    const r = getSuggestRate();
    try {
      localStorage.setItem(SUGG_RATE_KEY, JSON.stringify({
        date: getBaghdadDate(),
        count: r.count + 1,
        lastAt: Date.now(),
      }));
    } catch (e) {}
  }

  function parseAnswersText(raw) {
    const parts = String(raw || '')
      .split(/[\r\n,،]+/)
      .map((s) => s.replace(/^\s*(?:\d+[\.\-\)\:]\s*|[-•*]\s*)/, '').trim())
      .filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const p of parts) {
      const clean = p.slice(0, 80);
      const key = normalize ? normalize(clean) : clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
      if (out.length >= 10) break;
    }
    return out;
  }

  function populateSuggestCategories(preferredId) {
    const sel = $('sugg-cat');
    if (!sel) return;
    const currentVal = preferredId || sel.value;
    const opts = CATEGORIES.length
      ? CATEGORIES.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
      : ['<option value="gen">أسئلة عامة</option>'];
    opts.push('<option value="new_cat">قسم جديد مقترح</option>');
    sel.innerHTML = opts.join('');
    if (currentVal && [...sel.options].some((o) => o.value === currentVal)) {
      sel.value = currentVal;
    }
  }

  function setSuggestMode(nextMode) {
    suggestMode = nextMode === 'top10' ? 'top10' : 'quick';
    const isQuick = suggestMode === 'quick';
    const btnQ = $('sugg-mode-quick');
    const btnT = $('sugg-mode-top10');
    const paneQ = $('sugg-pane-quick');
    const paneT = $('sugg-pane-top10');
    if (btnQ && btnT) {
      btnQ.className = `sketch-btn ${isQuick ? 'btn-blue' : 'btn-paper'} flex-1 py-2 text-xs`;
      btnT.className = `sketch-btn ${!isQuick ? 'btn-blue' : 'btn-paper'} flex-1 py-2 text-xs`;
    }
    if (paneQ) paneQ.classList.toggle('hidden', !isQuick);
    if (paneT) paneT.classList.toggle('hidden', isQuick);
  }

  function updateQuickPreview() {
    const ta = $('sugg-answers-text');
    const box = $('sugg-quick-preview');
    if (!ta || !box) return;
    const items = parseAnswersText(ta.value);
    if (!items.length) {
      box.innerHTML = '<span class="text-[11px] text-[var(--ink-muted)]">اكتب كل إجابة بسطر (أو افصلها بفاصلة) — بحد أقصى 10.</span>';
      return;
    }
    box.innerHTML = items.map((item, idx) =>
      `<span class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border border-[var(--border)]/50 bg-[var(--bg-card)]"><b class="text-[var(--accent-2)]">${idx + 1}.</b> ${escapeHtml(item)}</span>`
    ).join('') + `<span class="text-[11px] font-bold text-[var(--sage)] self-center mr-1">(${items.length}/10)</span>`;
  }

  function showSuggestError(msg) {
    const box = $('sugg-error');
    if (!box) return;
    box.textContent = msg;
    box.classList.toggle('hidden', !msg);
  }

  let suggestHistoryPushed = false; // overlay entry owned by suggest modal (v116)
  function openSuggestModal(preferredCat) {
    if (!$('modal-suggest') || !$('modal-suggest').classList.contains('hidden')) return;
    
    populateSuggestCategories(preferredCat);
    showSuggestError('');
    $('sugg-form-wrap').classList.remove('hidden');
    $('sugg-success-wrap').classList.add('hidden');
    let savedName = '';
    try { savedName = String(localStorage.getItem('sullam_sugg_author') || '').slice(0, 60); } catch (e) {}
    if (!$('sugg-author').value && savedName) $('sugg-author').value = savedName;
    const titleEl = $('sugg-title');
    $('sugg-title-count').textContent = `${titleEl.value.length}/160`;
    updateQuickPreview();
    $('modal-suggest').classList.remove('hidden');
    if (!suggestHistoryPushed) {
      try { history.pushState({ sullamScreen: currentScreen, sullamOverlay: 'modal-suggest' }, '', location.pathname + location.search); suggestHistoryPushed = true; } catch (e) {}
    }
    setTimeout(() => { titleEl.focus(); }, 60);
  }

  // Button/Esc/backdrop close pops our pushed entry (suppressed, like
  // dialog.js) so the next Back is not a dead press on the same screen;
  // Back-close (viaPop) already consumed it (v116).
  function closeSuggestModal(viaPop) {
    const m = $('modal-suggest');
    if (m) m.classList.add('hidden');
    if (suggestHistoryPushed && !viaPop) {
      suggestHistoryPushed = false;
      window.__sullamSuggestSuppressPop = 1;
      try { history.back(); } catch (e) { window.__sullamSuggestSuppressPop = 0; }
    } else if (viaPop) {
      suggestHistoryPushed = false;
    }
  }

  function resetSuggestForm() {
    $('sugg-title').value = '';
    $('sugg-title-count').textContent = '0/160';
    $('sugg-answers-text').value = '';
    $('sugg-note').value = '';
    $('sugg-hp').value = '';
    for (let i = 0; i < 10; i++) {
      const inp = $(`sugg-item-${i}`);
      if (inp) inp.value = '';
    }
    setSuggestMode('quick');
    updateQuickPreview();
    showSuggestError('');
  }

  function injectSuggestionsUI() {
    if ($('modal-suggest')) return;

    // 1. Subtle style block for modal & inputs (matches css/styles.css variables)
    const style = document.createElement('style');
    style.id = 'sullam-suggest-styles';
    style.textContent = `
      .sugg-input {
        width: 100%;
        background: var(--bg-paper);
        color: var(--ink);
        border: 1.8px solid var(--border);
        border-radius: 10px;
        padding: 0.5rem 0.75rem;
        font-size: 0.875rem;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .sugg-input:focus {
        outline: none;
        border-color: var(--accent-2);
        box-shadow: 0 0 0 2px rgba(30, 78, 110, 0.2);
      }
      .sugg-hp-field {
        position: absolute;
        left: -9999px;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }
      #modal-suggest.hidden { display: none; }
    `;
    document.head.appendChild(style);

    // 2. Build 10 numbered inputs markup
    let top10Html = '';
    for (let i = 0; i < 10; i++) {
      top10Html += `
        <div class="flex items-center gap-2">
          <span class="w-7 h-7 rounded-md border border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center font-hand font-bold text-sm shrink-0">${i + 1}</span>
          <input id="sugg-item-${i}" type="text" maxlength="80" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="الإجابة #${i + 1}" class="sugg-input text-xs py-1.5" />
        </div>
      `;
    }

    // 3. Inject Modal into document.body
    const modal = document.createElement('div');
    modal.id = 'modal-suggest';
    modal.className = 'fixed inset-0 z-[90] bg-black/55 backdrop-blur-[2px] flex items-start justify-center p-4 overflow-y-auto hidden';
    modal.innerHTML = `
      <div class="sketch-card max-w-xl w-full p-5 sm:p-6 my-6 relative" role="dialog" aria-modal="true" aria-labelledby="sugg-heading">
        <div class="washi-tape"></div>
        <div class="flex items-center justify-between gap-2 mb-3 pb-2 border-b border-dashed border-[var(--border)]/40">
          <div>
            <h2 id="sugg-heading" class="font-hand text-2xl sm:text-3xl font-bold leading-tight">اقترح سؤالاً لـ «سُلَّم»</h2>
            <p class="text-[11px] text-[var(--ink-muted)]">شاركنا فكرتك أو قائمتك العشرية — نراجع كل الاقتراحات ونضيف الأفضل للعبة.</p>
          </div>
          <button id="btn-close-sugg" type="button" class="sketch-btn btn-paper w-8 h-8 flex items-center justify-center text-sm shrink-0" aria-label="إغلاق">✕</button>
        </div>

        <div id="sugg-form-wrap">
          <form id="sugg-form" class="space-y-3.5" novalidate>
            <!-- Honeypot anti-bot field -->
            <input id="sugg-hp" type="text" name="sullam_contact_check" tabindex="-1" autocomplete="off" aria-hidden="true" class="sugg-hp-field" />

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-cat">القسم *</label>
                <select id="sugg-cat" class="sugg-input text-xs sm:text-sm"></select>
              </div>
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-author">اسمك أو حسابك (اختياري)</label>
                <input id="sugg-author" type="text" maxlength="60" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="مثال: @username أو محمد" class="sugg-input text-xs sm:text-sm" />
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-1">
                <label class="text-xs font-bold" for="sugg-title">عنوان السؤال *</label>
                <span id="sugg-title-count" class="text-[11px] text-[var(--ink-muted)] font-mono">0/160</span>
              </div>
              <input id="sugg-title" type="text" maxlength="160" required autocomplete="off" autocorrect="off" spellcheck="false" placeholder="مثال: أكثر 10 أكلات شعبية عراقية" class="sugg-input font-semibold" />
            </div>

            <!-- Dual mode toggle -->
            <div>
              <div class="text-xs font-bold mb-1.5">شلون تحب تكتب الإجابات؟</div>
              <div class="flex gap-2 mb-2.5">
                <button id="sugg-mode-quick" type="button" class="sketch-btn btn-blue flex-1 py-2 text-xs">إرسال سريع (الأسهل)</button>
                <button id="sugg-mode-top10" type="button" class="sketch-btn btn-paper flex-1 py-2 text-xs">قائمة الـ 10 كاملة</button>
              </div>

              <!-- Mode A: Quick free-text -->
              <div id="sugg-pane-quick" class="space-y-2">
                <textarea id="sugg-answers-text" rows="4" maxlength="1000" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="تگدر تكتب الإجابات هنا (كل إجابة بسطر) أو تتركه فارغ وتكتفي بفكرة السؤال..." class="sugg-input text-xs leading-relaxed"></textarea>
                <div id="sugg-quick-preview" class="flex flex-wrap gap-1.5 min-h-[24px] p-2 rounded-lg bg-[var(--bg-soft)]/70 border border-dashed border-[var(--border)]/35"></div>
              </div>

              <!-- Mode B: 10 numbered slots -->
              <div id="sugg-pane-top10" class="hidden space-y-2">
                <p class="text-[11px] text-[var(--ink-muted)]">اكتب على الأقل 3 إجابات (والأفضل كل العشرة حتى ننشره بسرعة):</p>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${top10Html}</div>
              </div>
            </div>

            <div>
              <label class="block text-xs font-bold mb-1" for="sugg-note">ملاحظة أو مصدر الترتيب (اختياري)</label>
              <textarea id="sugg-note" rows="2" maxlength="400" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="مثال: حسب تصنيف الفيفا، أو ملاحظة لتلميح معيّن" class="sugg-input text-xs"></textarea>
            </div>

            <div id="sugg-error" class="hidden text-xs font-bold px-3 py-2 rounded-lg border-2 border-dashed border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10"></div>

            <div class="flex gap-2 pt-2 border-t border-dashed border-[var(--border)]/40">
              <button id="btn-sugg-submit" type="submit" class="sketch-btn btn-blue flex-1 py-2.5 text-sm">إرسال الاقتراح</button>
              <button id="btn-sugg-cancel" type="button" class="sketch-btn btn-paper px-5 py-2.5 text-sm">إلغاء</button>
            </div>
          </form>
        </div>

        <div id="sugg-success-wrap" class="hidden py-6 text-center space-y-3">
          <div class="w-14 h-14 mx-auto rounded-full border-2 border-[var(--border)] bg-[var(--sage)] text-[#FAF5EB] flex items-center justify-center text-2xl font-bold shadow-[2px_2px_0_var(--shadow)]">✓</div>
          <h3 class="font-hand text-3xl font-bold text-[var(--sage)]">وصل اقتراحك، عاشت إيدك!</h3>
          <p class="text-xs sm:text-sm text-[var(--ink-soft)] max-w-sm mx-auto leading-relaxed">شكراً لمساهمتك في «سُلَّم». راح نراجع السؤال ونضيفه إذا ناسب اللعبة — تگدر ترسل فكرة ثانية بعد دقيقة.</p>
          <div class="flex justify-center gap-2 pt-2">
            <button id="btn-sugg-done" type="button" class="sketch-btn btn-blue px-6 py-2 text-sm">رجوع للعبة</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // 4. Inject native-looking CTA inside screen-home
    const homeScreen = $('screen-home');
    if (homeScreen && !$('home-suggest-cta')) {
      const cta = document.createElement('div');
      cta.id = 'home-suggest-cta';
      cta.className = 'mt-7 max-w-xl mx-auto sketch-soft p-3.5 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 border-2 border-dashed border-[var(--border)]/50';
      cta.innerHTML = `
        <div class="text-center sm:text-right">
          <div class="font-bold text-sm">عندك فكرة سؤال أو قائمة عشرية؟</div>
          <div class="text-[11px] text-[var(--ink-muted)]">اقترحها علينا وراح نراجعها ونضيفها للعبة.</div>
        </div>
        <button id="btn-open-suggest-home" type="button" class="sketch-btn btn-paper px-4 py-2 text-xs sm:text-sm font-bold shrink-0">+ اقترح سؤالاً</button>
      `;
      homeScreen.appendChild(cta);
      on('btn-open-suggest-home', 'click', () => openSuggestModal());
    }

    // 5. Inject subtle button inside screen-categories
    const catScreen = $('screen-categories');
    if (catScreen && !$('cat-suggest-cta')) {
      const wrap = document.createElement('div');
      wrap.id = 'cat-suggest-cta';
      wrap.className = 'mt-6 text-center';
      wrap.innerHTML = `
        <button id="btn-open-suggest-cat" type="button" class="sketch-btn btn-paper px-4 py-2 text-xs">
          ما لقيت القسم أو السؤال ببالك؟ <span class="font-bold text-[var(--accent-2)]">اقترح سؤالاً +</span>
        </button>
      `;
      catScreen.appendChild(wrap);
      on('btn-open-suggest-cat', 'click', () => openSuggestModal());
    }

    // 6. Inject compact link inside modal-end
    const endNext = $('btn-end-next');
    if (endNext && endNext.parentElement && !$('btn-open-suggest-end')) {
      const endBtn = document.createElement('button');
      endBtn.id = 'btn-open-suggest-end';
      endBtn.type = 'button';
      endBtn.className = 'sketch-btn btn-paper px-3 py-2 text-xs';
      endBtn.textContent = 'اقترح سؤالاً';
      endBtn.addEventListener('click', () => {
        $('modal-end').classList.add('hidden');
        openSuggestModal(state.question ? state.question.category : undefined);
      });
      endNext.parentElement.appendChild(endBtn);
    }

    // 7. Wire modal events
    // Wrap: passing closeSuggestModal directly hands it the click event
    // as `viaPop` (truthy), so button-close never popped our history
    // entry and the next Back was a dead press (v117).
    on('btn-close-sugg', 'click', () => closeSuggestModal());
    on('btn-sugg-cancel', 'click', () => closeSuggestModal());
    on('btn-sugg-done', 'click', () => closeSuggestModal());
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeSuggestModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeSuggestModal();
    });

    on('sugg-mode-quick', 'click', () => setSuggestMode('quick'));
    on('sugg-mode-top10', 'click', () => setSuggestMode('top10'));
    on('sugg-title', 'input', () => {
      $('sugg-title-count').textContent = `${$('sugg-title').value.length}/160`;
    });
    on('sugg-answers-text', 'input', updateQuickPreview);

    on('sugg-form', 'submit', submitSuggestion);
    populateSuggestCategories();
  }

  let suggSubmitting = false;
  async function submitSuggestion(e) {
    e.preventDefault();
    if (suggSubmitting) return;
    showSuggestError('');

    // Honeypot bot check — silently fake success without touching Firebase
    if ($('sugg-hp').value.trim()) {
      $('sugg-form-wrap').classList.add('hidden');
      $('sugg-success-wrap').classList.remove('hidden');
      return;
    }

    const dbUrl = getDbBaseUrl();
    if (!dbUrl || !dbUrl.startsWith('https://')) {
      showSuggestError('الربط بقاعدة البيانات غير متاح حالياً — حاول لاحقاً.');
      return;
    }

    const rate = getSuggestRate();
    const waitMs = SUGG_COOLDOWN_MS - (Date.now() - rate.lastAt);
    if (waitMs > 0) {
      const secs = Math.ceil(waitMs / 1000);
      showSuggestError(`انتظر ${secs} ثانية قبل إرسال اقتراح جديد.`);
      return;
    }
    if (rate.count >= SUGG_DAILY_MAX) {
      showSuggestError(`وصلت للحد اليومي للاقتراحات (${SUGG_DAILY_MAX} باليوم). شكراً لحماسك، ننتظرك باجر!`);
      return;
    }

    const categoryRaw = ($('sugg-cat').value || 'gen').trim().slice(0, 40);
    const allowedCats = new Set([...CATEGORIES.map((c) => c.id), 'new_cat', 'gen']);
    if (!allowedCats.has(categoryRaw) || !/^[A-Za-z0-9_-]{1,40}$/.test(categoryRaw)) {
      showSuggestError('اختر قسماً صحيحاً من القائمة.');
      return;
    }
    const category = categoryRaw;
    const title = $('sugg-title').value.trim().slice(0, 160);
    const author = $('sugg-author').value.trim().slice(0, 60);
    const note = $('sugg-note').value.trim().slice(0, 400);

    if (title.length < 5) {
      showSuggestError('اكتب عنوان سؤال واضح (5 أحرف على الأقل).');
      $('sugg-title').focus();
      return;
    }

    let items = [];
    let rawAnswers = '';
    if (suggestMode === 'top10') {
      const seenItems = new Set();
      for (let i = 0; i < 10; i++) {
        const val = ($(`sugg-item-${i}`).value || '').trim().slice(0, 80);
        const normKey = normalize(val);
        if (val && !seenItems.has(normKey)) { seenItems.add(normKey); items.push(val); }
      }
      if (items.length < 3) {
        showSuggestError('في وضع «قائمة الـ 10»، اكتب 3 إجابات على الأقل أو حوّل لوضع «إرسال سريع».');
        return;
      }
      rawAnswers = items.join('\n').slice(0, 1000);
    } else {
      rawAnswers = $('sugg-answers-text').value.trim().slice(0, 1000);
      if (rawAnswers) items = parseAnswersText(rawAnswers);
    }

    // Suggestions require a signed-in account since v107 (guest counts):
    // rules bind authorUid to the auth uid, closing unauthenticated flood.
    const suggUid = window.SullamMultiplayer && window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '';
    const suggToken = window.SullamMultiplayer && window.SullamMultiplayer.getIdToken
      ? await window.SullamMultiplayer.getIdToken().catch(() => '') : '';
    if (!suggUid || !suggToken) {
      showSuggestError('سجل دخولك أول حتى ترسل اقتراح.');
      return;
    }
    const id = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const payload = {
      authorUid: suggUid,
      id,
      category,
      title,
      mode: suggestMode,
      status: 'new', lang: (function(){try{return localStorage.getItem('sullam_lang')==='en'?'en':'ar';}catch(e){return 'ar';}})(),
      createdAt: { '.sv': 'timestamp' },
    };
    if (author) payload.author = author;
    if (note) payload.note = note;
    if (rawAnswers) payload.answers = rawAnswers;
    if (items.length) payload.items = items;

    const btn = $('btn-sugg-submit');
    suggSubmitting = true;
    btn.disabled = true;
    btn.textContent = 'جارٍ الإرسال...';

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const res = await fetch(`${dbUrl}/suggestions/${encodeURIComponent(id)}.json?auth=${encodeURIComponent(suggToken)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new Error('تعذر الإرسال حالياً بسبب إعدادات صلاحيات القاعدة — جرّب لاحقاً.');
        }
        throw new Error('تعذر إرسال الاقتراح حالياً، تأكد من الاتصال بالإنترنت.');
      }

      if (author) {
        try { localStorage.setItem('sullam_sugg_author', author); } catch (err) {}
      }
      recordSuggestSent();
      resetSuggestForm();
      $('sugg-form-wrap').classList.add('hidden');
      $('sugg-success-wrap').classList.remove('hidden');
      Sound.correct(1);
    } catch (err) {
      showSuggestError(err && err.name === 'AbortError' ? 'انتهت مهلة الإرسال — تأكد من الاتصال وحاول مرة ثانية.' : (err.message || 'صار خطأ أثناء الإرسال.'));
    } finally {
      if (timer) clearTimeout(timer);
      suggSubmitting = false;
      btn.disabled = false;
      btn.textContent = 'إرسال الاقتراح';
    }
  }

  /* -------------------------------------------------------------------
     NAVIGATION, THEME & SOUND
     ------------------------------------------------------------------- */
  on('go-solo', 'click', async () => {
    
    if (!(await ensureDataReady())) return;
    renderCategoryGrid();
    showScreen('screen-categories');
  });

  on('go-daily', 'click', async () => {
    if (dailyBusy) { toast('جارٍ فتح تحدي اليوم… انتظر لحظة'); return; }
    dailyBusy = true; updateDailyCard();
    try { await openDaily(); } finally { dailyBusy = false; updateDailyCard(); }
  });
  async function openDaily() {
    // Refresh first: a just-clicked verification link must count without
    // sign-out (stale emailVerified cache, v92).
    const mp = window.SullamMultiplayer;
    const registered = mp ? (mp.refreshRegistered ? await mp.refreshRegistered() : mp.isRegistered()) : false;
    if (!registered) {
      toast(mp && !mp.isGuest() ? 'أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم' : 'لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم');
      return;
    }
    
    if (verifierOn() && !getDailyDone()) { startServerRound('daily'); return; }
    if (!(await ensureDataReady())) return;
    const q = pickTodayDailyQuestion();
    if (!q) {
      toast('لا يوجد سؤال لتحدي اليوم حالياً');
      return;
    }
    const done = getDailyDone();
    // Claim the attempt at START (create-only dailyClaims node). Blocks
    // only on a definitive already-claimed result; while the hardened
    // RTDB rules are undeployed the claim is permission-denied and Daily
    // continues as before, with a console warning (see multiplayer.js).
    let claimId = '';
    if (!done && window.SullamMultiplayer && window.SullamMultiplayer.claimDailyAttempt) {
      const claim = await window.SullamMultiplayer.claimDailyAttempt({
        windowId: getDailyWindow().id,
        questionId: q.id,
        lang: localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar',
      });
      if (claim && claim.reason === 'already-claimed') {
        toast('بدأت تحدي اليوم قبل — المحاولة تنحسب من تبدي، انتظر باجر');
        return;
      }
      if (claim && claim.ok) claimId = claim.claimId;
      else console.warn('[sullam] daily claim not enforced yet:', claim && claim.reason);
    }
    loadQuestion(q, 'daily');
    state.dailyClaimId = claimId;
    if (done) {
      state.active = false;
      hideDailyControls(); // loadQuestion re-showed guess/hint/reveal
      if (verifierOn()) {
        // Titles-only bank: names are not on this device. Show the locked
        // score/slots honestly instead of a blank revealed ladder.
        state.score = Number(done.score) || 0;
        state.found = new Set();
        state.hinted = new Set();
        (Array.isArray(done.slots) ? done.slots : []).forEach((slot, i) => {
          if (slot === 'correct' || slot === 'hint') state.found.add(i);
          if (slot === 'hint') state.hinted.add(i);
        });
        $('score-val').textContent = String(state.score);
        $('q-progress-text').textContent = `${state.found.size} / ${q.items.length}`;
        renderLadder(false);
      } else {
        renderLadder(true);
      }
      window.__sullamResultReview = true; // reviewing today's result (v117)
      $('daily-done-card').classList.remove('hidden');
      $('daily-done-score').textContent = String(done.score);
      $('daily-chart-holder').innerHTML = buildDailyChart(done.score);
      const ret = getRetention();
      if (ret) {
        const doneTotal = typeof done.total === 'number' ? done.total : q.items.length;
        const doneFound = typeof done.found === 'number' ? done.found : 0;
        const doneSlots = Array.isArray(done.slots) ? done.slots : [];
        ret.renderResultCard('#ret-result-card', {
          challengeNumber: getDailyChallengeNumber(),
          solvedCount: doneFound,
          total: doneTotal,
          slots: doneSlots,
          shareUrl: getCleanShareUrl(),
        });
      }
      renderDailyLeaderboardCard(done);
    }
  }

  on('go-speed', 'click', () => {
    
    startSpeedRound();
  });

  if ($('btn-open-lb-home')) {
    on('btn-open-lb-home', 'click', openLeaderboardModal);
  }
  if ($('btn-lb-modal-refresh')) {
    on('btn-lb-modal-refresh', 'click', openLeaderboardModal);
  }
  if ($('btn-lb-modal-play')) {
    on('btn-lb-modal-play', 'click', () => {
      $('modal-leaderboard').classList.add('hidden');
      $('go-daily').click();
    });
  }
  if ($('modal-leaderboard')) {
    on('modal-leaderboard', 'click', (e) => {
      if (e.target === $('modal-leaderboard')) $('modal-leaderboard').classList.add('hidden');
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('modal-leaderboard') && !$('modal-leaderboard').classList.contains('hidden')) {
      $('modal-leaderboard').classList.add('hidden');
    }
  });

  on('go-friends', 'click', () => {
    
    $('input-player-name').value = state.playerName;
    setupCreateLobby();
    showScreen('screen-friends');
  });

  async function leaveRoomIfNeeded() {
    const mp = window.SullamMultiplayer;
    const mpCode = mp && mp.getRoomCode ? mp.getRoomCode() : null;
    const searching = Boolean(mp && mp.isSearching && mp.isSearching());
    // An in-flight search counts even before any room exists (v114):
    // otherwise home/back during the initial search left it running and
    // it yanked the player into a lobby after they had already left.
    if (state.roomCode || mpCode || searching) {
      if (state.active && !(await window.SullamDialog.confirm('تغادر الغرفة وتنهي جولتك؟', { title: 'مغادرة الغرفة', confirmText: 'مغادرة', danger: true }))) return false;
      // Home/back/popstate from a populated lobby confirm too (v121),
      // any role — previously only an active round or a search asked,
      // so a guest/host waiting with friends left silently.
      if (!state.active && mp && mp.roomOthersOnline && mp.roomOthersOnline() > 0
        && !(await mp.confirmLeavePopulatedLobby())) return false;
      // Back/home while waiting for opponents abandons the search —
      // confirm instead of silently dropping out of the queue (v113).
      if (!state.active && searching && !(mp && mp.roomOthersOnline && mp.roomOthersOnline() > 0)
        && !(await window.SullamDialog.confirm('تترك البحث عن خصوم وتطلع من غرفة الانتظار؟', { title: 'ترك البحث', confirmText: 'اترك البحث', danger: true }))) return false;
      clearInterval(state.roomTimer); state.active = false;
      if (mp) await mp.leaveRoom(); // also cancels the in-flight search
    }
    return true;
  }
  function roundInProgress() {
    return state.active && (state.mode === 'daily' || state.mode === 'speed' || state.mode === 'room'
      || state.found.size > 0 || state.score > 0 || state.attempts < 5 || state.hintsUsed > 0);
  }
  async function confirmAbandon() {
    if (!roundInProgress()) return true;
    if (state.mode === 'room') return leaveRoomIfNeeded();
    const msg = state.mode === 'daily'
      ? 'تترك تحدي اليوم؟ محاولتك اليوم تنحسب عليك وما تقدر تعيدها.'
      : state.mode === 'speed'
        ? 'تترك الدقيقة الذهبية؟ نتيجتك الحالية ما راح تنحفظ.'
        : 'تترك هاي الجولة؟ تقدمك بيها راح يضيع.';
    if (!(await window.SullamDialog.confirm(msg, { title: 'ترك الجولة', confirmText: 'اتركها', danger: true }))) return false;
    state.sessionGen += 1; // in-flight guess/finish/next must not resurrect abandoned round
    state.active = false; state.verifierRoundId = ''; window.__sullamResultReview = false; // abandoned (incl. Daily): Forward must not resurrect it (v112)
    stopSpeedTimer(); clearInterval(state.roomTimer);
    window.__sullamInGame = false;
    return true;
  }
  // Browser/Android back: walk internal screens, close overlays first,
  // and confirm before abandoning a live round.
  try { history.replaceState({ sullamScreen: currentScreen }, '', location.pathname + location.search); } catch (e) {}
  window.addEventListener('popstate', async (e) => {
    if ((e && e.__sullamDialogHandled)
      || (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen())
      || window.__sullamDialogSuppressPop) return; // dialog cancels itself on Back
    if (window.__sullamSuggestSuppressPop) { window.__sullamSuggestSuppressPop = 0; return; } // synthetic pop from suggest button-close (v116)
    const openOverlay = ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest']
      .map((id) => $(id)).find((el) => el && !el.classList.contains('hidden'));
    if (openOverlay) {
      if (openOverlay.id === 'modal-suggest') { closeSuggestModal(true); return; } // entry already popped; don't push a replacement (v116)
      if (openOverlay.id === 'profile-drawer' && window.SullamMultiplayer && window.SullamMultiplayer.closeProfile) {
        window.SullamMultiplayer.closeProfile(); // hides + unlocks scroll + drops unsaved avatar pick (v118)
      } else {
        openOverlay.classList.add('hidden');
      }
      // Explicit scroll-lock sync (v118): don't rely on the
      // MutationObserver alone — Back-closing the profile left the
      // body locked. Keep the lock only if another overlay is open.
      const stillOpen = ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest']
        .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
      document.body.classList.toggle('overlay-open', stillOpen);
      try { history.pushState({ sullamScreen: currentScreen }, '', location.pathname + location.search); } catch (err) {}
      return;
    }
    let target = (e.state && e.state.sullamScreen) || 'screen-home';
    if (target === 'screen-play' && !state.active) target = 'screen-home'; // Forward must not resurrect a dead/abandoned round (v112: verifierRoundId alone is not live)
    if (target === currentScreen) return;
    if (currentScreen === 'screen-play' && !(await confirmAbandon())) {
      try { history.pushState({ sullamScreen: currentScreen }, '', location.pathname + location.search); } catch (err) {}
      return;
    }
    if (currentScreen === 'screen-friends' && (state.roomCode || (window.SullamMultiplayer && ((window.SullamMultiplayer.getRoomCode && window.SullamMultiplayer.getRoomCode()) || (window.SullamMultiplayer.isSearching && window.SullamMultiplayer.isSearching())))) && !(await leaveRoomIfNeeded())) {
      try { history.pushState({ sullamScreen: currentScreen }, '', location.pathname + location.search); } catch (err) {}
      return;
    }
    navFromPop = true;
    try { showScreen(target); } finally { navFromPop = false; }
  });
  on('btn-play-back', 'click', async () => {
    if (!(await confirmAbandon())) return;
    if (state.mode === 'solo') { renderCategoryGrid(); showScreen('screen-categories'); return; }
    // Finished room round: Back is still a lobby exit (v121) — confirm
    // + actually leave instead of showing home while still in the room.
    if (state.mode === 'room' && !(await leaveRoomIfNeeded())) return;
    showScreen('screen-home');
  });

  on('btn-home-logo', 'click', async () => { if (currentScreen === 'screen-play' && !(await confirmAbandon())) return; if (await leaveRoomIfNeeded()) showScreen('screen-home'); });
  document.querySelectorAll('.btn-back-home').forEach((b) => b.addEventListener('click', async () => { if (currentScreen === 'screen-play' && !(await confirmAbandon())) return; if (await leaveRoomIfNeeded()) showScreen('screen-home'); }));
  on('btn-play-rules', 'click', () => { Sound.open(); $('modal-rules').classList.remove('hidden'); });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { Sound.close(); $(b.dataset.close).classList.add('hidden'); }));

  // Login-gate labels (v114): one sync from the CURRENT session
  // language + mute state, called on every sound/music toggle and from
  // i18n apply() — header changes used to leave the gate labels stale
  // for the next sign-out. Session lang (getLang), not stored pref:
  // a room-language session must label the gate in that language.
  function syncGateControls() {
    const en = window.SullamI18n && window.SullamI18n.getLang
      ? window.SullamI18n.getLang() === 'en'
      : localStorage.getItem('sullam_lang') === 'en';
    const langBtn = $('gate-btn-lang');
    if (langBtn) langBtn.textContent = en ? 'عربي' : 'EN';
    const muteBtn = $('gate-btn-mute');
    if (muteBtn) { const off = Sound.isMuted() && Sound.isMusicMuted(); muteBtn.textContent = en ? (off ? 'Sound: off' : 'Sound: on') : (off ? 'الصوت: مكتوم' : 'الصوت: شغال'); }
  }
  function syncSoundIcons() {
    $('icon-sound-on').classList.toggle('hidden', Sound.isMuted());
    $('icon-sound-off').classList.toggle('hidden', !Sound.isMuted());
    $('icon-music-on').classList.toggle('hidden', Sound.isMusicMuted());
    $('icon-music-off').classList.toggle('hidden', !Sound.isMusicMuted());
    syncGateControls();
  }
  syncSoundIcons();
  on('btn-sound', 'click', () => { Sound.toggle(); syncSoundIcons(); if (!Sound.isMuted()) Sound.click(); });
  on('btn-music', 'click', () => { Sound.toggleMusic(); syncSoundIcons(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.id === 'btn-sound' || b.id === 'btn-music') return;
    let kind = 'default';
    if (b.dataset.avatar) kind = 'avatar';
    else if (b.classList.contains('btn-red')) kind = 'danger';
    else if (b.classList.contains('btn-blue') || b.classList.contains('btn-orange')) kind = 'primary';
    else if (b.classList.contains('btn-back-home') || b.dataset.close) kind = 'back';
    else if (b.closest('#category-grid') || b.classList.contains('category-card')) kind = 'category';
    else if (b.id === 'btn-theme' || b.id === 'btn-lang') kind = 'toggle';
    else if (b.closest('[role="tablist"]') || b.dataset.tab) kind = 'tab';
    Sound.click(kind);
  });

  function syncThemeIcons() {
    const d = document.documentElement.classList.contains('dark');
    $('icon-moon').classList.toggle('hidden', d);
    $('icon-sun').classList.toggle('hidden', !d);
  }
  on('btn-theme', 'click', () => {
    const d = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('sullam_theme', d ? 'dark' : 'light'); } catch (e) {}
    syncThemeIcons();
  });

  if (getDbBaseUrl()) {
    if ($('fb-dot')) $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
  }
  // Login-gate controls: language + mute reachable before sign-in.
  on('gate-btn-lang', 'click', () => {
    const cur = window.SullamI18n && window.SullamI18n.getLang ? window.SullamI18n.getLang() : localStorage.getItem('sullam_lang');
    const next = cur === 'en' ? 'ar' : 'en';
    if (window.SullamI18n) window.SullamI18n.setLang(next);
    else try { localStorage.setItem('sullam_lang', next); } catch (e) {}
    syncGateControls();
  });
  on('gate-btn-mute', 'click', () => { const off = Sound.isMuted() && Sound.isMusicMuted(); if (Sound.isMuted() === off) Sound.toggle(); if (Sound.isMusicMuted() === off) Sound.toggleMusic(); syncSoundIcons(); syncGateControls(); });
  syncGateControls();
  // Keyboard: visualViewport offset keeps guess bar + toast above keyboard.
  if (window.visualViewport) {
    const syncKb = () => {
      const vv = window.visualViewport;
      const offset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty('--kb-offset', offset + 'px');
      document.body.classList.toggle('kb-open', offset > 80);
    };
    window.visualViewport.addEventListener('resize', syncKb);
    window.visualViewport.addEventListener('scroll', syncKb);
    syncKb();
  }
  injectSuggestionsUI();
  syncThemeIcons();
  showScreen('screen-home');
  loadGameData();

  // Overlay scroll-lock: any visible modal/drawer locks body scroll.
  const syncOverlayLock = () => {
    const open = ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest']
      .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    document.body.classList.toggle('overlay-open', open);
  };
  new MutationObserver(syncOverlayLock).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });

  // Hooks for js/multiplayer.js (real rooms, no ghost players)
  window.SullamGame = {
    toast,
    syncGateControls,
    // Language toggle re-renders category counts (v119); guarded by the
    // language the grid was last rendered in so i18n apply() sweeps
    // don't re-render (and re-trigger the observer) every time.
    rerenderCategoryGridIfLangChanged() {
      const grid = $('category-grid');
      const lang = (window.SullamI18n && window.SullamI18n.getLang)
        ? window.SullamI18n.getLang() : (localStorage.getItem('sullam_lang') || 'ar');
      if (grid && grid.children.length && categoryGridLang !== lang) renderCategoryGrid();
    },
    updateDailyCard,
    setPlayerName(name) {
      state.playerName = name;
      try { localStorage.setItem('sullam_name', name); } catch (e) {}
    },
    setRoomCode(code) {
      state.roomCode = code;
      const arc = $('active-room-code');
      if (arc) arc.textContent = code ? String(code).replace(/^(SL)(.+)$/, '$1-$2') : '-----';
    },
    resetUserLocalState() {
      state.sessionGen += 1;
      // Sign-out / account switch must never resurrect the old game screen
      // for the next session: stop every timer, drop round+room state,
      // close overlays, and land on home menus.
      clearInterval(state.roomTimer); state.roomTimer = null;
      clearInterval(state.rivalTimer); state.rivalTimer = null;
      stopSpeedTimer();
      state.playerName = 'لاعب';
      state.seen = new Set();
      state.mode = 'home';
      state.active = false;
      state.question = null;
      state.found = new Set(); state.hinted = new Set();
      state.attempts = 5; state.score = 0; state.combo = 0; state.hintsUsed = 0;
      state.roomCode = null; state.roomPlayers = {}; state.myUid = '';
      state.roomEndsAt = 0; state.speedRun = null; state.speedEndAt = 0;
      state.verifierRoundId = ''; state.finishedRoundId = '';
      state.finishBusy = false; state.startBusy = false; state.hintBusy = false; state.finishFailed = false; state.serverClockOffset = 0;
      const nb = $('btn-end-next'); if (nb) nb.disabled = false;
      state.dailyWindowId = ''; state.dailyDate = ''; state.dailyQuestionId = ''; state.dailyClaimId = '';
      ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest']
        .forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
      document.body.classList.remove('overlay-open');
      updateHomeSpeedBadge();
      showScreen('screen-home');
    },
    setRoomVisibility(v) { state.roomVisibility = v === 'public' ? 'public' : 'private'; },
    setRoomPlayers(players, myUid) {
      state.roomPlayers = players || {};
      state.myUid = myUid || '';
      if (state.mode === 'room') renderRoomBoard();
      if (state.finishedRoundId && !state.active && state.mode === 'room') {
        const ps = Object.entries(state.roomPlayers);
        const allDone = ps.length > 0 && ps.every(([uid, pl]) => uid === state.myUid || (pl && pl.done));
        if (allDone || (state.roomEndsAt && Date.now() >= state.roomEndsAt)) tryRevealFinished();
      }
    },
    async randomQuestionId() {
      if (!QUESTION_BANK.length) await ensureDataReady();
      if (!QUESTION_BANK.length) return null;
      const pool = byLang(QUESTION_BANK);
      if (!pool.length) return null;
      return pool[Math.floor(Math.random() * pool.length)].id;
    },
    showLobby() { const m=$('modal-end'); if(m) m.classList.add('hidden'); state.active=false; clearInterval(state.roomTimer); showScreen('screen-friends'); switchFriendsTab('create'); },
    showHome() { state.mode='home'; state.active=false; window.__sullamInGame=false; clearInterval(state.roomTimer); showScreen('screen-home'); },
    showEmote(name, emoji) {
      const pop = $('emote-pop');
      if (!pop) { toast(`${emoji} ${name}`); return; }
      pop.textContent = `${emoji} ${name}`;
      pop.style.opacity = '1';
      pop.style.visibility = 'visible';
      clearTimeout(pop._hide);
      pop._hide = setTimeout(() => { pop.style.opacity = '0'; pop.style.visibility = 'hidden'; }, 2500);
    },
    async loadRoomQuestion(questionId, code, startedAt, timerSecs, roundId) {
      state.roomCode = code;
      if (verifierOn()) {
        if (!/^[a-f0-9]{32}$/.test(String(roundId || ''))) {
          toast('صاحب الغرفة على نسخة قديمة — حدّثوا الصفحة وابدوا جولة جديدة');
          return false;
        }
        try {
          const resp = await window.SullamVerifier.join(roundId);
          const dur = Number(timerSecs) || 90;
          if (resp.serverNow) state.serverClockOffset = Number(resp.serverNow) - Date.now();
          const alignedStart = resp.expiresAt ? resp.expiresAt - state.serverClockOffset - dur * 1000 : startedAt;
          applyServerView(resp, 'room', { startedAt: alignedStart, timerSecs: dur });
          if (resp.done) finishServerRound(state.found.size >= state.question.items.length);
          return true;
        } catch (e) {
          toast(e && e.code === 'round_expired' ? 'انتهت جولة الغرفة' : `تعذر دخول جولة الغرفة (${(e && e.code) || 'network'}) — اضغط «ادخل الجولة» للمحاولة`);
          return false;
        }
      }
      if (!QUESTION_BANK.length) await ensureDataReady();
      const q = QUESTION_BANK.find((item) => item.id === questionId);
      if (!q) { toast('تعذر تحميل سؤال الغرفة — حدّث الصفحة'); return false; }
      loadQuestion(q, 'room', { startedAt, timerSecs });
      if (window.SullamMultiplayer) window.SullamMultiplayer.syncScore(0, 0, 5, false);
      return true;
    },
  };

  document.querySelectorAll('[data-emote]').forEach((b) => b.addEventListener('click', () => {
    if (window.SullamGame) window.SullamGame.showEmote(state.playerName || 'أنت', b.dataset.emote);
    if (window.SullamMultiplayer) window.SullamMultiplayer.sendEmote(b.dataset.emote);
  }));

  const shareBtn = document.getElementById('btn-share-result');
  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      const score = document.getElementById('end-score').textContent;
      if (window.SullamMultiplayer) {
        window.SullamMultiplayer.shareGame('جمعت ' + score + ' نقطة بلعبة سُلَّم — تكدر تتفوق عليّ؟');
      }
    });
  }
})();
