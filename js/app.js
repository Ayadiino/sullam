(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const Sound = window.SullamSound;
  const { normalize, buildUniverse, isRealWord } = window.SullamValidation;
  const Config = window.SullamConfig;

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
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.opacity = '0'; }, 2600);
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
      .map((it, idx) => ({
        rank: Number(it.rank) || idx + 1,
        name: String(it.name || '').trim(),
        aliases: toList(it.aliases).map((a) => String(a).trim()).filter(Boolean),
        fact: String(it.fact || '').trim(),
      }))
      .sort((a, b) => a.rank - b.rank)
      .map((it, idx) => ({ ...it, rank: idx + 1 }));

    if (!String(raw.title || '').trim() || !items.length) return null;

    return {
      id: String(raw.id || fallbackKey || '').trim(),
      category: String(raw.category || 'gen').trim(),
      title: String(raw.title).trim(),
      date: raw.date ? String(raw.date).trim() : '',
      items,
      validPool: toList(raw.validPool).map((v) => String(v).trim()).filter(Boolean),
    };
  }

  function normalizeCategory(raw, fallbackKey) {
    if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) return null;
    return {
      id: String(raw.id || fallbackKey || '').trim(),
      name: String(raw.name).trim(),
      color: String(raw.color || 'var(--accent-2)').trim(),
      icon: String(raw.icon || '<circle cx="12" cy="12" r="9"/>').trim(),
      order: typeof raw.order === 'number' ? raw.order : Number(raw.order) || 999,
    };
  }

  /* -------------------------------------------------------------------
     STATE
     ------------------------------------------------------------------- */
  const state = {
    mode: 'home', // 'solo' | 'daily' | 'room'
    category: 'gen',
    playerName: localStorage.getItem('sullam_name') || 'لاعب',
    seen: safeParseSet('sullam_seen'),
    question: null,
    found: new Set(),
    attempts: 5,
    score: 0,
    active: false,
    roomCode: 'SL42A',
    rivals: [],
    rivalTimer: null,
  };

  const saveSeen = () => {
    try { localStorage.setItem('sullam_seen', JSON.stringify([...state.seen])); } catch (e) {}
  };

  function getBaghdadDate() {
    const b = new Date(Date.now() + 3 * 3600 * 1000);
    return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}-${String(b.getUTCDate()).padStart(2, '0')}`;
  }

  function getDailyDone() {
    try {
      const r = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
      return r && r.date === getBaghdadDate() ? r : null;
    } catch (e) {
      return null;
    }
  }

  function getDbBaseUrl() {
    const configured = (Config.online && Config.online.firebaseDbUrl) ||
      (Config.firebase && Config.firebase.databaseURL) ||
      localStorage.getItem('sullam_fb_url') ||
      '';
    return String(configured).replace(/\/+$/, '');
  }

  function showScreen(id) {
    clearInterval(state.rivalTimer);
    ['screen-home', 'screen-categories', 'screen-friends', 'screen-play'].forEach((s) => {
      $(s).classList.toggle('active', s === id);
    });
    if (id === 'screen-home') {
      $('home-daily-badge').textContent = getDailyDone() ? 'مكتمل' : 'متاح';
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
    DAILY_QUESTIONS = parsedDaily;
    buildUniverse([...QUESTION_BANK, ...DAILY_QUESTIONS]);
    dataLoaded = true;

    if (banner) banner.classList.add('hidden');
    if (usingFirebase) {
      $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
    }
    handleInviteLinkFromUrl();
  }

  function ensureDataReady() {
    if (!dataLoaded) {
      toast('الأسئلة قيد التحميل، حاول بعد ثانية...');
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
      const count = QUESTION_BANK.filter((q) => q.category === cat.id).length;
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
        Sound.click();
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
        ? `<div class="text-[11px] opacity-80 truncate">${escapeHtml(it.fact)}</div>`
        : '';

      step.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <span class="w-7 h-7 rounded-md border border-current flex items-center justify-center font-hand font-bold text-sm shrink-0 ${found ? 'bg-[#FAF5EB] text-[#2B2620]' : 'bg-[var(--bg-soft)]'}">${it.rank}</span>
          <div class="min-w-0">
            <div class="font-bold text-sm sm:text-base truncate">${titleText}</div>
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
  function loadQuestion(q, mode) {
    state.mode = mode;
    state.question = q;
    state.found = new Set();
    state.attempts = 5;
    state.score = 0;
    state.active = true;

    if (mode === 'solo') {
      state.seen.add(q.id);
      saveSeen();
    }

    const cat = CATEGORIES.find((c) => c.id === q.category);
    const total = q.items.length;
    $('play-mode-pill').textContent = mode === 'daily' ? 'تحدي اليوم' : mode === 'room' ? 'غرفة جماعية' : 'اللعب الفردي';
    $('play-back-label').textContent = mode === 'solo' ? 'تغيير القسم' : 'الرئيسية';
    $('q-badge').textContent = mode === 'daily' ? 'اليومي' : (cat ? cat.name : 'عام');
    $('q-title').textContent = q.title;
    $('q-progress-text').textContent = `0 / ${total}`;
    $('score-val').textContent = '0';
    $('guess-input').value = '';
    $('feedback-note').classList.add('hidden');
    $('hint-box').classList.add('hidden');
    $('wrong-wrap').classList.add('hidden');
    $('wrong-list').textContent = '';
    $('daily-done-card').classList.add('hidden');
    $('btn-new-q').classList.toggle('hidden', mode === 'daily');
    $('room-live-board').classList.toggle('hidden', mode !== 'room');

    renderDots();
    renderLadder(false);
    showScreen('screen-play');

    if (mode === 'room') {
      $('active-room-code').textContent = state.roomCode;
      renderRoomBoard();
      startRivals();
    }
  }

  function pickNextSolo() {
    const pool = QUESTION_BANK.filter((q) => q.category === state.category);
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
    loadQuestion(fresh[Math.floor(Math.random() * fresh.length)], 'solo');
  }

  function pickTodayDailyQuestion() {
    if (!DAILY_QUESTIONS.length) return null;
    const today = getBaghdadDate();
    const scheduled = DAILY_QUESTIONS.find((q) => q.date === today);
    if (scheduled) return scheduled;
    const unscheduled = DAILY_QUESTIONS.filter((q) => !q.date);
    const pool = unscheduled.length ? unscheduled : DAILY_QUESTIONS;
    const idx = parseInt(today.replace(/-/g, ''), 10) % pool.length;
    return pool[idx];
  }

  function finishRound(won) {
    if (!state.active) return;
    state.active = false;
    clearInterval(state.rivalTimer);
    renderLadder(true);
    if (won) Sound.win();

    if (state.mode === 'daily') {
      try {
        localStorage.setItem('sullam_daily', JSON.stringify({ date: getBaghdadDate(), score: state.score }));
      } catch (e) {}
      $('daily-done-card').classList.remove('hidden');
      $('daily-done-score').textContent = String(state.score);
      $('daily-chart-holder').innerHTML = buildDailyChart(state.score);
    }

    $('end-kicker').textContent = won ? 'صعدت السُلَّم كاملاً!' : 'انتهت الجولة';
    $('end-title').textContent = won ? 'عاشت إيدك يا بطل!' : 'محاولة حلوة';
    $('end-score').textContent = String(state.score);
    $('end-found').textContent = `${state.found.size}/${state.question.items.length}`;
    $('modal-end').classList.remove('hidden');
  }

  $('guess-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.active) return;
    const inp = $('guess-input');
    const raw = inp.value.trim();
    if (!raw) return;
    inp.value = '';
    const norm = normalize(raw);

    // Tier 1: Correct answer in Top 10
    const idx = state.question.items.findIndex(
      (it) => normalize(it.name) === norm || (it.aliases || []).some((al) => normalize(al) === norm)
    );
    if (idx !== -1) {
      if (state.found.has(idx)) {
        Sound.invalid();
        setFeedback('هذه الإجابة مكتشفة مسبقاً!', 'warn');
        return;
      }
      state.found.add(idx);
      const pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
      state.score += pts;
      $('score-val').textContent = String(state.score);
      $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
      Sound.correct(idx + 1);
      renderLadder(false);
      setFeedback(`صح! الدرجة #${idx + 1}: ${state.question.items[idx].name} (+${pts})`, 'ok');
      if (state.mode === 'room') renderRoomBoard();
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
    Sound.wrong();
    inp.classList.remove('shake');
    void inp.offsetWidth;
    inp.classList.add('shake');
    renderDots();
    setFeedback(`إجابة خاطئة — «${raw}» ليست ضمن العشرة الكبار (باقي ${state.attempts} محاولات)`, 'bad');
    $('wrong-wrap').classList.remove('hidden');
    const chip = document.createElement('span');
    chip.className = 'text-xs px-2.5 py-0.5 rounded-full border border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/5';
    chip.textContent = raw;
    $('wrong-list').appendChild(chip);
    if (state.attempts <= 0) finishRound(false);
  });

  $('btn-hint').addEventListener('click', () => {
    if (!state.active) return;
    const missing = state.question.items.map((it, i) => ({ it, i })).filter((x) => !state.found.has(x.i));
    if (!missing.length) return;
    const pick = missing[Math.floor(Math.random() * missing.length)];
    state.score = Math.max(0, state.score - 50);
    $('score-val').textContent = String(state.score);
    Sound.hint();
    const ch = pick.it.name.replace(/^ال/, '')[0];
    const factPart = pick.it.fact ? ` — ${pick.it.fact}` : '';
    $('hint-box').textContent = `تلميح لدرجة #${pick.it.rank}: يبدأ بحرف «${ch}»${factPart} (-50 نقطة)`;
    $('hint-box').classList.remove('hidden');
  });

  $('btn-new-q').addEventListener('click', () => {
    Sound.click();
    if (state.mode === 'solo') pickNextSolo();
    else if (state.mode === 'room' && QUESTION_BANK.length) {
      loadQuestion(QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)], 'room');
    }
  });

  $('btn-reveal').addEventListener('click', () => finishRound(false));

  $('btn-end-next').addEventListener('click', () => {
    $('modal-end').classList.add('hidden');
    if (state.mode === 'solo') pickNextSolo();
    else if (state.mode === 'room' && QUESTION_BANK.length) {
      loadQuestion(QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)], 'room');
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
    state.roomCode = genCode();
    $('room-code-display').textContent = state.roomCode;
    const inviteUrl = getInviteUrl(state.roomCode);
    $('qr-image').src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(inviteUrl)}`;
    state.rivals = ['حيدر', 'زينب', 'علي'].map((n) => ({ name: n, score: 0, found: 0 }));
    const lp = $('lobby-players');
    lp.textContent = '';
    const list = [state.playerName, ...state.rivals.map((r) => r.name)];
    $('lobby-count').textContent = String(list.length);
    list.forEach((n, i) => {
      const sp = document.createElement('span');
      sp.className = `text-xs px-2.5 py-0.5 rounded-full border border-[var(--border)] ${i === 0 ? 'bg-[var(--ink)] text-[var(--bg-paper)] font-bold' : 'bg-[var(--bg-card)]'}`;
      sp.textContent = i === 0 ? `${n} (أنت)` : n;
      lp.appendChild(sp);
    });
  }

  function renderRoomBoard() {
    const box = $('room-live-list');
    box.textContent = '';
    const all = [
      { name: state.playerName, score: state.score, found: state.found.size, me: true },
      ...state.rivals,
    ].sort((a, b) => b.score - a.score);
    all.forEach((p, i) => {
      const d = document.createElement('div');
      d.className = `p-2 rounded-lg border border-[var(--border)] flex items-center justify-between text-xs ${p.me ? 'bg-[var(--accent-2)]/10 font-bold' : 'bg-[var(--bg-soft)]'}`;
      d.innerHTML = `<span>${i + 1}. ${escapeHtml(p.name)}${p.me ? ' (أنت)' : ''}</span><span class="text-[var(--accent-2)] font-bold">${p.score} (${p.found}/${state.question ? state.question.items.length : 10})</span>`;
      box.appendChild(d);
    });
  }

  function startRivals() {
    clearInterval(state.rivalTimer);
    state.rivalTimer = setInterval(() => {
      if (!state.active || state.mode !== 'room') return;
      const r = state.rivals[Math.floor(Math.random() * state.rivals.length)];
      if (r && r.found < 10 && Math.random() < 0.5) {
        r.found += 1;
        r.score += 10;
        renderRoomBoard();
      }
    }, 4200);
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
    $('tab-create').className = `sketch-btn ${isCreate ? 'btn-blue' : 'btn-paper'} flex-1 py-2.5 text-sm`;
    $('tab-join').className = `sketch-btn ${!isCreate ? 'btn-blue' : 'btn-paper'} flex-1 py-2.5 text-sm`;
    $('pane-create').classList.toggle('hidden', !isCreate);
    $('pane-join').classList.toggle('hidden', isCreate);
  }

  $('tab-create').addEventListener('click', () => switchFriendsTab('create'));
  $('tab-join').addEventListener('click', () => switchFriendsTab('join'));
  $('btn-regen-code').addEventListener('click', setupCreateLobby);
  $('btn-copy-code').addEventListener('click', () => copyText(state.roomCode, `تم نسخ الكود: ${state.roomCode}`));
  $('btn-copy-link').addEventListener('click', () => copyText(getInviteUrl(state.roomCode), 'تم نسخ رابط الدعوة'));
  $('btn-start-created-room').addEventListener('click', () => {
    if (!ensureDataReady()) return;
    loadQuestion(QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)], 'room');
  });

  $('btn-join-room').addEventListener('click', () => {
    if (!ensureDataReady()) return;
    const n = $('input-player-name').value.trim();
    if (n) {
      state.playerName = n;
      localStorage.setItem('sullam_name', n);
    }
    const code = $('input-join-code').value.trim().toUpperCase();
    if (code.length < 3) {
      toast('اكتب كود غرفة صحيح');
      return;
    }
    state.roomCode = code;
    state.rivals = ['مصطفى', 'سارة', 'عمر'].map((nm) => ({ name: nm, score: 0, found: 0 }));
    loadQuestion(QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)], 'room');
  });

  $('btn-random-world').addEventListener('click', () => {
    if (!ensureDataReady()) return;
    state.roomCode = 'WORLD';
    const pool = ['أحمد', 'فاطمة', 'يوسف', 'نور', 'حسن', 'تقى'];
    state.rivals = pool.slice(0, 2 + Math.floor(Math.random() * 4)).map((nm) => ({ name: nm, score: 0, found: 0 }));
    loadQuestion(QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)], 'room');
  });

  function handleInviteLinkFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const room = (params.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (room.length >= 3) {
        $('input-player-name').value = state.playerName;
        $('input-join-code').value = room;
        showScreen('screen-friends');
        switchFriendsTab('join');
        toast(`تم تجهيز كود الغرفة: ${room}`);
      }
    } catch (e) {}
  }

  $('btn-open-fb').addEventListener('click', () => {
    $('input-fb-url').value = getDbBaseUrl();
    $('fb-modal').classList.remove('hidden');
  });
  $('btn-save-fb').addEventListener('click', () => {
    const url = $('input-fb-url').value.trim();
    if (!url.startsWith('https://')) {
      toast('الرجاء إدخال رابط https:// صحيح');
      return;
    }
    localStorage.setItem('sullam_fb_url', url);
    Config.online.firebaseDbUrl = url;
    $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
    $('fb-modal').classList.add('hidden');
    toast('تم حفظ الرابط — جارٍ إعادة تحميل الأسئلة');
    loadGameData();
  });
  $('btn-clear-fb').addEventListener('click', () => {
    localStorage.removeItem('sullam_fb_url');
    Config.online.firebaseDbUrl = (Config.firebase && Config.firebase.databaseURL) || '';
    $('input-fb-url').value = Config.online.firebaseDbUrl;
    $('fb-modal').classList.add('hidden');
    toast('تم الرجوع للرابط الافتراضي للمشروع');
    loadGameData();
  });

  /* -------------------------------------------------------------------
     NAVIGATION, THEME & SOUND
     ------------------------------------------------------------------- */
  $('go-solo').addEventListener('click', () => {
    Sound.click();
    if (!ensureDataReady()) return;
    renderCategoryGrid();
    showScreen('screen-categories');
  });

  $('go-daily').addEventListener('click', () => {
    Sound.click();
    if (!ensureDataReady()) return;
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
    }
  });

  $('go-friends').addEventListener('click', () => {
    Sound.click();
    $('input-player-name').value = state.playerName;
    setupCreateLobby();
    showScreen('screen-friends');
  });

  $('btn-play-back').addEventListener('click', () => {
    Sound.click();
    if (state.mode === 'solo') {
      renderCategoryGrid();
      showScreen('screen-categories');
    } else {
      showScreen('screen-home');
    }
  });

  $('btn-home-logo').addEventListener('click', () => showScreen('screen-home'));
  document.querySelectorAll('.btn-back-home').forEach((b) => b.addEventListener('click', () => showScreen('screen-home')));
  $('btn-play-rules').addEventListener('click', () => $('modal-rules').classList.remove('hidden'));
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden')));

  $('btn-sound').addEventListener('click', () => {
    const m = Sound.toggle();
    $('icon-sound-on').classList.toggle('hidden', m);
    $('icon-sound-off').classList.toggle('hidden', !m);
  });

  function syncThemeIcons() {
    const d = document.documentElement.classList.contains('dark');
    $('icon-moon').classList.toggle('hidden', d);
    $('icon-sun').classList.toggle('hidden', !d);
  }
  $('btn-theme').addEventListener('click', () => {
    const d = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('sullam_theme', d ? 'dark' : 'light'); } catch (e) {}
    syncThemeIcons();
  });

  if (getDbBaseUrl()) {
    $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
  }
  syncThemeIcons();
  showScreen('screen-home');
  loadGameData();
})();
