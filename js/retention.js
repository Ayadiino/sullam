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
    { min: 0,    max: 500,      name: 'مبتدئ السلم',  icon: '🌱' },
    { min: 500,  max: 1500,     name: 'متسلق',        icon: '🧗' },
    { min: 1500, max: 3500,     name: 'صائد العشرة',  icon: '🎯' },
    { min: 3500, max: Infinity, name: 'أسطورة السلم', icon: '👑' }
  ];

  const clampInt = (v, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : min;
  };

  let state = loadState();
  let comboCount = 0;
  let countdownInterval = null;

  function getBaghdadDateParts(date = new Date()) {
    const baghdadMs = date.getTime() + (3 * 60 * 60 * 1000);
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

  function defaultState() {
    return {
      xp: 0,
      streak: 0,
      bestStreak: 0,
      freezes: 1,
      lastDailyDate: null
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultState();
      const merged = { ...defaultState(), ...parsed };
      merged.xp = clampInt(merged.xp, 0, 1000000);
      merged.streak = clampInt(merged.streak, 0, 3650);
      merged.bestStreak = Math.max(clampInt(merged.bestStreak, 0, 3650), merged.streak);
      merged.freezes = clampInt(merged.freezes, 0, 3);
      merged.lastDailyDate = (typeof merged.lastDailyDate === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(merged.lastDailyDate)
        && !Number.isNaN(Date.parse(`${merged.lastDailyDate}T00:00:00Z`)))
        ? merged.lastDailyDate : null;
      return merged;
    } catch (e) {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (e) {}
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
    const nextLabel = rank.max === Infinity ? 'الحد الأقصى' : `${rank.max} XP`;

    el.innerHTML = `
      <div class="ret-status-bar">
        <span class="ret-pill streak" title="العب كل يوم حتى تكبر سلسلتك">🔥 سلسلة اللعب: ${state.streak} يوم — العب اليوم حتى ما تنكسر</span>
        <span class="ret-pill freeze" title="الدرع يحمي سلسلتك إذا فاتك يوم">🛡️ دروع حماية السلسلة: ${state.freezes}</span>
        <span class="ret-pill">🏆 أعلى سلسلة: ${state.bestStreak}</span>
        <div class="ret-rank-wrap">
          <div class="ret-rank-top">
            <span>${rank.icon} ${rank.name}</span>
            <span>${rank.xp} / ${nextLabel}</span>
          </div>
          <div class="ret-xp-track">
            <div class="ret-xp-fill" style="width:${rank.progress}%"></div>
          </div>
        </div>
      </div>
    `;
  }

  function showToast(text) {
    let toast = document.querySelector('.ret-combo-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'ret-combo-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('show'), 2000);
  }

  function launchConfetti(durationMs = 2600) {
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

    const end = Date.now() + durationMs;
    function frame() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pieces.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (Date.now() < end) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(frame);
  }

  function onCorrectAnswer(baseXp = 25) {
    comboCount += 1;
    const multiplier = comboCount >= 5 ? 3 : comboCount >= 3 ? 2 : 1;
    const gained = clampInt(baseXp, 0, 100) * multiplier;
    state.xp = clampInt(state.xp + gained, 0, 1000000);
    saveState();
    renderStatusBar();

    if (comboCount >= 2) {
      showToast(`🔥 كومبو x${multiplier}! +${gained} XP`);
    }
    return { gained, comboCount, multiplier };
  }

  function onWrongAnswer() {
    comboCount = 0;
  }

  function onDailyComplete({ solvedCount = 0, total = 10, perfect = false, dateKey = '' }) {
    total = clampInt(total, 1, 100);
    solvedCount = clampInt(solvedCount, 0, total);
    // Credit the Daily window's own Baghdad date, not finish time:
    // finishing after midnight must not steal tomorrow's streak day.
    const today = /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : getTodayKey();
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
          showToast('🛡️ درع التجميد أنقذ سلسلتك!');
        } else if (diff > 1) {
          state.streak = 1;
        }
      }

      if (state.streak % 7 === 0 || perfect) {
        state.freezes = Math.min(3, state.freezes + 1);
      }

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

  function renderResultCard(containerSelector, { challengeNumber = 1, solvedCount = 0, total = 10, slots = [], shareUrl = '' }) {
    const el = document.querySelector(containerSelector);
    if (!el) return;

    const cleanUrl = shareUrl || (global.location.protocol && global.location.protocol.startsWith('http')
      ? `${global.location.origin}${global.location.pathname}`
      : '');
    const grid = buildEmojiGrid(slots.length ? slots : Array.from({ length: total }, (_, i) => (i < solvedCount ? 'correct' : 'empty')));
    const shareLines = [
      `سُلَّم — تحدي اليوم #${challengeNumber}`,
      `🪜 ${solvedCount}/${total} | 🔥 سلسلة: ${state.streak} يوم`,
      grid,
      cleanUrl ? `تكدر تكسر رقمي؟ ${cleanUrl}` : 'تكدر تكسر رقمي؟'
    ];
    const shareText = shareLines.join('\n');

    el.innerHTML = `
      <div class="ret-result-card">
        <div style="font-weight:800;font-size:1rem;">مشاركة نتيجة تحدي اليوم #${challengeNumber}</div>
        <div class="ret-emoji-grid">${grid}</div>
        <div style="font-weight:700;font-size:0.9rem;">${solvedCount}/${total} • 🔥 سلسلة: ${state.streak} يوم</div>
        <div class="ret-countdown-box">⏳ التحدي القادم بعد: <span id="ret-countdown">${getTimeUntilNextBaghdadMidnight()}</span></div>
        <button type="button" class="ret-share-btn" id="ret-share-btn">📋 نسخ نتيجتي للمشاركة</button>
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
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(shareText);
            showToast('✅ تم نسخ النتيجة! شاركها ويا أصدقائك');
            return;
          }
        } catch (e) {}
        if (copyFallback(shareText)) {
          showToast('✅ تم نسخ النتيجة! شاركها ويا أصدقائك');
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
    renderStatusBar();
  }
  // Switch to this account's own retention bucket; legacy shared bucket
  // is adopted once by the first signed-in uid, then ALWAYS deleted
  // (v116) — previously it survived when the uid already had a bucket,
  // so sign-out painted the legacy streak and the next new account
  // could adopt another player's XP/streak.
  function setUser(uid) {
    const key = uid ? `${BASE_KEY}:${uid}` : `${BASE_KEY}:none`;
    try {
      const legacy = localStorage.getItem(BASE_KEY);
      if (legacy) {
        if (uid && !localStorage.getItem(key)) localStorage.setItem(key, legacy);
        localStorage.removeItem(BASE_KEY);
      }
    } catch (e) {}
    if (key === storageKey) return;
    storageKey = key;
    state = loadState(); comboCount = 0; renderStatusBar();
  }

  // v137: the server computes the Daily streak in stats and returns
  // it from /api/result/record; adopt it verbatim (XP stays local).
  function syncServerStreak(resp) {
    if (!resp || typeof resp !== 'object' || !Number.isFinite(Number(resp.streak))) return;
    // v139 stale guard: an older server snapshot (retry of a previous
    // day) must not rewind a newer local streak.
    if (state.lastDailyDate && typeof resp.lastDailyDate === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(resp.lastDailyDate)
        && resp.lastDailyDate < state.lastDailyDate) return;
    state.streak = clampInt(resp.streak, 0, 3650);
    if (Number.isFinite(Number(resp.dailyBestStreak))) {
      state.bestStreak = Math.max(state.streak, clampInt(resp.dailyBestStreak, 0, 3650));
    } else {
      state.bestStreak = Math.max(state.bestStreak, state.streak);
    }
    if (Number.isFinite(Number(resp.dailyFreezes))) state.freezes = clampInt(resp.dailyFreezes, 0, 3);
    if (typeof resp.lastDailyDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(resp.lastDailyDate)) {
      state.lastDailyDate = resp.lastDailyDate;
    }
    saveState();
    renderStatusBar();
  }

  global.SullamRetention = {
    syncServerStreak,
    renderStatusBar,
    reset,
    setUser,
    onCorrectAnswer,
    onWrongAnswer,
    onDailyComplete,
    renderResultCard,
    launchConfetti,
    getState: () => ({ ...state })
  };

  document.addEventListener('DOMContentLoaded', () => renderStatusBar());
})(window);
