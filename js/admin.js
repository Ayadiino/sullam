(function () {
      'use strict';

      const $ = (id) => document.getElementById(id);
      const fb = (window.SullamConfig && window.SullamConfig.firebase) || {};
      const API_KEY = fb.apiKey || '';
      const DB_URL = String(fb.databaseURL || '').replace(/\/+$/, '');
      const SESSION_KEY = 'sullam_admin_session';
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

      function getBaghdadDate() {
        const b = new Date(Date.now() + 3 * 3600 * 1000);
        return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}-${String(b.getUTCDate()).padStart(2, '0')}`;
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
        };
        saveSession(sess);
        return sess;
      }

      let refreshPromise = null;
      async function getValidToken(force = false) {
        if (!state.session) throw new Error('NOT_SIGNED_IN');
        if (!force && state.session.expiresAt - Date.now() > 120000 && state.session.idToken) return state.session.idToken;
        if (refreshPromise) return refreshPromise;
        refreshPromise = (async () => {
          const body = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(state.session.refreshToken);
          const res = await fetchTimeout(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(API_KEY)}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
          const data = await safeJson(res);
          if (!res.ok || !data.id_token) {
            const code = String((data && data.error && (data.error.message || data.error)) || '');
            if (/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_GRANT/i.test(code)) { saveSession(null); showLogin(); throw new Error('انتهت الجلسة — سجّل الدخول مجدداً'); }
            throw new Error('تعذر تحديث الجلسة مؤقتاً — تحقق من النت وحاول مجدداً');
          }
          saveSession({ ...state.session, idToken: data.id_token, refreshToken: data.refresh_token || state.session.refreshToken, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000, uid: data.user_id || state.session.uid });
          return state.session.idToken;
        })().finally(() => { refreshPromise = null; });
        return refreshPromise;
      }

      /* -------------------------------------------------------------------
         FIREBASE RTDB (REST API)
         ------------------------------------------------------------------- */
      async function dbRequest(path, method = 'GET', body = undefined, retried = false) {
        const token = await getValidToken(retried);
        const opts = { method, headers: {} };
        if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
        // RTDB REST ID-token auth is ?auth= (Bearer is for OAuth2 tokens).
        const res = await fetchTimeout(`${DB_URL}/${path}.json?auth=${encodeURIComponent(token)}`, opts);
        const text = await res.text(); let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (!res.ok) {
          if ((res.status === 401 || res.status === 403) && !retried) return dbRequest(path, method, body, true);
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
        console.error(err);
        if (err && err.message === 'PERMISSION_DENIED') {
          const uid = state.session ? escapeHtml(state.session.uid) : '';
          showDbAlert(`Firebase رفض الوصول! تأكد إنك حطيت الـ UID هذا بالضبط داخل تبويب <strong>Rules</strong> وضغطت <strong>Publish</strong>:<br><code class="font-mono font-bold bg-[var(--bg-soft)] px-2 py-0.5 rounded inline-block mt-1">${uid}</code>`);
          toast('مرفوض من قواعد الأمان (تحقق من الـ UID)');
        } else {
          toast(`خطأ: ${err.message || 'تعذر الاتصال'}`);
        }
      }

      /* -------------------------------------------------------------------
         LOAD ALL DATA
         ------------------------------------------------------------------- */
      async function refreshAll() {
        clearDbAlert();
        let suggPermDenied = false;
        try {
          const [cats, qs, daily] = await Promise.all([
            dbRequest('categories', 'GET'),
            dbRequest('questions', 'GET'),
            dbRequest('daily', 'GET'),
          ]);
          state.categories = normalizeMap(cats);
          state.questions = normalizeMap(qs, true);
          state.daily = normalizeMap(daily, true);

          try {
            const sugg = await dbRequest('suggestions', 'GET');
            state.suggestions = normalizeMap(sugg);
          } catch (e) {
            state.suggestions = {};
            if (e.message === 'PERMISSION_DENIED') suggPermDenied = true;
          }

          if (suggPermDenied) {
            handleDbError({ message: 'PERMISSION_DENIED' });
          }

          const isEmpty = !Object.keys(state.categories).length &&
            !Object.keys(state.questions).length &&
            !Object.keys(state.daily).length;
          $('seed-banner').classList.add('hidden'); // disabled post-lock: data/ files are redacted

          renderDashboard();
        } catch (err) {
          handleDbError(err);
        }
      }

      /* -------------------------------------------------------------------
         UI: LOGIN vs DASHBOARD
         ------------------------------------------------------------------- */
      function showLogin() {
        $('view-login').classList.remove('hidden');
        $('view-dash').classList.add('hidden');
        $('btn-logout').classList.add('hidden');
        $('header-user-email').textContent = 'تسجيل دخول المدير';
      }

      function showDashboard() {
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

      $('login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = $('login-error');
        const btn = $('btn-login-submit');
        errEl.classList.add('hidden');
        btn.disabled = true;
        btn.textContent = 'جارٍ الدخول...';
        try {
          await signIn($('login-email').value.trim(), $('login-password').value);
          $('login-password').value = '';
          showDashboard();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
        } finally {
          btn.disabled = false;
          btn.textContent = 'تسجيل الدخول';
        }
      });

      $('btn-logout').addEventListener('click', () => {
        saveSession(null);
        state.categories = {}; state.questions = {}; state.daily = {}; state.suggestions = {};
        ['list-questions','list-daily','list-categories','list-suggestions','list-players'].forEach((id) => { const el = $(id); if (el) el.innerHTML = ''; });
        showLogin();
        toast('تم تسجيل الخروج');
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

        container.innerHTML = list.map((s) => {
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
            <input type="text" data-row="${i}" data-field="name" required placeholder="الإجابة #${i + 1} (${pts})" value="${escapeHtml(it.name || '')}" class="adm-input sm:col-span-4 text-xs font-semibold" />
            <input type="text" data-row="${i}" data-field="aliases" placeholder="مرادفات (اختياري)" value="${escapeHtml(aliasesStr)}" class="adm-input sm:col-span-3 text-xs" />
            <input type="text" data-row="${i}" data-field="fact" placeholder="تلميح / معلومة" value="${escapeHtml(it.fact || '')}" class="adm-input sm:col-span-4 text-xs" />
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

        const titleIsAr = /[\u0600-\u06FF]/.test(title);
        if ((payload.lang === 'ar') !== titleIsAr) {
          if (!(await window.SullamDialog.confirm('لغة السؤال المختارة ما تطابق عنوان السؤال. متأكد تريد تحفظه هيج؟'))) return;
        }
        if (!state.editingQuestion && state[target] && state[target][id]) {
          if (!(await window.SullamDialog.confirm(`يوجد سؤال بنفس المعرّف «${id}»: ${state[target][id].title || ''}. الحفظ راح يستبدله. متأكد؟`))) return;
        }
        const btn = $('btn-save-question');
        btn.disabled = true;
        btn.textContent = 'جارٍ الحفظ...';
        try {
          await dbRequest(`${target}/${encodeURIComponent(id)}`, 'PUT', payload);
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
              await dbRequest(`suggestions/${encodeURIComponent(sid)}`, 'PATCH', patch);
              state.suggestions[sid] = { ...state.suggestions[sid], ...patch, reviewedAt: Date.now() };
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
        const name = $('mc-name').value.trim();
        if (!name) return;
        const id = state.editingCatId || safeKey($('mc-id').value, 'cat');
        if (!state.editingCatId && state.categories[id]) {
          if (!(await window.SullamDialog.confirm(`يوجد قسم بنفس المعرّف «${id}»: ${state.categories[id].name || ''}. الحفظ راح يستبدله. متأكد؟`))) return;
        }
        const originalCat = state.editingCatId ? (state.categories[id] || {}) : {};
        const payload = {
          ...originalCat,
          id,
          name,
          color: $('mc-color').value || originalCat.color || 'var(--accent-2)',
          icon: $('mc-icon-preset').value || originalCat.icon || '',
          order: Number($('mc-order').value) || 99,
        };
        try {
          await dbRequest(`categories/${encodeURIComponent(id)}`, 'PUT', payload);
          state.categories[id] = payload;
          $('modal-cat').classList.add('hidden');
          renderDashboard();
          toast('تم حفظ القسم ✓');
        } catch (err) {
          handleDbError(err);
        }
      });

      /* -------------------------------------------------------------------
         PURGE REJECTED SUGGESTIONS
         ------------------------------------------------------------------- */
      $('btn-purge-rejected').addEventListener('click', async () => {
        const rejIds = Object.values(state.suggestions)
          .filter((s) => getSuggStatus(s) === 'rejected')
          .map((s) => s.id);
        if (!rejIds.length) return;
        if (!(await window.SullamDialog.confirm(`متأكد تريد حذف كل الاقتراحات المرفوضة (${rejIds.length}) نهائياً؟`, { danger: true }))) return;
        try {
          const patch = {};
          rejIds.forEach((id) => { patch[id] = null; });
          await dbRequest('suggestions', 'PATCH', patch);
          rejIds.forEach((id) => { delete state.suggestions[id]; });
          renderDashboard();
          toast(`تم مسح ${rejIds.length} اقتراح مرفوض`);
        } catch (err) {
          handleDbError(err);
        }
      });

      /* -------------------------------------------------------------------
         DELEGATED LIST ACTIONS (EDIT / DELETE / COPY / SUGGESTIONS)
         ------------------------------------------------------------------- */
      document.addEventListener('click', async (e) => {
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
          if (!q || !(await window.SullamDialog.confirm(`متأكد تريد حذف السؤال: "${q.title}"؟`, { danger: true }))) return;
          try {
            await dbRequest(`${target}/${encodeURIComponent(id)}`, 'DELETE');
            delete state[target][id];
            renderDashboard();
            toast('تم حذف السؤال');
          } catch (err) { handleDbError(err); }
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
          if (!c) return;
          const msg = (used + usedDaily) > 0
            ? `تنبيه: القسم "${c.name}" مرتبط بـ ${used} سؤال و ${usedDaily} سؤال يومي! حذف القسم يخلي هاي الأسئلة بدون قسم. متأكد تريد حذفه؟`
            : `متأكد تريد حذف القسم "${c.name}"؟`;
          if (!(await window.SullamDialog.confirm(msg))) return;
          try {
            await dbRequest(`categories/${encodeURIComponent(id)}`, 'DELETE');
            delete state.categories[id];
            renderDashboard();
            toast('تم حذف القسم');
          } catch (err) { handleDbError(err); }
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
          if (!state.suggestions[id]) return;
          try {
            const patch = { status: nextStatus, reviewedAt: { '.sv': 'timestamp' } };
            await dbRequest(`suggestions/${encodeURIComponent(id)}`, 'PATCH', patch);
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
          try {
            await dbRequest(`suggestions/${encodeURIComponent(id)}`, 'DELETE');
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

      let importing = false;
      async function importFromLocalData(overwrite = false) {
        if (importing) return;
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
          const doneLabels = [];
          for (const [label, path, patch] of jobs) {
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
      if (saved) {
        state.session = saved;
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
      // Delete a player's board rows (current periods + golden) and queue
      // entry. Returns labels that rules DENIED so the UI never lies.
      async function cleanupPlayerBoards(uid) {
        const k = baghdadKeys();
        const targets = [
          [`leaderboardGolden/${uid}`, 'الذهبية'],
          [`leaderboardDaily/${k.day}/${uid}`, 'اليومية'],
          [`leaderboardWeekly/${k.week}/${uid}`, 'الأسبوعية'],
          [`leaderboardChallenge/${k.windowId}/${uid}`, 'تحدي اليوم'],
          [`matchmaking/${uid}`, 'طابور المطابقة'],
        ];
        const denied = [];
        for (const [path, label] of targets) {
          try { await dbRequest(path, 'DELETE'); } catch (e) { denied.push(label); }
        }
        return denied;
      }
      async function deleteUsernameClaim(pl, uid) {
        const key = pl.usernameKey || '';
        if (!key) return;
        try { const owner = await dbRequest(`usernames/${encodeURIComponent(key)}`); const ownerUid = owner && typeof owner === 'object' ? (owner.uid || owner.value) : owner; if (ownerUid === uid) await dbRequest(`usernames/${encodeURIComponent(key)}`, 'DELETE'); } catch (e) {}
      }
      async function loadPlayers() {
        const box = $('list-players');
        box.innerHTML = '<p class="text-sm">جارٍ التحميل…</p>';
        try {
          const players = await dbRequest('players') || {};
          const entries = Object.entries(players && typeof players==='object' ? players : {});
          if (!entries.length) {
            box.innerHTML = '<p class="text-sm text-[var(--ink-muted)]">لا يوجد لاعبون مسجلون بعد.</p>';
            return;
          }
          box.innerHTML = '';
          entries.forEach(([uid, rawPl]) => {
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
              const btn = ev.currentTarget; if (!(await window.SullamDialog.confirm(pl.banned ? 'رفع الحظر عن هذا الحساب؟' : 'حظر هذا الحساب؟'))) return;
              btn.disabled = true;
              try { const cur = await dbRequest(`players/${uid}/banned`); await dbRequest(`players/${uid}/banned`, 'PUT', !cur);
                let note = '';
                if (!cur) { try { await dbRequest(`matchmaking/${uid}`, 'DELETE'); } catch (e) { note = ' — بس ما انحذف من طابور المطابقة (قواعد الأمان بعدها ما تحدثت)'; } }
                toast((cur ? 'انرفع الحظر' : 'انحظر الحساب') + note); loadPlayers(); }
              catch (e) { btn.disabled = false; handleDbError(e); }
            });
            const resetBtn = card.querySelector('[data-act="reset"]');
            if (resetBtn) resetBtn.addEventListener('click', async () => { if (!(await window.SullamDialog.confirm('إرسال رابط تغيير الرمز لإيميل اللاعب؟'))) return; resetBtn.disabled = true;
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
              if (!(await window.SullamDialog.confirm(`تصفير PIN للاعب ${pl.name || ''}؟ راح يتحرر الـ username ويقدر يسوي حساب جديد بنفس الاسم وPIN جديد، ونقاطه القديمة تنحذف.`))) return;
              try {
                await deleteUsernameClaim(pl, uid);
                await dbRequest(`players/${uid}`, 'DELETE');
                const deniedPin = await cleanupPlayerBoards(uid);
                toast('انصفّر الـ PIN — يقدر يسوي حساب جديد بنفس الاسم' + (deniedPin.length ? ` — ما انحذف من: ${deniedPin.join('، ')} (قواعد الأمان بعدها ما تحدثت)` : ''));
                loadPlayers();
              } catch (e) { handleDbError(e); }
            });
            card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
              if (!(await window.SullamDialog.confirm(`حذف بيانات ${pl.name || 'اللاعب'} من اللعبة نهائياً؟`, { danger: true }))) return;
              try {
                await dbRequest(`players/${uid}`, 'DELETE');
                const denied = await cleanupPlayerBoards(uid);
                await deleteUsernameClaim(pl, uid);
                toast('انحذفت بيانات اللاعب' + (denied.length ? ` — ما انحذف من: ${denied.join('، ')} (قواعد الأمان بعدها ما تحدثت)` : ''));
                loadPlayers();
              } catch (e) { handleDbError(e); }
            });
            box.appendChild(card);
          });
          const ps = $('players-search'); if (ps && ps.value) ps.dispatchEvent(new Event('input'));
        } catch (e) {
          box.innerHTML = '<p class="text-sm text-[var(--accent)]">تعذر تحميل اللاعبين — تحقق من قواعد قاعدة البيانات.</p>';
          handleDbError(e);
        }
      }
      const loadPlayersBtn = $('btn-load-players');
      if (loadPlayersBtn) loadPlayersBtn.addEventListener('click', loadPlayers);
      const playersSearch = $('players-search');
      if (playersSearch) playersSearch.addEventListener('input', () => {
        const q = playersSearch.value.trim().toLowerCase();
        let visible = 0;
        document.querySelectorAll('#list-players > div').forEach((card) => {
          const show = !q || (card.dataset.search || '').includes(q);
          card.classList.toggle('hidden', !show);
          if (show) visible++;
        });
        const empty = $('players-search-empty');
        if (empty) empty.classList.toggle('hidden', visible > 0 || !q);
      });
      document.querySelectorAll('[data-tab="players"]').forEach((b) => b.addEventListener('click', loadPlayers));
    })();
