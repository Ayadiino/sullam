(function () {
  'use strict';

  // v182: count entries from tagged shared links (?src=ipc)
  // once per browser session. Tag only, no personal data.
  try {
    const srcTag = new URLSearchParams(window.location.search).get('src') || '';
    if (/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(srcTag)
        && window.SullamVerifier && window.SullamVerifier.visit
        && sessionStorage.getItem('sullam_src_counted') !== srcTag.toLowerCase()) {
      sessionStorage.setItem('sullam_src_counted', srcTag.toLowerCase());
      window.SullamVerifier.visit(srcTag.toLowerCase());
    }
  } catch (e) { /* counting must never break boot */ }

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
  const Config = window.SullamConfig || {};
  const getRetention = () => window.SullamRetention || null;

  let CATEGORIES = [];
  let QUESTION_BANK = [];
  let DAILY_QUESTIONS = [];
  let dataLoaded = false;
  let dataLoadError = ''; // last titles failure code, for an honest ensureDataReady toast

  function escapeHtml(str) {
    // Strip bidi/invisible controls too: legacy stored text must
    // not spoof ladder/board rendering.
    return String(str ?? '')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Toast queue (round11): a follow-up toast no longer instantly
  // overwrites an unread error; identical repeats dedupe, text is
  // cleared after fade (no live-region residue / stale i18n rewrite),
  // and navigation/reset can clear stale messages.
  const toastQueue = [];
  let toastShowing = false;
  let toastShownAt = 0;
  let toastRaf = null; // pending text-insert frame; clearToast must cancel it
  let toastHideTimer = null; // deferred visibility:hidden so the fade-out can run
  const reducedMotion = () => Boolean(window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // Visually-hidden polite announcer for same-screen changes the
  // heading focus never reaches (new question title, timer warnings,
  // a single new hint line). Created once, reused.
  let srStatusEl = null;
  function announceSr(text) {
    if (!text) return;
    if (!srStatusEl || !document.contains(srStatusEl)) {
      srStatusEl = document.createElement('div');
      srStatusEl.className = 'visually-hidden i18n-skip';
      srStatusEl.setAttribute('role', 'status');
      srStatusEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(srStatusEl);
    }
    srStatusEl.textContent = '';
    requestAnimationFrame(() => { if (srStatusEl) srStatusEl.textContent = text; });
  }
  function showNextToast() {
    const el = $('toast');
    if (!el || toastShowing || !toastQueue.length) return;
    const msg = toastQueue.shift();
    toastShowing = true;
    toastShownAt = Date.now();
    clearTimeout(toastHideTimer); toastHideTimer = null;
    el.textContent = '';
    // Re-insert on the next frame so an identical repeat re-announces.
    if (toastRaf != null) cancelAnimationFrame(toastRaf);
    toastRaf = requestAnimationFrame(() => { toastRaf = null; el.textContent = msg; });
    el.style.visibility = 'visible';
    el.style.opacity = '1';
    clearTimeout(el._t);
    const hold = Math.max(3200, Math.min(12000, String(msg).length * 70));
    el._t = setTimeout(() => {
      // Cancel a still-pending insert frame (background tab: rAF
      // paused while timers ran) or it resurrects the expired text
      // into the hidden live region and dedupe then swallows it.
      if (toastRaf != null) { cancelAnimationFrame(toastRaf); toastRaf = null; }
      el.style.opacity = '0';
      // Defer visibility/text-clear/next toast past the 200ms fade;
      // hiding in the same tick cancelled the exit transition.
      toastHideTimer = setTimeout(() => {
        toastHideTimer = null;
        el.style.visibility = 'hidden'; el.textContent = '';
        toastShowing = false;
        showNextToast();
      }, reducedMotion() ? 0 : 200);
    }, hold);
  }
  function toast(msg) {
    const el = $('toast');
    if (!el || !msg) return;
    const text = String(msg);
    // Dedupe against the whole queue and the showing toast (not
    // only the last queued / a 1.5s window): the same message
    // must not stack up and replay after itself.
    if (toastQueue.includes(text)) return;
    if (toastShowing && el.textContent === text) return;
    if (toastQueue.length >= 3) toastQueue.shift(); // bounded: newest wins
    toastQueue.push(text);
    showNextToast();
  }
  function clearToast(force) {
    const el = $('toast');
    toastQueue.length = 0;
    if (!el) return;
    // Navigation keeps a just-fired toast (e.g. dead-round -> Home);
    // only stale context messages are dropped. Reset forces.
    if (!force && Date.now() - toastShownAt < 1500) return;
    // Cancel the pending insert frame too: it used to re-set the
    // cleared text (live-region residue) after navigation/reset.
    if (toastRaf != null) { cancelAnimationFrame(toastRaf); toastRaf = null; }
    clearTimeout(el._t); clearTimeout(toastHideTimer); toastHideTimer = null;
    el.style.opacity = '0'; el.style.visibility = 'hidden'; el.textContent = '';
    toastShowing = false;
  }

  // Topmost open overlay (z-order, mirror syncOverlayInert):
  // Escape must close ONLY that one, never every stacked overlay
  // at once. A SullamDialog above them owns Escape itself.
  function topmostOverlayId() {
    if (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen()) return 'sullam-dialog';
    const order = ['modal-avatar-unlock', 'modal-suggest', 'modal-end',
      'modal-leaderboard', 'profile-drawer', 'modal-rules'];
    return order.find((id) => { const el = $(id); return el && !el.classList.contains('hidden'); }) || '';
  }

  // EN mode (sullam_lang=en): strings written here into feedback /
  // hint / ladder are excluded from the i18n phrase walker, so pick
  // the language at write time. Arabic stays the identical default.
  const isEn = () => {
    // Session language is the truth (i18n state / <html lang> set
    // pre-paint), not localStorage: storage can be blocked, stale,
    // or changed by another tab mid-session.
    try {
      if (window.SullamI18n && window.SullamI18n.getLang) return window.SullamI18n.getLang() === 'en';
      if (document.documentElement.lang) return document.documentElement.lang === 'en';
      return localStorage.getItem('sullam_lang') === 'en';
    } catch (e) { return false; }
  };
  function L(ar, en) { return isEn() ? en : ar; }
  // Known category names in English at write time (no walker flash);
  // unknown/admin-created categories keep their own name (dir=auto).
  const CAT_EN = { 'أسئلة عامة': 'General', 'الأكلات': 'Food', 'الحيوانات': 'Animals',
    'جغرافيا': 'Geography', 'تاريخ': 'History', 'علوم': 'Science', 'تكنولوجيا': 'Technology',
    'أفلام ومسلسلات': 'Movies & Series', 'رياضة': 'Sports', 'أنمي': 'Anime', 'ألعاب': 'Games',
    'عام': 'General', 'اليومي': 'Daily' };
  const catDisplayName = (cat) => (cat
    ? L(cat.name, Object.prototype.hasOwnProperty.call(CAT_EN, cat.name) ? CAT_EN[cat.name] : cat.name)
    : L('عام', 'General'));
  // Pluralisation (round11): Arabic 1 / 2 / 3-10 / 11+ forms and
  // English singular/plural, instead of invariant singulars.
  // Locale-grouped display number (1,234 / ١٬٢٣٤-style grouping
  // with Latin digits for score readability in both languages).
  const fmtNumIn = (n, en) => {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    try { return new Intl.NumberFormat(en ? 'en-US' : 'ar-IQ-u-nu-latn').format(num); }
    catch (e) { return String(Math.round(num)); }
  };
  const fmtNum = (n) => fmtNumIn(n, isEn());
  // enOverride builds a phrase in a named language regardless of the
  // current one, for stored {ar,en} pairs repainted on a toggle.
  function countPhrase(n, arForms, enOne, enMany, enZero, arZero, enOverride) {
    const en = enOverride == null ? isEn() : Boolean(enOverride);
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num === 0 && (enZero || arZero)) return en ? (enZero || `0 ${enMany}`) : (arZero || `0 ${arForms[2]}`);
    if (en) return num === 1 ? `1 ${enOne}` : `${fmtNumIn(num, true)} ${enMany}`;
    if (num === 1) return arForms[0];
    if (num === 2) return arForms[1];
    // Compound counts follow the last two digits: 102 singular,
    // 103-110 plural, 100/111+ singular (was: everything 11+
    // singular, so 103 rendered «103 إجابة» and 0 «0 يوم»).
    const r = num % 100;
    if (num === 0 || (r >= 3 && r <= 10)) return `${fmtNumIn(num, false)} ${arForms[2]}`;
    if (r === 2 && num === 2) return `${fmtNumIn(num, false)} ${arForms[1]}`;
    return `${fmtNumIn(num, false)} ${arForms[3]}`;
  }
  const attemptsPhrase = (n) => countPhrase(n,
    ['محاولة وحدة', 'محاولتين', 'محاولات', 'محاولة'], 'attempt left', 'attempts left',
    'no attempts left', 'ما باقي محاولات');
  // Language-explicit variants for stored feedback pairs (both
  // languages are built at once for repaint on toggle).
  const attemptsPhraseAr = (n) => {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num === 0) return 'ما باقي محاولات';
    if (num === 1) return 'محاولة وحدة';
    if (num === 2) return 'محاولتين';
    const r = num % 100;
    if (r === 2 && num === 2) return `${fmtNum(num)} محاولتين`;
    return `${fmtNum(num)} ${(r >= 3 && r <= 10) ? 'محاولات' : 'محاولة'}`;
  };
  const attemptsPhraseEn = (n) => {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num === 0) return 'no attempts left';
    return num === 1 ? '1 attempt left' : `${fmtNum(num)} attempts left`;
  };
  const questionsPhraseIn = (n, en) => countPhrase(n,
    ['سؤال واحد', 'سؤالين', 'أسئلة', 'سؤال'], 'question', 'questions', null, null, en);
  const questionsPhrase = (n) => questionsPhraseIn(n, isEn());
  const answersPhraseIn = (n, en) => countPhrase(n,
    ['إجابة صحيحة وحدة', 'إجابتين صحيحتين', 'إجابات صحيحة', 'إجابة صحيحة'],
    'correct answer', 'correct answers', null, null, en);
  const answersPhrase = (n) => answersPhraseIn(n, isEn());
  const categoriesPhrase = (n) => countPhrase(n,
    ['قسم واحد', 'قسمين', 'أقسام', 'قسم'], 'category', 'categories');
  const pointsPhraseIn = (n, en) => countPhrase(n,
    ['نقطة وحدة', 'نقطتين', 'نقاط', 'نقطة'], 'point', 'points', null, null, en);
  const pointsPhrase = (n) => pointsPhraseIn(n, isEn());
  const secondsPhraseIn = (n, en) => countPhrase(n,
    ['ثانية وحدة', 'ثانيتين', 'ثواني', 'ثانية'], 'second', 'seconds', null, null, en);
  const secondsPhrase = (n) => secondsPhraseIn(n, isEn());
  // End-modal kicker/title/note are stored as {ar,en} pairs when
  // written (every variant: Golden confirmed/unconfirmed/unknown
  // totals, dead round, restored/failed gate, surrender, daily
  // rollover) so rerenderDynamic can repaint them on a cross-tab
  // language toggle while the modal is open — the i18n walker alone
  // left L()-written/dynamic text in the write language. Repainting
  // while hidden is harmless and keeps a gate modal reopened after
  // the toggle (finishGateBlocked) in the current language.
  let lastEndNotePair = null;
  let lastEndKickerPair = null;
  let lastEndTitlePair = null;
  function paintEndPair(id, pair) {
    const el = $(id);
    if (el && pair) el.textContent = isEn() ? pair.en : pair.ar;
  }
  function setEndNote(pair) {
    lastEndNotePair = pair || null;
    const el = $('end-extra-note');
    if (!el) return;
    if (pair) { el.textContent = isEn() ? pair.en : pair.ar; el.classList.remove('hidden'); }
    else { el.textContent = ''; el.classList.add('hidden'); }
  }
  function setEndKicker(pair) { lastEndKickerPair = pair || null; paintEndPair('end-kicker', pair); }
  function setEndTitle(pair) { lastEndTitlePair = pair || null; paintEndPair('end-title', pair); }
  function repaintEndModalText() {
    paintEndPair('end-kicker', lastEndKickerPair);
    paintEndPair('end-title', lastEndTitlePair);
    const note = $('end-extra-note');
    if (note && lastEndNotePair && !note.classList.contains('hidden')) {
      note.textContent = isEn() ? lastEndNotePair.en : lastEndNotePair.ar;
    }
  }
  // Honest verifier error text (round11): server/bank/auth failures
  // are not blamed on the player's internet; only network/timeout is.
  function verifierErrorText(code, data) {
    switch (code) {
      case 'banned': return L('حسابك موقوف حالياً — ما تقدر تلعب', 'Your account is suspended — you cannot play');
      case 'ban_check_failed': case 'auth_unavailable':
        return L('تعذر التحقق من حالة حسابك حالياً — حاول بعدين', 'Could not verify your account status right now — try again later');
      case 'rate_limited': case 'too_fast': return L('محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية', 'Too many attempts too quickly — wait a minute and try again');
      case 'bank_unavailable': case 'internal': case 'signing_secret_missing':
        return L('الأسئلة غير متاحة حالياً من الخادم — حاول بعد شوية', 'Questions are unavailable from the server right now — try again shortly');
      case 'auth_required': case 'invalid_token': case 'bad_token':
        return L('انتهت جلسة تسجيل دخولك أو تعذر تأكيدها — سجل دخولك مرة ثانية وحاول', 'Your sign-in session expired or could not be confirmed — sign in again and retry');
      case 'registered_only':
        return L('تحدي اليوم للإيميل المؤكد فقط — أكد إيميلك أول', 'Daily Challenge is for verified email only — verify your email first');
      case 'speed_active': {
        const waitSecs = Math.ceil((Number(data && data.retryAfterMs) || 0) / 1000);
        return waitSecs > 0
          ? L(`عندك جولة دقيقة ذهبية جارية — انتظر ${secondsPhrase(waitSecs)} وحاول مرة ثانية`,
              `You already have a Golden Minute run in progress — wait ${secondsPhrase(waitSecs)} and try again`)
          : L('عندك جولة دقيقة ذهبية جارية — انتظر لحظة وحاول مرة ثانية', 'You already have a Golden Minute run in progress — wait a moment and try again');
      }
      case 'no_questions': return L('لا توجد أسئلة متاحة حالياً', 'No questions are available right now');
      case 'verifier_network': case 'verifier_timeout': case '':
        return L('تعذر الاتصال — تأكد من الإنترنت وحاول مرة ثانية', 'Could not connect — check your internet and try again');
      default:
        return L('صار خطأ من الخادم — حاول مرة ثانية بعد شوية', 'The server hit an error — try again shortly');
    }
  }
  // Token-downgrade guard: a signed-in request whose ID-token fetch
  // failed is sent as an IP guest, so round_not_found / registered_only
  // may be a transient auth failure, not a dead round / unverified
  // account. True when we are signed in but cannot get a token now.
  async function tokenDowngradeSuspect() {
    const uid = currentUid();
    if (!uid) return false;
    const mp = window.SullamMultiplayer;
    if (!mp || !mp.getIdToken) return true;
    try {
      const token = await Promise.race([
        mp.getIdToken().catch(() => ''),
        new Promise((r) => setTimeout(() => r(''), 4000)),
      ]);
      return !token;
    } catch (e) { return true; }
  }
  function restoreGuess(raw) { const inp = $('guess-input'); if (inp && !inp.value) inp.value = raw; }
  // Won is derived from the found count (server count when given, for
  // lost-response resync), never hardcoded on a retry/finish path.
  function derivedWon(foundCount) {
    const total = state.question ? state.question.items.length : 0;
    const found = (foundCount != null && Number.isFinite(Number(foundCount))) ? Number(foundCount) : state.found.size;
    return total > 0 && found >= total;
  }
  function hintCap() { return 3; }
  function updateHintLabel() {
    const lab = $('hint-label'); const btn = $('btn-hint');
    if (!lab || !btn) return;
    const left = Math.max(0, hintCap() - state.hintsUsed);
    const en = isEn();
    const cantAfford = state.score < 20;
    lab.textContent = left <= 0 ? (en ? 'No hints left' : 'خلصت التلميحات')
      : cantAfford ? (en ? `Hint needs 20 pts · ${left} left` : `التلميح يحتاج 20 نقطة · باقي ${left}`)
      : (en ? `Hint (-20 pts) · ${left} left` : `تلميح (-20 نقطة) · باقي ${left}`);
    btn.disabled = left <= 0 || cantAfford || state.hintBusy || state.nextBusy || state.startBusy || state.finishBusy || state.speedFinishBusy || state.verifierBusy;
    btn.style.opacity = ''; // no extra fade: the label explains why it is disabled
  }
  function hintStoreKey() {
    // Uid-scoped: a local-mode hint (no verifier roundId, key fell
    // back to mode+question) must never be inherited by the next
    // account on this tab — hint text/hinted/hintsUsed are paid for.
    // currentUid is a hoisted function declaration (defined below).
    return 'sullam_hint_' + (currentUid() || 'local') + '_'
      + (state.verifierRoundId || `local-${state.localRoundNonce || 0}`) + '_' + (state.question ? state.question.id : ''); // per-question + per-local-round: a replayed local question must not resurrect a paid hint free
  }
  function clearStoredHints() {
    try {
      const keys = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('sullam_hint_')) keys.push(k);
      }
      keys.forEach((k) => sessionStorage.removeItem(k));
    } catch (e) {}
  }
  // v139 hints append: every hint stays visible (array persisted),
  // a second hint no longer overwrites the first.
  function appendHint(text, silent) {
    const box = $('hint-box');
    const prev = box && !box.classList.contains('hidden') ? box.textContent.trim() : '';
    let lines = prev ? prev.split('\n').filter(Boolean) : [];
    // Dedupe by RANK, not exact text: restored Arabic lines plus
    // server lines repainted in English duplicated every hint and
    // the 3-line restore slice then dropped a paid one.
    const rankOf = (t) => { const m = String(t).match(/(?:rank #|لدرجة #)(\d+)/); return m ? m[1] : ''; };
    const rank = rankOf(text);
    if (rank) lines = lines.filter((t) => rankOf(t) !== rank);
    const added = !lines.includes(text);
    if (added) lines.push(text);
    if (box) {
      // Visible box is NOT a live region: rewriting all lines
      // re-announced every previous hint. Announce only the new one.
      box.removeAttribute('role'); box.removeAttribute('aria-live');
      box.textContent = lines.join('\n');
      box.style.whiteSpace = 'pre-line';
      box.classList.remove('hidden');
    }
    if (added && !silent) announceSr(text); // restored hints repaint silently
    try { sessionStorage.setItem(hintStoreKey(), JSON.stringify({ texts: lines, text: lines.join('\n'), hintsUsed: state.hintsUsed, hinted: [...state.hinted] })); } catch (e) {}
  }
  // Mid-round language switch: hint lines are structured
  // (rank + first letter), so rebuild them in the new language;
  // unparseable lines are kept as-is.
  function repaintHints() {
    const box = $('hint-box');
    if (!box || box.classList.contains('hidden') || !box.textContent.trim()) return;
    const lines = box.textContent.split('\n').filter(Boolean).map((line) => {
      const m = line.match(/^(?:Hint for rank #(\d+): (?:starts with|distinctive letter) “(.+?)”|تلميح لدرجة #(\d+): (?:يبدأ بحرف|الحرف المميز) «(.+?)»)/);
      if (!m) return line;
      const rank = m[1] || m[3]; const ch = m[2] || m[4];
      return isEn() ? `Hint for rank #${rank}: distinctive letter “${ch}” (-20 points)`
        : `تلميح لدرجة #${rank}: الحرف المميز «${ch}» (-20 نقطة)`;
    });
    box.textContent = lines.join('\n');
    try { sessionStorage.setItem(hintStoreKey(), JSON.stringify({ texts: lines, text: lines.join('\n'), hintsUsed: state.hintsUsed, hinted: [...state.hinted] })); } catch (e) {}
  }
  function restoreHint() {
    try {
      const raw = sessionStorage.getItem(hintStoreKey());
      if (!raw) return;
      const saved = JSON.parse(raw);
      const lines = Array.isArray(saved && saved.texts) ? saved.texts.filter((t) => typeof t === 'string' && t).map((t) => t.slice(0, 200)).slice(0, 3)
        : saved && saved.text ? [saved.text] : [];
      if (lines.length) {
        $('hint-box').removeAttribute('role'); $('hint-box').removeAttribute('aria-live');
        $('hint-box').textContent = lines.join('\n');
        $('hint-box').style.whiteSpace = 'pre-line';
        $('hint-box').classList.remove('hidden');
        (Array.isArray(saved.hinted) ? saved.hinted : [])
          .forEach((i) => { const idx = Number(i); if (Number.isInteger(idx) && idx >= 0 && idx < 10) state.hinted.add(idx); });
        const savedUsed = Math.max(0, Math.min(hintCap(), Math.round(Number(saved.hintsUsed) || 0)));
        if (savedUsed > state.hintsUsed) state.hintsUsed = savedUsed;
      }
    } catch (e) {}
    updateHintLabel();
  }
  let dailyBusy = false;
  function updateDailyCard() {
    restoreFinishPendingGate(); // same-uid sign-in restores the gate (no-op otherwise)
    recoverActiveRound(); // expired Golden converts to its finish gate
    const badge = $('home-daily-badge'); const cta = $('home-daily-cta'); const card = $('go-daily');
    if (!badge) return;
    const done = getDailyDone();
    const mp = window.SullamMultiplayer;
    const authState = mp && mp.authState ? mp.authState() : 'none';
    const en = isEn();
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

  // Mirror worker normalizeQuestion integrity (local fallback must
  // not serve what the server rejects): exactly 10 items, string-
  // only letter/digit names, canonical cross-item collision
  // rejection, CSV aliases/validPool, canonical alias dedupe,
  // bidi/invisible stripping. Non-strings are dropped/rejected,
  // never String()-coerced into guessable text.
  const cleanBankText = (v, max) => String(v)
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();
  function normalizeQuestion(raw, fallbackKey) {
    if (!raw || typeof raw !== 'object') return null;
    const rawItems = toList(raw.items);
    if (rawItems.length !== 10) return null;
    const canon = (window.SullamValidation && window.SullamValidation.canonical)
      || ((v) => String(v).toLowerCase());
    const items = rawItems.map((it, idx) => {
      if (!it || typeof it !== 'object' || typeof it.name !== 'string') return null;
      const name = cleanBankText(it.name, 120);
      // Canonical form past the 120-char guess cap is unguessable
      // (NFKC-expanding ligatures) — reject like the worker.
      if (!canon(name) || canon(name).length > 120 || !/[\p{L}\p{N}]/u.test(name)) return null;
      if (Validation.hasMixedScriptToken && Validation.hasMixedScriptToken(name)) return null;
      const seenAlias = new Set();
      const aliases = (typeof it.aliases === 'string'
        ? it.aliases.split(/[,،]+/) : toList(it.aliases))
        .filter((a) => typeof a === 'string')
        .map((a) => cleanBankText(a, 120))
        .filter((a) => {
          if (Validation.hasMixedScriptToken && Validation.hasMixedScriptToken(a)) return false;
          const key = canon(a);
          if (!key || key.length > 120 || !/[\p{L}\p{N}]/u.test(a) || seenAlias.has(key)) return false;
          seenAlias.add(key);
          return true;
        })
        .slice(0, 20);
      return {
        rank: Number(it.rank) || idx + 1,
        name,
        aliases,
        fact: typeof it.fact === 'string' ? cleanBankText(it.fact, 500) : '',
      };
    });
    if (items.some((it) => !it)) return null;
    // Fact naming another item's answer leaks it: strip fact.
    if (Validation.canonicalLeaks) {
      items.forEach((it, i) => {
        if (!it.fact) return;
        const leaks = items.some((other, j) => j !== i
          && [other.name, ...other.aliases].some((term) => Validation.canonicalLeaks(it.fact, term)));
        if (leaks) it.fact = '';
      });
    }
    const claimed = new Map();
    for (let i = 0; i < items.length; i++) {
      for (const form of [items[i].name, ...items[i].aliases]) {
        const key = canon(form);
        if (claimed.has(key) && claimed.get(key) !== i) return null;
        claimed.set(key, i);
      }
    }
    items.sort((a, b) => a.rank - b.rank);
    items.forEach((it, idx) => { it.rank = idx + 1; });
    if (typeof raw.title !== 'string') return null;
    const title = cleanBankText(raw.title, 200);
    if (!title || !/[\p{L}\p{N}]/u.test(title)) return null;
    // Title naming an answer/alias leaks it pre-guess: quarantine
    // the whole question like the worker (local fallback parity).
    if (Validation.canonicalLeaks
        && items.some((it) => [it.name, ...it.aliases]
          .some((term) => Validation.canonicalLeaks(title, term)))) return null;

    // Trust an explicit valid lang; infer from title script only if absent.
    const rawLang = String(raw.lang || '').trim().toLowerCase();
    const diff = (raw.difficulty == null || raw.difficulty === '') ? NaN : Number(raw.difficulty);
    const rawLabel = String(raw.difficultyLabel || '').trim().toLowerCase();
    const difficultyLabel = ['easy', 'medium', 'hard'].includes(rawLabel) ? rawLabel : undefined;
    const labelDiff = { easy: 1, medium: 2, hard: 3 }[difficultyLabel];
    // Invalid date flagged, never rotates (mirror worker).
    const rawDate = raw.date ? String(raw.date).trim().slice(0, 10) : '';
    const dateMs = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? Date.parse(`${rawDate}T00:00:00Z`) : NaN;
    const date = Number.isFinite(dateMs)
      && new Date(dateMs).toISOString().slice(0, 10) === rawDate ? rawDate : '';
    // validPool: CSV accepted, string-only letter/digit entries,
    // canonical dedupe, drop answer/alias duplicates. Filter
    // before the 200 cap (junk must not evict valid entries).
    const rawPool = typeof raw.validPool === 'string'
      ? raw.validPool.split(/[,،]+/) : toList(raw.validPool);
    const seenPool = new Set();
    const validPool = [];
    for (const v of rawPool.slice(0, 5000)) { // bounded scan past junk (worker parity)
      if (typeof v !== 'string') continue;
      const entry = cleanBankText(v, 120);
      if (!entry || !/[\p{L}\p{N}]/u.test(entry)) continue;
      // Mixed-script pool entry can never be typed as a real word.
      if (Validation.hasMixedScriptToken && Validation.hasMixedScriptToken(entry)) continue;
      const key = canon(entry);
      if (!key || key.length > 120 || seenPool.has(key) || claimed.has(key)) continue;
      // Close confusables (Paris/Parish, فلفل/فلافل) are KEPT
      // (worker parity, commit 23f25c8): the guess handler checks
      // an exact validPoolCanon match as real-but-wrong before a
      // fuzzy score, so the pool entry is exactly how a distinct
      // near-answer word is blocked from fuzzy-scoring as that
      // answer. Dropping it here (the old
      // valid_pool_close_to_answer rule) defeated that mechanism.
      seenPool.add(key);
      validPool.push(entry);
      if (validPool.length >= 200) break;
    }
    return {
      id: String(raw.id || fallbackKey || '').trim().slice(0, 80),
      category: String(raw.category || 'gen').trim().slice(0, 40),
      lang: (rawLang === 'ar' || rawLang === 'en') ? rawLang : (/[\u0600-\u06FF]/.test(title) ? 'ar' : 'en'),
      title,
      date,
      ...(rawDate && !date ? { invalidDate: true } : {}),
      // Numeric difficulty wins over the label (mirror worker).
      difficulty: Number.isFinite(diff) ? Math.max(-10, Math.min(10, diff)) : labelDiff,
      ...(difficultyLabel ? { difficultyLabel } : {}),
      items,
      validPool,
      validPoolNorm: [...new Set(validPool.map((v) => normalize(v)).filter(Boolean))],
      validPoolCanon: [...new Set(validPool.map((v) => canon(v)).filter(Boolean))],
    };
  }

  function sanitizeIcon(icon) {
    // Attribute allowlist (round11): rebuild the icon from allowed
    // tags/attributes with validated values only. style/transform/
    // fill geometry tricks and any event/href/url vector are dropped
    // by construction instead of blocklisted.
    const fallback = '<circle cx="12" cy="12" r="9"/>';
    const raw = String(icon || '').trim();
    if (!raw || raw.length > 600 || raw.includes('<!') || raw.includes('<?')) return fallback;
    const numAttrs = {
      circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'],
      rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
      line: ['x1', 'y1', 'x2', 'y2'],
    };
    const allowed = ['circle', 'path', 'rect', 'polygon', 'line', 'polyline', 'ellipse'];
    const tagRe = /<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z][a-zA-Z0-9-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    let out = '';
    let last = 0;
    let m;
    let tags = 0;
    while ((m = tagRe.exec(raw)) !== null) {
      if (raw.slice(last, m.index).trim()) return fallback; // stray text/markup
      last = tagRe.lastIndex;
      const [, closing, tagRaw, attrRaw, selfClose] = m;
      const tag = tagRaw.toLowerCase();
      if (!allowed.includes(tag)) return fallback;
      tags += 1;
      if (closing) { out += `</${tag}>`; continue; }
      const attrs = [];
      const seenAttrs = new Set(); // duplicate attrs: first wins (HTML parsing), rest dropped
      // Geometry is a 24x24 viewBox: clamp every numeric value
      // (incl. path/points tokens) so a stored icon cannot carry
      // absurd coordinates (r=99999, d="M1e9 ...") into the DOM.
      // Parity with admin's sanitizeCategoryIcon (js/admin.js).
      const clampGeo = (v, lo, hi) => String(Math.round(
        Math.min(hi, Math.max(lo, v)) * 1000) / 1000);
      const clampTokens = (value) => value.replace(
        /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g,
        (t) => clampGeo(Number(t), -48, 48));
      const attrRe = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = attrRe.exec(attrRaw)) !== null) {
        const name = a[1].toLowerCase();
        if (seenAttrs.has(name)) continue;
        seenAttrs.add(name);
        const value = (a[2] != null ? a[2] : a[3] || '').trim();
        if ((numAttrs[tag] || []).includes(name)) {
          if (!/^-?\d+(\.\d+)?$/.test(value)) return fallback;
          const size = ['r', 'rx', 'ry', 'width', 'height'].includes(name);
          attrs.push(`${name}="${clampGeo(Number(value), size ? 0 : -24, 48)}"`);
        } else if (tag === 'path' && name === 'd') {
          if (!/^[MmLlHhVvCcSsQqTtAaZz0-9\s.,+\-eE]+$/.test(value) || value.length > 500) return fallback;
          attrs.push(`d="${clampTokens(value)}"`);
        } else if ((tag === 'polygon' || tag === 'polyline') && name === 'points') {
          if (!/^[0-9\s.,+\-eE]+$/.test(value) || value.length > 500) return fallback;
          attrs.push(`points="${clampTokens(value)}"`);
        } else if (name === 'fill' || name === 'stroke') {
          if (!/^(none|currentColor|#[0-9a-fA-F]{3,8}|var\(--[a-z-]+\)|[a-z]+)$/.test(value)) return fallback;
          attrs.push(`${name}="${value}"`);
        } else if (name === 'stroke-width' || name === 'opacity') {
          if (!/^\d+(\.\d+)?$/.test(value)) return fallback;
          const cap = name === 'opacity' ? 1 : 10;
          attrs.push(`${name}="${clampGeo(Number(value), 0, cap)}"`);
        } else if (name === 'stroke-linecap' || name === 'stroke-linejoin') {
          if (!/^(butt|round|square|miter|bevel|arcs)$/.test(value)) return fallback;
          attrs.push(`${name}="${value}"`);
        }
        // every other attribute (style, transform, on*, href...) dropped
      }
      out += `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}${selfClose ? '/' : ''}>`;
    }
    if (!tags || raw.slice(last).trim()) return fallback;
    return out;
  }

  function normalizeCategory(raw, fallbackKey) {
    if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) return null;
    // Canonical id = RTDB key when present (worker does the same);
    // ids must match the suggestion-submit regex or the grid would
    // offer categories submit then rejects. new_cat is reserved.
    const keyId = String(fallbackKey || '').trim();
    const rawId = String(raw.id || '').trim();
    const id = /^[A-Za-z0-9_-]{1,40}$/.test(keyId) ? keyId
      : /^[A-Za-z0-9_-]{1,40}$/.test(rawId) ? rawId : '';
    if (!id || id === 'new_cat') return null;
    const orderNum = raw.order == null || raw.order === '' ? NaN : Number(raw.order);
    return {
      id,
      name: String(raw.name).trim().slice(0, 60),
      color: ['var(--accent)','var(--accent-2)','var(--brass)','var(--sage)'].includes(String(raw.color || '').trim()) ? String(raw.color).trim() : 'var(--accent-2)',
      icon: sanitizeIcon(raw.icon),
      order: Number.isFinite(orderNum) ? orderNum : 999,
    };
  }
  function dedupeCategories(list) {
    const seenIds = new Set();
    return (list || []).filter((c) => c && !seenIds.has(c.id) && seenIds.add(c.id)).slice(0, 100);
  }
  // Dynamic category-count copy on the home solo card (11 today,
  // admin-editable): app.js rewrites it from the loaded list in the
  // current language instead of the hardcoded index.html/i18n "10".
  function updateSoloCardCopy() {
    const p = document.querySelector('#go-solo p');
    if (!p || !CATEGORIES.length) return;
    p.classList.add('i18n-skip'); // L() below owns both languages
    p.textContent = L(
      `اختر قسمك المفضل من ${categoriesPhrase(CATEGORIES.length)} وابدأ تحدي العشرة الكبار.`,
      `Pick your favourite of ${categoriesPhrase(CATEGORIES.length)} and start the Top 10 challenge.`);
  }

  /* -------------------------------------------------------------------
     STATE
     ------------------------------------------------------------------- */
  const state = {
    mode: 'home', // 'solo' | 'daily' | 'speed'
    category: 'gen',
    playerName: (() => { try { return localStorage.getItem('sullam_name') || 'لاعب'; } catch (e) { return 'لاعب'; } })(),
    seen: safeParseSet('sullam_seen'),
    question: null,
    found: new Set(),
    hinted: new Set(),
    wrongGuesses: new Set(),
    attempts: 5,
    score: 0,
    active: false,
    speedTimer: null,
    speedEndAt: 0,
    speedTimeLeft: 60,
    speedDuration: 60,
    lastSpeedQId: '',
    speedRun: null, // { usedIds:Set, questionsDone, correctItems, level }
    combo: 0,
    ladderRevealed: false, // explicit reveal state: review/repaint never infer it from item names (local solo surrender keeps names on device)
    hintsUsed: 0,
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
    speedExpiresAt: 0, // server-time Golden expiry; survives stopSpeedTimer zeroing speedEndAt
    finishFailed: false,
    finishPendingSlotRoundId: '', // round whose per-round pending slot this tab knows exists (cross-tab clear detection)
    roundOwnerUid: '', // uid whose retention bucket this round's XP credited (set at round start/credit, incl. live Daily)
    roundXpCredited: 0, // XP credited this round (debit on abandon/discard/dead/reset)
  };

  const clampXpCredited = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100000, Math.round(n))) : 0;
  };
  // Cross-tab XP credit/debit tracking. Two tabs live in the same
  // round can each credit DISTINCT XP into the one shared bucket
  // (tab A +100, tab B +100 = bucket +200), while each tab's
  // in-memory tracker only ever sees its own/restored copy (100).
  // An amount-only debit claim therefore under-debited: abandon in
  // both tabs debited 100 total and farmed the other 100. So every
  // genuine credit event also increments a genuinely cumulative
  // shared tracker, sullam_xp_credited:<uid> [{id,kind,total,at}],
  // and a debit reads that total: the first terminal path debits
  // the full shared total, the per-round claim in
  // sullam_xp_debited:<uid> then blocks any second debit of the
  // same total (a later credit raises the total, and only the
  // excess over the claim is due). 'round' (answer XP) and 'daily'
  // (completion XP) track/claim separately — one terminal path
  // debits both. Restored tabs (active record / finish slot /
  // dead-round max-merge) only restore the in-memory tracker and
  // NEVER note a credit, so a restored copy cannot re-increment
  // the shared total. When the shared entry is absent (credits
  // from before this tracker, evicted/expired, quota), the debit
  // falls back to the in-memory tracker exactly as before. Both
  // lists are bounded per-uid (200 entries, 7-day TTL, same
  // horizon as the finish-pending slots; pruned on every write,
  // expired entries ignored on read).
  const XP_TRACKER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const XP_TRACKER_CAP = 200;
  function xpTrackerOwner(uid) {
    return uid || state.roundOwnerUid || currentUid() || 'none';
  }
  function readXpTrackerList(key, field, now) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) {}
    if (!Array.isArray(list)) return [];
    return list.filter((d) => d && typeof d.id === 'string' && d.id
      && (d.kind === 'round' || d.kind === 'daily')
      && clampXpCredited(d[field]) > 0
      && Number(d.at) > 0 && now - Number(d.at) <= XP_TRACKER_TTL_MS
      && Number(d.at) <= now + 5 * 60 * 1000).slice(-XP_TRACKER_CAP);
  }
  // Cumulative shared credited total for one round/kind, 0 when
  // absent (legacy) — callers max() it with the in-memory tracker.
  function sharedXpCreditedTotal(kind, roundId, uid) {
    const id = String(roundId || '');
    if (!id) return 0;
    try {
      const list = readXpTrackerList(
        `sullam_xp_credited:${xpTrackerOwner(uid)}`, 'total', Date.now());
      const entry = list.find((d) => d.id === id && d.kind === kind);
      return entry ? clampXpCredited(entry.total) : 0;
    } catch (e) { return 0; }
  }
  // Note ONE genuine credit event (actual bucket delta only —
  // server/local correct guess, Daily completion delta). tabTotal
  // is this tab's in-memory tracker AFTER the credit: it is a
  // lower bound on the distinct total (credits this tab made, or
  // a restored copy of earlier credits), so max(prev+gained,
  // tabTotal) also seeds pre-tracker (legacy) credits this tab
  // already held, without a restored tab ever seeding on its own.
  // A failed write (quota) leaves the in-memory fallback in charge.
  function noteXpCredited(kind, roundId, uid, gained, tabTotal) {
    const gain = clampXpCredited(gained);
    const id = String(roundId || '');
    if (!gain || !id) return;
    try {
      const now = Date.now();
      const key = `sullam_xp_credited:${xpTrackerOwner(uid)}`;
      const list = readXpTrackerList(key, 'total', now);
      const prev = list.find((d) => d.id === id && d.kind === kind);
      const total = clampXpCredited(Math.max(
        (prev ? clampXpCredited(prev.total) : 0) + gain,
        clampXpCredited(tabTotal)));
      const next = list.filter((d) => !(d.id === id && d.kind === kind));
      next.push({ id, kind, total, at: now });
      try { localStorage.setItem(key, JSON.stringify(next.slice(-XP_TRACKER_CAP))); } catch (e) {}
    } catch (e) {}
  }
  // Per-round debit claim/tombstone (cross-tab double-debit guard):
  // the first tab to debit a round writes its claim BEFORE
  // debiting; a later tab debits only any excess over the claimed
  // amount (the shared total may legitimately have grown from a
  // credit after the first tab's debit).
  function claimRoundDebit(kind, roundId, uid, amount) {
    const amt = clampXpCredited(amount);
    if (!amt) return 0;
    const id = String(roundId || '');
    if (!id) return amt; // no shared round identity: nothing to dedupe
    const key = `sullam_xp_debited:${xpTrackerOwner(uid)}`;
    try {
      const now = Date.now();
      const list = readXpTrackerList(key, 'amount', now);
      const prev = list.find((d) => d.id === id && d.kind === kind);
      const already = prev ? clampXpCredited(prev.amount) : 0;
      const due = Math.max(0, amt - already);
      const next = list.filter((d) => !(d.id === id && d.kind === kind));
      next.push({ id, kind, amount: Math.max(already, amt), at: now });
      // Claim first, debit after (caller). A failed claim write
      // (quota) still returns `due`: debiting is the primary duty,
      // and a read prev claim already proved the earlier debit.
      try { localStorage.setItem(key, JSON.stringify(next.slice(-XP_TRACKER_CAP))); } catch (e) {}
      return due;
    } catch (e) { return amt; }
  }
  // Recorded-rounds list for a uid other than the current one
  // (sign-out reset: auth is already null, isRoundRecorded reads
  // the CURRENT uid's list and would miss the outgoing account's).
  function isRoundRecordedFor(uid, roundId) {
    if (!uid || !roundId) return false;
    try {
      const list = JSON.parse(
        localStorage.getItem(`sullam_recorded_rounds:${uid}`) || '[]');
      return Array.isArray(list) && list.includes(roundId);
    } catch (e) { return false; }
  }
  // Debit XP credited for a round that will never record
  // (abandoned/discarded), mirroring Discard: answer-then-leave
  // must not farm XP the server never confirms. Callers guard
  // finish-pending preservation — a gate that may still record
  // keeps its XP until retry succeeds or Discard debits it.
  // Cross-tab: a round already resolved elsewhere (discarded =
  // that tab debited; recorded = XP legitimately kept; cleared
  // gate slot) must not debit again here, and the per-round claim
  // covers paths with no gate slot (live abandon/dead/reset).
  // Discard itself passes allowResolved: it tombstones first.
  function debitRoundXpCredited(opts = {}) {
    const memAmount = clampXpCredited(state.roundXpCredited);
    state.roundXpCredited = 0;
    // A local Daily round has no verifier id; its window is the
    // shared identity its answer credits were noted under. Local
    // solo/Golden rounds are per-tab distinct rounds with no
    // shared identity: in-memory fallback, each tab debits its own.
    const roundId = opts.roundId || state.verifierRoundId
      || state.finishedRoundId
      || (state.mode === 'daily' && state.dailyWindowId
        ? `win:${state.dailyWindowId}` : '');
    const uid = opts.uid || state.roundOwnerUid || currentUid() || '';
    if (roundId && !opts.allowResolved
        && (finishGateStaleReason(roundId, uid || undefined)
          || isRoundRecordedFor(uid, roundId))) return;
    // Debit the cumulative shared total (distinct credits from
    // every tab), not just this tab's copy; max() keeps the
    // in-memory fallback when the shared entry is absent/legacy
    // or this tab held pre-tracker credits the shared total
    // never saw. The claim makes the second tab's debit of the
    // same total a no-op. This runs even when this tab's own
    // tracker is 0 (gate restored without a tracker, zero-credit
    // tab abandoning a round another tab credited): callers are
    // all terminal paths for this round, and the recorded/stale
    // guard above keeps legitimately kept XP untouched.
    const amount = Math.max(memAmount,
      sharedXpCreditedTotal('round', roundId, uid));
    if (!amount) return;
    const due = claimRoundDebit('round', roundId, uid, amount);
    if (!due) return;
    const ret = getRetention();
    if (!ret) return;
    // Debit the bucket the XP was credited to: after an account
    // switch the current bucket is another account's (or :none).
    if (uid && uid !== currentUid() && ret.debitXpForUser) {
      ret.debitXpForUser(uid, due);
    } else if (ret.debitXp) ret.debitXp(due);
  }
  // Daily completion XP + streak snapshot rollback for a Daily
  // gate that will never record (Discard / dead round). Matched
  // by round/window so a different day's completion is never
  // debited/rewound. uid targets the outgoing bucket on sign-out
  // reset (retention already switched to :none by then).
  function rollbackDailyCredited(roundId, uid) {
    const ret = getRetention();
    if (!ret) return;
    const dailyXp = state.dailyCompletionXpCredited;
    const matched = Boolean(dailyXp && dailyXp.amount > 0
      && ((dailyXp.roundId && roundId && dailyXp.roundId === roundId)
        || (dailyXp.windowId && state.dailyWindowId && dailyXp.windowId === state.dailyWindowId)
        || (!roundId && !state.dailyWindowId)));
    // Shared completion total for this exact round, read at debit
    // time like answer XP. Only when this tab's tracker matched
    // (its claim id is then the credited identity), or when the
    // tracker is absent but a precise roundId names the gate/dead
    // round (restored slot without dailyXpAmount) — never from a
    // bare window guess, which could debit another tab's legit
    // completion on a live-round reset.
    const claimId = roundId || (dailyXp && dailyXp.roundId)
      || (dailyXp && dailyXp.windowId ? `win:${dailyXp.windowId}` : '');
    const ownerUid = uid || state.roundOwnerUid || currentUid() || '';
    const shared = (matched || (!dailyXp && roundId))
      ? sharedXpCreditedTotal('daily', claimId, ownerUid) : 0;
    const amount = Math.max(matched ? clampXpCredited(dailyXp.amount) : 0, shared);
    if (amount) {
      // Claim before debiting (cross-tab double-debit guard):
      // another tab's Discard/dead/reset for this Daily may have
      // debited the completion XP already; debit only the excess.
      const due = claimRoundDebit('daily', claimId, ownerUid, amount);
      if (due) {
        if (ownerUid && ownerUid !== currentUid() && ret.debitXpForUser) {
          ret.debitXpForUser(ownerUid, due);
        } else if (ret.debitXp) ret.debitXp(due);
      }
    }
    if (matched) state.dailyCompletionXpCredited = null;
    const snap = state.dailyStreakSnapshot;
    if (snap && ((snap.roundId && roundId && snap.roundId === roundId)
        || (snap.windowId && state.dailyWindowId && snap.windowId === state.dailyWindowId)
        || (!roundId && !state.dailyWindowId))) {
      if (ret.restoreDailyStreak) {
        ret.restoreDailyStreak(snap, uid
          || (state.roundOwnerUid && state.roundOwnerUid !== currentUid()
            ? state.roundOwnerUid : ''));
      }
      state.dailyStreakSnapshot = null;
    }
  }
  // v150 finish-pending persistence + retry/discard locks. A failed
  // finish (solo/daily/Golden) is persisted per-uid so sign-out does
  // not silently drop the gate: the SAME uid signing back in gets
  // the retry/discard gate restored; another uid never reads it
  // (key and stored uid must both match the current account).
  let speedFinishRetryPending = false; // Golden auto-retry scheduled (busy flag drops between attempts); token object while pending
  let discardBusy = false; // token object while a Discard confirm/wait owns the gate
  let resettingUserState = false; // reset's own showScreen must not restore the outgoing uid's gate
  let resetSeq = 0; // latest account reset owns any deferred Home push
  function currentUid() {
    return window.SullamMultiplayer && window.SullamMultiplayer.getUid
      ? window.SullamMultiplayer.getUid() : '';
  }
  // Active solo/Golden round persistence (round11): persist
  // {uid,mode,roundId,category} so a refresh re-fetches the server
  // view (/api/round/view) and repaints the live solo round; an
  // EXPIRED Golden run converts to the finish gate on return, and a
  // live Golden run resumes via the worker's one-active start.
  // Cleared on finish (clearActiveRound call sites).
  function activeRoundKey(uid) { return `sullam_active_round:${uid}`; }
  function persistActiveRound(mode, roundId, expiresAt) {
    const uid = currentUid();
    if (!uid || !roundId || (mode !== 'solo' && mode !== 'speed')) return;
    try {
      // Activity re-stamp (rounds12-20): every accepted guess/hint
      // calls this, so savedAt tracks last activity, not round
      // start. A missing expiresAt (older worker) keeps the stored
      // server expiry for the same round instead of zeroing it.
      let keepExpiresAt = Number(expiresAt) || 0;
      let prev = null;
      try { prev = JSON.parse(localStorage.getItem(activeRoundKey(uid)) || 'null'); } catch (e) {}
      const prevSame = prev && prev.roundId === roundId ? prev : null;
      if (!keepExpiresAt && prevSame) keepExpiresAt = Number(prevSame.expiresAt) || 0;
      // XP credited this round rides the record (per-uid) so a
      // refresh/sign-out resume restores the debit tracker instead
      // of losing it (abandon-after-resume farmed the XP). Max of
      // stored/in-memory: tracker only grows within a round, and a
      // resumed tab's zeroed tracker must not clobber the total.
      const xpCredited = Math.max(
        prevSame ? clampXpCredited(prevSame.xpCredited) : 0,
        state.verifierRoundId === roundId ? clampXpCredited(state.roundXpCredited) : 0);
      state.roundOwnerUid = uid;
      localStorage.setItem(activeRoundKey(uid), JSON.stringify({
        uid, mode, roundId, category: state.category || '',
        expiresAt: keepExpiresAt, savedAt: Date.now(), xpCredited,
      }));
    } catch (e) {}
  }
  function clearActiveRound(roundId, uid) {
    const owner = uid || currentUid();
    if (!owner) return;
    try {
      const rec = JSON.parse(localStorage.getItem(activeRoundKey(owner)) || 'null');
      if (!roundId || (rec && rec.roundId === roundId)) localStorage.removeItem(activeRoundKey(owner));
    } catch (e) {}
  }
  // Resume retry (rounds12-20): a network-failed view fetch or a
  // busy/screen deferral must retry on its own — previously the
  // record sat until some unrelated updateDailyCard happened by,
  // and the 15s cooldown could swallow the 'online' moment.
  let recoverRetryTimer = null;
  function scheduleRecoverRetry(ms) {
    if (recoverRetryTimer) return;
    recoverRetryTimer = setTimeout(() => {
      recoverRetryTimer = null;
      recoverActiveRound();
    }, ms);
  }
  function recoverActiveRound(opts = {}) {
    const uid = currentUid();
    if (!uid) return;
    let rec = null;
    try { rec = JSON.parse(localStorage.getItem(activeRoundKey(uid)) || 'null'); } catch (e) {}
    if (!rec || rec.uid !== uid || !/^[A-Za-z0-9_-]{1,120}$/.test(String(rec.roundId || ''))) return;
    if (isRoundRecorded(rec.roundId) || isRoundDiscarded(rec.roundId, uid)) { clearActiveRound(rec.roundId, uid); return; }
    const savedAt = Number(rec.savedAt) || 0;
    const age = Date.now() - savedAt;
    if (!savedAt || savedAt > Date.now() + 5 * 60 * 1000 || age > FINISH_PENDING_TTL_MS) {
      // A record older than the TTL names a server round long
      // dead (solo expiry +2h alarm, Golden finish window): it
      // can never record, so debit its credited XP instead of
      // clearing the record and leaving the XP farmed
      // (answer-then-close-the-tab harvest). Claim-guarded like
      // every debit; recorded/discarded returned above. An
      // invalid/future savedAt proves nothing about the round's
      // age, so it clears without debiting.
      if (savedAt > 0 && age > FINISH_PENDING_TTL_MS) {
        const retExpired = getRetention();
        const expiredAmount = Math.max(clampXpCredited(rec.xpCredited),
          sharedXpCreditedTotal('round', rec.roundId, uid));
        if (retExpired && retExpired.debitXp && expiredAmount) {
          const due = claimRoundDebit('round', rec.roundId, uid, expiredAmount);
          if (due) retExpired.debitXp(due);
        }
      }
      clearActiveRound(rec.roundId, uid); return;
    }
    // Screen/busy guard (rounds12-20): resume paints Play (or the
    // finish-gate modal) — never yank the player out of another
    // screen, an open drawer/dialog/modal, the login gate, or a
    // busy start/guess/hint/finish/daily-open. Defer and retry;
    // landing on Home also re-checks via updateDailyCard.
    const homeEl = $('screen-home');
    const onHome = !homeEl || homeEl.classList.contains('active');
    const overlayOpen = (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen())
      || document.body.classList.contains('gate-open')
      || ['modal-end', 'modal-rules', 'modal-leaderboard', 'profile-drawer', 'modal-avatar-unlock', 'modal-suggest']
        .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    if (resettingUserState || state.active || state.startBusy || state.verifierBusy
        || state.hintBusy || state.nextBusy || state.finishBusy || state.speedFinishBusy
        || dailyBusy || state.finishFailed || state.speedFinishFailed
        || !onHome || overlayOpen) {
      scheduleRecoverRetry(5000);
      return;
    }
    // Expired Golden (server expiry, allowing clock skew): convert
    // to the finish gate so the score can still be saved/discarded.
    // Solo staleness follows the SERVER expiry (rounds12-20):
    // activity extends expiresAt and the DO alarm fires at
    // expiresAt+2h, so an actively-played round is live until
    // then — judging by start age converted live rounds to the
    // gate. No stored expiry (legacy record): 4h from last
    // activity is the old start+2h-expiry +2h-alarm bound.
    const correctedNow = Date.now() + Math.max(-2 * 86400000, Math.min(2 * 86400000,
      Number(state.serverClockOffset) || 0));
    const speedExpired = rec.mode === 'speed' && Number(rec.expiresAt) > 0
      && correctedNow > Number(rec.expiresAt) + 2000;
    const soloStale = rec.mode === 'solo' && (Number(rec.expiresAt) > 0
      ? correctedNow > Number(rec.expiresAt) + 2 * 60 * 60 * 1000 + 5 * 60 * 1000
      : age > 4 * 60 * 60 * 1000);
    if (!speedExpired && !soloStale) {
      // Live solo refresh resume: re-fetch the server view once.
      if (rec.mode === 'solo' && verifierOn() && window.SullamVerifier.view
          && !recoverActiveRound._inFlight
          && (opts.force || Date.now() - (recoverActiveRound._lastTry || 0) > 15000)) {
        const flight = {};
        recoverActiveRound._inFlight = flight;
        recoverActiveRound._lastTry = Date.now();
        const gen0 = state.sessionGen;
        window.SullamVerifier.view(rec.roundId).then((resp) => {
          if (gen0 !== state.sessionGen || currentUid() !== uid || state.active) return;
          if (!resp || resp.mode !== 'solo' || !resp.question) { clearActiveRound(rec.roundId, uid); return; }
          if (rec.category) state.category = rec.category;
          if (resp.done || resp.needsFinish || resp.needsRecord) {
            state.mode = 'solo';
            state.verifierRoundId = rec.roundId;
            // Seed the gate from THIS round's server view: stale
            // score/question/found from a previous round used to
            // persist into the finish slot as this round's result.
            state.question = resp.question ? placeholderQuestion(resp.question) : null;
            state.found = new Set(); state.hinted = new Set();
            (resp.foundItems || []).forEach((fi) => {
              const idx = fi && fi.rank - 1;
              if (state.question && state.question.items[idx]) {
                state.question.items[idx].name = fi.name || '';
                state.question.items[idx].fact = fi.fact || '';
                state.found.add(idx);
              }
            });
            (resp.foundRanks || []).forEach((rank) => {
              const idx = Number(rank) - 1;
              if (state.question && state.question.items[idx]) state.found.add(idx);
            });
            (resp.hintedRanks || []).forEach((rank) => {
              const idx = Number(rank) - 1;
              if (state.question && state.question.items[idx]) state.hinted.add(idx);
            });
            state.score = resp.score != null && Number.isFinite(Number(resp.score))
              ? Number(resp.score) : 0;
            state.finishScoreUnknown = !(resp.score != null && Number.isFinite(Number(resp.score)));
            state.finishTotalsUnknown = false;
            state.speedRun = null;
            state.roundXpCredited = clampXpCredited(rec.xpCredited); // tracker rides into the gate slot
            persistFinishPending('solo', rec.roundId, {});
            clearActiveRound(rec.roundId, uid);
            restoreFinishPendingGate();
            return;
          }
          applyServerView(resp, 'solo'); // re-stamps savedAt/expiresAt
          state.roundXpCredited = Math.max(clampXpCredited(state.roundXpCredited),
            clampXpCredited(rec.xpCredited)); // restore pre-refresh debit tracker
          persistActiveRound('solo', rec.roundId, resp.expiresAt);
          toast(L('رجعنا جولتك من وين وقفت', 'Resumed your round where you left off'));
        }).catch((e) => {
          if (e && e.code === 'round_not_found') {
            // Dead round will never record: debit its credited XP
            // (persisted tracker) instead of leaving it farmed.
            // Claim first: another tab may have debited this same
            // dead round already (or discarded/recorded it while
            // the view fetch was in flight).
            const retDead = getRetention();
            // Shared cumulative total, not just the persisted copy:
            // another tab may have credited distinct XP in this
            // round that the active record's max-merge never summed.
            const deadAmount = Math.max(clampXpCredited(rec.xpCredited),
              sharedXpCreditedTotal('round', rec.roundId, uid));
            if (retDead && retDead.debitXp && deadAmount
                && !isRoundDiscarded(rec.roundId, uid)
                && !isRoundRecordedFor(uid, rec.roundId)) {
              const due = claimRoundDebit('round', rec.roundId, uid,
                deadAmount);
              if (due) retDead.debitXp(due);
            }
            clearActiveRound(rec.roundId, uid);
          }
          // network: keep the record and retry on a timer (the
          // 'online' handler also force-retries past the cooldown)
          else if (gen0 === state.sessionGen && currentUid() === uid) scheduleRecoverRetry(16000);
        }).finally(() => {
          if (recoverActiveRound._inFlight === flight) recoverActiveRound._inFlight = false;
        });
      } else if (rec.mode === 'solo' && verifierOn() && !recoverActiveRound._inFlight) {
        scheduleRecoverRetry(16000); // cooldown deferral still retries
      } else if (rec.mode === 'speed' && Number(rec.expiresAt) > 0) {
        // Convert to the finish gate AT expiry, not on some later
        // unrelated repaint — tapping Golden after the worker's
        // one-active claim lapses must not mint a replacement run.
        scheduleRecoverRetry(Math.max(250, Number(rec.expiresAt) + 2100 - correctedNow));
      }
      return;
    }
    state.mode = rec.mode;
    state.verifierRoundId = rec.roundId;
    state.roundOwnerUid = uid;
    if (rec.category) state.category = rec.category;
    if (rec.mode === 'speed') state.speedExpiresAt = Number(rec.expiresAt) || 0;
    // No server view on the expired path: mark score/totals
    // unknown and drop stale live-round state, or the previous
    // round's score/question/run totals persist as this gate's.
    state.score = 0;
    state.finishScoreUnknown = true;
    state.finishTotalsUnknown = rec.mode === 'speed';
    state.question = null;
    state.found = new Set(); state.hinted = new Set(); state.wrongGuesses = new Set();
    if (rec.mode === 'speed') state.speedRun = null;
    state.roundXpCredited = clampXpCredited(rec.xpCredited); // tracker rides into the gate slot
    persistFinishPending(rec.mode, rec.roundId, { expiresAt: Number(rec.expiresAt) || 0 });
    clearActiveRound(rec.roundId, uid);
    restoreFinishPendingGate();
  }
  // Pending-record slot BEFORE the record attempt (app side): if the
  // tab dies while /api/result/record is in flight, the token is
  // already queued for the multiplayer retry loop. Same key/shape
  // multiplayer.js uses; its success/failure paths clear/re-queue it.
  function preQueuePendingRecord(mode, score, found, roundId, windowId, token) {
    const uid = currentUid();
    if (!uid || !roundId || !token) return;
    const key = `sullam_pending_record:${uid}:${roundId}`;
    try {
      let at = Date.now();
      const prev = JSON.parse(localStorage.getItem(key) || 'null');
      if (prev && Number(prev.at) > 0 && Date.now() - Number(prev.at) <= 7 * 86400000) at = Number(prev.at);
      localStorage.setItem(key, JSON.stringify({
        uid, mode, score, found, roundId, windowId: windowId || '', token, at,
      }));
    } catch (e) {}
  }
  function clearPendingRecordSlot(roundId, uid, mode) {
    const owner = uid || currentUid();
    if (!owner || !roundId) return;
    const mp = window.SullamMultiplayer;
    if (mp && mp.clearPendingRecord) mp.clearPendingRecord(owner, roundId, mode || '');
    try { localStorage.removeItem(`sullam_pending_record:${owner}:${roundId}`); } catch (e) {}
  }
  function finishRetryInFlight() {
    return Boolean(state.finishBusy || state.speedFinishBusy || speedFinishRetryPending);
  }
  // Token-guarded Golden auto-retry: reset/discard invalidates the
  // token, so a stale timer can neither clear a newer account's
  // retry-pending flag nor fire its finish.
  function scheduleSpeedFinishRetry(gen, roundId, waitMs, attempt, notExpiredWaits = 0) {
    const token = {};
    speedFinishRetryPending = token;
    syncDiscardBtn();
    setTimeout(() => {
      const wasCurrent = speedFinishRetryPending === token;
      if (wasCurrent) speedFinishRetryPending = false;
      syncDiscardBtn();
      if (wasCurrent && gen === state.sessionGen && state.verifierRoundId === roundId) finishServerSpeed(attempt, notExpiredWaits);
    }, waitMs);
  }
  function syncDiscardBtn() {
    const d = $('btn-end-discard');
    if (d) d.disabled = Boolean(discardBusy || finishRetryInFlight());
  }
  const FINISH_PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  function normalizeFinishMode(mode) {
    if (mode === 'solo' || mode === 'daily') return mode;
    if (mode === 'speed' || mode === 'golden') return 'speed';
    return '';
  }
  // Per-round slots (multi-tab): sullam_finish_pending:<uid>:<roundId>.
  // The old single slot sullam_finish_pending:<uid> let a second
  // tab/round overwrite the first gate, losing its recovery when
  // that tab closed. Legacy single slot migrates into its per-round
  // slot on read. A bounded discarded-round tombstone per uid makes
  // Discard final cross-tab: another tab's in-memory gate for a
  // discarded round can neither retry nor record it.
  const FINISH_DISCARDED_CAP = 100;
  function finishPendingSlotKey(uid, roundId) { return `sullam_finish_pending:${uid}:${roundId}`; }
  function readDiscardedRounds(uid) {
    if (!uid) return [];
    let list = [];
    try { list = JSON.parse(localStorage.getItem(`sullam_finish_discarded:${uid}`) || '[]'); } catch (e) {}
    if (!Array.isArray(list)) return [];
    const now = Date.now();
    return list
      .filter((d) => d && /^[A-Za-z0-9_-]{1,120}$/.test(String(d.roundId || ''))
        && Number(d.at) > 0 && now - Number(d.at) <= FINISH_PENDING_TTL_MS
        && Number(d.at) <= now + 5 * 60 * 1000)
      .map((d) => ({ roundId: String(d.roundId), at: Number(d.at) }))
      .slice(-FINISH_DISCARDED_CAP);
  }
  function isRoundDiscarded(roundId, uid) {
    if (!roundId) return false;
    return readDiscardedRounds(uid || currentUid()).some((d) => d.roundId === roundId);
  }
  function markRoundDiscarded(roundId, uid) {
    const owner = uid || currentUid();
    if (!owner || !roundId) return;
    const list = readDiscardedRounds(owner).filter((d) => d.roundId !== roundId);
    list.push({ roundId, at: Date.now() });
    try {
      localStorage.setItem(`sullam_finish_discarded:${owner}`,
        JSON.stringify(list.slice(-FINISH_DISCARDED_CAP)));
    } catch (e) {}
  }
  // Validate/normalize one stored record. Score/category/totals ride
  // along so a restored gate paints the real result (or — when an
  // older record never stored them) and a solo Next after a
  // successful retry stays in its category. Recorded suppression
  // only applies to the CURRENT uid (isRoundRecorded reads that
  // uid's list); a tombstoned round's slot is dead either way.
  function normalizeFinishPendingRecord(rec, uid, keyRoundId) {
    if (!rec || typeof rec !== 'object') return null;
    const mode = normalizeFinishMode(rec.mode);
    const roundId = String(rec.roundId || '');
    const savedAt = Number(rec.savedAt) || 0;
    const valid = rec.uid === uid && mode
      && /^[A-Za-z0-9_-]{1,120}$/.test(roundId)
      && (!keyRoundId || keyRoundId === roundId)
      && savedAt > 0 && Date.now() - savedAt <= FINISH_PENDING_TTL_MS
      && savedAt <= Date.now() + 5 * 60 * 1000
      && !isRoundDiscarded(roundId, uid)
      && !(uid === currentUid() && isRoundRecorded(roundId)); // already counted: gate is done
    if (!valid) return null;
    const numOrNull = (v, max) => (v != null && Number.isFinite(Number(v))
      ? Math.max(-max, Math.min(max, Math.round(Number(v)))) : null);
    const expiresAt = Number(rec.expiresAt);
    return {
      uid, roundId, mode, savedAt,
      score: numOrNull(rec.score, 100000),
      category: /^[A-Za-z0-9_-]{1,40}$/.test(String(rec.category || '')) ? String(rec.category) : '',
      questions: numOrNull(rec.questions, 10000),
      found: numOrNull(rec.found, 10000),
      total: numOrNull(rec.total, 10000),
      // Golden server expiry (server time): only plausible values
      // near the persist moment ride along, for the not-expired wait.
      expiresAt: (Number.isFinite(expiresAt) && expiresAt > 0
        && Math.abs(expiresAt - savedAt) <= 24 * 60 * 60 * 1000) ? expiresAt : null,
      // XP debit trackers + pre-Daily streak snapshot ride the
      // slot (per-uid) so Discard after a refresh/sign-out still
      // rolls back exactly what this gate credited.
      xpCredited: clampXpCredited(rec.xpCredited) || null,
      dailyXpAmount: clampXpCredited(rec.dailyXpAmount) || null,
      dailyXpWindowId: /^[A-Za-z0-9_-]{1,40}$/.test(String(rec.dailyXpWindowId || ''))
        ? String(rec.dailyXpWindowId) : '',
      streakBefore: numOrNull(rec.streakBefore, 3650),
      bestStreakBefore: numOrNull(rec.bestStreakBefore, 3650),
      freezesBefore: numOrNull(rec.freezesBefore, 3),
      lastDailyDateBefore: /^\d{4}-\d{2}-\d{2}$/.test(String(rec.lastDailyDateBefore || ''))
        ? String(rec.lastDailyDateBefore) : '',
      creditedDate: /^\d{4}-\d{2}-\d{2}$/.test(String(rec.creditedDate || ''))
        ? String(rec.creditedDate) : '',
    };
  }
  // An expired finish-pending slot (savedAt past the 7-day TTL)
  // names a result that can never record now — the worker keeps
  // finished rounds 7 days for token re-mint — so dropping the
  // slot must debit the XP it credited, exactly like Discard,
  // instead of leaving it farmed (finish-fail-then-wait harvest).
  // Only a slot that is expired and otherwise well-formed debits:
  // discarded/recorded slots already resolved (that tab debited,
  // or the XP legitimately kept), and an invalid/future savedAt
  // proves nothing about age. Claim-guarded per kind, so a second
  // tab expiring the same slot debits nothing twice. The Daily
  // streak is left alone: a week later a newer Daily may be built
  // on it, and the server streak sync is authoritative.
  function debitExpiredFinishPending(rec, uid, keyRoundId) {
    if (!rec || typeof rec !== 'object' || rec.uid !== uid) return;
    const mode = normalizeFinishMode(rec.mode);
    const roundId = String(rec.roundId || '');
    const savedAt = Number(rec.savedAt) || 0;
    if (!mode || !/^[A-Za-z0-9_-]{1,120}$/.test(roundId)
        || (keyRoundId && keyRoundId !== roundId)
        || savedAt <= 0 || Date.now() - savedAt <= FINISH_PENDING_TTL_MS
        || isRoundDiscarded(roundId, uid)
        || isRoundRecordedFor(uid, roundId)) return;
    const ret = getRetention();
    if (!ret) return;
    const debit = (kind, amount) => {
      const amt = clampXpCredited(amount);
      if (!amt) return;
      const due = claimRoundDebit(kind, roundId, uid, amt);
      if (!due) return;
      if (uid !== currentUid()) { if (ret.debitXpForUser) ret.debitXpForUser(uid, due); }
      else if (ret.debitXp) ret.debitXp(due);
    };
    debit('round', Math.max(clampXpCredited(rec.xpCredited),
      sharedXpCreditedTotal('round', roundId, uid)));
    if (mode === 'daily') {
      debit('daily', Math.max(clampXpCredited(rec.dailyXpAmount),
        sharedXpCreditedTotal('daily', roundId, uid)));
    }
  }
  function writeFinishPendingSlot(rec) {
    try {
      localStorage.setItem(finishPendingSlotKey(rec.uid, rec.roundId), JSON.stringify(rec));
      return true;
    } catch (e) { return false; }
  }
  // Migrate the legacy single slot into its per-round slot (merging
  // extras if both exist for the same round; an old tab may still
  // rewrite the legacy key, so this runs on every slot read).
  function migrateLegacyFinishPending(uid) {
    const legacyKey = `sullam_finish_pending:${uid}`;
    let raw = null;
    try { raw = localStorage.getItem(legacyKey); } catch (e) {}
    if (raw == null) return;
    let rec = null;
    try { rec = JSON.parse(raw); } catch (e) {}
    const legacy = normalizeFinishPendingRecord(rec, uid, '');
    if (!legacy) {
      debitExpiredFinishPending(rec, uid, ''); // expired legacy gate: debit like Discard
      try { localStorage.removeItem(legacyKey); } catch (e) {}
      return;
    }
    let existing = null;
    try {
      existing = normalizeFinishPendingRecord(
        JSON.parse(localStorage.getItem(finishPendingSlotKey(uid, legacy.roundId)) || 'null'),
        uid, legacy.roundId);
    } catch (e) {}
    let toWrite = legacy;
    if (existing) {
      const newer = existing.savedAt >= legacy.savedAt ? existing : legacy;
      const older = newer === existing ? legacy : existing;
      toWrite = { ...older, ...newer, savedAt: Math.min(existing.savedAt, legacy.savedAt) };
      ['score', 'category', 'questions', 'found', 'total', 'expiresAt',
       'xpCredited', 'dailyXpAmount', 'dailyXpWindowId', 'streakBefore',
       'bestStreakBefore', 'freezesBefore', 'lastDailyDateBefore', 'creditedDate'].forEach((k) => {
        if (toWrite[k] == null || toWrite[k] === '') toWrite[k] = older[k];
      });
    }
    // Drop the legacy key only once its slot is safely written; a
    // quota failure keeps it for the next read to retry migration.
    if (writeFinishPendingSlot(toWrite)) {
      try { localStorage.removeItem(legacyKey); } catch (e) {}
    }
  }
  // ALL pending slots for the uid, oldest savedAt first (the gate
  // surfaces in that order). Invalid/tombstoned/recorded slots are
  // dropped as encountered.
  function readFinishPendingSlots(uid) {
    if (!uid) return [];
    migrateLegacyFinishPending(uid);
    const prefix = `sullam_finish_pending:${uid}:`;
    const keys = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
    } catch (e) {}
    const slots = [];
    keys.forEach((key) => {
      const keyRoundId = key.slice(prefix.length);
      let rec = null;
      try { rec = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
      const norm = normalizeFinishPendingRecord(rec, uid, keyRoundId);
      if (!norm) {
        debitExpiredFinishPending(rec, uid, keyRoundId); // expired gate: debit like Discard
        try { localStorage.removeItem(key); } catch (e) {}
        return;
      }
      slots.push(norm);
    });
    slots.sort((a, b) => (a.savedAt - b.savedAt) || (a.roundId < b.roundId ? -1 : 1));
    return slots;
  }
  // Oldest pending slot, or the named round's slot when roundId given.
  function readPersistedFinishPending(uid, roundId) {
    const slots = readFinishPendingSlots(uid);
    if (roundId) return slots.find((s) => s.roundId === roundId) || null;
    return slots.length ? slots[0] : null;
  }
  // Snapshot of what the gate should paint, taken from live state
  // only when state still belongs to this round; a restored gate
  // (question gone) contributes score/category and, for Golden, the
  // seeded run totals, while found/total merge from the record.
  function finishPendingExtras(mode, roundId) {
    if (state.verifierRoundId !== roundId && state.finishedRoundId !== roundId) return {};
    const ex = {};
    if (!state.finishScoreUnknown && Number.isFinite(Number(state.score))) {
      ex.score = Math.round(Number(state.score));
    }
    if (state.category) ex.category = state.category;
    if (mode === 'speed') {
      if (state.speedRun && !state.finishTotalsUnknown) {
        ex.questions = (Number(state.speedRun.questionsDone) || 0) + 1;
        ex.found = (Number(state.speedRun.correctItems) || 0) + state.found.size;
      }
      // Server expiry rides along so a restored/Home gate (speedEndAt
      // zeroed by stopSpeedTimer) can still derive the
      // round_not_expired wait instead of spinning at 500ms.
      if (Number(state.speedExpiresAt) > 0) ex.expiresAt = Number(state.speedExpiresAt);
      else if (state.speedEndAt > 0) ex.expiresAt = state.speedEndAt + (Number(state.serverClockOffset) || 0);
    } else if (state.question) {
      ex.found = state.found.size;
      ex.total = state.question.items.length;
    }
    if (clampXpCredited(state.roundXpCredited)) {
      ex.xpCredited = clampXpCredited(state.roundXpCredited);
    }
    const dailyXp = state.dailyCompletionXpCredited;
    if (mode === 'daily' && dailyXp && dailyXp.amount > 0
        && ((dailyXp.roundId && dailyXp.roundId === roundId)
          || (dailyXp.windowId && state.dailyWindowId && dailyXp.windowId === state.dailyWindowId))) {
      ex.dailyXpAmount = clampXpCredited(dailyXp.amount);
      if (dailyXp.windowId) ex.dailyXpWindowId = dailyXp.windowId;
    }
    const snap = state.dailyStreakSnapshot;
    if (mode === 'daily' && snap
        && ((snap.roundId && snap.roundId === roundId)
          || (snap.windowId && state.dailyWindowId && snap.windowId === state.dailyWindowId))) {
      ex.streakBefore = snap.streak;
      ex.bestStreakBefore = snap.bestStreak;
      ex.freezesBefore = snap.freezes;
      ex.lastDailyDateBefore = snap.lastDailyDate || '';
      ex.creditedDate = snap.creditedDate || '';
    }
    return ex;
  }
  // Persist ONE round's slot; other rounds'/tabs' slots are never
  // touched. Returns true when the slot exists afterwards. A
  // discarded (tombstoned) or already-recorded round never gets a
  // slot back — cross-tab Discard/record is final.
  function persistFinishPending(mode, roundId, opts = {}) {
    const uid = opts.uid || currentUid(); // opts.uid: sign-out reset after auth already null
    const m = normalizeFinishMode(mode);
    if (!uid || !m || !roundId || isRoundRecorded(roundId) || isRoundDiscarded(roundId, uid)) return false;
    const same = readPersistedFinishPending(uid, roundId);
    const savedAt = same ? same.savedAt : Date.now();
    const ex = finishPendingExtras(m, roundId);
    if (Number(opts.expiresAt) > 0) ex.expiresAt = Number(opts.expiresAt);
    const pick = (key) => (ex[key] != null && ex[key] !== '' ? ex[key] : (same ? same[key] : null));
    const rec = { uid, roundId, mode: m, savedAt };
    ['score', 'category', 'questions', 'found', 'total', 'expiresAt',
     'dailyXpWindowId', 'streakBefore', 'bestStreakBefore', 'freezesBefore',
     'lastDailyDateBefore', 'creditedDate'].forEach((key) => {
      const v = pick(key);
      if (v != null && v !== '') rec[key] = v;
    });
    // XP trackers only grow within a gate: max-merge so a tab with
    // a zeroed in-memory tracker cannot clobber the stored total.
    const xpCredited = Math.max(clampXpCredited(ex.xpCredited),
      same ? clampXpCredited(same.xpCredited) : 0);
    if (xpCredited) rec.xpCredited = xpCredited;
    const dailyXpAmount = Math.max(clampXpCredited(ex.dailyXpAmount),
      same ? clampXpCredited(same.dailyXpAmount) : 0);
    if (dailyXpAmount) rec.dailyXpAmount = dailyXpAmount;
    state.roundOwnerUid = uid;
    const wrote = writeFinishPendingSlot(rec);
    if (wrote && (state.verifierRoundId === roundId || state.finishedRoundId === roundId)) {
      state.finishPendingSlotRoundId = roundId;
    }
    return wrote;
  }
  function persistCurrentFinishPending(uidOverride) {
    // Returns true when a gate slot was persisted (reset uses it
    // to decide whether trackers ride the slot or debit now).
    // Mid-finish counts too: sign-out/reset during the first finish
    // attempt or a Golden auto-retry wait must persist the gate,
    // not only after the failure flag is set. Other slots for this
    // uid are already persisted per-round and stay untouched; a
    // gate resolved cross-tab (discarded/recorded/slot cleared) is
    // never resurrected here.
    if (!state.finishFailed && !state.speedFinishFailed && !finishRetryInFlight()) return false;
    const roundId = state.verifierRoundId || state.finishedRoundId || '';
    if (!roundId || finishGateStaleReason(roundId, uidOverride || undefined)) return false;
    return persistFinishPending(
      (state.speedFinishFailed || state.speedFinishBusy || speedFinishRetryPending)
        ? 'speed' : (state.finishFailedMode || state.mode),
      roundId, uidOverride ? { uid: uidOverride } : {});
  }
  function clearPersistedFinishPending(roundId, uid) {
    const owner = uid || currentUid();
    if (!owner || !roundId) return; // match-only: never drop another round's gate
    try { localStorage.removeItem(finishPendingSlotKey(owner, roundId)); } catch (e) {}
    // An old tab may have rewritten the legacy single slot for this
    // round after migration; drop it too, match-only.
    try {
      const rec = JSON.parse(localStorage.getItem(`sullam_finish_pending:${owner}`) || 'null');
      if (rec && rec.roundId === roundId) localStorage.removeItem(`sullam_finish_pending:${owner}`);
    } catch (e) {}
    if (state.finishPendingSlotRoundId === roundId) state.finishPendingSlotRoundId = '';
  }
  // Why this tab's gate/finish for roundId is already resolved in
  // another tab: 'discarded' (tombstone), 'recorded' (shared
  // recorded list), or 'cleared' (slot this tab knew existed is
  // gone — discarded/dead/recorded elsewhere, tombstone write may
  // have failed). Mere slot absence proves nothing when this tab
  // never persisted one (quota), so 'cleared' needs the known-slot
  // flag. Null = still ours to retry/record.
  function finishGateStaleReason(roundId, uid) {
    if (!roundId) return null;
    const owner = uid || currentUid();
    if (owner && isRoundDiscarded(roundId, owner)) return 'discarded';
    if (owner && owner === currentUid() && isRoundRecorded(roundId)) return 'recorded';
    if (owner && state.finishPendingSlotRoundId === roundId
        && !readPersistedFinishPending(owner, roundId)) return 'cleared';
    return null;
  }
  // Finish-path abort reason: discarded/cleared abort before any
  // recording, but 'recorded' must NOT abort a finish — the
  // alreadyRecorded paint and Daily needsRecord board recovery
  // deliberately re-finish a recorded round (no double record:
  // alreadyRecorded suppresses recordAndMark, submit is idempotent
  // per window). Recorded only drops a stale GATE (restore/blocked/
  // discard-confirm), never a live finish attempt.
  function finishAbortReason(roundId, uid) {
    const stale = finishGateStaleReason(roundId, uid);
    return stale === 'discarded' || stale === 'cleared' ? stale : null;
  }
  // Drop this tab's in-memory gate for a round resolved cross-tab,
  // then surface the next pending gate (oldest first) or land Home.
  // Returns true when a next gate is now showing.
  function dropStaleFinishGate(reason) {
    state.sessionGen += 1; // late retry/hint/guess for the dead gate must not resurrect it
    speedFinishRetryPending = false;
    state.finishFailed = false; state.finishFailedMode = ''; state.speedFinishFailed = false;
    state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
    // Resolved cross-tab: that tab debited (Discard) or recorded
    // (retry) — zero this tab's trackers so nothing debits twice.
    state.roundXpCredited = 0;
    state.dailyCompletionXpCredited = null;
    state.dailyStreakSnapshot = null;
    state.verifierRoundId = ''; state.finishedRoundId = ''; state.resultToken = '';
    state.finishPendingSlotRoundId = '';
    state.active = false; state.speedRun = null; state.speedExpiresAt = 0;
    stopSpeedTimer();
    setFinishFailedUI(false); // hides Discard/retry, re-enables Next (slot already gone)
    const modal = $('modal-end'); if (modal) modal.classList.add('hidden');
    syncDiscardBtn();
    toast(reason === 'recorded'
      ? L('نتيجتك انحسبت خلاص — ما انلغت', 'Your result already counted — it was not discarded')
      : reason === 'discarded'
        ? L('هاي النتيجة انلغت من تبويب ثاني — ما انحسبت', 'This result was discarded in another tab — it was not counted')
        : L('هاي النتيجة ما عادت بانتظار الحفظ', 'This result is no longer waiting to be saved'));
    if (restoreFinishPendingGate({ toast: false })) return true;
    showScreen('screen-home'); // updateDailyCard re-checks for a next gate
    return Boolean(state.finishFailed || state.speedFinishFailed);
  }
  // After a success/dead paint cleared one slot, other slots may
  // remain: say so now; the next gate itself surfaces on Home/Next/
  // any start attempt (finishGateBlocked), oldest first, without
  // clobbering the result just painted.
  function notifyOtherFinishPending() {
    const uid = currentUid();
    if (!uid) return;
    const slots = readFinishPendingSlots(uid);
    if (!slots.length) return;
    toast(slots.length === 1
      ? L('وعندك نتيجة ثانية ما انحسبت بعد — راح تظهر لك حتى تعيد حفظها أو تتجاهلها', 'You also have another result that is not counted yet — it will appear so you can retry or discard it')
      : L(`وعندك ${slots.length} نتائج ثانية ما انحسبت بعد — راح تظهر لك وحدة ورة الثانية حتى تعيد حفظها أو تتجاهلها`, `You also have ${slots.length} other results that are not counted yet — they will appear one by one so you can retry or discard them`));
  }
  // Restore the retry/discard gate for a persisted pending finish.
  // Same-uid only (readPersistedFinishPending enforces it); defers
  // painting while a live round/start owns the screen — the gate
  // check in finishGateBlocked still blocks new rounds meanwhile.
  function restoreFinishPendingGate(opts = {}) {
    if (state.finishFailed || state.speedFinishFailed) {
      // In-memory gate resolved in another tab (discarded/recorded/
      // slot cleared): drop it and surface the next oldest gate
      // instead of keeping a dead retry/discard on screen.
      const gateRoundId = state.verifierRoundId || state.finishedRoundId || '';
      const stale = gateRoundId ? finishGateStaleReason(gateRoundId) : null;
      if (!stale) return true;
      if (resettingUserState || state.active || state.startBusy) return true; // defer drop until screen is free; starts stay blocked meanwhile
      return dropStaleFinishGate(stale);
    }
    if (resettingUserState || state.active || state.startBusy) return false;
    const uid = currentUid();
    const slots = uid ? readFinishPendingSlots(uid) : [];
    const pending = slots.length ? slots[0] : null; // oldest savedAt first
    if (!pending) return false;
    state.finishPendingSlotRoundId = pending.roundId;
    state.speedExpiresAt = pending.mode === 'speed' && pending.expiresAt ? pending.expiresAt : 0;
    state.speedEndAt = state.speedExpiresAt
      ? state.speedExpiresAt - (Number(state.serverClockOffset) || 0) : 0;
    state.mode = pending.mode;
    state.verifierRoundId = pending.roundId;
    state.finishedRoundId = ''; state.resultToken = '';
    state.roundOwnerUid = uid;
    // Restore debit trackers from the slot: Discard of this gate
    // rolls back the XP/streak it credited before the refresh.
    state.roundXpCredited = clampXpCredited(pending.xpCredited);
    state.dailyCompletionXpCredited = pending.dailyXpAmount
      ? { amount: clampXpCredited(pending.dailyXpAmount),
          windowId: pending.dailyXpWindowId || '', roundId: pending.roundId }
      : null;
    state.dailyStreakSnapshot = pending.creditedDate
      ? { streak: Math.max(0, pending.streakBefore || 0),
          bestStreak: Math.max(0, pending.bestStreakBefore || 0),
          freezes: Math.max(0, pending.freezesBefore || 0),
          lastDailyDate: pending.lastDailyDateBefore || null,
          creditedDate: pending.creditedDate,
          windowId: pending.dailyXpWindowId || '', roundId: pending.roundId }
      : null;
    if (pending.mode === 'daily' && pending.dailyXpWindowId) {
      state.dailyWindowId = pending.dailyXpWindowId;
      state.dailyDate = pending.dailyXpWindowId.slice(0, 10);
    }
    state.active = false;
    // Clear stale live-round state (multi-tab restore painted the
    // other tab's question/found/score over this gate) and seed the
    // gate from the persisted record: real score/totals/category,
    // or an explicit unknown that paints — instead of a fake 0.
    state.question = null;
    state.found = new Set(); state.hinted = new Set(); state.wrongGuesses = new Set();
    state.attempts = 5; state.combo = 0; state.hintsUsed = 0;
    if (!(pending.mode === 'daily' && pending.dailyXpWindowId)) {
      state.dailyWindowId = ''; state.dailyDate = '';
    }
    state.dailyQuestionId = ''; state.dailyClaimId = '';
    state.score = pending.score != null ? pending.score : 0;
    state.finishScoreUnknown = pending.score == null;
    state.finishTotalsUnknown = pending.mode === 'speed'
      && (pending.questions == null || pending.found == null);
    if (pending.category) state.category = pending.category;
    else if (pending.mode === 'solo') state.category = 'gen';
    if (pending.mode === 'speed') {
      state.speedFinishFailed = true;
      state.finishFailed = false; state.finishFailedMode = '';
      // Seed so a re-fail recomputes the SAME totals (finishSpeedRun
      // adds the now-empty found set once): questions-1 done +
      // correctItems = persisted found.
      state.speedRun = {
        usedIds: new Set(),
        questionsDone: pending.questions != null ? Math.max(0, pending.questions - 1) : 0,
        correctItems: pending.found != null ? pending.found : 0,
        level: 0,
      };
      const next = $('btn-end-next');
      if (next) { next.disabled = false; next.textContent = 'إعادة حفظ النتيجة'; }
      const retry = $('btn-end-retry'); if (retry) retry.classList.add('hidden');
      const discard = $('btn-end-discard'); if (discard) discard.classList.remove('hidden');
      hidePlayControls(true);
    } else {
      setFinishFailedUI(true); // sets finishFailedMode from state.mode
    }
    setEndKicker({ ar: 'تعذر إنهاء الجولة', en: 'Could not finish the round' });
    setEndTitle({ ar: 'النتيجة ما انحسبت بعد', en: 'Your result is not counted yet' });
    setEndNote(slots.length > 1
      ? { ar: `عندك ${slots.length} نتائج من جولات سابقة ما تأكد حفظها — هاي أقدم وحدة. أعد إنهاء الجولة حتى تنحسب، أو اضغط «تجاهل النتيجة»، وبعدها تظهر اللي بعدها.`,
        en: `You have ${slots.length} results from earlier rounds that were never confirmed — this is the oldest. Retry finishing it so it counts, or tap “Discard result”, and the next one will appear.` }
      : { ar: 'عندك نتيجة من جولة سابقة ما تأكد حفظها — أعد إنهاء الجولة حتى تنحسب، أو اضغط «تجاهل النتيجة».',
        en: 'You have a result from an earlier round that was never confirmed — retry finishing it so it counts, or tap “Discard result”.' });
    const score = $('end-score'); if (score) score.textContent = pending.score != null ? String(pending.score) : '—';
    const found = $('end-found');
    if (found) {
      found.textContent = pending.mode === 'speed'
        ? (pending.found != null ? String(pending.found) : '—')
        : (pending.found != null && pending.total ? `${pending.found}/${pending.total}`
          : (pending.found != null ? String(pending.found) : '—'));
    }
    window.__sullamResultReview = true;
    const modal = $('modal-end'); if (modal) modal.classList.remove('hidden');
    syncDiscardBtn();
    if (opts.toast !== false) {
      toast(L('عندك نتيجة ما انحسبت بعد — أعد إنهاء الجولة أو اضغط «تجاهل النتيجة»',
        'You have a result that is not counted yet — retry finishing the round or tap “Discard result”'));
    }
    return true;
  }
  // For multiplayer.js sign-out warning (solo/daily/Golden). An
  // in-flight finish / Golden auto-retry wait counts as pending:
  // signing out then must warn, not silently drop the result.
  window.__sullamFinishPending = () => {
    const uid = currentUid();
    const gateRoundId = state.verifierRoundId || state.finishedRoundId || '';
    const inMemory = Boolean(state.finishFailed || state.speedFinishFailed || finishRetryInFlight());
    // A gate/finish resolved cross-tab (discarded/recorded/cleared)
    // is not pending anymore; any OTHER slot for this uid still is.
    if (inMemory && !(gateRoundId && finishGateStaleReason(gateRoundId, uid))) return true;
    return Boolean(uid && readFinishPendingSlots(uid).length);
  };

  const saveSeen = (justMarkedId, removedIds) => {
    // Merge with the stored set first: another tab's marks must not
    // be erased by this tab's whole-object write. Explicit removals
    // (category cycle reset) are authoritative: the add-only merge
    // used to resurrect every just-deleted id from storage, so the
    // reset never persisted.
    try {
      const removed = removedIds ? new Set(removedIds) : null;
      // Stored order first (another tab's recency), then local-only
      // ids, with the just-marked id last — appending other-tab ids
      // after it pushed a just-played question out of the window.
      const stored = [...safeParseSet('sullam_seen')];
      const merged = stored.filter((id) => id !== justMarkedId && !(removed && removed.has(id)));
      state.seen.forEach((id) => {
        if (id !== justMarkedId && !(removed && removed.has(id)) && !merged.includes(id)) merged.push(id);
      });
      if (justMarkedId) merged.push(justMarkedId);
      // Trim memory to the same last-1000 written to storage:
      // evicted ids kept in memory were re-appended near the end
      // on the next save, displacing genuinely recent ids.
      state.seen = new Set(merged.slice(-1000));
      localStorage.setItem('sullam_seen', JSON.stringify([...state.seen]));
    } catch (e) {}
  };
  // v136: delete+add so a repeated question moves to the END of the seen
  // set; plain add kept its old position, so it fell out of the last-100
  // exclusion window early and repeated sooner.
  const markSeen = (id, keepOrder) => {
    if (!id) return;
    // keepOrder (resume/resync of the same round): record presence
    // without jumping an old question to most-recent and evicting
    // a genuinely recent id from the exclusion window.
    if (keepOrder && state.seen.has(id)) return;
    state.seen.delete(id); state.seen.add(id); saveSeen(id);
  };
  // v136: last-100 seen ids, newest first kept, capped so the start body
  // stays well under the worker limit (100 long ids alone exceeded the
  // old 2KB cap and 413'd solo start).
  const excludeIdsPayload = (mode) => {
    // Filter to the relevant pool before taking the last 100: the
    // global window let 100 Golden/other-category/other-language
    // questions push an unfinished category's history out of the
    // payload while it was still stored locally.
    let pool = [...state.seen];
    if (QUESTION_BANK.length && (mode === 'solo' || mode === 'speed')) {
      const lang = isEn() ? 'en' : 'ar';
      const byId = new Map(QUESTION_BANK.map((q) => [q.id, q]));
      pool = pool.filter((id) => {
        const q = byId.get(id);
        if (!q || (q.lang || 'ar') !== lang) return false;
        return mode === 'speed' || q.category === state.category;
      });
    }
    const ids = pool.slice(-100).map(String).filter((id) => id && id.length <= 80);
    const kept = [];
    let bytes = 2;
    for (let i = ids.length - 1; i >= 0; i--) {
      const cost = ids[i].length + 3; // quotes + comma
      if (bytes + cost > 6000) break;
      bytes += cost; kept.unshift(ids[i]);
    }
    return kept;
  };

  function getBaghdadDate() {
    // Derive from the Daily window so the server-clock correction
    // applies everywhere (a skewed device clock used to split
    // the suggest-rate/share date from the Daily date at midnight).
    return getDailyWindow().date;
  }

  function getDailyChallengeNumber(dateKey) {
    const epochMs = Date.parse('2026-12-24T00:00:00Z');
    // Share number follows the ROUND's date, not today: a Daily
    // finished after midnight still shares yesterday's number.
    // Round-trip check: an overflow date (2026-99-99) used to yield
    // a NaN share number.
    const raw = String(dateKey || '');
    const ms = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00Z`) : NaN;
    const day = Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === raw
      ? raw : getBaghdadDate();
    const todayMs = Date.parse(`${day}T00:00:00Z`);
    const diffDays = Math.floor((todayMs - epochMs) / 86400000);
    return Number.isFinite(diffDays) ? Math.max(1, diffDays + 1) : 1;
  }

  function getCleanShareUrl() {
    // Canonical production URL (round11): sharing from a preview /
    // workers.dev / old-domain copy must not send recipients there.
    return 'https://sullam.xyz/';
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
    // Server-clock corrected (rounds12-20): titles/start/guess
    // responses maintain serverClockOffset, so a skewed device
    // clock no longer paints/claims the wrong Daily window.
    const offset = Math.max(-2 * 86400000, Math.min(2 * 86400000,
      Number(state.serverClockOffset) || 0));
    const baghdad = new Date(Date.now() + offset + 3 * 3600 * 1000);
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
    const en = isEn();
    if (en) return h > 0 ? `${h}h ${m}m` : `${m}m`;
    return h > 0 ? `${h}س ${m}د` : `${m}د`;
  }

  function getDailyDone() {
    try {
      const r = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
      if (!r) return null;
      // A previous account's record must not paint before auth
      // resolves / after a switch (uid stamp written at finish).
      const uid = currentUid();
      if (r.uid && r.uid !== uid) return null; // incl. pre-auth paint
      const win = getDailyWindow();
      const matched = r.windowId ? (r.windowId === win.id ? r : null)
        // Legacy daily record: lock only the current day.
        : (r.date === win.date ? { ...r, windowId: win.id } : null);
      if (!matched) return null;
      // Sanitise the persisted record: a corrupted/tampered total
      // (e.g. 1e8) hung the done/share paint in a padding loop.
      const total = Math.max(0, Math.min(10, Math.round(Number(matched.total) || 0)));
      return {
        ...matched,
        total,
        found: Math.max(0, Math.min(total || 10, Math.round(Number(matched.found) || 0))),
        score: matched.score == null ? null
          : Math.max(0, Math.min(130, Math.round(Number(matched.score) || 0))),
        slots: (Array.isArray(matched.slots) ? matched.slots : [])
          .filter((x) => typeof x === 'string').slice(0, 10),
      };
    } catch (e) {
      return null;
    }
  }
  // Renewal countdown for an arbitrary (server-reported) window id:
  // window ends at Baghdad midnight = 21:00 UTC on its date.
  function dailyWindowMsUntilNext(windowId) {
    const date = String(windowId || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return getDailyWindow().msUntilNext;
    const endMs = Date.parse(`${date}T21:00:00Z`);
    const offset = Math.max(-2 * 86400000, Math.min(2 * 86400000,
      Number(state.serverClockOffset) || 0));
    return Math.max(0, endMs - (Date.now() + offset));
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

  const challengeLbInFlight = new Map(); // windowId -> promise (dedupe concurrent reads)
  async function fetchChallengeLeaderboard(windowId, force) {
    if (window.SullamMultiplayer && window.SullamMultiplayer.fetchChallengeLeaderboard) {
      if (!force && challengeLbInFlight.has(windowId)) return challengeLbInFlight.get(windowId);
      const pending = Promise.resolve(window.SullamMultiplayer.fetchChallengeLeaderboard(windowId, force))
        .finally(() => { challengeLbInFlight.delete(windowId); });
      challengeLbInFlight.set(windowId, pending);
      return pending;
    }
    return { ok: false, reason: 'offline', rows: [], myUid: '' };
  }

  function renderLbRowsHtml(res, highlightId) {
    if (!res.ok) {
      if (res.reason === 'offline') {
        return `<p class="text-xs text-center text-[var(--ink-muted)] py-3">${L('الربط الأونلاين غير مفعّل حالياً.', 'Online connection is not enabled right now.')}</p>`;
      }
      if (res.reason === 'rules') {
        return `<p class="text-xs text-center text-[var(--accent)] font-semibold py-3">${L('اللوحة غير متاحة حالياً.', 'The leaderboard is unavailable right now.')}</p>`;
      }
      return `<p class="text-xs text-center text-[var(--accent)] font-semibold py-3">${L('تعذر تحميل الترتيب حالياً — تأكد من الاتصال بالإنترنت.', 'Could not load the leaderboard — check your connection.')}</p>`;
    }
    if (!res.rows.length) {
      return `<p class="text-xs text-center text-[var(--ink-muted)] py-3">${L('لا توجد نتائج مسجّلة بهذه الفترة بعد — كن أول متصدر!', 'No results recorded for this period yet — be the first leader!')}</p>`;
    }
    // List semantics + a text equivalent per row (medal/streak/score
    // glyphs are aria-hidden; the visually-hidden summary is what
    // AT reads). Inline list reset: no visual change even if the
    // Tailwind preflight fails to load.
    return `<ol class="space-y-1.5 mt-2" style="list-style:none;margin:0;padding:0" aria-label="${L('الترتيب', 'Leaderboard')}">${res.rows.slice(0, 20).map((r, i) => { // bounded render
      const rankTxt = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
      const isMe = highlightId && r._key === highlightId;
      const streakBadge = r.streak > 0
        ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-[#FFF0D4] text-[#9A3412] border border-[#C2410C]/40 font-bold">🔥${r.streak}</span>`
        : '';
      const streakTxt = r.streak > 0
        ? L(`، سلسلة ${countPhrase(r.streak, ['يوم واحد', 'يومين', 'أيام', 'يوم'], 'day streak', 'day streak')}`,
            `, ${countPhrase(r.streak, ['يوم واحد', 'يومين', 'أيام', 'يوم'], 'day streak', 'day streak')}`)
        : '';
      const summary = L(
        `المركز ${i + 1}: ${escapeHtml(r.name)}${isMe ? ' (أنت)' : ''}، لقى ${escapeHtml(String(r.found))} من ${escapeHtml(String(r.total))}، ${pointsPhrase(r.score)}${streakTxt}`,
        `Rank ${i + 1}: ${escapeHtml(r.name)}${isMe ? ' (you)' : ''}, found ${escapeHtml(String(r.found))} of ${escapeHtml(String(r.total))}, ${pointsPhrase(r.score)}${streakTxt}`);
      return `
        <li class="lb-row ${isMe ? 'me' : ''} ${i === 0 ? 'top1' : ''}">
          <span class="i18n-skip" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">${summary}</span>
          <span class="lb-rank" aria-hidden="true">${rankTxt}</span>
          <bdi class="lb-name i18n-skip" dir="auto" aria-hidden="true">${escapeHtml(r.name)}</bdi>${isMe ? `<span class="text-[10px] text-[var(--accent-2)]" aria-hidden="true">${L('(أنت)', '(you)')}</span>` : ''}
          <div class="lb-meta" aria-hidden="true">
            ${streakBadge}
            <span class="text-[var(--ink-muted)]">${r.found}/${r.total}</span>
            <span class="lb-score">${r.score}</span>
          </div>
        </li>
      `;
    }).join('')}</ol>`;
  }

  // Submit the finished Daily result to the challenge board. Sets the local
  // submitted flag only after the server confirms (or an own entry exists).
  let challengeSubmitting = false;
  // v146 expired Daily token recovery, cross-midnight safe: re-finish
  // the STORED roundId directly (the worker re-mints a fresh token for
  // the same jti/window) instead of startServerRound('daily'), which
  // after midnight would start TODAY's challenge and lose yesterday's
  // result. Never gated on getDailyDone() (current window only — null
  // for yesterday's record). The pending-record slot is NOT cleared
  // before the attempt (multiplayer.js keeps/re-queues it); it is
  // cleared by the successful submit, or here only when recovery is
  // definitively impossible (round gone / no roundId for a past
  // window / already recorded+submitted). In-flight + 60s cooldown
  // per round stops twin bad_token signals (record + board submit)
  // double-finishing, while the 90s pending-retry timer can still
  // re-trigger recovery after a network failure.
  const dailyBadTokenRecovery = new Map(); // roundId|windowId -> {at, inFlight}
  async function recoverDailyBadToken(done, detail = {}) {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem('sullam_daily') || 'null'); } catch (e) {}
    const storedMatches = stored
      && (!detail.roundId || stored.roundId === detail.roundId)
      && (!detail.windowId || stored.windowId === detail.windowId);
    const base = done || (storedMatches ? stored : null) || {};
    const roundId = detail.roundId || base.roundId || '';
    const windowId = detail.windowId || base.windowId || '';
    const mp = window.SullamMultiplayer;
    const uid0 = mp && mp.getUid ? mp.getUid() : '';
    const clearPending = () => {
      if (uid0 && mp && mp.clearPendingRecord) mp.clearPendingRecord(uid0, roundId, 'daily');
    };
    if (base.recorded && base.submittedLb) { clearPending(); return true; }
    if (roundId && uid0 && isRoundDiscarded(roundId, uid0)) { clearPending(); clearPersistedFinishPending(roundId, uid0); return false; } // Discard is final
    if (!verifierOn()) return false;
    const key = roundId || windowId || getDailyWindow().id;
    const prev = dailyBadTokenRecovery.get(key);
    if (prev && (prev.inFlight || Date.now() - prev.at < 60000)) return false;
    const entry = { at: Date.now(), inFlight: true };
    dailyBadTokenRecovery.set(key, entry);
    try {
      if (!roundId) {
        // Legacy record with no stored roundId: only a same-window
        // server resume can recover it; a past window is gone for
        // good, so drop its pending slot instead of retrying forever.
        if (windowId && windowId !== getDailyWindow().id) { clearPending(); return false; }
        toast(L('انتهت صلاحية تأكيد النتيجة — نعيد تأكيدها من الخادم', 'Your result confirmation expired — re-confirming it with the server'));
        await startServerRound('daily');
        return true;
      }
      toast(L('انتهت صلاحية تأكيد النتيجة — نعيد تأكيدها من الخادم', 'Your result confirmation expired — re-confirming it with the server'));
      const gen = state.sessionGen;
      // reveal=false: background recovery must not paint/reveal
      // answers; the token re-mint is independent of reveal.
      const resp = await window.SullamVerifier.finish(roundId, false);
      if (gen !== state.sessionGen || (uid0 && mp && mp.getUid && mp.getUid() !== uid0)) return false;
      if (!resp || !resp.resultToken) return false;
      const result = resp.result || {};
      const recoveredWindowId = result.dailyWindowId || windowId;
      const numOr = (...vals) => {
        for (const v of vals) if (v != null && Number.isFinite(Number(v))) return Number(v);
        return null;
      };
      const recovered = {
        ...base,
        uid: uid0 || base.uid || '',
        windowId: recoveredWindowId,
        date: (recoveredWindowId || '').slice(0, 10) || base.date || '',
        roundId,
        resultToken: resp.resultToken,
        score: numOr(resp.score, result.score, base.score, detail.score),
        found: numOr(resp.found, result.found, base.found, detail.found),
        total: base.total || result.total || 10,
        slots: Array.isArray(base.slots) ? base.slots : [],
      };
      if (uid0 && isRoundDiscarded(roundId, uid0)) { clearPending(); clearPersistedFinishPending(roundId, uid0); return false; } // discarded while re-finishing
      const updated = await submitChallengeScore(recovered);
      if (!updated) return false; // pending slot kept for the retry timer
      markRoundRecorded(roundId);
      clearPersistedFinishPending(roundId, uid0); // a matching gate slot is done too
      updateDailyCard(); // stale in-memory gate drops; next gate surfaces
      // Repaint the board only when the recovered window is the one
      // on screen; yesterday's recovery must not paint over today.
      const host = $('daily-leaderboard-card');
      if (recoveredWindowId === getDailyWindow().id && host && host.innerHTML) {
        renderDailyLeaderboardCard(updated);
      }
      return true;
    } catch (e) {
      // Round storage expired (window end + 2h): recovery can never
      // succeed, so the pending slot is dropped AFTER the attempt.
      // Network/timeout failures keep it for the pending-retry timer.
      if (e && e.code === 'round_not_found') clearPending();
      return false;
    } finally {
      entry.inFlight = false;
    }
  }
  async function submitChallengeScore(done) {
    if (challengeSubmitting || !done) return null;
    if (!window.SullamMultiplayer || !window.SullamMultiplayer.submitChallengeResult) return null;
    // Uid guard (v118): an account switch mid-submit must not write the
    // old account's result into the new account's local done/dailyLock.
    const uid0 = window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '';
    // Cross-tab Discard is final for Daily recording too.
    if (done.roundId && uid0 && isRoundDiscarded(done.roundId, uid0)) return null;
    challengeSubmitting = true;
    // Queue the pending-record slot BEFORE the attempt (tab death
    // mid-submit must not lose the Daily token).
    if (done.roundId && done.resultToken) {
      preQueuePendingRecord('daily', done.score, done.found, done.roundId, done.windowId || '', done.resultToken);
    }
    try {
      // v137: streak is computed server-side; nothing streak-shaped
      // is sent from the client anymore.
      const res = await window.SullamMultiplayer.submitChallengeResult({ ...done });
      if (!uid0 || !window.SullamMultiplayer.getUid || window.SullamMultiplayer.getUid() !== uid0) return null;
      if (res && res.reason === 'bad_token') { recoverDailyBadToken(done).catch(() => {}); return null; } // v146 direct re-finish; pending kept until it lands
      if (res && res.ok) {
        let current = null;
        try { current = JSON.parse(localStorage.getItem('sullam_daily') || 'null'); } catch (e) {}
        const sameWindow = current && current.windowId === done.windowId ? current : {};
        const updated = { ...done, ...sameWindow, submittedLb: true, recorded: true, lbBoard: 'challenge', lbEntryId: res.uid, lbName: res.name,
          resultToken: done.resultToken || sameWindow.resultToken || '' }; // v146 the just-recorded (possibly re-minted) token wins over a stored dead one
        // v146 cross-midnight: a recovered YESTERDAY submit must not
        // overwrite TODAY's local done record (window ids sort
        // chronologically). saveDailyLock has the same newer guard.
        if (!current || !current.windowId || String(current.windowId) <= String(done.windowId || '')) {
          try { localStorage.setItem('sullam_daily', JSON.stringify(updated)); } catch (e) {}
        }
        // Carry submittedLb into dailyLock for cross-device needsRecord (v112).
        if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(updated);
        return updated;
      }
      return null;
    } finally {
      challengeSubmitting = false;
    }
  }

  let dailyLbSeq = 0; // v139 render sequence: stale loads never paint
  let lastDailyLbDone = null; // v146 language-toggle repaint (rerenderDynamic)
  async function renderDailyLeaderboardCard(done) {
    const host = $('daily-leaderboard-card');
    if (!host) return;
    lastDailyLbDone = done || lastDailyLbDone;
    const seq = ++dailyLbSeq;
    const windowId = (done && done.windowId) || getDailyWindow().id;
    // This board's own done record wins when it is for this window;
    // the local record is only a fallback when ITS window matches.
    // (getDailyDone() is current-window only: after midnight it
    // returns TODAY's record, which must never be submitted to /
    // highlighted on yesterday's board, or vice versa.)
    const doneForWindow = () => {
      if (done && done.windowId === windowId) return done;
      const cur = getDailyDone();
      return cur && cur.windowId === windowId ? cur : null;
    };
    // Only a submission to the new uid-keyed board counts; a legacy
    // free-text submission must not claim registration here.
    const submitted = Boolean(done && done.submittedLb && done.lbBoard === 'challenge');
    const isGuest = !window.SullamMultiplayer || window.SullamMultiplayer.isGuest();

    let submitBlock = '';
    if (done && submitted) {
      submitBlock = `
        <div class="text-xs font-bold text-[var(--sage)] bg-[var(--sage)]/10 border border-dashed border-[var(--sage)] rounded-lg px-3 py-2 mb-2.5 text-center">
          ${L('✓ نتيجتك مسجّلة بهذه الفترة باسم', '✓ Your result is recorded for this period as')} «<bdi class="i18n-skip" dir="auto">${escapeHtml(done.lbName || L('لاعب', 'Player'))}</bdi>»
        </div>
      `;
    } else if (done && done.unknown) {
      submitBlock = `<p class="text-[11px] font-bold mb-2 text-center text-[var(--ink-muted)]">${L('نتيجتك مو محفوظة على هذا الجهاز، فما نگدر نرسلها للوحة من هنا.', 'Your result is not saved on this device, so we cannot submit it to the leaderboard from here.')}</p>`;
    } else if (done && isGuest) {
      submitBlock = `<p class="text-[11px] font-bold mb-2 text-center text-[var(--ink-muted)]">${L('لوحة تحدي اليوم للمسجلين فقط.', 'The Daily Challenge leaderboard is for registered players only.')}</p>`;
    } else if (done) {
      submitBlock = `
        <button id="lb-submit-btn" type="button" class="sketch-btn btn-blue w-full px-3.5 py-2 text-xs mb-2">${L('أرسل نتيجتي للوحة تحدي اليوم', 'Submit my result to the Daily leaderboard')}</button>
        <p id="lb-submit-msg" role="status" aria-live="polite" class="hidden text-[11px] font-bold mb-2 text-center"></p>
      `;
    }

    host.innerHTML = `
      <div class="flex items-center justify-between gap-2 mb-2">
        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
          <span class="font-hand text-xl font-bold leading-none">${L('🏆 متصدرو تحدي اليوم — أعلى 20', '🏆 Daily Challenge leaders — Top 20')}</span>
          <span class="text-[10px] font-mono text-[var(--ink-muted)] break-all">${escapeHtml(String(windowId).slice(0, 10))}</span>
        </div>
        <button id="btn-lb-refresh" type="button" class="sketch-btn btn-paper px-2.5 py-1 text-[11px] shrink-0">${L('تحديث', 'Refresh')}</button>
      </div>
      ${submitBlock}
      <div id="lb-rows-wrap" aria-live="polite" aria-busy="true"><p class="text-xs text-center text-[var(--ink-muted)] py-3">${L('جارٍ تحميل الترتيب...', 'Loading leaderboard...')}</p></div>
    `;

    const loadRows = async (force) => {
      const wrap = $('lb-rows-wrap');
      if (!wrap) return;
      const loadSeq = ++dailyLbSeq;
      wrap.setAttribute('aria-busy', 'true');
      wrap.innerHTML = `<p class="text-xs text-center text-[var(--ink-muted)] py-3">${L('جارٍ تحميل الترتيب...', 'Loading leaderboard...')}</p>`;
      const res = await fetchChallengeLeaderboard(windowId, force);
      if (loadSeq !== dailyLbSeq) return; // superseded by a newer render/refresh
      const latestDone = doneForWindow();
      const highlight = (latestDone && latestDone.lbBoard === 'challenge' && latestDone.lbEntryId)
        || res.myUid || '';
      if ($('lb-rows-wrap') === wrap) {
        wrap.innerHTML = renderLbRowsHtml(res, highlight);
        wrap.setAttribute('aria-busy', 'false');
      }
    };

    const refBtn = $('btn-lb-refresh');
    if (refBtn) refBtn.addEventListener('click', () => { loadRows(true); });

    const submitBtn = $('lb-submit-btn');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        const msg = $('lb-submit-msg');
        submitBtn.disabled = true;
        submitBtn.textContent = L('جارٍ الإرسال...', 'Submitting...');
        const currentDone = doneForWindow();
        const submitWindow = windowId;
        const updated = currentDone ? await submitChallengeScore(currentDone) : null;
        if (!submitBtn.isConnected || submitWindow !== getDailyWindow().id) {
          if (updated) toast(L('تم تسجيل نتيجتك في لوحة تحدي اليوم! 🏆', 'Your result is on the Daily Challenge leaderboard! 🏆'));
          return;
        }
        if (updated) {
          Sound.correct(1);
          toast(L('تم تسجيل نتيجتك في لوحة تحدي اليوم! 🏆', 'Your result is on the Daily Challenge leaderboard! 🏆'));
          renderDailyLeaderboardCard(updated);
        } else {
          if (msg) {
            msg.textContent = L('تعذر تسجيل النتيجة حالياً — تأكد من الاتصال وحاول مرة ثانية.', 'Could not record your result right now — check your connection and try again.');
            msg.className = 'text-[11px] font-bold mb-2 text-center text-[var(--accent)]';
          }
          submitBtn.disabled = false;
          submitBtn.textContent = L('أرسل نتيجتي للوحة تحدي اليوم', 'Submit my result to the Daily leaderboard');
        }
      });
    }

    await loadRows();
  }

  let lbModalSeq = 0;
  async function openLeaderboardModal(force) {
    const modal = $('modal-leaderboard');
    const body = $('modal-lb-body');
    const dateEl = $('modal-lb-date');
    if (!modal || !body) return;
    const seq = ++lbModalSeq;
    const windowId = getDailyWindow().id;
    if (dateEl) dateEl.textContent = windowId.slice(0, 10);
    body.innerHTML = `<p class="text-xs text-center text-[var(--ink-muted)] py-5">${L('جارٍ تحميل ترتيب تحدي اليوم...', 'Loading the Daily Challenge leaderboard...')}</p>`;
    modal.classList.remove('hidden');
    const done = getDailyDone();
    const res = await fetchChallengeLeaderboard(windowId, Boolean(force));
    if (seq !== lbModalSeq) return; // v139 stale modal load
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
  // Round11: Golden best is uid-scoped (accounts on one device must
  // not inherit each other's best) and hydrated from stats.bestGolden.
  const speedBestKey = () => `${SPEED_BEST_KEY}:${currentUid() || 'local'}`;
  function getSpeedBest() {
    try {
      // Legacy unscoped best is DROPPED, never adopted
      // (rounds12-20): adopting it handed the previous account's
      // best to whoever signed in first on this device. The real
      // best rehydrates from stats.bestGolden per uid.
      try { localStorage.removeItem(SPEED_BEST_KEY); } catch (e) {}
      const raw = localStorage.getItem(speedBestKey());
      const r = JSON.parse(raw || 'null');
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
    entry = { ...entry, score: Math.max(0, Math.min(600, Math.round(Number(entry.score) || 0))) };
    const prev = getSpeedBest();
    const isBetter = !prev
      || entry.score > prev.score
      || (entry.score === prev.score && entry.timeLeft > (prev.timeLeft || 0));
    if (isBetter) {
      try { localStorage.setItem(speedBestKey(), JSON.stringify(entry)); } catch (e) {}
      return { best: entry, isNewBest: true };
    }
    return { best: prev, isNewBest: false };
  }

  function hydrateSpeedBest(uid0, score) {
    if (!uid0 || uid0 !== currentUid()) return;
    const best = Math.max(0, Math.min(600, Math.round(Number(score) || 0)));
    if (!best) return;
    const prev = getSpeedBest();
    if (!prev || best > prev.score) {
      try {
        localStorage.setItem(speedBestKey(), JSON.stringify({
          score: best, found: prev ? prev.found : 0, total: prev ? prev.total : 0,
          timeLeft: prev ? prev.timeLeft : 0, won: prev ? prev.won : false, updatedAt: Date.now(),
        }));
      } catch (e) {}
    }
    updateHomeSpeedBadge();
  }
  function updateHomeSpeedBadge() {
    const el = $('home-speed-best');
    if (!el) return;
    const best = getSpeedBest();
    el.textContent = best ? `أعلى: ${best.score}` : '60 ثانية';
  }

  let speedWarnedAt = 0; // last SR time-warning second announced
  let speedAriaSecs = -1; // last progressbar value written (1/s, not 5/s)
  function stopSpeedTimer() {
    if (state.speedTimer) {
      clearInterval(state.speedTimer);
      state.speedTimer = null;
    }
    state.speedEndAt = 0;
    const wrap = $('speed-timer-wrap');
    if (wrap) wrap.classList.remove('urgent'); // pulse must stop with the clock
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
    txt.textContent = isEn() ? `${secs}s` : `${secs} ث`;
    txt.setAttribute('aria-hidden', 'true'); // progressbar valuetext already says it
    fill.style.width = `${(clamped / totalMs) * 100}%`;
    wrap.classList.toggle('urgent', secs <= 10 && clamped > 0);
    // Screen-reader time warnings (visual updates stay at 200ms).
    if ((secs === 30 || secs === 10) && speedWarnedAt !== secs && clamped > 0) {
      speedWarnedAt = secs;
      announceSr(isEn() ? `${secondsPhrase(secs)} left` : `باقي ${secondsPhrase(secs)}`);
    }
    const track = fill.parentElement;
    if (track && secs !== speedAriaSecs) {
      speedAriaSecs = secs;
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-label', L('الوقت المتبقي', 'Time left'));
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', String(state.speedDuration || 60));
      track.setAttribute('aria-valuenow', String(secs));
      track.setAttribute('aria-valuetext', isEn() ? `${secondsPhrase(secs)} left` : `باقي ${secondsPhrase(secs)}`);
    }
  }

  function startSpeedTimer() {
    stopSpeedTimer();
    speedWarnedAt = 0; speedAriaSecs = -1;
    state.speedDuration = SPEED_DURATION_SECS;
    state.speedTimeLeft = SPEED_DURATION_SECS;
    state.speedEndAt = Date.now() + SPEED_DURATION_SECS * 1000;
    // Suppress the width transition for the reset render: the bar
    // visibly refilled upward from the previous run's low value.
    const fill = $('speed-bar-fill');
    if (fill) { fill.style.transition = 'none'; renderSpeedTimer(SPEED_DURATION_SECS * 1000); void fill.offsetWidth; fill.style.transition = ''; }
    else renderSpeedTimer(SPEED_DURATION_SECS * 1000);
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
    if (typeof q.difficulty === 'number' && Number.isFinite(q.difficulty)) {
      return Math.max(1, Math.min(4, q.difficulty)); // numeric wins
    }
    const label = { easy: 1, medium: 2, hard: 3 }[q.difficultyLabel];
    if (label) return label;
    const items = q.items || [];
    if (!items.length) return 2;
    const avgAliases = items.reduce((sum, it) => sum + ((it.aliases || []).length), 0) / items.length;
    return Math.max(1, Math.min(3, 3 - avgAliases)); // same [1,3] band as worker
  }

  function byLang(list) {
    const lang = isEn() ? 'en' : 'ar';
    const filtered = list.filter((q) => (q.lang || 'ar') === lang);
    return filtered;
  }

  function pickSpeedQuestion() {
    const pool = byLang(QUESTION_BANK.length ? QUESTION_BANK : DAILY_QUESTIONS);
    if (!pool.length) return null;
    const run = state.speedRun;
    let candidates = pool.filter((q) => !run.usedIds.has(q.id));
    // Exclude recently-seen on EVERY pick (server path does), not
    // only the seed, when enough fresh candidates remain.
    const fresh = candidates.filter((q) => !state.seen.has(q.id));
    if (fresh.length >= Math.max(5, Math.ceil(pool.length / 4))) candidates = fresh;
    if (!candidates.length) {
      run.usedIds.clear();
      candidates = pool.filter((q) => q.id !== state.lastSpeedQId);
      if (!candidates.length) candidates = pool;
    }
    const sorted = [...candidates].sort(
      (a, b) => speedQuestionDifficulty(a) - speedQuestionDifficulty(b)
    );
    // Level 0 picks from the easiest third; each level shifts the window harder.
    const third = Math.max(1, Math.ceil(sorted.length / 3)); // v139 ceil window
    const start = Math.min(sorted.length - third, run.level * third);
    const windowQs = sorted.slice(start, start + third);
    const q = windowQs[Math.floor(Math.random() * windowQs.length)];
    run.usedIds.add(q.id);
    state.lastSpeedQId = q.id;
    return q;
  }

  // v137 finish-failure gate: an unrecorded finished round must be
  // retried/discarded before any new round (solo/daily/golden) starts.
  function finishGateBlocked() {
    if (state.finishFailed || state.speedFinishFailed) {
      // In-memory gate resolved cross-tab: drop it; the next slot
      // (if any) surfaces and still blocks, otherwise starts proceed.
      const gateRoundId = state.verifierRoundId || state.finishedRoundId || '';
      const stale = gateRoundId ? finishGateStaleReason(gateRoundId) : null;
      if (stale && !state.active && !state.startBusy) {
        return dropStaleFinishGate(stale);
      }
    }
    if (!state.finishFailed && !state.speedFinishFailed) {
      // Persisted gate(s) not yet restored (e.g. restore deferred):
      // ANY slot for this uid blocks every new round until its
      // retry/discard, oldest first.
      const uid = currentUid();
      const slots = uid ? readFinishPendingSlots(uid) : [];
      if (!slots.length) return false;
      const pending = slots[0];
      restoreFinishPendingGate({ toast: false });
      if (!state.finishFailed && !state.speedFinishFailed) {
        toast(pending.mode !== 'speed'
          ? L('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً', 'Retry finishing the round or tap “Discard result” first')
          : L('أعد حفظ نتيجة الدقيقة الذهبية أو اضغط «تجاهل النتيجة» أولاً', 'Retry saving your Golden Minute result or tap “Discard result” first'));
        return true;
      }
    }
    persistCurrentFinishPending();
    toast(state.finishFailed
      ? L('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً', 'Retry finishing the round or tap “Discard result” first')
      : L('أعد حفظ نتيجة الدقيقة الذهبية أو اضغط «تجاهل النتيجة» أولاً', 'Retry saving your Golden Minute result or tap “Discard result” first'));
    const discard = $('btn-end-discard'); if (discard) discard.classList.remove('hidden'); // v145 Golden failure can be discarded, not only retried
    const m = $('modal-end'); if (m) m.classList.remove('hidden');
    return true;
  }

  async function startSpeedRound() {
    if (state.speedStartBusy) return false;
    state.speedStartBusy = true;
    try {
    if (finishGateBlocked()) return false;
    if (verifierOn()) { return await startServerRound('speed'); }
    if (!(await ensureDataReady())) return false;
    state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0 };
    state.score = 0;
    const q = pickSpeedQuestion();
    if (!q) {
      toast(L('لا توجد أسئلة متاحة حالياً', 'No questions available right now'));
      return false;
    }
    loadQuestion(q, 'speed');
    return true;
    } finally { state.speedStartBusy = false; }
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
    toast(L(`السؤال التالي! مررت بـ ${questionsPhrase(run.questionsDone)} — المستوى ${run.level + 1}`, `Next question! Questions seen: ${run.questionsDone} — level ${run.level + 1}`));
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
  function readRecordedRounds(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(parsed)) throw new Error('corrupt');
      return parsed.filter((v) => typeof v === 'string');
    } catch (e) {
      try { localStorage.setItem(key, '[]'); } catch (e2) {} // repair, never substring-match
      return [];
    }
  }
  function isRoundRecorded(roundId) {
    const key = recordedKey(); if (!key || !roundId) return false;
    return readRecordedRounds(key).includes(roundId);
  }
  function markRoundRecorded(roundId) {
    const key = recordedKey(); if (!key || !roundId) return;
    try {
      const recorded = readRecordedRounds(key);
      if (!recorded.includes(roundId)) localStorage.setItem(key, JSON.stringify([...recorded, roundId].slice(-50)));
    } catch (e) {}
  }
  function recordAndMark(mode, score, found, roundId) {
    // Cross-tab Discard is final: never record a tombstoned round,
    // even if this tab's finish raced the discard.
    if (roundId && isRoundDiscarded(roundId)) return;
    const token = roundId && roundId === state.finishedRoundId ? state.resultToken : '';
    if (!window.SullamMultiplayer) return;
    const recWindowId = mode === 'daily' ? (state.dailyWindowId || '') : '';
    const gen = state.sessionGen;
    // Pending slot BEFORE the record attempt (round11): tab death
    // during recording no longer loses a confirmed result.
    if (roundId && token) preQueuePendingRecord(mode, score, found, roundId, recWindowId, token);
    Promise.resolve(window.SullamMultiplayer.recordResult(mode, score, found, roundId, { token, windowId: mode === 'daily' ? (state.dailyWindowId || '') : '' })).then((ok) => { // v137
      if (!ok || !roundId || gen !== state.sessionGen) return;
      try {
        markRoundRecorded(roundId);
        // Daily: stamp recorded on the lock too, so needsRecord recovery
        // on another device sees it and does not re-finish/re-credit (v112).
        if (mode === 'daily') {
          const done = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
          // Cross-midnight: a late yesterday record must not stamp
          // recorded=true onto TODAY's local done record.
          if (done && done.windowId && done.windowId === recWindowId) {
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
    const totalCorrect = (Number(run.correctItems) || 0) + state.found.size;
    const totalQuestions = (Number(run.questionsDone) || 0) + 1;
    // v148: an unconfirmed server finish (finish call failed, retry/
    // discard pending) must not save the local best — the score is
    // not server-confirmed yet, and discarding must leave no trace.
    // saveSpeedBest runs only on a confirmed/local finish; a later
    // successful retry lands here again with server totals and saves.
    const unconfirmed = Boolean(opts.unconfirmed);
    state.active = false;
    stopSpeedTimer();
    state.ladderRevealed = Boolean(state.question);
    if (state.question) renderLadder(true); // restored gate after sign-in has no question to paint
    const { best, isNewBest } = unconfirmed
      ? { best: getSpeedBest(), isNewBest: false }
      : saveSpeedBest({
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
    // Restored gate whose record never stored totals: say the
    // result is unconfirmed without inventing 1 question / 0 found.
    setEndNote(unconfirmed && opts.unknownTotals
      ? { ar: 'النتيجة ما تأكدت من السيرفر بعد وما انحسبت',
        en: 'Your result is not confirmed by the server yet and is not counted' }
      : unconfirmed
        ? { ar: `مررت بـ ${questionsPhraseIn(totalQuestions, false)} وجمعت ${answersPhraseIn(totalCorrect, false)} • النتيجة ما تأكدت من السيرفر بعد وما انحسبت`,
          en: `You saw ${questionsPhraseIn(totalQuestions, true)} and got ${answersPhraseIn(totalCorrect, true)} • not confirmed by the server yet and not counted` }
        : { ar: `مررت بـ ${questionsPhraseIn(totalQuestions, false)} وجمعت ${answersPhraseIn(totalCorrect, false)} • ${isNewBest ? 'رقم قياسي جديد!' : 'أعلى رقم لك:'} ${pointsPhraseIn(best.score, false)}`,
          en: `You saw ${questionsPhraseIn(totalQuestions, true)} and got ${answersPhraseIn(totalCorrect, true)} • ${isNewBest ? 'New record!' : 'Your best:'} ${pointsPhraseIn(best.score, true)}` });
    const endNextBtn = $('btn-end-next');
    if (endNextBtn) endNextBtn.textContent = (opts.noRecord && !opts.alreadyRecorded) ? 'إعادة حفظ النتيجة' : 'جولة سرعة جديدة';
    // v145: a failed Golden finish offers Discard beside the retry;
    // a saved/local finish must not leave a stale Discard visible.
    const endDiscardBtn = $('btn-end-discard');
    if (endDiscardBtn) endDiscardBtn.classList.toggle('hidden', !(state.speedFinishFailed || state.finishFailed));
    setEndKicker({ ar: 'انتهت الدقيقة الذهبية', en: 'Golden Minute finished' });
    setEndTitle(totalCorrect >= 20
      ? { ar: 'سرعة رهيبة!', en: 'Amazing speed!' }
      : { ar: 'محاولة حلوة', en: 'Nice try' });
    $('end-score').textContent = (unconfirmed && state.finishScoreUnknown) ? '—' : String(state.score);
    $('end-found').textContent = (unconfirmed && opts.unknownTotals) ? '—' : `${totalCorrect}`;
    // v148: keep the tracked run while unconfirmed so a retry that
    // fails again recomputes the SAME totals (correctItems excludes
    // the current question, whose found set is added once above) —
    // nulling it here made the retry rebuild correctItems from
    // state.found and then add state.found a second time. A
    // confirmed retry overwrites the run with server totals and an
    // empty found set; Discard clears the run explicitly.
    state.speedRun = unconfirmed ? run : null;
    if (!opts.noRecord) recordAndMark('speed', state.score, totalCorrect, opts.recordRoundId || '');
    hideDailyControls(); // guess/hint/skip/surrender are dead in result review (loadQuestion re-shows them)
    window.__sullamResultReview = true; // closing the modal to review the ladder must not let an SW update reload yank it (v117)
    $('modal-end').classList.remove('hidden');
  }

  let currentScreen = 'screen-home';
  let navFromPop = false;
  let showScreenSeen = false;
  function showScreen(id) {
    clearToast(false); // stale-context toasts do not follow navigation
    // Navigation away from Play while a round start is still in
    // flight abandons that start: bump sessionGen so its late
    // response cannot force-open Play over Home/Categories.
    if (id !== 'screen-play' && state.startBusy) { state.sessionGen += 1; state.startBusy = false; setStartControlsLocked(false); }
    if (id !== currentScreen && !navFromPop) {
      try { history.pushState({ sullamScreen: id }, '', location.pathname + location.search); } catch (e) {}
    }
    currentScreen = id;
    if (id !== 'screen-play') { window.__sullamInGame = false; window.__sullamResultReview = false; }
    if (window.__sullamScreenReady) { if (id === 'screen-home') Sound.exit(); else Sound.enter(); }
    // Keep the Golden Minute clock running while advancing between questions.
    if (!(id === 'screen-play' && state.mode === 'speed' && state.speedRun && state.speedEndAt > Date.now())) {
      stopSpeedTimer();
    }
    ['screen-home', 'screen-categories', 'screen-play'].forEach((s) => {
      $(s).classList.toggle('active', s === id);
    });
    if (id === 'screen-home') {
      updateDailyCard();
      updateHomeSpeedBadge();
      const ret = getRetention();
      if (ret) ret.renderStatusBar();
    }
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    // Focus management: if focus was inside the screen just hidden
    // (or nowhere after a navigation), move it to the new screen's
    // heading so keyboard/AT users are not dropped on <body>.
    if (showScreenSeen) {
      const active = document.activeElement;
      const screenEl = $(id);
      const focusLost = !active || active === document.body
        || (screenEl && active !== screenEl && !screenEl.contains(active)
          && ['screen-home', 'screen-categories', 'screen-play'].some((sid) => {
            const el = $(sid); return el && sid !== id && el.contains(active);
          }));
      if (focusLost && screenEl) {
        const heading = screenEl.querySelector('h1, h2');
        const target = heading || screenEl;
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        try { target.focus({ preventScroll: true }); } catch (e) {}
      }
    }
    showScreenSeen = true;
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
    dataLoadError = '';
    const banner = $('data-error-banner');
    if (window.SullamVerifier && window.SullamVerifier.enabled()) {
      // Verified path: titles only. Answers/aliases/facts never download.
      try {
        // v178: one retry on transient server/bank failure — a
        // cold isolate bank load (CPU limit) used to pin the
        // "questions unavailable from the server" banner/toast
        // until a manual retry, even though the next call works.
        const titlesWithRetry = async () => {
          // v179: up to 3 attempts — cold-isolate bank loads can
          // fail twice (CPU limit + negative cache) before landing.
          let lastErr;
          for (let attempt = 0; attempt < 3; attempt++) {
            try { return await window.SullamVerifier.titles(); }
            catch (e) {
              lastErr = e;
              const c = (e && e.code) || '';
              if (!['bank_unavailable', 'internal', 'verifier_timeout',
                'verifier_network', 'rate_unavailable'].includes(c)
                && !(e && e.status >= 500)) throw e;
              if (attempt < 2) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
            }
          }
          throw lastErr;
        };
        const [catsRaw, titles] = await Promise.all([
          fetchJsonSafe(Config.dataPaths.categories),
          titlesWithRetry(),
        ]);
        // v139 categories from RTDB via the verifier (admin edits
        // live there); static data/categories.json is only a fallback
        // when the worker returns none (older worker / RTDB empty).
        if (Number(titles.serverNow) > 0) {
          state.serverClockOffset = Number(titles.serverNow) - Date.now();
        }
        const rtCats = toList(titles.categories).map((c) => normalizeCategory(c, c && c._key)).filter(Boolean);
        CATEGORIES = dedupeCategories(rtCats.length ? rtCats
          : toList(catsRaw).map((c) => normalizeCategory(c, c && c._key)).filter(Boolean))
          .sort((a, b) => a.order - b.order);
        const toPlaceholder = (pub) => ({
          id: pub.id, category: pub.category, lang: pub.lang, title: pub.title, date: '',
          items: (pub.ranks || []).map((rank) => ({ rank, name: '', aliases: [], fact: '' })),
          validPool: [],
        });
        QUESTION_BANK = (titles.questions || []).map(toPlaceholder);
        DAILY_QUESTIONS = (titles.daily || []).map(toPlaceholder)
          .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
        if (!QUESTION_BANK.length) throw new Error('titles_empty');
        if (!CATEGORIES.length) throw new Error('categories_empty');
        dataLoaded = true;
        dataLoadedAt = Date.now();
        dataLoadError = '';
        populateSuggestCategories();
        updateSoloCardCopy();
        scheduleDailyRollover(); // re-arm midnight on the corrected clock
        updateDailyCard();
        if (banner) banner.classList.add('hidden');
      } catch (e) {
        const code = (e && e.code) || (e && e.message) || '';
        dataLoadError = code;
        // v137 titles require auth: before sign-in this is expected,
        // not an error — ensureDataReady retries after sign-in. Hide
        // any stale banner from an earlier failure; no error toast.
        if (code === 'auth_required') { if (banner) banner.classList.add('hidden'); return; }
        // A failed REFRESH over already-loaded data must not banner
        // over a working game (stale-but-usable beats broken-looking).
        if (!dataLoaded) showDataBanner(code);
        toast(verifierErrorText(code === 'titles_empty' || code === 'categories_empty' ? 'no_questions' : code));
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

    const parsedCats = dedupeCategories(toList(catsRaw)
      .map((c) => normalizeCategory(c, c && c._key))
      .filter(Boolean))
      .sort((a, b) => a.order - b.order);

    const parsedQs = toList(qsRaw)
      .map((q) => normalizeQuestion(q, q && q._key))
      .filter(Boolean);

    const parsedDaily = toList(dailyRaw)
      .map((q) => normalizeQuestion(q, q && q._key))
      .filter(Boolean);

    if (!parsedCats.length || (!parsedQs.length && !parsedDaily.length)) {
      if (!dataLoaded) showDataBanner('');
      toast(verifierErrorText(''));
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
    // Solo pool only (worker parity): Daily answers/validPool in
    // the universe were a Daily oracle via real-word deductions.
    buildUniverse(QUESTION_BANK);
    dataLoaded = true;
    dataLoadedAt = Date.now();
    dataLoadError = '';

    populateSuggestCategories();
    updateSoloCardCopy();

    if (banner) banner.classList.add('hidden');
    if (usingFirebase) {
      if ($('fb-dot')) $('fb-dot').className = 'w-2 h-2 rounded-full bg-[var(--sage)]';
    }
  }

  let dataLoadPromise = null;
  let dataLoadedAt = 0;
  const DATA_STALE_MS = 5 * 60 * 1000;
  // Data-error banner with an honest cause + in-place retry
  // (round11): previously it always blamed the internet, had no
  // retry, and could stick forever after a parallel-load race.
  let lastBannerCode = null;
  function showDataBanner(code) {
    const banner = $('data-error-banner');
    if (!banner) return;
    lastBannerCode = code;
    banner.setAttribute('role', 'alert');
    const text = code === 'bank_unavailable' || code === 'internal'
      ? L('الأسئلة غير متاحة حالياً من الخادم.', 'Questions are unavailable from the server right now.')
      : code === 'rate_limited'
        ? L('محاولات هواية بسرعة — انتظر دقيقة.', 'Too many attempts too quickly — wait a minute.')
        : code === 'titles_empty' || code === 'categories_empty' || code === 'no_questions'
          ? L('لا توجد أسئلة متاحة حالياً.', 'No questions are available right now.')
          : L('تعذر تحميل الأسئلة حالياً — تأكد من اتصالك بالإنترنت.', 'Could not load the questions — check your internet connection.');
    banner.textContent = '';
    const span = document.createElement('span');
    span.textContent = text + ' ';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sketch-btn btn-paper px-3 py-1 text-xs font-bold';
    btn.textContent = L('حاول مرة ثانية', 'Try again');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = L('جارٍ التحميل…', 'Loading…');
      await startDataLoad();
      if (dataLoaded) { banner.classList.add('hidden'); toast(L('انحملت الأسئلة — يلا نلعب!', 'Questions loaded — let’s play!')); }
      else if (!banner.classList.contains('hidden')) showDataBanner(dataLoadError);
    });
    banner.appendChild(span);
    banner.appendChild(btn);
    banner.classList.remove('hidden');
  }
  // Single-flight: the initial load and every ensureDataReady share
  // ONE in-flight load; a slower parallel response can no longer
  // overwrite a success or banner over a working game.
  function startDataLoad() {
    if (!dataLoadPromise) {
      dataLoadPromise = loadGameData()
        .catch(() => {})
        .finally(() => { dataLoadPromise = null; });
    }
    return dataLoadPromise;
  }
  async function ensureDataReady() {
    if (dataLoaded) {
      // Stale snapshot (admin edits / midnight titles): refresh in
      // the background, never block play on it.
      if (Date.now() - dataLoadedAt > DATA_STALE_MS && !state.active) startDataLoad();
      return true;
    }
    toast(L('الأسئلة قيد التحميل...', 'Questions are loading...'));
    await Promise.race([startDataLoad(), new Promise((r) => setTimeout(r, 9000))]);
    if (!dataLoaded) {
      if (dataLoadError === 'auth_required') toast(L('سجل دخولك أول حتى تتحمل الأسئلة', 'Sign in first so the questions can load'));
      else toast(verifierErrorText(
        dataLoadError === 'titles_empty' || dataLoadError === 'categories_empty' ? 'no_questions' : dataLoadError));
      return false;
    }
    return true;
  }
  // Baghdad-midnight rollover for a tab left open: repaint the
  // Daily card, drop stale titles, and reschedule. Also re-checked
  // on visibility/focus return (timers throttle in background tabs).
  let dailyWindowSeen = getDailyWindow().id;
  let rolloverTimer = null;
  function scheduleDailyRollover() {
    clearTimeout(rolloverTimer);
    // A load straddling midnight must not silently adopt the new
    // window: run the rollover repaint for the missed boundary.
    if (getDailyWindow().id !== dailyWindowSeen) { onDailyRollover(); return; }
    rolloverTimer = setTimeout(onDailyRollover, getDailyWindow().msUntilNext + 600);
  }
  function onDailyRollover() {
    const win = getDailyWindow();
    if (win.id !== dailyWindowSeen) {
      dailyWindowSeen = win.id;
      // Keep dataLoaded: a failed midnight refresh must not block
      // play over still-usable titles (server picks the Daily).
      startDataLoad();
      // Midnight repaint ALL Daily surfaces (rounds12-20), not
      // just the home card: retention status (streak may have
      // died), the done card + share card + board, and an open
      // leaderboard modal all kept yesterday's text/countdown.
      updateDailyCard();
      const ret = getRetention();
      if (ret && ret.renderStatusBar) ret.renderStatusBar();
      const doneCard = $('daily-done-card');
      if (doneCard && !doneCard.classList.contains('hidden') && currentScreen === 'screen-play') {
        if (lastAlreadyPlayedDone && state.mode === 'daily' && !state.active) {
          paintDailyAlreadyPlayed(lastAlreadyPlayedDone); // note+chart+share+board
        } else {
          const note = $('daily-done-note');
          if (note) note.textContent = L('بدأ تحدي يوم جديد — ارجع للرئيسية حتى تلعبه.',
            'A new Daily Challenge has started — head home to play it.');
          const retCard = $('ret-result-card');
          if (retCard && retCard.innerHTML && lastAlreadyPlayedDone) {
            renderDailyShareCard(lastAlreadyPlayedDone);
          }
        }
      }
      const lbModal = $('modal-leaderboard');
      if (lbModal && !lbModal.classList.contains('hidden')) openLeaderboardModal();
      const endModal = $('modal-end');
      if (endModal && !endModal.classList.contains('hidden') && state.mode === 'daily') {
        if (!state.finishFailed) {
          setEndNote({ ar: 'بدأ تحدي يوم جديد — ارجع للرئيسية حتى تلعبه.',
            en: 'A new Daily Challenge has started — head home to play it.' });
        }
      }
    }
    scheduleDailyRollover();
  }
  // Return to the tab: Daily rollover plus the Golden clock —
  // background throttling/sleep can strand a live run past its
  // expiry with a stale timer paint. Finish it if time is up,
  // otherwise repaint the remaining time honestly.
  function onReturnToTab() {
    if (document.hidden) return;
    onDailyRollover();
    if (state.mode === 'speed' && state.active && state.speedRun && state.speedEndAt > 0) {
      if (Date.now() >= state.speedEndAt) {
        if (!state.finishBusy && !state.speedFinishBusy && !speedFinishRetryPending) finishSpeedRun();
      } else renderSpeedTimer(state.speedEndAt - Date.now());
    }
  }
  document.addEventListener('visibilitychange', onReturnToTab);
  setInterval(() => { if (!document.hidden) updateDailyCard(); }, 60000); // renewal countdown stays honest in an open tab
  window.addEventListener('focus', onReturnToTab);
  let soloResyncAt = 0;
  function resyncActiveSolo() {
    if (!state.active || state.mode !== 'solo' || !state.verifierRoundId || !verifierOn()) return;
    if (state.startBusy || state.verifierBusy || state.hintBusy || state.nextBusy
        || state.finishBusy || state.finishFailed) return;
    const inp = $('guess-input');
    if (inp && inp.value) return; // never wipe a typed guess
    if (Date.now() - soloResyncAt < 3000) return;
    soloResyncAt = Date.now();
    const gen = state.sessionGen; const roundId = state.verifierRoundId; const uid0 = currentUid();
    window.SullamVerifier.view(roundId).then((resp) => {
      if (gen !== state.sessionGen || currentUid() !== uid0
          || !state.active || state.verifierRoundId !== roundId) return;
      if (!resp || resp.mode !== 'solo' || !resp.question) return;
      if (resp.done || resp.needsFinish || resp.needsRecord) { finishServerRound(derivedWon(resp.found)); return; }
      applyServerView(resp, 'solo');
    }).catch(() => {});
  }
  let wasOffline = false;
  window.addEventListener('online', () => {
    if (wasOffline) { wasOffline = false; toast(L('رجع الاتصال — تقدر تكمل', 'Back online — you can continue')); }
    if (!dataLoaded) startDataLoad();
    updateDailyCard();
    // Connectivity is back (rounds12-20): retry the finish gate
    // and the solo resume immediately instead of waiting for a
    // manual tap / the next unrelated repaint. Busy/discard
    // guards inside each path keep this single-flight.
    if (!discardBusy && !finishRetryInFlight()) {
      if (state.speedFinishFailed && state.verifierRoundId) finishServerSpeed(0);
      else if (state.finishFailed && (state.verifierRoundId || state.finishedRoundId)) {
        finishServerRound(derivedWon());
      }
    }
    recoverActiveRound({ force: true });
    resyncActiveSolo(); // lost guess/hint response: repaint from server view
  });
  window.addEventListener('offline', () => {
    wasOffline = true;
    // Mode-accurate: Golden's deadline keeps running offline.
    toast(state.active && state.mode === 'speed'
      ? L('انقطع الاتصال — مؤقّت الدقيقة الذهبية يبقى يمشي', 'You are offline — the Golden Minute timer keeps running')
      : state.active
        ? L('انقطع الاتصال بالإنترنت — جولتك محفوظة، بس التخمين يحتاج اتصال', 'You are offline — your round is kept, but guesses need a connection')
        : L('انقطع الاتصال بالإنترنت — بعض الميزات تحتاج اتصال', 'You are offline — some features need a connection'));
  });
  // Cross-tab sync: language / Daily-done / seen changes repaint
  // here; finish-gate slots, discarded/recorded tombstones, the
  // active-round record and the Golden best sync too
  // (rounds12-20) — a gate resolved in another tab used to sit
  // stale here until the next start attempt, and a best set in
  // another tab never repainted the home badge.
  window.addEventListener('storage', (e) => {
    if (!e || !e.key) return;
    const uid = currentUid();
    if (e.key === 'sullam_lang') {
      renderCategoryGrid();
      if (window.SullamGame && window.SullamGame.rerenderDynamic) window.SullamGame.rerenderDynamic();
    } else if (e.key === 'sullam_sfx_muted' || e.key === 'sullam_music_muted') {
      syncGateControls(); // gate mute label/aria-pressed follow the other tab
    } else if (e.key === 'sullam_daily') updateDailyCard();
    else if (e.key === 'sullam_seen') {
      // Adopt the stored snapshot wholesale (this tab's marks are
      // written synchronously by markSeen, so local-only ids are
      // ones another tab deleted/pruned — union-merging them back
      // resurrected deletions and, after a sign-out clear in the
      // other tab, rewrote the previous account's history).
      if (e.newValue == null) state.seen = new Set();
      else state.seen = new Set([...safeParseSet('sullam_seen')].slice(-1000));
    } else if (uid && (e.key.startsWith(`sullam_finish_pending:${uid}`)
        || e.key === `sullam_finish_discarded:${uid}`
        || e.key === `sullam_recorded_rounds:${uid}`)) {
      // restoreFinishPendingGate drops a stale in-memory gate and
      // surfaces the next slot, or restores a newly-created one.
      restoreFinishPendingGate({ toast: false });
      updateDailyCard();
    } else if (uid && e.key === `sullam_active_round:${uid}`) {
      // Same round progressed in another tab: resync its view here
      // instead of deferring recoverActiveRound forever while active.
      if (state.active && state.mode === 'solo') resyncActiveSolo();
      else recoverActiveRound();
    } else if (e.key === SPEED_BEST_KEY || (uid && e.key === `${SPEED_BEST_KEY}:${uid}`)) {
      updateHomeSpeedBadge();
    }
  });

  /* -------------------------------------------------------------------
     RENDERING
     ------------------------------------------------------------------- */
  let categoryGridLang = '';
  let categoryStartBusy = false; // a category tap is starting a round: cards locked (token object while held)
  function restoreCategoryCard(card, expectedPrevHtml) {
    if (!card) return;
    // Only the handler that saved this exact prevHtml restores it: a
    // stale handler (account switched, a newer start owns the card)
    // must not wipe the newer start's loading state.
    if (expectedPrevHtml != null && card.dataset.prevHtml !== expectedPrevHtml) return;
    card.removeAttribute('aria-busy');
    if (card.dataset.prevHtml) {
      card.innerHTML = card.dataset.prevHtml;
      delete card.dataset.prevHtml;
    }
  }
  function setCategoryCardsLocked(locked, clickedCard) {
    const grid = $('category-grid');
    if (grid) {
      grid.setAttribute('aria-busy', locked ? 'true' : 'false');
      grid.querySelectorAll('button').forEach((b) => {
        b.disabled = Boolean(locked);
        b.style.opacity = locked ? '0.85' : ''; // 0.6 dropped muted count copy below AA
        if (!locked && b !== clickedCard) restoreCategoryCard(b);
      });
    }
    if (clickedCard && locked) {
      restoreCategoryCard(clickedCard); // drop any stale loading label before saving fresh prevHtml
      clickedCard.dataset.prevHtml = clickedCard.innerHTML;
      clickedCard.setAttribute('aria-busy', 'true');
      clickedCard.innerHTML += `<div class="text-[11px] font-bold">${L('جارٍ البدء…', 'Starting…')}</div>`;
    } else if (clickedCard) {
      restoreCategoryCard(clickedCard);
    }
  }
  function renderCategoryGrid() {
    const grid = $('category-grid');
    grid.textContent = '';
    // Session language (v119), not stored pref: counts must follow the
    // toggle language actually on screen.
    const rawLang = (window.SullamI18n && window.SullamI18n.getLang)
      ? window.SullamI18n.getLang()
      : (localStorage.getItem('sullam_lang') || 'ar');
    const lang = rawLang === 'en' ? 'en' : 'ar'; // corrupted stored value must not zero every count
    categoryGridLang = lang;
    const counts = new Map();
    QUESTION_BANK.forEach((q) => {
      if ((q.lang || 'ar') === lang) counts.set(q.category, (counts.get(q.category) || 0) + 1);
    });
    CATEGORIES.forEach((cat) => {
      const count = counts.get(cat.id) || 0;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'category-card sketch-card sketch-card-hover p-4 text-center flex flex-col items-center justify-center gap-2.5 min-h-[132px]';
      card.dataset.categoryId = cat.id;
      if (categoryStartBusy || state.startBusy) { card.disabled = true; card.style.opacity = '0.6'; }
      card.innerHTML = `
        <div class="w-11 h-11 rounded-xl border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center" style="color:${escapeHtml(cat.color)}">
          <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${cat.icon}</svg>
        </div>
        <div class="i18n-skip font-bold text-sm leading-snug" dir="auto">${escapeHtml(catDisplayName(cat))}</div>
        <div class="text-[11px] text-[var(--ink-muted)]">${questionsPhrase(count)}</div>
      `;
      card.addEventListener('click', async () => {
        // Second tap while a start is in flight is ignored BEFORE
        // mutating state.category, so it cannot retarget the round.
        if (categoryStartBusy || state.startBusy) return;
        if (!count) { toast(L('ما متوفرة أسئلة بهذا القسم بهذه اللغة بعد', 'No questions in this category in this language yet')); return; }
        if (finishGateBlocked()) return;
        const startToken = {};
        categoryStartBusy = startToken;
        const prevCategory = state.category;
        state.category = cat.id;
        setCategoryCardsLocked(true, card); // disable + loading feedback
        const myPrevHtml = card.dataset.prevHtml;
        try {
          await pickNextSolo();
          // Start failed (still not in a live play round): restore
          // the previous category so the old round/new-q is unaffected.
          // Token guard: an account switch cleared our lock and a
          // newer start may own state.category now — never restore
          // the old account's category over it.
          if (categoryStartBusy === startToken
              && !(currentScreen === 'screen-play' && state.active)) state.category = prevCategory;
        } catch (e) {
          if (categoryStartBusy === startToken) state.category = prevCategory;
        } finally {
          if (categoryStartBusy === startToken) {
            categoryStartBusy = false;
            setCategoryCardsLocked(false, card); // restore cards on fail (and success)
          } else {
            // Stale handler: a newer start owns the lock/cards. Only
            // clean our own card's loading label, nothing else.
            restoreCategoryCard(card, myPrevHtml);
          }
        }
      });
      grid.appendChild(card);
    });
  }

  function renderDots() {
    const w = $('attempts-dots');
    if (!w) return;
    w.setAttribute('role', 'img');
    const label = L(`المحاولات المتبقية: ${attemptsPhrase(state.attempts)}`,
      `Attempts left: ${attemptsPhrase(state.attempts)}`);
    w.setAttribute('aria-label', label);
    w.title = label;
    const gi = $('guess-input');
    if (gi && w.id) gi.setAttribute('aria-describedby', `feedback-note ${w.id}`);
    // Reuse dot nodes so their scale transition can actually run
    // (rebuilt nodes are born in the final state).
    if (w.children.length !== 5) {
      w.textContent = '';
      for (let i = 0; i < 5; i++) w.appendChild(document.createElement('span'));
    }
    for (let i = 0; i < 5; i++) {
      const on = i < state.attempts;
      w.children[i].className = `w-3.5 h-3.5 rounded-full border-2 transition-all ${on ? 'bg-[var(--accent)] border-[var(--border)] scale-100' : 'bg-transparent border-[var(--ink-muted)]/40 scale-90'}`;
    }
  }

  const ladderAnimated = new Set(); // qid:idx already popped this question
  let ladderAnimatedQid = '';
  function renderLadder(revealAll = false) {
    const el = $('ladder');
    el.textContent = '';
    const qid = state.question ? state.question.id : '';
    if (qid !== ladderAnimatedQid) { ladderAnimatedQid = qid; ladderAnimated.clear(); }
    state.question.items.forEach((it, idx) => {
      const found = state.found.has(idx);
      const step = document.createElement('div');
      step.className = 'sullam-step';
      if (found) {
        step.classList.add('revealed');
        // popIn only for the newly found step: rebuilding every
        // node replayed the animation on all revealed steps.
        const key = `${qid}:${idx}`;
        if (ladderAnimated.has(key)) step.style.animation = 'none';
        else ladderAnimated.add(key);
      } else if (revealAll) step.classList.add('missed');

      const ptsLabel = idx === 0 ? '+30' : idx === 1 ? '+20' : '+10';
      const titleText = (found || revealAll) && it.name ? escapeHtml(it.name) : found ? L('إجابة صحيحة', 'Correct answer') : '— — —';
      // No title= duplicating the visible fact; missed fact/status
      // at full opacity (faded accent text failed AA on bg-soft).
      const factHtml = (found || revealAll) && it.fact
        ? `<div class="i18n-skip text-[11px] ${found ? 'opacity-80' : ''} break-words" dir="auto" lang="${state.question && state.question.lang === 'en' ? 'en' : 'ar'}">${escapeHtml(it.fact)}</div>`
        : '';

      step.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <span class="w-7 h-7 rounded-md border border-current flex items-center justify-center font-hand font-bold text-sm shrink-0 ${found ? 'bg-[#FAF5EB] text-[#2B2620]' : 'bg-[var(--bg-soft)]'}">${it.rank}</span>
          <div class="min-w-0">
            <div class="i18n-skip font-bold text-sm sm:text-base break-words" dir="auto" lang="${state.question && state.question.lang === 'en' ? 'en' : 'ar'}">${titleText}</div>
            ${factHtml}
          </div>
        </div>
        <span class="text-xs font-bold ${revealAll && !found ? '' : 'opacity-85'} shrink-0">${found ? L('صح ✓', 'Correct ✓') : revealAll ? L('فاتتك', 'Missed') : ptsLabel}</span>
      `;
      el.appendChild(step);
    });
  }

  let lastFeedbackPair = null; // {ar,en,kind} for language-switch repaint
  let feedbackGen = 0;
  function setFeedback(text, kind, pair) {
    lastFeedbackPair = pair ? { ar: pair[0], en: pair[1], kind } : null;
    const box = $('feedback-note');
    box.setAttribute('dir', 'auto');
    // Clear-then-set in a rAF (gen-guarded) so an identical repeat
    // re-announces in the live region instead of being swallowed.
    const gen = ++feedbackGen;
    box.textContent = '';
    requestAnimationFrame(() => { if (gen === feedbackGen) box.textContent = text; });
    const gi = $('guess-input');
    if (gi) {
      if (kind === 'bad' || kind === 'warn') gi.setAttribute('aria-invalid', 'true');
      else gi.removeAttribute('aria-invalid');
      gi.setAttribute('aria-describedby', 'feedback-note attempts-dots');
    }
    const cls = {
      ok: 'border-[var(--sage)] text-[var(--sage)] bg-[var(--sage)]/10',
      bad: 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10',
      warn: 'border-[var(--amber)] text-[var(--amber)] bg-[var(--amber)]/10',
    }[kind];
    box.className = `mt-3 max-w-xl mx-auto text-center text-xs sm:text-sm font-bold px-3.5 py-2 rounded-xl border-2 border-dashed ${cls}`;
  }

  // Play-screen chrome in the current language at write time;
  // rerenderDynamic repaints it on a mid-round language switch.
  function skipLabel() {
    const used = state.speedRun ? (Number(state.speedRun.skipsUsed) || 0) : 0;
    const left = Math.max(0, 5 - used);
    return L(`تخطي السؤال · باقي ${left}`, `Skip question · ${left} left`);
  }
  function paintPlayChrome() {
    const mode = state.mode;
    const cat = state.question ? CATEGORIES.find((c) => c.id === state.question.category) : null;
    const pill = $('play-mode-pill'); if (pill) pill.textContent = mode === 'daily' ? L('تحدي اليوم', 'Daily Challenge') : mode === 'speed' ? L('الدقيقة الذهبية', 'Golden Minute') : L('اللعب الفردي', 'Solo Play');
    const back = $('play-back-label'); if (back) back.textContent = mode === 'solo' ? L('تغيير القسم', 'Change category') : L('الرئيسية', 'Home');
    const badge = $('q-badge'); if (badge) { badge.textContent = mode === 'daily' ? L('اليومي', 'Daily') : catDisplayName(cat); badge.setAttribute('dir', 'auto'); }
    const reveal = $('btn-reveal'); if (reveal) reveal.textContent = mode === 'daily' ? L('استسلام وكشف الإجابات', 'Surrender & reveal answers') : L('استسلام', 'Surrender');
    const newQ = $('btn-new-q'); if (newQ && mode !== 'daily') newQ.textContent = mode === 'speed' ? skipLabel() : L('سؤال غيره', 'Another question');
  }
  let lastDailyChartScore = null; // v146 language-toggle repaint
  function buildDailyChart(myScore) {
    lastDailyChartScore = myScore;
    // Honest player-only state: no invented distribution. A real chart can
    // be derived later from leaderboardChallenge once enough results exist.
    const score = Math.max(0, Math.min(130, Math.round(Number(myScore) || 0)));
    const pct = Math.round((score / 130) * 100);
    return `<div class="text-center py-2">
      <p class="text-xs font-bold mb-2">${L(`نتيجتك: ${pointsPhrase(score)} من 130 نقطة`, `Your score: ${pointsPhrase(score)} of 130 points`)}</p>
      <div class="h-3 rounded-full bg-[var(--bg-paper)] border border-[var(--border)] overflow-hidden max-w-[320px] mx-auto">
        <div class="h-full rounded-full" style="width:${pct}%;background:var(--accent)"></div>
      </div>
      <p class="text-[11px] text-[var(--ink-muted)] mt-2">${L('توزيع نتائج اللاعبين يظهر هنا من تتوفر بيانات حقيقية كافية.', 'The player score distribution will appear here once enough real data is available.')}</p>
    </div>`;
  }

  /* -------------------------------------------------------------------
     GAMEPLAY
     ------------------------------------------------------------------- */
  function loadQuestion(q, mode, opts = {}) {
    window.__sullamResultReview = false; // a live round replaces any result review (v117)
    state.nextBusy = false; setGuessLocked(false); // v136 a new question supersedes any Golden next-retry hold
    if (!opts.keepTimer) stopSpeedTimer();
    state.mode = mode;
    state.finishedRoundId = '';
    state.finishFailed = false;
    state.finishScoreUnknown = false;
    if (!(mode === 'speed' && opts.keepTimer)) state.finishTotalsUnknown = false;
    if (mode !== 'speed' || !opts.keepTimer) state.speedExpiresAt = 0; // server view re-seeds it for Golden
    if (state.finishPendingSlotRoundId && state.finishPendingSlotRoundId !== (opts.verifierRoundId || '')) {
      state.finishPendingSlotRoundId = '';
    }
    state.question = q;
    state.localRoundNonce = (Number(state.localRoundNonce) || 0) + 1;
    state.verifierRoundId = opts.verifierRoundId || '';
    // Round owner at START (all modes, incl. live Daily, which has
    // no active-round record to stamp it): sign-out reset runs
    // after auth/retention already switched away, and must debit
    // the bucket this round's XP credited, not :none. A same-round
    // resync/continuation keeps the owner if auth is momentarily
    // unknown; a genuinely new round takes the current uid as-is.
    state.roundOwnerUid = currentUid()
      || ((opts.keepCombo || (mode === 'speed' && opts.keepTimer))
        ? (state.roundOwnerUid || '') : '');
    state.found = new Set();
    state.hinted = new Set();
    state.attempts = 5;
    state.ladderRevealed = false; // a live round never starts revealed
    // New round/mode start resets the XP combo; a Golden continuation
    // question (keepTimer) is the same run, and a resync/resume of
    // the SAME round (keepCombo, set by applyServerView) must not
    // wipe the combo the player already built in it.
    if (!opts.keepCombo && !(mode === 'speed' && opts.keepTimer)) {
      state.combo = 0;
      state.roundXpCredited = 0; // XP credited this round (debit on abandon/discard)
      resetRetentionCombo();
    }
    if (!(mode === 'speed' && opts.keepTimer)) state.hintsUsed = 0;
    if (!opts.keepScore) state.score = 0;
    state.active = true;

    if (mode === 'solo' || mode === 'speed') markSeen(q.id, Boolean(opts.noSeenReorder));

    if (mode === 'daily') {
      // Capture the window/question at start: finishing after a slot
      // boundary must still lock the window that was actually played.
      const win = getDailyWindow();
      // A previous window's completion tracker/snapshot must not
      // linger into this Daily (same-window recovery keeps it).
      if (state.dailyCompletionXpCredited
          && state.dailyCompletionXpCredited.windowId !== win.id) {
        state.dailyCompletionXpCredited = null;
      }
      if (state.dailyStreakSnapshot
          && state.dailyStreakSnapshot.windowId !== win.id) {
        state.dailyStreakSnapshot = null;
      }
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
              uid: currentUid(), roundId: opts.verifierRoundId || '',
            }));
          }
        }
      } catch (e) {}
    }

    const total = q.items.length;
    paintPlayChrome();
    // Same-screen advance (Golden next/skip, another solo question):
    // heading focus never moves, so announce the new title. First
    // entry is covered by showScreen heading focus — no double.
    const prevTitle = $('q-title').textContent;
    $('q-title').textContent = q.title;
    if (typeof currentScreen !== 'undefined' && currentScreen === 'screen-play'
        && prevTitle && prevTitle !== q.title) {
      announceSr(L(`سؤال جديد: ${q.title}`, `New question: ${q.title}`));
    }
    // Direction/language from the QUESTION, not the UI language:
    // an English question in Arabic UI (and vice versa) must read
    // and be announced correctly, and the guess input follows it.
    const qLang = (q.lang === 'en' || q.lang === 'ar') ? q.lang
      : (/[\u0600-\u06FF]/.test(String(q.title || '')) ? 'ar' : 'en');
    $('q-title').setAttribute('lang', qLang);
    $('q-title').setAttribute('dir', qLang === 'en' ? 'ltr' : 'rtl');
    { const gi0 = $('guess-input');
      if (gi0) {
        gi0.setAttribute('lang', qLang);
        gi0.setAttribute('dir', 'auto'); // Latin names/symbols (Python, C++) type correctly in Arabic rounds
        gi0.removeAttribute('aria-invalid');
      } }
    $('q-progress-text').textContent = `0 / ${total}`;
    $('score-val').textContent = fmtNum(state.score); updateHintLabel();
    $('guess-input').value = '';
    $('guess-form').classList.remove('hidden'); $('btn-hint').classList.remove('hidden');
    { const gi=$('guess-input'); gi.readOnly=Boolean(state.startBusy); gi.setAttribute('aria-disabled', state.startBusy ? 'true' : 'false'); const gb=$('btn-guess'); if(gb) gb.disabled=Boolean(state.startBusy); } // locked until start settles
    $('feedback-note').classList.add('hidden');
    $('hint-box').classList.add('hidden'); $('hint-box').textContent = '';
    updateHintLabel(); restoreHint();
    $('wrong-wrap').classList.add('hidden');
    $('wrong-list').textContent = '';
    state.wrongGuesses = new Set();
    $('daily-done-card').classList.add('hidden');
    if ($('ret-result-card')) $('ret-result-card').innerHTML = '';
    $('btn-new-q').classList.toggle('hidden', mode === 'daily'); $('btn-new-q').disabled = Boolean(state.startBusy); // v126 Golden skip visible
    // Golden Minute: no reveal button — revealing must not farm new questions.
    // A question only ends by completing it or exhausting attempts.
    if ($('btn-reveal')) { $('btn-reveal').classList.toggle('hidden', mode === 'speed');
      $('btn-reveal').disabled = Boolean(state.startBusy);
      $('btn-reveal').textContent = mode === 'daily' ? L('استسلام وكشف الإجابات', 'Surrender & reveal answers') : L('استسلام', 'Surrender'); }
    window.__sullamInGame = true;
    if ($('speed-timer-wrap')) $('speed-timer-wrap').classList.toggle('hidden', mode !== 'speed');
    if ($('daily-leaderboard-card')) $('daily-leaderboard-card').innerHTML = '';

    renderDots();
    renderLadder(false);
    $('modal-end').classList.add('hidden');
    { const mr = $('modal-rules'); if (mr) mr.classList.add('hidden'); }
    showScreen('screen-play');

    $('btn-new-q').textContent = mode === 'speed' ? skipLabel() : L('سؤال غيره', 'Another question');
    if (mode === 'speed' && !opts.keepTimer) startSpeedTimer();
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
    // Resync/resume of the round already on screen (or a worker-
    // flagged resume) keeps the XP combo; only a genuinely new
    // round resets it in loadQuestion.
    const keepCombo = Boolean(opts.keepCombo || resp.resumed
      || (resp.roundId && resp.roundId === state.verifierRoundId));
    // The XP debit tracker belongs to ONE round: a resumed round
    // that is not the round already on screen (previous round
    // finished/abandoned in this tab, its tracker never zeroed by
    // a recorded finish) must not inherit that counter — keepCombo
    // skipped loadQuestion's reset, so abandoning the resumed
    // round debited the previous round's XP a second time (and
    // noteXpCredited seeded the shared total with the inflated
    // tabTotal). Same-round resync and a Golden continuation
    // (keepTimer, same run) keep their tracker; a different
    // resumed round starts at 0 and its own persisted/shared
    // tracker is restored by the caller (active record max-merge
    // in startServerRound/recoverActiveRound, shared total at
    // debit time for Daily).
    const sameRoundTracker = Boolean(resp.roundId
      && (resp.roundId === state.verifierRoundId
        || resp.roundId === state.finishedRoundId))
      || (mode === 'speed' && opts.keepTimer);
    loadQuestion(q, mode, { ...opts, verifierRoundId: resp.roundId, keepCombo, noSeenReorder: keepCombo });
    if (!sameRoundTracker) state.roundXpCredited = 0;
    // Server combo is authoritative on resume/resync (local combo
    // reset on reload made XP gain disagree with server xpEarned).
    if (resp.combo != null) {
      state.combo = Number(resp.combo) || 0;
      const ret = getRetention();
      if (ret && ret.setCombo) ret.setCombo(resp.combo);
    }
    // A view without a score must not persist a fake 0 into a
    // later finish gate; the gate paints — until confirmed.
    // keepScore resyncs keep the known live score instead.
    if (resp.score != null && Number.isFinite(Number(resp.score))) state.score = Number(resp.score);
    else if (!opts.keepScore) state.score = 0;
    state.finishScoreUnknown = !opts.keepScore
      && !(resp.score != null && Number.isFinite(Number(resp.score)));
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
    (resp.foundRanks || []).forEach((rank) => {
      const idx = Number(rank) - 1;
      if (state.question.items[idx]) state.found.add(idx);
    });
    // Paid hints ride the view (worker hint history): resync rank +
    // letter after reload/device switch/lost hint response instead
    // of leaving the player to re-buy them.
    (resp.hintedRanks || []).forEach((rank) => {
      const idx = Number(rank) - 1;
      if (state.question.items[idx]) state.hinted.add(idx);
    });
    if ((resp.hints || []).length) {
      const pendingId = readPendingHint(resp.roundId, q.id);
      if (pendingId) clearPendingHint(pendingId); // paid hint already in view: next tap must buy a new one
    }
    (resp.hints || [])
      .filter((h) => h && (!h.questionId || h.questionId === q.id) && h.rank)
      .forEach((h) => {
        state.hinted.add(Number(h.rank) - 1);
        appendHint(isEn()
          ? `Hint for rank #${h.rank}: distinctive letter “${h.firstLetter}” (-20 points)`
          : `تلميح لدرجة #${h.rank}: الحرف المميز «${h.firstLetter}» (-20 نقطة)`, true);
      });
    if (mode === 'solo' || mode === 'speed') {
      persistActiveRound(mode, resp.roundId, resp.expiresAt);
    }
    $('score-val').textContent = fmtNum(state.score); updateHintLabel();
    $('q-progress-text').textContent = `${state.found.size} / ${q.items.length}`;
    renderDots();
    renderLadder(false);
    if (mode === 'daily' && resp.dailyWindowId) {
      state.dailyWindowId = resp.dailyWindowId;
      state.dailyDate = resp.dailyWindowId.slice(0, 10);
      state.dailyQuestionId = q.id;
    }
    if (mode === 'solo' || mode === 'speed') markSeen(q.id, keepCombo); // resume/resync keeps recency order
    if (resp.serverNow) state.serverClockOffset = Number(resp.serverNow) - Date.now();
    if (mode === 'speed' && resp.expiresAt) {
      state.speedExpiresAt = Number(resp.expiresAt) || 0; // server time; survives stopSpeedTimer for gate persist/wait
      state.speedEndAt = resp.expiresAt - state.serverClockOffset;
      // Paint the corrected remaining time now (loadQuestion just
      // rendered a full 60s): no transition, no 200ms lag.
      const fill = $('speed-bar-fill');
      if (fill) { fill.style.transition = 'none'; renderSpeedTimer(state.speedEndAt - Date.now()); void fill.offsetWidth; fill.style.transition = ''; }
      else renderSpeedTimer(state.speedEndAt - Date.now());
    }
    if (mode === 'speed' && resp.skipsUsed != null && state.speedRun) {
      // Server skip budget is authoritative on resume/resync (a
      // skip in another tab / lost response used to leave this
      // tab offering skips the server would reject).
      state.speedRun.skipsUsed = Math.max(0, Number(resp.skipsUsed) || 0);
      const newQBtn = $('btn-new-q');
      if (newQBtn) newQBtn.textContent = skipLabel();
    }
    return q;
  }
  function resetRetentionCombo() {
    const ret = getRetention();
    if (ret && ret.resetCombo) ret.resetCombo();
    else if (ret && ret.onWrongAnswer) ret.onWrongAnswer(); // same combo reset
    state.combo = 0;
  }
  // Terminal/review state: guess/hint/surrender are dead once the round
  // is over — hide them like Daily does instead of leaving live-looking
  // controls that silently do nothing (solo keeps btn-new-q as escape).
  function hidePlayControls(includeNewQ = false) {
    const ids = ['guess-form', 'btn-hint', 'btn-reveal'];
    if (includeNewQ) ids.push('btn-new-q', 'speed-timer-wrap');
    ids.forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    window.__sullamInGame = false;
  }
  // Server round is gone (round_not_found: idle expiry/storage sweep).
  // Retrying the same round can never work and "check your internet"
  // is a lie — say so honestly and offer a clear escape (new
  // question/run or home) with the unconfirmed score NOT recorded.
  function handleDeadRound(reason) {
    const mode = state.mode;
    const deadRoundId = state.verifierRoundId || state.finishedRoundId || '';
    // Capture paint totals BEFORE clearing the slot / nulling the
    // run: the persisted gate record is the truth for a restored
    // gate, the live run for a mid-play death. (speedRun used to be
    // nulled before paint, so Golden always showed — or the current
    // question's fraction instead of the run total.)
    const persisted = deadRoundId ? readPersistedFinishPending(currentUid(), deadRoundId) : null;
    const run = state.speedRun;
    const speedFound = persisted && persisted.found != null ? persisted.found
      : (mode === 'speed' && run && !state.finishTotalsUnknown
        ? (Number(run.correctItems) || 0) + state.found.size : null);
    const speedQuestions = persisted && persisted.questions != null ? persisted.questions
      : (mode === 'speed' && run && !state.finishTotalsUnknown
        ? (Number(run.questionsDone) || 0) + 1 : null);
    const deadScore = persisted && persisted.score != null ? persisted.score
      : (state.finishScoreUnknown ? null : state.score);
    state.ladderRevealed = false; // dead round: answers were never revealed
    // Dead round will never record: debit XP credited for it
    // (in-memory tracker, or the persisted gate/active record when
    // this tab never held it — max, they are the same credit) and
    // roll back any Daily completion XP/streak it credited.
    {
      let activeXp = 0;
      try {
        const rec = JSON.parse(localStorage.getItem(activeRoundKey(currentUid())) || 'null');
        if (rec && rec.roundId === deadRoundId) activeXp = clampXpCredited(rec.xpCredited);
      } catch (e) {}
      state.roundXpCredited = Math.max(clampXpCredited(state.roundXpCredited),
        persisted ? clampXpCredited(persisted.xpCredited) : 0, activeXp);
      if (!state.dailyCompletionXpCredited && persisted && persisted.dailyXpAmount) {
        state.dailyCompletionXpCredited = {
          amount: clampXpCredited(persisted.dailyXpAmount),
          windowId: persisted.dailyXpWindowId || '', roundId: deadRoundId,
        };
      }
      if (!state.dailyStreakSnapshot && persisted && persisted.creditedDate) {
        state.dailyStreakSnapshot = {
          streak: Math.max(0, persisted.streakBefore || 0),
          bestStreak: Math.max(0, persisted.bestStreakBefore || 0),
          freezes: Math.max(0, persisted.freezesBefore || 0),
          lastDailyDate: persisted.lastDailyDateBefore || null,
          creditedDate: persisted.creditedDate,
          windowId: persisted.dailyXpWindowId || '', roundId: deadRoundId,
        };
      }
      debitRoundXpCredited();
      if (mode === 'daily') rollbackDailyCredited(deadRoundId, '');
      else { state.dailyCompletionXpCredited = null; state.dailyStreakSnapshot = null; }
    }
    clearPersistedFinishPending(deadRoundId);
    clearActiveRound(deadRoundId);
    clearPendingRecordSlot(deadRoundId, currentUid(), mode);
    { const sb = $('btn-share-result'); if (sb) sb.disabled = true; }
    state.active = false;
    state.verifierRoundId = ''; state.finishedRoundId = ''; state.resultToken = '';
    state.finishFailed = false; state.speedFinishFailed = false;
    state.speedExpiresAt = 0;
    speedFinishRetryPending = false; syncDiscardBtn();
    state.nextBusy = false; state.hintBusy = false; setGuessLocked(false);
    stopSpeedTimer();
    // 'finish_window': Golden finish arrived after the server's
    // 60-minute finish window with no token issued (round_finished)
    // — retrying can never land, same dead end as round_not_found,
    // but the honest reason is the missed window, not idling.
    toast(reason === 'finish_window'
      ? L('انتهت مهلة حفظ نتيجة الدقيقة الذهبية — نتيجتها ما انحسبت، ابدأ من جديد', 'The window to save your Golden Minute result has passed — it was not counted, please start again')
      : L('انتهت صلاحية هاي الجولة لأنها بقت بدون لعب فترة طويلة — نتيجتها ما انحسبت، ابدأ من جديد', 'This round expired after sitting idle too long — its result was not counted, please start again'));
    if (mode === 'daily') {
      state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
      hideDailyControls();
      // Attempt was consumed server-side; only paint today's done
      // view when the dead round IS today's window, else go home so
      // today can still be played.
      if (state.dailyWindowId === getDailyWindow().id) {
        showDailyAlreadyPlayed();
        notifyOtherFinishPending(); // another slot remains: next gate surfaces on Home/start
      } else { updateDailyCard(); showScreen('screen-home'); } // Home restore surfaces any next gate
      return;
    }
    if (mode === 'speed') { state.speedRun = null; hideDailyControls(); }
    else hidePlayControls(false);
    {
      const baseNote = reason === 'finish_window'
        ? { ar: 'انتهت مهلة حفظ النتيجة — ما انحسبت', en: 'The window to save this result has passed — it was not counted' }
        : { ar: 'انتهت صلاحية الجولة — النتيجة ما انحسبت', en: 'The round expired — the result was not counted' };
      const totalsNote = mode === 'speed' && speedFound != null && speedQuestions != null
        ? { ar: ` أكملت ${questionsPhraseIn(speedQuestions, false)} وجمعت ${answersPhraseIn(speedFound, false)}.`,
          en: ` You completed ${questionsPhraseIn(speedQuestions, true)} with ${answersPhraseIn(speedFound, true)}.` }
        : { ar: '', en: '' };
      // Another slot remains: its gate surfaces on Home/Next/start.
      const otherSlots = readFinishPendingSlots(currentUid()).length;
      const otherNote = otherSlots
        ? { ar: ' وعندك نتيجة ثانية ما انحسبت بعد — راح تظهر لك حتى تعيد حفظها أو تتجاهلها.',
          en: ' You also have another result that is not counted yet — it will appear so you can retry or discard it.' }
        : { ar: '', en: '' };
      setEndNote({ ar: baseNote.ar + totalsNote.ar + otherNote.ar,
        en: baseNote.en + totalsNote.en + otherNote.en });
    }
    setEndKicker({ ar: 'انتهت صلاحية الجولة', en: 'Round expired' });
    setEndTitle({ ar: 'ابدأ من جديد', en: 'Start again' });
    $('end-score').textContent = deadScore == null ? '—' : String(deadScore);
    $('end-found').textContent = mode === 'speed'
      ? (speedFound != null ? String(speedFound) : '—')
      : (persisted && persisted.found != null && persisted.total
        ? `${persisted.found}/${persisted.total}`
        : (state.question ? `${state.found.size}/${state.question.items.length}` : '—'));
    state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
    const next = $('btn-end-next');
    if (next) { next.disabled = false; next.textContent = mode === 'speed' ? 'جولة سرعة جديدة' : 'سؤال ثاني'; }
    ['btn-end-retry', 'btn-end-discard', 'btn-end-reveal'].forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    window.__sullamResultReview = true;
    $('modal-end').classList.remove('hidden');
  }
  // Completed Daily must not leave live-looking dead controls behind
  // (guess/hint/surrender do nothing once state.active=false).
  function hideDailyControls() {
    ['guess-form','btn-hint','btn-new-q','btn-reveal','speed-timer-wrap']
      .forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    window.__sullamInGame = false;
  }
  let lastAlreadyPlayedDone = null; // v146 language-toggle repaint
  let lastAlreadyPlayedKind = 'already'; // 'already' | 'finish' | 'open': only 'already' repaints the whole done view
  function rememberDailyDone(done, kind) {
    if (!done) return;
    lastAlreadyPlayedDone = done;
    lastAlreadyPlayedKind = kind || 'already';
  }
  function renderDailyShareCard(done, opts = {}) {
    const retCard = $('ret-result-card');
    if (!retCard || !done) return;
    retCard.innerHTML = '';
    const rawSlots = Array.isArray(done.slots) ? done.slots : [];
    const ret = getRetention();
    if (!ret || done.unknown) return;
    if (opts.requireSlots && !rawSlots.length) return;
    if (!rawSlots.length && typeof done.found !== 'number') return;
    // Reconcile grid vs server-confirmed count: the share text and
    // emoji grid must never contradict each other (8/10 over a
    // 6-green grid) or run short/long of the total.
    const total = Math.max(1, Math.min(10,
      typeof done.total === 'number' && done.total > 0 ? Math.round(done.total) : (rawSlots.length || 10)));
    const solved = Math.max(0, Math.min(total,
      typeof done.found === 'number' ? Math.round(done.found)
        : rawSlots.filter((x) => x === 'correct' || x === 'hint').length));
    let slots = rawSlots.slice(0, total);
    while (slots.length < total) slots.push('empty');
    const green = slots.filter((x) => x === 'correct' || x === 'hint').length;
    if (green !== solved) {
      const hintsKept = Math.min(solved, slots.filter((x) => x === 'hint').length);
      slots = Array.from({ length: total }, (_, i) =>
        i < hintsKept ? 'hint' : i < solved ? 'correct' : 'empty');
    }
    ret.renderResultCard('#ret-result-card', {
      challengeNumber: getDailyChallengeNumber(done.date || getDailyWindow().date),
      solvedCount: solved,
      total,
      slots,
      shareUrl: getCleanShareUrl(),
    });
    // Stale-window share card: retention's countdown targets the
    // NEXT midnight, but for a past window the new challenge is
    // already available — relabel instead of counting down to
    // tomorrow. Removing the span also stops its interval.
    const doneWindowId = done.windowId || (done.date ? `${done.date}-0` : '');
    if (doneWindowId && doneWindowId !== getDailyWindow().id) {
      const box = retCard.querySelector('.ret-countdown-box');
      if (box) {
        if (doneWindowId < getDailyWindow().id) {
          box.textContent = L('تحدي اليوم الجديد متاح هسة من الرئيسية',
            'Today’s new challenge is available now from Home');
        } else box.remove(); // future-dated record: no honest countdown
      }
    }
  }
  // Paint only (no toast): rerenderDynamic reuses this on a language
  // toggle, since #q-title is i18n-content-excluded and the note/pill
  // text nodes would otherwise keep the previous language.
  function paintDailyAlreadyPlayed(done) {
    const todayWin = getDailyWindow();
    // Server-reported window wins over the device clock (skewed
    // clocks painted the wrong day/board/countdown).
    const win = done && done.windowId
      ? { id: done.windowId, date: String(done.windowId).slice(0, 10), msUntilNext: dailyWindowMsUntilNext(done.windowId) }
      : todayWin;
    rememberDailyDone(done, 'already');
    state.mode = 'daily'; state.active = false; state.finishedRoundId = '';
    state.ladderRevealed = false; // done card owns the screen; ladder is cleared below
    window.__sullamInGame = false; window.__sullamResultReview = true; // reviewing today's result (v117)
    showScreen('screen-play');
    $('play-mode-pill').textContent = L('تحدي اليوم', 'Daily Challenge');
    $('q-title').textContent = (done && done.title) ? done.title : L('أكملت تحدي اليوم', 'Daily Challenge completed');
    if ($('ladder')) $('ladder').innerHTML = '';
    hideDailyControls();
    ['feedback-note','hint-box','wrong-wrap'].forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    $('daily-done-card').classList.remove('hidden');
    $('daily-done-score').textContent = done.score == null ? '—' : String(done.score);
    const note = $('daily-done-note');
    if (note) note.textContent = win.id !== todayWin.id
      ? L('محاولتك بهذا اليوم انحسبت. تحدي اليوم الجديد متاح من الرئيسية.',
          'Your attempt for that day counted. Today’s new challenge is available from Home.')
      : done.unknown
        ? L(`محاولتك اليوم انحسبت (يمكن من جهاز ثاني) ونتيجتها مو محفوظة على هذا الجهاز. يتجدد التحدي بعد ${formatDailyRenewal(win.msUntilNext)} منتصف الليل بتوقيت بغداد.`,
            `Your attempt today counted (maybe from another device) and its result is not saved on this device. The challenge renews in ${formatDailyRenewal(win.msUntilNext)} at midnight Baghdad time.`)
        : L(`يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — بعد ${formatDailyRenewal(win.msUntilNext)}.`,
            `A new question every day at midnight Baghdad time — in ${formatDailyRenewal(win.msUntilNext)}.`);
    $('daily-chart-holder').innerHTML = done.score == null ? '' : buildDailyChart(done.score);
    // Share card must be today's or nothing: yesterday's card used to
    // survive this paint (loadQuestion clears it, this path did not).
    // needsRecord/already-recorded recovery lands here with local
    // slots — render today's card from them; unknown/other-device
    // (no slots) or a stale-window record leaves it cleared.
    const isToday = done.windowId ? done.windowId === todayWin.id : done.date === todayWin.date;
    if (isToday) renderDailyShareCard(done, { requireSlots: true });
    else { const retCard = $('ret-result-card'); if (retCard) retCard.innerHTML = ''; }
    renderDailyLeaderboardCard(done);
  }
  function showDailyAlreadyPlayed(serverWindowId) {
    // Server says this window is consumed (maybe finished on another
    // device / response was lost): show done state + leaderboard instead
    // of a dead-end toast. Local record may not exist on this device.
    // The server's window id is authoritative over the device clock.
    const win = getDailyWindow();
    const local = getDailyDone();
    const done = (local && (!serverWindowId || local.windowId === serverWindowId)) ? local
      : { windowId: serverWindowId || win.id, date: String(serverWindowId || win.id).slice(0, 10), score: null, found: 0, total: 10, slots: [], unknown: true };
    paintDailyAlreadyPlayed(done);
    toast(done.unknown
      ? L('أكملت تحدي اليوم — محاولتك انحسبت، يتجدد منتصف الليل', 'Daily Challenge done — your attempt counted, renews at midnight')
      : L('أكملت تحدي اليوم — يتجدد منتصف الليل', 'Daily Challenge done — renews at midnight'));
  }
  async function startServerRound(mode, opts = {}) {
    if (finishGateBlocked()) return false; // v137
    if (state.startBusy) return false;
    if (mode === 'speed') {
      // An expired-but-unfinished Golden run converts to its
      // finish gate; starting must not silently replace it.
      recoverActiveRound();
      if (state.speedFinishFailed || state.finishFailed) return false;
      try {
        const uid0 = currentUid();
        const rec = uid0 ? JSON.parse(localStorage.getItem(activeRoundKey(uid0)) || 'null') : null;
        const correctedNow = Date.now() + Math.max(-2 * 86400000, Math.min(2 * 86400000,
          Number(state.serverClockOffset) || 0));
        if (rec && rec.mode === 'speed' && Number(rec.expiresAt) > 0
            && correctedNow > Number(rec.expiresAt) + 2000
            && !isRoundDiscarded(rec.roundId, uid0) && !isRoundRecorded(rec.roundId)) {
          state.mode = 'speed'; state.verifierRoundId = rec.roundId;
          state.speedExpiresAt = Number(rec.expiresAt) || 0;
          // Expired with no server view: unknown score/totals,
          // never the previous round's stale state in the gate.
          state.score = 0;
          state.finishScoreUnknown = true;
          state.finishTotalsUnknown = true;
          state.question = null;
          state.found = new Set(); state.hinted = new Set(); state.wrongGuesses = new Set();
          state.speedRun = null;
          state.roundXpCredited = clampXpCredited(rec.xpCredited); // tracker rides into the gate slot
          persistFinishPending('speed', rec.roundId, { expiresAt: Number(rec.expiresAt) || 0 });
          clearActiveRound(rec.roundId, uid0);
          restoreFinishPendingGate();
          return false;
        }
      } catch (e) {}
    }
    const startToken = {};
    state.startBusy = startToken; // token: an abandoned start's finally must not clear a newer start's flag
    setStartControlsLocked(true); // old round still painted: its guess/hint/surrender/new-q are dead until the start settles
    const gen = state.sessionGen;
    try {
      const resp = await window.SullamVerifier.start({
        mode,
        lang: isEn() ? 'en' : 'ar',
        category: state.category,
        excludeIds: excludeIdsPayload(mode), // v135 wider solo exclusion; v136 body-capped
        // Discarded Daily roundIds: the worker must skip these in
        // its recovery scan or a discarded unrecorded Daily blocks
        // every new Daily for up to 7 days.
        ...(mode === 'daily'
          ? { discardedRoundIds: readDiscardedRounds(currentUid()).map((d) => d.roundId).slice(-20) }
          : {}),
      });
      if (gen !== state.sessionGen) return false; // signed out / switched mid-start
      if (mode === 'daily' && resp.roundId && isRoundDiscarded(resp.roundId)) {
        // Worker returned a locally-discarded recovery round (it
        // has not excluded it): retry once for today's window
        // instead of dropping to Home every tap; never loop.
        if (!opts.discardedRetried) {
          state.startBusy = false;
          return await startServerRound('daily', { discardedRetried: true });
        }
        toast(L('عندك نتيجة تحدي سابقة تجاهلتها وما انحسبت — إذا بقى التحدي مقفل حاول باجر', 'A previous Daily result you discarded was not counted — if the challenge stays locked, try tomorrow'));
        updateDailyCard(); showScreen('screen-home');
        return false;
      }
      if (mode === 'speed') {
        state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0, skipsUsed: Number(resp.skipsUsed) || 0 };
        state.score = 0;
      }
      applyServerView(resp, mode);
      // v178: a round just started from the server — a stale
      // titles-failure banner must not sit above the live Daily
      // question claiming questions are unavailable.
      { const b = $('data-error-banner'); if (b) b.classList.add('hidden'); }
      if (resp.resumed && (mode === 'solo' || mode === 'speed')) {
        // Resume after refresh/sign-out: restore the XP debit
        // tracker persisted with the active record (applyServerView
        // max-merges it back, so the stored total survived).
        try {
          const rec = JSON.parse(localStorage.getItem(activeRoundKey(currentUid())) || 'null');
          if (rec && rec.roundId === resp.roundId) {
            state.roundXpCredited = Math.max(clampXpCredited(state.roundXpCredited),
              clampXpCredited(rec.xpCredited));
            persistActiveRound(mode, resp.roundId, resp.expiresAt);
          }
        } catch (e) {}
      }
      if (mode === 'speed' && resp.resumed) {
        // Seed run totals when the worker sends them; otherwise mark
        // them unknown instead of painting reset 0/0 totals as fact.
        if (Number.isFinite(Number(resp.questionsDone)) && Number.isFinite(Number(resp.correctItems))) {
          state.speedRun.questionsDone = Number(resp.questionsDone);
          state.speedRun.correctItems = Number(resp.correctItems);
        } else state.finishTotalsUnknown = true;
      }
      if (mode === 'solo') markSeen(resp.question.id); // v136 reorder to end
      if (mode === 'daily' && resp.recovery && !resp.needsFinish && !resp.needsRecord) {
        // Cross-midnight recovery of an UNFINISHED yesterday Daily:
        // its window has ended, so finish/record it now instead of
        // painting a playable-looking expired round.
        toast(L(`لقينا تحدي ${String(resp.dailyWindowId || '').slice(0, 10)} ما مكتمل — نحسب نتيجته هسة، وتحدي اليوم بعده متاح`, `Found the unfinished Daily from ${String(resp.dailyWindowId || '').slice(0, 10)} — counting it now; today's challenge is still available`));
        await finishServerRound(state.found.size >= state.question.items.length);
        return true;
      }
      if (resp.needsFinish || resp.needsRecord) {
        // Daily recovery (v108/v110): done in an earlier session but
        // /finish or the recording/board submit never landed. Re-finish
        // now (idempotent) so result, board entry and streak recover.
        // Skip only when this device already recorded + submitted it.
        const localDone = getDailyDone();
        const recorded = isRoundRecorded(resp.roundId);
        if (resp.needsRecord && localDone && localDone.submittedLb
            && (localDone.windowId === resp.dailyWindowId || localDone.roundId === resp.roundId)
            && (recorded || localDone.recorded === true)) { // same window only: a different day's done record must not skip this recovery
          showDailyAlreadyPlayed();
        } else {
          await finishServerRound(state.found.size >= state.question.items.length);
        }
      }
      return true;
    } catch (e) {
      if (gen !== state.sessionGen) return false;
      const code = e && e.code;
      // v178: one automatic retry on transient server failure
      // (cold bank load / claim DO hiccup). Start is idempotent:
      // solo/golden resume the live round, Daily resumes its
      // claim — a lost first response cannot double-mint.
      if ((opts.serverRetried || 0) < 2 && (['bank_unavailable', 'internal',
        'solo_claim_unavailable', 'daily_claim_unavailable',
        'rate_unavailable', 'verifier_timeout', 'verifier_network']
        .includes(code) || (e && e.status >= 500))) {
        state.startBusy = false;
        await new Promise((r) => setTimeout(r, 1500));
        if (gen !== state.sessionGen) return false;
        return await startServerRound(mode, { ...opts, serverRetried: (opts.serverRetried || 0) + 1 });
      }
      if (code === 'daily_window_expired' && mode === 'daily' && !opts.dailyWindowRetried) {
        // v145: midnight crossed mid-start (worker refuses to init a
        // round for the ended window) — retry once so the player
        // lands in the new window instead of a dead-end error.
        // Release startBusy first or the retry bounces off its own
        // guard; await it so this finally cannot clear the retry's flag.
        state.startBusy = false;
        return await startServerRound('daily', { dailyWindowRetried: true });
      }
      if (code === 'daily_window_expired') {
        // Retry already spent and the window rolled again: say so
        // honestly (not a generic network error) and repaint the card.
        toast(L('انتهى تحدي اليوم عند منتصف الليل وما قدرنا نبدي تحدي اليوم الجديد — حاول مرة ثانية', 'The Daily window rolled over at midnight and we could not start the new day’s challenge — please try again'));
        updateDailyCard();
      }
      else if (code === 'already_played') showDailyAlreadyPlayed(e.data && e.data.dailyWindowId);
      else if (code === 'speed_active' && mode === 'speed' && !opts.speedActiveRetried
          && !(Number(e.data && e.data.retryAfterMs) > 5000)) {
        // One-active Golden: the winning tab has not finished init
        // yet — one short retry lands on its resumed run. A long
        // retryAfterMs is a real wait: surface it, don't spin.
        state.startBusy = false;
        await new Promise((r) => setTimeout(r, 900));
        if (gen !== state.sessionGen) return false;
        return await startServerRound('speed', { speedActiveRetried: true });
      }
      else if (code === 'speed_active') toast(verifierErrorText(code, e.data));
      else if (code === 'registered_only') {
        const mp = window.SullamMultiplayer;
        // A verified account told registered_only = token downgrade,
        // not an unverified email: say so instead of misdirecting.
        if (mp && mp.isRegistered && mp.isRegistered()) toast(verifierErrorText('auth_required'));
        else toast(mp && !mp.isGuest() ? L('أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم', 'Verify your email from the message we sent you to play the Daily Challenge') : L('لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم', 'Sign in with email to play the Daily Challenge'));
      }
      else if (code === 'no_questions' && mode === 'daily' && getDailyDone()) {
        // Empty pool in this language must not block reviewing a
        // Daily already claimed/finished in the other language.
        paintDailyAlreadyPlayed(getDailyDone());
      }
      else if (code === 'no_questions') toast(mode === 'daily'
        ? L('لا يوجد سؤال لتحدي اليوم بهاي اللغة حالياً', 'No Daily Challenge question in this language right now')
        : L('لا توجد أسئلة بهذا القسم حالياً', 'No questions in this category right now'));
      else toast(verifierErrorText(code));
      return false;
    } finally { if (state.startBusy === startToken) { state.startBusy = false; setStartControlsLocked(false); } } // fail: old round playable again; success: new round's controls enable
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
        state.ladderRevealed = true;
        renderLadder(true);
        const b = $('btn-end-reveal'); if (b) b.classList.add('hidden');
        toast(L('انكشفت الإجابات', 'Answers revealed'));
        return true;
      }
      toast(L('الكشف غير متاح بعد — كمّل الجولة أو استسلم حتى تنكشف الإجابات', 'Reveal is not available yet — finish the round or surrender to reveal the answers'));
    } catch (e) { toast(`تعذر كشف الإجابات (${(e && e.code) || 'network'}) — حاول مرة ثانية`); }
    finally { if (state.revealBusyForRound === roundId) state.revealBusyForRound = ''; }
    return false;
  }
  function setFinishFailedUI(failed) {
    state.finishFailed = Boolean(failed);
    state.finishFailedMode = failed ? state.mode : ''; // retry after Home must record under the round's own mode
    if (failed) persistFinishPending(state.mode, state.verifierRoundId || state.finishedRoundId || '');
    else clearPersistedFinishPending(state.finishedRoundId || state.verifierRoundId || ''); // recorded: gate done
    if (failed) window.__sullamResultReview = true; // unrecorded result on screen: SW reload must not yank retry/discard (v117)
    const next = $('btn-end-next'); if (next) next.disabled = Boolean(failed);
    const retry = $('btn-end-retry'); if (retry) retry.classList.toggle('hidden', !failed);
    // Discard serves both failure kinds (v145 Golden included); the
    // Golden retry is btn-end-next, so Next stays enabled for it.
    const discard = $('btn-end-discard'); if (discard) discard.classList.toggle('hidden', !(failed || state.speedFinishFailed));
    const shareBtn2 = $('btn-share-result'); if (shareBtn2) shareBtn2.disabled = Boolean(failed || state.speedFinishFailed);
    syncDiscardBtn();
    if (failed) hidePlayControls(state.mode === 'speed'); // guess/hint/surrender are dead until retry/discard resolves
  }
  async function finishServerRound(won, opts = {}) {
    const roundId = state.verifierRoundId || state.finishedRoundId;
    if (!roundId) { finishRound(won, opts); return; }
    if (state.finishBusy) return;
    const finishToken = {};
    state.finishBusy = finishToken; // token: a stale account's finally must not clear a newer retry's flag
    syncDiscardBtn(); // Discard disabled while a retry finish is in flight
    const wasFinishFailed = state.finishFailed; // retry-after-Home: active was cleared, result must still record
    const retryMode = state.finishFailedMode || '';
    const gen = state.sessionGen;
    // Resolved in another tab (discarded tombstone / recorded /
    // known slot cleared): never retry or record it here.
    const staleAtStart = finishAbortReason(roundId);
    if (staleAtStart) {
      if (state.finishBusy === finishToken) state.finishBusy = false;
      dropStaleFinishGate(staleAtStart);
      return;
    }
    // Persist from the FIRST finish attempt, not only on failure:
    // Home/Back/sign-out/tab-close mid-finish then restores the
    // retry/discard gate for this uid instead of losing the result.
    // Success clears it (setFinishFailedUI(false)); reveal_locked
    // clears it in the catch (round still playable, no gate owed).
    persistFinishPending(retryMode || state.mode, roundId);
    try {
      const resp = await window.SullamVerifier.finish(roundId, true);
      if (gen !== state.sessionGen) return; // session changed: never credit/resurrect
      if (state.verifierRoundId && state.verifierRoundId !== roundId) return; // a newer round started meanwhile
      // Discarded/recorded/cleared in another tab while this finish
      // was in flight: the server answer must not record here.
      const staleAfterFinish = finishAbortReason(roundId);
      if (staleAfterFinish) { dropStaleFinishGate(staleAfterFinish); return; }
      if (!state.question && wasFinishFailed) {
        // Restored gate after sign-out/sign-in: only roundId+mode
        // survived. Rebuild enough of the round from the server
        // payload (mode/total/window/questionId) for finishRound to
        // paint and RECORD; without this it early-returned on
        // !active after the gate had already been cleared.
        const result = resp.result || {};
        const total = Math.max(1, Number(result.total) || (resp.items && resp.items.length) || 10);
        const items = Array.from({ length: total }, (_, i) => {
          const it = (resp.items || []).find((x) => x && x.rank === i + 1) || {};
          return { rank: i + 1, name: it.name || '', aliases: [], fact: it.fact || '' };
        });
        if (result.mode === 'solo' || result.mode === 'daily') state.mode = result.mode;
        else if (retryMode === 'solo' || retryMode === 'daily') state.mode = retryMode;
        state.question = {
          id: String(result.questionId || ''),
          // Restored category (persisted with the gate), never a
          // hardcoded/default or previous account's category: Next
          // after this success must stay in the round's category.
          category: /^[A-Za-z0-9_-]{1,40}$/.test(String(result.category || ''))
            ? String(result.category) : (state.category || 'gen'),
          title: state.mode === 'daily' ? 'تحدي اليوم' : 'اللعب الفردي',
          items, validPool: [],
        };
        if (state.mode === 'solo') state.category = state.question.category;
        state.found = new Set(); state.hinted = new Set();
        if (state.mode === 'daily' && result.dailyWindowId) {
          state.dailyWindowId = result.dailyWindowId;
          state.dailyDate = String(result.dailyWindowId).slice(0, 10);
          state.dailyQuestionId = state.question.id;
          // Seed found/hinted from this device's same-round daily
          // record so slots/share stay truthful when it exists.
          try {
            const prev = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
            if (prev && (prev.roundId === roundId || prev.windowId === result.dailyWindowId)
                && Array.isArray(prev.slots)) {
              prev.slots.forEach((slot, i) => {
                if (slot === 'correct' || slot === 'hint') state.found.add(i);
                if (slot === 'hint') state.hinted.add(i);
              });
            }
          } catch (e) {}
        }
      }
      if (resp.items && state.question) {
        resp.items.forEach((it) => { const slot = state.question.items[it.rank - 1]; if (slot) { slot.name = it.name; slot.fact = it.fact || ''; } });
      }
      // Server found count is authoritative. A lost guess response
      // can leave state.found behind; won/end-found/record and the
      // review ladder must follow the server, not the stale count.
      const totalItems = state.question ? state.question.items.length : 0;
      const rawFound = resp.found != null ? resp.found : (resp.result && resp.result.found);
      const serverFound = (rawFound != null && Number.isFinite(Number(rawFound)))
        ? Math.max(0, totalItems ? Math.min(totalItems, Math.round(Number(rawFound))) : Math.round(Number(rawFound)))
        : null;
      if (state.question && (Array.isArray(resp.foundItems) || Array.isArray(resp.foundRanks))) {
        // Worker sends foundItems/foundRanks: sync the ladder's
        // found set before finishRound paints it, so a found answer
        // never renders as Missed/hidden (lost guess response,
        // restored gate with an empty local set).
        state.found = new Set();
        (resp.foundItems || []).forEach((fi) => {
          if (!fi || !fi.rank) return;
          const idx = fi.rank - 1;
          if (state.question.items[idx]) {
            if (fi.name) state.question.items[idx].name = fi.name;
            if (fi.fact) state.question.items[idx].fact = fi.fact;
            state.found.add(idx);
          }
        });
        (resp.foundRanks || []).forEach((rank) => {
          const idx = Number(rank) - 1;
          if (state.question.items[idx]) state.found.add(idx);
        });
        (resp.hintedRanks || []).forEach((rank) => {
          const idx = Number(rank) - 1;
          if (state.question.items[idx]) state.hinted.add(idx);
        });
        renderDots();
      }
      if (serverFound != null && totalItems) $('q-progress-text').textContent = `${serverFound} / ${totalItems}`;
      const serverWon = serverFound != null ? derivedWon(serverFound) : won;
      if (typeof resp.score === 'number') state.score = resp.score;
      state.finishScoreUnknown = false; state.finishTotalsUnknown = false; // server confirmed the result
      state.resultToken = resp.resultToken || '';
      state.finishedRoundId = roundId;
      state.verifierRoundId = '';
      // Mark recorded only once recordResult confirms (finishRound passes
      // recordRoundId); a failed RTDB write stays retryable via the
      // pending-record queue in multiplayer.js.
      const alreadyRecorded = isRoundRecorded(roundId);
      if (alreadyRecorded) opts = { ...opts, noRecord: true };
      const revealed = resp.revealed !== false && Boolean(resp.items && resp.items.length);
      const keepHidden = false;
      const noReveal = !revealed;
      setFinishFailedUI(false);
      if (noReveal && opts.revealed) toast(L('انتهت الجولة بدون كشف الإجابات — نقاط اللي لقيتها بس تنحسب', 'Round ended without revealing answers — only found points count'));
      if (!state.active && keepHidden) { state.ladderRevealed = false; renderLadder(false); const b = $('btn-end-reveal'); if (b) b.classList.remove('hidden'); return; }
      // Retry-after-Home/Back: btn-end-home/confirmAbandon set
      // active=false while finishFailed (the gate keeps roundId+flag
      // for retry/discard), and finishRound early-returns on
      // !active — a successful retry used to record nothing.
      // Restore active (+mode, if Home overwrote it) for this
      // confirmed finish only. Discard bumps sessionGen and clears
      // the round, so it can never reach here; the gate still
      // blocks every new round until retry succeeds or Discard.
      if (wasFinishFailed && state.question) {
        if (state.mode !== 'solo' && state.mode !== 'daily' && (retryMode === 'solo' || retryMode === 'daily')) state.mode = retryMode;
        if (state.mode === 'solo' || state.mode === 'daily') state.active = true;
      }
      clearActiveRound(roundId);
      // Restored-gate success from Home: show the play screen so
      // «مراجعة السُلَّم» actually reaches the ladder.
      if (wasFinishFailed && currentScreen !== 'screen-play') showScreen('screen-play');
      finishRound(serverWon, { ...opts, keepHidden, noReveal, recordRoundId: roundId, serverFound });
      { const sb = $('btn-share-result'); if (sb) sb.disabled = false; }
      notifyOtherFinishPending(); // another slot remains: next gate surfaces on Home/Next/start
    } catch (e) {
      if (gen !== state.sessionGen) return;
      if (state.verifierRoundId && state.verifierRoundId !== roundId) return; // stale round error
      const staleOnError = finishGateStaleReason(roundId);
      if (staleOnError) { dropStaleFinishGate(staleOnError); return; } // resolved cross-tab: no gate re-persist
      if (e && e.code === 'round_not_found' && !opts.deadRetried && currentUid()) {
        // Possible token downgrade (signed-in request sent as guest
        // mismatches the round owner): one retry with a fresh token
        // before declaring the round dead and clearing its gate.
        if (state.finishBusy === finishToken) state.finishBusy = false;
        if (await tokenDowngradeSuspect()) {
          toast(verifierErrorText('auth_required'));
          setFinishFailedUI(true);
          $('modal-end').classList.remove('hidden');
          return;
        }
        return finishServerRound(won, { ...opts, deadRetried: true });
      }
      else if (e && e.code === 'round_not_found') handleDeadRound(); // gone for good: honest escape, never a retry-forever gate
      else if (e && e.code === 'reveal_locked') {
        // Round still playable: the first-attempt persist must not
        // leave a gate behind for a result that was never finished.
        if (!wasFinishFailed) clearPersistedFinishPending(roundId);
        toast(L('الكشف غير متاح بعد — كمّل الجولة أو استسلم حتى تنكشف الإجابات', 'Reveal is not available yet — finish the round or surrender to reveal the answers'));
      }
      else {
        // Keep roundId, block Next: retry or explicitly discard, so a
        // server-committed finish is never silently abandoned.
        state.verifierRoundId = state.verifierRoundId || roundId;
        toast(`${verifierErrorText(e && e.code)} — ${L('اضغط «إعادة إنهاء الجولة» أو «تجاهل النتيجة»', 'press “Retry finishing” or “Discard result”')}`);
        setFinishFailedUI(true);
        // Fresh kicker/title/note: never leave a previous round's
        // win/Golden text over an unrecorded result.
        setEndKicker({ ar: 'تعذر إنهاء الجولة', en: 'Could not finish the round' });
        setEndTitle({ ar: 'النتيجة ما انحسبت بعد', en: 'Your result is not counted yet' });
        setEndNote({ ar: 'ما تأكد حفظ نتيجتك من السيرفر — اضغط «إعادة إنهاء الجولة» حتى تنحسب، أو «تجاهل النتيجة» حتى تلغيها نهائياً.',
          en: 'Your result was not confirmed by the server — press “Retry finishing” so it counts, or “Discard result” to drop it for good.' });
        $('modal-end').classList.remove('hidden');
        // Restored gate re-fail: paint the persisted score (or —
        // when the record never stored one), never a reset 0.
        $('end-score').textContent = state.finishScoreUnknown ? '—' : String(state.score);
        if (state.question) $('end-found').textContent = `${state.found.size}/${state.question.items.length}`;
      }
    } finally {
      if (state.finishBusy === finishToken) state.finishBusy = false;
      syncDiscardBtn();
    }
  }
  async function finishServerSpeed(attempt = 0, notExpiredWaits = 0) {
    const roundId = state.verifierRoundId;
    if (!roundId) { finishSpeedRun({ serverDone: true }); return; }
    if (state.speedFinishBusy) return;
    const speedFinishToken = {};
    state.speedFinishBusy = speedFinishToken; // token: a stale account's settle must not clear a newer retry's flag
    syncDiscardBtn(); // Discard disabled while a Golden retry is in flight
    const gen = state.sessionGen;
    // Resolved in another tab (discarded/recorded/cleared): never
    // retry or record it here.
    const staleAtStart = finishAbortReason(roundId);
    if (staleAtStart) {
      if (state.speedFinishBusy === speedFinishToken) state.speedFinishBusy = false;
      dropStaleFinishGate(staleAtStart);
      return;
    }
    // Persist from the FIRST finish attempt (score + run totals),
    // not only after the auto-retries exhaust ~12s later:
    // Home/Back/sign-out/tab-close during the retries or the
    // round_not_expired wait then restores the gate for this uid
    // instead of silently losing the result. Success/dead-round
    // clears it.
    persistFinishPending('speed', roundId);
    try {
      const resp = await window.SullamVerifier.finish(roundId, true);
      // v136 stale-round guard: a newer round/session owns the screen;
      // never paint or record this round's result over it.
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) {
        if (state.speedFinishBusy === speedFinishToken) state.speedFinishBusy = false;
        syncDiscardBtn(); return;
      }
      // Discarded/recorded/cleared cross-tab while in flight: the
      // server answer must not record here.
      const staleAfterFinish = finishAbortReason(roundId);
      if (staleAfterFinish) {
        if (state.speedFinishBusy === speedFinishToken) state.speedFinishBusy = false;
        dropStaleFinishGate(staleAfterFinish);
        return;
      }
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
      state.finishedRoundId = roundId;
      state.verifierRoundId = '';
      state.nextBusy = false; setGuessLocked(false); // v136 run over: release any next-retry hold
      const alreadyRecorded = isRoundRecorded(roundId);
      state.speedFinishFailed = false;
      state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
      state.speedExpiresAt = 0;
      clearPersistedFinishPending(roundId); // recorded/confirmed: gate done
      if (state.speedFinishBusy === speedFinishToken) state.speedFinishBusy = false;
      syncDiscardBtn();
      // Already recorded (e.g. lost finish response, retried): still
      // open the end modal with the server result — never a dead
      // screen — but do not record it a second time.
      clearActiveRound(roundId);
      finishSpeedRun({ serverDone: true, recordRoundId: roundId, noRecord: alreadyRecorded, alreadyRecorded });
      { const sb = $('btn-share-result'); if (sb) sb.disabled = false; }
      notifyOtherFinishPending(); // another slot remains: next gate surfaces on Home/Next/start
    } catch (e) {
      if (state.speedFinishBusy === speedFinishToken) state.speedFinishBusy = false;
      syncDiscardBtn();
      if (gen !== state.sessionGen) return;
      if (state.verifierRoundId !== roundId) return; // v136 stale round error
      const staleOnError = finishGateStaleReason(roundId);
      if (staleOnError) { dropStaleFinishGate(staleOnError); return; } // resolved cross-tab: no retry/gate re-persist
      // Server early-finish gate (v118): run not over yet (e.g. next
      // question failed early) — wait out the clock, then finish.
      // The gate record was persisted at the first attempt, so
      // leaving during this wait restores it instead of losing it.
      // Wait derives from the server expiry (error payload, else
      // the persisted gate record, else live state) minus the clock
      // offset — a restored/Home gate has speedEndAt zeroed, and
      // the old 500ms floor spun finish calls for up to 60s,
      // burning the rate bucket. Unknown/past expiry backs off
      // 5s→15s, and waits are capped: after 6 the manual
      // retry/discard gate takes over instead of looping.
      if (e && e.code === 'round_not_expired') {
        const data = (e && e.data) || {};
        if (Number.isFinite(Number(data.serverNow)) && Number(data.serverNow) > 0) {
          state.serverClockOffset = Number(data.serverNow) - Date.now();
        }
        const persisted = readPersistedFinishPending(currentUid(), roundId);
        const expiresAt = (Number(data.expiresAt) > 0 ? Number(data.expiresAt) : 0)
          || (persisted && persisted.expiresAt ? persisted.expiresAt : 0)
          || (Number(state.speedExpiresAt) > 0 ? Number(state.speedExpiresAt) : 0)
          || (state.speedEndAt > 0 ? state.speedEndAt + (Number(state.serverClockOffset) || 0) : 0);
        if (expiresAt > 0) {
          state.speedExpiresAt = expiresAt;
          state.speedEndAt = expiresAt - (Number(state.serverClockOffset) || 0);
          persistFinishPending('speed', roundId, { expiresAt });
        }
        if (notExpiredWaits < 6) {
          const derivedMs = expiresAt > 0
            ? expiresAt - (Number(state.serverClockOffset) || 0) - Date.now() + 300 : 0;
          // A Golden run is 60s: a derived wait beyond ~70s is a
          // bogus/skewed expiry, not a real one — back off instead
          // of parking Discard behind a long auto-retry wait.
          const waitMs = derivedMs > 0 && derivedMs <= 70000
            ? Math.max(derivedMs, 1000)
            : Math.min(5000 * (notExpiredWaits + 1), 15000);
          scheduleSpeedFinishRetry(gen, roundId, waitMs, attempt, notExpiredWaits + 1);
          return;
        }
        attempt = 99; // waits exhausted: fall through to the manual gate below, no generic auto-retry
      }
      if (e && e.code === 'round_not_found' && attempt < 90 && currentUid()) {
        // Token-downgrade suspect: retry once before dead-round
        // clears the gate (see finishServerRound).
        if (await tokenDowngradeSuspect()) {
          state.speedFinishFailed = true;
          persistFinishPending('speed', roundId);
          toast(verifierErrorText('auth_required'));
          if (!state.speedRun) state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0 };
          finishSpeedRun({ serverDone: true, noRecord: true, unconfirmed: true, unknownTotals: state.finishTotalsUnknown });
          return;
        }
        scheduleSpeedFinishRetry(gen, roundId, 600, 90, notExpiredWaits);
        return;
      }
      if (e && e.code === 'round_not_found') { handleDeadRound(); return; } // gone for good: retrying finish can never land
      // Finish window passed (>60m after expiry, no token issued):
      // the server will only ever answer round_finished until the
      // round is swept — generic retries + a re-persisted gate can
      // never succeed, so take the dead-round escape now (honest
      // toast, pending/gate cleared) instead of trapping the player.
      if (e && e.code === 'round_finished') { handleDeadRound('finish_window'); return; }
      // Fail CLOSED: never record the client-side score. Keep the round
      // and retry; the result only counts once the server confirms it.
      if (attempt < 3) {
        toast(L('تعذر حفظ نتيجة الدقيقة الذهبية — نعيد المحاولة...', 'Could not save your Golden Minute result — retrying...'));
        scheduleSpeedFinishRetry(gen, roundId, 2000 * (attempt + 1), attempt + 1, notExpiredWaits); // auto-retry counts as in flight for Discard
        return;
      }
      state.speedFinishFailed = true;
      persistFinishPending('speed', roundId);
      state.nextBusy = false; setGuessLocked(false); // v136
      toast(L('تعذر حفظ النتيجة — اضغط «إعادة حفظ النتيجة» حتى نعيد المحاولة أو «تجاهل النتيجة»، نتيجتك ما انحسبت بعد', 'Could not save your result — press “Save result again” to retry or “Discard result”; it is not counted yet'));
      // v148: tracked run (completed questions only) is preserved
      // across retries by finishSpeedRun; the fallback starts at 0
      // because finishSpeedRun adds the current found set once —
      // seeding correctItems with state.found.size double-counted it.
      if (!state.speedRun) state.speedRun = { usedIds: new Set(), questionsDone: 0, correctItems: 0, level: 0 };
      finishSpeedRun({ serverDone: true, noRecord: true, unconfirmed: true, unknownTotals: state.finishTotalsUnknown });
      syncDiscardBtn();
    }
  }
  function setGuessLocked(locked) {
    const inp = $('guess-input'); const btn = $('btn-guess');
    if (inp) { inp.readOnly = Boolean(locked); inp.setAttribute('aria-disabled', locked ? 'true' : 'false'); }
    if (btn) btn.disabled = Boolean(locked);
  }
  // While a round start (سؤال غيره / daily / golden) is in flight the
  // OLD round is still painted: disable its guess/hint/surrender/
  // new-q so nothing lands on the round being replaced. Unlocking
  // restores the old round when the start fails and enables the new
  // round's controls when it succeeds (loadQuestion paints them
  // locked while startBusy). Handlers also guard on startBusy for
  // keyboard/programmatic paths a disabled button cannot stop.
  function setStartControlsLocked(locked) {
    if (locked) setGuessLocked(true);
    else if (!state.nextBusy) setGuessLocked(false); // a Golden-next hold keeps its own lock
    const reveal = $('btn-reveal'); if (reveal) reveal.disabled = Boolean(locked);
    const newQ = $('btn-new-q'); if (newQ) newQ.disabled = Boolean(locked);
    updateHintLabel(); // hint disabled follows startBusy/hintBusy/nextBusy/cap
  }
  // v148: mirror the worker's advanceSpeedQuestion totals on the
  // client during a server Golden run — speedRun was initialised at
  // start and never updated, so a failed /finish painted totals for
  // the last question only. Fold the completed question exactly
  // once: a resync of the SAME question (question_not_done) folds
  // nothing, and foldedQuestionId stops a repeated advance signal
  // for one question double-counting its found set. The current
  // question's found stays in state.found (added once at finish),
  // matching the worker's correctItems + p.found definition; a
  // confirmed finish still overwrites these with server totals.
  function trackServerSpeedAdvance(nextQuestionId) {
    const run = state.speedRun;
    if (!run) return;
    const curId = state.question && state.question.id;
    if (nextQuestionId && curId && nextQuestionId === curId) return;
    if (curId && run.foldedQuestionId === curId) {
      state.found = new Set(); // already folded: never re-add at finish
      return;
    }
    run.questionsDone = (Number(run.questionsDone) || 0) + 1;
    run.correctItems = (Number(run.correctItems) || 0) + state.found.size;
    run.level = Math.min(2, Math.floor(run.correctItems / 10));
    if (curId) run.foldedQuestionId = curId;
    // Clear after the fold: resync-expiry / stale_question paths
    // finish WITHOUT painting the next question, and finish
    // totals add state.found on top of correctItems — leaving it
    // double-counted the folded question. Paths that do paint
    // re-seed found from the server view (applyServerView).
    state.found = new Set();
  }
  async function serverNextSpeed(attempt = 0, skip = false) {
    if (attempt === 0 && (!state.active || state.speedFinishFailed || state.finishFailed)) {
      if (state.speedFinishFailed || state.finishFailed) finishGateBlocked();
      return; // a finished/failed run must never be resurrected by Skip/next
    }
    if (state.nextBusy && attempt === 0) return;
    state.nextBusy = true;
    setGuessLocked(true); // no guess into the finished question while next loads
    const gen = state.sessionGen;
    const roundId = state.verifierRoundId;
    try {
      const resp = await window.SullamVerifier.next(roundId, state.question && state.question.id, skip);
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) { state.nextBusy = false; setGuessLocked(false); return; }
      state.nextBusy = false;
      // v148: the server already folded the completed question into
      // its run totals — mirror that before any finish, including
      // the late-next expiry path below, where the new question is
      // never painted: clear the old found set there so the folded
      // items are not added a second time at finish.
      if (skip) {
        resetRetentionCombo(); // Golden skip breaks the XP combo (only once the skip lands)
        if (state.speedRun) state.speedRun.skipsUsed = (Number(resp.skipsUsed) || ((Number(state.speedRun.skipsUsed) || 0) + 1));
      }
      trackServerSpeedAdvance(resp.question && resp.question.id);
      // v137 late-next expiry guard: the next question landed after
      // the clock ran out — finish the run, don't paint a dead round.
      if (state.speedEndAt && Date.now() >= state.speedEndAt) {
        // Counted in run totals but never painted: mark seen so it
        // cannot repeat immediately next run.
        if (resp.question && resp.question.id) markSeen(resp.question.id);
        state.found = new Set((resp.foundItems || []).map((fi) => fi.rank - 1));
        setGuessLocked(false); finishServerSpeed(); return;
      }
      const keepScore = state.score;
      applyServerView(resp, 'speed', { keepScore: true, keepTimer: true });
      state.score = Number(resp.score == null ? keepScore : resp.score);
      $('score-val').textContent = fmtNum(state.score); updateHintLabel();
      setGuessLocked(false);
      const gi = $('guess-input'); if (gi && state.active) gi.focus();
      toast(L('السؤال التالي!', 'Next question!'));
    } catch (e) {
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) { state.nextBusy = false; setGuessLocked(false); return; }
      if (e && e.code === 'question_not_done' && e.data && e.data.question) {
        // Server view resync: we were out of step, adopt its question.
        // v148: fold only if the server is on a different question
        // (it already advanced); same-question resync folds nothing.
        trackServerSpeedAdvance(e.data.question.id);
        state.nextBusy = false;
        if (!state.speedEndAt || Date.now() >= state.speedEndAt) {
          markSeen(e.data.question.id); // counted, never painted (see late-next)
          setGuessLocked(false); finishServerSpeed(); return;
        }
        applyServerView(e.data, 'speed', { keepScore: true, keepTimer: true });
        setGuessLocked(false);
        return;
      }
      if (e && e.code === 'skip_cap') {
        state.nextBusy = false; setGuessLocked(false);
        // Dead question (attempts exhausted, nothing found): there
        // is nothing to finish — end the run and count the result.
        if (e.data && e.data.attemptsLeft <= 0
            && !(e.data.foundItems || []).length) { finishServerSpeed(); return; }
        // v137: skip budget spent — stay on this question, run continues.
        toast(L('خلصت التخطيات بهذه الجولة — كمّل هالسؤال', 'No skips left this round — finish this question'));
        return;
      }
      if (e && e.code === 'round_not_found') {
        state.nextBusy = false; setGuessLocked(false);
        if (currentUid() && await tokenDowngradeSuspect()) { toast(verifierErrorText('auth_required')); return; }
        handleDeadRound(); return;
      }
      if (e && (e.code === 'round_finished' || e.code === 'round_expired')) {
        state.nextBusy = false; setGuessLocked(false);
        finishServerSpeed(); // v137: server says run over — record it
        return;
      }
      const retryable = !e || !e.code || e.code === 'verifier_network' || e.code === 'verifier_timeout'
        || e.code === 'bank_unavailable' || e.code === 'internal' || (e.status >= 500);
      if (retryable && attempt < 3 && state.speedEndAt > Date.now()) {
        // v136: nextBusy + guess lock STAY held across the retry wait,
        // so no guess lands on the finished question meanwhile.
        toast(L('تعذر جلب السؤال التالي — نعيد المحاولة...', 'Could not load the next question — retrying...'));
        setTimeout(() => { if (gen === state.sessionGen && state.verifierRoundId === roundId) serverNextSpeed(attempt + 1, skip); }, 1200 * (attempt + 1));
        return;
      }
      state.nextBusy = false;
      setGuessLocked(false);
      if (!retryable) toast(verifierErrorText(e && e.code));
      else toast(L('تعذر جلب السؤال التالي — ننهي الجولة ونحسب نتيجتك', 'Could not load the next question — finishing the run and counting your result'));
      finishServerSpeed();
    }
  }

  function pickNextSolo() {
    if (finishGateBlocked()) return false; // v137
    if (verifierOn()) return startServerRound('solo');
    const pool = byLang(QUESTION_BANK.filter((q) => q.category === state.category));
    if (!pool.length) {
      toast(L('لا توجد أسئلة في هذا القسم حالياً', 'No questions in this category right now'));
      return false;
    }
    let fresh = pool.filter((q) => !state.seen.has(q.id));
    if (!fresh.length) {
      // v139 recent fallback: reset the category but keep the most
      // recent questions excluded, so the new cycle does not open
      // with the question just played.
      const poolIds = new Set(pool.map((q) => q.id));
      const recent = [...state.seen].filter((id) => poolIds.has(id))
        .slice(-Math.max(1, Math.floor(pool.length / 4)));
      const removedIds = [];
      pool.forEach((q) => { if (!recent.includes(q.id)) { state.seen.delete(q.id); removedIds.push(q.id); } });
      saveSeen(null, removedIds);
      fresh = pool.filter((q) => !recent.includes(q.id));
      if (!fresh.length) fresh = pool;
      toast(L('أكملت أسئلة هذا القسم — نبدأ من جديد!', 'You finished this category — starting again!'));
    }
    const freshLang = byLang(fresh);
    loadQuestion(freshLang[Math.floor(Math.random() * freshLang.length)], 'solo');
    return true;
  }

  function pickTodayDailyQuestion() {
    const dailyPool = byLang(DAILY_QUESTIONS).filter((q) => !q.invalidDate);
    if (!dailyPool.length) return null;
    const win = getDailyWindow();
    // A date-scheduled question serves its day; other days rotate
    // deterministically through the pool.
    if (win.slot === 0) {
      const scheduled = dailyPool.find((q) => q.date === win.date);
      if (scheduled) return scheduled;
    }
    const unscheduled = dailyPool.filter((q) => !q.date);
    // Never serve a future scheduled question early (mirror worker).
    const pool = unscheduled.length ? unscheduled
      : dailyPool.filter((q) => q.date && q.date <= win.date);
    if (!pool.length) return null;
    // v136 FNV-1a hash of date+lang+slot — identical to worker
    // dailyPickHash(). Old YYYYMMDD*3 seed collapsed to index 0 whenever
    // the pool size was divisible by 3.
    const lang = isEn() ? 'en' : 'ar';
    const s = `${win.date}:${lang}:${win.slot || 0}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return pool[(h >>> 0) % pool.length];
  }

  function finishRound(won, opts = {}) {
    if (!state.active) return;

    // Golden Minute: finishing a question moves straight to the next one
    // while time remains; the run ends only when the 60 seconds end.
    if (state.mode === 'speed' && state.speedRun && !(state.speedEndAt > Date.now())) { finishSpeedRun(); return; }
    if (state.mode === 'speed' && state.speedRun && state.speedEndAt > Date.now()) {
      if (won) Sound.win();
      // Exhausted-zero shopping counts against the skip budget
      // (server parity): past the cap the run finishes instead of
      // advancing to another shopped question.
      if (!won && state.found.size === 0 && state.attempts <= 0) {
        state.speedRun.skipsUsed = Number(state.speedRun.skipsUsed) || 0;
        if (state.speedRun.skipsUsed >= 5) { finishSpeedRun(); return; }
        state.speedRun.skipsUsed += 1;
      }
      advanceSpeedRun();
      return;
    }
    state.active = false; window.__sullamInGame = false;

    // v145: server-confirmed found count (opts.serverFound) wins over
    // the local set for display/record/daily; slots still come from
    // the local set, which a count alone cannot reconstruct.
    const displayFound = (opts.serverFound != null && Number.isFinite(Number(opts.serverFound)))
      ? Math.max(0, Math.round(Number(opts.serverFound))) : state.found.size;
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

    // Explicit reveal state for review/language repaint: local
    // solo surrender (noReveal) keeps item names on device, so
    // name presence must never be read as "revealed".
    state.ladderRevealed = !(opts.keepHidden || opts.noReveal);
    renderLadder(state.ladderRevealed);
    if (won) Sound.win();

    setEndNote(null); // a stale pair must never repaint over this round

    const ret = getRetention();
    if (state.mode === 'daily') {
      const totalItems = state.question.items.length;
      const slots = buildRetentionSlots(totalItems, state.found, state.hinted);
      const dailyObj = {
        uid: window.SullamMultiplayer && window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '', // v139 uid stamp for auth merge
        date: state.dailyDate || getBaghdadDate(),
        windowId: state.dailyWindowId || getDailyWindow().id,
        questionId: state.dailyQuestionId || (state.question && state.question.id) || '',
        title: state.question ? String(state.question.title || '').slice(0, 200) : '', // done view paints without data load
        claimId: state.dailyClaimId || '',
        completedAt: Date.now(),
        score: state.score,
        found: displayFound,
        total: totalItems,
        slots,
        roundId: opts.recordRoundId || '',
        resultToken: opts.recordRoundId ? state.resultToken : '',
      };
      // v137 lock merge: a recovery re-finish must not wipe the
      // same-window token/recorded/submitted flags already stored.
      let prevDone = null;
      try {
        prevDone = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
        if (prevDone && prevDone.windowId === dailyObj.windowId) {
          if (!dailyObj.resultToken && prevDone.resultToken) dailyObj.resultToken = prevDone.resultToken;
          if (!dailyObj.roundId && prevDone.roundId) dailyObj.roundId = prevDone.roundId;
          if (prevDone.recorded) dailyObj.recorded = true;
          if (prevDone.submittedLb) {
            dailyObj.submittedLb = true;
            dailyObj.lbBoard = prevDone.lbBoard || 'challenge';
            if (prevDone.lbEntryId) dailyObj.lbEntryId = prevDone.lbEntryId;
            if (prevDone.lbName) dailyObj.lbName = prevDone.lbName;
          }
          if (prevDone.completedAt) dailyObj.completedAt = prevDone.completedAt;
        }
      } catch (e) {}
      try {
        // Cross-midnight newer-window guard (like submitChallengeScore):
        // a late finish of YESTERDAY's Daily must not clobber today's
        // local done record or today's claim marker.
        if (!prevDone || !prevDone.windowId || String(prevDone.windowId) <= String(dailyObj.windowId || '')) {
          localStorage.setItem('sullam_daily', JSON.stringify(dailyObj));
        }
        let claim = null;
        try { claim = JSON.parse(localStorage.getItem('sullam_daily_claim') || 'null'); } catch (e) {}
        if (!claim || !claim.windowId || String(claim.windowId) <= String(dailyObj.windowId || '')) {
          localStorage.removeItem('sullam_daily_claim');
        }
        if (window.SullamMultiplayer) window.SullamMultiplayer.saveDailyLock(dailyObj); // saveDailyLock has its own newer guard
      } catch (e) {}
      if (ret) { // daily zero-found still counts: attempt consumed, streak/board aligned with server
        // Track the completion XP actually credited (delta, so a
        // deduped re-finish records nothing) for a later Discard
        // of this same Daily gate to roll back.
        const xpBefore = ret.getState ? Number(ret.getState().xp) || 0 : null;
        // Snapshot streak fields BEFORE crediting so a later
        // Discard/dead round can roll the streak back exactly
        // (only when this call actually credits the date; a
        // deduped re-finish keeps the original snapshot).
        const streakBefore = ret.getState ? ret.getState() : null;
        state.roundOwnerUid = currentUid() || state.roundOwnerUid || '';
        ret.onDailyComplete({ solvedCount: displayFound, total: totalItems, perfect: won, dateKey: dailyObj.date });
        if (streakBefore && ret.getState
            && streakBefore.lastDailyDate !== dailyObj.date
            && ret.getState().lastDailyDate === dailyObj.date) {
          state.dailyStreakSnapshot = {
            streak: streakBefore.streak || 0,
            bestStreak: streakBefore.bestStreak || 0,
            freezes: streakBefore.freezes || 0,
            lastDailyDate: streakBefore.lastDailyDate || null,
            creditedDate: dailyObj.date,
            windowId: dailyObj.windowId,
            roundId: opts.recordRoundId || state.finishedRoundId || '',
          };
        }
        if (xpBefore != null && ret.getState) {
          const delta = (Number(ret.getState().xp) || 0) - xpBefore;
          if (delta > 0) {
            state.dailyCompletionXpCredited = {
              amount: delta,
              windowId: dailyObj.windowId,
              roundId: opts.recordRoundId || state.finishedRoundId || '',
            };
            // Genuine completion credit (delta>0; a deduped
            // re-finish credits nothing and notes nothing):
            // increment the shared cumulative tracker under the
            // same identity rollbackDailyCredited claims by.
            noteXpCredited('daily',
              state.dailyCompletionXpCredited.roundId
                || `win:${dailyObj.windowId}`,
              state.roundOwnerUid, delta, delta);
          }
        }
      }
      hideDailyControls();
      $('daily-done-card').classList.remove('hidden');
      { const note = $('daily-done-note');
        if (note) note.textContent = dailyObj.windowId !== getDailyWindow().id
          ? L('محاولتك بهذا اليوم انحسبت. تحدي اليوم الجديد متاح من الرئيسية.', 'Your attempt for that day counted. Today’s new challenge is available from Home.')
          : L(`يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`, `A new question every day at midnight Baghdad time — in ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`); }
      $('daily-done-score').textContent = String(state.score);
      $('daily-chart-holder').innerHTML = buildDailyChart(state.score);
      rememberDailyDone(dailyObj, 'finish'); // language toggle must repaint THIS share card
      renderDailyShareCard(dailyObj);
      renderDailyLeaderboardCard(dailyObj);
      // Auto-register on the challenge board (registered players only);
      // failure leaves the retry button in the card, never a false success.
      if (true) {
        submitChallengeScore(dailyObj).then((updated) => {
          if (updated) {
            if (lastAlreadyPlayedDone && lastAlreadyPlayedDone.windowId === updated.windowId) rememberDailyDone(updated, 'finish');
            if (updated.windowId === getDailyWindow().id) renderDailyLeaderboardCard(updated);
          }
        });
      }
    } else if (isSpeed) {
      if (won && remainingSecs > 0) {
        speedBonus = remainingSecs * 2;
        state.score += speedBonus;
        $('score-val').textContent = fmtNum(state.score); updateHintLabel();
      }
      const { best, isNewBest } = saveSpeedBest({
        score: state.score,
        found: displayFound,
        total: state.question.items.length,
        timeLeft: remainingSecs,
        won: Boolean(won),
        updatedAt: Date.now(),
      });
      updateHomeSpeedBadge();
      if (won && ret) ret.launchConfetti();
      {
        const partsAr = [];
        const partsEn = [];
        if (speedBonus > 0) {
          partsAr.push(`مكافأة السرعة: +${pointsPhraseIn(speedBonus, false)} (باقي ${secondsPhraseIn(remainingSecs, false)})`);
          partsEn.push(`Speed bonus: +${pointsPhraseIn(speedBonus, true)} (${secondsPhraseIn(remainingSecs, true)} left)`);
        } else if (opts.timedOut) {
          partsAr.push('انتهت الـ 60 ثانية');
          partsEn.push('The 60 seconds are up');
        }
        partsAr.push(`${isNewBest ? 'رقم قياسي جديد!' : 'أعلى رقم لك:'} ${pointsPhraseIn(best.score, false)}`);
        partsEn.push(`${isNewBest ? 'New record!' : 'Your best:'} ${pointsPhraseIn(best.score, true)}`);
        setEndNote({ ar: partsAr.join(' • '), en: partsEn.join(' • ') });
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
          : 'سؤال ثاني';
    }

    if (isSpeed) {
      setEndKicker(won
        ? { ar: 'أنهيت الدقيقة الذهبية!', en: 'Golden Minute complete!' }
        : opts.timedOut
          ? { ar: 'انتهى الوقت (60 ثانية)', en: 'Time up (60 seconds)' }
          : { ar: 'انتهت جولة السرعة', en: 'Golden Minute finished' });
      setEndTitle(won
        ? { ar: 'سرعة رهيبة!', en: 'Amazing speed!' }
        : opts.timedOut
          ? { ar: 'راحت الثواني!', en: 'Time ran out!' }
          : { ar: 'محاولة حلوة', en: 'Nice try' });
    } else if (opts.revealed && !won) {
      setEndKicker({ ar: 'استسلمت', en: 'You surrendered' });
      setEndTitle(state.mode === 'daily'
        ? (state.dailyWindowId && state.dailyWindowId !== getDailyWindow().id
          ? { ar: 'انكشفت الإجابات — محاولة ذاك اليوم انحسبت، وتحدي اليوم بعده متاح', en: 'Answers revealed — that day’s attempt counted; today’s challenge is still available' }
          : { ar: 'انكشفت الإجابات — محاولتك اليوم انحسبت', en: 'Answers revealed — today’s attempt counted' })
        : { ar: 'انتهت الجولة بدون كشف الإجابات', en: 'Round ended without revealing answers' });
    } else {
      setEndKicker(won
        ? { ar: 'صعدت السُلَّم كاملاً!', en: 'You climbed the whole ladder!' }
        : { ar: 'انتهت الجولة', en: 'Round finished' });
      setEndTitle(won
        ? { ar: 'عاشت إيدك يا بطل!', en: 'Well done, champion!' }
        : { ar: 'محاولة حلوة', en: 'Nice try' });
    }
    $('end-score').textContent = fmtNum(state.score);
    $('end-found').textContent = `${displayFound}/${state.question.items.length}`;
    if (!opts.noRecord && !(opts.revealed && displayFound === 0 && state.mode !== 'daily')) recordAndMark(state.mode, state.score, displayFound, opts.recordRoundId || '');
    if (state.mode !== 'daily') hidePlayControls(isSpeed); // solo review keeps btn-new-q; speed skip is dead too
    const endRevealBtn = $('btn-end-reveal');
    const revealPossible = Boolean(opts.keepHidden && state.finishedRoundId
      && (state.mode === 'daily' || state.attempts <= 0 || derivedWon()));
    if (endRevealBtn) endRevealBtn.classList.toggle('hidden', !revealPossible);
    window.__sullamResultReview = true; // result review on the play screen is busy for SW update reload (v117)
    { const mr = $('modal-rules'); if (mr) mr.classList.add('hidden'); }
    if (window.SullamMultiplayer && window.SullamMultiplayer.closeProfile) window.SullamMultiplayer.closeProfile();
    $('modal-end').classList.remove('hidden');
  }

  async function serverGuess(raw) {
    // v136: no guess while a hint or Golden-next is in flight — it would
    // land on the question being replaced / race the hint charge.
    if (state.startBusy || state.verifierBusy || state.hintBusy || state.nextBusy || speedFinishRetryPending) { const i0 = $('guess-input'); if (i0 && !i0.value) i0.value = raw; return; }
    const guessToken = {};
    state.verifierBusy = guessToken; // token: an abandoned guess's finally must not clear a newer guess's flag
    const btn = $('btn-guess');
    const hadFocus = btn && document.activeElement === btn;
    if (btn) btn.disabled = true; // input stays enabled: disabling it closes the mobile keyboard
    try { await serverGuessInner(raw); }
    finally {
      if (state.verifierBusy === guessToken) {
        state.verifierBusy = false;
        const b2 = $('btn-guess');
        if (b2 && !state.nextBusy) b2.disabled = false;
        // Disabling the focused button dropped keyboard focus to
        // <body>: return it to the guess loop.
        if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
          const gi = $('guess-input'); if (gi) gi.focus();
        }
      }
    }
  }
  async function serverGuessInner(raw) {
    const gen = state.sessionGen;
    const roundId = state.verifierRoundId;
    let resp;
    try {
      resp = await window.SullamVerifier.guess(roundId, raw, state.question && state.question.id);
    } catch (err) {
      if (gen !== state.sessionGen || state.verifierRoundId !== roundId) return; // stale round error
      if (err && err.code === 'stale_question' && state.mode === 'speed'
          && err.data && err.data.question) {
        // Guess was typed for a question another tab already moved
        // past: not judged, no attempt deducted. Adopt the server
        // view (mirrors question_not_done resync in serverNextSpeed)
        // instead of restoring the guess onto the new question.
        trackServerSpeedAdvance(err.data.question.id);
        if (!state.speedEndAt || Date.now() >= state.speedEndAt) finishServerSpeed();
        else {
          applyServerView(err.data, 'speed', { keepScore: true, keepTimer: true });
          toast(L('السؤال تغيّر من تبويب ثاني — إجابتك ما انحسبت', 'The question changed in another tab — your answer was not counted'));
        }
      } else if (err && err.code === 'player_done' && state.mode === 'speed') {
        // Golden: player_done means THIS question is done (attempts out
        // or all found — e.g. the exhausting guess response was lost),
        // not the run. Advance while time remains (v114).
        if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed();
      } else if (err && err.code === 'empty_guess') {
        Sound.invalid();
        setFeedback(L('هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted'), 'warn',
          ['هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted']);
      } else if (err && err.code === 'guess_cap') {
        toast(L('وصلت حد التخمينات بهاي الجولة (60) — ننهيها ونحسب نتيجتك', 'You reached this round’s guess limit (60) — finishing it and counting your result'));
        if (state.mode === 'speed') finishServerSpeed(); else finishServerRound(derivedWon());
      } else if (err && ['round_expired', 'player_done', 'round_finished'].includes(err.code)) {
        if (state.mode === 'speed') finishServerSpeed(); else finishServerRound(derivedWon());
      } else if (err && err.code === 'banned') {
        restoreGuess(raw);
        toast(L('حسابك موقوف حالياً — ما تقدر تلعب', 'Your account is suspended — you cannot play')); // v137 fail-closed ban
      } else if (err && err.code === 'ban_check_failed') {
        restoreGuess(raw);
        toast(L('تعذر التحقق من حالة حسابك حالياً — حاول بعدين', 'Could not verify your account status right now — try again later'));
      } else if (err && err.code === 'too_fast') {
        restoreGuess(raw);
        toast(L('على كيفك — انتظر لحظة وحاول مرة ثانية، ما انخصمت محاولة', 'Slow down — wait a moment and try again; no attempt was deducted'));
      } else if (err && err.code === 'guess_too_long') {
        restoreGuess(raw);
        toast(L('إجابتك طويلة هواية — اختصرها (120 حرف كحد أقصى) وحاول مرة ثانية، ما انخصمت محاولة', 'That answer is too long — shorten it (120 characters max) and try again; no attempt was deducted'));
      } else if (err && err.code === 'rate_limited') {
        restoreGuess(raw);
        toast(L('محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية', 'Too many attempts too quickly — wait a minute and try again'));
      } else if (err && err.code === 'round_not_found') {
        if (currentUid() && await tokenDowngradeSuspect()) {
          restoreGuess(raw);
          toast(verifierErrorText('auth_required'));
        } else handleDeadRound(); // idle-expired round: honest escape, not "check internet" forever
      } else {
        toast(verifierErrorText(err && err.code));
        restoreGuess(raw);
      }
      return;
    }
    if (gen !== state.sessionGen || state.verifierRoundId !== roundId) return;
    // Accepted guess = solo/Golden activity: re-stamp the resume
    // record with the server's extended expiry (rounds12-20).
    if (resp.serverNow) state.serverClockOffset = Number(resp.serverNow) - Date.now();
    if (state.mode === 'solo' || state.mode === 'speed') {
      persistActiveRound(state.mode, roundId, resp.expiresAt);
    }
    state.score = Number(resp.score == null ? state.score : resp.score);
    state.attempts = Number(resp.attemptsLeft == null ? state.attempts : resp.attemptsLeft);
    if (resp.hintsUsed != null) state.hintsUsed = Number(resp.hintsUsed) || 0;
    (resp.foundItems || []).forEach((fi) => {
      if (!fi || !fi.rank) return;
      const i2 = fi.rank - 1;
      if (state.question.items[i2]) {
        if (fi.name) state.question.items[i2].name = fi.name;
        if (fi.fact) state.question.items[i2].fact = fi.fact;
      }
      state.found.add(i2);
    });
    $('score-val').textContent = fmtNum(state.score); updateHintLabel();
    $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
    updateHintLabel();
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
      if (ret) {
        state.roundOwnerUid = currentUid() || state.roundOwnerUid || '';
        const xpRes = ret.onCorrectAnswer(resp.scoreDelta || 0, resp.combo);
        state.roundXpCredited = (state.roundXpCredited || 0) + ((xpRes && xpRes.gained) || 0);
        // Genuine credit event: increment the shared cumulative
        // tracker (distinct cross-tab credits sum there).
        noteXpCredited('round', roundId, state.roundOwnerUid,
          (xpRes && xpRes.gained) || 0, state.roundXpCredited);
        // Tracker into the active record now (the activity persist
        // above ran before this credit): refresh resume must
        // restore the full debit amount.
        if (state.mode === 'solo' || state.mode === 'speed') {
          persistActiveRound(state.mode, roundId, resp.expiresAt);
        }
      }
      renderLadder(false);
      { const arF = `صح! الدرجة #${resp.rank}: ${resp.name} (+${resp.scoreDelta})${(resp.comboBonus || resp.speedBonus) ? ` (كومبو +${resp.comboBonus || 0} · سرعة +${resp.speedBonus || 0})` : ''}`;
        const enF = `Correct! Rank #${resp.rank}: ${resp.name} (+${resp.scoreDelta})${(resp.comboBonus || resp.speedBonus) ? ` (combo +${resp.comboBonus || 0} · speed +${resp.speedBonus || 0})` : ''}`;
        setFeedback(L(arF, enF), 'ok', [arF, enF]); }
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
      // Server combo is authoritative here too (lost 'correct'
      // response): local combo otherwise diverges from xpEarned.
      if (resp.combo != null) {
        state.combo = Number(resp.combo) || 0;
        const retCombo = getRetention();
        if (retCombo && retCombo.setCombo) retCombo.setCombo(resp.combo);
      }
      renderLadder(false); renderDots();
      Sound.invalid();
      setFeedback(L('هذه الإجابة مكتشفة مسبقاً!', 'That answer has already been found!'), 'warn', ['هذه الإجابة مكتشفة مسبقاً!', 'That answer has already been found!']);
      if (state.found.size >= state.question.items.length || resp.done) {
        if (state.mode === 'speed') { if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed(); }
        else finishServerRound(derivedWon(resp.found));
      }
      return;
    } else if (resp.result === 'already_wrong' || resp.result === 'unrecognized') {
      Sound.invalid();
      { const pair = resp.result === 'already_wrong'
          ? ['جربت هاي الإجابة قبل — ما انخصمت محاولة', 'You already tried that answer — no attempt deducted']
          : ['هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted'];
        setFeedback(L(pair[0], pair[1]), 'warn', pair); }
      renderDots();
      // Lost-response resync: the round/question already ended
      // server-side (the exhausting response never arrived) — finish
      // it instead of leaving a live-looking dead round.
      if (resp.done || resp.questionDone) {
        if (state.mode === 'speed') { if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed(); }
        else finishServerRound(derivedWon(resp.found));
      }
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
      { const pair = resp.ambiguous
          ? [`«${raw}» قريبة من إجابتين — اكتب الاسم الدقيق الكامل (${attemptsPhraseAr(state.attempts)})`,
             `“${raw}” is too close to two answers — type the exact full name (${attemptsPhraseEn(state.attempts)})`]
          : [`إجابة خاطئة — «${raw}» مو ضمن العشرة الكبار (${attemptsPhraseAr(state.attempts)})`,
             `Wrong answer — “${raw}” is not in the Top 10 (${attemptsPhraseEn(state.attempts)})`];
        setFeedback(L(pair[0], pair[1]), 'bad', pair); }
      $('wrong-wrap').classList.remove('hidden');
      const chip = document.createElement('span');
      chip.className = 'i18n-skip text-xs px-2.5 py-0.5 rounded-full border border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/5 max-w-full break-words';
      chip.setAttribute('dir', 'auto');
      chip.textContent = raw;
      $('wrong-list').appendChild(chip);
    }
    renderDots();
    if (resp.questionDone || resp.done) {
      const won = derivedWon(resp.found);
      if (state.mode === 'speed') {
        if (state.speedEndAt > Date.now()) serverNextSpeed();
        else finishServerSpeed();
      } else {
        finishServerRound(won);
      }
    }
  }

  // Pending hint id (round11): persisted BEFORE the request and
  // reused across taps until a definitive response lands, so a
  // hint whose responses were all lost replays free instead of
  // charging -20 again for a different hint.
  function pendingHintKey() { return `sullam_hint_pending_${currentUid() || 'local'}`; }
  function readPendingHint(roundId, questionId) {
    try {
      const rec = JSON.parse(sessionStorage.getItem(pendingHintKey()) || 'null');
      if (rec && rec.roundId === roundId && rec.questionId === questionId
          && /^[A-Za-z0-9_-]{4,80}$/.test(String(rec.id || ''))
          && Date.now() - (Number(rec.at) || 0) < 24 * 60 * 60 * 1000) return rec.id;
    } catch (e) {}
    return '';
  }
  function writePendingHint(roundId, questionId, id) {
    try { sessionStorage.setItem(pendingHintKey(), JSON.stringify({ roundId, questionId, id, at: Date.now() })); } catch (e) {}
  }
  function clearPendingHint(id) {
    try {
      const rec = JSON.parse(sessionStorage.getItem(pendingHintKey()) || 'null');
      if (!id || (rec && rec.id === id)) sessionStorage.removeItem(pendingHintKey());
    } catch (e) {}
  }
  async function serverHint() {
    if (state.startBusy || state.hintBusy || state.verifierBusy || state.nextBusy
        || state.finishBusy || state.speedFinishBusy || speedFinishRetryPending) return; // hint must not land on the question being replaced / after surrender / between finish retries
    const hintToken = {};
    state.hintBusy = hintToken; const hb = $('btn-hint');
    const hintHadFocus = hb && document.activeElement === hb;
    if (hb) hb.disabled = true; // token: a stale account's finally must not unlock a newer hint (double charge)
    const gen = state.sessionGen;
    const hintRoundId = state.verifierRoundId;
    const hintQuestionId = state.question ? state.question.id : '';
    const hintRequestId = readPendingHint(hintRoundId, hintQuestionId)
      || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    writePendingHint(hintRoundId, hintQuestionId, hintRequestId);
    // Stale guard: name the hintsUsed this tap saw. Another tab
    // buying first makes the worker 409 stale_hint (resync below)
    // instead of charging -20 twice. A lost-response retry keeps
    // the same hintRequestId, which the worker replays before the
    // stale check, so it still replays free.
    const expectedHintsUsed = Math.max(0, Math.round(Number(state.hintsUsed) || 0));
    try {
      let resp;
      try {
        resp = await window.SullamVerifier.hint(hintRoundId, hintQuestionId, hintRequestId, expectedHintsUsed);
      } catch (e1) {
        if (!e1 || (e1.code !== 'verifier_network' && e1.code !== 'verifier_timeout')) throw e1;
        resp = await window.SullamVerifier.hint(hintRoundId, hintQuestionId, hintRequestId, expectedHintsUsed);
      }
      clearPendingHint(hintRequestId); // definitive response landed
      if (gen !== state.sessionGen || state.verifierRoundId !== hintRoundId) return;
      if (resp.serverNow) state.serverClockOffset = Number(resp.serverNow) - Date.now();
      if (state.mode === 'solo' || state.mode === 'speed') {
        persistActiveRound(state.mode, hintRoundId, resp.expiresAt);
      }
      if (!state.question || state.question.id !== hintQuestionId) {
        // Golden advanced: the paid hint belongs to the old question;
        // keep it stored for that question, never paint it here, and
        // never regress score/hintsUsed from a replay snapshot.
        if (resp.rank) {
          try {
            sessionStorage.setItem(
              `sullam_hint_${currentUid() || 'local'}_${hintRoundId}_${resp.questionId || hintQuestionId}`,
              JSON.stringify({ texts: [isEn() ? `Hint for rank #${resp.rank}: distinctive letter “${resp.firstLetter}” (-20 points)` : `تلميح لدرجة #${resp.rank}: الحرف المميز «${resp.firstLetter}» (-20 نقطة)`], hintsUsed: state.hintsUsed, hinted: [resp.rank - 1] }));
          } catch (e) {}
        }
        return;
      }
      if (state.finishBusy || state.speedFinishBusy || !state.active) return; // finish began meanwhile
      resetRetentionCombo(); // using a hint breaks the XP combo
      state.score = Number(resp.score == null ? state.score : resp.score);
      state.hintsUsed = Number(resp.hintsUsed == null ? state.hintsUsed + 1 : resp.hintsUsed);
      if (resp.attemptsLeft != null) { state.attempts = Number(resp.attemptsLeft); renderDots(); }
      $('score-val').textContent = fmtNum(state.score); updateHintLabel();
      Sound.hint();
      if (resp.rank) state.hinted.add(resp.rank - 1);
      appendHint(isEn() ? `Hint for rank #${resp.rank}: distinctive letter “${resp.firstLetter}” (-20 points)` : `تلميح لدرجة #${resp.rank}: الحرف المميز «${resp.firstLetter}» (-20 نقطة)`); // v135 fact withheld; v139 appends
      updateHintLabel();
    } catch (err) {
      // Network/timeout = ambiguous (may have charged): keep the
      // pending id for a free replay. Definitive errors clear it.
      if (err && err.code !== 'verifier_network' && err.code !== 'verifier_timeout') clearPendingHint(hintRequestId);
      if (gen !== state.sessionGen || state.verifierRoundId !== hintRoundId) return; // stale round error
      if (err && err.code === 'stale_hint') {
        // Another tab already bought a hint: not charged here.
        // Resync score/hintsUsed (and attempts on the same
        // question) from the worker's player view in the 409.
        const view = err.data || {};
        if (view.score != null && Number.isFinite(Number(view.score))) {
          state.score = Number(view.score);
          $('score-val').textContent = fmtNum(state.score);
        }
        if (view.hintsUsed != null) state.hintsUsed = Number(view.hintsUsed) || 0;
        if (view.attemptsLeft != null && state.question
            && state.question.id === hintQuestionId) {
          state.attempts = Number(view.attemptsLeft);
          renderDots();
        }
        updateHintLabel();
        toast(L('التلميح انشرى من تبويب ثاني — حدّثنا نتيجتك', 'A hint was already bought in another tab — we resynced your state'));
        return;
      }
      if (err && err.code === 'stale_question') return; // hint tapped on previous Golden question: not charged
      if (err && err.code === 'player_done') {
        // Question/round already done server-side (lost response):
        // Golden advances the run (v114); solo/daily finish the round
        // the same way instead of a misleading network toast.
        if (state.mode === 'speed') { if (state.speedEndAt > Date.now()) serverNextSpeed(); else finishServerSpeed(); }
        else finishServerRound(derivedWon());
      }
      else if (err && err.code === 'round_not_found') {
        if (currentUid() && await tokenDowngradeSuspect()) toast(verifierErrorText('auth_required'));
        else handleDeadRound();
      }
      else if (err && (err.code === 'round_expired' || err.code === 'round_finished')) { if (state.mode === 'speed') finishServerSpeed(); else finishServerRound(derivedWon()); }
      else if (err && err.code === 'banned') toast(L('حسابك موقوف حالياً — ما تقدر تلعب', 'Your account is suspended — you cannot play'));
      else if (err && err.code === 'ban_check_failed') toast(L('تعذر التحقق من حالة حسابك حالياً — حاول بعدين', 'Could not verify your account status right now — try again later'));
      else if (err && err.code === 'hint_cap') toast(L('خلصت التلميحات بهذه الجولة', 'No hints left this round'));
      else if (err && err.code === 'hint_needs_20') toast(L('تحتاج 20 نقطة حتى تستخدم التلميح', 'You need 20 points to use a hint'));
      else if (err && err.code === 'nothing_to_hint') toast(L('ما بقى شي نلمّح عنه بهذا السؤال', 'Nothing left to hint at in this question'));
      else toast(verifierErrorText(err && err.code));
    } finally {
      if (state.hintBusy === hintToken) state.hintBusy = false;
      updateHintLabel();
      // Disabling the focused hint button dropped focus to <body>.
      if (hintHadFocus && (!document.activeElement || document.activeElement === document.body)) {
        const hb2 = $('btn-hint');
        if (hb2 && !hb2.disabled) hb2.focus();
        else { const gi = $('guess-input'); if (gi) gi.focus(); }
      }
    }
  }

  on('guess-form', 'submit', (e) => {
    e.preventDefault();
    if (state.finishFailed || state.speedFinishFailed) { finishGateBlocked(); return; } // v137
    if (state.startBusy) { toast(L('انتظر لحظة — جارٍ بدء السؤال الجديد', 'Wait a moment — the new question is starting')); return; } // old-round guess must not land mid-start; input kept
    if (!state.active || state.nextBusy || state.hintBusy) return; // v136 input kept for after hint/next
    if (state.finishBusy || state.speedFinishBusy) return; // no guess while finish is in flight
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    const inp = $('guess-input');
    // Strip bidi overrides/isolates + zero-width/control chars so
    // a guess cannot spoof its rendering in feedback/wrong chips.
    const raw = inp.value
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
      .trim();
    if (!raw) return;
    // Canonical-empty (emoji/punctuation/tatweel/marks only): never
    // send it — the server empty_guess used to read as a server error.
    if (!/[\p{L}\p{N}]/u.test(raw.replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED\u0300-\u036F]/g, ''))) {
      inp.value = '';
      Sound.invalid();
      setFeedback(L('هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted'), 'warn',
        ['هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted']);
      return;
    }
    inp.value = '';
    if (raw.length > 120) { // server MAX_GUESS_CHARS; maxlength set in JS below
      inp.value = raw;
      toast(L('إجابتك طويلة هواية — اختصرها (120 حرف كحد أقصى) وحاول مرة ثانية، ما انخصمت محاولة', 'That answer is too long — shorten it (120 characters max) and try again; no attempt was deducted'));
      return;
    }
    if (state.verifierRoundId) { serverGuess(raw); return; }
    const norm = Validation.canonical ? Validation.canonical(raw) : normalize(raw); // v137 canonical dedupe

    // Tier 1: Correct answer in Top 10. Worker parity: smallest
    // match distance wins; an unfound tie awards neither (attempt
    // deducted as ambiguous), a found/unfound tie awards unfound.
    let idx = -1;
    let bestDist = Infinity;
    let ambiguous = false;
    const tied = [];
    const matchDistance = Validation.matchDistance
      || ((r, it) => (matchesAnswer(r, it) ? 1 : Infinity));
    state.question.items.forEach((it, i) => {
      const d = matchDistance(raw, it);
      if (d < bestDist) { bestDist = d; idx = i; ambiguous = false; tied.length = 0; tied.push(i); }
      else if (d === bestDist && d !== Infinity) { ambiguous = true; tied.push(i); }
    });
    if (ambiguous) {
      const unfoundTied = tied.filter((i) => !state.found.has(i));
      if (bestDist > 0 && unfoundTied.length === 1 && tied.length > 1) {
        idx = unfoundTied[0]; ambiguous = false;
      } else idx = -1;
    }
    if (idx !== -1 && bestDist > 0
        && Array.isArray(state.question.validPoolCanon)
        && state.question.validPoolCanon.includes(norm)) {
      idx = -1; ambiguous = false; // exact validPool word is real-but-wrong
    }
    if (idx !== -1) {
      if (state.found.has(idx)) {
        Sound.invalid();
        setFeedback(L('هذه الإجابة مكتشفة مسبقاً!', 'That answer has already been found!'), 'warn', ['هذه الإجابة مكتشفة مسبقاً!', 'That answer has already been found!']);
        return;
      }
      state.found.add(idx);
      state.combo += 1;
      let pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
      let bonusNote = '';
      state.score += pts;
      $('score-val').textContent = fmtNum(state.score); updateHintLabel();
      $('q-progress-text').textContent = `${state.found.size} / ${state.question.items.length}`;
      Sound.correct(idx + 1);
      const ret = getRetention();
      if (ret) {
        state.roundOwnerUid = currentUid() || state.roundOwnerUid || '';
        const xpRes = ret.onCorrectAnswer(pts);
        state.roundXpCredited = (state.roundXpCredited || 0) + ((xpRes && xpRes.gained) || 0);
        // Genuine credit event: increment the shared cumulative
        // tracker. A local Daily notes under its window identity
        // (the identity debitRoundXpCredited derives); local
        // solo/Golden have no shared round identity and stay on
        // the in-memory fallback (noteXpCredited no-ops on '').
        noteXpCredited('round',
          state.verifierRoundId || state.finishedRoundId
            || (state.mode === 'daily' && state.dailyWindowId
              ? `win:${state.dailyWindowId}` : ''),
          state.roundOwnerUid,
          (xpRes && xpRes.gained) || 0, state.roundXpCredited);
      }
      renderLadder(false);
      { const arF = `صح! الدرجة #${idx + 1}: ${state.question.items[idx].name} (+${pts})${bonusNote}`;
      const enF = `Correct! Rank #${idx + 1}: ${state.question.items[idx].name} (+${pts})${bonusNote}`;
      setFeedback(L(arF, enF), 'ok', [arF, enF]); }
      if (state.found.size === state.question.items.length) finishRound(true);
      return;
    }

    if (state.wrongGuesses.has(norm)) { Sound.invalid(); setFeedback(L('جربت هاي الإجابة قبل — ما انخصمت محاولة', 'You already tried that answer — no attempt deducted'), 'warn', ['جربت هاي الإجابة قبل — ما انخصمت محاولة', 'You already tried that answer — no attempt deducted']); return; } // v137 dedupe first
    // Tier 2: Unrecognized / gibberish word — NO penalty
    // (an ambiguous close guess is a real word: attempt deducted)
    if (!ambiguous && !isRealWord(raw, state.question)) {
      Sound.invalid();
      setFeedback(L('هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted'), 'warn', ['هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة', 'That word is not recognised — no attempt deducted']);
      return;
    }

    state.wrongGuesses.add(norm);
    // Tier 3: Real word, NOT in Top 10 — deduct 1 attempt
    state.attempts -= 1;
    state.combo = 0;
    Sound.wrong();
    const ret = getRetention();
    if (ret) ret.onWrongAnswer();
    inp.classList.remove('shake');
    void inp.offsetWidth;
    inp.classList.add('shake');
    renderDots();
    { const pair = ambiguous
        ? [`«${raw}» قريبة من إجابتين — اكتب الاسم الدقيق الكامل (${attemptsPhraseAr(state.attempts)})`,
           `“${raw}” is too close to two answers — type the exact full name (${attemptsPhraseEn(state.attempts)})`]
        : [`إجابة خاطئة — «${raw}» مو ضمن العشرة الكبار (${attemptsPhraseAr(state.attempts)})`,
           `Wrong answer — “${raw}” is not in the Top 10 (${attemptsPhraseEn(state.attempts)})`];
      setFeedback(L(pair[0], pair[1]), 'bad', pair); }
    $('wrong-wrap').classList.remove('hidden');
    const chip = document.createElement('span');
    chip.className = 'i18n-skip text-xs px-2.5 py-0.5 rounded-full border border-[var(--accent)]/50 text-[var(--accent)] bg-[var(--accent)]/5 max-w-full break-words';
    chip.setAttribute('dir', 'auto');
    chip.textContent = raw;
    $('wrong-list').appendChild(chip);
    if (state.attempts <= 0) finishRound(false);
  });

  on('btn-hint', 'click', () => {
    if (state.finishBusy || state.speedFinishBusy) { toast(L('انتظر لحظة — جارٍ إنهاء الجولة', 'Wait a moment — the round is finishing')); return; }
    if (state.startBusy) { toast(L('انتظر لحظة — جارٍ بدء السؤال الجديد', 'Wait a moment — the new question is starting')); return; }
    if (state.finishFailed || state.speedFinishFailed) { finishGateBlocked(); return; }
    if (!state.active) return;
    if (state.verifierRoundId) { serverHint(); return; }
    if (Date.now() < (state.localHintGuardUntil || 0)) return;
    state.localHintGuardUntil = Date.now() + 350;
    if (state.hintsUsed >= 3) { toast(L('خلصت التلميحات بهذه الجولة', 'No hints left this round')); return; }
    if (state.mode === 'speed' && state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
    const missing = state.question.items.map((it, i) => ({ it, i })).filter((x) => !state.found.has(x.i) && !state.hinted.has(x.i));
    if (!missing.length) { toast(L('ما بقى شي نلمّح عنه بهذا السؤال', 'Nothing left to hint at in this question')); return; }
    if (state.score < 20) { toast(L('تحتاج 20 نقطة حتى تستخدم التلميح', 'You need 20 points to use a hint')); return; }
    const pick = missing[Math.floor(Math.random() * missing.length)];
    // First letter computed BEFORE charging: strip leading
    // punctuation/emoji and the definite article, codepoint-safe.
    const cleaned = String(pick.it.name || '')
      .replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/ٱ/g, 'ا')
      .replace(/^[^\p{L}\p{N}]+/u, '');
    // الله/اللهم exempt from the article strip (mirror worker hint).
    const bareHint = cleaned.replace(/[ً-ٰٟـ]/g, '');
    const allahExempt = /^الله(?![\p{L}\p{N}])/u.test(bareHint)
      || /^اللهم(?![\p{L}\p{N}])/u.test(bareHint);
    let identity = cleaned;
    // Generic prefix / article is not answer identity (canonical
    // strips مدينة/Mount/The): hint the distinguishing word.
    for (;;) {
      const m = identity.match(/^(\S+)\s+(.+)$/);
      if (!m) break;
      const first = normalize(m[1]);
      const rest = m[2].replace(/^of\s+/i, '');
      const generics = ['مدينه','دوله','نهر','بحر','جبل','جزيره','عاصمه','محافظه','مملكه','جمهوريه','ولايه','مقاطعه','قاره','محيط','خليج','بحيره','وادي','city','state','river','mount','mountain','lake','island','republic','kingdom','province','sea','ocean','valley','gulf','continent','the'];
      if (!generics.includes(first) || normalize(rest).replace(/\s+/g, '').length < 2) break;
      identity = rest.replace(/^[^\p{L}\p{N}]+/u, '');
    }
    const stripped = identity.startsWith('ال') && identity.length > 2 && !allahExempt
      ? identity.slice(2).replace(/^[^\p{L}\p{N}]+/u, '') || identity : identity;
    const ch = [...stripped][0] || '';
    if (!ch) { toast(L('ما بقى شي نلمّح عنه بهذا السؤال', 'Nothing left to hint at in this question')); return; }
    state.hintsUsed += 1;
    state.hinted.add(pick.i);
    state.score -= 20;
    resetRetentionCombo(); // using a hint breaks the XP combo
    $('score-val').textContent = fmtNum(state.score); updateHintLabel();
    Sound.hint();
    appendHint(isEn() ? `Hint for rank #${pick.it.rank}: distinctive letter “${ch}” (-20 points)` : `تلميح لدرجة #${pick.it.rank}: الحرف المميز «${ch}» (-20 نقطة)`); // v135 fact withheld; v139 appends
    updateHintLabel();
  });

  on('btn-new-q', 'click', async (ev) => {
    if (state.mode === 'speed') { // v126 Golden skip: next question, timer keeps running, no confirm
      if (!state.active || state.speedFinishFailed || state.finishFailed) {
        if (state.speedFinishFailed || state.finishFailed) finishGateBlocked();
        return; // Skip must not resurrect a finished/finish-failed run
      }
      if (state.startBusy || state.nextBusy || state.verifierBusy || state.hintBusy || speedFinishRetryPending) {
        toast(L('انتظر لحظة — جارٍ جلب السؤال التالي', 'Wait a moment — loading the next question')); return;
      }
      if (state.speedEndAt && Date.now() >= state.speedEndAt) { finishSpeedRun(); return; }
      if (state.verifierRoundId) { serverNextSpeed(0, true); return; }
      if (Date.now() < (state.localSkipGuardUntil || 0)) return;
      state.localSkipGuardUntil = Date.now() + 350;
      // v137 local skip cap mirrors the server cap (5 per run).
      if (state.speedRun) {
        state.speedRun.skipsUsed = Number(state.speedRun.skipsUsed) || 0;
        if (state.speedRun.skipsUsed >= 5) { toast(L('خلصت التخطيات بهذه الجولة — كمّل هالسؤال', 'No skips left this round — finish this question')); return; }
        state.speedRun.skipsUsed += 1;
      }
      resetRetentionCombo(); // Golden skip breaks the XP combo
      advanceSpeedRun(); // v135 local Golden skip (nextSpeedQuestion never existed)
      return;
    }
    if (state.mode !== 'solo' || state.newQBusy) return;
    if (state.startBusy || state.verifierBusy || state.finishBusy || state.hintBusy || state.nextBusy) { toast(L('انتظر لحظة — جارٍ إرسال إجابتك', 'Wait a moment — sending your answer')); return; }
    const hasProgress = state.active && (state.found.size > 0 || state.score > 0 || state.attempts < 5 || state.hintsUsed > 0);
    // Capture session/round identity before the confirm: an account
    // switch (or round end) while the dialog is open must not let
    // the accept start a round for the NEW account/round.
    const confirmGen = state.sessionGen;
    const confirmUid = currentUid();
    const confirmRoundId = state.verifierRoundId || state.finishedRoundId || '';
    const confirmQuestionId = state.question ? state.question.id : '';
    if (hasProgress && !(await window.SullamDialog.confirm('تترك هاي الجولة وتروح لسؤال غيره؟ تقدمك بيها راح يضيع.', { title: 'سؤال غيره', confirmText: 'سؤال غيره', danger: true }))) return;
    if (hasProgress && (confirmGen !== state.sessionGen || currentUid() !== confirmUid
        || state.mode !== 'solo' || !state.active
        || (state.verifierRoundId || state.finishedRoundId || '') !== confirmRoundId
        || (state.question ? state.question.id : '') !== confirmQuestionId
        || state.finishFailed || state.speedFinishFailed)) return;
    if (state.startBusy || state.verifierBusy || state.finishBusy || state.hintBusy || state.nextBusy) { toast(L('انتظر لحظة — جارٍ إرسال إجابتك', 'Wait a moment — sending your answer')); return; }
    state.newQBusy = true;
    const btn = ev.currentTarget; btn.disabled = true;
    // Abandoning an unfinished solo round: its locally credited XP
    // will never record server-side — debit it (no XP farming by
    // answer-then-abandon).
    if (hasProgress) debitRoundXpCredited();
    try { await pickNextSolo(); } finally { state.newQBusy = false; btn.disabled = false; }
  });

  on('btn-reveal', 'click', async () => {
    if (state.startBusy) { toast(L('انتظر لحظة — جارٍ بدء السؤال الجديد', 'Wait a moment — the new question is starting')); return; } // surrender must not finish the old round mid-start
    if (!state.active) return; // dead control in result review: never re-finish/re-credit
    if (state.mode === 'speed') { finishSpeedRun(); return; }
    // Same confirm-race guard as سؤال غيره: capture session/round
    // identity first; a switch/round-end while the dialog is open
    // must not surrender the NEW account's round on accept.
    const confirmGen = state.sessionGen;
    const confirmUid = currentUid();
    const confirmMode = state.mode;
    const confirmRoundId = state.verifierRoundId || state.finishedRoundId || '';
    const confirmQuestionId = state.question ? state.question.id : '';
    const confirmShown = (confirmMode === 'solo' || confirmMode === 'daily') && state.active; // local surrender confirms too (round11)
    if (confirmShown
        && !(await window.SullamDialog.confirm(confirmMode === 'daily'
          ? (state.dailyWindowId && state.dailyWindowId !== getDailyWindow().id
            ? L('الاستسلام ينهي تحدي ذاك اليوم ويكشف الإجابات، ومحاولة ذاك اليوم تنحسب عليك. تحدي اليوم الجديد بعده متاح. متأكد؟',
                'Surrendering ends that day’s Daily Challenge and reveals the answers, and that day’s attempt counts against you. Today’s new challenge is still available. Are you sure?')
            : L('الاستسلام ينهي تحدي اليوم ويكشف الإجابات، ومحاولتك اليوم تنحسب عليك وما تقدر تعيدها. متأكد؟',
                'Surrendering ends today’s Daily Challenge and reveals the answers, and today’s attempt counts against you and cannot be replayed. Are you sure?'))
          : L('الاستسلام ينهي الجولة بدون كشف الإجابات. نقاط اللي لقيتها بس تنحسب. متأكد؟',
              'Surrendering ends the round without revealing the answers. Only the points you found count. Are you sure?'),
          { title: L('الاستسلام', 'Surrender'), confirmText: L('استسلام', 'Surrender'), danger: true }))) return;
    if (confirmShown && (confirmGen !== state.sessionGen || currentUid() !== confirmUid
        || state.mode !== confirmMode || !state.active
        || (state.verifierRoundId || state.finishedRoundId || '') !== confirmRoundId
        || (state.question ? state.question.id : '') !== confirmQuestionId
        || state.finishFailed || state.speedFinishFailed)) return;
    if (state.startBusy) return; // a start began while the confirm was open
    if (confirmShown && (state.verifierBusy || state.hintBusy || state.nextBusy || state.finishBusy)) {
      toast(L('انتظر لحظة — جارٍ إرسال إجابتك', 'Wait a moment — your answer is being sent')); return;
    }
    const ret = getRetention();
    if (ret) ret.onWrongAnswer();
    if (state.verifierRoundId || state.finishedRoundId) { finishServerRound(false, { revealed: true }); return; }
    finishRound(false, { revealed: true, noReveal: state.mode !== 'daily' }); // local solo surrender: server no-reveal parity
  });
  on('btn-end-reveal', 'click', () => tryRevealFinished());
  on('btn-end-retry', 'click', () => finishServerRound(derivedWon())); // won from found count, not hardcoded
  on('btn-end-discard', 'click', async () => {
    if (discardBusy) return;
    // A retry finish already in flight owns the outcome: Discard
    // stays disabled until it settles, never races it.
    if (finishRetryInFlight()) {
      syncDiscardBtn();
      toast(L('انتظر لحظة — جارٍ إعادة حفظ النتيجة', 'Wait a moment — your result is being saved again'));
      return;
    }
    const pendingRoundId = state.verifierRoundId || state.finishedRoundId || '';
    const pendingUid = currentUid();
    if (!state.finishFailed && !state.speedFinishFailed) {
      // Stale Discard after the retry already recorded: say so,
      // never claim the result was discarded.
      const discardBtn = $('btn-end-discard'); if (discardBtn) discardBtn.classList.add('hidden');
      if (pendingRoundId && (isRoundRecorded(pendingRoundId) || state.finishedRoundId === pendingRoundId)) {
        toast(L('نتيجتك انحسبت خلاص — ما انلغت', 'Your result already counted — it was not discarded'));
      }
      return;
    }
    // Acquire the Discard token BEFORE the confirm (button disabled
    // while it is open): acquiring after let a stale confirm
    // overwrite/clear a newer Discard's lock. Cancel releases it
    // via the finally below.
    const discardToken = {};
    discardBusy = discardToken; syncDiscardBtn();
    try {
      // Confirm first (same text dialog.js translates for EN): discarding
      // an unrecorded result is final, Golden failures included (v145).
      if (!(await window.SullamDialog.confirm('تجاهل نتيجة هاي الجولة نهائياً؟ ما راح تنحسب.', { danger: true }))) return;
      // Recheck after the confirm: a retry may have started (and even
      // recorded) while the dialog was open, or another tab may
      // have discarded/recorded/cleared this gate already.
      if (pendingUid && currentUid() === pendingUid && pendingRoundId) {
        const stale = finishGateStaleReason(pendingRoundId, pendingUid);
        if (stale) { dropStaleFinishGate(stale); return; }
      }
      if (pendingUid && currentUid() !== pendingUid) return; // session switched: never touch the new account
      let waited = 0;
      let waitToasted = false;
      while (finishRetryInFlight() && waited < 20000) {
        if (!waitToasted) {
          toast(L('انتظر لحظة — جارٍ إعادة حفظ النتيجة', 'Wait a moment — your result is being saved again'));
          waitToasted = true;
        }
        await new Promise((r) => setTimeout(r, 250));
        waited += 250;
        if (pendingUid && currentUid() !== pendingUid) return;
      }
      if (finishRetryInFlight()) return; // still saving: Discard stays disabled via syncDiscardBtn
      if (pendingUid && currentUid() === pendingUid && pendingRoundId) {
        const stale = finishGateStaleReason(pendingRoundId, pendingUid);
        if (stale) { dropStaleFinishGate(stale); return; } // resolved cross-tab during confirm/wait
      }
      const recorded = Boolean(pendingRoundId)
        && !state.finishFailed && !state.speedFinishFailed
        && (isRoundRecorded(pendingRoundId) || state.finishedRoundId === pendingRoundId);
      if (recorded) {
        const discardBtn = $('btn-end-discard'); if (discardBtn) discardBtn.classList.add('hidden');
        toast(L('نتيجتك انحسبت خلاص — ما انلغت', 'Your result already counted — it was not discarded'));
        return;
      }
      if (!state.finishFailed && !state.speedFinishFailed) {
        // Resolved another way (dead round / already discarded):
        // do not claim this tap discarded or counted anything.
        const discardBtn = $('btn-end-discard'); if (discardBtn) discardBtn.classList.add('hidden');
        toast(L('هاي النتيجة ما عادت بانتظار الحفظ', 'This result is no longer waiting to be saved'));
        return;
      }
      if (pendingRoundId && state.verifierRoundId && state.verifierRoundId !== pendingRoundId) {
        toast(L('تغيرت الجولة المعلقة — راجع النتيجة قبل تجاهلها', 'The pending round changed — review the result before discarding it'));
        return;
      }
      // Tombstone FIRST, then debit, then clear the slot: another
      // tab's in-memory gate/retry/abandon/reset for this round
      // checks the tombstone (and the per-round debit claim
      // debitRoundXpCredited writes) before recording or debiting
      // again, so this Discard is final cross-tab even if it races
      // that tab's finish. (This used to debit before tombstoning.)
      markRoundDiscarded(pendingRoundId, pendingUid);
      debitRoundXpCredited({ allowResolved: true,
        roundId: pendingRoundId, uid: pendingUid });
      // Daily completion XP + streak credited by an earlier finish
      // paint of THIS gate roll back too (matched by round/window
      // so a different day's completion is never debited/rewound).
      const discardMode = state.finishFailedMode || state.mode;
      if (discardMode === 'daily') rollbackDailyCredited(pendingRoundId, pendingUid);
      else { state.dailyCompletionXpCredited = null; state.dailyStreakSnapshot = null; }
      clearPersistedFinishPending(pendingRoundId, pendingUid);
      clearPendingRecordSlot(pendingRoundId, pendingUid, state.mode);
      clearActiveRound(pendingRoundId, pendingUid);
      state.sessionGen += 1; // a late retry finish must not resurrect a discarded result
      state.verifierRoundId = ''; state.finishedRoundId = ''; state.resultToken = ''; state.active = false;
      state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
      state.speedFinishFailed = false; state.speedRun = null; state.speedExpiresAt = 0; stopSpeedTimer();
      speedFinishRetryPending = false;
      state.startBusy = false; state.verifierBusy = false; state.hintBusy = false; state.nextBusy = false; state.finishBusy = false; state.speedFinishBusy = false; setGuessLocked(false);
      setFinishFailedUI(false); // also hides Discard + re-enables Next
      $('modal-end').classList.add('hidden');
      toast(L('تم تجاهل النتيجة — ما انحسبت', 'Result discarded — it was not counted'));
      showScreen('screen-home'); // Home restore surfaces the next pending gate, oldest first
    } finally {
      if (discardBusy === discardToken) discardBusy = false; // stale account must not unlock a newer Discard
      syncDiscardBtn();
    }
  });
  on('btn-end-home', 'click', () => {
    $('modal-end').classList.add('hidden');
    state.active = false; showScreen('screen-home');
  });

  on('btn-end-next', 'click', async () => {
    if (state.finishFailed) { toast(L('أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً', 'Retry finishing the round or press Discard result first')); return; }
    if (state.mode === 'solo') { if (await pickNextSolo()) $('modal-end').classList.add('hidden'); }
    else if (state.mode === 'speed' && state.speedFinishFailed && state.verifierRoundId) { $('modal-end').classList.add('hidden'); finishServerSpeed(0); }
    else if (state.mode === 'speed') { if (await startSpeedRound()) $('modal-end').classList.add('hidden'); }
    else if (state.mode === 'daily') {
      $('modal-end').classList.add('hidden');
      const lb = $('daily-leaderboard-card');
      if (lb) lb.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    }
  });

  const SUGG_COOLDOWN_MS = 60 * 1000; // v137 restored: 60s between submissions per browser
  const SUGG_DAILY_MAX = 5;           // v137 restored: max 5 submissions per day per browser
  const SUGG_RATE_KEY = 'sullam_sugg_rate';
  let suggestMode = 'quick'; // 'quick' | 'top10'

  function getSuggestRate() {
    const today = getBaghdadDate();
    try {
      const r = JSON.parse(localStorage.getItem(SUGG_RATE_KEY) || '{}');
      const now = Date.now();
      return {
        date: today,
        count: r.date === today ? Math.max(0, Math.min(SUGG_DAILY_MAX, Math.round(Number(r.count) || 0))) : 0,
        // Future lastAt (clock correction) clamps to now: the wait
        // can never exceed one cooldown.
        lastAt: Math.min(now, Math.max(0, Number(r.lastAt) || 0)),
        fp: typeof r.fp === 'string' ? r.fp.slice(0, 32) : '',
      };
    } catch (e) {
      return { date: today, count: 0, lastAt: 0, fp: '' };
    }
  }
  // Reserve the rate slot BEFORE the submit (multi-tab: re-read right
  // before reserving; a second tab submitting in parallel now sees
  // the reservation). Definitive failure rolls it back; ambiguous
  // failure (abort/network, submit may have landed) keeps it.
  function suggestFpHash(fingerprint) {
    let h = 0x811c9dc5;
    const str = String(fingerprint || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }
  function reserveSuggestRateInner(fpHash, exemptEligible) {
    const r = getSuggestRate();
    // Same-fingerprint retry exemption (rounds12-20): re-sending
    // the identical suggestion after an ambiguous failure (the
    // idempotent-id path) must not hit the cooldown/daily cap its
    // own first attempt created — it is the same submission.
    if (exemptEligible && fpHash && r.fp && r.fp === fpHash) return { ok: true, reservation: null, exempt: true };
    const waitMs = SUGG_COOLDOWN_MS - (Date.now() - r.lastAt);
    if (r.lastAt && waitMs > 0) return { ok: false, waitMs };
    if (r.count >= SUGG_DAILY_MAX) return { ok: false, daily: true };
    const reservation = { date: getBaghdadDate(), count: r.count + 1, lastAt: Date.now(), fp: fpHash || '' };
    try { localStorage.setItem(SUGG_RATE_KEY, JSON.stringify(reservation)); } catch (e) {}
    return { ok: true, reservation };
  }
  // Web Locks (rounds12-20): the read-modify-write reservation is
  // atomic across tabs where supported; sync fallback otherwise.
  async function reserveSuggestRate(fpHash, exemptEligible) {
    try {
      if (navigator.locks && navigator.locks.request) {
        return await navigator.locks.request('sullam-sugg-rate', () => reserveSuggestRateInner(fpHash, exemptEligible));
      }
    } catch (e) { /* fall through to unlocked reserve */ }
    return reserveSuggestRateInner(fpHash, exemptEligible);
  }
  function rollbackSuggestRate(reservation) {
    if (!reservation) return;
    try {
      const cur = JSON.parse(localStorage.getItem(SUGG_RATE_KEY) || 'null');
      if (cur && cur.lastAt === reservation.lastAt && cur.count === reservation.count) {
        localStorage.setItem(SUGG_RATE_KEY, JSON.stringify({
          date: reservation.date, count: Math.max(0, reservation.count - 1), lastAt: 0,
        }));
      }
    } catch (e) {}
  }
  function recordSuggestSent() { /* reservation already recorded pre-submit */ }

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

  let suggestCategoryIntent = ''; // explicit selection intent only (user pick or preferred question category)
  let suggestCategoryUserSelected = false;
  let suggestCatsLoaded = false; // sel.value is only trusted once real categories have populated it
  let suggestCatsSignature = '';
  function populateSuggestCategories(preferredId) {
    const sel = $('sugg-cat');
    if (!sel) return;
    // Unchanged category set: do not rebuild the <select> under an
    // open modal / focused picker (data reload race).
    const signature = `${isEn() ? 'en' : 'ar'}|` + CATEGORIES.map((c) => `${c.id}:${c.name}`).join('|'); // language in signature: unavailable-category label is L()-built
    if (signature && signature === suggestCatsSignature && !preferredId
        && document.activeElement === sel) return;
    suggestCatsSignature = signature;
    if (preferredId && !suggestCategoryUserSelected) suggestCategoryIntent = preferredId;
    // Explicit intent (user pick / preferred) wins over defaults and
    // is never silently replaced when data (re)loads. A pre-load
    // default is NOT intent: the old placeholder 'gen' used to stick
    // as the desired category after load even when the admin had
    // deleted gen and the user never chose it, displaying a real
    // «أسئلة عامة» and submitting category:"gen".
    const explicit = suggestCategoryIntent || '';
    const desired = explicit || (suggestCatsLoaded ? sel.value : '');
    if (!CATEGORIES.length) {
      const opts = [`<option value="">${L('جارٍ تحميل الأقسام…', 'Loading categories…')}</option>`,
        `<option value="new_cat">${L('قسم جديد مقترح', 'Proposed new category')}</option>`];
      sel.innerHTML = opts.join('');
      sel.value = explicit === 'new_cat' ? 'new_cat' : '';
      return;
    }
    suggestCatsLoaded = true;
    const opts = CATEGORIES.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(catDisplayName(c))}</option>`);
    opts.push(`<option value="new_cat">${L('قسم جديد مقترح', 'Proposed new category')}</option>`);
    const exists = (id) => id === 'new_cat' || CATEGORIES.some((c) => c.id === id);
    if (explicit && !exists(explicit)) {
      // Explicit pick no longer exists: keep it visible as
      // unavailable so submit rejects it and the user must make a
      // real choice, instead of silently retargeting the suggestion.
      const label = `${explicit === 'gen' ? L('أسئلة عامة', 'General questions') : explicit} ${L('(لم يعد متوفراً)', '(no longer available)')}`;
      opts.unshift(`<option value="${escapeHtml(explicit)}">${escapeHtml(label)}</option>`);
      sel.innerHTML = opts.join('');
      sel.value = explicit;
      return;
    }
    sel.innerHTML = opts.join('');
    // Default to the first real category without recording it as
    // intent; a non-explicit stale value falls back the same way.
    sel.value = desired && exists(desired) ? desired : CATEGORIES[0].id;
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
      btnQ.setAttribute('aria-pressed', isQuick ? 'true' : 'false');
      btnT.setAttribute('aria-pressed', !isQuick ? 'true' : 'false');
    }
    if (paneQ) paneQ.classList.toggle('hidden', !isQuick);
    if (paneT) paneT.classList.toggle('hidden', isQuick);
  }

  function updateQuickPreview() {
    const ta = $('sugg-answers-text');
    const box = $('sugg-quick-preview');
    if (!ta || !box) return;
    const items = parseAnswersText(ta.value);
    const srCount = $('sugg-quick-count-sr');
    if (srCount) srCount.textContent = items.length
      ? L(`${items.length} من 10 إجابات`, `${items.length} of 10 answers`) : '';
    if (!items.length) {
      box.innerHTML = `<span class="text-[11px] text-[var(--ink-muted)]">${L('اكتب كل إجابة بسطر (أو افصلها بفاصلة) — بحد أقصى 10.', 'Write each answer on its own line (or separate with commas) — up to 10.')}</span>`;
      return;
    }
    box.innerHTML = items.map((item, idx) =>
      `<span class="i18n-skip inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border border-[var(--border)]/50 bg-[var(--bg-card)] max-w-full break-words" dir="auto"><b class="text-[var(--accent-2)]">${idx + 1}.</b> ${escapeHtml(item)}</span>`
    ).join('') + `<span class="text-[11px] font-bold text-[var(--sage)] self-center mr-1">(${items.length}/10)</span>`;
  }

  // Static error strings carry exact {ar,en} entries in js/i18n.js,
  // so the walker repaints them both ways while the modal is open.
  // Dynamic ones (wait seconds / daily limit) cannot be exact-mapped:
  // they are passed as an {ar,en} pair, stored here, and repainted
  // by rerenderDynamic on a cross-tab language toggle.
  let lastSuggestErrorPair = null;
  function showSuggestError(msg) {
    const box = $('sugg-error');
    if (!box) return;
    if (msg && typeof msg === 'object') {
      lastSuggestErrorPair = { ar: String(msg.ar || ''), en: String(msg.en || msg.ar || '') };
      box.textContent = isEn() ? lastSuggestErrorPair.en : lastSuggestErrorPair.ar;
    } else {
      lastSuggestErrorPair = null;
      box.textContent = msg || '';
    }
    box.classList.toggle('hidden', !box.textContent);
    if (!box.textContent) document.querySelectorAll('#modal-suggest [aria-invalid="true"]')
      .forEach((el) => el.removeAttribute('aria-invalid'));
  }
  function repaintSuggestError() {
    const box = $('sugg-error');
    if (box && lastSuggestErrorPair && !box.classList.contains('hidden')) {
      box.textContent = isEn() ? lastSuggestErrorPair.en : lastSuggestErrorPair.ar;
    }
  }
  const suggestWaitPair = (secs) => ({
    ar: `انتظر ${secondsPhraseIn(secs, false)} قبل إرسال اقتراح جديد.`,
    en: `Wait ${secondsPhraseIn(secs, true)} before sending a new suggestion.`,
  });
  const suggestDailyLimitPair = () => ({
    ar: `وصلت للحد اليومي للاقتراحات (${SUGG_DAILY_MAX} باليوم). شكراً لحماسك، ننتظرك باجر!`,
    en: `You reached the daily suggestion limit (${SUGG_DAILY_MAX} per day). Thanks — see you tomorrow!`,
  });

  let suggestHistoryPushed = false; // overlay entry owned by suggest modal (v116)
  let suggestGen = 0; // modal session generation: a submit completing after close/reopen must not reset/show success over the new draft
  let suggSubmitting = false; // token object while a submit owns the lock
  let suggestPopWaiter = null; // reset's deferred Home push, run once our suppressed pops are consumed
  let suggestSuppressExpected = 0; // queued traversals our suppress flag must swallow
  let suggestSuppressTimer = null;
  function notifySuggestPopConsumed() {
    const waiter = suggestPopWaiter;
    suggestPopWaiter = null;
    if (waiter) waiter();
  }
  function armSuggestSuppress(expected) {
    suggestSuppressExpected = expected;
    window.__sullamSuggestSuppressPop = 1;
    clearTimeout(suggestSuppressTimer);
    // A traversal that never fires (history bottom) must not leak
    // the flag into eating a later genuine Back.
    suggestSuppressTimer = setTimeout(() => {
      suggestSuppressExpected = 0;
      window.__sullamSuggestSuppressPop = 0;
      notifySuggestPopConsumed();
    }, 1000);
  }
  function popSuggestHistoryEntry() {
    if (!suggestHistoryPushed) return false;
    suggestHistoryPushed = false;
    // A dialog button-close may already have a suppressed traversal
    // queued ahead of ours: expect both, or the first popstate
    // would be mistaken for ours and the second left to navigate.
    armSuggestSuppress(1 + (window.__sullamDialogSuppressPop ? 1 : 0));
    try { history.back(); return true; } catch (e) {
      clearTimeout(suggestSuppressTimer);
      suggestSuppressExpected = 0;
      window.__sullamSuggestSuppressPop = 0;
      return false;
    }
  }
  let suggestOpener = null; // focus returns here on close
  // Built-once L() paragraphs in the suggest modal: the modal markup
  // is injected once, in whichever language was active then, so a
  // later toggle left these in the build language. Single source for
  // the markup below and the repaint on every open; js/i18n.js also
  // carries these exact pairs so a toggle while the modal is open
  // (e.g. cross-tab) repaints them too — keep all three in sync.
  const SUGGEST_STATIC_TEXT = {
    'sugg-author-note': ['اختياري ويشوفه صاحب اللعبة — لا تكتب إيميلك أو رقمك أو كلمة سرك أو أي بيانات شخصية.', 'Optional, and the game owner will see it — do not write your email, phone number, password or any personal data.'],
    'sugg-quick-label': ['إجاباتك مرتّبة من المركز الأول للأخير — رقم 1 هو الأعلى، كل إجابة بسطر', 'Your answers ranked from first to last — #1 is the top answer, one per line'],
    'sugg-top10-instructions': ['رتّبها من المركز الأول إلى العاشر — رقم 1 هو الأعلى. اكتب على الأقل 3 إجابات (والأفضل كل العشرة حتى ننشره بسرعة)، واملأ من المركز الأول بدون فراغات:', 'Rank them from #1 (top) to #10. Write at least 3 answers (all ten is best), filling from rank 1 with no gaps:'],
    'sugg-note-privacy': ['يشوفها صاحب اللعبة — لا تكتب إيميل أو رقم تلفون أو كلمة سر أو بيانات شخصية.', 'The game owner will see it — do not write an email, phone number, password or personal data.'],
    'sugg-terms': ['الاقتراح يرتبط بحسابك، وتگدر اللعبة تستخدمه أو تعدّله بدون مقابل، والاسم الاختياري ينحفظ على هذا الجهاز. التفاصيل بصفحة الخصوصية.', 'Your suggestion is linked to your account, may be used or edited in the game without payment, and the optional name is remembered on this device. See the privacy page for details.'],
  };
  function repaintSuggestStaticText() {
    Object.keys(SUGGEST_STATIC_TEXT).forEach((id) => {
      const el = $(id);
      if (el) el.textContent = L(SUGGEST_STATIC_TEXT[id][0], SUGGEST_STATIC_TEXT[id][1]);
    });
    // Rank inputs are likewise built once with L() placeholder/aria.
    for (let i = 0; i < 10; i++) {
      const inp = $(`sugg-item-${i}`);
      if (!inp) continue;
      const label = L(`المركز #${i + 1}`, `Rank #${i + 1}`);
      inp.placeholder = label;
      inp.setAttribute('aria-label', label);
    }
  }
  function openSuggestModal(preferredCat) {
    if (!$('modal-suggest') || !$('modal-suggest').classList.contains('hidden')) return;
    suggestOpener = document.activeElement && document.activeElement !== document.body
      ? document.activeElement : null;
    suggestGen += 1; // new modal session: any in-flight submit now belongs to a stale session
    // An explicit context (end-of-round category) beats a stale
    // manual pick from an earlier session.
    if (preferredCat) suggestCategoryUserSelected = false;
    if (!dataLoaded) {
      const sb = $('btn-sugg-submit');
      if (sb) { sb.disabled = true; sb.textContent = L('جارٍ تحميل الأقسام…', 'Loading categories…'); }
      ensureDataReady().then((ok) => {
        populateSuggestCategories(preferredCat);
        const b2 = $('btn-sugg-submit');
        if (!b2 || suggSubmitting) return;
        if (ok && CATEGORIES.length) { b2.disabled = false; b2.textContent = 'إرسال الاقتراح'; }
        else {
          b2.disabled = false;
          b2.textContent = L('تعذر تحميل الأقسام — حاول مرة ثانية', 'Categories failed to load — retry');
          showSuggestError(L('تعذر تحميل الأقسام — اضغط الزر حتى تعيد المحاولة.', 'Could not load categories — press the button to retry.'));
        }
      });
    }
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
    setSuggestMode(suggestMode); // expose selected mode (aria-pressed) on first open too
    repaintSuggestStaticText(); // built-once L() text follows the current language
    $('modal-suggest').classList.remove('hidden');
    if (!suggestHistoryPushed) {
      try { history.pushState({ sullamScreen: currentScreen, sullamOverlay: 'modal-suggest' }, '', location.pathname + location.search); suggestHistoryPushed = true; } catch (e) {}
    }
    // Autofocus only with a fine pointer: on touch it raises the
    // keyboard over the form before the user reads anything.
    setTimeout(() => {
      if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) titleEl.focus();
      else { const h = $('sugg-heading'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
    }, 60);
  }

  // Button/Esc/backdrop close pops our pushed entry (suppressed, like
  // dialog.js) so the next Back is not a dead press on the same screen;
  // Back-close (viaPop) already consumed it (v116).
  function closeSuggestModal(viaPop) {
    suggestGen += 1; // closing ends the session: an in-flight submit's completion must not touch a later draft
    const m = $('modal-suggest');
    if (m) m.classList.add('hidden');
    if (!viaPop) popSuggestHistoryEntry();
    else suggestHistoryPushed = false;
    // Restore focus to the opener when it is still visible (the
    // end-of-round opener sits in a hidden modal — skip then).
    // Deferred past the overlay MutationObserver: the background is
    // still inert in this synchronous turn (syncOverlayInert runs
    // from that observer), so an immediate focus() on the opener /
    // heading silently failed and focus dropped to <body>. The
    // observer microtask was queued by the class change above, so
    // queueMicrotask here runs after it has un-inerted the page.
    const opener = suggestOpener;
    suggestOpener = null;
    const genAtClose = suggestGen;
    queueMicrotask(() => {
      // Reopened (or closed again) since: the new session owns focus.
      if (genAtClose !== suggestGen) return;
      const modal = $('modal-suggest');
      if (modal && !modal.classList.contains('hidden')) return;
      // A dialog / login gate / another overlay now owns the screen:
      // never pull focus into the inert background behind it. An
      // opener inside that top overlay is still a valid target.
      const topId = topmostOverlayId();
      const topEl = topId && topId !== 'sullam-dialog' ? $(topId) : null;
      if (topId === 'sullam-dialog' || document.body.classList.contains('gate-open')) return;
      if (opener && document.contains(opener) && !opener.closest('.hidden')
          && (!topEl || topEl.contains(opener))) {
        try { opener.focus({ preventScroll: true }); } catch (e) {}
      } else if (!topEl) {
        // Opener inside the now-hidden end modal: land on the screen
        // heading instead of dropping focus to <body>.
        const screenEl = $(currentScreen);
        const heading = screenEl && screenEl.querySelector('h1, h2');
        if (heading) {
          if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
          try { heading.focus({ preventScroll: true }); } catch (e) {}
        }
      }
    });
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
    suggestCategoryIntent = '';
    suggestCategoryUserSelected = false;
  }

  // Sign-out / account switch: the next account must not inherit the
  // previous draft, author, or category, and the modal's history
  // entry must be popped (suppressed) instead of left as a dead Back.
  function clearSuggestDraft() {
    suggestGen += 1; // in-flight submit completion belongs to the old session
    const modal = $('modal-suggest');
    if (modal) {
      try { resetSuggestForm(); } catch (e) {}
      const author = $('sugg-author'); if (author) author.value = '';
      const formWrap = $('sugg-form-wrap'); if (formWrap) formWrap.classList.remove('hidden');
      const successWrap = $('sugg-success-wrap'); if (successWrap) successWrap.classList.add('hidden');
      modal.classList.add('hidden');
    }
    try { localStorage.removeItem('sullam_sugg_author'); } catch (e) {}
    suggestCategoryIntent = '';
    suggestCategoryUserSelected = false;
    const sel = $('sugg-cat');
    if (sel) { sel.value = ''; populateSuggestCategories(); }
    // Release the submit lock for the next account: a hung
    // getIdToken/submit from the old account must not block it
    // forever. Token guard in submitSuggestion's finally stops the
    // stale submit unlocking a newer one.
    suggSubmitting = false;
    const submitBtn = $('btn-sugg-submit');
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'إرسال الاقتراح'; }
    // Returns true when a suppressed history traversal is queued:
    // the caller (account reset) must defer its Home pushState
    // until that pop is consumed, or the queued traversal lands
    // on the dead suggest entry under the new Home entry.
    return popSuggestHistoryEntry();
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
        display: none;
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
          <input id="sugg-item-${i}" type="text" maxlength="80" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="${L(`المركز #${i + 1}`, `Rank #${i + 1}`)}" aria-label="${L(`المركز #${i + 1}`, `Rank #${i + 1}`)}" class="sugg-input text-xs py-1.5" />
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
            <p class="text-[11px] text-[var(--ink-muted)]">شاركنا فكرتك أو قائمتك من 10 إجابات — نراجع كل الاقتراحات ونضيف الأفضل للعبة.</p>
          </div>
          <button id="btn-close-sugg" type="button" class="sketch-btn btn-paper w-11 h-11 flex items-center justify-center text-sm shrink-0" aria-label="إغلاق">✕</button>
        </div>

        <div id="sugg-form-wrap">
          <form id="sugg-form" method="post" class="space-y-3.5" novalidate>
            <!-- Honeypot anti-bot field: display:none + inert wrapper,
                 so it is not focusable and aria-hidden is consistent;
                 bots that fill every field still trip it via .value -->
            <div class="sugg-hp-field" aria-hidden="true" inert>
              <input id="sugg-hp" type="text" name="sullam_contact_check" tabindex="-1" autocomplete="off" />
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-cat">القسم *</label>
                <select id="sugg-cat" class="sugg-input text-xs sm:text-sm"></select>
                <input id="sugg-new-cat" type="text" maxlength="60" autocomplete="off" aria-label="اسم القسم المقترح" placeholder="اسم القسم المقترح" class="sugg-input text-xs sm:text-sm mt-2 hidden" />
              </div>
              <div>
                <label class="block text-xs font-bold mb-1" for="sugg-author">اسمك أو حسابك (اختياري)</label>
                <p id="sugg-author-note" class="text-xs text-[var(--ink-soft)] leading-relaxed mb-1">${L(SUGGEST_STATIC_TEXT['sugg-author-note'][0], SUGGEST_STATIC_TEXT['sugg-author-note'][1])}</p>
                <input id="sugg-author" type="text" maxlength="60" autocomplete="nickname" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="مثال: @username أو محمد" class="sugg-input text-xs sm:text-sm" />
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
                <button id="sugg-mode-quick" type="button" aria-pressed="true" class="sketch-btn btn-blue flex-1 py-2 text-xs">إرسال سريع (الأسهل)</button>
                <button id="sugg-mode-top10" type="button" aria-pressed="false" class="sketch-btn btn-paper flex-1 py-2 text-xs">قائمة الـ 10 كاملة</button>
              </div>

              <!-- Mode A: Quick free-text -->
              <div id="sugg-pane-quick" class="space-y-2">
                <label id="sugg-quick-label" class="block text-xs font-bold" for="sugg-answers-text">${L(SUGGEST_STATIC_TEXT['sugg-quick-label'][0], SUGGEST_STATIC_TEXT['sugg-quick-label'][1])}</label>
                <textarea id="sugg-answers-text" rows="4" maxlength="1000" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="تگدر تكتب الإجابات هنا (كل إجابة بسطر) أو تتركه فارغ وتكتفي بفكرة السؤال..." class="sugg-input text-xs leading-relaxed"></textarea>
                <div id="sugg-quick-preview" aria-hidden="true" class="flex flex-wrap gap-1.5 min-h-[24px] p-2 rounded-lg bg-[var(--bg-soft)]/70 border border-dashed border-[var(--border)]/35"></div>
                <span id="sugg-quick-count-sr" class="visually-hidden i18n-skip" role="status" aria-live="polite"></span>
              </div>

              <!-- Mode B: 10 numbered slots -->
              <div id="sugg-pane-top10" class="hidden space-y-2">
                <p id="sugg-top10-instructions" class="text-[11px] text-[var(--ink-muted)]">${L(SUGGEST_STATIC_TEXT['sugg-top10-instructions'][0], SUGGEST_STATIC_TEXT['sugg-top10-instructions'][1])}</p>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${top10Html}</div>
              </div>
            </div>

            <div>
              <label class="block text-xs font-bold mb-1" for="sugg-note">ملاحظة أو مصدر الترتيب (اختياري)</label>
              <p id="sugg-note-privacy" class="text-xs text-[var(--ink-soft)] leading-relaxed mb-1">${L(SUGGEST_STATIC_TEXT['sugg-note-privacy'][0], SUGGEST_STATIC_TEXT['sugg-note-privacy'][1])}</p>
              <textarea id="sugg-note" rows="2" maxlength="400" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="مثال: حسب تصنيف الفيفا، أو ملاحظة لتلميح معيّن" class="sugg-input text-xs"></textarea>
            </div>

            <div id="sugg-error" role="alert" class="hidden text-xs font-bold px-3 py-2 rounded-lg border-2 border-dashed border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10"></div>
            <p id="sugg-terms" class="text-xs text-[var(--ink-soft)] leading-relaxed">${L(SUGGEST_STATIC_TEXT['sugg-terms'][0], SUGGEST_STATIC_TEXT['sugg-terms'][1])}</p>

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
        <div class="text-center sm:text-start">
          <div class="font-bold text-sm">عندك فكرة سؤال أو قائمة من 10 إجابات؟</div>
          <div class="text-[11px] text-[var(--ink-muted)]">اقترحها علينا وراح نراجعها، وإذا ناسبت اللعبة نضيفها.</div>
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
      if (e.key !== 'Escape' || e.repeat) return; // held-key repeat closes nothing more
      if (!modal.classList.contains('hidden') && topmostOverlayId() === 'modal-suggest') closeSuggestModal();
    });

    on('sugg-cat', 'change', () => {
      const sel = $('sugg-cat');
      if (sel) { suggestCategoryIntent = sel.value; suggestCategoryUserSelected = true; }
      const nc = $('sugg-new-cat');
      if (nc) nc.classList.toggle('hidden', !sel || sel.value !== 'new_cat');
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
    if (suggSubmitting) { toast(L('جارٍ إرسال اقتراحك السابق — انتظر لحظة', 'Your previous suggestion is still sending — wait a moment')); return; } // locked submit (e.g. Enter) is never silent
    const gen = suggestGen; // this modal session; completion UI applies only if it is still current
    const sessionGenAtSubmit = state.sessionGen; // sign-out/switch must not re-save the author
    // Lock + disable BEFORE any await (getIdToken included): a double
    // tap during token fetch used to submit the suggestion twice.
    const submitToken = {};
    suggSubmitting = submitToken;
    const btn = $('btn-sugg-submit');
    if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الإرسال...'; }
    try { await submitSuggestionInner(e, gen, sessionGenAtSubmit); }
    finally {
      // Token guard: account reset cleared our lock and a newer
      // submit may own it now — a stale finally must not unlock it.
      if (suggSubmitting === submitToken) {
        suggSubmitting = false;
        if (btn) { btn.disabled = false; btn.textContent = 'إرسال الاقتراح'; }
      }
    }
  }
  async function submitSuggestionInner(e, gen, sessionGenAtSubmit) {
    const sameSession = () => gen === suggestGen;
    const suggError = (msg) => { if (sameSession()) showSuggestError(msg); }; // stale completion never paints over a new draft
    const modeAtSubmit = suggestMode; // captured pre-await: close/reopen + mode toggle must not change this submission
    suggError('');

    // Honeypot bot check — silently fake success without touching Firebase
    if ($('sugg-hp').value.trim()) {
      if (sameSession()) {
        $('sugg-form-wrap').classList.add('hidden');
        $('sugg-success-wrap').classList.remove('hidden');
      }
      return;
    }

    // Suggestions go through the worker (SullamVerifier.suggest),
    // which owns auth/rate-limit/dedupe. No direct RTDB write
    // fallback: verifier off = honestly unavailable.
    if (!verifierOn() || !window.SullamVerifier.suggest) {
      suggError(L('إرسال الاقتراحات غير متاح حالياً — حاول لاحقاً.', 'Sending suggestions is unavailable right now — try again later.'));
      return;
    }

    const rate = getSuggestRate();
    // A pending idempotent attempt may be this same suggestion
    // retrying: don't fail fast here, the reserve step exempts an
    // identical fingerprint and blocks a changed one.
    let hasPendingSugg = false;
    try { hasPendingSugg = Boolean(sessionStorage.getItem('sullam_sugg_pending')); } catch (e) {}
    const waitMs = rate.lastAt ? SUGG_COOLDOWN_MS - (Date.now() - rate.lastAt) : 0;
    if (!hasPendingSugg && waitMs > 0) {
      const secs = Math.ceil(waitMs / 1000);
      suggError(suggestWaitPair(secs));
      return;
    }
    if (!hasPendingSugg && rate.count >= SUGG_DAILY_MAX) {
      suggError(suggestDailyLimitPair());
      return;
    }
    if (!CATEGORIES.length) {
      // Categories never loaded: filing under new_cat by default
      // misfiles real-category suggestions. Load, then retry.
      suggError(L('الأقسام بعدها تتحمل — انتظر لحظة وحاول مرة ثانية.', 'Categories are still loading — wait a moment and try again.'));
      const okCats = await ensureDataReady();
      populateSuggestCategories();
      if (okCats && CATEGORIES.length && sameSession()) {
        suggError(L('انحملت الأقسام — اضغط إرسال مرة ثانية.', 'Categories loaded — press submit again.'));
      }
      return;
    }

    // Only a category that currently exists (or new_cat) may be
    // submitted: no 'gen' fallback for a deleted/pre-load default.
    const categoryRaw = ($('sugg-cat').value || '').trim().slice(0, 40);
    const allowedCats = new Set([...CATEGORIES.map((c) => c.id), 'new_cat']);
    if (!allowedCats.has(categoryRaw) || !/^[A-Za-z0-9_-]{1,40}$/.test(categoryRaw)) {
      suggError(L('اختر قسماً متوفراً من القائمة.', 'Choose an available category from the list.'));
      return;
    }
    const category = categoryRaw;
    // Strip invisible/bidi chars from EVERY field (rules reject
    // them in title/note/answers; items stored them): pasted ZWNJ/
    // RLM used to 403 and read as a suspended account.
    const cleanSugg = (v, max, multiline) => String(v || '')
      .replace(multiline
        ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g
        : /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .trim().slice(0, max);
    const title = cleanSugg($('sugg-title').value, 160);
    const author = cleanSugg($('sugg-author').value, 60);
    const note = cleanSugg($('sugg-note').value, 400, true);

    if (title.length < 5 || !/[\p{L}\p{N}]/u.test(title)) {
      suggError(L('اكتب عنوان سؤال واضح (5 أحرف على الأقل وبيه حروف أو أرقام).',
        'Write a clear question title (at least 5 characters, with letters or numbers).'));
      const titleField = $('sugg-title');
      titleField.setAttribute('aria-invalid', 'true');
      titleField.setAttribute('aria-describedby', 'sugg-error');
      titleField.focus();
      return;
    }

    let items = [];
    let rawAnswers = '';
    if (modeAtSubmit === 'top10') {
      const seenItems = new Set();
      let gapAt = -1;
      for (let i = 0; i < 10; i++) {
        const val = cleanSugg($(`sugg-item-${i}`).value || '', 80);
        if (!val) { if (gapAt < 0) gapAt = i; continue; }
        if (gapAt >= 0) {
          suggError(L(`اكو فراغ بمركز #${gapAt + 1} — عبّي المراكز بالترتيب من #1 بدون فراغات حتى ما تتغير مراكز إجاباتك.`, `Rank #${gapAt + 1} is empty — fill ranks in order from #1 with no gaps so your answers keep their ranks.`));
          $(`sugg-item-${gapAt}`).focus();
          return;
        }
        const normKey = normalize(val);
        if (seenItems.has(normKey)) {
          suggError(L(`الإجابة بمركز #${i + 1} مكررة — احذف التكرار حتى ما تتغير مراكز إجاباتك.`, `The answer at rank #${i + 1} is a duplicate — remove it so your answers keep their ranks.`));
          $(`sugg-item-${i}`).focus();
          return;
        }
        seenItems.add(normKey); items.push(val);
      }
      if (items.length < 3) {
        suggError(L('في وضع «قائمة الـ 10»، اكتب 3 إجابات على الأقل أو حوّل لوضع «إرسال سريع».',
          'In Full top-10 list mode, write at least 3 answers or switch to Quick send.'));
        return;
      }
      rawAnswers = items.join('\n').slice(0, 1000);
    } else {
      rawAnswers = cleanSugg($('sugg-answers-text').value, 1000, true);
      if (rawAnswers) items = parseAnswersText(rawAnswers);
    }

    // Suggestions require a signed-in account since v107 (guest counts):
    // rules bind authorUid to the auth uid, closing unauthenticated flood.
    const suggUid = window.SullamMultiplayer && window.SullamMultiplayer.getUid ? window.SullamMultiplayer.getUid() : '';
    // Bounded token fetch: a hung getIdToken must not hold the
    // submit lock forever (null = timed out, '' = no token).
    const suggToken = window.SullamMultiplayer && window.SullamMultiplayer.getIdToken
      ? await Promise.race([
        window.SullamMultiplayer.getIdToken().catch(() => ''),
        new Promise((r) => setTimeout(() => r(null), 8000)),
      ]) : '';
    if (sessionGenAtSubmit !== state.sessionGen || currentUid() !== suggUid) {
      suggError(L('تغير تسجيل دخولك أثناء الإرسال — راجع الاقتراح وحاول مرة ثانية.', 'Your sign-in changed while sending — review the suggestion and try again.'));
      return;
    }
    if (suggToken === null) {
      suggError(L('تعذر تأكيد تسجيل دخولك حالياً — تأكد من الاتصال وحاول مرة ثانية.', 'Could not confirm your sign-in right now — check your connection and try again.'));
      return;
    }
    if (!suggUid || !suggToken) {
      suggError(L('سجل دخولك أول حتى ترسل اقتراح.', 'Sign in first to send a suggestion.'));
      return;
    }
    // Idempotent id: an ambiguous failure (submit landed, response
    // lost) retries with the SAME id+payload instead of duplicating.
    const proposedCategory = category === 'new_cat' ? cleanSugg(($('sugg-new-cat') || {}).value || '', 60) : '';
    if (category === 'new_cat' && proposedCategory.length < 2) { suggError(L('اكتب اسم القسم المقترح.', 'Write the proposed category name.')); const nc = $('sugg-new-cat'); if (nc) { nc.classList.remove('hidden'); nc.focus(); } return; }
    const payloadFingerprint = [suggUid, category, proposedCategory, title, modeAtSubmit, author, note, rawAnswers].join('\u0001');
    let id = '';
    let reusedId = false;
    try {
      const pending = JSON.parse(sessionStorage.getItem('sullam_sugg_pending') || 'null');
      if (pending && (pending.fingerprint === suggestFpHash(payloadFingerprint)
          || pending.fingerprint === payloadFingerprint)
          && /^s_[A-Za-z0-9_]{4,40}$/.test(String(pending.id || ''))) {
        id = pending.id; reusedId = true;
      }
    } catch (e) {}
    if (!id) {
      const rand = (window.crypto && crypto.getRandomValues)
        ? [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14)
        : Math.random().toString(36).slice(2, 12);
      id = `s_${Date.now().toString(36)}_${rand}`;
      // Store only a hash of the payload, never the suggestion text.
      try { sessionStorage.setItem('sullam_sugg_pending', JSON.stringify({ id, fingerprint: suggestFpHash(payloadFingerprint) })); } catch (e) {}
    }
    const payload = {
      authorUid: suggUid,
      id,
      category,
      title,
      mode: modeAtSubmit,
      status: 'new', lang: isEn() ? 'en' : 'ar',
    };
    if (proposedCategory) payload.proposedCategory = proposedCategory;
    if (author) payload.author = author;
    if (note) payload.note = note;
    if (rawAnswers) payload.answers = rawAnswers;
    if (items.length) payload.items = items;

    // Reserve cooldown/daily slot right before the submit, re-reading
    // storage so a parallel tab's reservation is honoured.
    // Exemption only for an idempotent retry (reused pending id):
    // a fresh identical submit after a success still cools down.
    const reserved = await reserveSuggestRate(suggestFpHash(payloadFingerprint), reusedId);
    if (!reserved.ok) {
      suggError(reserved.daily
        ? suggestDailyLimitPair()
        : L('انتظر دقيقة قبل إرسال اقتراح جديد.', 'Wait a minute before sending a new suggestion.'));
      return;
    }
    try {
      // Client cooldown above is UX only; the worker enforces the
      // real per-account limit and dedupes on the idempotent id.
      try {
        await window.SullamVerifier.suggest(payload);
      } catch (err) {
        const status = Number(err && err.status) || 0;
        const code = String((err && err.code) || '');
        // Only an explicit already-sent verdict is success. A 409
        // suggestion_conflict means the id belongs to someone else
        // and this suggestion did NOT land — clear the pending id
        // so the next submit mints a fresh one, and surface it.
        if (code === 'suggestion_conflict') {
          try { sessionStorage.removeItem('sullam_sugg_pending'); } catch (e) {}
          throw err;
        }
        if (code !== 'already_sent' && code !== 'duplicate') throw err;
      }
      try { sessionStorage.removeItem('sullam_sugg_pending'); } catch (e) {}

      // Re-save the author only for the same signed-in session that
      // submitted: a success landing after sign-out/switch must not
      // resurrect the old account's author for the next user.
      if (author && sessionGenAtSubmit === state.sessionGen && currentUid() === suggUid) {
        try { localStorage.setItem('sullam_sugg_author', author); } catch (err) {}
      }
      recordSuggestSent(); // reservation already applied pre-submit
      if (sameSession()) {
        resetSuggestForm();
        $('sugg-form-wrap').classList.add('hidden');
        $('sugg-success-wrap').classList.remove('hidden');
        Sound.correct(1);
        const doneBtn = $('btn-sugg-done'); if (doneBtn) doneBtn.focus();
      }
      // Stale session: leave the new draft and form exactly as typed —
      // no reset, no success screen over it.
    } catch (err) {
      // Worker error mapping. Definitive HTTP rejections roll the
      // client reservation back (the player is not punished for a
      // 401/403); 429 keeps it, so the client cooldown mirrors the
      // server wait. Timeout/network is ambiguous: keep
      // reservation + pending id so the retry is idempotent and
      // the cooldown is not bypassed.
      const status = Number(err && err.status) || 0;
      const code = String((err && err.code) || '');
      const data = (err && err.data) || {};
      let msg;
      if (status === 429 || /rate_limited|daily_limit|too_many/.test(code)) {
        const daily = Boolean(data.daily || data.scope === 'daily' || /daily/.test(code));
        const waitSecs = Math.ceil((Number(data.retryAfterMs) || 0) / 1000);
        msg = daily
          ? suggestDailyLimitPair()
          : waitSecs > 0
            ? suggestWaitPair(waitSecs)
            : L('انتظر دقيقة قبل إرسال اقتراح جديد.', 'Wait a minute before sending a new suggestion.');
      } else if (code === 'suggestion_conflict') {
        rollbackSuggestRate(reserved.reservation);
        msg = L('صار تعارض بالإرسال — اضغط إرسال مرة ثانية وراح يوصل اقتراحك.', 'A send conflict occurred — press send again and your suggestion will go through.');
      } else if (status === 401 || code === 'auth_required' || code === 'invalid_token' || code === 'bad_token') {
        rollbackSuggestRate(reserved.reservation);
        msg = L('انتهت جلسة تسجيل دخولك — سجل دخولك مرة ثانية وحاول.', 'Your sign-in session expired — sign in again and retry.');
      } else if (status === 400 || /invalid|validation/.test(code)) {
        rollbackSuggestRate(reserved.reservation);
        msg = L('الاقتراح بيه محتوى غير مدعوم — راجع العنوان والإجابات وحاول مرة ثانية.', 'The suggestion contains unsupported content — review the title and answers and try again.');
      } else if (status === 403 || code === 'banned') {
        rollbackSuggestRate(reserved.reservation);
        msg = L('تعذر الإرسال حالياً — يمكن حسابك موقوف أو الصلاحيات تغيرت. جرّب لاحقاً.', 'Could not send right now — your account may be suspended or permissions changed. Try later.');
      } else if (code === 'verifier_timeout' || (err && err.name === 'AbortError')) {
        msg = L('انتهت مهلة الإرسال — يمكن وصل اقتراحك. حاول مرة ثانية وراح نتأكد بدون تكرار.', 'Sending timed out — your suggestion may have arrived. Try again and we will confirm without duplicating it.');
      } else if (code === 'verifier_network' || !status) {
        msg = L('تعذر إرسال الاقتراح حالياً، تأكد من الاتصال بالإنترنت.', 'Could not send the suggestion — check your internet connection.');
      } else {
        rollbackSuggestRate(reserved.reservation);
        msg = L('تعذر إرسال الاقتراح حالياً — حاول لاحقاً.', 'Could not send the suggestion right now — try again later.');
      }
      suggError(msg);
      // suggSubmitting/button unlock lives in submitSuggestion's finally
    }
  }

  /* -------------------------------------------------------------------
     NAVIGATION, THEME & SOUND
     ------------------------------------------------------------------- */
  // Solo/Golden pending-record bad_token recovery (background, no
  // UI hijack): the stored result token died before recording, so
  // re-finish the round directly — the worker re-mints a fresh
  // token for a finished round (retained 7 days) — and record with
  // it. The pending slot (kept by multiplayer.js) is cleared only
  // on success or a definitive dead round (round_not_found, or
  // round_finished = Golden finish window passed with no token);
  // network failure keeps the slot and schedules a retry (the
  // multiplayer 90s pending timer re-dispatches too; the in-flight
  // + 60s cooldown map dedupes twin signals and retry loops).
  const roundBadTokenRecovery = new Map(); // mode:roundId -> {at, inFlight, retryTimer}
  function scheduleRoundBadTokenRetry(key, detail, uid0) {
    const entry = roundBadTokenRecovery.get(key);
    if (!entry || entry.retryTimer) return;
    entry.retryTimer = setTimeout(() => {
      const cur = roundBadTokenRecovery.get(key);
      if (cur) cur.retryTimer = null;
      if (currentUid() === uid0) recoverRoundBadToken(detail).catch(() => {});
    }, 90000);
  }
  async function recoverRoundBadToken(detail = {}) {
    const mode = normalizeFinishMode(detail.mode);
    if (mode !== 'solo' && mode !== 'speed') return false;
    const roundId = String(detail.roundId || '');
    const mp = window.SullamMultiplayer;
    if (!roundId || !verifierOn() || !mp || !mp.recordResult) return false;
    const uid0 = currentUid();
    if (!uid0) return false;
    const clearPending = () => { if (mp.clearPendingRecord) mp.clearPendingRecord(uid0, roundId, mode); };
    if (isRoundDiscarded(roundId, uid0)) { clearPending(); clearPersistedFinishPending(roundId, uid0); return false; } // Discard is final
    if (isRoundRecorded(roundId)) { clearPending(); return true; }
    const key = `${mode}:${roundId}`;
    const prev = roundBadTokenRecovery.get(key);
    if (prev && (prev.inFlight || Date.now() - prev.at < 60000)) return false;
    const entry = { at: Date.now(), inFlight: true, retryTimer: prev ? prev.retryTimer : null };
    roundBadTokenRecovery.set(key, entry);
    try {
      // reveal=false: background recovery must not paint/reveal.
      const resp = await window.SullamVerifier.finish(roundId, false);
      if (currentUid() !== uid0) return false; // switched: slot stays keyed to its owner
      if (!resp || !resp.resultToken) { scheduleRoundBadTokenRetry(key, detail, uid0); return false; }
      const result = resp.result || {};
      const numOr = (...vals) => {
        for (const v of vals) if (v != null && Number.isFinite(Number(v))) return Number(v);
        return null;
      };
      const score = numOr(resp.score, result.score, detail.score);
      const found = numOr(resp.found, result.found, detail.found);
      if (score == null || found == null) { scheduleRoundBadTokenRetry(key, detail, uid0); return false; }
      if (isRoundDiscarded(roundId, uid0)) { clearPending(); clearPersistedFinishPending(roundId, uid0); return false; } // discarded while re-finishing
      const ok = await mp.recordResult(mode, score, found, roundId, { token: resp.resultToken, windowId: '' });
      if (currentUid() !== uid0) return false;
      if (ok) {
        markRoundRecorded(roundId);
        clearPending();
        clearPersistedFinishPending(roundId, uid0); // a matching gate slot is done too
        toast(L('انحسبت نتيجتك المعلقة خلاص', 'Your pending result has now been counted'));
        restoreFinishPendingGate({ toast: false }); // stale gate drops; next gate surfaces (defers in live round)
        return true;
      }
      // recordResult re-queues its slot on network failure (and a
      // fresh bad_token re-dispatch is deduped by the map above).
      scheduleRoundBadTokenRetry(key, detail, uid0);
      return false;
    } catch (e) {
      if (e && (e.code === 'round_not_found' || e.code === 'round_finished')) {
        // Definitive dead round: re-finish can never mint a token.
        if (currentUid() === uid0) {
          clearPending();
          toast(L('نتيجة جولة سابقة ما قدرت تنحسب لأن مهلتها انتهت', 'A previous round result could not be counted because its window has passed'));
        }
        return false;
      }
      scheduleRoundBadTokenRetry(key, detail, uid0); // network/timeout: keep slot, retry later
      return false;
    } finally {
      entry.inFlight = false;
    }
  }
  // v146 pending-record bad_token (multiplayer.js) -> recovery.
  // Daily: no getDailyDone() gate — after midnight that returns
  // null for yesterday's record, which is exactly the case that
  // must recover; recoverDailyBadToken reads the stored record /
  // event roundId directly. Solo/Golden: recoverRoundBadToken.
  window.addEventListener('sullam:bad-token', (e) => {
    const d = (e && e.detail) || {};
    if (d.mode === 'daily') { recoverDailyBadToken(null, d).catch(() => {}); return; }
    if (d.mode === 'solo' || d.mode === 'speed' || d.mode === 'golden') {
      recoverRoundBadToken(d).catch(() => {});
    }
  });
  on('go-solo', 'click', async () => {
    const gen = state.sessionGen;
    if (!(await ensureDataReady())) return;
    // Delayed data load must not yank the player out of a round (or
    // another screen/start) they entered while waiting, nor open
    // Categories behind an overlay they opened meanwhile
    // (leaderboard/profile/rules/suggest, a restored finish gate,
    // a dialog, the login gate).
    if (gen !== state.sessionGen || currentScreen !== 'screen-home'
        || state.active || state.startBusy) return;
    const overlayOpen = (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen())
      || document.body.classList.contains('gate-open') // login gate (display-toggled, no hidden class)
      || ['modal-end', 'modal-rules', 'modal-leaderboard', 'profile-drawer', 'modal-avatar-unlock', 'modal-suggest']
        .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    if (overlayOpen) return;
    if (finishGateBlocked()) return; // gate modal dismissed but still pending: surface it, don't open Categories
    renderCategoryGrid();
    showScreen('screen-categories');
  });

  on('go-daily', 'click', async () => {
    if (dailyBusy) { toast(L('جارٍ فتح تحدي اليوم… انتظر لحظة', 'Opening the Daily Challenge… wait a moment')); return; }
    dailyBusy = true; updateDailyCard();
    try { await openDaily(); } finally { dailyBusy = false; updateDailyCard(); }
  });
  async function openDaily() {
    if (finishGateBlocked()) return; // v137
    const mp = window.SullamMultiplayer;
    const uid0 = currentUid();
    const gen0 = state.sessionGen;
    const window0 = getDailyWindow().id;
    const staleDaily = () => gen0 !== state.sessionGen || currentUid() !== uid0;
    // Refresh first: a just-clicked verification link must count without
    // sign-out (stale emailVerified cache, v92).
    const registered = mp ? (mp.refreshRegistered ? await mp.refreshRegistered() : mp.isRegistered()) : false;
    if (staleDaily()) return;
    if (!registered) {
      const authState = mp && mp.authState ? mp.authState() : 'none';
      if (authState === 'guest' && mp.signOutClean && window.SullamDialog) {
        const ok = await window.SullamDialog.confirm(
          L('تحدي اليوم للإيميل المؤكد فقط. تسجيل خروجك كضيف يحذف حساب الضيف ونقاطه نهائياً، وبعدها تقدر تسجل بالإيميل. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. متأكد؟',
            'Daily Challenge is for verified email only. Signing out as guest deletes the guest account and its scores for good, then you can sign in with email. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. Continue?'),
          { title: L('تحدي اليوم', 'Daily Challenge'), confirmText: L('خروج وتسجيل بالإيميل', 'Sign out & use email'), danger: true });
        if (!ok || staleDaily()) return;
        await mp.signOutClean({ skipConfirm: true });
        return;
      }
      if (authState === 'unverified' && mp.openProfile) {
        toast(L('أكد إيميلك حتى تلعب تحدي اليوم — رابط التأكيد تكدر تعيد إرساله من بروفايلك',
          'Verify your email to play the Daily Challenge — you can resend the link from your profile'));
        mp.openProfile();
        return;
      }
      toast(L('لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم', 'Sign in with email to play the Daily Challenge'));
      return;
    }

    if (verifierOn()) {
      const done0 = getDailyDone();
      if (!done0) { await startServerRound('daily'); return; }
      // v137 Daily recovery: done locally but recording/submit never
      // confirmed — recover instead of just showing the locked card.
      if (!done0.recorded || !done0.submittedLb) {
        if (done0.resultToken) {
          // Token on device: record+submit directly (server record
          // writes stats/boards/challenge together); failure queues
          // a pending retry in multiplayer.js.
          const updated = await submitChallengeScore(done0);
          if (staleDaily()) return;
          if (!updated) toast(L('نتيجتك محفوظة — نعيد تسجيلها باللوحة من يرجع النت', 'Your result is saved — we will record it when the connection returns'));
          // fall through to the done view with fresh flags
        } else {
          // No token here: server resume re-finishes (re-minting an
          // expired token) and records. Awaited (rounds12-20) so
          // dailyBusy covers the whole start, not just the tap.
          await startServerRound('daily');
          return;
        }
      }
      // Recorded + submitted: paint the done view directly. An
      // empty pool in the current language / failed titles load
      // must not block reviewing today's result and board.
      const doneNow = getDailyDone();
      if (doneNow && doneNow.recorded && doneNow.submittedLb) {
        paintDailyAlreadyPlayed(doneNow);
        return;
      }
      // Verifier on: NEVER fall through to a local placeholder round
      // (titles-only bank has no answers). Paint the done view from
      // the stored record instead.
      if (doneNow) { paintDailyAlreadyPlayed(doneNow); return; }
      if (getDailyWindow().id !== window0) { updateDailyCard(); return; }
      await startServerRound('daily');
      return;
    }
    if (!(await ensureDataReady())) {
      const doneOffline = getDailyDone();
      if (doneOffline) { paintDailyAlreadyPlayed(doneOffline); return; }
      return;
    }
    const q = pickTodayDailyQuestion();
    if (!q) {
      const doneNoPool = getDailyDone();
      if (doneNoPool) { paintDailyAlreadyPlayed(doneNoPool); return; }
      toast(L('لا يوجد سؤال لتحدي اليوم حالياً', 'No Daily Challenge question right now'));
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
        lang: isEn() ? 'en' : 'ar',
      });
      if (claim && claim.reason === 'already-claimed') {
        toast(L('بدأت تحدي اليوم قبل — المحاولة تنحسب من تبدي، انتظر باجر', "You already started today's challenge — the attempt counts from starting, wait until tomorrow"));
        return;
      }
      if (claim && claim.ok) claimId = claim.claimId;
      else console.warn('[sullam] daily claim not enforced yet:', claim && claim.reason);
    }
    // Midnight/account/other-tab may have moved during the claim
    // await: never load yesterday's question as today's, or start
    // for a switched account, or replay a Daily finished elsewhere.
    if (staleDaily()) return;
    if (getDailyWindow().id !== window0) { updateDailyCard(); return; }
    if (!done && getDailyDone()) { paintDailyAlreadyPlayed(getDailyDone()); return; }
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
        $('score-val').textContent = fmtNum(state.score); updateHintLabel();
        $('q-progress-text').textContent = `${state.found.size} / ${q.items.length}`;
        state.ladderRevealed = false;
        renderLadder(false);
      } else {
        state.ladderRevealed = true;
        renderLadder(true);
      }
      window.__sullamResultReview = true; // reviewing today's result (v117)
      $('daily-done-card').classList.remove('hidden');
      $('daily-done-score').textContent = String(done.score);
      const doneNote = $('daily-done-note');
      if (doneNote) doneNote.textContent = L(
        `يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`,
        `A new question every day at midnight Baghdad time — in ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`);
      $('daily-chart-holder').innerHTML = buildDailyChart(done.score);
      rememberDailyDone(
        { ...done, total: typeof done.total === 'number' ? done.total : q.items.length },
        'open'); // language toggle must repaint THIS share card
      renderDailyShareCard(lastAlreadyPlayedDone);
      renderDailyLeaderboardCard(done);
    }
  }

  on('go-speed', 'click', () => {
    
    startSpeedRound();
  });

  if ($('btn-open-lb-home')) {
    on('btn-open-lb-home', 'click', () => openLeaderboardModal(false));
  }
  if ($('btn-lb-modal-refresh')) {
    on('btn-lb-modal-refresh', 'click', () => openLeaderboardModal(true));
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
    if (e.key !== 'Escape' || e.repeat) return;
    if ($('modal-leaderboard') && !$('modal-leaderboard').classList.contains('hidden')
        && topmostOverlayId() === 'modal-leaderboard') {
      $('modal-leaderboard').classList.add('hidden');
    }
  });

  function roundInProgress() {
    return state.active && (state.mode === 'daily' || state.mode === 'speed'      || state.found.size > 0 || state.score > 0 || state.attempts < 5 || state.hintsUsed > 0);
  }
  async function confirmAbandon() {
    // A finish already in flight (or Golden auto-retry waiting) is
    // not live progress to abandon: the result is persisted from
    // the first attempt and the gate restores on Home, so no
    // misleading "result will not be saved" confirm.
    const finishInFlight = finishRetryInFlight();
    if (roundInProgress() && !finishInFlight) {
      const msg = state.mode === 'daily'
        ? (state.dailyWindowId && state.dailyWindowId !== getDailyWindow().id
          ? L('تترك تحدي ذاك اليوم؟ محاولة ذاك اليوم تنحسب عليك، وتحدي اليوم الجديد بعده متاح.', "Leave that day's Daily Challenge? That day's attempt counts; today's new challenge is still available.")
          : L('تترك تحدي اليوم؟ محاولتك اليوم تنحسب عليك وما تقدر تعيدها.', "Leave today's Daily Challenge? Today's attempt counts against you and cannot be replayed."))
        : state.mode === 'speed'
          ? L('تترك الدقيقة الذهبية؟ المؤقّت يبقى يمشي، وتكدر ترجع تكمل نفس الجولة قبل ما يخلص وقتها.', 'Leave the Golden Minute? The timer keeps running, and you can return to resume this run before it expires.')
          : L('تترك هاي الجولة؟ تقدمك بيها راح يضيع.', 'Leave this round? Your progress in it will be lost.');
      if (!(await window.SullamDialog.confirm(msg, { title: L('ترك الجولة','Leave round'), confirmText: L('اتركها','Leave it'), cancelText: L('إلغاء','Cancel'), danger: true }))) return false;
    }
    // Abandoning a LIVE round debits its credited XP (mirroring
    // Discard / سؤال غيره): answer-then-Back/Home must not farm
    // XP for a result that will never record. A finish-pending
    // gate (failed or in flight) is preserved for retry/discard,
    // so its XP stays until Discard debits it; a finished result
    // review (active=false) keeps its recorded XP.
    if (state.active && !state.finishFailed && !state.speedFinishFailed && !finishInFlight) {
      debitRoundXpCredited();
    }
    // ALWAYS invalidate, even with no progress yet: a pending start or
    // first guess in flight must not force-open Play or create
    // progress/XP after the player has navigated Home/Back.
    state.sessionGen += 1; // in-flight start/guess/finish/next must not resurrect abandoned round
    speedFinishRetryPending = false; // its timer is gen-dead now; don't keep Discard disabled for a retry that will never fire
    state.startBusy = false; state.verifierBusy = false; state.hintBusy = false; state.nextBusy = false; setGuessLocked(false); setStartControlsLocked(false);
    state.active = false; window.__sullamResultReview = false; // abandoned (incl. Daily): Forward must not resurrect it (v112)
    // A finish-failed result is never silently discarded by Back/
    // Home-logo: solo/daily finishFailed AND Golden speedFinishFailed
    // keep flag + roundId (+ speedRun totals) for the gate's retry/
    // discard, exactly like modal Home (btn-end-home), which
    // preserves them. Only the explicit Discard confirm clears
    // them. New rounds/Skip stay gate-blocked meanwhile, so the
    // preserved run cannot be resurrected into play; a successful
    // Golden retry records via finishServerSpeed, a solo/daily one
    // via finishServerRound restoring active (see there). A finish
    // still in flight / auto-retrying is preserved the same way:
    // the gen bump above kills its response, but the record
    // persisted at the first attempt restores the gate on Home.
    if (!state.finishFailed && !state.speedFinishFailed && !finishInFlight) {
      // Abandoned live round: drop its resume record or the solo
      // refresh-resume would resurrect it on Home (round11).
      clearActiveRound(state.verifierRoundId || state.finishedRoundId || '');
      state.verifierRoundId = ''; state.finishedRoundId = ''; state.resultToken = '';
    }
    stopSpeedTimer();
    window.__sullamInGame = false;
    return true;
  }
  // Browser/Android back: walk internal screens, close overlays first,
  // and confirm before abandoning a live round.
  try { history.replaceState({ sullamScreen: currentScreen }, '', location.pathname + location.search); } catch (e) {}
  window.addEventListener('popstate', async (e) => {
    // Consume our synthetic suggest pop FIRST: when a dialog sat
    // above the suggest modal, our history.back() popped the dialog
    // entry and dialog.js tagged this event handled — returning on
    // that tag before consuming the flag leaked it, and it then ate
    // the next genuine Back.
    if (suggestSuppressExpected > 0 || window.__sullamSuggestSuppressPop) {
      suggestSuppressExpected = Math.max(0, suggestSuppressExpected - 1);
      if (suggestSuppressExpected > 0) return; // more of our queued traversals still coming
      window.__sullamSuggestSuppressPop = 0;
      clearTimeout(suggestSuppressTimer);
      const suggestModal = $('modal-suggest');
      if (e && e.state && e.state.sullamOverlay === 'modal-suggest'
          && suggestModal && suggestModal.classList.contains('hidden')) {
        // Traversal landed ON the dead suggest entry (dialog was
        // above it): pop that entry too, suppressed, so the next
        // Back is a real navigation, not a dead press.
        armSuggestSuppress(1);
        try { history.back(); } catch (err) {
          clearTimeout(suggestSuppressTimer);
          suggestSuppressExpected = 0;
          window.__sullamSuggestSuppressPop = 0;
          notifySuggestPopConsumed();
        }
        return;
      }
      notifySuggestPopConsumed();
      return;
    }
    if ((e && e.__sullamDialogHandled)
      || (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen())
      || window.__sullamDialogSuppressPop) return; // dialog cancels itself on Back
    const openOverlayId = topmostOverlayId();
    const openOverlay = openOverlayId ? $(openOverlayId) : null;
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
    navFromPop = true;
    try { showScreen(target); } finally { navFromPop = false; }
  });
  // v139 in-app back: prefer real history.back() (popstate handler
  // owns abandon-confirm + overlay closing) when our screen entry is
  // on top; fall back to direct navigation on a cold/direct entry.
  function goBackInApp(fallbackScreen) {
    if (window.history.length > 1 && history.state && history.state.sullamScreen === currentScreen
        && currentScreen !== 'screen-home') {
      history.back();
      return;
    }
    if (fallbackScreen === 'screen-categories') renderCategoryGrid();
    showScreen(fallbackScreen);
  }
  on('btn-play-back', 'click', () => {
    // No confirm here: popstate confirms abandon; the fallback path
    // (no history entry) confirms inline via confirmAbandon below.
    if (window.history.length > 1 && history.state && history.state.sullamScreen === currentScreen) {
      history.back(); return;
    }
    confirmAbandon().then((ok) => {
      if (!ok) return;
      if (state.mode === 'solo') { renderCategoryGrid(); showScreen('screen-categories'); return; }
      showScreen('screen-home');
    });
  });

  on('btn-home-logo', 'click', async () => { if (currentScreen === 'screen-play' && !(await confirmAbandon())) return; showScreen('screen-home'); });
  document.querySelectorAll('.btn-back-home').forEach((b) => b.addEventListener('click', () => goBackInApp('screen-home')));
  on('btn-play-rules', 'click', () => { Sound.open(); $('modal-rules').classList.remove('hidden'); });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { Sound.close(); $(b.dataset.close).classList.add('hidden'); }));

  // Login-gate labels (v114): one sync from the CURRENT session
  // language + mute state, called on every sound/music toggle and from
  // i18n apply() — header changes used to leave the gate labels stale
  // for the next sign-out. Session lang (getLang), not stored pref:
  function syncGateControls() {
    const en = window.SullamI18n && window.SullamI18n.getLang
      ? window.SullamI18n.getLang() === 'en'
      : localStorage.getItem('sullam_lang') === 'en';
    const langBtn = $('gate-btn-lang');
    if (langBtn) langBtn.textContent = en ? 'عربي' : 'EN';
    const muteBtn = $('gate-btn-mute');
    if (muteBtn) {
      const off = Sound.isMuted() && Sound.isMusicMuted();
      muteBtn.textContent = en ? (off ? 'Sound: off' : 'Sound: on') : (off ? 'الصوت: مكتوم' : 'الصوت: شغال');
      // Name already states on/off; aria-pressed duplicated it
      // inverted ("Sound: muted, pressed"). Plain button.
      muteBtn.removeAttribute('aria-pressed');
      muteBtn.setAttribute('aria-label', muteBtn.textContent);
    }
  }
  function syncSoundIcons() {
    $('icon-sound-on').classList.toggle('hidden', Sound.isMuted());
    $('icon-sound-off').classList.toggle('hidden', !Sound.isMuted());
    $('icon-music-on').classList.toggle('hidden', Sound.isMusicMuted());
    $('icon-music-off').classList.toggle('hidden', !Sound.isMusicMuted());
    // pressed = ON (was inverted: pressed meant muted), and the
    // accessible name states the current state.
    const bs = $('btn-sound');
    if (bs) {
      bs.setAttribute('aria-pressed', Sound.isMuted() ? 'false' : 'true');
      bs.setAttribute('aria-label', L(Sound.isMuted() ? 'الصوت: مكتوم' : 'الصوت: شغال',
        Sound.isMuted() ? 'Sound: off' : 'Sound: on'));
    }
    const bm = $('btn-music');
    if (bm) {
      bm.setAttribute('aria-pressed', Sound.isMusicMuted() ? 'false' : 'true');
      bm.setAttribute('aria-label', L(Sound.isMusicMuted() ? 'الموسيقى: مكتومة' : 'الموسيقى: شغالة',
        Sound.isMusicMuted() ? 'Music: off' : 'Music: on'));
    }
    syncGateControls();
  }
  syncSoundIcons();
  on('btn-sound', 'click', () => { Sound.toggle(); syncSoundIcons(); if (!Sound.isMuted()) Sound.click(); });
  on('btn-music', 'click', () => { Sound.toggleMusic(); syncSoundIcons(); });
  // v140: play tap sound on pointerdown (instant), not click (after release).
  // Keyboard activation fires click with detail 0, so keep that path too.
  const tapSound = (e) => {
    if (e.type === 'pointerdown' && e.button !== undefined && e.button !== 0) return;
    if (e.type === 'click' && e.detail !== 0) return;
    const b = e.target.closest('button');
    // Skip explicit-sound buttons (open/close/account) too: one tap,
    // one sound (round11; gate mute already skipped).
    if (!b || b.disabled || b.id === 'btn-sound' || b.id === 'btn-music' || b.id === 'gate-btn-mute'
        || b.id === 'btn-play-rules' || b.id === 'btn-account' || b.dataset.close) return;
    let kind = 'default';
    if (b.dataset.avatar) kind = 'avatar';
    else if (b.classList.contains('btn-red')) kind = 'danger';
    else if (b.classList.contains('btn-blue') || b.classList.contains('btn-orange')) kind = 'primary';
    else if (b.classList.contains('btn-back-home') || b.dataset.close) kind = 'back';
    else if (b.closest('#category-grid') || b.classList.contains('category-card')) kind = 'category';
    else if (b.id === 'btn-theme' || b.id === 'btn-lang') kind = 'toggle';
    else if (b.closest('[role="tablist"]') || b.dataset.tab) kind = 'tab';
    Sound.click(kind);
  };
  document.addEventListener('pointerdown', tapSound, { passive: true });
  document.addEventListener('click', tapSound);

  function syncThemeIcons() {
    const d = document.documentElement.classList.contains('dark');
    $('icon-moon').classList.toggle('hidden', d);
    $('icon-sun').classList.toggle('hidden', !d);
    const bt = $('btn-theme');
    if (bt) {
      bt.setAttribute('aria-pressed', d ? 'true' : 'false'); // pressed = dark mode on
      bt.setAttribute('aria-label', L('الوضع الليلي', 'Dark mode'));
    }
    // Browser chrome follows the in-page toggle too (theme-init
    // only runs pre-paint / cross-tab): both media metas, or the
    // OS-scheme one keeps the stale colour.
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      m.setAttribute('content', d ? '#181613' : '#FAF5EB');
    });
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
      // Pinch-zoom is not a keyboard: ignore offsets while zoomed.
      const offset = vv.scale > 1.01 ? 0
        : Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty('--kb-offset', offset + 'px');
      document.body.classList.toggle('kb-open', offset > 80);
    };
    window.visualViewport.addEventListener('resize', syncKb);
    window.visualViewport.addEventListener('scroll', syncKb);
    syncKb();
  }
  injectSuggestionsUI();
  // Guess cap mirrors the server MAX_GUESS_CHARS (120); set here so
  // it holds even if the input markup has no maxlength attribute.
  { const gi = $('guess-input'); if (gi && !gi.getAttribute('maxlength')) gi.setAttribute('maxlength', '120'); }
  syncThemeIcons();
  showScreen('screen-home');
  startDataLoad();
  scheduleDailyRollover();

  // Overlay scroll-lock + focus management: opening a modal moves
  // focus inside it (dialog semantics added where markup lacks
  // them), closing restores focus to the opener. Suggest focuses
  // its own title/heading, so it is excluded here.
  const overlayOpenState = new Map();
  const overlayOpener = new Map();
  // Background inert for the topmost open overlay (modal/drawer):
  // everything outside it — siblings of the overlay and of each
  // ancestor up to <body> (profile-drawer lives inside <main>) —
  // is inert, so keyboard/AT/pointer cannot reach behind the
  // aria-modal surface. Nested overlays: only the topmost stays
  // live, lower ones are background. The toast live region, the
  // SullamDialog backdrop (above us, manages its own inert) and
  // the login gate (multiplayer.js inerts behind it) are never
  // touched. Tracked prev values compose with dialog/gate inert;
  // removals defer while a dialog is open (its restore would
  // otherwise re-inert a background we just freed, or vice versa),
  // and a final sweep self-heals any stuck inert once nothing is
  // open — a stuck inert background is a dead UI.
  const overlayInerted = new Map(); // el -> inert value before we set it
  let overlayInertRetry = null;
  const syncOverlayInert = () => {
    const order = ['modal-avatar-unlock', 'modal-suggest', 'modal-end',
      'modal-leaderboard', 'profile-drawer', 'modal-rules']; // topmost first (z-order)
    const topId = order.find((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    const dialogOpen = Boolean(document.querySelector('.sd-backdrop'));
    const gateOpen = document.body.classList.contains('gate-open');
    const desired = new Set();
    if (topId) {
      let node = $(topId);
      while (node && node !== document.body) {
        const parent = node.parentElement;
        if (!parent) break;
        [...parent.children].forEach((sib) => {
          if (sib === node || sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE'
              || sib.id === 'toast' || sib.id === 'login-gate'
              || sib.classList.contains('sd-backdrop')) return;
          desired.add(sib);
        });
        node = parent;
      }
    }
    desired.forEach((el) => {
      if (!overlayInerted.has(el)) overlayInerted.set(el, Boolean(el.inert));
      try { el.inert = true; } catch (e) {} // re-assert: gate/dialog restores may have freed it
    });
    const stale = [...overlayInerted.keys()].filter((el) => !desired.has(el));
    if (stale.length && dialogOpen) {
      if (!overlayInertRetry) {
        overlayInertRetry = setTimeout(() => { overlayInertRetry = null; syncOverlayInert(); }, 400);
      }
    } else {
      stale.forEach((el) => {
        const prev = overlayInerted.get(el);
        overlayInerted.delete(el);
        try { el.inert = gateOpen ? prev : false; } catch (e) {}
      });
    }
    if (!topId && !gateOpen && !dialogOpen) {
      [...document.body.children].forEach((el) => {
        if (el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE' && el.id !== 'toast' && el.inert) {
          try { el.inert = false; } catch (e) {}
        }
      });
      const main = document.querySelector('main');
      if (main) [...main.children].forEach((el) => {
        if (el.inert) { try { el.inert = false; } catch (e) {} }
      });
    }
  };
  const syncOverlayLock = () => {
    syncOverlayInert(); // before focus moves: un-inert opener on close, inert background on open
    const ids = ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest'];
    const open = ids.some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    document.body.classList.toggle('overlay-open', open);
    ids.forEach((id) => {
      const el = $(id);
      if (!el) return;
      const isOpen = !el.classList.contains('hidden');
      const wasOpen = overlayOpenState.get(id) || false;
      if (isOpen === wasOpen) return;
      overlayOpenState.set(id, isOpen);
      if (id === 'modal-suggest') return;
      if (isOpen) {
        const card = el.querySelector('[role="dialog"]') || el.firstElementChild || el;
        if (card && !card.hasAttribute('role')) {
          card.setAttribute('role', 'dialog');
          card.setAttribute('aria-modal', 'true');
          const heading = card.querySelector('h2, h3');
          if (heading) {
            if (!heading.id) heading.id = `${id}-heading`;
            card.setAttribute('aria-labelledby', heading.id);
          }
        }
        const active = document.activeElement;
        if (active && active !== document.body && !el.contains(active)) overlayOpener.set(id, active);
        const focusable = el.querySelector('button:not([disabled]):not(.hidden), [href], input:not([disabled]), select, textarea');
        const heading = el.querySelector('h2, h3');
        const target = (id === 'modal-end' && heading) ? heading : (focusable || heading);
        if (target) {
          if (target === heading && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
          try { target.focus({ preventScroll: true }); } catch (e) {}
        }
      } else {
        const opener = overlayOpener.get(id);
        overlayOpener.delete(id);
        if (opener && document.contains(opener) && !opener.disabled) {
          try { opener.focus({ preventScroll: true }); } catch (e) {}
        }
      }
    });
  };
  new MutationObserver(syncOverlayLock).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
  syncOverlayLock(); // an overlay restored open before the observer existed still inerts its background
  // Escape closes rules / end-review (gate state itself persists;
  // Escape never discards or records anything).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.repeat) return;
    // Only the topmost overlay closes; a stacked lower overlay
    // (or the profile drawer / suggest / leaderboard above, whose
    // own handlers own them) must survive this Escape.
    const topId = topmostOverlayId();
    if (!['modal-avatar-unlock', 'modal-rules', 'modal-end'].includes(topId)) return;
    const el = $(topId);
    if (el && !el.classList.contains('hidden')) { el.classList.add('hidden'); Sound.close(); }
  });
  // Tab focus trap for the topmost open overlay, incl. the login
  // gate (aria-modal: Tab must not reach the game behind it).
  // SullamDialog traps itself via inert.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    if (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen()) return;
    const gate = $('login-gate');
    const gateOpen = gate && gate.style.display !== 'none'
      && document.body.classList.contains('gate-open');
    const order = ['modal-avatar-unlock', 'modal-suggest', 'modal-end', 'modal-leaderboard', 'profile-drawer', 'modal-rules'];
    const topId = order.find((id) => { const el = $(id); return el && !el.classList.contains('hidden'); })
      || (gateOpen ? 'login-gate' : null);
    if (!topId) return;
    const root = $(topId);
    const focusables = Array.from(root.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    if (!focusables.length) return;
    const first = focusables[0]; const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    // Heading (tabindex=-1) or any non-focusable active element:
    // Shift+Tab used to escape backwards out of the overlay.
    if (!focusables.includes(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  });
  // «مراجعة السُلَّم» must reach the ladder even when the end modal
  // was painted over Home (restored gate): go to Play and repaint.
  document.querySelectorAll('[data-close="modal-end"]').forEach((b) => b.addEventListener('click', () => {
    if (state.question) {
      showScreen('screen-play');
      // Explicit reveal state only: a local solo surrender keeps
      // item names on device without revealing them.
      renderLadder(Boolean(state.ladderRevealed) && !state.active);
    }
  }));

  // Hooks for js/multiplayer.js (auth/profile/leaderboards)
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
    hydrateSpeedBest,
    // Retention's Baghdad date follows the same server clock.
    getServerClockOffset: () => Number(state.serverClockOffset) || 0,
    // v139 i18n rerender hook: dynamic labels that the phrase walker
    // cannot reach are repainted in the new language on toggle.
    rerenderDynamic() {
      syncSoundIcons();
      // Mid-round language switch repaint: play chrome, feedback,
      // hints, dots and ladder labels in the new language (question
      // content itself stays in its own language, dir=auto).
      if (state.question && currentScreen === 'screen-play') {
        paintPlayChrome();
        renderDots();
        // Explicit reveal state only (never item-name inference:
        // local solo surrender must stay hidden), and no ladder
        // repaint at all when the Daily done card owns the screen
        // (paintDailyAlreadyPlayed cleared the ladder; state.question
        // may be a stale previous round).
        const doneCard0 = $('daily-done-card');
        const dailyDoneOwns = state.mode === 'daily' && doneCard0
          && !doneCard0.classList.contains('hidden')
          && lastAlreadyPlayedKind === 'already';
        if (!dailyDoneOwns) {
          renderLadder(Boolean(state.ladderRevealed) && !state.active);
        }
        repaintHints();
        const fb = $('feedback-note');
        if (fb && lastFeedbackPair && !fb.classList.contains('hidden')) {
          fb.textContent = isEn() ? lastFeedbackPair.en : lastFeedbackPair.ar;
        }
      }
      updateDailyCard();
      updateHintLabel();
      updateHomeSpeedBadge();
      // Banner main text is L()-written: repaint on language switch.
      const banner = $('data-error-banner');
      if (banner && !banner.classList.contains('hidden') && lastBannerCode !== null) {
        showDataBanner(lastBannerCode);
      }
      // Auth card / profile drawer L()-written surfaces likewise.
      const mp = window.SullamMultiplayer;
      if (mp && mp.rerenderAuthPreserving) mp.rerenderAuthPreserving();
      if (mp && mp.rerenderProfilePreserving) mp.rerenderProfilePreserving();
      updateSoloCardCopy();
      const newQBtn = $('btn-new-q');
      if (newQBtn && state.mode === 'speed') newQBtn.textContent = skipLabel(); // keep the remaining-skips count
      else if (newQBtn && state.mode === 'solo') newQBtn.textContent = L('سؤال غيره', 'Another question');
      if (window.SullamRetention && window.SullamRetention.renderStatusBar) window.SullamRetention.renderStatusBar();
      if (window.SullamMultiplayer && window.SullamMultiplayer.renderGoldenLeaderboard) window.SullamMultiplayer.renderGoldenLeaderboard();
      // v146: L()-written Daily surfaces (already-played title/notes,
      // chart, board) repaint in the new language; the i18n walker
      // alone would restore their captured previous-language text.
      if (currentScreen === 'screen-play') {
        const doneCard = $('daily-done-card');
        if (lastAlreadyPlayedDone && lastAlreadyPlayedKind === 'already'
            && state.mode === 'daily' && doneCard
            && !doneCard.classList.contains('hidden')
            && lastAlreadyPlayedDone.windowId === getDailyWindow().id) {
          paintDailyAlreadyPlayed(lastAlreadyPlayedDone); // includes chart + board + share
        } else {
          const doneNote = $('daily-done-note');
          if (doneNote && doneCard && !doneCard.classList.contains('hidden')) {
            doneNote.textContent = L(
              `يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — بعد ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`,
              `A new question every day at midnight Baghdad time — in ${formatDailyRenewal(getDailyWindow().msUntilNext)}.`);
          }
          const chartHolder = $('daily-chart-holder');
          if (chartHolder && chartHolder.innerHTML && lastDailyChartScore != null) {
            chartHolder.innerHTML = buildDailyChart(lastDailyChartScore);
          }
          const lbHost = $('daily-leaderboard-card');
          if (lbHost && lbHost.innerHTML && lastDailyLbDone) renderDailyLeaderboardCard(lastDailyLbDone);
          // Share text is a closure in the render language: repaint
          // it on toggle for finish/openDaily paints too (and for a
          // cross-midnight done card), not only already-played.
          const retCard = $('ret-result-card');
          if (retCard && retCard.innerHTML && lastAlreadyPlayedDone
              && state.mode === 'daily' && doneCard && !doneCard.classList.contains('hidden')) {
            renderDailyShareCard(lastAlreadyPlayedDone);
          }
        }
      }
      const lbModal = $('modal-leaderboard');
      if (lbModal && !lbModal.classList.contains('hidden')) openLeaderboardModal();
      // End-modal kicker/title/note follow the toggle from their
      // stored {ar,en} pairs (Golden/dead/gate/surrender variants).
      repaintEndModalText();
      // Open suggest modal: quick-preview empty hint + sr count and
      // any dynamic error repaint in the new language (static text
      // and static errors also carry exact i18n entries). Opening
      // already repaints the preview (openSuggestModal).
      const suggModal = $('modal-suggest');
      if (suggModal && !suggModal.classList.contains('hidden')) {
        updateQuickPreview();
        repaintSuggestError();
        repaintSuggestStaticText();
        populateSuggestCategories(); // unavailable-category composite label follows language
      }
    },
    setPlayerName(name) {
      state.playerName = name;
      try { localStorage.setItem('sullam_name', name); } catch (e) {}
      restoreFinishPendingGate(); // sign-in path: same-uid pending gate
      recoverActiveRound(); // expired Golden converts to its gate
    },
    restoreFinishPending() { return restoreFinishPendingGate(); },
    finishPending() { return window.__sullamFinishPending(); },
    resetUserLocalState() {
      const myResetSeq = ++resetSeq;
      resettingUserState = true;
      clearToast(true); // previous account's toast never survives sign-out
      // XP debit trackers must not leak into the next account
      // (its Discard/abandon would debit the previous account's
      // amount). Debit + zero now, EXCEPT when the round is
      // preserved for same-uid return — a persisted finish gate
      // or active-round record carries the tracker in its slot,
      // and Discard/dead-round after restore debits it then
      // (debiting here too would double-debit, and a successful
      // retry/resume would lose legitimately recorded XP).
      // Retention already switched to the :none bucket before
      // this runs, so debit the outgoing bucket by uid.
      // Owner first: on an account switch currentUid() may already
      // be the NEW account, while the round's XP credited the
      // outgoing bucket (roundOwnerUid, set at round start/credit
      // incl. live Daily).
      const outgoingUid = state.roundOwnerUid || currentUid() || '';
      const gatePending = Boolean(state.finishFailed || state.speedFinishFailed
        || finishRetryInFlight());
      // Gate already resolved in another tab (discarded = that tab
      // debited, recorded = XP legitimately kept, cleared slot):
      // reset must neither resurrect its slot nor debit/roll back
      // again — persistCurrentFinishPending returning false for a
      // stale gate used to fall through to the debit below.
      const resetRoundId = state.verifierRoundId || state.finishedRoundId || '';
      const staleReason = resetRoundId
        ? finishGateStaleReason(resetRoundId, outgoingUid || undefined) : null;
      const gateStaleResolved = Boolean(resetRoundId
        && (isRoundRecordedFor(outgoingUid, resetRoundId)
          || (staleReason && (gatePending || staleReason !== 'cleared'))));
      const gatePersisted = gateStaleResolved ? false
        : persistCurrentFinishPending(outgoingUid); // per-uid gate survives sign-out for same-uid return (incl. mid-finish)
      let activePreserved = false;
      if (!gateStaleResolved && !gatePending && state.active && outgoingUid && state.verifierRoundId
          && (state.mode === 'solo' || state.mode === 'speed')) {
        persistActiveRound(state.mode, state.verifierRoundId, state.speedExpiresAt || 0);
        try {
          const rec = JSON.parse(localStorage.getItem(activeRoundKey(outgoingUid)) || 'null');
          activePreserved = Boolean(rec && rec.roundId === state.verifierRoundId);
        } catch (e) {}
      }
      if (!gateStaleResolved && !gatePersisted && !activePreserved
          && (state.active || gatePending)) {
        // Claim-guarded debit of the outgoing bucket (another
        // tab's abandon/dead/reset for this round may have
        // debited already); Daily rollback claims separately.
        debitRoundXpCredited({ uid: outgoingUid, roundId: resetRoundId });
        if (state.mode === 'daily' || state.finishFailedMode === 'daily') {
          rollbackDailyCredited(resetRoundId, outgoingUid);
        }
      }
      state.roundXpCredited = 0;
      state.dailyCompletionXpCredited = null;
      state.dailyStreakSnapshot = null;
      state.roundOwnerUid = '';
      state.sessionGen += 1;
      // Sign-out / account switch must never resurrect the old game screen
      // for the next session: stop timers, drop round state,
      // close overlays, and land on home menus.
      stopSpeedTimer();
      state.playerName = 'لاعب';
      state.seen = new Set();
      state.mode = 'home';
      state.category = 'gen'; // never carry the previous account's solo category into the next session
      state.active = false;
      state.question = null;
      state.found = new Set(); state.hinted = new Set(); state.wrongGuesses = new Set();
      state.attempts = 5; state.score = 0; state.combo = 0; state.hintsUsed = 0;
      state.ladderRevealed = false;
      state.finishScoreUnknown = false; state.finishTotalsUnknown = false;
      state.myUid = '';
      state.speedRun = null; state.speedEndAt = 0; state.speedExpiresAt = 0; state.lastSpeedQId = '';
      state.finishPendingSlotRoundId = '';
      clearStoredHints(); // paid hints never leak to the next account (keys are uid-scoped too)
      state.verifierRoundId = ''; state.finishedRoundId = ''; state.resultToken = '';
      state.finishBusy = false; state.startBusy = false; state.hintBusy = false; state.nextBusy = false; state.verifierBusy = false; state.speedFinishBusy = false; state.finishFailed = false; state.finishFailedMode = ''; state.speedFinishFailed = false; setGuessLocked(false); setStartControlsLocked(false);
      speedFinishRetryPending = false; discardBusy = false; syncDiscardBtn();
      categoryStartBusy = false; setCategoryCardsLocked(false);
      // Also queued when an earlier close/reset traversal is still
      // in flight (double reset is idempotent in multiplayer.js):
      // pushing Home before it lands desyncs history the same way.
      const suggestPopQueued = clearSuggestDraft() || suggestSuppressExpected > 0; // draft + author + category + history entry: no leak to next account
      lastAlreadyPlayedDone = null; lastAlreadyPlayedKind = 'already';
      lastDailyLbDone = null; lastDailyChartScore = null;
      const retCard = $('ret-result-card'); if (retCard) retCard.innerHTML = '';
      const doneCard = $('daily-done-card'); if (doneCard) doneCard.classList.add('hidden');
      const lbCard = $('daily-leaderboard-card'); if (lbCard) lbCard.innerHTML = '';
      const nb = $('btn-end-next'); if (nb) nb.disabled = false;
      state.dailyWindowId = ''; state.dailyDate = ''; state.dailyQuestionId = ''; state.dailyClaimId = '';
      ['modal-end','modal-rules','modal-leaderboard','profile-drawer','modal-avatar-unlock','modal-suggest']
        .forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
      document.body.classList.remove('overlay-open');
      updateHomeSpeedBadge();
      const screenAtReset = currentScreen;
      const landHome = () => {
        if (myResetSeq !== resetSeq) return; // a newer reset owns landing
        try {
          // Skip if the new session already navigated somewhere in
          // the meantime; Home push must not yank them back.
          // resettingUserState stays true through showScreen so the
          // outgoing uid's gate cannot restore over the reset.
          if (currentScreen === screenAtReset || currentScreen === 'screen-home') {
            showScreen('screen-home');
          }
        } finally { resettingUserState = false; }
      };
      if (suggestPopQueued) {
        // Defer the Home pushState until the suppressed suggest
        // traversal(s) are consumed: pushing synchronously left
        // the queued traversal to land on the dead suggest entry
        // under the new Home entry (history desync). The suppress
        // timer notifies the waiter even if no popstate fires.
        suggestPopWaiter = landHome;
      } else {
        landHome();
      }
    },
    showHome() {
      persistCurrentFinishPending();
      const finishPending = state.finishFailed || state.speedFinishFailed || finishRetryInFlight();
      // Abandoning a live round via Home debits its credited XP
      // (mirroring Discard); a preserved finish-pending gate
      // keeps its XP until retry records or Discard debits it,
      // and a finished result review keeps its recorded XP.
      if (state.active && !finishPending) debitRoundXpCredited();
      state.sessionGen += 1; speedFinishRetryPending = false; state.startBusy = false; state.verifierBusy = false; setStartControlsLocked(false);
      if (!finishPending) { state.verifierRoundId = ''; state.finishedRoundId = ''; state.mode='home'; }
      state.active=false; window.__sullamInGame=false; stopSpeedTimer(); showScreen('screen-home');
    }, // finish-pending (incl. in-flight finish): flag+roundId+mode+speedRun preserved for gate retry/discard, never silently discarded
    async randomQuestionId() {
      if (!QUESTION_BANK.length) await ensureDataReady();
      if (!QUESTION_BANK.length) return null;
      const pool = byLang(QUESTION_BANK);
      if (!pool.length) return null;
      return pool[Math.floor(Math.random() * pool.length)].id;
    },
  };

  const shareBtn = document.getElementById('btn-share-result');
  let shareResultBusy = false;
  if (shareBtn) {
    shareBtn.addEventListener('click', async () => {
      if (shareResultBusy) return; // double-tap must not double-share
      const scoreText = document.getElementById('end-score').textContent.trim();
      const score = Number(scoreText.replace(/[^0-9.-]/g, '')); // grouped display
      if (!Number.isFinite(score) || scoreText === '—'
          || state.finishFailed || state.speedFinishFailed || state.finishScoreUnknown) {
        toast(L('النتيجة بعدها ما تأكدت — ما نگدر نشاركها هسة', 'This result is not confirmed yet — it cannot be shared right now'));
        return;
      }
      const foundText = document.getElementById('end-found').textContent.trim();
      const modeLabel = state.mode === 'speed' ? L('الدقيقة الذهبية', 'Golden Minute')
        : state.mode === 'daily' ? L('تحدي اليوم', 'Daily Challenge') : L('اللعب الفردي', 'Solo');
      // Pre-joined: prefixing بـ to a label starting with ال gave
      // «بـالدقيقة الذهبية» in every Arabic share.
      const modeLabelAr = state.mode === 'speed' ? 'بالدقيقة الذهبية'
        : state.mode === 'daily' ? 'بتحدي اليوم' : 'باللعب الفردي';
      const detail = foundText && foundText !== '—'
        ? (state.mode === 'speed'
          ? L(` وجمعت ${answersPhrase(Number(foundText) || 0)}`, ` with ${answersPhrase(Number(foundText) || 0)}`)
          : L(` ولقيت ${foundText}`, ` and found ${foundText}`))
        : '';
      const text = L(
        `جمعت ${pointsPhrase(score)} ${modeLabelAr} بلعبة سُلَّم${detail} — تكدر تتفوق عليّ؟`,
        `I scored ${pointsPhrase(score)} in ${modeLabel} in Sullam${detail} — can you beat me?`);
      shareResultBusy = true;
      try {
        if (window.SullamMultiplayer && window.SullamMultiplayer.shareGame) {
          await window.SullamMultiplayer.shareGame(text);
        } else if (navigator.share) {
          await navigator.share({ title: 'Sullam', text, url: getCleanShareUrl() });
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(`${text} ${getCleanShareUrl()}`);
          toast(L('اننسخت النتيجة — الصقها وين ما تريد', 'Result copied — paste it anywhere'));
        } else {
          toast(getCleanShareUrl());
        }
      } catch (e) {
        if (!e || e.name !== 'AbortError') toast(L('تعذرت المشاركة حالياً', 'Sharing is unavailable right now'));
      } finally {
        shareResultBusy = false;
      }
    });
  }
})();
