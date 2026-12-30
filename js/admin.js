(function () {
      'use strict';

      const $ = (id) => document.getElementById(id);
      const fb = (window.SullamConfig && window.SullamConfig.firebase) || {};
      const API_KEY = fb.apiKey || '';
      const DB_URL = String(fb.databaseURL || '').replace(/\/+$/, '');
      const SESSION_KEY = 'sullam_admin_session';
      const IDLE_MS = 30 * 60 * 1000; // admin idle expiry (v119)
      const RENDER_CAP = 100; // v123: suggestions/players render cap (search/filter narrows)
      let playerEntries = []; // cached players for capped re-render on search (v123)
      let playerStatsError = false; // v137: players load failed — stats show error, not fake zeros
      let jsonImportPending = null; // parsed {questions,daily} file awaiting import (v128)
      let idleTimer = null;
      let lastActivityAt = 0;
      let lastIdlePersistAt = 0; // throttle sessionStorage writes separately (v120)
      async function fetchTimeout(url, opts = {}, ms = 15000) {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctl ? setTimeout(() => ctl.abort(), ms) : null;
        try { return await fetch(url, { ...opts, signal: ctl ? ctl.signal : undefined }); }
        catch (e) { throw new Error('تعذر الاتصال — تحقق من النت وحاول مجدداً'); }
        finally { if (t) clearTimeout(t); }
      }
      async function safeJson(res) { try { return await res.json(); } catch (e) { return {}; } }

      const state = {
        session: null,
        categories: {},
        questions: {},
        daily: {},
        suggestions: {},
        editingQuestion: null,     // { target, id } or null
        pendingSuggestionId: null, // suggestion being converted to a question
        editingCatId: null,
        activeTab: 'questions',
        suggFilter: 'new',         // 'new' | 'approved' | 'rejected' | 'all'
      };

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
        el.style.visibility = 'visible';
        el.style.opacity = '1';
        clearTimeout(el._t);
        const hold = Math.max(3200, Math.min(7000, String(msg).length * 70));
        el._t = setTimeout(() => { el.style.opacity = '0'; el.style.visibility = 'hidden'; }, hold);
      }
      const lockBtn = (btn) => { if (!btn || btn.disabled) return false; btn.disabled = true; return true; };
      const unlockBtn = (btn) => { if (btn) btn.disabled = false; };

      function getBaghdadDate() {
        const b = new Date(Date.now() + 3 * 3600 * 1000);
        return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}-${String(b.getUTCDate()).padStart(2, '0')}`;
      }

      // v139 real calendar date check: Date.parse rolls 2026-02-30
      // over to March, so round-trip the components.
      function isValidDateKey(v) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
        if (!m) return false;
        const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
      }
      // v139 zombie suggestion guard: a suggestion deleted elsewhere
      // (another tab/admin) must not be resurrected by a PATCH from
      // this stale list. Returns true only if it still exists.
      async function suggestionStillExists(id) {
        try {
          const cur = await dbRequest(`suggestions/${encodeURIComponent(id)}`);
          if (cur && typeof cur === 'object') return true;
          delete state.suggestions[id];
          return false;
        } catch (e) { return false; }
      }

      function formatBaghdadTimestamp(ts) {
        if (!ts || isNaN(Number(ts))) return '';
        const b = new Date(Number(ts) + 3 * 3600 * 1000);
        const y = b.getUTCFullYear();
        const m = String(b.getUTCMonth() + 1).padStart(2, '0');
        const d = String(b.getUTCDate()).padStart(2, '0');
        const hh = String(b.getUTCHours()).padStart(2, '0');
        const mm = String(b.getUTCMinutes()).padStart(2, '0');
        return `${y}-${m}-${d} ${hh}:${mm}`;
      }

      function safeKey(raw, prefix) {
        const cleaned = String(raw || '').trim().toLowerCase()
          .replace(/[^a-z0-9_-]/g, '');
        if (cleaned) return cleaned;
        return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      }

      function splitCsv(text) {
        return String(text || '')
          .split(/[,،]+/)
          .map((s) => s.trim())
          .filter(Boolean);
      }

      function toSuggestionItems(s) {
        if (!s) return [];
        if (Array.isArray(s.items)) {
          return s.items.map((x) => (typeof x === 'string' ? x : (x && x.name) || '')).map((v) => String(v).trim()).filter(Boolean);
        }
        if (s.items && typeof s.items === 'object') {
          return Object.keys(s.items)
            .sort((a, b) => Number(a) - Number(b))
            .map((k) => {
              const x = s.items[k];
              return typeof x === 'string' ? x : (x && x.name) || '';
            })
            .map((v) => String(v).trim())
            .filter(Boolean);
        }
        if (s.answers) {
          return String(s.answers)
            .split(/[\r\n,،]+/)
            .map((v) => v.replace(/^\s*(?:\d+[\.\-\)\:]\s*|[-•*]\s*)/, '').trim())
            .filter(Boolean)
            .slice(0, 10);
        }
        return [];
      }

      function getSuggStatus(s) {
        const st = s && s.status;
        if (st === 'approved' || st === 'rejected' || st === 'new') return st;
        return 'new';
      }

      // RTDB can return arrays as objects ({"0":...,"1":...}); normalise
      // nested items/aliases/validPool so the editor never blanks them.
      function toArray(v) {
        if (Array.isArray(v)) return v;
        if (v && typeof v === 'object') {
          return Object.keys(v)
            .sort((a, b) => (Number(a) || 0) - (Number(b) || 0))
            .map((k) => v[k]);
        }
        return [];
      }
      function toStringArray(v) {
        if (typeof v === 'string') return splitCsv(v);
        return toArray(v).map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
      }
      function normalizeQuestionRecord(q) {
        if (!q || typeof q !== 'object') return q;
        const items = toArray(q.items).map((it) => {
          if (typeof it === 'string') return { name: it, aliases: [], fact: '' };
          if (!it || typeof it !== 'object') return { name: '', aliases: [], fact: '' };
          return { ...it, aliases: toStringArray(it.aliases) };
        });
        return { ...q, items, validPool: toStringArray(q.validPool) };
      }

      function normalizeMap(raw, isQuestion) {
        const out = {};
        if (!raw) return out;
        if (Array.isArray(raw)) {
          raw.forEach((v, i) => {
            if (v && typeof v === 'object') {
              const key = String(v.id || `item_${i + 1}`);
              const rec = isQuestion ? normalizeQuestionRecord(v) : v;
              out[key] = { ...rec, id: key };
            }
          });
        } else if (typeof raw === 'object') {
          Object.entries(raw).forEach(([k, v]) => {
            if (v && typeof v === 'object') {
              const rec = isQuestion ? normalizeQuestionRecord(v) : v;
              out[k] = { ...rec, id: k };
            }
          });
        }
        return out;
      }

      /* -------------------------------------------------------------------
         THEME
         ------------------------------------------------------------------- */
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
      syncThemeIcons();

      /* -------------------------------------------------------------------
         FIREBASE AUTH (REST API)
         ------------------------------------------------------------------- */
      function loadSession() {
        // Admin refresh token lives in sessionStorage only (per-tab, cleared
        // when the tab closes). Purge any legacy localStorage copy.
        try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
        try {
          const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
          if (s && s.refreshToken && s.email) return s;
        } catch (e) {}
        return null;
      }

      function saveSession(s) {
        state.session = s;
        try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
        try {
          if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
          else sessionStorage.removeItem(SESSION_KEY);
        } catch (e) {}
      }

      // Idle expiry (v119): a dashboard left open on a shared device
      // must not stay signed in forever. Activity = pointer/key/touch;
      // token refresh alone does not count. Expiry wipes state exactly
      // like logout.
      function armIdleTimer() {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        if (!state.session) return;
        const wait = Math.max(0, IDLE_MS - (Date.now() - lastActivityAt));
        idleTimer = setTimeout(expireIdleSession, wait);
      }
      function expireIdleSession() {
        if (!state.session) return;
        if (Date.now() - lastActivityAt < IDLE_MS) { armIdleTimer(); return; }
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        lastActivityAt = 0; lastIdlePersistAt = 0;
        sessionGen += 1;
        saveSession(null);
        clearAdminState();
        showLogin();
        toast('انتهت الجلسة بسبب عدم النشاط — سجّل الدخول مجدداً');
      }
      function noteAdminActivity() {
        if (!state.session) return;
        const now = Date.now();
        // Elapsed check BEFORE resetting (v120): setTimeout is throttled
        // in background tabs and paused in sleep, so the first click
        // after >30min idle used to revive the session by refreshing
        // lastActivityAt before expireIdleSession ever ran.
        if (lastActivityAt && now - lastActivityAt >= IDLE_MS) { expireIdleSession(); return; }
        // Persist throttle keyed on last PERSIST, not last activity
        // (v120): activity more often than 60s never persisted, so a
        // reload discarded an actively-used session as idle-expired.
        const persist = now - lastIdlePersistAt > 60000;
        lastActivityAt = now;
        armIdleTimer();
        if (persist) {
          lastIdlePersistAt = now;
          state.session.lastActivityAt = now;
          try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(state.session)); } catch (e) {}
        }
      }
      ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
        document.addEventListener(ev, noteAdminActivity, { passive: true }));
      // Returning to a backgrounded/slept tab re-checks elapsed idle
      // immediately instead of waiting for a throttled timer (v120).
      document.addEventListener('visibilitychange', () => { if (!document.hidden) expireIdleSession(); });
      window.addEventListener('focus', expireIdleSession);

      function mapAuthError(code) {
        const c = String(code || '').split(' ')[0];
        const map = {
          INVALID_LOGIN_CREDENTIALS: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          EMAIL_NOT_FOUND: 'هذا البريد غير مسجّل في Firebase.',
          INVALID_PASSWORD: 'كلمة المرور غير صحيحة.',
          USER_DISABLED: 'تم تعطيل هذا الحساب.',
          TOO_MANY_ATTEMPTS_TRY_LATER: 'محاولات كثيرة متتالية — انتظر دقائق ثم حاول مجدداً.',
          INVALID_EMAIL: 'صيغة البريد الإلكتروني غير صحيحة.',
          OPERATION_NOT_ALLOWED: 'تأكد من تفعيل Email/Password في Firebase Authentication.',
        };
        return map[c] || `تعذر تسجيل الدخول (${c || 'خطأ غير معروف'}).`;
      }

      async function signIn(email, password) {
        const res = await fetchTimeout(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(API_KEY)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        const data = await safeJson(res);
        if (!res.ok) {
          throw new Error(mapAuthError(data && data.error && data.error.message));
        }
        const sess = {
          idToken: data.idToken,
          refreshToken: data.refreshToken,
          expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
          email: data.email,
          uid: data.localId,
          lastActivityAt: Date.now(),
        };
        sessionGen += 1;
        saveSession(sess);
        return sess;
      }

      let refreshPromise = null;
      let sessionGen = 0; // bumped on login/logout: stale async work must not repaint after logout
      const genOk = (g) => g === sessionGen && Boolean(state.session);
      async function getValidToken(force = false) {
        if (!state.session) throw new Error('NOT_SIGNED_IN');
        if (!force && state.session.expiresAt - Date.now() > 120000 && state.session.idToken) return state.session.idToken;
        if (refreshPromise) return refreshPromise;
        const gen = sessionGen; const sess0 = state.session;
        refreshPromise = (async () => {
          const body = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(sess0.refreshToken);
          const res = await fetchTimeout(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(API_KEY)}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
          const data = await safeJson(res);
          if (!res.ok || !data.id_token) {
            const code = String((data && data.error && (data.error.message || data.error)) || '');
            if (/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_GRANT/i.test(code)) {
              if (gen === sessionGen && state.session === sess0) { sessionGen += 1; saveSession(null); clearAdminState(); showLogin(); }
              throw new Error('انتهت الجلسة — سجّل الدخول مجدداً');
            }
            throw new Error('تعذر تحديث الجلسة مؤقتاً — تحقق من النت وحاول مجدداً');
          }
          // Logout (or re-login) during refresh must not resurrect the
          // old session from the late token response (v104).
          if (gen !== sessionGen || state.session !== sess0) throw new Error('NOT_SIGNED_IN');
          saveSession({ ...sess0, idToken: data.id_token, refreshToken: data.refresh_token || sess0.refreshToken, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000, uid: data.user_id || sess0.uid });
          return state.session.idToken;
        })().finally(() => { refreshPromise = null; });
        return refreshPromise;
      }

      /* -------------------------------------------------------------------
         FIREBASE RTDB (REST API)
         ------------------------------------------------------------------- */
      async function dbRequest(path, method = 'GET', body = undefined, retried = false, gen0 = sessionGen) {
        // An action started under a previous login must not write (or
        // retry) under the next session after logout/re-login.
        if (gen0 !== sessionGen || !state.session) throw new Error('NOT_SIGNED_IN');
        const token = await getValidToken(retried);
        if (gen0 !== sessionGen || !state.session) throw new Error('NOT_SIGNED_IN');
        const opts = { method, headers: {} };
        if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
        // RTDB REST ID-token auth is ?auth= (Bearer is for OAuth2 tokens).
        const res = await fetchTimeout(`${DB_URL}/${path}.json?auth=${encodeURIComponent(token)}`, opts);
        const text = await res.text(); let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (!res.ok) {
          if ((res.status === 401 || res.status === 403) && !retried) return dbRequest(path, method, body, true, gen0);
          if (res.status === 401 || res.status === 403) { const err = new Error('PERMISSION_DENIED'); err.status = res.status; throw err; }
          throw new Error((data && data.error) || `HTTP ${res.status}`);
        }
        return data;
      }

      function showDbAlert(msg) {
        $('db-alert-text').innerHTML = msg;
        $('db-alert').classList.remove('hidden');
      }

      function clearDbAlert() {
        $('db-alert').classList.add('hidden');
      }

      function handleDbError(err) {
        if (err && err.message === 'NOT_SIGNED_IN') return; // stale action after logout: stay silent
        console.error(err);
        if (err && err.message === 'PERMISSION_DENIED') {
          const uid = state.session ? escapeHtml(state.session.uid) : '';
          // v123: any Firebase account can sign in here; only the admin
          // UID in the rules can read/write. Say that plainly first —
          // a player account is not an admin account — then keep the
          // UID for the owner setting up / republishing rules.
          showDbAlert(`هذا الحساب ما عنده صلاحية أدمن، فما يقدر يشوف أو يعدّل شي هنا. سجّل دخول بحساب الأدمن نفسه.<br>إذا هذا هو حساب الأدمن فعلاً، تأكد إن الـ UID هذا موجود بالضبط داخل تبويب <strong>Rules</strong> وإنك ضغطت <strong>Publish</strong>:<br><code class="font-mono font-bold bg-[var(--bg-soft)] px-2 py-0.5 rounded inline-block mt-1">${uid}</code>`);
          toast('هذا الحساب مو حساب أدمن — مرفوض من قواعد الأمان');
        } else {
          toast(`خطأ: ${err.message || 'تعذر الاتصال'}`);
        }
      }

      /* -------------------------------------------------------------------
         LOAD ALL DATA
         ------------------------------------------------------------------- */
      async function refreshAll() {
        const gen = sessionGen;
        clearDbAlert();
        let suggPermDenied = false;
        try {
          const [cats, qs, daily] = await Promise.all([
            dbRequest('categories', 'GET'),
            dbRequest('questions', 'GET'),
            dbRequest('daily', 'GET'),
          ]);
          if (gen !== sessionGen || !state.session) return; // logged out mid-load: don't repopulate cleared state
          state.categories = normalizeMap(cats);
          state.questions = normalizeMap(qs, true);
          state.daily = normalizeMap(daily, true);

          // v127 stats: players node is already admin-readable (Players
          // tab uses it) — no rules change. Failure only blanks stats.
          try {
            const players = await dbRequest('players', 'GET');
            if (gen !== sessionGen || !state.session) return;
            playerEntries = Object.entries(players && typeof players === 'object' ? players : {});
            playerStatsError = false;
          } catch (e) {
            if (gen !== sessionGen || !state.session) return;
            playerEntries = [];
            playerStatsError = true; // v137 error state, not zero players
          }

          try {
            const sugg = await dbRequest('suggestions', 'GET');
            if (gen !== sessionGen || !state.session) return;
            state.suggestions = normalizeMap(sugg);
          } catch (e) {
            if (gen !== sessionGen || !state.session) return;
            state.suggestions = {};
            if (e.message === 'PERMISSION_DENIED') suggPermDenied = true;
          }

          if (suggPermDenied) {
            handleDbError({ message: 'PERMISSION_DENIED' });
          }

          if (gen !== sessionGen || !state.session) return; // logged out mid-load
          const isEmpty = !Object.keys(state.categories).length &&
            !Object.keys(state.questions).length &&
            !Object.keys(state.daily).length;
          $('seed-banner').classList.add('hidden'); // disabled post-lock: data/ files are redacted

          renderDashboard();
        } catch (err) {
          if (gen === sessionGen && state.session) handleDbError(err);
        }
      }

      /* -------------------------------------------------------------------
         UI: LOGIN vs DASHBOARD
         ------------------------------------------------------------------- */
      // Wipe every trace of loaded bank data (answers included) from
      // memory + DOM. Used on logout AND on session expiry: expiry used
      // to only hide the dashboard, leaving questions/answers in the
      // page for whoever sat down next (v107).
      function clearAdminState() {
        state.categories = {}; state.questions = {}; state.daily = {}; state.suggestions = {};
        state.editingQuestion = null; state.pendingSuggestionId = null; state.editingCatId = null;
        ['list-questions','list-daily','list-categories','list-suggestions','list-players'].forEach((id) => { const el = $(id); if (el) el.innerHTML = ''; });
        document.querySelectorAll('.modal, .modal-backdrop, [id^="modal-"]').forEach((el) => el.classList.add('hidden')); // v126 admin modals are .modal-backdrop
        // Full DOM wipe (v108): editor fields, search boxes, stats and
        // account info held answers/emails after logout/expiry.
        document.querySelectorAll('#view-dash input, #view-dash textarea, #view-dash select, .modal input, .modal textarea, .modal select, .modal-backdrop input, .modal-backdrop textarea, .modal-backdrop select')
          .forEach((el) => { el.value = ''; });
        ['mq-items-container','mq-sugg-banner','db-alert-text','filter-cat','mq-cat','mc-cat'].forEach((id) => { const el = $(id); if (el) el.innerHTML = ''; });
        ['stat-cats','stat-qs','stat-daily','stat-sugg','tab-sugg-badge','sugg-cnt-new','sugg-cnt-approved','sugg-cnt-rejected','sugg-cnt-all',
         'stat-players','stat-guests','stat-registered','stat-banned','stat-best-golden','stat-games','stat-score','stat-qs-ar','stat-qs-en']
          .forEach((id) => { const el = $(id); if (el) el.textContent = '0'; });
        ['stat-players-sub','stat-best-golden-name','stat-daily-coverage-sub']
          .forEach((id) => { const el = $(id); if (el) el.textContent = ''; });
        const cov = $('stat-daily-coverage'); if (cov) cov.textContent = '0/7';
        ['info-email','info-uid','header-user-email'].forEach((id) => { const el = $(id); if (el) el.textContent = ''; });
        playerEntries = [];
        playerStatsError = false;
        jsonImportPending = null;
        const importStatus = $('json-import-status'); if (importStatus) importStatus.textContent = '';
        const importBtn = $('btn-import-json'); if (importBtn) importBtn.disabled = true;
        const pw = $('login-password'); if (pw) pw.value = '';
        const alertBox = $('db-alert'); if (alertBox) alertBox.classList.add('hidden');
      }

      function showLogin() {
        $('view-login').classList.remove('hidden');
        $('view-dash').classList.add('hidden');
        $('btn-logout').classList.add('hidden');
        $('header-user-email').textContent = 'تسجيل دخول المدير';
      }

      function showDashboard() {
        if (!lastActivityAt) lastActivityAt = Number(state.session && state.session.lastActivityAt) || Date.now();
        armIdleTimer();
        $('view-login').classList.add('hidden');
        $('view-dash').classList.remove('hidden');
        $('btn-logout').classList.remove('hidden');
        $('header-user-email').textContent = state.session.email;
        $('info-project').textContent = fb.projectId || '-';
        $('info-email').textContent = state.session.email;
        $('info-uid').textContent = state.session.uid;
        $('today-baghdad').textContent = getBaghdadDate();
        refreshAll();
      }

      $('login-project-id').textContent = fb.projectId || 'غير مضبوط';

      let loginBusy = false;
      $('login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (loginBusy) return; loginBusy = true;
        const errEl = $('login-error');
        const btn = $('btn-login-submit');
        errEl.classList.add('hidden');
        btn.disabled = true;
        btn.textContent = 'جارٍ الدخول...';
        try {
          await signIn($('login-email').value.trim(), $('login-password').value);
          lastActivityAt = Date.now();
          $('login-password').value = '';
          showDashboard();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
        } finally {
          loginBusy = false;
          btn.disabled = false;
          btn.textContent = 'تسجيل الدخول';
        }
      });

      let logoutBusy = false;
      $('btn-logout').addEventListener('click', () => {
        if (logoutBusy) return; // double-click must not re-clear/re-toast
        logoutBusy = true; $('btn-logout').disabled = true;
        sessionGen += 1;
        lastActivityAt = 0;
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        saveSession(null);
        clearAdminState();
        showLogin();
        toast('تم تسجيل الخروج');
        setTimeout(() => { logoutBusy = false; $('btn-logout').disabled = false; }, 600);
      });

      /* -------------------------------------------------------------------
         TABS
         ------------------------------------------------------------------- */
      function switchTab(name) {
        state.activeTab = name;
        document.querySelectorAll('[data-tab]').forEach((b) => {
          b.classList.toggle('active', b.dataset.tab === name);
        });
        ['questions', 'daily', 'categories', 'suggestions', 'players', 'tools'].forEach((t) => {
          $(`tab-${t}`).classList.toggle('hidden', t !== name);
        });
      }
      document.querySelectorAll('[data-tab]').forEach((b) => {
        b.addEventListener('click', () => switchTab(b.dataset.tab));
      });
      $('btn-refresh').addEventListener('click', () => { toast('جارٍ تحديث البيانات...'); refreshAll(); if (state.activeTab === 'players' && typeof loadPlayers === 'function') loadPlayers(); });

      /* -------------------------------------------------------------------
         RENDERING
         ------------------------------------------------------------------- */
      function getSortedCategories() {
        return Object.values(state.categories).sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));
      }

      function populateCategorySelects() {
        const cats = getSortedCategories();
        const prevFilter = $('filter-cat').value || 'all';
        $('filter-cat').innerHTML = '<option value="all">كل الأقسام</option>' +
          cats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
        $('filter-cat').value = prevFilter === 'all' || state.categories[prevFilter] ? prevFilter : 'all';

        $('mq-cat').innerHTML = cats.length
          ? cats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')
          : '<option value="gen">أسئلة عامة</option>';
      }

      function renderStats() {
        const allSuggs = Object.values(state.suggestions);
        const newCount = allSuggs.filter((s) => getSuggStatus(s) === 'new').length;
        const appCount = allSuggs.filter((s) => getSuggStatus(s) === 'approved').length;
        const rejCount = allSuggs.filter((s) => getSuggStatus(s) === 'rejected').length;

        $('stat-cats').textContent = String(Object.keys(state.categories).length);
        $('stat-qs').textContent = String(Object.keys(state.questions).length);
        $('stat-daily').textContent = String(Object.keys(state.daily).length);
        $('stat-sugg').textContent = String(newCount);

        const badge = $('tab-sugg-badge');
        badge.textContent = String(newCount);
        badge.classList.toggle('hidden', newCount === 0);

        $('sugg-cnt-new').textContent = String(newCount);
        $('sugg-cnt-approved').textContent = String(appCount);
        $('sugg-cnt-rejected').textContent = String(rejCount);
        $('sugg-cnt-all').textContent = String(allSuggs.length);
        $('btn-purge-rejected').classList.toggle('hidden', rejCount === 0);
        renderPlayerStats();
      }

      // v127: easy stats from existing data only (players/questions/
      // daily already loaded for the dashboard) — no new tracking,
      // no rules change. Numbers are sanitised; names via textContent.
      function statNum(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; }
      function isGuestPlayer(pl) {
        const email = String(pl.email || '');
        return pl.provider === 'guest' || pl.provider === 'guest-pin' ||
          !email || email.endsWith('@sullam-guest.local');
      }
      function questionLang(q) {
        if (q.lang === 'en' || q.lang === 'ar') return q.lang;
        return /[\u0600-\u06FF]/.test(String(q.title || '')) ? 'ar' : 'en';
      }
      function renderPlayerStats() {
        const fmt = (n) => Math.round(n).toLocaleString('en-US');
        if (playerStatsError) {
          // v137: a failed players load must not read as 0 players.
          ['stat-players','stat-guests','stat-registered','stat-banned','stat-games','stat-score','stat-best-golden']
            .forEach((id) => { const el = $(id); if (el) el.textContent = '—'; });
          $('stat-players-sub').textContent = 'تعذر تحميل بيانات اللاعبين — حدّث الصفحة';
          $('stat-best-golden-name').textContent = '';
        } else {
        let guests = 0, banned = 0, games = 0, score = 0, bestGolden = 0, bestName = '';
        playerEntries.forEach(([, rawPl]) => {
          const pl = rawPl && typeof rawPl === 'object' ? rawPl : {};
          const st = pl.stats && typeof pl.stats === 'object' ? pl.stats : {};
          if (isGuestPlayer(pl)) guests += 1;
          if (pl.banned) banned += 1;
          games += statNum(st.games);
          score += statNum(st.totalScore);
          const bg = statNum(st.bestGolden);
          if (bg > bestGolden) { bestGolden = bg; bestName = String(pl.name || pl.username || ''); }
        });
        const total = playerEntries.length;
        $('stat-players').textContent = fmt(total);
        $('stat-players-sub').textContent = total ? `${fmt(guests)} ضيف · ${fmt(total - guests)} مسجل` : 'لا يوجد لاعبون بعد';
        $('stat-guests').textContent = fmt(guests);
        $('stat-registered').textContent = fmt(total - guests);
        $('stat-banned').textContent = fmt(banned);
        $('stat-games').textContent = fmt(games);
        $('stat-score').textContent = fmt(score);
        $('stat-best-golden').textContent = fmt(bestGolden);
        $('stat-best-golden-name').textContent = bestGolden && bestName ? bestName : '';
        }

        const allQs = [...Object.values(state.questions), ...Object.values(state.daily)];
        $('stat-qs-ar').textContent = fmt(allQs.filter((q) => questionLang(q) === 'ar').length);
        $('stat-qs-en').textContent = fmt(allQs.filter((q) => questionLang(q) === 'en').length);

        // Daily coverage: distinct dated questions in the next 7
        // Baghdad days (today included) + undated rotation pool.
        const today = getBaghdadDate();
        const dated = new Set();
        let rotation = 0;
        Object.values(state.daily).forEach((q) => {
          if (!q.date) { rotation += 1; return; }
          const diff = Math.round((Date.parse(q.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
          if (diff >= 0 && diff < 7) dated.add(q.date);
        });
        $('stat-daily-coverage').textContent = `${dated.size}/7`;
        $('stat-daily-coverage-sub').textContent =
          `أيام مجدولة من اليوم لأسبوع · ${rotation} سؤال دوران تلقائي` +
          (dated.size < 7 && !rotation ? ' · أكو أيام بدون سؤال!' : '');
      }

      function renderQuestionsList() {
        const container = $('list-questions');
        const catFilter = $('filter-cat').value || 'all';
        const qSearch = ($('filter-search').value || '').trim().toLowerCase();

        const items = Object.values(state.questions)
          .filter((q) => catFilter === 'all' || q.category === catFilter)
          .filter((q) => !qSearch || String(q.title || '').toLowerCase().includes(qSearch) || String(q.id || '').toLowerCase().includes(qSearch))
          .sort((a, b) => String(a.category).localeCompare(String(b.category)) || String(a.id).localeCompare(String(b.id)));

        if (!items.length) {
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">لا توجد أسئلة مطابقة حالياً.</div>';
          return;
        }

        container.innerHTML = items.map((q) => {
          const catName = (state.categories[q.category] && state.categories[q.category].name) || q.category || 'عام';
          const count = Array.isArray(q.items) ? q.items.length : 0;
          return `
            <div class="sketch-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5 mb-1">
                  <span class="badge-pill">${escapeHtml(catName)}</span>
                  <span class="font-mono text-[11px] text-[var(--ink-muted)]">${escapeHtml(q.id)}</span>
                  <span class="text-[11px] font-bold ${count === 10 ? 'text-[var(--sage)]' : 'text-[var(--accent)]'}">${count}/10 إجابات</span>
                </div>
                <div class="font-bold text-sm sm:text-base truncate">${escapeHtml(q.title)}</div>
              </div>
              <div class="flex flex-wrap gap-1.5 shrink-0">
                <button data-edit-q="${escapeHtml(q.id)}" data-target="questions" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-copy-daily="${escapeHtml(q.id)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">نسخ لليومي</button>
                <button data-del-q="${escapeHtml(q.id)}" data-target="questions" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('');
      }

      function renderDailyList() {
        const container = $('list-daily');
        const today = getBaghdadDate();
        const items = Object.values(state.daily).sort((a, b) => {
          if (a.date && b.date) return b.date.localeCompare(a.date);
          if (a.date) return -1;
          if (b.date) return 1;
          return String(a.id).localeCompare(String(b.id));
        });

        if (!items.length) {
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">لا توجد أسئلة لتحدي اليوم بعد.</div>';
          return;
        }

        container.innerHTML = items.map((q) => {
          const isToday = q.date === today;
          const catName = (state.categories[q.category] && state.categories[q.category].name) || q.category || 'عام';
          const dateBadge = q.date
            ? `<span class="badge-pill" style="${isToday ? 'background:var(--sage);color:#FAF5EB;border-color:var(--border);' : ''}">${isToday ? '★ يعرض اليوم — ' : 'مجدول: '}${escapeHtml(q.date)}</span>`
            : '<span class="badge-pill">دوران تلقائي</span>';
          return `
            <div class="sketch-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5 mb-1">
                  ${dateBadge}
                  <span class="badge-pill">${escapeHtml(catName)}</span>
                  <span class="font-mono text-[11px] text-[var(--ink-muted)]">${escapeHtml(q.id)}</span>
                </div>
                <div class="font-bold text-sm sm:text-base truncate">${escapeHtml(q.title)}</div>
              </div>
              <div class="flex gap-1.5 shrink-0">
                <button data-edit-q="${escapeHtml(q.id)}" data-target="daily" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-del-q="${escapeHtml(q.id)}" data-target="daily" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('');
      }

      function renderCategoriesList() {
        const container = $('list-categories');
        const cats = getSortedCategories();
        if (!cats.length) {
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)] col-span-full">لا توجد أقسام بعد.</div>';
          return;
        }
        container.innerHTML = cats.map((c) => {
          const count = Object.values(state.questions).filter((q) => q.category === c.id).length;
          const dailyCount = Object.values(state.daily).filter((q) => q.category === c.id).length;
          return `
            <div class="sketch-card p-4 flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-xl border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center shrink-0" style="color:${['var(--accent)','var(--accent-2)','var(--brass)','var(--sage)'].includes(c.color) ? c.color : 'var(--accent-2)'}">
                  <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${(/<(script|animate|a|image|use|foreignObject)|on\w+\s*=|href|javascript:/i.test(String(c.icon || '')) || String(c.icon || '').length > 600) ? '<circle cx="12" cy="12" r="9"/>' : (c.icon || '<circle cx="12" cy="12" r="9"/>')}</svg>
                </div>
                <div class="min-w-0">
                  <div class="font-bold text-sm truncate">${escapeHtml(c.name)}</div>
                  <div class="text-[11px] text-[var(--ink-muted)]"><span class="font-mono">${escapeHtml(c.id)}</span> • ${count} سؤال • ${dailyCount} يومي</div>
                </div>
              </div>
              <div class="flex gap-1.5 shrink-0">
                <button data-edit-cat="${escapeHtml(c.id)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-del-cat="${escapeHtml(c.id)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('');
      }

      function renderSuggestionsList() {
        const container = $('list-suggestions');
        const qSearch = ($('sugg-search').value || '').trim().toLowerCase();
        const filter = state.suggFilter;

        document.querySelectorAll('[data-sugg-filter]').forEach((b) => {
          b.classList.toggle('active', b.dataset.suggFilter === filter);
        });

        const list = Object.values(state.suggestions)
          .filter((s) => filter === 'all' || getSuggStatus(s) === filter)
          .filter((s) => {
            if (!qSearch) return true;
            return String(s.title || '').toLowerCase().includes(qSearch) ||
              String(s.author || '').toLowerCase().includes(qSearch) ||
              String(s.answers || '').toLowerCase().includes(qSearch);
          })
          .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));

        if (!list.length) {
          const msgMap = {
            new: 'ماكو اقتراحات جديدة حالياً.',
            approved: 'ماكو اقتراحات معتمدة بعد.',
            rejected: 'ماكو اقتراحات مرفوضة.',
            all: 'صندوق الاقتراحات فاضي حالياً — أي اقتراح يرسله المتابعون من الموقع راح يظهر هنا.',
          };
          container.innerHTML = `<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">${msgMap[filter] || msgMap.all}</div>`;
          return;
        }

        const shownSuggs = list.slice(0, RENDER_CAP);
        const capNotice = list.length > shownSuggs.length
          ? `<div class="sketch-soft p-3 text-center text-xs text-[var(--ink-muted)]">دا أعرض أول ${shownSuggs.length} من ${list.length} اقتراح حتى ما تثقل الصفحة — ابحث أو صفّي حتى توصل للباقي.</div>`
          : '';
        container.innerHTML = capNotice + shownSuggs.map((s) => {
          const st = getSuggStatus(s);
          const statusStyle = {
            new: 'background:var(--accent-2);color:#FAF5EB;border-color:var(--border);',
            approved: 'background:var(--sage);color:#FAF5EB;border-color:var(--border);',
            rejected: 'background:var(--accent);color:#FAF5EB;border-color:var(--border);',
          }[st];
          const statusLabel = { new: 'جديد', approved: 'معتمد ✓', rejected: 'مرفوض' }[st];

          const catName = s.category === 'new_cat'
            ? 'قسم جديد مقترح'
            : ((state.categories[s.category] && state.categories[s.category].name) || s.category || 'عام');

          const modeLabel = s.mode === 'top10' ? 'قائمة 10' : 'إرسال سريع';
          const author = s.author ? `بواسطة: ${escapeHtml(s.author)}` : 'بدون اسم';
          const timeStr = formatBaghdadTimestamp(s.createdAt);
          const itemsArr = toSuggestionItems(s);

          const itemsHtml = itemsArr.length
            ? `<div class="flex flex-wrap gap-1.5 pt-1">${itemsArr.map((it, idx) =>
                `<span class="text-[11px] px-2 py-0.5 rounded-full border border-[var(--border)]/40 bg-[var(--bg-soft)]"><b class="text-[var(--accent-2)]">${idx + 1}.</b> ${escapeHtml(it)}</span>`
              ).join('')}</div>`
            : (s.answers ? `<div class="text-xs text-[var(--ink-soft)] whitespace-pre-line">${escapeHtml(s.answers)}</div>` : '<div class="text-[11px] text-[var(--ink-muted)]">فكرة عنوان فقط (بدون إجابات مكتوبة).</div>');

          const convertedHtml = s.convertedQuestionId
            ? `<span class="badge-pill font-mono">كود السؤال: ${escapeHtml(s.convertedQuestionId)}</span>`
            : '';

          const toggleBtn = st === 'rejected'
            ? `<button data-status-sugg="${escapeHtml(s.id)}" data-status="new" class="sketch-btn btn-paper px-3 py-1 text-xs">إرجاع لجديد</button>`
            : st === 'approved'
              ? `<button data-status-sugg="${escapeHtml(s.id)}" data-status="new" class="sketch-btn btn-paper px-3 py-1 text-xs">إرجاع لجديد</button>`
              : `<button data-status-sugg="${escapeHtml(s.id)}" data-status="rejected" class="sketch-btn btn-paper px-3 py-1 text-xs">رفض</button>`;

          return `
            <div class="sketch-card p-4 space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="badge-pill" style="${statusStyle}">${statusLabel}</span>
                  <span class="badge-pill">${escapeHtml(catName)}</span>
                  <span class="badge-pill">${modeLabel}</span>
                  <span class="badge-pill">${author}</span>
                  ${timeStr ? `<span class="font-mono text-[10px] text-[var(--ink-muted)]">${escapeHtml(timeStr)}</span>` : ''}
                  ${convertedHtml}
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <button data-use-sugg="${escapeHtml(s.id)}" class="sketch-btn btn-blue px-3 py-1 text-xs">تحويل إلى سؤال</button>
                  ${toggleBtn}
                  <button data-del-sugg="${escapeHtml(s.id)}" class="sketch-btn btn-paper px-3 py-1 text-xs text-[var(--accent)]">حذف</button>
                </div>
              </div>
              <div class="font-bold text-sm sm:text-base">${escapeHtml(s.title || 'بدون عنوان')}</div>
              ${itemsHtml}
              ${s.note ? `<div class="text-[11px] text-[var(--ink-muted)] border-t border-dashed border-[var(--border)]/30 pt-2"><b>ملاحظة:</b> ${escapeHtml(s.note)}</div>` : ''}
            </div>
          `;
        }).join('');
      }

      function renderDashboard() {
        renderStats();
        populateCategorySelects();
        renderQuestionsList();
        renderDailyList();
        renderCategoriesList();
        renderSuggestionsList();
      }

      $('filter-cat').addEventListener('change', renderQuestionsList);
      $('filter-search').addEventListener('input', renderQuestionsList);
      $('sugg-search').addEventListener('input', renderSuggestionsList);

      // Duplicate-title warning (v123): normalised comparison so
      // diacritics/tatweel/ة-ه/ى-ي/punctuation variants still match.
      function normalizeTitle(t) {
        return String(t || '').toLowerCase()
          .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
          .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
          .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
      }
      function findDuplicateQuestions(title, target, id) {
        const norm = normalizeTitle(title);
        if (!norm) return [];
        const dupes = [];
        [['questions', 'الفردي'], ['daily', 'تحدي اليوم']].forEach(([pool, label]) => {
          Object.values(state[pool] || {}).forEach((q) => {
            if (pool === target && q.id === id) return; // editing itself
            if (normalizeTitle(q.title) === norm) dupes.push(`${label} «${q.id}»: ${q.title || ''}`);
          });
        });
        return dupes;
      }

      /* -------------------------------------------------------------------
         QUESTION MODAL
         ------------------------------------------------------------------- */
      function buildItemRows(items = []) {
        const container = $('mq-items-container');
        container.innerHTML = '';
        for (let i = 0; i < 10; i++) {
          const it = items[i] || {};
          const pts = i === 0 ? '+30' : i === 1 ? '+20' : '+10';
          const aliasesStr = toStringArray(it.aliases).join(', ');
          const row = document.createElement('div');
          row.className = 'grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded-lg bg-[var(--bg-soft)]/70 border border-[var(--border)]/30';
          row.innerHTML = `
            <div class="sm:col-span-1 flex items-center gap-1.5 font-hand font-bold text-sm">
              <span class="w-6 h-6 rounded border border-[var(--border)] bg-[var(--bg-card)] flex items-center justify-center">${i + 1}</span>
              <span class="text-[10px] text-[var(--ink-muted)] sm:hidden">${pts}</span>
            </div>
            <input type="text" data-row="${i}" data-field="name" required autocomplete="off" autocorrect="off" spellcheck="false" placeholder="الإجابة #${i + 1} (${pts})" value="${escapeHtml(it.name || '')}" class="adm-input sm:col-span-4 text-xs font-semibold" />
            <input type="text" data-row="${i}" data-field="aliases" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="مرادفات (اختياري)" value="${escapeHtml(aliasesStr)}" class="adm-input sm:col-span-3 text-xs" />
            <input type="text" data-row="${i}" data-field="fact" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="تلميح / معلومة" value="${escapeHtml(it.fact || '')}" class="adm-input sm:col-span-4 text-xs" />
          `;
          container.appendChild(row);
        }
      }

      function syncMqTypeUI() {
        $('mq-date-wrap').classList.toggle('hidden', $('mq-type').value !== 'daily');
      }
      $('mq-type').addEventListener('change', syncMqTypeUI);

      function openQuestionModal(target, existingQ = null, fromSuggestion = null) {
        state.editingQuestion = existingQ && existingQ.id ? { target, id: existingQ.id } : null;
        state.pendingSuggestionId = fromSuggestion ? fromSuggestion.id : null;

        const banner = $('mq-sugg-banner');
        if (fromSuggestion) {
          const who = fromSuggestion.author ? `من «${fromSuggestion.author}»` : 'من متابع';
          banner.textContent = `تحويل اقتراح ${who} — عند الحفظ راح يتحوّل الاقتراح تلقائياً إلى «معتمد ✓».`;
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }

        $('mq-heading').textContent = state.editingQuestion
          ? (target === 'daily' ? 'تعديل سؤال تحدي اليوم' : 'تعديل السؤال الفردي')
          : (target === 'daily' ? 'إضافة سؤال تحدي اليوم' : 'إضافة سؤال فردي جديد');

        $('mq-type').value = target;
        $('mq-type').disabled = Boolean(state.editingQuestion);
        syncMqTypeUI();

        // Preserve an orphaned category instead of silently recategorising.
        [...$('mq-cat').options].forEach((o) => { if (o.dataset.temp) o.remove(); });
        if (existingQ && existingQ.category && !state.categories[existingQ.category]) {
          const opt = document.createElement('option');
          opt.value = existingQ.category;
          opt.textContent = `${existingQ.category} (قسم محذوف)`;
          opt.dataset.temp = '1';
          $('mq-cat').appendChild(opt);
        }
        $('mq-cat').value = (existingQ && existingQ.category)
          ? existingQ.category
          : ($('mq-cat').options[0] ? $('mq-cat').options[0].value : 'gen');

        $('mq-id').value = state.editingQuestion ? existingQ.id : '';
        $('mq-id').disabled = Boolean(state.editingQuestion);
        $('mq-title').value = existingQ ? (existingQ.title || '') : '';
        $('mq-lang').value = existingQ ? (existingQ.lang === 'en' || existingQ.lang === 'ar' ? existingQ.lang : (/[\u0600-\u06FF]/.test(existingQ.title || '') ? 'ar' : 'en')) : 'ar';
        $('mq-date').value = existingQ ? (existingQ.date || '') : '';
        $('mq-pool').value = existingQ ? toStringArray(existingQ.validPool).join(', ') : '';
        $('paste-box').classList.add('hidden');
        $('paste-textarea').value = '';

        buildItemRows(existingQ ? toArray(existingQ.items).map((it) => (typeof it === 'string' ? { name: it } : it)) : []);
        $('modal-question').classList.remove('hidden');
      }

      $('btn-add-question').addEventListener('click', () => openQuestionModal('questions', null));
      $('btn-add-daily').addEventListener('click', () => openQuestionModal('daily', null));

      $('btn-toggle-paste').addEventListener('click', () => {
        $('paste-box').classList.toggle('hidden');
      });

      $('btn-apply-paste').addEventListener('click', () => {
        const lines = $('paste-textarea').value
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 10);
        if (!lines.length) { toast('الصق سطراً واحداً على الأقل'); return; }
        lines.forEach((line, i) => {
          const parts = line.split('|').map((p) => p.trim());
          const nameEl = document.querySelector(`[data-row="${i}"][data-field="name"]`);
          const aliasEl = document.querySelector(`[data-row="${i}"][data-field="aliases"]`);
          const factEl = document.querySelector(`[data-row="${i}"][data-field="fact"]`);
          if (nameEl && parts[0]) nameEl.value = parts[0];
          if (aliasEl && parts[1] !== undefined) aliasEl.value = parts[1];
          if (factEl && parts[2] !== undefined) factEl.value = parts[2];
        });
        toast(`تم تعبئة ${lines.length} خانات`);
      });

      $('question-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const target = state.editingQuestion ? state.editingQuestion.target : $('mq-type').value;
        const prefix = target === 'daily' ? 'd' : safeKey($('mq-cat').value, 'q').slice(0, 4);
        const id = state.editingQuestion
          ? state.editingQuestion.id
          : safeKey($('mq-id').value, prefix);

        const title = $('mq-title').value.trim();
        if (!title) { toast('اكتب عنوان السؤال'); return; }

        const original = state.editingQuestion ? (state[target][id] || {}) : {};
        const originalItems = toArray(original.items);
        const items = [];
        for (let i = 0; i < 10; i++) {
          const name = document.querySelector(`[data-row="${i}"][data-field="name"]`).value.trim();
          const aliases = splitCsv(document.querySelector(`[data-row="${i}"][data-field="aliases"]`).value);
          const fact = document.querySelector(`[data-row="${i}"][data-field="fact"]`).value.trim();
          if (!name) {
            toast(`املأ الإجابة رقم #${i + 1}`);
            return;
          }
          const origItem = (originalItems[i] && typeof originalItems[i] === 'object') ? originalItems[i] : {};
          items.push({ ...origItem, rank: i + 1, name, aliases, fact });
        }

        // Spread the original first so unknown fields (difficulty, source,
        // future fields) survive an edit instead of being deleted by PUT.
        const payload = {
          ...original,
          id,
          category: $('mq-cat').value || 'gen',
          lang: $('mq-lang').value || 'ar',
          title,
          items,
          validPool: splitCsv($('mq-pool').value),
        };
        if (target === 'daily' && $('mq-date').value) {
          payload.date = $('mq-date').value;
        } else {
          delete payload.date;
        }

        // v139 category/date validation: category must be a real
        // category (or the question's existing orphaned one), and a
        // Daily date must be a real calendar date.
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(payload.category)
            || (!state.categories[payload.category] && payload.category !== (original.category || ''))) {
          toast('اختر قسماً موجوداً للسؤال'); return;
        }
        if (target === 'daily' && payload.date && !isValidDateKey(payload.date)) {
          toast('تاريخ الظهور غير صالح'); return;
        }
        const btn = $('btn-save-question');
        if (!lockBtn(btn)) return;
        const gen = sessionGen;
        const titleIsAr = /[\u0600-\u06FF]/.test(title);
        if ((payload.lang === 'ar') !== titleIsAr) {
          if (!(await window.SullamDialog.confirm('لغة السؤال المختارة ما تطابق عنوان السؤال. متأكد تريد تحفظه هيج؟'))) { unlockBtn(btn); return; }
        }
        if (!state.editingQuestion && state[target] && state[target][id]) {
          if (!(await window.SullamDialog.confirm(`يوجد سؤال بنفس المعرّف «${id}»: ${state[target][id].title || ''}. الحفظ راح يستبدله. متأكد؟`))) { unlockBtn(btn); return; }
        }
        const dupes = findDuplicateQuestions(title, target, id);
        if (dupes.length) {
          const shown = dupes.slice(0, 3).join('؛ ') + (dupes.length > 3 ? ` (+${dupes.length - 3})` : '');
          if (!(await window.SullamDialog.confirm(`تنبيه: أكو سؤال بنفس العنوان تقريباً: ${shown}. متأكد تريد تحفظ هذا كسؤال ثاني؟`))) { unlockBtn(btn); return; }
        }
        if (!genOk(gen)) { unlockBtn(btn); return; }
        btn.textContent = 'جارٍ الحفظ...';
        try {
          await dbRequest(`${target}/${encodeURIComponent(id)}`, 'PUT', payload);
          if (!genOk(gen)) return;
          state[target][id] = payload;

          // Auto-mark originating suggestion as approved
          if (state.pendingSuggestionId && state.suggestions[state.pendingSuggestionId]) {
            const sid = state.pendingSuggestionId;
            const patch = {
              status: 'approved',
              convertedQuestionId: id,
              reviewedAt: { '.sv': 'timestamp' },
            };
            try {
              if (await suggestionStillExists(sid)) { // v139 zombie guard
                await dbRequest(`suggestions/${encodeURIComponent(sid)}`, 'PATCH', patch);
                state.suggestions[sid] = { ...state.suggestions[sid], ...patch, reviewedAt: Date.now() };
              }
            } catch (sErr) {
              console.warn('Could not update suggestion status:', sErr);
            }
            state.pendingSuggestionId = null;
          }

          $('modal-question').classList.add('hidden');
          renderDashboard();
          toast('تم حفظ السؤال ونشره فوراً على الموقع ✓');
        } catch (err) {
          handleDbError(err);
        } finally {
          btn.disabled = false;
          btn.textContent = 'حفظ السؤال في Firebase';
        }
      });

      /* -------------------------------------------------------------------
         CATEGORY MODAL
         ------------------------------------------------------------------- */
      function ensureSelectValue(sel, value, label) {
        [...sel.options].forEach((o) => { if (o.dataset.temp) o.remove(); });
        if (!value) { sel.selectedIndex = 0; return; }
        const match = [...sel.options].find((o) => o.value === value);
        if (match) { sel.value = match.value; return; }
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        opt.dataset.temp = '1';
        sel.appendChild(opt);
        sel.value = value;
      }

      function openCategoryModal(existing = null) {
        state.editingCatId = existing ? existing.id : null;
        $('mc-heading').textContent = existing ? 'تعديل القسم' : 'إضافة قسم جديد';
        $('mc-name').value = existing ? existing.name : '';
        $('mc-id').value = existing ? existing.id : '';
        $('mc-id').disabled = Boolean(existing);
        // Custom icon/colour (e.g. seeded SVGs) round-trip via a temp option
        // instead of being replaced by a preset on save.
        ensureSelectValue($('mc-color'), existing ? existing.color : 'var(--accent-2)', 'اللون الحالي');
        $('mc-order').value = (existing && typeof existing.order === 'number')
          ? existing.order
          : (Object.keys(state.categories).length + 1);
        ensureSelectValue($('mc-icon-preset'), existing ? existing.icon : '', 'الأيقونة الحالية');
        $('modal-cat').classList.remove('hidden');
      }

      $('btn-add-cat').addEventListener('click', () => openCategoryModal(null));

      $('cat-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const saveBtn = e.target.querySelector('[type="submit"]');
        if (saveBtn && !lockBtn(saveBtn)) return;
        const gen = sessionGen;
        const name = $('mc-name').value.trim();
        if (!name || name.length > 80) { toast('اسم القسم لازم يكون بين 1 و80 حرف'); unlockBtn(saveBtn); return; }
        // v139 category validation: a typed ID must already be a
        // valid key (safeKey silently mangling it created surprises),
        // order must be a sane integer.
        const rawCatId = $('mc-id').value.trim().toLowerCase();
        if (!state.editingCatId && rawCatId && !/^[a-z0-9_-]{1,40}$/.test(rawCatId)) {
          toast('كود القسم لازم حروف إنجليزية صغيرة وأرقام و - أو _ بس'); unlockBtn(saveBtn); return;
        }
        const orderVal = Number($('mc-order').value);
        if (!Number.isInteger(orderVal) || orderVal < 1 || orderVal > 999) {
          toast('ترتيب القسم لازم رقم بين 1 و999'); unlockBtn(saveBtn); return;
        }
        const id = state.editingCatId || safeKey($('mc-id').value, 'cat');
        if (!state.editingCatId && state.categories[id]) {
          if (!(await window.SullamDialog.confirm(`يوجد قسم بنفس المعرّف «${id}»: ${state.categories[id].name || ''}. الحفظ راح يستبدله. متأكد؟`))) { unlockBtn(saveBtn); return; }
        }
        const originalCat = state.editingCatId ? (state.categories[id] || {}) : {};
        const payload = {
          ...originalCat,
          id,
          name,
          color: $('mc-color').value || originalCat.color || 'var(--accent-2)',
          icon: $('mc-icon-preset').value || originalCat.icon || '',
          order: orderVal,
        };
        if (!genOk(gen)) { unlockBtn(saveBtn); return; }
        try {
          await dbRequest(`categories/${encodeURIComponent(id)}`, 'PUT', payload);
          if (!genOk(gen)) return;
          state.categories[id] = payload;
          $('modal-cat').classList.add('hidden');
          renderDashboard();
          toast('تم حفظ القسم ✓');
        } catch (err) {
          handleDbError(err);
        } finally { unlockBtn(saveBtn); }
      });

      /* -------------------------------------------------------------------
         PURGE REJECTED SUGGESTIONS
         ------------------------------------------------------------------- */
      $('btn-purge-rejected').addEventListener('click', async (ev) => {
        if (!lockBtn(ev.currentTarget)) return;
        const gen = sessionGen;
        const rejIds = Object.values(state.suggestions)
          .filter((s) => getSuggStatus(s) === 'rejected')
          .map((s) => s.id);
        if (!rejIds.length) { unlockBtn(ev.currentTarget); return; }
        if (!(await window.SullamDialog.confirm(`متأكد تريد حذف كل الاقتراحات المرفوضة (${rejIds.length}) نهائياً؟`, { danger: true }))) { unlockBtn(ev.currentTarget); return; }
        if (!genOk(gen)) { unlockBtn(ev.currentTarget); return; }
        try {
          // v139 zombie guard: only purge ids that still exist.
          const fresh = await dbRequest('suggestions') || {};
          const liveIds = rejIds.filter((id) => fresh && typeof fresh === 'object' && fresh[id]);
          rejIds.filter((id) => !liveIds.includes(id)).forEach((id) => { delete state.suggestions[id]; });
          if (!liveIds.length) { renderDashboard(); toast('الاقتراحات المرفوضة انحذفت قبل'); return; }
          const patch = {};
          liveIds.forEach((id) => { patch[id] = null; });
          await dbRequest('suggestions', 'PATCH', patch);
          if (!genOk(gen)) return;
          liveIds.forEach((id) => { delete state.suggestions[id]; });
          renderDashboard();
          toast(`تم مسح ${liveIds.length} اقتراح مرفوض`);
        } catch (err) {
          handleDbError(err);
        } finally { unlockBtn(ev.currentTarget); }
      });

      /* -------------------------------------------------------------------
         DELEGATED LIST ACTIONS (EDIT / DELETE / COPY / SUGGESTIONS)
         ------------------------------------------------------------------- */
      document.addEventListener('click', async (e) => {
        const gen = sessionGen;
        const closeId = e.target.closest('[data-close]')?.dataset.close;
        if (closeId) {
          $(closeId).classList.add('hidden');
          if (closeId === 'modal-question') state.pendingSuggestionId = null;
          return;
        }

        const suggFilterBtn = e.target.closest('[data-sugg-filter]');
        if (suggFilterBtn) {
          state.suggFilter = suggFilterBtn.dataset.suggFilter;
          renderSuggestionsList();
          return;
        }

        const editQ = e.target.closest('[data-edit-q]');
        if (editQ) {
          const target = editQ.dataset.target;
          const q = state[target][editQ.dataset.editQ];
          if (q) openQuestionModal(target, q, null);
          return;
        }

        const copyDaily = e.target.closest('[data-copy-daily]');
        if (copyDaily) {
          const q = state.questions[copyDaily.dataset.copyDaily];
          if (q) openQuestionModal('daily', { ...q, id: '', date: '' }, null);
          return;
        }

        const delQ = e.target.closest('[data-del-q]');
        if (delQ) {
          const target = delQ.dataset.target;
          const id = delQ.dataset.delQ;
          const q = state[target][id];
          if (!q || !lockBtn(delQ)) return;
          if (!(await window.SullamDialog.confirm(`متأكد تريد حذف السؤال: "${q.title}"؟`, { danger: true }))) { unlockBtn(delQ); return; }
          if (!genOk(gen)) { unlockBtn(delQ); return; }
          try {
            await dbRequest(`${target}/${encodeURIComponent(id)}`, 'DELETE');
            if (!genOk(gen)) return;
            delete state[target][id];
            renderDashboard();
            toast('تم حذف السؤال');
          } catch (err) { handleDbError(err); } finally { unlockBtn(delQ); }
          return;
        }

        const editCat = e.target.closest('[data-edit-cat]');
        if (editCat) {
          const c = state.categories[editCat.dataset.editCat];
          if (c) openCategoryModal(c);
          return;
        }

        const delCat = e.target.closest('[data-del-cat]');
        if (delCat) {
          const id = delCat.dataset.delCat;
          const c = state.categories[id];
          const used = Object.values(state.questions).filter((q) => q.category === id).length;
          const usedDaily = Object.values(state.daily).filter((q) => q.category === id).length;
          if (!c || !lockBtn(delCat)) return;
          const msg = (used + usedDaily) > 0
            ? `تنبيه: القسم "${c.name}" مرتبط بـ ${used} سؤال و ${usedDaily} سؤال يومي! حذف القسم يخلي هاي الأسئلة بدون قسم. متأكد تريد حذفه؟`
            : `متأكد تريد حذف القسم "${c.name}"؟`;
          if (!(await window.SullamDialog.confirm(msg))) { unlockBtn(delCat); return; }
          if (!genOk(gen)) { unlockBtn(delCat); return; }
          try {
            await dbRequest(`categories/${encodeURIComponent(id)}`, 'DELETE');
            if (!genOk(gen)) return;
            delete state.categories[id];
            renderDashboard();
            toast('تم حذف القسم');
          } catch (err) { handleDbError(err); } finally { unlockBtn(delCat); }
          return;
        }

        const useSugg = e.target.closest('[data-use-sugg]');
        if (useSugg) {
          const s = state.suggestions[useSugg.dataset.useSugg];
          if (!s) return;
          const mappedItems = toSuggestionItems(s).map((name, idx) => ({
            rank: idx + 1,
            name,
            aliases: [],
            fact: '',
          }));
          openQuestionModal('questions', {
            id: '',
            category: s.category && state.categories[s.category] ? s.category : 'gen',
            title: s.title || '',
            lang: s.lang === 'en' ? 'en' : 'ar',
            items: mappedItems,
            validPool: [],
          }, s);
          return;
        }

        const statusBtn = e.target.closest('[data-status-sugg]');
        if (statusBtn) {
          const id = statusBtn.dataset.statusSugg;
          const nextStatus = statusBtn.dataset.status;
          if (!state.suggestions[id] || !genOk(gen)) return;
          try {
            if (!(await suggestionStillExists(id))) { renderDashboard(); toast('هذا الاقتراح انحذف قبل'); return; } // v139 zombie
            const patch = { status: nextStatus, reviewedAt: { '.sv': 'timestamp' } };
            await dbRequest(`suggestions/${encodeURIComponent(id)}`, 'PATCH', patch);
            if (!genOk(gen)) return;
            state.suggestions[id] = { ...state.suggestions[id], status: nextStatus, reviewedAt: Date.now() };
            renderDashboard();
            toast(nextStatus === 'rejected' ? 'تم رفض الاقتراح' : 'تم إرجاع الاقتراح إلى الجديدة');
          } catch (err) { handleDbError(err); }
          return;
        }

        const delSugg = e.target.closest('[data-del-sugg]');
        if (delSugg) {
          const id = delSugg.dataset.delSugg;
          if (!(await window.SullamDialog.confirm('حذف هذا الاقتراح نهائياً؟', { danger: true }))) return;
          if (!genOk(gen)) return;
          try {
            if (!(await suggestionStillExists(id))) { renderDashboard(); toast('هذا الاقتراح انحذف قبل'); return; } // v139 zombie
            await dbRequest(`suggestions/${encodeURIComponent(id)}`, 'DELETE');
            if (!genOk(gen)) return;
            delete state.suggestions[id];
            renderDashboard();
            toast('تم حذف الاقتراح');
          } catch (err) { handleDbError(err); }
        }
      });

      /* -------------------------------------------------------------------
         SEED / IMPORT FROM ./data/*.json & EXPORT BACKUP
         ------------------------------------------------------------------- */
      function downloadBackup() {
        const snapshot = {
          exportedAt: new Date().toISOString(),
          categories: state.categories,
          questions: state.questions,
          daily: state.daily,
          suggestions: state.suggestions,
        };
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `sullam-backup-${getBaghdadDate()}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }

      /* -------------------------------------------------------------------
         JSON FILE IMPORT (v128): { questions: [...], daily: [...] }
         Merge-only: existing IDs / duplicate titles are skipped, never
         overwritten. Everything is validated before any write, a backup
         downloads first, and writes go in chunks of 50 with honest
         partial-failure reporting.
         ------------------------------------------------------------------- */
      const JSON_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
      const JSON_IMPORT_CHUNK = 50;

      function jsonImportList(value) {
        if (Array.isArray(value)) return value;
        if (value && typeof value === 'object') {
          return Object.entries(value).map(([k, v]) =>
            (v && typeof v === 'object' && !Array.isArray(v) && !v.id) ? { ...v, id: k } : v);
        }
        return null;
      }

      // Validate + whitelist one pool. Returns { records, problems }.
      // records are clean copies safe to PATCH into RTDB.
      function validateJsonImportPool(list, pool) {
        const label = pool === 'daily' ? 'اليومي' : 'الفردي';
        const problems = [];
        const records = [];
        const seenIds = new Set();
        list.forEach((rec, idx) => {
          const at = `${label} #${idx + 1}`;
          if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
            problems.push(`${at}: سجل غير صالح`); return;
          }
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)
              || ['__proto__', 'constructor', 'prototype'].includes(id)) {
            problems.push(`${at}: معرّف غير صالح «${String(rec.id)}»`); return;
          }
          if (seenIds.has(id)) { problems.push(`${label}: معرّف مكرر «${id}»`); return; }
          seenIds.add(id);
          const title = typeof rec.title === 'string' ? rec.title.trim() : '';
          if (!title || title.length > 200) {
            problems.push(`${label} «${id}»: عنوان فارغ أو أطول من 200 حرف`); return;
          }
          const rawLang = rec.lang == null ? '' : String(rec.lang).trim().toLowerCase();
          if (rawLang && rawLang !== 'ar' && rawLang !== 'en') {
            problems.push(`${label} «${id}»: لغة غير صالحة «${rawLang}»`); return;
          }
          const lang = rawLang || (/[\u0600-\u06FF]/.test(title) ? 'ar' : 'en');
          const category = rec.category == null ? 'gen' : String(rec.category).trim();
          if (!/^[A-Za-z0-9_-]{1,40}$/.test(category)) {
            problems.push(`${label} «${id}»: قسم غير صالح «${category}»`); return;
          }
          if (Object.keys(state.categories).length && !state.categories[category]) {
            problems.push(`${label} «${id}»: قسم غير موجود «${category}»`); return;
          }
          if (rec.mode != null && String(rec.mode) !== (pool === 'daily' ? 'daily' : 'solo')) {
            problems.push(`${label} «${id}»: mode ما يطابق مكانه بالملف`); return;
          }
          let difficulty;
          if (rec.difficulty != null && rec.difficulty !== '') {
            difficulty = Number(rec.difficulty);
            if (!Number.isFinite(difficulty) || difficulty < -10 || difficulty > 10) {
              problems.push(`${label} «${id}»: difficulty خارج -10..10`); return;
            }
          }
          let difficultyLabel;
          if (rec.difficultyLabel != null && rec.difficultyLabel !== '') {
            difficultyLabel = String(rec.difficultyLabel).trim().toLowerCase();
            if (!['easy', 'medium', 'hard'].includes(difficultyLabel)) {
              problems.push(`${label} «${id}»: difficultyLabel غير صالح`); return;
            }
          }
          let date;
          if (pool === 'daily' && rec.date) {
            date = String(rec.date).trim();
            if (!isValidDateKey(date)) { // v139 real calendar date (2026-02-30 rejected)
              problems.push(`${label} «${id}»: تاريخ غير صالح «${date}»`); return;
            }
          }
          const rawItems = jsonImportList(rec.items);
          if (!rawItems || rawItems.length !== 10) {
            problems.push(`${label} «${id}»: لازم 10 إجابات بالضبط`); return;
          }
          const items = [];
          const answerOwner = new Map(); // normalised name/alias -> item index
          let itemProblem = '';
          rawItems.forEach((it, i) => {
            if (itemProblem) return;
            if (!it || typeof it !== 'object' || Array.isArray(it)) {
              itemProblem = `${label} «${id}»: إجابة #${i + 1} غير صالحة`; return;
            }
            const name = typeof it.name === 'string' ? it.name.trim() : '';
            if (!name || name.length > 120) {
              itemProblem = `${label} «${id}»: إجابة #${i + 1} فارغة أو طويلة`; return;
            }
            const aliases = toStringArray(it.aliases);
            if (aliases.length > 20 || aliases.some((a) => a.length > 120)) {
              itemProblem = `${label} «${id}»: مرادفات إجابة #${i + 1} كثيرة أو طويلة`; return;
            }
            const fact = it.fact == null ? '' : String(it.fact).trim();
            if (fact.length > 500) {
              itemProblem = `${label} «${id}»: معلومة إجابة #${i + 1} أطول من 500 حرف`; return;
            }
            const rank = it.rank == null ? i + 1 : Number(it.rank);
            if (!Number.isInteger(rank) || rank < 1 || rank > 10) {
              itemProblem = `${label} «${id}»: rank إجابة #${i + 1} غير صالح`; return;
            }
            [name, ...aliases].forEach((token) => {
              const norm = normalizeTitle(token);
              if (!norm || itemProblem) return;
              const owner = answerOwner.get(norm);
              if (owner !== undefined && owner !== i) {
                itemProblem = `${label} «${id}»: «${token}» تصادم ويا إجابة ثانية`;
              } else {
                answerOwner.set(norm, i);
              }
            });
            if (!itemProblem) items.push({ rank, name, aliases, fact });
          });
          if (itemProblem) { problems.push(itemProblem); return; }
          if (new Set(items.map((it) => it.rank)).size !== 10) {
            problems.push(`${label} «${id}»: rank مكرر بين الإجابات`); return;
          }
          items.sort((a, b) => a.rank - b.rank);
          items.forEach((it, i) => { it.rank = i + 1; });
          const validPool = toStringArray(rec.validPool);
          if (validPool.length > 200 || validPool.some((v) => v.length > 120)) {
            problems.push(`${label} «${id}»: validPool كبير أو بيه قيمة طويلة`); return;
          }
          const clean = { id, category, lang, title, items, validPool };
          if (difficulty !== undefined) clean.difficulty = difficulty;
          if (difficultyLabel) clean.difficultyLabel = difficultyLabel;
          if (date) clean.date = date;
          records.push(clean);
        });
        return { records, problems };
      }

      function parseJsonImportFile(root) {
        if (!root || typeof root !== 'object' || Array.isArray(root)) {
          return { problems: ['الملف لازم يكون كائن JSON بيه questions و/أو daily'] };
        }
        const questions = root.questions == null ? [] : jsonImportList(root.questions);
        const daily = root.daily == null ? [] : jsonImportList(root.daily);
        if (!questions || !daily) {
          return { problems: ['questions و daily لازم يكونن قوائم (أو كائنات بمعرّفات)'] };
        }
        if (!questions.length && !daily.length) {
          return { problems: ['الملف ما بيه أي سؤال'] };
        }
        const q = validateJsonImportPool(questions, 'questions');
        const d = validateJsonImportPool(daily, 'daily');
        const problems = [...q.problems, ...d.problems];
        // v137: the same ID in both pools stops the import — one ID
        // must never live as both a solo and a Daily question.
        const dailyIds = new Set(d.records.map((r) => r.id));
        q.records.forEach((rec) => {
          if (dailyIds.has(rec.id)) problems.push(`معرّف مكرر بين الفردي واليومي: «${rec.id}»`);
        });
        // Duplicate titles inside the file (across both pools) stop it.
        const seenTitles = new Map();
        [['questions', q.records], ['daily', d.records]].forEach(([pool, recs]) => {
          recs.forEach((rec) => {
            const norm = normalizeTitle(rec.title);
            if (seenTitles.has(norm)) {
              problems.push(`عنوان مكرر داخل الملف: «${rec.title}»`);
            } else {
              seenTitles.set(norm, pool);
            }
          });
        });
        return { questions: q.records, daily: d.records, problems };
      }

      function setJsonImportStatus(msg) {
        const el = $('json-import-status');
        if (el) el.textContent = msg || '';
      }

      $('json-import-file').addEventListener('change', async (ev) => {
        const file = ev.target.files && ev.target.files[0];
        jsonImportPending = null;
        $('btn-import-json').disabled = true;
        if (!file) { setJsonImportStatus(''); return; }
        if (file.size > JSON_IMPORT_MAX_BYTES) {
          setJsonImportStatus('الملف أكبر من 5MB — ما انقرأ.');
          return;
        }
        try {
          const parsed = parseJsonImportFile(JSON.parse(await file.text()));
          if (parsed.problems.length) {
            setJsonImportStatus(`ما يصلح للاستيراد: ${parsed.problems.slice(0, 3).join('؛ ')}${parsed.problems.length > 3 ? ` (+${parsed.problems.length - 3})` : ''}`);
            return;
          }
          jsonImportPending = parsed;
          $('btn-import-json').disabled = false;
          setJsonImportStatus(`جاهز: ${parsed.questions.length} سؤال فردي + ${parsed.daily.length} تحدي يومي. الموجود مسبقاً راح ينترك.`);
        } catch (err) {
          setJsonImportStatus('تعذر قراءة الملف — تأكد إنه JSON صحيح.');
        }
      });

      // v137: plan builder reused before AND after the confirm dialog
      // (state may change while the dialog sits open). A record whose
      // ID already exists in the OTHER pool is skipped too.
      function buildJsonImportPlan(parsed) {
        const existingTitles = new Set();
        ['questions', 'daily'].forEach((pool) => {
          Object.values(state[pool] || {}).forEach((q) => existingTitles.add(normalizeTitle(q.title)));
        });
        const plan = {};
        let skipped = 0;
        ['questions', 'daily'].forEach((pool) => {
          const other = pool === 'questions' ? 'daily' : 'questions';
          plan[pool] = parsed[pool].filter((rec) => {
            const skip = Boolean(state[pool][rec.id]) || existingTitles.has(normalizeTitle(rec.title))
              || Boolean(state[other] && state[other][rec.id]);
            if (skip) skipped += 1;
            return !skip;
          });
        });
        return { plan, skipped };
      }

      let jsonImporting = false;
      $('btn-import-json').addEventListener('click', async () => {
        if (jsonImporting || !jsonImportPending) return;
        const gen = sessionGen;
        jsonImporting = true;
        const btn = $('btn-import-json');
        const fileInput = $('json-import-file');
        btn.disabled = true;
        fileInput.disabled = true;
        try {
          await refreshAll(); // fresh existing IDs/titles/categories
          if (!genOk(gen)) return;
          // Re-validate against fresh categories, then split new vs skip.
          const parsed = parseJsonImportFile({
            questions: jsonImportPending.questions,
            daily: jsonImportPending.daily,
          });
          if (parsed.problems.length) {
            setJsonImportStatus(`توقف الاستيراد، ما انكتب شي: ${parsed.problems.slice(0, 3).join('؛ ')}`);
            return;
          }
          let { plan, skipped } = buildJsonImportPlan(parsed);
          const newCount = plan.questions.length + plan.daily.length;
          if (!newCount) {
            setJsonImportStatus(`كل الأسئلة موجودة مسبقاً (${skipped} انترك) — ما انكتب شي.`);
            toast('كل أسئلة الملف موجودة مسبقاً ✓');
            return;
          }
          const ok = await window.SullamDialog.confirm(
            `راح ينضاف ${plan.questions.length} سؤال فردي و ${plan.daily.length} تحدي يومي جديد، وينترك ${skipped} موجود مسبقاً بدون استبدال. تنزل نسخة احتياطية قبل الكتابة. متأكد؟`);
          if (!ok || !genOk(gen)) return;

          // v137 re-plan after confirm: refresh + re-validate + rebuild
          // the plan against current state, intersected with what the
          // admin actually confirmed (never write more than confirmed,
          // never overwrite something added while the dialog was open).
          const confirmedIds = {
            questions: new Set(plan.questions.map((r) => r.id)),
            daily: new Set(plan.daily.map((r) => r.id)),
          };
          await refreshAll();
          if (!genOk(gen)) return;
          const reparsed = parseJsonImportFile({
            questions: jsonImportPending.questions,
            daily: jsonImportPending.daily,
          });
          if (reparsed.problems.length) {
            setJsonImportStatus(`توقف الاستيراد، ما انكتب شي: ${reparsed.problems.slice(0, 3).join('؛ ')}`);
            return;
          }
          const replanned = buildJsonImportPlan(reparsed);
          plan = {
            questions: replanned.plan.questions.filter((r) => confirmedIds.questions.has(r.id)),
            daily: replanned.plan.daily.filter((r) => confirmedIds.daily.has(r.id)),
          };
          skipped += (confirmedIds.questions.size - plan.questions.length)
            + (confirmedIds.daily.size - plan.daily.length);
          if (!plan.questions.length && !plan.daily.length) {
            setJsonImportStatus(`كل الأسئلة صارت موجودة مسبقاً (${skipped} انترك) — ما انكتب شي.`);
            return;
          }

          downloadBackup();
          const done = { questions: 0, daily: 0 };
          for (const pool of ['questions', 'daily']) {
            for (let i = 0; i < plan[pool].length; i += JSON_IMPORT_CHUNK) {
              if (!genOk(gen)) return;
              const chunk = plan[pool].slice(i, i + JSON_IMPORT_CHUNK);
              const patch = {};
              chunk.forEach((rec) => { patch[rec.id] = rec; });
              try {
                await dbRequest(pool, 'PATCH', patch);
                done[pool] += chunk.length;
                setJsonImportStatus(`دا يستورد… فردي ${done.questions}/${plan.questions.length}، يومي ${done.daily}/${plan.daily.length}`);
              } catch (err) {
                setJsonImportStatus(`فشل بنص الاستيراد: انضاف فردي ${done.questions} ويومي ${done.daily} قبل الفشل. راجع النسخة الاحتياطية، وإعادة الاستيراد آمنة لأن الموجود ينترك.`);
                toast('فشل الاستيراد بنصه — شوف الحالة يم زر الاستيراد');
                await refreshAll().catch(() => {});
                return;
              }
            }
          }
          jsonImportPending = null;
          fileInput.value = '';
          setJsonImportStatus(`تم: انضاف ${done.questions} فردي + ${done.daily} يومي، وانترك ${skipped} موجود مسبقاً.`);
          toast(`تم استيراد ${done.questions + done.daily} سؤال جديد ✓`);
          await refreshAll();
        } catch (err) {
          handleDbError(err);
        } finally {
          jsonImporting = false;
          fileInput.disabled = false;
          btn.disabled = !jsonImportPending;
        }
      });

      let importing = false;
      async function importFromLocalData(overwrite = false) {
        if (importing) return;
        const gen = sessionGen;
        importing = true;
        const importBtns = ['btn-seed-now', 'btn-import-merge', 'btn-import-overwrite']
          .map((id) => $(id)).filter(Boolean);
        importBtns.forEach((b) => { b.disabled = true; });
        try {
          await refreshAll(); // fresh state so merge checks are not stale
          const [catRes, qRes, dRes, enRes] = await Promise.all([
            fetch('./data/categories.json', { cache: 'no-store' }),
            fetch('./data/questions.json', { cache: 'no-store' }),
            fetch('./data/daily.json', { cache: 'no-store' }),
            fetch('./data/questions-en.json', { cache: 'no-store' }).catch(() => null),
          ]);
          if (!catRes.ok || !qRes.ok || !dRes.ok) {
            throw new Error('تعذر قراءة ملفات data/ (تأكد إنك فاتح الصفحة من رابط الموقع)');
          }
          const [catsArr, qsArr, dailyArr] = await Promise.all([catRes.json(), qRes.json(), dRes.json()]);
          let enWarning = '';
          if (enRes && enRes.ok) {
            try {
              const enArr = await enRes.json();
              if (Array.isArray(enArr)) qsArr.push(...enArr);
              else enWarning = 'ملف الأسئلة الإنجليزية مو قائمة — تم تجاهله.';
            } catch (e) { enWarning = 'تعذر قراءة الأسئلة الإنجليزية — تم تجاهلها.'; }
          } else {
            enWarning = 'تعذر تحميل الأسئلة الإنجليزية — تم تجاهلها.';
          }

          // Validate everything before any write: safe IDs, no duplicates
          // (including Arabic/English collisions), basic record shape.
          const problems = [];
          const validateSet = (arr, label, needTitle) => {
            if (!Array.isArray(arr)) { problems.push(`${label}: الملف مو قائمة`); return; }
            const seen = new Set();
            arr.forEach((rec, idx) => {
              if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
                problems.push(`${label} #${idx + 1}: سجل غير صالح`);
                return;
              }
              const id = rec.id;
              if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)
                  || ['__proto__', 'constructor', 'prototype'].includes(id)) {
                problems.push(`${label} #${idx + 1}: معرّف غير صالح «${String(id)}»`);
                return;
              }
              if (seen.has(id)) problems.push(`${label}: معرّف مكرر «${id}»`);
              seen.add(id);
              if (needTitle && (typeof rec.title !== 'string' || !rec.title.trim())) {
                problems.push(`${label} «${id}»: بدون عنوان`);
              }
              if (needTitle && (!rec.items || (Array.isArray(rec.items) && !rec.items.length)
                  || (typeof rec.items === 'object' && !Object.keys(rec.items).length))) {
                problems.push(`${label} «${id}»: بدون إجابات (ملف محجوب) — الاستيراد موقوف حتى ما يمسح البنك`);
              }
              if (rec.date && !isValidDateKey(String(rec.date).trim())) {
                problems.push(`${label} «${id}»: تاريخ غير صالح «${String(rec.date)}»`); // v139
              }
              if (needTitle && rec.category && !/^[A-Za-z0-9_-]{1,40}$/.test(String(rec.category).trim())) {
                problems.push(`${label} «${id}»: قسم غير صالح «${String(rec.category)}»`); // v139
              }
            });
          };
          validateSet(catsArr, 'الأقسام', false);
          validateSet(qsArr, 'الأسئلة', true);
          validateSet(dailyArr, 'اليومي', true);
          if (problems.length) {
            toast(`تم إيقاف الاستيراد، ما انكتب شي: ${problems.slice(0, 3).join('؛ ')}${problems.length > 3 ? ` (+${problems.length - 3})` : ''}`);
            return;
          }

          const catPatch = {};
          catsArr.forEach((c, idx) => {
            if (overwrite || !state.categories[c.id]) {
              catPatch[c.id] = { ...c, order: typeof c.order === 'number' ? c.order : idx + 1 };
            }
          });
          const qPatch = {};
          qsArr.forEach((q) => {
            if (overwrite || !state.questions[q.id]) qPatch[q.id] = q;
          });
          const dPatch = {};
          dailyArr.forEach((d) => {
            if (overwrite || !state.daily[d.id]) dPatch[d.id] = d;
          });

          const jobs = [];
          if (Object.keys(catPatch).length) jobs.push(['الأقسام', 'categories', catPatch]);
          if (Object.keys(qPatch).length) jobs.push(['الأسئلة', 'questions', qPatch]);
          if (Object.keys(dPatch).length) jobs.push(['اليومي', 'daily', dPatch]);

          if (!jobs.length) {
            toast('كل أسئلة data/ موجودة مسبقاً في Firebase ✓');
            return;
          }

          // Automatic backup of current DB state before writing anything.
          downloadBackup();
          if (enWarning) toast(enWarning);

          // Sequential writes with per-collection reporting: a partial
          // failure names exactly what succeeded and what did not.
          if (!genOk(gen)) return;
          const doneLabels = [];
          for (const [label, path, patch] of jobs) {
            if (!genOk(gen)) return;
            try {
              await dbRequest(path, 'PATCH', patch);
              doneLabels.push(`${label} (${Object.keys(patch).length})`);
            } catch (err) {
              toast(`فشل استيراد ${label}. اللي نجح قبلها: ${doneLabels.join('، ') || 'لا شي'}. راجع النسخة الاحتياطية اللي نزلت.`);
              await refreshAll().catch(() => {});
              return;
            }
          }
          toast(`تم الاستيراد: ${doneLabels.join('، ')} — ونزلت نسخة احتياطية قبل الاستيراد`);
          await refreshAll();
        } catch (err) {
          handleDbError(err);
        } finally {
          importing = false;
          importBtns.forEach((b) => { b.disabled = true; }); // stays disabled post-lock
        }
      }

      $('btn-seed-now').addEventListener('click', () => importFromLocalData(false));
      $('btn-import-merge').addEventListener('click', () => importFromLocalData(false));
      $('btn-import-overwrite').addEventListener('click', async () => {
        if (await window.SullamDialog.confirm('تحذير: راح يستبدل أي سؤال يحمل نفس الكود بنسخته الأصلية داخل data/. متأكد؟', { danger: true })) {
          importFromLocalData(true);
        }
      });

      $('btn-export-json').addEventListener('click', () => {
        downloadBackup();
        toast('تم تحميل النسخة الاحتياطية');
      });

      $('btn-copy-uid').addEventListener('click', () => {
        const uid = (state.session && state.session.uid) || '';
        if (!uid) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(uid).then(() => toast('تم نسخ UID')).catch(() => toast(uid));
        } else {
          toast(uid);
        }
      });

      /* -------------------------------------------------------------------
         BOOT
         ------------------------------------------------------------------- */
      const saved = loadSession();
      if (saved && (!saved.lastActivityAt || Date.now() - Number(saved.lastActivityAt) > IDLE_MS)) { // v120: no timestamp = unknown age, discard
        saveSession(null); // idle-expired while tab was closed/restored
        showLogin();
        toast('انتهت الجلسة بسبب عدم النشاط — سجّل الدخول مجدداً');
      } else if (saved) {
        state.session = saved;
        lastActivityAt = Number(saved.lastActivityAt) || Date.now();
        showDashboard();
      } else {
        showLogin();
      }
      /* ---------------- Players management ---------------- */
      function baghdadKeys() {
        const b = new Date(Date.now() + 3 * 3600 * 1000);
        const day = `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}-${String(b.getUTCDate()).padStart(2, '0')}`;
        const slot = 0; // 24h Daily window
        const [y, m, d] = day.split('-').map(Number);
        const date = new Date(Date.UTC(y, m - 1, d));
        date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7) + 3);
        const isoYear = date.getUTCFullYear();
        const jan4 = new Date(Date.UTC(isoYear, 0, 4));
        jan4.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + 3);
        const week = `${isoYear}-W${String(1 + Math.round((date - jan4) / (7 * 86400000))).padStart(2, '0')}`;
        return { day, week, windowId: `${day}-${slot}` };
      }
      // Delete a player's board rows (current periods + golden).
      // Returns labels that rules DENIED so the UI never lies.
      async function cleanupPlayerBoards(uid) {
        const k = baghdadKeys();
        const targets = [
          [`leaderboardGolden/${uid}`, 'الذهبية'],
          [`leaderboardDaily/${k.day}/${uid}`, 'اليومية'],
          [`leaderboardWeekly/${k.week}/${uid}`, 'الأسبوعية'],
          [`leaderboardChallenge/${k.windowId}/${uid}`, 'تحدي اليوم'],
        ];
        const denied = [];
        for (const [path, label] of targets) {
          try { await dbRequest(path, 'DELETE'); } catch (e) { denied.push(label); }
        }
        return denied;
      }
      // Returns 'none' | 'deleted' | 'not-owner' | 'failed' so delete
      // reporting never claims a claim was freed when it wasn't (v123).
      async function deleteUsernameClaim(pl, uid) {
        const key = pl.usernameKey || '';
        if (!key) return 'none';
        try {
          const owner = await dbRequest(`usernames/${encodeURIComponent(key)}`);
          const ownerUid = owner && typeof owner === 'object' ? (owner.uid || owner.value) : owner;
          if (ownerUid !== uid) return 'not-owner';
          await dbRequest(`usernames/${encodeURIComponent(key)}`, 'DELETE');
          return 'deleted';
        } catch (e) { return 'failed'; }
      }
      function claimFailureNote(status) {
        if (status === 'failed') return 'حجز الاسم ما انحذف';
        if (status === 'not-owner') return 'حجز الاسم مو باسم هذا اللاعب فما انمس';
        return '';
      }
      function playerSearchText(uid, pl) {
        return [pl.name, pl.username, pl.username ? '@' + pl.username : '', pl.usernameKey, pl.email, pl.provider, uid, pl.email ? '' : 'حساب ضيف guest', pl.banned ? 'محظور banned' : ''].filter(Boolean).join(' ').toLowerCase();
      }
      async function loadPlayers() {
        const gen = sessionGen;
        const box = $('list-players');
        box.innerHTML = '<p class="text-sm">جارٍ التحميل…</p>';
        try {
          const players = await dbRequest('players') || {};
          if (gen !== sessionGen || !state.session) { box.innerHTML = ''; playerEntries = []; return; }
          playerEntries = Object.entries(players && typeof players==='object' ? players : {});
          playerStatsError = false; // v139 successful reload clears the error state
          renderPlayerStats(); // v127: ban/delete reload keeps stats fresh
          renderPlayers(gen);
        } catch (e) {
          if (gen !== sessionGen || !state.session) { box.innerHTML = ''; playerEntries = []; return; }
          playerStatsError = true; // v139 stats show error, not stale numbers
          renderPlayerStats();
          box.innerHTML = '<p class="text-sm text-[var(--accent)]">تعذر تحميل اللاعبين — تحقق من قواعد قاعدة البيانات.</p>';
          handleDbError(e);
        }
      }
      function renderPlayers(gen = sessionGen) {
        const box = $('list-players');
        if (!playerEntries.length) {
          box.innerHTML = '<p class="text-sm text-[var(--ink-muted)]">لا يوجد لاعبون مسجلون بعد.</p>';
          return;
        }
        const q = (($('players-search') && $('players-search').value) || '').trim().toLowerCase();
        const matched = playerEntries.filter(([uid, rawPl]) =>
          !q || playerSearchText(uid, rawPl && typeof rawPl === 'object' ? rawPl : {}).includes(q));
        const empty = $('players-search-empty');
        if (empty) empty.classList.toggle('hidden', matched.length > 0 || !q);
        box.innerHTML = '';
        if (matched.length > RENDER_CAP) {
          const note = document.createElement('p');
          note.className = 'text-xs text-[var(--ink-muted)]';
          note.textContent = `دا أعرض أول ${RENDER_CAP} من ${matched.length} لاعب حتى ما تثقل الصفحة — ابحث بالاسم أو الإيميل حتى توصل للباقي.`;
          box.appendChild(note);
        }
        matched.slice(0, RENDER_CAP).forEach(([uid, rawPl]) => {
            const pl = rawPl && typeof rawPl==='object' ? rawPl : {};
            const st = pl.stats && typeof pl.stats==='object' ? pl.stats : {};
            const card = document.createElement('div');
            card.className = 'sketch-soft p-4';
            card.dataset.search = [pl.name, pl.username, pl.username ? '@' + pl.username : '', pl.usernameKey, pl.email, pl.provider, uid, pl.email ? '' : 'حساب ضيف guest', pl.banned ? 'محظور banned' : ''].filter(Boolean).join(' ').toLowerCase();
            card.innerHTML = `
              <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div class="min-w-0">
                  <strong>${escapeHtml(pl.name || 'لاعب')}</strong>${pl.username ? ` <span class="text-xs text-[var(--ink-muted)]" dir="ltr">@${escapeHtml(pl.username)}</span>` : ''}
                  ${pl.banned ? '<span class="text-xs font-bold text-[var(--accent)]">محظور</span>' : ''}
                  <div class="text-xs text-[var(--ink-muted)]" dir="ltr">${escapeHtml(pl.email || 'حساب ضيف')}</div>
                  <div class="text-xs">الدخول: ${escapeHtml(pl.provider || '-')} · الجولات: ${Number(st.games) || 0} · النقاط: ${Number(st.totalScore) || 0} · أفضل دقيقة ذهبية: ${Number(st.bestGolden) || 0}</div>
                </div>
              </div>
              <div class="flex flex-wrap gap-2">
                <button data-act="ban" class="sketch-btn ${pl.banned ? 'btn-blue' : 'btn-red'} px-3 py-1.5 text-xs">${pl.banned ? 'رفع الحظر' : 'حظر الحساب'}</button>
                ${pl.email && (pl.provider === 'password' || pl.provider === 'email') ? '<button data-act="reset" class="sketch-btn btn-paper px-3 py-1.5 text-xs">إرسال رابط تغيير الرمز</button>' : ''}
                ${pl.provider === 'guest-pin' ? '<button data-act="pin-reset" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تصفير PIN</button>' : ''}
                <button data-act="delete" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف بيانات اللاعب</button>
              </div>`;
            card.querySelector('[data-act="ban"]').addEventListener('click', async (ev) => {
              const btn = ev.currentTarget; if (!lockBtn(btn)) return;
              if (state.session && uid === state.session.uid) { toast('ما تقدر تحظر حسابك الأدمن نفسه'); unlockBtn(btn); return; } // v139 self guard
              if (!(await window.SullamDialog.confirm(pl.banned ? 'رفع الحظر عن هذا الحساب؟ نقاطه القديمة باللوحات ما ترجع.' : 'حظر هذا الحساب؟ راح تنحذف نقاطه من لوحات المتصدرين الحالية هم.'))) { unlockBtn(btn); return; }
              if (!genOk(gen)) { unlockBtn(btn); return; }
              try { const cur = await dbRequest(`players/${uid}/banned`); if (!genOk(gen)) { unlockBtn(btn); return; }
                // v139 bannedUids tombstone first on ban (survives
                // player deletion), removed first on unban. Best-
                // effort until v139 rules are published: a denied
                // tombstone write must not block the ban itself.
                try { await dbRequest(`bannedUids/${uid}`, cur ? 'DELETE' : 'PUT', cur ? undefined : true); } catch (eT) { console.warn('bannedUids tombstone write failed (rules not updated yet?)', eT); }
                await dbRequest(`players/${uid}/banned`, 'PUT', !cur); if (!genOk(gen)) return;
                // Ban also cleans current board rows (v123) so a banned
                // cheater does not keep ranking; denied boards are named.
                const deniedBan = cur ? [] : await cleanupPlayerBoards(uid);
                if (!genOk(gen)) return;
                toast(cur ? 'انرفع الحظر' : 'انحظر الحساب وانمسحت نقاطه من اللوحات' + (deniedBan.length ? ` — ما انحذف من: ${deniedBan.join('، ')} (قواعد الأمان بعدها ما تحدثت)` : '')); loadPlayers(); }
              catch (e) { btn.disabled = false; handleDbError(e); }
            });
            const resetBtn = card.querySelector('[data-act="reset"]');
            if (resetBtn) resetBtn.addEventListener('click', async () => { if (!lockBtn(resetBtn)) return; if (!(await window.SullamDialog.confirm('إرسال رابط تغيير الرمز لإيميل اللاعب؟'))) { unlockBtn(resetBtn); return; }
              if (!genOk(gen)) { unlockBtn(resetBtn); return; }
              try {
                const cfg = window.SullamConfig.firebase;
                const res = await fetchTimeout(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(cfg.apiKey)}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: pl.email }),
                });
                if (!res.ok) throw new Error('reset failed');
                toast('انرسل رابط تغيير الرمز لإيميل اللاعب');
              } catch (e) { toast('تعذر إرسال رابط تغيير الرمز'); } finally { resetBtn.disabled = false; }
            });
            const pinResetBtn = card.querySelector('[data-act="pin-reset"]');
            if (pinResetBtn) pinResetBtn.addEventListener('click', async () => {
              if (!lockBtn(pinResetBtn)) return;
              if (state.session && uid === state.session.uid) { toast('ما تقدر تصفّر حسابك الأدمن نفسه'); unlockBtn(pinResetBtn); return; } // v139 self guard
              if (!(await window.SullamDialog.confirm(`تصفير PIN للاعب ${pl.name || ''}؟ راح يتحرر الـ username ويقدر يسوي حساب جديد بنفس الاسم وPIN جديد، ونقاطه القديمة تنحذف.`))) { unlockBtn(pinResetBtn); return; }
              if (!genOk(gen)) { unlockBtn(pinResetBtn); return; }
              try {
                if (pl.banned) { try { await dbRequest(`bannedUids/${uid}`, 'PUT', true); } catch (eT) {} } // v139 preserve ban
                const claimPin = await deleteUsernameClaim(pl, uid); // v139 claim before player
                if (claimPin === 'failed') { toast('تعذر حذف حجز الاسم — ما انصفّر شي، حاول مرة ثانية'); return; }
                await dbRequest(`players/${uid}`, 'DELETE');
                const deniedPin = await cleanupPlayerBoards(uid);
                const pinNotes = [deniedPin.length ? `ما انحذف من: ${deniedPin.join('، ')} (قواعد الأمان بعدها ما تحدثت)` : '', claimFailureNote(claimPin)].filter(Boolean);
                toast((pinNotes.length ? 'انصفّر الـ PIN جزئياً' : 'انصفّر الـ PIN — يقدر يسوي حساب جديد بنفس الاسم') + (pinNotes.length ? ` — ${pinNotes.join('؛ ')}` : ''));
                loadPlayers();
              } catch (e) { handleDbError(e); } finally { unlockBtn(pinResetBtn); }
            });
            card.querySelector('[data-act="delete"]').addEventListener('click', async (ev) => {
              const delBtn = ev.currentTarget;
              if (!lockBtn(delBtn)) return;
              if (state.session && uid === state.session.uid) { toast('ما تقدر تحذف حسابك الأدمن نفسه'); unlockBtn(delBtn); return; } // v139 self guard
              if (!(await window.SullamDialog.confirm(`حذف بيانات ${pl.name || 'اللاعب'} من اللعبة نهائياً؟`, { danger: true }))) { unlockBtn(delBtn); return; }
              if (!genOk(gen)) { unlockBtn(delBtn); return; }
              try {
                // v139 preserve ban via tombstone, delete the username
                // claim BEFORE the player node (claim ownership check
                // needs the profile; a failed claim aborts the delete
                // instead of orphaning the name).
                if (pl.banned) { try { await dbRequest(`bannedUids/${uid}`, 'PUT', true); } catch (eT) {} }
                const claimStatus = await deleteUsernameClaim(pl, uid);
                if (claimStatus === 'failed') { toast('تعذر حذف حجز الاسم — ما انحذف اللاعب، حاول مرة ثانية'); return; }
                await dbRequest(`players/${uid}`, 'DELETE');
                const denied = await cleanupPlayerBoards(uid);
                const delNotes = [denied.length ? `ما انحذف من: ${denied.join('، ')} (قواعد الأمان بعدها ما تحدثت)` : '', claimFailureNote(claimStatus)].filter(Boolean);
                toast((delNotes.length ? 'انحذفت بيانات اللاعب جزئياً' : 'انحذفت بيانات اللاعب') + (delNotes.length ? ` — ${delNotes.join('؛ ')}` : ''));
                loadPlayers();
              } catch (e) { handleDbError(e); } finally { unlockBtn(delBtn); }
            });
            box.appendChild(card);
        });
      }
      const loadPlayersBtn = $('btn-load-players');
      if (loadPlayersBtn) loadPlayersBtn.addEventListener('click', loadPlayers);
      const playersSearch = $('players-search');
      if (playersSearch) playersSearch.addEventListener('input', () => renderPlayers());
      document.querySelectorAll('[data-tab="players"]').forEach((b) => b.addEventListener('click', loadPlayers));
    })();
