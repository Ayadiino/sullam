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
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.opacity = '0'; }, 2800);
  }

  function safeParseSet(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      return new Set(Array.isArray(parsed) ? parsed : []);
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
    playerName: localStorage.getItem('sullam_name') || 'لاعب',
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
  };

  const saveSeen = () => {
    try { localStorage.setItem('sullam_seen', JSON.stringify([...state.seen])); } catch (e) {}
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

  // Daily challenge renews every 8 hours (Baghdad time: 00:00, 08:00, 16:00).
  function getDailyWindow() {
    const baghdad = new Date(Date.now() + 3 * 3600 * 1000);
    const slot = Math.floor(baghdad.getUTCHours() / 8);
    const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth()+1).padStart(2,'0')}-${String(baghdad.getUTCDate()).padStart(2,'0')}`;
    const nextSlotUtcMs = Date.UTC(
      baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate(), (slot + 1) * 8, 0, 0
    );
    return {
      id: `${date}-${slot}`,
      date,
      slot,
      msUntilNext: Math.max(0, nextSlotUtcMs - baghdad.getTime()),
    };
  }

  function formatDailyRenewal(ms) {
    const totalMins = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return h > 0 ? `${h}س ${m}د` : `${m}د`;
  }

  function getDailyDone() {
    try {
      const r = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
      if (!r) return null;
      const win = getDailyWindow();
      if (r.windowId) return r.windowId === win.id ? r : null;
      // Legacy daily record (pre 8-hour windows): lock only the current window.
      return r.date === win.date ? { ...r, windowId: win.id } : null;
    } catch (e) {
      return null;
    }
  }

  /* -------------------------------------------------------------------
     DAILY LEADERBOARD (Firebase RTDB: /leaderboard/daily/{YYYY-MM-DD})
     ------------------------------------------------------------------- */
  const LB_NAME_KEY = 'sullam_lb_name';

  function getSavedLbName() {
    const saved = localStorage.getItem(LB_NAME_KEY) || localStorage.getItem('sullam_name') || '';
    return saved === 'لاعب' ? '' : saved;
  }

  function sanitizeLbName(raw) {
    return String(raw || '')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 20);
  }

  async function fetchDailyLeaderboard(dateKey) {
    const dbUrl = getDbBaseUrl();
    if (!dbUrl || !dbUrl.startsWith('https://')) {
      return { ok: false, reason: 'offline', rows: [] };
    }
    const base = `${dbUrl}/leaderboard/daily/${encodeURIComponent(dateKey)}.json`;
    const indexedUrl = `${base}?orderBy=%22score%22&limitToLast=20`;

    async function doGet(url) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 6500) : null;
      try {
        return await fetch(url, {
          cache: 'no-store',
          signal: controller ? controller.signal : undefined,
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    try {
      let res = await doGet(indexedUrl);
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: 'rules', rows: [] };
      }
      if (res.status === 400) {
        res = await doGet(base);
        if (res.status === 401 || res.status === 403) {
          return { ok: false, reason: 'rules', rows: [] };
        }
      }
      if (!res.ok) {
        return { ok: false, reason: 'network', rows: [] };
      }
      const raw = await res.json();
      const rows = toList(raw)
        .filter((it) => it && typeof it === 'object' && typeof it.name === 'string')
        .map((it) => ({
          _key: String(it._key || ''),
          name: sanitizeLbName(it.name) || 'لاعب',
          score: Math.max(0, Math.min(130, Math.round(Number(it.score) || 0))),
          found: Math.max(0, Math.min(10, Math.round(Number(it.found) || 0))),
          total: Math.max(1, Math.min(10, Math.round(Number(it.total) || 10))),
          streak: Math.max(0, Math.min(3650, Math.round(Number(it.streak) || 0))),
          submittedAt: Number(it.submittedAt) || Number.MAX_SAFE_INTEGER,
        }))
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          if (b.found !== a.found) return b.found - a.found;
          return a.submittedAt - b.submittedAt;
        })
        .slice(0, 20);
      return { ok: true, rows };
    } catch (e) {
      return { ok: false, reason: 'network', rows: [] };
    }
  }

  function renderLbRowsHtml(res, highlightId) {
    if (!res.ok) {
      if (res.reason === 'rules') {
        return '<p class="text-xs text-center text-[var(--amber)] font-semibold py-3 leading-relaxed">لوحة المتصدرين تحتاج نشر قواعد الأمان في Firebase لتفعيلها.</p>';
      }
      if (res.reason === 'offline') {
        return '<p class="text-xs text-center text-[var(--ink-muted)] py-3">الربط الأونلاين غير مفعّل حالياً.</p>';
      }
      return '<p class="text-xs text-center text-[var(--accent)] font-semibold py-3">تعذر تحميل الترتيب حالياً — تأكد من الاتصال بالإنترنت.</p>';
    }
    if (!res.rows.length) {
      return '<p class="text-xs text-center text-[var(--ink-muted)] py-3">لا توجد نتائج مسجّلة اليوم بعد — كن أول متصدر!</p>';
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
          <span class="lb-name">${escapeHtml(r.name)}</span>${isMe ? '<span class="text-[10px] text-[var(--accent-2)]">(أنت)</span>' : ''}
          <div class="lb-meta">
            ${streakBadge}
            <span class="text-[var(--ink-muted)]">${r.found}/${r.total}</span>
            <span class="lb-score">${r.score}</span>
          </div>
        </div>
      `;
    }).join('')}</div>`;
  }

  async function renderDailyLeaderboardCard(done) {
    const host = $('daily-leaderboard-card');
    if (!host) return;
    const today = (done && done.date) || getBaghdadDate();
    const dbReady = /^https:\/\//.test(getDbBaseUrl());
    const submitted = Boolean(done && done.submittedLb);
    const savedName = escapeHtml((done && done.lbName) || getSavedLbName());

    let submitBlock = '';
    if (done && dbReady) {
      if (submitted) {
        submitBlock = `
          <div class="text-xs font-bold text-[var(--sage)] bg-[var(--sage)]/10 border border-dashed border-[var(--sage)] rounded-lg px-3 py-2 mb-2.5 text-center">
            ✓ نتيجتك مسجّلة اليوم باسم «<span class="i18n-skip">${escapeHtml(done.lbName || 'لاعب')}</span>»
          </div>
        `;
      } else {
        submitBlock = `
          <form id="lb-submit-form" class="flex gap-2 w-full min-w-0 mb-2" autocomplete="off">
            <input id="lb-name-input" type="text" maxlength="20" value="${savedName}" placeholder="اكتب اسمك للترتيب..." class="flex-1 min-w-0 w-full bg-[var(--bg-card)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-xs sm:text-sm font-semibold focus:outline-none" />
            <button id="lb-submit-btn" type="submit" class="sketch-btn btn-blue px-3.5 py-2 text-xs shrink-0">أرسل نتيجتي</button>
          </form>
          <p id="lb-submit-msg" class="hidden text-[11px] font-bold mb-2 text-center"></p>
        `;
      }
    }

    host.innerHTML = `
      <div class="flex items-center justify-between gap-2 mb-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-hand text-xl font-bold leading-none">🏆 متصدرو اليوم</span>
          <span class="text-[10px] font-mono text-[var(--ink-muted)]">${escapeHtml(today)}</span>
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
      const latestDone = getDailyDone() || done;
      const res = await fetchDailyLeaderboard(today);
      wrap.innerHTML = renderLbRowsHtml(res, latestDone && latestDone.lbEntryId ? latestDone.lbEntryId : '');
    };

    const refBtn = $('btn-lb-refresh');
    if (refBtn) refBtn.addEventListener('click', () => { loadRows(); });

    const form = $('lb-submit-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = $('lb-submit-msg');
        const inp = $('lb-name-input');
        const btn = $('lb-submit-btn');
        const showMsg = (txt, isErr) => {
          if (!msg) return;
          msg.textContent = txt;
          msg.className = `text-[11px] font-bold mb-2 text-center ${isErr ? 'text-[var(--accent)]' : 'text-[var(--sage)]'}`;
        };

        const currentDone = getDailyDone();
        if (!currentDone) {
          showMsg('أكمل تحدي اليوم أولاً قبل إرسال النتيجة.', true);
          return;
        }
        if (currentDone.submittedLb) {
          renderDailyLeaderboardCard(currentDone);
          return;
        }

        const cleanName = sanitizeLbName(inp ? inp.value : '');
        if (cleanName.length < 2) {
          showMsg('اكتب اسماً من حرفين على الأقل.', true);
          if (inp) inp.focus();
          return;
        }

        const dbUrl = getDbBaseUrl();
        if (!dbUrl || !dbUrl.startsWith('https://')) {
          showMsg('الربط الأونلاين غير متاح حالياً.', true);
          return;
        }

        const ret = getRetention();
        const retState = ret && typeof ret.getState === 'function' ? ret.getState() : null;
        const entryId = `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const totalVal = Math.max(1, Math.min(10, Math.round(Number(currentDone.total) || 10)));
        const foundVal = Math.max(0, Math.min(totalVal, Math.round(Number(currentDone.found) || 0)));
        const scoreVal = Math.max(0, Math.min(130, Math.round(Number(currentDone.score) || 0)));
        const streakVal = Math.max(0, Math.min(3650, Math.round(Number(retState && retState.streak) || 0)));

        const payload = {
          name: cleanName,
          score: scoreVal,
          found: foundVal,
          total: totalVal,
          streak: streakVal,
          submittedAt: { '.sv': 'timestamp' },
        };

        btn.disabled = true;
        btn.textContent = 'جارٍ الإرسال...';
        try {
          const putUrl = `${dbUrl}/leaderboard/daily/${encodeURIComponent(currentDone.date)}/${encodeURIComponent(entryId)}.json`;
          const res = await fetch(putUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
              throw new Error('تعذر التسجيل — تأكد من نشر قواعد أمان leaderboard في Firebase.');
            }
            throw new Error('تعذر إرسال النتيجة، تأكد من الاتصال بالإنترنت.');
          }
          const updated = {
            ...currentDone,
            submittedLb: true,
            lbEntryId: entryId,
            lbName: cleanName,
          };
          try {
            localStorage.setItem('sullam_daily', JSON.stringify(updated));
            localStorage.setItem(LB_NAME_KEY, cleanName);
            localStorage.setItem('sullam_name', cleanName);
          } catch (err) {}
          state.playerName = cleanName;
          Sound.correct(1);
          toast('تم تسجيل نتيجتك في لوحة متصدري اليوم! 🏆');
          renderDailyLeaderboardCard(updated);
        } catch (err) {
          showMsg(err.message || 'صار خطأ أثناء إرسال النتيجة.', true);
          btn.disabled = false;
          btn.textContent = 'أرسل نتيجتي';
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
    
    const today = getBaghdadDate();
    if (dateEl) dateEl.textContent = today;
    body.innerHTML = '<p class="text-xs text-center text-[var(--ink-muted)] py-5">جارٍ تحميل ترتيب اليوم...</p>';
    modal.classList.remove('hidden');
    const done = getDailyDone();
    const res = await fetchDailyLeaderboard(today);
    body.innerHTML = renderLbRowsHtml(res, done && done.lbEntryId ? done.lbEntryId : '');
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
      return r && typeof r.score === 'number' ? r : null;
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

  function finishSpeedRun() {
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
    if (endNextBtn) endNextBtn.textContent = 'جولة سرعة جديدة';
    $('end-kicker').textContent = 'انتهت الدقيقة الذهبية';
    $('end-title').textContent = totalCorrect >= 20 ? 'سرعة رهيبة!' : 'محاولة حلوة';
    $('end-score').textContent = String(state.score);
    $('end-found').textContent = `${totalCorrect}`;
    state.speedRun = null;
    if (window.SullamMultiplayer) window.SullamMultiplayer.recordResult('speed', state.score, totalCorrect);
    $('modal-end').classList.remove('hidden');
  }

  function showScreen(id) {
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
      const dailyDone = getDailyDone();
      $('home-daily-badge').textContent = dailyDone
        ? `يتجدد بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)}`
        : `متاح · يتجدد بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)}`;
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
  function renderCategoryGrid() {
    const grid = $('category-grid');
    grid.textContent = '';
    CATEGORIES.forEach((cat) => {
      const lang = localStorage.getItem('sullam_lang') || 'ar';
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
      const titleText = found || revealAll ? escapeHtml(it.name) : '— — —';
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
    const buckets = [
      { lbl: '0-30', n: 12 }, { lbl: '31-60', n: 28 },
      { lbl: '61-90', n: 41 }, { lbl: '91-110', n: 32 }, { lbl: '111+', n: 18 },
    ];
    const idx = myScore > 110 ? 4 : myScore > 90 ? 3 : myScore > 60 ? 2 : myScore > 30 ? 1 : 0;
    buckets[idx].n += 1;
    const max = Math.max(...buckets.map((b) => b.n));
    const bars = buckets.map((b, i) => {
      const h = Math.round((b.n / max) * 76);
      const x = 18 + i * 62;
      const y = 96 - h;
      const me = i === idx;
      return `<rect x="${x}" y="${y}" width="40" height="${h}" rx="4" fill="${me ? 'var(--accent)' : 'var(--accent-2)'}" opacity="${me ? 1 : 0.72}"/>
              <text x="${x + 20}" y="${y - 5}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--ink)">${me ? 'أنت' : b.n}</text>
              <text x="${x + 20}" y="114" text-anchor="middle" font-size="10" fill="var(--ink-muted)">${b.lbl}</text>`;
    }).join('');
    return `<svg viewBox="0 0 330 124" class="w-full h-auto">${bars}</svg>`;
  }

  /* -------------------------------------------------------------------
     GAMEPLAY
     ------------------------------------------------------------------- */
  function loadQuestion(q, mode, opts = {}) {
    if (!opts.keepTimer) stopSpeedTimer();
    clearInterval(state.rivalTimer);
    state.mode = mode;
    state.question = q;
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
    $('feedback-note').classList.add('hidden');
    $('hint-box').classList.add('hidden');
    $('wrong-wrap').classList.add('hidden');
    $('wrong-list').textContent = '';
    $('daily-done-card').classList.add('hidden');
    if ($('ret-result-card')) $('ret-result-card').innerHTML = '';
    $('btn-new-q').classList.toggle('hidden', mode === 'daily' || mode === 'speed');
    // Golden Minute: no reveal button — revealing must not farm new questions.
    // A question only ends by completing it or exhausting attempts.
    if ($('btn-reveal')) $('btn-reveal').classList.toggle('hidden', mode === 'speed');
    $('room-live-board').classList.toggle('hidden', mode !== 'room');
    if ($('speed-timer-wrap')) $('speed-timer-wrap').classList.toggle('hidden', mode !== 'speed' && mode !== 'room');
    if ($('daily-leaderboard-card')) $('daily-leaderboard-card').innerHTML = '';

    renderDots();
    renderLadder(false);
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
        finishRound(false);
      }
    };
    tick();
    state.roomTimer = setInterval(tick, 500);
  }

  function pickNextSolo() {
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
    // A date-scheduled question serves the first window of its day;
    // later windows rotate deterministically through the pool.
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
    state.active = false;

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

    renderLadder(true);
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
        completedAt: Date.now(),
        score: state.score,
        found: state.found.size,
        total: totalItems,
        slots,
      };
      try {
        localStorage.setItem('sullam_daily', JSON.stringify(dailyObj));
        localStorage.removeItem('sullam_daily_claim');
        if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(dailyObj);
      } catch (e) {}
      if (ret && !(opts.revealed && state.found.size === 0)) {
        ret.onDailyComplete({ solvedCount: state.found.size, total: totalItems, perfect: won });
      }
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
          : state.mode === 'room' ? 'ريماتش' : 'سؤال ثاني';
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
    if (!(opts.revealed && state.found.size === 0) && window.SullamMultiplayer && !(state.mode === 'room' && state.roomVisibility !== 'public')) window.SullamMultiplayer.recordResult(state.mode, state.score, state.found.size);
    $('modal-end').classList.remove('hidden');
  }

  on('guess-form', 'submit', (e) => {
    e.preventDefault();
    if (!state.active) return;
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    if (state.mode === 'room' && state.roomEndsAt && Date.now() >= state.roomEndsAt) { finishRound(false); return; }
    const inp = $('guess-input');
    const raw = inp.value.trim();
    if (!raw) return;
    inp.value = '';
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
    if (state.mode === 'room' && state.hintsUsed >= 1) { toast('بالأونلاين تلميح واحد بس بالجولة'); return; }
    if (state.mode !== 'room' && state.hintsUsed >= 3) { toast('خلصت التلميحات بهذه الجولة'); return; }
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    if (state.mode === 'room' && state.roomEndsAt && Date.now() >= state.roomEndsAt) { finishRound(false); return; }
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
  });

  on('btn-new-q', 'click', () => {
    
    if (state.mode === 'solo') pickNextSolo();
    else if (state.mode === 'room') {
      if (window.SullamMultiplayer) window.SullamMultiplayer.rematch();
    }
  });

  on('btn-reveal', 'click', () => {
    const ret = getRetention();
    if (ret) ret.onWrongAnswer();
    // In Golden Minute revealing ends the run; it never skips to a new question.
    if (state.mode === 'speed') {
      finishSpeedRun();
      return;
    }
    if (state.mode === 'room') {
      const total = state.question.items.length;
      const players = Object.entries(state.roomPlayers || {});
      const allDone = players.length > 0 && players.every(([uid, p]) => {
        if (uid === state.myUid) return !state.active || state.attempts <= 0 || state.found.size >= total;
        return p.done || Number(p.attempts) <= 0 || Number(p.found) >= total;
      });
      if (!allDone) { toast('كشف الإجابات بس من الكل تخلص حيواتهم'); return; }
    }
    finishRound(false, { revealed: true });
  });

  on('btn-end-next', 'click', () => {
    $('modal-end').classList.add('hidden');
    if (state.mode === 'solo') pickNextSolo();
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
    // by js/multiplayer.js after Google sign-in.
    if (state.roomCode) return;
    state.rivals = [];
    state.roomPlayers = {};
    $('room-code-display').textContent = '------';
    const qr = $('qr-image');
    if (qr) { qr.removeAttribute('src'); qr.style.display = 'none'; }
    $('lobby-count').textContent = '0';
    $('lobby-players').innerHTML = '<span class="text-xs text-[var(--ink-muted)]">سجل دخولك بـ Google واضغط «ابدأ الجولة الآن» لإنشاء غرفة حقيقية</span>';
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
    const t = document.createElement('input');
    t.value = txt;
    document.body.appendChild(t);
    t.select();
    try { document.execCommand('copy'); } catch (e) {}
    t.remove();
    toast(okMsg);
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
  on('btn-regen-code', 'click', () => {
    if (window.SullamMultiplayer) window.SullamMultiplayer.createRoom();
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
    const m = raw.match(/ROOM=([A-Z0-9-]+)/) || raw.match(/(SL-?[A-Z0-9]{6})/) || raw.match(/([A-Z0-9]{6})/);
    let code = (m ? m[1] : raw).replace(/[^A-Z0-9]/g, '');
    if (!code.startsWith('SL')) code = 'SL' + code;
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
      if (room.length >= 3) {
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

  function openSuggestModal(preferredCat) {
    if (!$('modal-suggest')) return;
    
    populateSuggestCategories(preferredCat);
    showSuggestError('');
    $('sugg-form-wrap').classList.remove('hidden');
    $('sugg-success-wrap').classList.add('hidden');
    const savedName = localStorage.getItem('sullam_sugg_author') || '';
    if (!$('sugg-author').value && savedName) $('sugg-author').value = savedName;
    const titleEl = $('sugg-title');
    $('sugg-title-count').textContent = `${titleEl.value.length}/160`;
    updateQuickPreview();
    $('modal-suggest').classList.remove('hidden');
    setTimeout(() => { titleEl.focus(); }, 60);
  }

  function closeSuggestModal() {
    const m = $('modal-suggest');
    if (m) m.classList.add('hidden');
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
          <input id="sugg-item-${i}" type="text" maxlength="80" placeholder="الإجابة #${i + 1}" class="sugg-input text-xs py-1.5" />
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
            <input id="sugg-hp" type="text" name="website_url" tabindex="-1" autocomplete="off" aria-hidden="true" class="sugg-hp-field" />

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-cat">القسم *</label>
                <select id="sugg-cat" class="sugg-input text-xs sm:text-sm"></select>
              </div>
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-author">اسمك أو حسابك (اختياري)</label>
                <input id="sugg-author" type="text" maxlength="60" placeholder="مثال: @username أو محمد" class="sugg-input text-xs sm:text-sm" />
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-1">
                <label class="text-xs font-bold" for="sugg-title">عنوان السؤال *</label>
                <span id="sugg-title-count" class="text-[11px] text-[var(--ink-muted)] font-mono">0/160</span>
              </div>
              <input id="sugg-title" type="text" maxlength="160" required placeholder="مثال: أكثر 10 أكلات شعبية عراقية" class="sugg-input font-semibold" />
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
                <textarea id="sugg-answers-text" rows="4" maxlength="1000" placeholder="تگدر تكتب الإجابات هنا (كل إجابة بسطر) أو تتركه فارغ وتكتفي بفكرة السؤال..." class="sugg-input text-xs leading-relaxed"></textarea>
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
              <textarea id="sugg-note" rows="2" maxlength="400" placeholder="مثال: حسب تصنيف الفيفا، أو ملاحظة لتلميح معيّن" class="sugg-input text-xs"></textarea>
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
    on('btn-close-sugg', 'click', closeSuggestModal);
    on('btn-sugg-cancel', 'click', closeSuggestModal);
    on('btn-sugg-done', 'click', closeSuggestModal);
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

  async function submitSuggestion(e) {
    e.preventDefault();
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

    const category = ($('sugg-cat').value || 'gen').trim().slice(0, 40);
    const title = $('sugg-title').value.trim();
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
      for (let i = 0; i < 10; i++) {
        const val = ($(`sugg-item-${i}`).value || '').trim().slice(0, 80);
        if (val) items.push(val);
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

    const id = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const payload = {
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
    btn.disabled = true;
    btn.textContent = 'جارٍ الإرسال...';

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const res = await fetch(`${dbUrl}/suggestions/${encodeURIComponent(id)}.json`, {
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
    if (window.SullamMultiplayer && window.SullamMultiplayer.isGuest()) {
      toast('تحدي اليوم للمسجلين فقط — سجل دخولك بإيميل أو Google حتى ما يتعاد');
      return;
    }
    
    if (!(await ensureDataReady())) return;
    const q = pickTodayDailyQuestion();
    if (!q) {
      toast('لا يوجد سؤال لتحدي اليوم حالياً');
      return;
    }
    const done = getDailyDone();
    loadQuestion(q, 'daily');
    if (done) {
      state.active = false;
      renderLadder(true);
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
  });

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

  on('btn-play-back', 'click', () => {
    
    if (state.mode === 'solo') {
      renderCategoryGrid();
      showScreen('screen-categories');
    } else {
      showScreen('screen-home');
  window.__sullamScreenReady = true;
    }
  });

  on('btn-home-logo', 'click', () => showScreen('screen-home'));
  document.querySelectorAll('.btn-back-home').forEach((b) => b.addEventListener('click', () => showScreen('screen-home')));
  on('btn-play-rules', 'click', () => { Sound.open(); $('modal-rules').classList.remove('hidden'); });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { Sound.close(); $(b.dataset.close).classList.add('hidden'); }));

  function syncSoundIcons() {
    $('icon-sound-on').classList.toggle('hidden', Sound.isMuted());
    $('icon-sound-off').classList.toggle('hidden', !Sound.isMuted());
    $('icon-music-on').classList.toggle('hidden', Sound.isMusicMuted());
    $('icon-music-off').classList.toggle('hidden', !Sound.isMusicMuted());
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
    else if (b.closest('#categories-grid') || b.classList.contains('category-card')) kind = 'category';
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
  injectSuggestionsUI();
  syncThemeIcons();
  showScreen('screen-home');
  loadGameData();

  // Hooks for js/multiplayer.js (real rooms, no ghost players)
  window.SullamGame = {
    toast,
    setPlayerName(name) {
      state.playerName = name;
      try { localStorage.setItem('sullam_name', name); } catch (e) {}
    },
    setRoomCode(code) { state.roomCode = code; },
    setRoomVisibility(v) { state.roomVisibility = v === 'public' ? 'public' : 'private'; },
    setRoomPlayers(players, myUid) {
      state.roomPlayers = players || {};
      state.myUid = myUid || '';
      if (state.mode === 'room') renderRoomBoard();
    },
    async randomQuestionId() {
      if (!QUESTION_BANK.length) await ensureDataReady();
      if (!QUESTION_BANK.length) return null;
      const pool = byLang(QUESTION_BANK);
      if (!pool.length) return null;
      return pool[Math.floor(Math.random() * pool.length)].id;
    },
    showLobby() { showScreen('screen-friends'); switchFriendsTab('create'); },
    showEmote(name, emoji) {
      const pop = $('emote-pop');
      if (!pop) { toast(`${emoji} ${name}`); return; }
      pop.textContent = `${emoji} ${name}`;
      pop.style.opacity = '1';
      pop.style.transform = 'translate(-50%, 0) scale(1.05)';
      clearTimeout(pop._hide);
      pop._hide = setTimeout(() => { pop.style.opacity = '0'; pop.style.transform = 'translate(-50%, -8px) scale(1)'; }, 2500);
    },
    async loadRoomQuestion(questionId, code, startedAt, timerSecs) {
      if (!QUESTION_BANK.length) await ensureDataReady();
      const q = QUESTION_BANK.find((item) => item.id === questionId);
      if (!q) { toast('تعذر تحميل سؤال الغرفة — حدّث الصفحة'); return; }
      state.roomCode = code;
      loadQuestion(q, 'room', { startedAt, timerSecs });
      if (window.SullamMultiplayer) window.SullamMultiplayer.syncScore(0, 0, 5, false);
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
