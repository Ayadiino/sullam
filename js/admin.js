(function () {
      'use strict';

      const $ = (id) => document.getElementById(id);
      const fb = (window.SullamConfig && window.SullamConfig.firebase) || {};
      const API_KEY = fb.apiKey || '';
      const DB_URL = String(fb.databaseURL || '').replace(/\/+$/, '');
      const SESSION_KEY = 'sullam_admin_session';
      // SW update banner (theme-init.js) announces, then reloads
      // after 2.5s — but if the page turns busy in that window the
      // reload defers and the banner stayed forever claiming a
      // reload. Drop a banner still present after 6s; theme-init
      // recreates it on the next reload attempt.
      try {
        const watchUpdateBanner = () => {
          const b = document.getElementById('sullam-update-banner');
          if (b && !b.dataset.staleWatch) {
            b.dataset.staleWatch = '1';
            setTimeout(() => { try { b.remove(); } catch (e) {} }, 6000);
          }
        };
        if (document.body) {
          new MutationObserver(watchUpdateBanner)
            .observe(document.body, { childList: true });
          watchUpdateBanner();
        }
      } catch (e) {}
      // The config global is a local file, but a careless edit must
      // not silently send admin credentials/tokens to another host.
      const configOk = /^[A-Za-z0-9_-]{20,}$/.test(API_KEY)
        && /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)?\.(firebaseio\.com|firebasedatabase\.app)$/i.test(DB_URL);
      const IDLE_MS = 30 * 60 * 1000; // admin idle expiry (v119)
      // Busy deferral cap: an in-flight operation (or a confirm
      // dialog left open, which also holds a busy count) may defer
      // idle expiry by at most this long past the idle deadline —
      // never forever. After the cap the session expires anyway.
      const IDLE_BUSY_DEFER_MAX_MS = 10 * 60 * 1000;
      const RENDER_CAP = 100; // v123: suggestions/players render cap (search/filter narrows)
      let playerEntries = []; // cached players for capped re-render on search (v123)
      let playerStatsError = false; // v137: players load failed — stats show error, not fake zeros
      let suggestionsError = false; // suggestions load failed — stats/list show error, not fake zeros
      let suggestionsCapped = false; // only the newest page is loaded (bounded load)
      let suggestionsLimit = 500;
      let bannedUidSet = null; // Set of tombstoned uids, or null = unknown (load failed)
      // Players download bound: full cursor pagination was rejected
      // as too risky here — search, stats and orphan-ban detection
      // all assume the whole set in memory, and paging through every
      // page would still download everything. Instead cap the read
      // at the newest-key page (orderBy $key + limitToLast) and warn
      // visibly whenever the cap is hit, so truncated stats/search
      // never masquerade as complete. Orphan-ban cards are suppressed
      // while capped: a banned uid outside the loaded page is not a
      // tombstone-only orphan.
      const PLAYERS_LOAD_CAP = 2000;
      let playersCapped = false; // loaded page hit PLAYERS_LOAD_CAP (maybe truncated)
      // Direct-UID escape hatch past the cap: an exact UID pasted
      // into player search fetches that one record (kept OUT of
      // playerEntries so capped stats stay as loaded). Cleared on
      // every players reload so a deleted player never resurrects.
      let directPlayerEntry = null; // [uid, rawPl] fetched by exact UID
      let directOrphanUid = null; // exact UID with only a ban tombstone
      let playerUidLookupSeq = 0;
      const playerSearchCache = new Map(); // uid -> {raw, banned, hay, nameKey}
      // Prune cached search haystacks to the latest loaded entries:
      // deleted/rotated-out players must not accumulate (their names/
      // emails) in memory for the whole session.
      function prunePlayerSearchCache() {
        if (!playerSearchCache.size) return;
        const live = new Set(playerEntries.map(([uid]) => uid));
        for (const uid of playerSearchCache.keys()) {
          if (!live.has(uid)) playerSearchCache.delete(uid);
        }
      }
      let playersLoadFailed = false;
      let playersSeq = 0; // loadPlayers vs refreshAll sequencing for playerEntries
      let suggestionsSeq = 0;
      const renderLimits = { questions: 100, daily: 100, suggestions: 100, players: 100, categories: 100 };
      const resetSentAt = new Map(); // uid -> last password-reset send (cooldown)
      let jsonImportPending = null; // parsed {questions,daily} file awaiting import (v128)
      let jsonImportSelectSeq = 0; // v146: only the latest file-select read may set pending
      // Own-property check: ids like 'toString' are legit records and
      // 'constructor' must not pass as existing via the prototype chain.
      const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
      // SW-update reload guard: theme-init checks this flag before
      // reloading the page for a new service worker, so an import /
      // seed / pending import file / unsaved paste is never lost to
      // a reload. Operation reasons are counted (nested starts are
      // safe); state reasons are boolean (pending file, paste text).
      const adminBusyCounts = new Map();
      const adminBusyStates = new Set();
      function refreshAdminBusyFlag() {
        window.__sullamAdminBusy = adminBusyStates.size > 0
          || [...adminBusyCounts.values()].some((n) => n > 0);
      }
      let adminBusyHeartbeat = null;
      function syncAdminBusyHeartbeat() {
        const busy = [...adminBusyCounts.values()].some((n) => n > 0);
        if (busy && !adminBusyHeartbeat) {
          // A long write with no user input is activity: heartbeat
          // it so a sibling idle tab cannot expire and broadcast-
          // logout this tab mid-write, and stamp the cross-tab
          // write marker so other tabs' exports see the write.
          const beat = () => {
            try { broadcastAdminActivity(Date.now()); } catch (e) {}
            try { markCrossTabWrite(); } catch (e) {}
          };
          beat();
          adminBusyHeartbeat = setInterval(beat, 20000);
        } else if (!busy && adminBusyHeartbeat) {
          clearInterval(adminBusyHeartbeat); adminBusyHeartbeat = null;
          try { clearCrossTabWrite(); } catch (e) {}
        }
      }
      function adminBusyStart(reason) {
        adminBusyCounts.set(reason, (adminBusyCounts.get(reason) || 0) + 1);
        syncAdminBusyHeartbeat();
        refreshAdminBusyFlag();
      }
      function adminBusyEnd(reason) {
        adminBusyCounts.set(reason, Math.max(0, (adminBusyCounts.get(reason) || 0) - 1));
        syncAdminBusyHeartbeat();
        refreshAdminBusyFlag();
      }
      function adminBusySet(reason, on) {
        if (on) adminBusyStates.add(reason); else adminBusyStates.delete(reason);
        refreshAdminBusyFlag();
      }
      window.__sullamAdminBusy = false;
      // refreshAll sequencing (see refreshAll): only the latest
      // refresh may write state; export waits for the in-flight one
      // and refuses to present never-loaded/stale data as complete.
      let refreshSeq = 0;
      let refreshInFlight = null;
      let bankEverLoaded = false; // core bank loaded at least once this session
      let bankStale = true; // last completed refresh did not load everything cleanly
      let coreBankStale = true; // categories/questions/daily specifically
      let lastBankLoadedAt = 0; // when the core bank last loaded cleanly
      // Lock a whole list card (every button on it) for the duration
      // of an async action, so e.g. Delete cannot run while a status
      // change on the same suggestion is in flight (or vice versa).
      // Returns an idempotent unlock, or null if already locked.
      function lockCardButtons(btn) {
        if (!btn || btn.disabled) return null;
        const card = btn.closest ? btn.closest('.sketch-card, .sketch-soft') : null;
        if (!card) { btn.disabled = true; return () => { btn.disabled = false; }; }
        if (card.dataset.adminBusy === '1') return null;
        card.dataset.adminBusy = '1';
        const btns = [...card.querySelectorAll('button')];
        btns.forEach((b) => { b.disabled = true; });
        let done = false;
        return () => {
          if (done) return; done = true;
          delete card.dataset.adminBusy;
          btns.forEach((b) => { b.disabled = false; });
        };
      }
      // In-flight card-action registry, keyed by record identity
      // ('player:<uid>' / 'sugg:<id>'), NOT by DOM node: a re-render
      // (search typing, refresh, another action finishing) replaces
      // the card element, and a DOM-only lock died with the old
      // node — the fresh card's buttons were enabled while e.g. a
      // delete was still in flight, so Ban could then run against
      // the just-deleted player. Renders disable cards whose key is
      // registered; handlers must claim the key (beginCardAction)
      // before acting and release it in finally. The unlock also
      // re-enables any re-rendered card for the key, since the
      // render that happened mid-action disabled the NEW node while
      // the DOM lock held only the old, detached one.
      const inFlightCards = new Map(); // key -> owner token
      function beginCardAction(key, btn) {
        if (inFlightCards.has(key)) return null; // already in flight (maybe on a re-rendered card)
        const unlockCard = btn ? lockCardButtons(btn) : () => {};
        if (!unlockCard) return null;
        // Owner token: a stale action finishing after logout/
        // re-login must not release a NEW action's lock on the
        // same card (clearAdminState drops the registry, so the
        // old unlock would otherwise delete the new claim).
        const token = {};
        inFlightCards.set(key, token);
        let done = false;
        return () => {
          if (done) return; done = true;
          if (inFlightCards.get(key) !== token) return; // superseded claim: not ours to release
          inFlightCards.delete(key);
          unlockCard();
          document.querySelectorAll('[data-card-key]').forEach((card) => {
            if (card.dataset.cardKey !== key) return;
            delete card.dataset.adminBusy;
            card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
          });
        };
      }
      // v146: drop any parsed import file AND invalidate an in-flight
      // file read, so a file chosen under one login can never become
      // importable under the next. Used on logout/expiry (via
      // clearAdminState) and on login.
      function clearJsonImportPending() {
        jsonImportSelectSeq += 1;
        jsonImportPending = null;
        adminBusySet('json-import-pending', false);
        const status = $('json-import-status'); if (status) status.textContent = '';
        const btn = $('btn-import-json'); if (btn) btn.disabled = true;
        // Re-enable the picker too: an import interrupted by
        // logout left it disabled, and that import's finally
        // (stale-gen guard) rightly won't touch this session's
        // UI — without this the picker stayed dead after
        // re-login. The import button stays disabled: no
        // pending file survives clearJsonImportPending.
        const file = $('json-import-file'); if (file) { file.value = ''; file.disabled = false; }
      }
      let idleTimer = null;
      let lastActivityAt = 0;
      let idleBusyDeferredSince = 0; // when busy deferral of expiry began (0 = not deferring)
      // Verified-admin gate: authentication (or a restored stored
      // session) is NOT admin proof. verifiedAdmin is set ONLY by a
      // successful admin probe (probeIsAdmin/verifyAdminAccess) for
      // the current session generation, and is never persisted — a
      // reload must re-probe. While unverified (probe unknown, e.g.
      // network down, session retained on the login screen for a
      // retry), activity/heartbeats do NOT count and the retained
      // session hard-expires IDLE_MS after login/restore-anchor
      // (unverifiedSince), however much the login screen is used.
      let verifiedAdmin = false;
      let unverifiedSince = 0; // anchor for the retained-unverified deadline
      let ejectingNonAdmin = false; // re-entry guard for rejectNonAdminSession
      function noteProbeResult(gen0, result) {
        if (gen0 !== sessionGen || !state.session) return;
        if (result === true) { verifiedAdmin = true; unverifiedSince = 0; }
        else if (result === false && verifiedAdmin) {
          // Definitive demotion mid-session: eject NOW, here, not
          // via the caller — most probe callers (dbRequest's write
          // path, cached-probe reads) only surface PERMISSION_DENIED
          // to handleDbError and never rejected, leaving a demoted
          // account sitting in the dashboard with bank data loaded.
          // verifiedAdmin drops first and rejectNonAdminSession is
          // re-entry-guarded, so the PERMISSION_DENIED that follows
          // this probe cannot recurse into a second ejection.
          verifiedAdmin = false; unverifiedSince = 0;
          rejectNonAdminSession();
        } else if (result === null && !verifiedAdmin) {
          if (!unverifiedSince) {
            unverifiedSince = lastActivityAt
              || Number(state.session.loginAt) || Date.now();
          }
          armIdleTimer(); // retained-unverified deadline runs from the anchor
        }
      }
      let lastIdlePersistAt = 0; // throttle sessionStorage writes separately (v120)
      // consume(res), when given, runs INSIDE the timeout window:
      // the abort timer is only cleared after it settles, so body
      // reads / JSON parsing are bounded too, not just the headers.
      async function fetchTimeout(url, opts = {}, ms = 15000, consume = null) {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctl ? setTimeout(() => ctl.abort(), ms) : null;
        try {
          const res = await fetch(url, { ...opts, signal: ctl ? ctl.signal : undefined });
          return consume ? await consume(res) : res;
        }
        catch (e) {
          // Tagged so callers can tell a timeout/network failure
          // (a write may or may not have been applied server-side)
          // apart from a definitive HTTP error response.
          const err = new Error('تعذر الاتصال — تحقق من النت وحاول مجدداً');
          err.isNetworkOrTimeout = true;
          throw err;
        }
        finally { if (t) clearTimeout(t); }
      }
      // Auth endpoints: read the body INSIDE the timeout window
      // (consume callback, like dbRequest) and parse it outside.
      // Reading res.json() after fetchTimeout returned left the
      // body unbounded: a stalled body hung sign-in / token
      // refresh forever (refreshPromise never settled, so every
      // dbRequest queued behind it hung too). Parsing outside
      // also keeps an abort during the body read from being
      // swallowed as an empty-JSON success.
      async function fetchAuthJson(url, opts) {
        const res = await fetchTimeout(url, opts, 15000,
          async (r) => ({ ok: r.ok, text: await r.text() }));
        let data = {};
        try { data = res.text ? JSON.parse(res.text) : {}; } catch (e) {
          if (res.ok) {
            // Truncated/malformed JSON on HTTP 200 is not a success:
            // the action may have been applied server-side.
            const err = new Error('MALFORMED_JSON');
            if (!opts || !opts.method || opts.method !== 'GET') err.writeOutcomeUnknown = true;
            throw err;
          }
          data = {};
        }
        if (!data || typeof data !== 'object') data = {};
        return { ok: res.ok, data };
      }

      const state = {
        session: null,
        categories: Object.create(null),
        questions: Object.create(null),
        daily: Object.create(null),
        suggestions: Object.create(null),
        editingQuestion: null,     // { target, id } or null
        pendingSuggestionId: null, // suggestion being converted to a question
        pendingSuggestionStatus: null, // its status at editor open (fresh-check basis)
        editingCatId: null,
        activeTab: 'questions',
        suggFilter: 'new',         // 'new' | 'approved' | 'rejected' | 'all'
      };
      // Editor modal generations: a save completing after the modal
      // was closed/reopened must not hide or clear the NEW editor,
      // and must mark the suggestion captured at save start.
      let questionModalGen = 0;
      let catModalGen = 0;
      // Editor-retry rebase (changed-record / unknown-outcome
      // abort): snapshot is rebased to the fresh record so a
      // retry can proceed, but only after an explicit overwrite
      // confirm naming that the record changed elsewhere.
      let rebasedQuestionKey = '';
      let rebasedCatKey = '';
      function setModalCloseDisabled(modalId, disabled) {
        document.querySelectorAll(`[data-close="${modalId}"]`).forEach((b) => { b.disabled = disabled; });
      }
      // Unsaved-work guard + focus restore for both editors:
      // snapshot field values at open; Escape/X/Cancel confirm
      // before discarding a dirty editor, and closing returns
      // focus to the invoking button instead of <body>.
      const editorOpenSnapshot = new Map();
      const editorInvoker = new Map();
      function editorFieldValues(modalId) {
        const modal = $(modalId);
        if (!modal) return '';
        return [...modal.querySelectorAll('input, select, textarea')]
          .map((el) => `${el.id || el.dataset.row + ':' + el.dataset.field}=${el.value}`).join('\u0001');
      }
      function captureEditorOpen(modalId) {
        editorOpenSnapshot.set(modalId, editorFieldValues(modalId));
        const active = document.activeElement;
        if (active && active !== document.body && !$(modalId).contains(active)) {
          editorInvoker.set(modalId, active);
        } else {
          editorInvoker.delete(modalId); // no stale invoker from a previous open
        }
        clearEditorError(modalId);
      }
      // Restore focus to the invoking button AFTER the dashboard's
      // inert is removed: focusing an inert element is a no-op, and
      // the MutationObserver that syncs inert runs as a microtask —
      // after a synchronous focus() here — so sync inert
      // synchronously first. If a re-render replaced the invoker
      // (save-success renderDashboard), re-find its equivalent by
      // data-* identity, else fall back to the tab's add button.
      function restoreEditorFocus(modalId) {
        syncEditorInert();
        const invoker = editorInvoker.get(modalId);
        editorInvoker.delete(modalId);
        let target = (invoker && document.contains(invoker)) ? invoker : null;
        if (!target && invoker && invoker.dataset) {
          const d = invoker.dataset;
          const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, ''));
          const sel = d.editQ ? `[data-edit-q="${esc(d.editQ)}"]${d.target ? `[data-target="${esc(d.target)}"]` : ''}`
            : d.editCat ? `[data-edit-cat="${esc(d.editCat)}"]`
            : d.useSugg ? `[data-use-sugg="${esc(d.useSugg)}"]` : '';
          if (sel) target = document.querySelector(sel);
        }
        if (!target) {
          target = $(modalId === 'modal-cat' ? 'btn-add-cat' : 'btn-add-question');
        }
        if (target && !target.disabled) {
          try { target.focus({ preventScroll: true }); } catch (e) {}
        }
      }
      // Save-success close: clear the open snapshot (a later open
      // must not dirty-check against the saved editor, and answers
      // must not linger in the snapshot map) and restore focus.
      // Call AFTER renderDashboard so a replaced invoker is
      // re-found in the fresh list. Gen-guarded by callers.
      function finishEditorSave(modalId) {
        $(modalId).classList.add('hidden');
        editorOpenSnapshot.delete(modalId);
        restoreEditorFocus(modalId);
      }
      function editorIsDirty(modalId) {
        return editorOpenSnapshot.has(modalId)
          && editorOpenSnapshot.get(modalId) !== editorFieldValues(modalId);
      }
      async function closeEditor(modalId) {
        if (editorIsDirty(modalId)) {
          const ok = await window.SullamDialog.confirm(
            'أكو تعديلات ما انحفظت بهذا المحرر — إغلاقه راح يضيّعها. متأكد تريد تسده بدون حفظ؟',
            { danger: true });
          if (!ok) return false;
        }
        $(modalId).classList.add('hidden');
        editorOpenSnapshot.delete(modalId);
        if (modalId === 'modal-question') {
          state.pendingSuggestionId = null; state.pendingSuggestionStatus = null;
          const paste = $('paste-textarea'); if (paste) paste.value = '';
          adminBusySet('paste-pending', false);
        }
        restoreEditorFocus(modalId); // syncs inert off first, then focuses
        return true;
      }
      // Persistent inline editor error linked to the field
      // (toast alone auto-hides and names no field).
      function clearEditorError(modalId) {
        const box = $(modalId === 'modal-cat' ? 'mc-error' : 'mq-error');
        if (box) { box.textContent = ''; box.classList.add('hidden'); }
        const modal = $(modalId);
        if (modal) modal.querySelectorAll('[aria-invalid="true"]').forEach((el) => {
          el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby');
        });
      }
      function editorFieldError(modalId, field, msg) {
        const box = $(modalId === 'modal-cat' ? 'mc-error' : 'mq-error');
        if (box) { box.textContent = msg; box.classList.remove('hidden'); }
        if (field) {
          field.setAttribute('aria-invalid', 'true');
          if (box) field.setAttribute('aria-describedby', box.id);
          try { field.focus({ preventScroll: false }); } catch (e) {}
          field.addEventListener('input', () => clearEditorError(modalId), { once: true });
        }
        toast(msg);
      }
      // Editor modal inert + focus trap (rounds12-20): while an
      // editor is open the dashboard behind it is inert, and Tab
      // cycles inside the editor (heading/non-focusable active
      // element wraps instead of escaping). Dialog confirms render
      // above and trap themselves; they are not body siblings we
      // inert here because sync runs on open/close only.
      const editorInerted = [];
      function syncEditorInert() {
        editorInerted.forEach(([el, prev]) => { try { el.inert = prev; } catch (e) {} });
        editorInerted.length = 0;
        const open = ['modal-question', 'modal-cat']
          .map((id) => $(id)).find((el) => el && !el.classList.contains('hidden'));
        if (!open) return;
        [...document.body.children].forEach((el) => {
          if (el === open || el.tagName === 'SCRIPT' || el.tagName === 'STYLE'
              || el.id === 'toast' || el.classList.contains('sd-backdrop')) return;
          editorInerted.push([el, el.inert]);
          try { el.inert = true; } catch (e) {}
        });
        const first = open.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])');
        if (first && !open.contains(document.activeElement)) {
          try { first.focus({ preventScroll: true }); } catch (e) {}
        }
      }
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        if (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen()) return;
        const open = ['modal-question', 'modal-cat']
          .map((id) => $(id)).find((el) => el && !el.classList.contains('hidden'));
        if (!open) return;
        const focusables = [...open.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
          .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
        if (!focusables.length) return;
        const idx = focusables.indexOf(document.activeElement);
        if (idx === -1) {
          e.preventDefault();
          focusables[e.shiftKey ? focusables.length - 1 : 0].focus();
        } else if (e.shiftKey && idx === 0) {
          e.preventDefault(); focusables[focusables.length - 1].focus();
        } else if (!e.shiftKey && idx === focusables.length - 1) {
          e.preventDefault(); focusables[0].focus();
        }
      });
      ['modal-question', 'modal-cat'].forEach((id) => {
        const el = $(id);
        if (el) new MutationObserver(syncEditorInert)
          .observe(el, { attributes: true, attributeFilter: ['class'] });
      });
      // Disable the whole editor form during a save (payload was
      // captured at submit; edits made mid-save would be silently
      // lost when the modal closes). Originally-disabled fields
      // (editing id/type) stay disabled on unlock.
      function setEditorFormDisabled(modalId, disabled) {
        const modal = $(modalId);
        if (!modal) return;
        modal.querySelectorAll('input, select, textarea, button').forEach((el) => {
          if (disabled) {
            if (el.dataset.saveWasDisabled === undefined) {
              el.dataset.saveWasDisabled = el.disabled ? '1' : '';
            }
            el.disabled = true;
          } else if (el.dataset.saveWasDisabled !== undefined) {
            el.disabled = el.dataset.saveWasDisabled === '1';
            delete el.dataset.saveWasDisabled;
          }
        });
        modal.setAttribute('aria-busy', disabled ? 'true' : 'false');
      }

      // Strip bidi overrides/isolates, directional marks and C0/C1
      // control chars from anything user-controlled before display:
      // a player/suggestion name must not be able to visually spoof
      // another identity (e.g. reverse-rendered email) in admin lists
      // or confirm dialogs. Newlines/tabs survive only where the
      // caller renders multiline text.
      function cleanText(str, multiline = false) {
        let out = String(str ?? '')
          .replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\uFEFF]/g, '')
          // Non-joining invisibles (ZWSP, word joiner, soft hyphen,
          // bidi/format marks, variation selectors, tag chars):
          // identity-spoofing / search-evading, never meaningful.
          // ZWNJ/ZWJ stay: they are real joining characters.
          // Arabic format/Quranic marks (\u0610-\u061A, \u06D6-\u06ED,
          // \u06DD) strip too — worker normalize parity, and they are
          // invisible identity-spoofing marks in displayed names.
          .replace(/[\u00AD\u034F\u0600-\u0605\u0610-\u061A\u061C\u06D6-\u06ED\u06DD\u180E\u200B\u2060-\u2064\uFE00-\uFE0F\u{E0000}-\u{E007F}]/gu, '');
        out = multiline
          ? out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
          : out.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ');
        return out;
      }
      const hasUnsafeTextChars = (str) =>
        /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u0600-\u0605\u0610-\u061A\u061C\u06D6-\u06ED\u06DD\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}]/u.test(String(str ?? ''));

      function escapeHtml(str) {
        return cleanText(str, true)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      // Category-icon attribute allowlist, mirrored from the main
      // app's sanitizeIcon (js/app.js): rebuild from allowed tags /
      // attributes with validated values only. style/transform/fill
      // geometry tricks and any event/href/url vector are dropped by
      // construction instead of blocklisted.
      function sanitizeCategoryIcon(icon) {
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
          if (raw.slice(last, m.index).trim()) return fallback;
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

      // Player photo URLs are player-controlled AND must match the
      // CSP img-src ('self' https://*.googleusercontent.com): an
      // arbitrary https/data: URL would be blocked by CSP anyway,
      // so render it as no photo instead of a broken/tracking img.
      function safePhotoUrl(v) {
        const u = String(v || '').trim();
        if (!u || u.length > 2000 || /[\s"'<>\\\u0000-\u001F\u007F]/.test(u)) return '';
        if (/^https:\/\/[a-z0-9-]+\.googleusercontent\.com\//i.test(u)) return u;
        return '';
      }

      let toastGen = 0;
      function toast(msg) {
        const el = $('toast');
        if (!el) return;
        // Clear-then-set with a generation token: a stale rAF/timeout
        // from an earlier toast must not overwrite/hide a newer one
        // (or resurrect text after logout cleared the toast).
        const gen = ++toastGen;
        el.textContent = '';
        requestAnimationFrame(() => { if (gen === toastGen) el.textContent = cleanText(msg); });
        el.style.visibility = 'visible';
        el.style.opacity = '1';
        clearTimeout(el._t);
        const hold = Math.max(3200, Math.min(7000, String(msg).length * 70));
        el._t = setTimeout(() => {
          if (gen !== toastGen) return;
          el.style.opacity = '0'; el.style.visibility = 'hidden'; el.textContent = '';
        }, hold);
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
      // Zombie suggestion guard: a suggestion deleted elsewhere
      // (another tab/admin) must not be resurrected by a write from
      // this stale list. A fresh-read-then-PATCH still races: the
      // delete can land between the read and the PATCH, and PATCH
      // then recreates a ghost {status, reviewedAt} record. So the
      // write is conditional on the ETag of the fresh read
      // (If-Match): if the record changed or vanished in between,
      // RTDB answers 412 and nothing is written. Status writes PUT
      // the whole fresh record back (PATCH has no conditional form
      // here); without an ETag we fall back to a second fresh check
      // immediately before the PATCH/DELETE.
      async function readSuggestionFresh(id, gen) {
        const r = await dbRequest(`suggestions/${encodeURIComponent(id)}`,
          'GET', undefined, false, gen, { wantEtag: true });
        const fresh = (r.data && typeof r.data === 'object' && !Array.isArray(r.data))
          ? r.data : null;
        return { fresh, etag: r.etag || null };
      }
      // Returns { status: 'ok'|'vanished'|'changed', fresh }.
      // expectedStatus (when given) is the status the admin's list
      // showed; a different fresh status aborts without writing.
      async function writeSuggestionStatus(id, patch, expectedStatus, gen) {
        const path = `suggestions/${encodeURIComponent(id)}`;
        const first = await readSuggestionFresh(id, gen);
        if (!first.fresh) return { status: 'vanished', fresh: null };
        if (expectedStatus != null && getSuggStatus(first.fresh) !== expectedStatus) {
          return { status: 'changed', fresh: first.fresh };
        }
        try {
          if (first.etag) {
            await dbRequest(path, 'PUT', { ...first.fresh, ...patch },
              false, gen, { headers: { 'If-Match': first.etag } });
          } else {
            const second = await readSuggestionFresh(id, gen);
            if (!second.fresh) return { status: 'vanished', fresh: null };
            if (expectedStatus != null && getSuggStatus(second.fresh) !== expectedStatus) {
              return { status: 'changed', fresh: second.fresh };
            }
            await dbRequest(path, 'PATCH', patch, false, gen);
          }
        } catch (e) {
          if (e && e.message === 'ETAG_MISMATCH') {
            const now = await readSuggestionFresh(id, gen);
            return now.fresh
              ? { status: 'changed', fresh: now.fresh }
              : { status: 'vanished', fresh: null };
          }
          throw e;
        }
        return { status: 'ok', fresh: first.fresh };
      }
      async function deleteSuggestionConditional(id, expectedStatus, gen) {
        const path = `suggestions/${encodeURIComponent(id)}`;
        const first = await readSuggestionFresh(id, gen);
        if (!first.fresh) return { status: 'vanished', fresh: null };
        if (expectedStatus != null && getSuggStatus(first.fresh) !== expectedStatus) {
          return { status: 'changed', fresh: first.fresh };
        }
        try {
          if (first.etag) {
            await dbRequest(path, 'DELETE', undefined,
              false, gen, { headers: { 'If-Match': first.etag } });
          } else {
            const second = await readSuggestionFresh(id, gen);
            if (!second.fresh) return { status: 'vanished', fresh: null };
            if (expectedStatus != null && getSuggStatus(second.fresh) !== expectedStatus) {
              return { status: 'changed', fresh: second.fresh };
            }
            await dbRequest(path, 'DELETE', undefined, false, gen);
          }
        } catch (e) {
          if (e && e.message === 'ETAG_MISMATCH') {
            const now = await readSuggestionFresh(id, gen);
            return now.fresh
              ? { status: 'changed', fresh: now.fresh }
              : { status: 'vanished', fresh: null };
          }
          throw e;
        }
        return { status: 'ok', fresh: first.fresh };
      }

      function formatBaghdadTimestamp(ts) {
        // Validate: a seconds-since-epoch, negative, or year-9999
        // value is corrupt data, not a displayable date.
        const n = Number(ts);
        if (!Number.isFinite(n) || n < Date.UTC(2000, 0, 1) || n > Date.now() + 7 * 86400000) return '';
        const b = new Date(n + 3 * 3600 * 1000);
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

      // Editor list fields separate on | or ; — NOT commas, so an
      // alias like "Washington, D.C." survives an editor round-trip
      // instead of silently splitting into two aliases.
      function splitEditorList(text) {
        return String(text || '')
          .split(/[|;؛\n]+/)
          .map((x) => cleanText(x).trim())
          .filter(Boolean);
      }
      // Alias/validPool entries may not contain the editor list
      // separators (| ; ؛): the editor joins entries with ' | ' and
      // splitEditorList splits on them, so an imported entry like
      // "a;b" would silently become two entries on the next edit.
      // Reject at import and editor validation with a clear error.
      function listSeparatorProblem(entries, label) {
        const bad = (entries || []).find((v) => /[|;\u061B]/.test(String(v)));
        return bad ? `${label}: «${bad}» بيها علامة فصل (| أو ;) ما تنقبل داخل مرادف/كلمة مقبولة — افصلها لمدخلين أو احذف العلامة` : '';
      }
      // Mixed-script token guard, ported from worker/src/validation.js
      // hasMixedScriptToken: one token mixing Arabic+Latin letters
      // (الدodo) is unguessable and the worker drops such a name/alias/
      // validPool entry at bank load — reject it here in the editor,
      // import and validPool checks instead of saving a dead entry.
      // Separate tokens (محمد Ali) and symbol/digit forms (C++, H2O)
      // stay legal, exactly as in the worker.
      const ARABIC_LETTER = /\p{Script=Arabic}/u;
      const LATIN_LETTER = /\p{Script=Latin}/u;
      const ANY_LETTER = /\p{L}/u;
      function hasMixedScriptToken(str) {
        for (const token of String(str || '').split(/[^\p{L}\p{M}]+/u)) {
          if (!token) continue;
          if (ARABIC_LETTER.test(token) && LATIN_LETTER.test(token)) return true;
          // Foreign-script letters (Cyrillic/Greek/CJK/...) are
          // stripped by normalize(), so a name carrying them could
          // never be typed to match — reject like the worker does.
          for (const ch of token) {
            if (ANY_LETTER.test(ch) && !ARABIC_LETTER.test(ch)
                && !LATIN_LETTER.test(ch)) return true;
          }
        }
        return false;
      }
      // validPool entries must be guessable, unique in canonical
      // form, and must not duplicate an answer/alias (a pool entry
      // equal to an answer would shadow the real scoring path).
      // Close confusables (فلفل vs فلافل, photon vs proton) ARE
      // allowed: an exact validPool match is real-but-wrong before
      // fuzzy matching, so the pool is exactly how an admin blocks
      // a distinct word from fuzzy-scoring as an answer. Rejecting
      // them here (as this check once did) defeated that mechanism.
      function validPoolProblem(validPool, items, label) {
        const answerCanon = new Set();
        items.forEach((it) => [it.name, ...(it.aliases || [])]
          .forEach((t) => answerCanon.add(canonicalAnswer(t))));
        const seen = new Set();
        for (const v of validPool) {
          if (hasMixedScriptToken(v)) return `${label}: كلمة مقبولة «${v}» تخلط حروف عربية وإنجليزية بنفس الكلمة — ما تنخمن أبداً، افصلها لكلمتين`;
          const canon = canonicalAnswer(v);
          if (!/[\p{L}\p{N}]/u.test(canon)) return `${label}: كلمة مقبولة «${v}» ما بيها حروف أو أرقام تنخمن`;
          if (canon.length > 120) return `${label}: كلمة مقبولة «${v}» صورتها باللعبة أطول من 120 حرف — ما تنخمن أبداً`;
          if (answerCanon.has(canon)) return `${label}: كلمة مقبولة «${v}» هي نفسها إجابة/مرادف موجود`;
          if (seen.has(canon)) return `${label}: كلمة مقبولة مكررة «${v}»`;
          seen.add(canon);
        }
        return '';
      }
      // Answer-leak warning: title naming an answer, or one item's
      // fact naming ANOTHER item, gives answers away before guessing.
      // Word-sequence containment on normalized text (not substring,
      // so short names inside other words do not false-positive).
      function answerLeakWarnings(title, items) {
        // Canonical n-gram containment (rounds12-20): بركر leaks
        // البرغر (synonym), Everest leaks Mount Everest (generic
        // prefix), Beatles leaks The Beatles — plain normalized
        // containment missed all of those. canonicalAnswer is
        // defined below (function declaration, hoisted) — but it
        // is a function declaration, so calling it here is safe.
        // Plural variants (rounds12-20): cats/Cat, كتبات/كتاب-style
        // suffix plurals and short (2-char) names leak too. Compare
        // depluralised forms of BOTH sides; 2-char needles count
        // only as whole words (n-gram equality already ensures
        // that) and never when they are common stopwords.
        const LEAK_STOP = new Set(['في', 'من', 'ما', 'لا', 'هو', 'هي', 'عل', 'ان',
          'the', 'of', 'in', 'on', 'an', 'to', 'is', 'it', 'at', 'by']);
        const deplural = (w) => {
          const out = new Set([w]);
          if (/ies$/.test(w) && w.length > 4) out.add(w.slice(0, -3) + 'y');
          if (/es$/.test(w) && w.length > 3) out.add(w.slice(0, -2));
          if (/s$/.test(w) && w.length > 3 && !/ss$/.test(w)) out.add(w.slice(0, -1));
          ['ات', 'ين', 'ون', 'ان', 'ها', 'هم', 'هن'].forEach((suf) => {
            if (w.endsWith(suf) && w.length - suf.length >= 3) out.add(w.slice(0, -suf.length));
          });
          return out;
        };
        const contains = (hay, needle) => {
          const target = canonicalAnswer(needle);
          if (!target || target.length < 2 || LEAK_STOP.has(target)) return false;
          const targets = deplural(target);
          const words = normalizeGameAnswer(hay).split(' ').filter(Boolean);
          // Window sized by the needle (cap 10): a 5+-word answer
          // named verbatim must leak-match, not slip past a 4 cap.
          const needleWords = normalizeGameAnswer(needle).split(' ').filter(Boolean).length;
          const maxN = Math.min(10, Math.max(4, needleWords), words.length);
          for (let n = 1; n <= maxN; n++) {
            for (let i = 0; i + n <= words.length; i++) {
              const gram = canonicalAnswer(words.slice(i, i + n).join(' '));
              if (!gram) continue;
              for (const g of deplural(gram)) if (targets.has(g)) return true;
            }
          }
          return false;
        };
        const leaks = [];
        items.forEach((it, i) => {
          [it.name, ...(it.aliases || [])].forEach((term) => {
            if (contains(title, term)) leaks.push(`العنوان يذكر «${term}»`);
          });
          if (it.fact) items.forEach((other, j) => {
            if (j === i) return;
            [other.name, ...(other.aliases || [])].forEach((term) => {
              if (contains(it.fact, term)) leaks.push(`معلومة الإجابة #${i + 1} تذكر «${term}»`);
            });
          });
        });
        return [...new Set(leaks)].slice(0, 5);
      }

      function toSuggestionItems(s) {
        if (!s) return [];
        // Cap before mapping: a legacy/admin-written record with
        // 100k items must not freeze moderation rendering.
        if (Array.isArray(s.items)) {
          return s.items.slice(0, 50).map((x) => (typeof x === 'string' ? x : (x && x.name) || '')).map((v) => String(v).trim().slice(0, 500)).filter(Boolean);
        }
        if (s.items && typeof s.items === 'object') {
          return Object.keys(s.items).slice(0, 50)
            .sort((a, b) => Number(a) - Number(b))
            .map((k) => {
              const x = s.items[k];
              return typeof x === 'string' ? x : (x && x.name) || '';
            })
            .map((v) => String(v).trim().slice(0, 500))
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
        // Rank-sort like the game/worker loaders (stable, missing
        // rank = stored position): the editor shows row order as
        // ranks 1-10 and rewrites rank by row, so an unsorted
        // stored array would permute scoring on a plain re-save.
        const items = toArray(q.items).map((it, idx) => {
          if (typeof it === 'string') return { name: it, aliases: [], fact: '', _rankKey: idx + 1 };
          if (!it || typeof it !== 'object') return { name: '', aliases: [], fact: '', _rankKey: idx + 1 };
          return { ...it, aliases: toStringArray(it.aliases), _rankKey: Number(it.rank) || idx + 1 };
        }).sort((a, b) => a._rankKey - b._rankKey)
          .map(({ _rankKey, ...it }) => it);
        return { ...q, items, validPool: toStringArray(q.validPool) };
      }

      // Non-object records dropped by normalizeMap (legacy/manual
      // edits): counted per load so a backup can never claim
      // "complete" while silently omitting them.
      let corruptRecordsDropped = 0;
      function normalizeMap(raw, isQuestion) {
        // Null-prototype: a '__proto__' suggestion/question key must
        // be an own, visible, deletable property, not swallowed by
        // the prototype setter on a plain {}.
        const out = Object.create(null);
        if (!raw) return out;
        if (Array.isArray(raw)) {
          raw.forEach((v, i) => {
            if (v && typeof v === 'object') {
              const key = String(v.id || `item_${i + 1}`);
              const rec = isQuestion ? normalizeQuestionRecord(v) : v;
              out[key] = { ...rec, id: key };
            } else if (v != null) corruptRecordsDropped += 1;
          });
        } else if (typeof raw === 'object') {
          Object.entries(raw).forEach(([k, v]) => {
            if (v && typeof v === 'object') {
              const rec = isQuestion ? normalizeQuestionRecord(v) : v;
              out[k] = { ...rec, id: k };
            } else if (v != null) corruptRecordsDropped += 1;
          });
        }
        return out;
      }

      // v146 fresh re-check for question/category save+delete: the
      // confirm dialog (or the editor) can sit open while another
      // tab/admin changes or deletes the record. Writing/deleting
      // from the stale snapshot would clobber that change or
      // resurrect a deleted record, so after confirming we re-read
      // the record and abort unless it still matches the snapshot
      // the admin based the action on (snapshot null = the admin
      // confirmed creating a new record, so one appearing meanwhile
      // also aborts). A failed re-read throws — never write blind.
      // Canonical form ignores RTDB representation differences:
      // empty string/array/object fields are not stored by RTDB at
      // all, and arrays may come back as numeric-keyed objects.
      function canonicalRecordValue(v) {
        if (Array.isArray(v)) {
          const arr = v.map((x) => {
            const c = canonicalRecordValue(x);
            return c === undefined ? null : c;
          });
          return arr.length ? arr : undefined;
        }
        if (v && typeof v === 'object') {
          const keys = Object.keys(v);
          if (keys.length && keys.every((k) => /^(0|[1-9]\d*)$/.test(k))) {
            return canonicalRecordValue(
              keys.sort((a, b) => Number(a) - Number(b)).map((k) => v[k]));
          }
          const out = Object.create(null);
          keys.sort().forEach((k) => {
            const c = canonicalRecordValue(v[k]);
            if (c !== undefined) out[k] = c;
          });
          return Object.keys(out).length ? out : undefined;
        }
        if (v === '' || v === null || v === undefined) return undefined;
        return v;
      }
      function recordSnapshot(rec) {
        return rec ? JSON.parse(JSON.stringify(rec)) : null;
      }
      async function freshRecordCheck(path, id, snapshot, isQuestion, gen) {
        // wantEtag: the following PUT/DELETE is conditional on this
        // exact version (If-Match), closing the read->write gap the
        // snapshot compare alone left open.
        const r = await dbRequest(path, 'GET', undefined, false, gen, { wantEtag: true });
        const raw = r && r.data;
        const etag = (r && r.etag) || null;
        const fresh = (raw && typeof raw === 'object' && !Array.isArray(raw))
          ? { ...(isQuestion ? normalizeQuestionRecord(raw) : raw), id }
          : null;
        if (!snapshot) return { status: fresh ? 'appeared' : 'ok', fresh, etag };
        if (!fresh) return { status: 'vanished', fresh: null, etag };
        const same = JSON.stringify(canonicalRecordValue(fresh))
          === JSON.stringify(canonicalRecordValue(snapshot));
        return { status: same ? 'ok' : 'changed', fresh, etag };
      }
      const ifMatch = (etag) => (etag ? { headers: { 'If-Match': etag } } : null);
      // Bring local state in line with what the re-check found, so
      // the list (and a retry) work from the fresh record, not stale.
      function applyFreshRecord(map, id, check) {
        if (check.fresh) state[map][id] = check.fresh;
        else delete state[map][id];
      }

      /* -------------------------------------------------------------------
         THEME
         ------------------------------------------------------------------- */
      function syncThemeIcons() {
        const d = document.documentElement.classList.contains('dark');
        $('icon-moon').classList.toggle('hidden', d);
        $('icon-sun').classList.toggle('hidden', !d);
        $('btn-theme').setAttribute('aria-pressed', d ? 'true' : 'false');
        // Browser chrome follows the in-page toggle, not just the OS
        // media query the metas ship with (colours match theme-init).
        document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
          m.setAttribute('content', d ? '#181613' : '#FAF5EB');
        });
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
        let raw = null;
        try { raw = sessionStorage.getItem(SESSION_KEY); } catch (e) {}
        if (!raw) return null;
        try {
          const s = JSON.parse(raw);
          const now = Date.now();
          const valid = s && typeof s === 'object' && !Array.isArray(s)
            && typeof s.refreshToken === 'string' && s.refreshToken.length > 10
            && typeof s.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(s.email)
            && typeof s.uid === 'string' && s.uid.length > 0
            && (s.idToken == null || typeof s.idToken === 'string')
            && Number.isFinite(Number(s.expiresAt))
            && Number.isFinite(Number(s.lastActivityAt))
            // A future activity stamp would defeat idle expiry.
            && Number(s.lastActivityAt) <= now + 60000;
          if (valid) {
            return { ...s, expiresAt: Number(s.expiresAt),
              lastActivityAt: Math.min(Number(s.lastActivityAt), now),
              loginAt: Number.isFinite(Number(s.loginAt)) ? Number(s.loginAt) : Number(s.lastActivityAt) };
          }
        } catch (e) {}
        // Corrupt/malformed stored session: purge it instead of
        // looping forever on a broken dashboard.
        try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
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
      // Cross-tab logout: sessionStorage is per-tab (and cloned on
      // tab-duplicate), so logging out in one tab used to leave a
      // duplicated tab fully admin. Signal via BroadcastChannel +
      // a localStorage timestamp (no secret in either); receivers
      // ignore signals older than their own login.
      let adminChannel = null;
      try { adminChannel = new BroadcastChannel('sullam-admin'); } catch (e) {}
      function broadcastAdminLogout() {
        const at = Date.now();
        try { if (adminChannel) adminChannel.postMessage({ type: 'logout', at }); } catch (e) {}
        try { localStorage.setItem('sullam_admin_logout_at', String(at)); } catch (e) {}
      }
      // A restored/discarded duplicate tab never receives the live
      // logout signal; the persisted stamp is the only evidence.
      // Reject any session that predates it (same comparison as
      // onRemoteAdminLogout) before it can reopen the dashboard.
      function logoutStampKillsSession(sess) {
        if (!sess) return false;
        let at = NaN;
        try { at = Number(localStorage.getItem('sullam_admin_logout_at')); } catch (e) {}
        if (Number.isFinite(at) && at > Date.now() + 60000) {
          try { localStorage.removeItem('sullam_admin_logout_at'); } catch (e) {}
          return false;
        }
        return Number.isFinite(at) && at > 0
          && (!sess.loginAt || at >= Number(sess.loginAt));
      }
      function checkLogoutStamp() {
        if (!state.session || !logoutStampKillsSession(state.session)) return false;
        let at = NaN;
        try { at = Number(localStorage.getItem('sullam_admin_logout_at')); } catch (e) {}
        onRemoteAdminLogout(at);
        return true;
      }
      function onRemoteAdminLogout(at) {
        if (!state.session) return;
        if (Number.isFinite(at) && at > Date.now() + 60000) return;
        if (Number.isFinite(at) && state.session.loginAt && at < state.session.loginAt) return;
        sessionGen += 1;
        verifiedAdmin = false; unverifiedSince = 0;
        lastActivityAt = 0;
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        saveSession(null);
        clearAdminState();
        showLogin();
        toast('تم تسجيل الخروج من تبويب ثاني');
      }
      // Cross-tab activity heartbeat: activity in one admin tab
      // keeps the session alive in the others, so an idle tab's
      // expiry cannot broadcast-logout a tab in active use. A
      // heartbeat only extends a session that has not already
      // been idle past IDLE_MS (no reviving an expired session).
      let lastHeartbeatSentAt = 0;
      function broadcastAdminActivity(at) {
        if (at - lastHeartbeatSentAt < 30000) return;
        lastHeartbeatSentAt = at;
        try { if (adminChannel) adminChannel.postMessage({ type: 'activity', at }); } catch (e) {}
        try { localStorage.setItem('sullam_admin_activity_at', String(at)); } catch (e) {}
      }
      function onRemoteAdminActivity(at) {
        // A heartbeat never extends a retained-unverified session.
        if (!state.session || !verifiedAdmin || !Number.isFinite(at)) return;
        const now = Date.now();
        if (at > now + 60000 || at <= lastActivityAt) return;
        if (lastActivityAt && now - lastActivityAt >= IDLE_MS) return; // already expired here
        idleBusyDeferredSince = 0; // real activity in another tab ends any deferral
        lastActivityAt = Math.min(at, now);
        armIdleTimer();
      }
      if (adminChannel) {
        adminChannel.onmessage = (ev) => {
          if (!ev.data) return;
          if (ev.data.type === 'logout') onRemoteAdminLogout(Number(ev.data.at));
          else if (ev.data.type === 'activity') onRemoteAdminActivity(Number(ev.data.at));
        };
      }
      window.addEventListener('storage', (ev) => {
        if (ev.key === 'sullam_admin_logout_at' && ev.newValue) {
          onRemoteAdminLogout(Number(ev.newValue));
        } else if (ev.key === 'sullam_admin_activity_at' && ev.newValue) {
          onRemoteAdminActivity(Number(ev.newValue));
        }
      });
      function armIdleTimer() {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        if (!state.session) return;
        if (!verifiedAdmin) {
          // Retained-unverified: fixed deadline from the login/
          // restore anchor; activity never re-arms it later.
          if (!unverifiedSince) {
            unverifiedSince = lastActivityAt
              || Number(state.session.loginAt) || Date.now();
          }
          const waitU = Math.max(0, unverifiedSince + IDLE_MS - Date.now());
          idleTimer = setTimeout(expireIdleSession, waitU);
          return;
        }
        if (lastActivityAt > Date.now()) lastActivityAt = Date.now(); // future stamp never extends idle
        const wait = Math.max(0, IDLE_MS - (Date.now() - lastActivityAt));
        idleTimer = setTimeout(expireIdleSession, wait);
      }
      function expireIdleSession() {
        if (!state.session) return;
        if (checkLogoutStamp()) return;
        if (!verifiedAdmin) {
          // Retained-unverified hard deadline: no busy deferral, no
          // heartbeat honouring, no activity revival. Expiry here
          // must NOT broadcast logout — another tab may hold a
          // verified session for the same login.
          const anchor = unverifiedSince || lastActivityAt
            || Number(state.session.loginAt) || 0;
          if (anchor && Date.now() - anchor < IDLE_MS) { armIdleTimer(); return; }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          lastActivityAt = 0; lastIdlePersistAt = 0; idleBusyDeferredSince = 0;
          sessionGen += 1;
          saveSession(null);
          clearAdminState(); // also resets verifiedAdmin/unverifiedSince
          showLogin();
          toast('انتهت مهلة التحقق من صلاحية الأدمن — سجّل الدخول مجدداً');
          return;
        }
        // Focus/visibility re-checks call this before the deadline
        // too: not idle yet means no deferral clock starts.
        if (Date.now() - lastActivityAt < IDLE_MS) {
          idleBusyDeferredSince = 0;
          armIdleTimer();
          return;
        }
        // A long import/save is activity: idle expiry must not
        // kill it mid-chunks and discard the pending file/status.
        // Defer while any admin operation is in flight — but only
        // up to IDLE_BUSY_DEFER_MAX_MS past the deadline: a confirm
        // dialog left open holds a busy count too, and resetting
        // lastActivityAt here used to defer expiry (and, via the
        // busy heartbeat, sibling tabs) forever. lastActivityAt is
        // NOT refreshed; re-check in <=60s so expiry runs promptly
        // once the operation finishes, or at the cap regardless.
        if ([...adminBusyCounts.values()].some((n) => n > 0)) {
          const now = Date.now();
          if (!idleBusyDeferredSince) idleBusyDeferredSince = now;
          const deferLeft = idleBusyDeferredSince + IDLE_BUSY_DEFER_MAX_MS - now;
          if (deferLeft > 0) {
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
            idleTimer = setTimeout(expireIdleSession, Math.min(60000, deferLeft));
            return;
          }
          // Cap reached: fall through and expire despite the busy
          // count (clearAdminState cancels any open confirm).
        } else {
          idleBusyDeferredSince = 0;
        }
        // Another tab may have been active while this one's timer
        // was throttled/slept: honour a fresh heartbeat stamp.
        try {
          const hb = Number(localStorage.getItem('sullam_admin_activity_at'));
          if (Number.isFinite(hb) && hb > lastActivityAt
              && Date.now() - lastActivityAt < IDLE_MS + 60000) {
            onRemoteAdminActivity(hb);
          }
        } catch (e) {}
        if (Date.now() - lastActivityAt < IDLE_MS) { armIdleTimer(); return; }
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        lastActivityAt = 0; lastIdlePersistAt = 0; idleBusyDeferredSince = 0;
        sessionGen += 1;
        saveSession(null);
        broadcastAdminLogout();
        clearAdminState();
        showLogin();
        toast('انتهت الجلسة بسبب عدم النشاط — سجّل الدخول مجدداً');
      }
      function noteAdminActivity() {
        if (!state.session) return;
        if (checkLogoutStamp()) return;
        if (!verifiedAdmin) {
          // Login-screen activity never extends a retained-
          // unverified session; it only triggers its deadline check.
          expireIdleSession();
          return;
        }
        const now = Date.now();
        // Elapsed check BEFORE resetting (v120): setTimeout is throttled
        // in background tabs and paused in sleep, so the first click
        // after >30min idle used to revive the session by refreshing
        // lastActivityAt before expireIdleSession ever ran.
        if (lastActivityAt && now - lastActivityAt >= IDLE_MS) { expireIdleSession(); return; }
        // Persist throttle keyed on last PERSIST, not last activity
        // (v120): activity more often than 60s never persisted, so a
        // reload discarded an actively-used session as idle-expired.
        if (now - lastActivityAt < 1000) return; // throttle wheel/scroll storms
        const persist = now - lastIdlePersistAt > 60000;
        idleBusyDeferredSince = 0; // real activity ends any busy deferral
        lastActivityAt = now;
        broadcastAdminActivity(now);
        armIdleTimer();
        if (persist) {
          lastIdlePersistAt = now;
          state.session.lastActivityAt = now;
          try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(state.session)); } catch (e) {}
        }
      }
      // Wheel/scroll reading counts as activity too (30 min of
      // scrolling used to expire and wipe the editor).
      ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'].forEach((ev) =>
        document.addEventListener(ev, noteAdminActivity, { passive: true }));
      // Returning to a backgrounded/slept tab re-checks elapsed idle
      // immediately instead of waiting for a throttled timer (v120).
      document.addEventListener('visibilitychange', () => { if (!document.hidden) expireIdleSession(); });
      window.addEventListener('focus', expireIdleSession);
      // bfcache restore revives in-memory state without a reload:
      // re-check idle, and never show the dashboard without a session.
      window.addEventListener('pageshow', (ev) => {
        if (!ev.persisted) return;
        if (!state.session) { clearAdminState(); showLogin(); return; }
        expireIdleSession();
      });

      function mapAuthError(code) {
        const c = String(code || '').split(' ')[0];
        const map = {
          // One message for unknown email AND wrong password:
          // distinguishing them enumerates registered accounts.
          INVALID_LOGIN_CREDENTIALS: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          EMAIL_NOT_FOUND: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          INVALID_PASSWORD: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          USER_DISABLED: 'تم تعطيل هذا الحساب.',
          TOO_MANY_ATTEMPTS_TRY_LATER: 'محاولات كثيرة متتالية — انتظر دقائق ثم حاول مجدداً.',
          INVALID_EMAIL: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          OPERATION_NOT_ALLOWED: 'تأكد من تفعيل Email/Password في Firebase Authentication.',
        };
        return map[c] || 'تعذر تسجيل الدخول — حاول مجدداً.';
      }

      async function signIn(email, password) {
        if (!configOk) throw new Error('إعدادات Firebase غير صالحة — راجع js/config.js');
        const res = await fetchAuthJson(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(API_KEY)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        const data = res.data;
        if (!res.ok || typeof data.idToken !== 'string' || !data.idToken
            || typeof data.refreshToken !== 'string' || !data.refreshToken
            || typeof data.email !== 'string' || !data.email
            || typeof data.localId !== 'string' || !data.localId) {
          throw new Error(mapAuthError(data && data.error && data.error.message));
        }
        const sess = {
          idToken: data.idToken,
          refreshToken: data.refreshToken,
          expiresAt: Date.now() + Math.min(7200, Math.max(60, Number(data.expiresIn) || 3600)) * 1000,
          email: data.email,
          uid: data.localId,
          lastActivityAt: Date.now(),
          loginAt: Date.now(),
        };
        sessionGen += 1;
        verifiedAdmin = false; // authenticated != admin until the probe proves it
        unverifiedSince = sess.loginAt;
        lastActivityAt = sess.lastActivityAt;
        saveSession(sess);
        armIdleTimer();
        return sess;
      }

      let refreshState = null; // { gen, sess, force, promise }
      let sessionGen = 0; // bumped on login/logout: stale async work must not repaint after logout
      const genOk = (g) => g === sessionGen && Boolean(state.session);
      async function getValidToken(force = false) {
        if (!state.session) throw new Error('NOT_SIGNED_IN');
        if (!configOk) throw new Error('إعدادات Firebase غير صالحة — راجع js/config.js');
        if (!force && Number(state.session.expiresAt) - Date.now() > 120000 && state.session.idToken) return state.session.idToken;
        const gen = sessionGen; const sess0 = state.session;
        if (refreshState && refreshState.gen === gen && refreshState.sess === sess0) {
          // Same session: share the in-flight refresh (no storms) —
          // unless this caller FORCED it (401 retry) and the shared
          // one was not forced: then wait for it and refresh again,
          // never let a pre-401 refresh satisfy the retry.
          if (!force || refreshState.force) return refreshState.promise;
          const prior = refreshState.promise;
          return prior.catch(() => {}).then(() => {
            if (gen !== sessionGen || state.session !== sess0) throw new Error('NOT_SIGNED_IN');
            return getValidToken(true);
          });
        }
        // Different session (logout + re-login while the old refresh
        // was in flight): never hand the new session the old
        // promise/result. The old refresh self-rejects on its gen
        // check and only clears its own refreshState entry.
        const entry = { gen, sess: sess0, force, promise: null };
        entry.promise = (async () => {
          const body = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(sess0.refreshToken);
          const res = await fetchAuthJson(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(API_KEY)}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
          const data = res.data;
          if (!res.ok || typeof data.id_token !== 'string' || !data.id_token) {
            const code = String((data && data.error && (data.error.message || data.error)) || '');
            if (/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_GRANT/i.test(code)) {
              if (gen === sessionGen && state.session === sess0) {
                sessionGen += 1; saveSession(null); broadcastAdminLogout();
                clearAdminState(); showLogin();
              }
              throw new Error('انتهت الجلسة — سجّل الدخول مجدداً');
            }
            throw new Error('تعذر تحديث الجلسة مؤقتاً — تحقق من النت وحاول مجدداً');
          }
          // Logout (or re-login) during refresh must not resurrect the
          // old session from the late token response (v104).
          if (gen !== sessionGen || state.session !== sess0) throw new Error('NOT_SIGNED_IN');
          saveSession({ ...sess0, idToken: data.id_token,
            refreshToken: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : sess0.refreshToken,
            expiresAt: Date.now() + Math.min(7200, Math.max(60, Number(data.expires_in) || 3600)) * 1000,
            uid: typeof data.user_id === 'string' && data.user_id ? data.user_id : sess0.uid });
          return state.session.idToken;
        })().finally(() => { if (refreshState === entry) refreshState = null; });
        refreshState = entry;
        return entry.promise;
      }

      /* -------------------------------------------------------------------
         FIREBASE RTDB (REST API)
         ------------------------------------------------------------------- */
      // extra: { headers, wantEtag, query } — wantEtag returns { data, etag }
      // (RTDB conditional writes: send the ETag back as If-Match and
      // a changed/vanished record answers 412 ETAG_MISMATCH instead
      // of being overwritten/resurrected).
      async function dbRequest(path, method = 'GET', body = undefined, retried = false, gen0 = sessionGen, extra = null) {
        // An action started under a previous login must not write (or
        // retry) under the next session after logout/re-login.
        if (gen0 !== sessionGen || !state.session) throw new Error('NOT_SIGNED_IN');
        const token = await getValidToken(retried);
        if (gen0 !== sessionGen || !state.session) throw new Error('NOT_SIGNED_IN');
        const opts = { method, headers: { ...((extra && extra.headers) || {}) } };
        if (extra && extra.wantEtag) opts.headers['X-Firebase-ETag'] = 'true';
        if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
        // RTDB REST ID-token auth is ?auth= (Bearer is for OAuth2 tokens).
        // The body read runs INSIDE the timeout window via the
        // consume callback: headers arriving is not enough — a body
        // that stalls mid-stream must abort and settle this request
        // (releasing callers' in-flight/busy locks) instead of
        // hanging forever after the timer was cleared. Consume
        // returns plain fields only; domain errors (412/401/…)
        // are raised below, outside fetchTimeout's catch-all.
        let res;
        try {
          res = await fetchTimeout(
            `${DB_URL}/${path}.json?auth=${encodeURIComponent(token)}${extra && extra.query ? `&${extra.query}` : ''}`, opts, 15000,
            async (r) => ({
              ok: r.ok,
              status: r.status,
              text: await r.text(),
              etag: r.headers.get('ETag') || r.headers.get('etag') || null,
            }));
        } catch (e) {
          // The request was actually sent: on timeout/network
          // failure a WRITE may already have been applied before
          // the connection died, so its outcome is unknown —
          // callers must not report it as definitively not
          // written. (A token-refresh failure above never reaches
          // here, and an HTTP error response below is definitive:
          // neither is tagged.)
          if (e && e.isNetworkOrTimeout && method !== 'GET') e.writeOutcomeUnknown = true;
          throw e;
        }
        let data = null;
        try { data = res.text ? JSON.parse(res.text) : null; } catch (e) {
          if (res.ok) {
            // Malformed/truncated JSON on HTTP 200 must throw, never
            // masquerade as a successful read/write result.
            const err = new Error('MALFORMED_JSON');
            if (method !== 'GET') err.writeOutcomeUnknown = true;
            throw err;
          }
          data = res.text;
        }
        if (!res.ok) {
          if (res.status === 412) {
            const err = new Error('ETAG_MISMATCH'); err.status = 412; throw err;
          }
          if ((res.status === 401 || res.status === 403) && !retried) return dbRequest(path, method, body, true, gen0, extra);
          if (res.status === 401 || res.status === 403) {
            // RTDB returns the same 401 "Permission denied" for a
            // .validate failure, a node-specific .write denial, and a
            // genuinely non-admin account. On a WRITE, distinguish
            // where possible: if this account can read an admin-only
            // node, it IS the admin, so the data/rules for this node
            // rejected the write — do not misreport it as not-admin.
            if (method !== 'GET' && await probeIsAdmin(gen0, true)) { // forced: demotion must eject now, not after probe cache
              const err = new Error('VALIDATION_DENIED'); err.status = res.status; throw err;
            }
            const err = new Error('PERMISSION_DENIED'); err.status = res.status; throw err;
          }
          if (res.status === 400 && method !== 'GET') {
            const err = new Error('VALIDATION_DENIED'); err.status = res.status; throw err;
          }
          throw new Error((data && data.error) || `HTTP ${res.status}`);
        }
        if (extra && extra.wantEtag) {
          return { data, etag: res.etag };
        }
        return data;
      }

      // Admin probe for the 401 distinction above: shallow-reading
      // the PARENT of an admin-only node succeeds only for the
      // admin. A child probe was wrong: suggestions/$id is readable
      // by the verifier uid (and players/$uid by its owner), so a
      // non-admin could pass a child probe; the parent .read is
      // admin-only. shallow=true keeps the payload to key:true.
      // Cached briefly per session generation and
      // deduped in flight (board cleanup fires several denied writes
      // back to back). Returns true/false, or null when unknown
      // (network error) — unknown keeps the old PERMISSION_DENIED.
      let adminProbeCache = { gen: -1, at: 0, result: null, promise: null };
      async function probeIsAdmin(gen0, force = false) {
        if (gen0 !== sessionGen || !state.session) return null;
        if (!force && adminProbeCache.gen === gen0 && adminProbeCache.result !== null
            && Date.now() - adminProbeCache.at < 60000) {
          noteProbeResult(gen0, adminProbeCache.result);
          return adminProbeCache.result;
        }
        if (adminProbeCache.gen === gen0 && adminProbeCache.promise) return adminProbeCache.promise;
        const promise = (async () => {
          // questions is verifier-readable too — not an admin proof
          for (const node of ['suggestions', 'players']) {
            try {
              await dbRequest(node, 'GET', undefined, false, gen0,
                { query: 'shallow=true' }); // 401 auto-retries once with a forced token refresh
              return true;
            } catch (e) {
              if (e && e.message === 'PERMISSION_DENIED') continue; // try the other admin-only node
              return null;
            }
          }
          return false;
        })();
        adminProbeCache = { gen: gen0, at: Date.now(), result: null, promise };
        const result = await promise;
        if (adminProbeCache.promise === promise) {
          adminProbeCache = { gen: gen0, at: Date.now(), result, promise: null };
        }
        noteProbeResult(gen0, result); // verifiedAdmin only after a successful probe
        return result;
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
        // Already ejected (noteProbeResult's demotion path, or a
        // concurrent denied action): the follow-on PERMISSION_DENIED
        // must not alert/toast over the login screen or re-eject.
        if (err && err.message === 'PERMISSION_DENIED' && !state.session) return;
        console.error(err);
        if (err && err.message === 'MALFORMED_JSON') {
          toast('وصل رد غير مفهوم من الخادم (بيانات مقطوعة) — ما تأكدت النتيجة، حدّث البيانات وتحقق قبل ما تعيد المحاولة');
        } else if (err && err.message === 'ETAG_MISMATCH') {
          toast('تغيّر السجل من مكان ثاني أثناء العملية — ما انكتب شي فوق التغيير، حدّثنا القائمة وراجع وحاول مجدداً');
          refreshAll().catch(() => {});
        } else if (err && err.message === 'VALIDATION_DENIED') {
          // The account proved admin (probe above) but RTDB rules
          // rejected this write: .validate mismatch or rules for this
          // node not updated yet. Never tell the admin they are not
          // admin / to recheck their UID for this.
          showDbAlert('قواعد قاعدة البيانات رفضت هاي الكتابة، وحسابك أدمن فعلاً — فالمشكلة بالبيانات المرسلة (ما تطابق شروط التحقق validation) أو إن قواعد هذا المكان بعدها ما تحدثت/اننشرت. هاي الخطوة ما انحفظت.');
          toast('انرفضت الكتابة من القواعد (validation) — مو مشكلة صلاحية أدمن');
        } else if (err && err.message === 'PERMISSION_DENIED') {
          const showPermDenied = () => {
            const uid = state.session ? escapeHtml(state.session.uid) : '';
            // v123: any Firebase account can sign in here; only the admin
            // UID in the rules can read/write. Say that plainly first —
            // a player account is not an admin account — then keep the
            // UID for the owner setting up / republishing rules.
            showDbAlert(`هذا الحساب ما عنده صلاحية أدمن، فما يقدر يشوف أو يعدّل شي هنا. سجّل دخول بحساب الأدمن نفسه.<br>إذا هذا هو حساب الأدمن فعلاً، تأكد إن الـ UID هذا موجود بالضبط داخل تبويب <strong>Rules</strong> وإنك ضغطت <strong>Publish</strong>:<br><code class="font-mono font-bold bg-[var(--bg-soft)] px-2 py-0.5 rounded inline-block mt-1">${uid}</code>`);
            toast('هذا الحساب مو حساب أدمن — مرفوض من قواعد الأمان');
          };
          showPermDenied();
          if (!verifiedAdmin) return;
          // Once-verified session now denied on a path that never
          // probed (plain reads): this may be a mid-session
          // demotion, or only this node's rules. Probe fresh —
          // a false result is the demotion transition and
          // noteProbeResult ejects via rejectNonAdminSession
          // (re-entry-guarded, so the explicit reject below is a
          // no-op then, and ejection wipes this alert); a
          // still-admin account keeps the alert instead of an
          // eject/re-login loop. Unknown (network) also keeps
          // the alert: no ejection on unproven denial.
          const gen0 = sessionGen;
          probeIsAdmin(gen0, true).then((result) => {
            if (gen0 !== sessionGen || !state.session) return; // ejected/logged out meanwhile
            if (result === false) rejectNonAdminSession();
          }).catch(() => {});
        } else {
          toast(`خطأ: ${err.message || 'تعذر الاتصال'}`);
        }
      }

      // Non-admin gate: any Firebase account can authenticate, so
      // authentication alone must never render the dashboard shell.
      // Probe admin-only nodes BEFORE showDashboard; only a
      // definitive denial rejects (network-unknown keeps the
      // session for a retry but still renders no dashboard).
      async function verifyAdminAccess(gen0) {
        const result = await probeIsAdmin(gen0, true);
        if (gen0 !== sessionGen || !state.session) return false;
        noteProbeResult(gen0, result);
        return result; // true | false (definitively not admin) | null (unknown)
      }
      function rejectNonAdminSession() {
        // Re-entry/no-session guard: demotion ejection can now be
        // triggered from noteProbeResult AND handleDbError for the
        // same denial (and clearAdminState cancelling an open
        // confirm resolves its handler, which may surface the same
        // PERMISSION_DENIED) — eject exactly once, never recurse.
        if (ejectingNonAdmin || !state.session) return;
        ejectingNonAdmin = true;
        try {
          sessionGen += 1;
          verifiedAdmin = false; unverifiedSince = 0;
          lastActivityAt = 0;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          saveSession(null);
          broadcastAdminLogout();
          clearAdminState();
          showLogin();
          const errEl = $('login-error');
          if (errEl) {
            errEl.textContent = 'هذا الحساب مو حساب أدمن — سجّل دخول بحساب الأدمن نفسه.';
            errEl.classList.remove('hidden');
          }
          toast('هذا الحساب مو حساب أدمن');
        } finally { ejectingNonAdmin = false; }
      }

      /* -------------------------------------------------------------------
         LOAD ALL DATA
         ------------------------------------------------------------------- */
      // v147: returns true only when the core bank (categories/
      // questions/daily) loaded under the still-current session;
      // false on load failure or logout mid-load. Import paths
      // must abort on false instead of planning against stale
      // state. Players/suggestions failures stay non-fatal (they
      // only blank stats/lists, already surfaced above).
      // Bounded suggestions load (newest page, orderBy $key +
      // limitToLast suggestionsLimit), shared by refreshAll and
      // the load-older button — load-older must not re-download
      // the whole bank/players via refreshAll just to widen this
      // page. preserveOnError (load-older): a failed widen keeps
      // the already-loaded list instead of blanking it to an
      // error state. isCurrent lets a superseded refresh drop
      // its result. Returns {ok} | {ok:false, stale?, permDenied?}.
      async function loadSuggestionsPage(gen, opts = {}) {
        const sSeq = ++suggestionsSeq;
        const stale = () => sSeq !== suggestionsSeq || gen !== sessionGen
          || !state.session || (opts.isCurrent && !opts.isCurrent());
        try {
          const sugg = await dbRequest('suggestions', 'GET', undefined, false, gen,
            { query: `orderBy=${encodeURIComponent('"$key"')}&limitToLast=${suggestionsLimit}` });
          if (stale()) return { ok: false, stale: true };
          // Preserve entries with in-flight card actions: this GET
          // may predate their write, and wholesale replace would
          // resurrect a deleted suggestion / revert a status until
          // the next refresh. The handler owns those entries.
          const inFlightSugg = [...inFlightCards.keys()]
            .filter((k) => k.startsWith('sugg:')).map((k) => k.slice(5));
          const kept = inFlightSugg.map((id) => [id, state.suggestions[id]]);
          state.suggestions = normalizeMap(sugg);
          kept.forEach(([id, rec]) => {
            if (rec) state.suggestions[id] = rec;
            else delete state.suggestions[id];
          });
          suggestionsCapped = Object.keys(state.suggestions).length >= suggestionsLimit;
          suggestionsError = false;
          return { ok: true };
        } catch (e) {
          if (stale()) return { ok: false, stale: true };
          if (!opts.preserveOnError) {
            const keptErr = [...inFlightCards.keys()]
              .filter((k) => k.startsWith('sugg:'))
              .map((k) => [k.slice(5), state.suggestions[k.slice(5)]])
              .filter(([, rec]) => rec);
            state.suggestions = Object.create(null);
            keptErr.forEach(([id, rec]) => { state.suggestions[id] = rec; });
            suggestionsCapped = false;
            suggestionsError = true; // stats/list show an error, not fake zeros
          }
          return { ok: false, permDenied: Boolean(e && e.message === 'PERMISSION_DENIED') };
        }
      }
      async function refreshAll() {
        // Sequence guard: overlapping refreshes (double-click, import
        // + manual refresh) must not let the older, slower one land
        // last and overwrite newer state/stats with stale data. Only
        // the latest sequence may write state or render; a superseded
        // refresh returns false so import paths abort safely.
        const seq = ++refreshSeq;
        const gen = sessionGen;
        const promise = refreshAllInner(seq, gen);
        refreshInFlight = promise;
        try { return await promise; }
        finally { if (refreshInFlight === promise) refreshInFlight = null; }
      }
      async function refreshAllInner(seq, gen) {
        const superseded = () => seq !== refreshSeq;
        clearDbAlert();
        let suggPermDenied = false;
        try {
          const [cats, qs, daily] = await Promise.all([
            dbRequest('categories', 'GET'),
            dbRequest('questions', 'GET'),
            dbRequest('daily', 'GET'),
          ]);
          if (superseded() || gen !== sessionGen || !state.session) return false; // superseded / logged out mid-load: don't overwrite newer or cleared state
          bankEverLoaded = true;
          coreBankStale = false;
          lastBankLoadedAt = Date.now();
          corruptRecordsDropped = 0; // recount from this load
          state.categories = normalizeMap(cats);
          state.questions = normalizeMap(qs, true);
          state.daily = normalizeMap(daily, true);

          // v127 stats: players node is already admin-readable (Players
          // tab uses it) — no rules change. Failure only blanks stats.
          // bannedUids loads alongside so tombstone-only bans are
          // visible/countable, not invisible. playersSeq guards
          // against a loadPlayers() that started after this refresh.
          const pSeq = ++playersSeq;
          playersLoadFailed = false;
          try {
            const [players, bannedRaw] = await Promise.all([
              // Bounded download (see PLAYERS_LOAD_CAP): newest-key
              // page only, never the whole players node.
              dbRequest('players', 'GET', undefined, false, gen,
                { query: `orderBy=${encodeURIComponent('"$key"')}&limitToLast=${PLAYERS_LOAD_CAP}` }),
              dbRequest('bannedUids', 'GET', undefined, false, gen).catch(() => undefined),
            ]);
            if (superseded() || gen !== sessionGen || !state.session) return false;
            if (pSeq === playersSeq) {
              directPlayerEntry = null; directOrphanUid = null; playerUidLookupSeq += 1;
              playerEntries = Object.entries(players && typeof players === 'object' && !Array.isArray(players) ? players : {});
              playersCapped = playerEntries.length >= PLAYERS_LOAD_CAP;
              prunePlayerSearchCache();
              playerStatsError = false;
              bannedUidSet = bannedRaw === undefined ? null
                : new Set(Object.entries(bannedRaw && typeof bannedRaw === 'object' ? bannedRaw : {})
                    .filter(([, v]) => v === true).map(([k]) => k));
            }
          } catch (e) {
            if (superseded() || gen !== sessionGen || !state.session) return false;
            if (pSeq === playersSeq) {
              directPlayerEntry = null; directOrphanUid = null; playerUidLookupSeq += 1;
              playerEntries = [];
              playersCapped = false;
              bannedUidSet = null; // unknown: stale set would resurrect every banned uid as an orphan card
              prunePlayerSearchCache();
              playerStatsError = true; // v137 error state, not zero players
              // Only the current players load may mark the refresh
              // failed/stale; a superseded load's failure must not
              // blank stats a newer loadPlayers just filled.
              playersLoadFailed = true;
            }
          }

          // Bounded suggestions load via the shared page loader
          // (load-older widens the same page without refreshAll).
          const suggResult = await loadSuggestionsPage(gen,
            { isCurrent: () => !superseded() });
          if (superseded() || gen !== sessionGen || !state.session) return false;
          bankStale = playersLoadFailed || (!suggResult.ok && !suggResult.stale);
          if (!suggResult.ok && !suggResult.stale) {
            if (playersLoadFailed && !suggResult.permDenied) {
              showDbAlert('تعذر تحميل بيانات اللاعبين — إحصائيات اللاعبين المعروضة مو أرقام حقيقية. اضغط «تحديث» وحاول مجدداً.');
            }
            // suggestions-only denial is a suggestions-rules problem,
            // not proof this account is not admin — say so plainly.
            if (suggResult.permDenied) {
              suggPermDenied = true;
              showDbAlert('تعذر تحميل الاقتراحات: قواعد <strong>suggestions</strong> رفضت القراءة، مع إن باقي بيانات الأدمن انقرأت. تأكد إن قواعد suggestions منشورة وبيها UID الأدمن.');
              toast('تعذر تحميل الاقتراحات — قواعد suggestions رفضت القراءة');
            } else {
              toast('تعذر تحميل الاقتراحات — حدّث البيانات وحاول مجدداً');
            }
          } else if (playersLoadFailed) {
            showDbAlert('تعذر تحميل بيانات اللاعبين — إحصائيات اللاعبين المعروضة مو أرقام حقيقية. اضغط «تحديث» وحاول مجدداً.');
          }

          if (superseded()) return false; // a newer refresh owns alerts/toasts/render now
          if (playersLoadFailed && !suggestionsError) {
            showDbAlert('تعذر تحميل بيانات اللاعبين — إحصائيات اللاعبين المعروضة مو أرقام حقيقية. اضغط «تحديث» وحاول مجدداً.');
          }
          if (suggestionsError) {
            // Questions/daily (admin reads) already loaded above, so a
            // suggestions-only denial is a suggestions-rules problem,
            // not proof this account is not admin — say so plainly.
            if (suggPermDenied) {
              showDbAlert('تعذر تحميل الاقتراحات: قواعد <strong>suggestions</strong> رفضت القراءة، مع إن باقي بيانات الأدمن انقرأت. تأكد إن قواعد suggestions منشورة وبيها UID الأدمن.');
              toast('تعذر تحميل الاقتراحات — قواعد suggestions رفضت القراءة');
            } else {
              toast('تعذر تحميل الاقتراحات — حدّث البيانات وحاول مجدداً');
            }
          }

          if (superseded() || gen !== sessionGen || !state.session) return false; // superseded / logged out mid-load
          const isEmpty = !Object.keys(state.categories).length &&
            !Object.keys(state.questions).length &&
            !Object.keys(state.daily).length;
          // First-run pointer only: seed import from data/ stays
          // disabled post-lock (files are redacted/title-only), so
          // point at creating a category first instead.
          $('seed-banner').classList.toggle('hidden', !isEmpty);

          renderDashboard();
          return true;
        } catch (err) {
          if (superseded()) return false; // stale failure must not alert over a newer refresh
          if (gen === sessionGen && state.session) {
            bankStale = true;
            coreBankStale = true;
            if (err && err.message === 'PERMISSION_DENIED') {
              // Core admin-only reads denied: if the probe confirms
              // this is not the admin account, eject to login —
              // never leave a non-admin sitting in the dashboard.
              const isAdmin = await probeIsAdmin(gen, true).catch(() => null);
              if (gen !== sessionGen || !state.session) return false;
              if (isAdmin === false) { rejectNonAdminSession(); return false; }
            }
            handleDbError(err);
            if (bankEverLoaded && !(err && err.message === 'PERMISSION_DENIED')) {
              // Persistent stale banner: old data must not keep
              // looking current after a failed refresh.
              showDbAlert('آخر تحديث للبيانات فشل — اللي معروض هسة ممكن يكون قديم (stale). اضغط «تحديث» وحاول مجدداً قبل ما تعدّل أو تنزّل نسخة احتياطية.');
            }
          }
          return false;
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
        refreshSeq += 1; // any in-flight refresh is now superseded
        playersSeq += 1; suggestionsSeq += 1;
        verifiedAdmin = false; unverifiedSince = 0; // next login must re-probe
        playerSearchCache.clear(); // names/emails must not survive logout/expiry
        playersCapped = false;
        bannedUidSet = null; suggestionsCapped = false; suggestionsLimit = 500;
        coreBankStale = true; lastBankLoadedAt = 0;
        renderLimits.questions = 100; renderLimits.daily = 100;
        renderLimits.suggestions = 100; renderLimits.players = 100; renderLimits.categories = 100;
        // Dismiss any open confirm dialog (it can carry a player's
        // name/email) and clear toast residue: neither may survive
        // logout/expiry over the login screen.
        if (window.SullamDialog && window.SullamDialog.cancelAll) window.SullamDialog.cancelAll();
        else document.querySelectorAll('.sd-backdrop').forEach((bd) => bd.remove());
        const toastEl = $('toast');
        if (toastEl) { clearTimeout(toastEl._t); toastEl.textContent = ''; toastEl.style.opacity = '0'; toastEl.style.visibility = 'hidden'; }
        bankEverLoaded = false;
        bankStale = true;
        adminBusySet('paste-pending', false);
        state.categories = Object.create(null); state.questions = Object.create(null);
        state.daily = Object.create(null); state.suggestions = Object.create(null);
        state.editingQuestion = null; state.pendingSuggestionId = null; state.pendingSuggestionStatus = null; state.editingCatId = null; state.editingOriginalDate = '';
        state.editingSnapshot = null; state.editingCatSnapshot = null; // answers must not survive logout
        resetSentAt.clear(); inFlightCards.clear(); toastGen += 1;
        ['list-questions','list-daily','list-categories','list-suggestions','list-players'].forEach((id) => { const el = $(id); if (el) el.innerHTML = ''; });
        document.querySelectorAll('.modal, .modal-backdrop, [id^="modal-"]').forEach((el) => el.classList.add('hidden')); // v126 admin modals are .modal-backdrop
        editorOpenSnapshot.clear(); editorInvoker.clear(); // snapshots hold answers
        syncEditorInert(); // login screen must not stay inert after expiry/logout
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
        const cov = $('stat-daily-coverage'); if (cov) { cov.textContent = '0/7'; cov.style.fontSize = ''; }
        ['info-email','info-uid','header-user-email'].forEach((id) => { const el = $(id); if (el) el.textContent = ''; });
        playerEntries = [];
        directPlayerEntry = null; directOrphanUid = null; playerUidLookupSeq += 1;
        playerStatsError = false;
        suggestionsError = false;
        clearJsonImportPending(); // v146: also invalidates an in-flight file read
        const pw = $('login-password'); if (pw) pw.value = '';
        const loginEmail = $('login-email'); if (loginEmail) loginEmail.value = '';
        const alertBox = $('db-alert'); if (alertBox) alertBox.classList.add('hidden');
        const capNote = $('sugg-cap-note'); if (capNote) { capNote.textContent = ''; capNote.classList.add('hidden'); }
        const olderBtn = $('btn-sugg-older'); if (olderBtn) olderBtn.classList.add('hidden');
        const pEmpty = $('players-search-empty'); if (pEmpty) pEmpty.classList.add('hidden');
        const loginErr = $('login-error'); if (loginErr) { loginErr.textContent = ''; loginErr.classList.add('hidden'); }
      }

      function setLoginVerifying(on) {
        const status = $('login-status');
        if (status) {
          status.textContent = on ? 'جارٍ التحقق من الجلسة المحفوظة…' : '';
          status.classList.toggle('hidden', !on);
        }
        ['login-email', 'login-password', 'btn-login-submit', 'btn-forgot-password']
          .forEach((id) => { const el = $(id); if (el) el.disabled = Boolean(on); });
        const form = $('login-form');
        if (form) form.setAttribute('aria-busy', on ? 'true' : 'false');
      }
      function showLogin() {
        setLoginVerifying(false);
        $('view-login').classList.remove('hidden');
        $('view-dash').classList.add('hidden');
        $('btn-logout').classList.add('hidden');
        $('header-user-email').textContent = 'تسجيل دخول المدير';
      }

      function showDashboard() {
        // Dashboard renders only for a probe-verified admin session.
        if (!state.session || !verifiedAdmin) { showLogin(); return; }
        if (!lastActivityAt) lastActivityAt = Number(state.session && state.session.lastActivityAt) || Date.now();
        armIdleTimer();
        $('view-login').classList.add('hidden');
        $('view-dash').classList.remove('hidden');
        $('btn-logout').classList.remove('hidden');
        $('header-user-email').textContent = cleanText(state.session.email);
        $('info-project').textContent = fb.projectId || '-';
        $('info-email').textContent = cleanText(state.session.email);
        $('info-uid').textContent = cleanText(state.session.uid);
        $('today-baghdad').textContent = getBaghdadDate();
        switchTab(state.activeTab); // initial selected-tab semantics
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
          const gen = sessionGen;
          btn.textContent = 'جارٍ التحقق من صلاحية الأدمن...';
          const isAdmin = await verifyAdminAccess(gen);
          if (gen !== sessionGen || !state.session) return;
          if (isAdmin === false) { rejectNonAdminSession(); return; }
          if (isAdmin === null) {
            // Unknown (network): render no dashboard. Session is
            // kept so a reload/retry can re-verify, but nothing
            // admin-shaped is shown until access is proven, and it
            // hard-expires 30min after login however much this
            // login screen is used (verifiedAdmin stays false).
            errEl.textContent = 'تعذر التحقق من صلاحية الأدمن بسبب الاتصال — ما انفتحت اللوحة. حاول مجدداً.';
            errEl.classList.remove('hidden');
            $('login-password').value = '';
            showLogin();
            return;
          }
          clearJsonImportPending(); // v146: no import file carries over a login
          lastActivityAt = Date.now();
          $('login-password').value = '';
          showDashboard();
        } catch (err) {
          errEl.textContent = err && err.message === 'MALFORMED_JSON'
            ? 'وصل رد غير مفهوم من خدمة تسجيل الدخول — حاول مجدداً، وإذا تكرر تحقق من الاتصال.'
            : err.message;
          errEl.classList.remove('hidden');
        } finally {
          loginBusy = false;
          btn.disabled = false;
          btn.textContent = 'تسجيل الدخول';
        }
      });

      // Admin forgot-password: generic response either way (no
      // account enumeration), cooldown against mail-bombing.
      let forgotBusy = false; let forgotSentAt = 0;
      const forgotBtn = $('btn-forgot-password');
      if (forgotBtn) forgotBtn.addEventListener('click', async () => {
        if (forgotBusy) return;
        const email = $('login-email').value.trim();
        const errEl = $('login-error');
        if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { errEl.textContent = 'اكتب بريد أدمن صحيح أولاً وبعدين اضغط «نسيت كلمة المرور».'; errEl.classList.remove('hidden'); return; }
        if (Date.now() - forgotSentAt < 60000) { toast('انرسل رابط قبل شوية — انتظر دقيقة قبل ما تطلب ثاني'); return; }
        if (!(await window.SullamDialog.confirm(`إرسال رابط تغيير كلمة المرور إلى ${cleanText(email)}؟`, { danger: true }))) return;
        forgotBusy = true; forgotBtn.disabled = true;
        try {
          const res = await fetchAuthJson(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(API_KEY)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Firebase-Locale': 'ar' },
            body: JSON.stringify({ requestType: 'PASSWORD_RESET', email, continueUrl: `${location.origin}/` }),
          });
          if (!res.ok) {
            // Definitive API rejection is NOT a send: no cooldown,
            // so a typo can be corrected at once. Only
            // EMAIL_NOT_FOUND keeps the generic anti-enumeration
            // message (and cooldown) like a success.
            const code = String((res.data && res.data.error && res.data.error.message) || '');
            if (/EMAIL_NOT_FOUND|USER_NOT_FOUND/.test(code)) {
              forgotSentAt = Date.now();
              toast('إذا هذا البريد مسجل، راح يوصله رابط تغيير كلمة المرور');
            } else if (/INVALID_EMAIL/.test(code)) {
              errEl.textContent = 'البريد غير صالح — صحّحه وحاول مجدداً.'; errEl.classList.remove('hidden');
            } else if (/TOO_MANY_ATTEMPTS/.test(code)) {
              toast('طلبات كثيرة — Firebase وقّف الإرسال مؤقتاً، حاول بعد دقائق');
            } else {
              toast('تعذر إرسال رابط تغيير كلمة المرور — ما انرسل شي');
            }
            return;
          }
          forgotSentAt = Date.now();
          toast('إذا هذا البريد مسجل، راح يوصله رابط تغيير كلمة المرور');
        } catch (e) {
          // Unknown outcome (network/malformed): the mail may have
          // been sent, so the cooldown still applies.
          if (e && (e.isNetworkOrTimeout || e.writeOutcomeUnknown || e.message === 'MALFORMED_JSON')) {
            forgotSentAt = Date.now();
          }
          toast('تعذر الإرسال — تحقق من النت وحاول مجدداً (ممكن الرابط انرسل رغم انقطاع الاتصال، راجع بريدك أولاً)');
        } finally { forgotBusy = false; forgotBtn.disabled = false; }
      });

      let logoutBusy = false;
      $('btn-logout').addEventListener('click', async () => {
        if (logoutBusy) return; // double-click must not re-clear/re-toast
        // Confirm when work would be lost: an open editor, unsaved
        // paste/import, or any in-flight admin operation.
        const editorOpen = ['modal-question', 'modal-cat']
          .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
        const busy = window.__sullamAdminBusy || editorOpen || Boolean(jsonImportPending);
        if (busy) {
          logoutBusy = true;
          const ok = await window.SullamDialog.confirm(
            'أكو شغل ما انحفظ أو عملية جارية (محرر مفتوح / استيراد / حفظ) — تسجيل الخروج راح يضيّعه. متأكد تريد تسجل خروج؟',
            { danger: true });
          logoutBusy = false;
          if (!ok) return;
        }
        logoutBusy = true; $('btn-logout').disabled = true;
        sessionGen += 1;
        verifiedAdmin = false; unverifiedSince = 0;
        lastActivityAt = 0;
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        saveSession(null);
        broadcastAdminLogout();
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
          const selected = b.dataset.tab === name;
          b.classList.toggle('active', selected);
          // role=tab: aria-selected only (aria-pressed is invalid here).
          b.removeAttribute('aria-pressed');
          b.setAttribute('aria-selected', selected ? 'true' : 'false');
          b.tabIndex = selected ? 0 : -1;
        });
        ['questions', 'daily', 'categories', 'suggestions', 'players', 'visits', 'tools'].forEach((t) => {
          $(`tab-${t}`).classList.toggle('hidden', t !== name);
        });
        // Lists render lazily for the visible tab only (refresh no
        // longer rebuilds every hidden list).
        if (state.session) {
          if (name === 'questions') renderQuestionsList();
          else if (name === 'daily') renderDailyList();
          else if (name === 'categories') renderCategoriesList();
          else if (name === 'suggestions') renderSuggestionsList();
          else if (name === 'players') { renderPlayers(); if (!playerEntries.length && !playersLoadFailed) loadPlayers(); }
          else if (name === 'visits') loadVisitCounts();
        }
      }
      document.querySelectorAll('[data-tab]').forEach((b) => {
        b.addEventListener('click', () => switchTab(b.dataset.tab));
        b.addEventListener('keydown', (e) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          const tabs = [...document.querySelectorAll('[data-tab]')];
          const idx = tabs.indexOf(b);
          // RTL page: ArrowLeft moves to the next tab visually.
          const next = e.key === 'Home' ? tabs[0]
            : e.key === 'End' ? tabs[tabs.length - 1]
            : tabs[(idx + (e.key === 'ArrowLeft' ? 1 : -1) + tabs.length) % tabs.length];
          e.preventDefault();
          switchTab(next.dataset.tab);
          next.focus();
        });
      });

      /* -------------------------------------------------------------------
         VISIT SOURCES (v183): counts of ?src= tagged-link entries,
         read from the verifier with the admin ID token. The worker
         proves admin by shallow-reading an admin-only RTDB node with
         this token; non-admin gets 403. Counts are browser sessions,
         not unique people.
         ------------------------------------------------------------------- */
      let visitsSeq = 0;
      async function loadVisitCounts() {
        const status = $('visits-status');
        const wrap = $('visits-table-wrap');
        const tbody = $('visits-tbody');
        const btn = $('btn-refresh-visits');
        if (!status || !wrap || !tbody) return;
        const seq = ++visitsSeq;
        const gen = sessionGen;
        const base = String(window.SULLAM_VERIFIER_URL || '').replace(/\/+$/, '');
        wrap.classList.add('hidden');
        if (!base) { status.textContent = 'رابط الخادم غير مضبوط، ما أگدر أقرأ الأعداد.'; return; }
        status.textContent = 'جارٍ تحميل أعداد الزيارات...';
        if (btn) btn.disabled = true;
        try {
          const token = await getValidToken();
          const res = await fetch(`${base}/api/visit/counts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = await res.json().catch(() => null);
          if (seq !== visitsSeq || gen !== sessionGen || !state.session) return; // stale/logout
          if (!res.ok || !data || data.ok !== true) {
            status.textContent = res.status === 401 || res.status === 403
              ? 'الخادم رفض القراءة: تأكد إنك مسجل بحساب الأدمن، وبعدين حدّث.'
              : 'تعذر تحميل أعداد الزيارات من الخادم. جرّب التحديث بعد شوية.';
            return;
          }
          const total = (data.total && typeof data.total === 'object') ? data.total : {};
          const today = getBaghdadDate();
          const todayCounts = (data.days && typeof data.days === 'object'
            && data.days[today] && typeof data.days[today] === 'object') ? data.days[today] : {};
          const rows = Object.keys(total)
            .map((src) => ({ src, today: Number(todayCounts[src]) || 0, total: Number(total[src]) || 0 }))
            .sort((a, b) => (b.total - a.total) || (b.today - a.today) || a.src.localeCompare(b.src));
          if (!rows.length) {
            status.textContent = 'بعد ماكو زيارات مسجلة من روابط موسومة. انشر رابط مثل sullam.xyz/?src=ipc وراح تظهر هنا.';
            return;
          }
          tbody.innerHTML = rows.map((r) => `<tr class="border-b border-dashed border-[var(--border)]/30">
              <td class="py-2 px-2 font-mono font-bold" dir="ltr">${escapeHtml(r.src)}</td>
              <td class="py-2 px-2">${r.today}</td>
              <td class="py-2 px-2 font-bold">${r.total}</td>
            </tr>`).join('');
          status.textContent = `اليوم (${today} بتوقيت بغداد) والمجموع الكلي، مرتبة من الأعلى.`;
          wrap.classList.remove('hidden');
        } catch (e) {
          if (seq !== visitsSeq || gen !== sessionGen) return;
          status.textContent = 'تعذر الاتصال بالخادم لقراءة أعداد الزيارات. تأكد من الإنترنت وجرّب التحديث.';
        } finally {
          if (btn && seq === visitsSeq) btn.disabled = false;
        }
      }
      const visitsBtn = $('btn-refresh-visits');
      if (visitsBtn) visitsBtn.addEventListener('click', loadVisitCounts);

      $('btn-refresh').addEventListener('click', () => { toast('جارٍ تحديث البيانات...'); refreshAll(); }); // refreshAll loads players too — no duplicate read

      /* -------------------------------------------------------------------
         RENDERING
         ------------------------------------------------------------------- */
      function getSortedCategories() {
        return Object.values(state.categories).sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));
      }

      function populateCategorySelects() {
        const cats = getSortedCategories();
        const catOptions = cats.map((c) =>
          `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
        // Rebuilding a select must preserve its current value: an
        // async refresh/import finishing while the question editor
        // is open used to reset #mq-cat to the first category, so
        // saving then silently wrote the wrong category. A value
        // whose category no longer exists (deleted meanwhile, or
        // a flagged temp orphan from the editor/suggestion
        // conversion) is kept as a flagged temp option with its
        // original label, never silently swapped for another
        // category. Applies to both selects managed here.
        const rebuildPreserving = (sel, optionsHtml, fallbackValue) => {
          // The selected OPTION is authoritative, not just its
          // value: a flagged orphan may legitimately hold ''
          // (suggestion with no category), and keying off the
          // value alone would drop it and silently select the
          // first category.
          const prevOpt = sel.selectedIndex >= 0
            ? sel.options[sel.selectedIndex] : null;
          const prev = prevOpt ? prevOpt.value : '';
          const prevTempLabel = prevOpt && prevOpt.dataset.temp ? prevOpt.textContent : '';
          sel.innerHTML = optionsHtml;
          if (prevOpt && [...sel.options].some((o) => o.value === prev)) {
            sel.value = prev;
          } else if (prevOpt) {
            const opt = document.createElement('option');
            opt.value = prev;
            opt.textContent = prevTempLabel || `${prev} (قسم محذوف)`;
            opt.dataset.temp = '1';
            sel.appendChild(opt);
            sel.value = prev;
          } else if (fallbackValue) {
            sel.value = fallbackValue;
          }
        };
        rebuildPreserving($('filter-cat'),
          '<option value="all">كل الأقسام</option>' + catOptions, 'all');
        rebuildPreserving($('mq-cat'),
          cats.length ? catOptions : '<option value="gen">أسئلة عامة</option>', '');
      }

      function renderStats() {
        const allSuggs = Object.values(state.suggestions);
        const newCount = allSuggs.filter((s) => getSuggStatus(s) === 'new').length;
        const appCount = allSuggs.filter((s) => getSuggStatus(s) === 'approved').length;
        const rejCount = allSuggs.filter((s) => getSuggStatus(s) === 'rejected').length;

        $('stat-cats').textContent = String(Object.keys(state.categories).length);
        $('stat-qs').textContent = String(Object.keys(state.questions).length);
        $('stat-daily').textContent = String(Object.keys(state.daily).length);
        if (suggestionsError) {
          // A failed suggestions load must not read as zero suggestions.
          $('stat-sugg').textContent = '—';
          const badgeErr = $('tab-sugg-badge');
          badgeErr.textContent = '!';
          badgeErr.classList.remove('hidden');
          ['sugg-cnt-new', 'sugg-cnt-approved', 'sugg-cnt-rejected', 'sugg-cnt-all']
            .forEach((id) => { $(id).textContent = '—'; });
          $('btn-purge-rejected').classList.add('hidden');
        } else {
          // Capped load = loaded-only counts, never exact totals:
          // older unloaded suggestions may exist beyond the page.
          const capMark = suggestionsCapped ? '+' : '';
          $('stat-sugg').textContent = `${newCount}${capMark}`;
          const badge = $('tab-sugg-badge');
          badge.textContent = `${newCount}${capMark}`;
          badge.classList.toggle('hidden', newCount === 0 && !suggestionsCapped);
          $('sugg-cnt-new').textContent = `${newCount}${capMark}`;
          $('sugg-cnt-approved').textContent = `${appCount}${capMark}`;
          $('sugg-cnt-rejected').textContent = `${rejCount}${capMark}`;
          $('sugg-cnt-all').textContent = `${allSuggs.length}${capMark}`;
          $('btn-purge-rejected').classList.toggle('hidden', rejCount === 0);
        }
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
        playerEntries.forEach(([uid, rawPl]) => {
          const pl = rawPl && typeof rawPl === 'object' ? rawPl : {};
          const st = pl.stats && typeof pl.stats === 'object' ? pl.stats : {};
          if (isGuestPlayer(pl)) guests += 1;
          if (pl.banned || (bannedUidSet && bannedUidSet.has(uid))) banned += 1;
          games += statNum(st.games);
          score += statNum(st.totalScore);
          const bg = statNum(st.bestGolden);
          if (bg > bestGolden) { bestGolden = bg; bestName = String(pl.name || pl.username || ''); }
        });
        const total = playerEntries.length;
        // Tombstone-only bans (player node gone) still count.
        if (bannedUidSet) {
          const listed = new Set(playerEntries.map(([uid]) => uid));
          banned += [...bannedUidSet].filter((uid) => !listed.has(uid)).length;
        }
        $('stat-players').textContent = fmt(total) + (playersCapped ? '+' : '');
        $('stat-players-sub').textContent = (total ? `${fmt(guests)} ضيف · ${fmt(total - guests)} مسجل` : 'لا يوجد لاعبون بعد')
          + (playersCapped ? ` · ⚠ انحمّل آخر ${fmt(PLAYERS_LOAD_CAP)} لاعب بس — أرقام اللاعبين جزئية` : '');
        $('stat-guests').textContent = fmt(guests);
        $('stat-registered').textContent = fmt(total - guests);
        // bannedUids load failed: tombstone-only bans are unknown,
        // so the count is a floor, not an exact total.
        $('stat-banned').textContent = bannedUidSet === null ? `${fmt(banned)}+؟` : fmt(banned);
        $('stat-games').textContent = fmt(games);
        $('stat-score').textContent = fmt(score);
        $('stat-best-golden').textContent = fmt(Math.min(600, bestGolden)); // display cap: a cheated/inflated value never shows above 600
        $('stat-best-golden-name').textContent = bestGolden && bestName ? cleanText(bestName) : '';
        }

        const allQs = [...Object.values(state.questions), ...Object.values(state.daily)];
        $('stat-qs-ar').textContent = fmt(allQs.filter((q) => questionLang(q) === 'ar').length);
        $('stat-qs-en').textContent = fmt(allQs.filter((q) => questionLang(q) === 'en').length);

        // Daily coverage PER LANGUAGE: distinct dated questions in
        // the next 7 Baghdad days (today included) + undated rotation
        // pool, counted separately for Arabic and English so one
        // language's schedule never masks the other's gaps.
        const today = getBaghdadDate();
        const dated = { ar: new Set(), en: new Set() };
        const rotation = { ar: 0, en: 0 };
        let invalidDates = 0;
        Object.values(state.daily).forEach((q) => {
          const lang = questionLang(q);
          if (!q.date) { rotation[lang] += 1; return; }
          if (!isValidDateKey(q.date)) { invalidDates += 1; return; }
          const diff = Math.round((Date.parse(q.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
          if (diff >= 0 && diff < 7) dated[lang].add(q.date);
        });
        const covEl = $('stat-daily-coverage');
        covEl.style.fontSize = '1.35rem'; // two per-language counts in one stat card
        covEl.textContent = `عربي ${dated.ar.size}/7 · EN ${dated.en.size}/7`;
        const missing = [];
        if (dated.ar.size < 7 && !rotation.ar) missing.push('عربي');
        if (dated.en.size < 7 && !rotation.en) missing.push('English');
        $('stat-daily-coverage-sub').textContent =
          `أيام مجدولة من اليوم لأسبوع · دوران تلقائي: عربي ${rotation.ar} · English ${rotation.en}` +
          (missing.length ? ` · أكو أيام بدون سؤال ${missing.join(' و')}!` : '')
          + (invalidDates ? ` · ⚠ ${invalidDates} سؤال بتاريخ مستحيل ما ينجدول` : '');
      }

      // Search normalisation: Arabic variants (ة/ه, ي/ى, diacritics,
      // tatweel, Arabic-Indic digits), Latin accents and bidi/control
      // chars all fold, and multi-token queries match in any order
      // (name + email reversed still finds the player).
      function normalizeSearchText(v) {
        return cleanText(String(v ?? '').slice(0, 4000))
          // Search folds ALL invisibles incl. joiners, so a name
          // typed without its ZWNJ still matches (and vice versa).
          .replace(/[\u200B-\u200D\u2060]/g, '')
          .normalize('NFKC').normalize('NFD')
          .replace(/[\u0300-\u036F]/g, '').normalize('NFC').toLowerCase()
          .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
          .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
          .replace(/ی/g, 'ي').replace(/ک/g, 'ك')
          .replace(/[ً-ٰٟـ]/g, '')
          .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
          .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
          .replace(/\s+/g, ' ').trim();
      }
      // Precompute once per render: query tokens + each record's
      // normalized haystack/sort key (decorate-sort-undecorate),
      // instead of renormalizing query+haystack per record and
      // re-normalizing names inside every sort comparison.
      const searchTokens = (query) => {
        const raw = String(query || '');
        const tokens = normalizeSearchText(raw.slice(0, 200)).split(' ').filter(Boolean).slice(0, 20);
        // A non-empty query that normalizes to nothing (only
        // diacritics/tatweel/invisibles) matches NOTHING, not all.
        if (raw.trim() && !tokens.length) return ['\u0000nomatch'];
        return tokens;
      };
      const tokensMatch = (hayNormalized, tokens) =>
        tokens.every((tok) => hayNormalized.includes(tok));
      function searchMatches(haystack, query) {
        return tokensMatch(normalizeSearchText(haystack), searchTokens(query));
      }
      function showMoreBtn(kind, shown, total) {
        return total > shown
          ? `<div class="sketch-soft p-3 text-center text-xs text-[var(--ink-muted)]">دا أعرض ${shown} من ${total} حتى ما تثقل الصفحة. <button type="button" data-show-more="${kind}" class="sketch-btn btn-paper px-3 py-1 text-xs">عرض المزيد</button></div>`
          : '';
      }

      function renderQuestionsList() {
        const container = $('list-questions');
        const catFilter = $('filter-cat').value || 'all';
        const qSearch = ($('filter-search').value || '').trim().toLowerCase();

        const qTokens = searchTokens(qSearch);
        const items = Object.values(state.questions)
          .filter((q) => catFilter === 'all' || q.category === catFilter)
          .map((q) => ({
            q,
            hay: normalizeSearchText([
              q.title, q.id, q.category,
              (state.categories[q.category] && state.categories[q.category].name) || '',
              ...toArray(q.items).map((it) => (it && it.name) || ''),
            ].join(' ')),
            sortKey: `${String(q.category)}\u0000${String(q.id)}`,
          }))
          .filter((d) => tokensMatch(d.hay, qTokens))
          .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
          .map((d) => d.q);

        if (!items.length) {
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">لا توجد أسئلة مطابقة حالياً.</div>';
          return;
        }

        container.innerHTML = items.slice(0, renderLimits.questions).map((q) => {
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
                <div class="font-bold text-sm sm:text-base truncate" dir="auto" title="${escapeHtml(q.title)}">${escapeHtml(q.title)}</div>
              </div>
              <div class="flex flex-wrap gap-1.5 shrink-0">
                <button data-edit-q="${escapeHtml(q.id)}" data-target="questions" aria-label="تعديل السؤال: ${escapeHtml(q.title)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-copy-daily="${escapeHtml(q.id)}" aria-label="نسخ السؤال لليومي: ${escapeHtml(q.title)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">نسخ لليومي</button>
                <button data-del-q="${escapeHtml(q.id)}" data-target="questions" aria-label="حذف السؤال: ${escapeHtml(q.title)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('') + showMoreBtn('questions', Math.min(renderLimits.questions, items.length), items.length);
      }

      function renderDailyList() {
        const container = $('list-daily');
        const today = getBaghdadDate();
        const dailyTokens = searchTokens(($('daily-search') && $('daily-search').value) || '');
        const items = Object.values(state.daily)
          .filter((q) => tokensMatch(normalizeSearchText([
            q.title, q.id, q.date,
            (state.categories[q.category] && state.categories[q.category].name) || q.category,
          ].join(' ')), dailyTokens))
          .map((q) => ({ q, dated: q.date ? 0 : 1, date: String(q.date || ''), id: String(q.id) }))
          .sort((a, b) => (a.dated - b.dated)
            || b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
          .map((d) => d.q);

        if (!items.length) {
          container.innerHTML = `<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">${dailyTokens.length ? 'ماكو أسئلة يومية تطابق هذا البحث.' : 'لا توجد أسئلة لتحدي اليوم بعد.'}</div>`;
          return;
        }

        container.innerHTML = items.slice(0, renderLimits.daily).map((q) => {
          const isToday = q.date === today;
          const catName = (state.categories[q.category] && state.categories[q.category].name) || q.category || 'عام';
          const dateBadge = q.date && !isValidDateKey(q.date)
            ? `<span class="badge-pill" style="background:var(--accent);color:var(--bg-paper);border-color:var(--border);">⚠ تاريخ غير صالح: ${escapeHtml(q.date)} — عدّله أو احذفه</span>`
            : q.date
            ? `<span class="badge-pill" style="${isToday ? 'background:var(--sage);color:var(--bg-paper);border-color:var(--border);' : ''}">${isToday ? '★ يعرض اليوم — ' : q.date < today ? 'تاريخ ماضٍ (لا يظهر ولا يدخل الدوران): ' : 'مجدول: '}${escapeHtml(q.date)}</span>`
            : '<span class="badge-pill">دوران تلقائي</span>';
          return `
            <div class="sketch-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5 mb-1">
                  ${dateBadge}
                  <span class="badge-pill">${escapeHtml(catName)}</span>
                  <span class="font-mono text-[11px] text-[var(--ink-muted)]">${escapeHtml(q.id)}</span>
                </div>
                <div class="font-bold text-sm sm:text-base truncate" dir="auto" title="${escapeHtml(q.title)}">${escapeHtml(q.title)}</div>
              </div>
              <div class="flex gap-1.5 shrink-0">
                <button data-edit-q="${escapeHtml(q.id)}" data-target="daily" aria-label="تعديل سؤال اليومي: ${escapeHtml(q.title)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-del-q="${escapeHtml(q.id)}" data-target="daily" aria-label="حذف سؤال اليومي: ${escapeHtml(q.title)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('') + showMoreBtn('daily', Math.min(renderLimits.daily, items.length), items.length);
      }

      function renderCategoriesList() {
        const container = $('list-categories');
        const cats = getSortedCategories();
        if (!cats.length) {
          // Orphans must not vanish with the last category.
          const orphanQs0 = [...Object.values(state.questions), ...Object.values(state.daily)];
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)] col-span-full">لا توجد أقسام بعد.</div>'
            + (orphanQs0.length
              ? `<div class="sketch-soft p-3 text-xs text-[var(--accent)] col-span-full">تنبيه: ${orphanQs0.length} سؤال بدون قسم موجود (يتيم): ${orphanQs0.slice(0, 5).map((q) => escapeHtml(q.id)).join('، ')}${orphanQs0.length > 5 ? ` +${orphanQs0.length - 5}` : ''} — أنشئ قسماً وعدّلها من قوائم الأسئلة.</div>`
              : '');
          return;
        }
        // Single pass over both pools for counts + orphans
        // (was O(categories x questions) filter per card).
        const counts = new Map(); // id -> {count, countAr, dailyCount}
        const orphanQs = [];
        const bump = (q, isDaily) => {
          if (!hasOwn(state.categories, q.category || '')) { orphanQs.push(q); return; }
          let e = counts.get(q.category);
          if (!e) { e = { count: 0, countAr: 0, dailyCount: 0 }; counts.set(q.category, e); }
          if (isDaily) e.dailyCount += 1;
          else { e.count += 1; if (questionLang(q) === 'ar') e.countAr += 1; }
        };
        Object.values(state.questions).forEach((q) => bump(q, false));
        Object.values(state.daily).forEach((q) => bump(q, true));
        const orphanNote = orphanQs.length
          ? `<div class="sketch-soft p-3 text-xs text-[var(--accent)] col-span-full">تنبيه: ${orphanQs.length} سؤال بدون قسم موجود (يتيم): ${orphanQs.slice(0, 5).map((q) => escapeHtml(q.id)).join('، ')}${orphanQs.length > 5 ? ` +${orphanQs.length - 5}` : ''} — عدّلها من قوائم الأسئلة واختر قسماً موجوداً.</div>`
          : '';
        container.innerHTML = orphanNote + cats.slice(0, renderLimits.categories).map((c) => {
          const { count, countAr, dailyCount } = counts.get(c.id) || { count: 0, countAr: 0, dailyCount: 0 };
          return `
            <div class="sketch-card p-4 flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-xl border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center shrink-0" style="color:${['var(--accent)','var(--accent-2)','var(--brass)','var(--sage)'].includes(c.color) ? c.color : 'var(--accent-2)'}">
                  <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${sanitizeCategoryIcon(c.icon)}</svg>
                </div>
                <div class="min-w-0">
                  <div class="font-bold text-sm truncate">${escapeHtml(c.name)}</div>
                  <div class="text-[11px] text-[var(--ink-muted)]"><span class="font-mono">${escapeHtml(c.id)}</span> • ${count} سؤال (عربي ${countAr} · EN ${count - countAr}) • ${dailyCount} يومي</div>
                </div>
              </div>
              <div class="flex gap-1.5 shrink-0">
                <button data-edit-cat="${escapeHtml(c.id)}" aria-label="تعديل القسم: ${escapeHtml(c.name)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تعديل</button>
                <button data-del-cat="${escapeHtml(c.id)}" aria-label="حذف القسم: ${escapeHtml(c.name)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف</button>
              </div>
            </div>
          `;
        }).join('') + showMoreBtn('categories',
          Math.min(renderLimits.categories, cats.length), cats.length);
      }

      function renderSuggestionsList() {
        const container = $('list-suggestions');
        const qSearch = ($('sugg-search').value || '').trim().toLowerCase();
        const filter = state.suggFilter;

        document.querySelectorAll('[data-sugg-filter]').forEach((b) => {
          b.classList.toggle('active', b.dataset.suggFilter === filter);
          b.setAttribute('aria-pressed', b.dataset.suggFilter === filter ? 'true' : 'false');
        });
        const olderBtn = $('btn-sugg-older');
        if (olderBtn) olderBtn.classList.toggle('hidden', !suggestionsCapped || suggestionsError);
        const capNote = $('sugg-cap-note');
        if (capNote) {
          capNote.textContent = suggestionsCapped
            ? `محمّلة أحدث ${Object.keys(state.suggestions).length} اقتراح بس (تحميل محدود) — البحث والأعداد على المحمّل فقط. «تحميل الأقدم» يجيب المزيد.`
            : '';
          capNote.classList.toggle('hidden', !suggestionsCapped);
        }

        if (suggestionsError) {
          container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--accent)]">تعذر تحميل الاقتراحات — الأعداد المعروضة مو صفر حقيقي. اضغط «تحديث» وحاول مجدداً.</div>';
          return;
        }

        const suggTokens = searchTokens(qSearch);
        const list = Object.values(state.suggestions)
          .filter((s) => filter === 'all' || getSuggStatus(s) === filter)
          .map((s) => ({
            s,
            hay: normalizeSearchText([
              String(s.title || '').slice(0, 500), String(s.author || '').slice(0, 200),
              s.authorUid, String(s.answers || '').slice(0, 1000),
              String(s.note || '').slice(0, 1000), s.category, String(s.proposedCategory || s.newCategory || '').slice(0, 200),
              (state.categories[s.category] && state.categories[s.category].name) || '',
              getSuggStatus(s), ...toSuggestionItems(s),
            ].join(' ')),
            at: Number(s.createdAt) || 0,
          }))
          .filter((d) => tokensMatch(d.hay, suggTokens))
          .sort((a, b) => b.at - a.at)
          .map((d) => d.s);

        if (!list.length) {
          if (qSearch) {
            container.innerHTML = '<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">ماكو اقتراحات تطابق هذا البحث — جرّب كلمة ثانية أو امسح البحث.</div>';
            return;
          }
          const msgMap = {
            new: 'ماكو اقتراحات جديدة حالياً.',
            approved: 'ماكو اقتراحات معتمدة بعد.',
            rejected: 'ماكو اقتراحات مرفوضة.',
            all: 'صندوق الاقتراحات فاضي حالياً — أي اقتراح يرسله المتابعون من الموقع راح يظهر هنا.',
          };
          container.innerHTML = `<div class="sketch-soft p-6 text-center text-xs text-[var(--ink-muted)]">${msgMap[filter] || msgMap.all}</div>`;
          return;
        }

        const shownSuggs = list.slice(0, renderLimits.suggestions);
        const capNotice = showMoreBtn('suggestions', shownSuggs.length, list.length);
        container.innerHTML = capNotice + shownSuggs.map((s) => {
          const st = getSuggStatus(s);
          const statusStyle = {
            new: 'background:var(--accent-2);color:var(--bg-paper);border-color:var(--border);',
            approved: 'background:var(--sage);color:var(--bg-paper);border-color:var(--border);',
            rejected: 'background:var(--accent);color:var(--bg-paper);border-color:var(--border);',
          }[st];
          const statusLabel = { new: 'جديد', approved: 'معتمد ✓', rejected: 'مرفوض' }[st];

          const catName = s.category === 'new_cat'
            ? `قسم جديد مقترح: ${String(s.proposedCategory || s.newCategory || '').trim().slice(0, 80) || 'بدون اسم'}`
            : ((state.categories[s.category] && state.categories[s.category].name) || s.category || 'عام');

          const modeLabel = s.mode === 'top10' ? 'قائمة 10' : 'إرسال سريع';
          const cleanAuthor = cleanText(s.author || '').trim().slice(0, 200);
          const author = cleanAuthor ? `بواسطة: ${escapeHtml(cleanAuthor)}` : 'بدون اسم';
          const cleanTitle = cleanText(s.title || '').trim().slice(0, 500);
          const cleanNote = cleanText(s.note || '', true).trim().slice(0, 1000);
          const cleanAnswers = cleanText(s.answers || '', true).trim().slice(0, 1000);
          // v146: show authorUid alongside the (spoofable) display
          // name so the admin can tell who actually sent it.
          const authorUid = s.authorUid
            ? `<span class="badge-pill font-mono" dir="ltr">UID: ${escapeHtml(s.authorUid)}</span>`
            : '';
          const timeStr = formatBaghdadTimestamp(s.createdAt);
          const itemsArr = toSuggestionItems(s);

          const itemsHtml = itemsArr.length
            ? `<div class="flex flex-wrap gap-1.5 pt-1">${itemsArr.slice(0, 20).map((it, idx) =>
                `<span class="text-[11px] px-2 py-0.5 rounded-full border border-[var(--border)]/40 bg-[var(--bg-soft)]"><b class="text-[var(--accent-2)]">${idx + 1}.</b> ${escapeHtml(cleanText(it).trim() || '—')}</span>`
              ).join('')}${itemsArr.length > 20 ? `<span class="text-[11px] text-[var(--ink-muted)]">+${itemsArr.length - 20} بعد</span>` : ''}</div>`
            : (cleanAnswers ? `<div class="text-xs text-[var(--ink-soft)] whitespace-pre-line">${escapeHtml(cleanAnswers)}</div>` : '<div class="text-[11px] text-[var(--ink-muted)]">فكرة عنوان فقط (بدون إجابات مكتوبة).</div>');

          const convertedHtml = s.convertedQuestionId
            ? `<span class="badge-pill font-mono">كود السؤال: ${escapeHtml(s.convertedQuestionId)}</span>`
            : '';

          // A re-render must not resurrect enabled buttons for a
          // suggestion whose action is still in flight (registry).
          const suggBusy = inFlightCards.has(`sugg:${s.id}`);
          const dis = suggBusy ? ' disabled' : '';
          const toggleBtn = st === 'rejected' || st === 'approved'
            ? `<button data-status-sugg="${escapeHtml(s.id)}" data-status="new"${dis} aria-label="إرجاع الاقتراح إلى جديد: ${escapeHtml(cleanTitle)}" class="sketch-btn btn-paper px-3 py-1 text-xs">إرجاع لجديد</button>`
            : `<button data-status-sugg="${escapeHtml(s.id)}" data-status="approved"${dis} aria-label="اعتماد الاقتراح: ${escapeHtml(cleanTitle)}" class="sketch-btn btn-paper px-3 py-1 text-xs">اعتماد</button><button data-status-sugg="${escapeHtml(s.id)}" data-status="rejected"${dis} aria-label="رفض الاقتراح: ${escapeHtml(cleanTitle)}" class="sketch-btn btn-paper px-3 py-1 text-xs">رفض</button>`;

          return `
            <div class="sketch-card p-4 space-y-2.5" data-card-key="sugg:${escapeHtml(s.id)}"${suggBusy ? ' data-admin-busy="1"' : ''}>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="badge-pill" style="${statusStyle}">${statusLabel}</span>
                  <span class="badge-pill">${escapeHtml(catName)}</span>
                  <span class="badge-pill">${modeLabel}</span>
                  <span class="badge-pill">${author}</span>
                  ${authorUid}
                  ${timeStr ? `<span class="font-mono text-[10px] text-[var(--ink-muted)]">${escapeHtml(timeStr)}</span>` : ''}
                  ${convertedHtml}
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <button data-use-sugg="${escapeHtml(s.id)}"${dis} aria-label="تحويل الاقتراح إلى سؤال: ${escapeHtml(cleanTitle)}" class="sketch-btn btn-blue px-3 py-1 text-xs">تحويل إلى سؤال</button>
                  ${toggleBtn}
                  <button data-del-sugg="${escapeHtml(s.id)}"${dis} aria-label="حذف الاقتراح: ${escapeHtml(cleanTitle)}" class="sketch-btn btn-paper px-3 py-1 text-xs text-[var(--accent)]">حذف</button>
                </div>
              </div>
              <div class="font-bold text-sm sm:text-base">${escapeHtml(cleanTitle || 'بدون عنوان')}</div>
              ${itemsHtml}
              ${cleanNote ? `<div class="text-[11px] text-[var(--ink-muted)] border-t border-dashed border-[var(--border)]/30 pt-2"><b>ملاحظة:</b> ${escapeHtml(cleanNote)}</div>` : ''}
            </div>
          `;
        }).join('');
      }

      function renderDashboard() {
        renderStats();
        populateCategorySelects();
        // Only the visible list rebuilds; hidden tabs render on switch.
        if (state.activeTab === 'questions') renderQuestionsList();
        else if (state.activeTab === 'daily') renderDailyList();
        else if (state.activeTab === 'categories') renderCategoriesList();
        else if (state.activeTab === 'suggestions') renderSuggestionsList();
        else if (state.activeTab === 'players') renderPlayers();
      }

      const debounce = (fn) => { let t = null; return () => { clearTimeout(t); t = setTimeout(fn, 150); }; };
      $('filter-cat').addEventListener('change', () => { renderLimits.questions = 100; renderQuestionsList(); });
      $('filter-search').addEventListener('input', debounce(() => { renderLimits.questions = 100; renderQuestionsList(); }));
      const dailySearch = $('daily-search');
      if (dailySearch) dailySearch.addEventListener('input', debounce(() => { renderLimits.daily = 100; renderDailyList(); }));
      $('sugg-search').addEventListener('input', debounce(() => { renderLimits.suggestions = 100; renderSuggestionsList(); }));
      const suggOlderBtn = $('btn-sugg-older');
      if (suggOlderBtn) suggOlderBtn.addEventListener('click', async () => {
        if (!lockBtn(suggOlderBtn)) return;
        const gen = sessionGen;
        suggestionsLimit += 500; // bounded page growth, explicit admin action
        try {
          // Widen ONLY the suggestions page — not a full refreshAll
          // (bank + 2000 players) for one list. A failed widen
          // keeps the loaded list and reverts the limit for retry.
          const result = await loadSuggestionsPage(gen, { preserveOnError: true });
          if (gen !== sessionGen || !state.session) return;
          if (!result.ok && !result.stale) {
            suggestionsLimit -= 500;
            toast('تعذر تحميل اقتراحات أقدم — القائمة الحالية باقية، حاول مجدداً');
          }
          renderStats();
          renderSuggestionsList();
        } finally { unlockBtn(suggOlderBtn); }
      });

      // Canonical answer form: EXACT port of worker/src/validation.js
      // (normalize + SYNONYMS + canonical, incl. ال exceptions, plural
      // and Roman-numeral folds, numeric punctuation, narrowed
      // generic-prefix stripping). The admin page does not load
      // validation.js, and collision/validPool/leak checks here must
      // agree with how the game matches guesses — a question the
      // admin saves must not collide (or fail to collide) differently
      // server-side. scripts/check-publish.mjs extracts the marked
      // block and parity-tests it against worker + client copies.
      // CANONICAL-PARITY-START
      function normalizeGameAnswer(str) {
        if (!str) return '';
        // v139 folds: NFKC + Latin accent fold, Arabic-Indic and Persian
        // digits to ASCII, Persian yeh/kaf to Arabic — any typing variant
        // of the same answer must match.
        return String(str)
          .normalize('NFKC')
          // Round11 folds NFD cannot do: ß/æ/œ/ø/đ, & as the word "and"
          // (Tom & Jerry == Tom and Jerry), Arabic punctuation ؟،؛ as
          // separators (they sit inside the Arabic block the charset
          // below keeps, so ملح؟ used to fail while ملح! passed).
          .replace(/ß/g, 'ss').replace(/ẞ/g, 'SS')
          .replace(/æ/g, 'ae').replace(/Æ/g, 'AE')
          .replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
          .replace(/ø/g, 'o').replace(/Ø/g, 'O')
          .replace(/đ/g, 'd').replace(/Đ/g, 'D')
          .replace(/ł/g, 'l').replace(/Ł/g, 'L')
          .replace(/ð/g, 'd').replace(/Ð/g, 'D')
          .replace(/þ/g, 'th').replace(/Þ/g, 'TH')
          .replace(/ı/g, 'i').replace(/ŋ/g, 'n').replace(/Ŋ/g, 'N')
          .replace(/ħ/g, 'h').replace(/Ħ/g, 'H')
          .replace(/ŧ/g, 't').replace(/Ŧ/g, 'T')
          .replace(/&/g, ' and ')
          .replace(/[؟،؛]/g, ' ')
          // Arabic numeric punctuation folds to the Latin forms so
          // ٥٠٪ == 50% and ١٫٥ == 1.5 (they survived inside the
          // Arabic charset block before); µ/μ is a unit prefix, not
          // silence (µm != m); .NET is not the word "net".
          .replace(/٪/g, '%').replace(/٫/g, '.').replace(/٬/g, ',')
          .replace(/[µμ]/g, 'micro').replace(/−/g, '-')
          .replace(/\.net(?![a-z])/gi, ' dotnet ')
          .normalize('NFD')
          .replace(/[\u0300-\u036F]/g, '')
          .normalize('NFC')
          .toLowerCase()
          .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
          .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
          .replace(/ی/g, 'ي').replace(/ک/g, 'ك').replace(/ۀ/g, 'ه')
          // Kurdish letters (هەولێر): ە->ه ێ->ي ڕ->ر ڵ->ل ۆ->و
          .replace(/ە/g, 'ه').replace(/ێ/g, 'ي').replace(/ڕ/g, 'ر')
          .replace(/ڵ/g, 'ل').replace(/ۆ/g, 'و')
          .replace(/[ً-ٰٟـ]/g, '')
          .replace(/[\u0600-\u0605\u0610-\u061A\u061C\u06D6-\u06ED\u06DD]/g, '') // Arabic format/Quranic marks are not answer identity
          // Scientifically meaningful punctuation survives via
          // placeholders: decimal point / exponent / percent /
          // leading minus are identity (1.5 != 15, -5 != 5,
          // 10^3 != 103), while thousands commas and stray
          // dots (U.S.A.) still fold away.
          .replace(/(\d),(\d)/g, '$1$2')
          .replace(/(\d)\.(\d)/g, '$1\uE000$2')
          .replace(/(\d)\^(\d)/g, '$1\uE002$2')
          .replace(/(\d)%/g, '$1\uE001')
          .replace(/(^|\s)-(\d)/g, '$1\uE003$2')
          .replace(/[^؀-ۿa-z0-9+#\uE000-\uE003\s]/g, ' ') // +# kept: C, C++ and C# are different answers
          .replace(/\uE000/g, '.').replace(/\uE001/g, '%')
          .replace(/\uE002/g, '^').replace(/\uE003/g, '-')
          .replace(/[أإآٱ]/g, 'ا')
          .replace(/ة/g, 'ه')
          .replace(/ى/g, 'ي')
          // Hamza-seat variants: مسئول == مسؤول, شئون == شؤون,
          // رءوس == رؤوس (ئو/ءو fold to ؤو before the seat folds;
          // شيء/رئيس keep ئ -> ي, سؤال keeps ؤ -> و).
          .replace(/ئو/g, 'ؤو').replace(/ءو/g, 'ؤو')
          .replace(/ؤ/g, 'و')
          .replace(/ئ/g, 'ي')
          .replace(/ء/g, '') // سما == سماء, شي == شيء
          .replace(/گ/g, 'ك')
          .replace(/چ/g, 'ج')
          .replace(/پ/g, 'ب')
          .replace(/ڤ/g, 'ف')
          .replace(/\s+/g, ' ')
          .trim()
          .split(' ')
          // Strip definite article except Allah: الله is not ال+له (v139).
          .filter((w) => w !== 'ال') // آل سعود == سعود: standalone ال is not identity
          .map((w) => (w.length > 3 && w.startsWith('ال') && w !== 'الله' && w !== 'اللهم' && !AL_EXCEPTIONS.has(w) ? w.slice(2) : w)) // الله/اللهم exempt; اللهب -> لهب
          .join(' ');
      }

      // Words whose leading ال is part of the word/name, not the
      // definite article (ألمانيا != مانيا, إلياس != ياس, ألغاز != غاز).
      // Checked on the hamza-folded form; the definite form still
      // strips once onto the exception (الألمنيوم -> المنيوم ==
      // ألمنيوم), which also fixes ال-initial science terms.
      const AL_EXCEPTIONS = new Set(['المانيا', 'البانيا', 'الاسكا',
        'البرتا', 'الينوي', 'الياس', 'اليس', 'اليسا', 'الفريد', 'البرت',
        'الكسندر', 'الدو', 'الهام', 'الغاز', 'العاب', 'الوان', 'الحان',
        'القاب', 'الماس', 'الان', 'المنيوم', 'الومنيوم', 'الكترون',
    'البوم', 'السنه', 'الحاد', 'الكين', 'الدهيد', 'الفيه', 'الما', 'الين', 'اليكس', 'التراس',
        'الكان', 'التزام', 'التهاب', 'التماس', 'التصاق', 'التحام']);
      const ANSWER_SYNONYMS = Object.assign(Object.create(null), {
        'برغر': 'برغر', 'بركر': 'برغر', 'برجر': 'برغر', 'همبرغر': 'برغر', 'همبركر': 'برغر', 'همبرجر': 'برغر',
        'بيتزا': 'بيتزا', 'بيتزه': 'بيتزا', 'باستا': 'باستا', 'معكرونه': 'معكرونه', 'مكرونه': 'معكرونه', 'سباغيتي': 'سباغيتي',
        'شاورما': 'شاورما', 'كص': 'شاورما', 'دولمه': 'دولمه', 'دولمة': 'دولمه',
        'كبه': 'كبه', 'كبة': 'كبه', 'كنافه': 'كنافه', 'كنافة': 'كنافه', 'بقلاوه': 'بقلاوه', 'بقلاوة': 'بقلاوه',
        'كهوه': 'قهوه', 'قهوة': 'قهوه', 'جاي': 'شاي', 'چاي': 'شاي', 'سمبوسه': 'سمبوسه', 'سمبوسة': 'سمبوسه',
        'فلافل': 'فلافل', 'طعميه': 'فلافل', 'كباب': 'كباب', 'تكه': 'تكه', 'تكة': 'تكه',
        // True synonyms / short forms only (never hypernyms:
        // سباغيتي/معكرونة stay distinct from باستا, قص stays
        // distinct from شاورما). Keys are joined canonical forms
        // after ال-stripping and English plural folding, so e.g.
        // "United States" arrives as unitedstate.
        'سباكيتي': 'سباغيتي', 'راشي': 'طحينه', 'طرشي': 'مخلل',
        'فيولين': 'كمان', 'دربكه': 'طبله', 'دربوكه': 'طبله',
        'تفاحه': 'تفاح', 'موزه': 'موز', 'جبنه': 'جبن', 'بيضه': 'بيض',
        'برتقاله': 'برتقال', 'شيتا': 'فهد', 'ببر': 'نمر',
        'خرتيت': 'وحيدقرن', 'سيدقشطه': 'فرسنهر',
        'مملكهمتحده': 'بريطانيا', 'ولاياتمتحده': 'امريكا',
        'ولاياتمتحدهامريكيه': 'امريكا', 'جمهوريهمصر': 'مصر',
        'جمهوريهمصرعربيه': 'مصر', 'جمهوريهعراق': 'عراق',
        'مملكهعربيهسعوديه': 'سعوديه', 'اماراتعربيهمتحده': 'امارات',
        'جولف': 'غولف', 'رجبي': 'ركبي', 'بوكس': 'ملاكمه',
        'فوتبول': 'كرهقدم', 'مونديال': 'كاسعالم',
        'ببجي': 'pubg', 'فيفا': 'fifa', 'بايثون': 'python',
        'جافاسكريبت': 'javascript', 'ماينكرافت': 'minecraft',
        'واتساب': 'whatsapp', 'فورتنايت': 'fortnite',
        'soccer': 'football', 'pingpong': 'tabletennis', 'f1': 'formula1',
        'fiddle': 'violin', 'aubergine': 'eggplant',
        'courgette': 'zucchini', 'coriander': 'cilantro',
        'hamburger': 'burger', 'frenchfry': 'fry',
        'killerwhale': 'orca', 'cougar': 'puma', 'mountainlion': 'puma',
        'hippopotamus': 'hippo', 'uk': 'britain',
        'unitedkingdom': 'britain', 'greatbritain': 'britain',
        'usa': 'america', 'unitedstate': 'america',
        'unitedstateofamerica': 'america', 'ksa': 'saudiarabia',
        'uae': 'emirate', 'unitedarabemirate': 'emirate',
        'republicofiraq': 'iraq', 'newyorkcity': 'newyork',
        'mexicocity': 'mexico', 'cs2': 'counterstrike2',
        'beatle': 'beatles',
      }); // null-prototype: canonical('constructor') must stay a string, not Object.prototype.constructor

        // Generic category prefix is not answer identity ONLY in the
        // unambiguous forms: bare Mount/مدينة/نهر (Mount Everest, مدينة
        // بغداد, نهر النيل) and "<generic> of X" (City of London). Other bare category nouns form compound
        // names whose remainder is a DIFFERENT answer (mountain lion !=
        // lion, sea turtle != turtle, جزيرة العرب != العرب, بحر العرب,
        // جبل طارق, River Phoenix, Lake District), so mountain/sea/
        // island/جزيره/بحر/جبل/... never strip bare. Repeated safe
        // prefixes strip repeatedly (مدينة مدينة بغداد, Mount Mount
        // Everest, the the Beatles); a bare prefix stays itself and a
        // 2-char remainder still strips (مدينة قم, Mount Io).
        const GENERIC_OF_PREFIXES = new Set(['city', 'river', 'mount',
          'mountain', 'lake', 'island', 'islands', 'capital',
          'governorate', 'emirate', 'sultanate', 'desert', 'peak',
          'peninsula']); // political/region generics (state/
        // republic/kingdom/gulf/sea/...) do NOT strip: Republic
        // of China != China, Gulf of Mexico != Mexico, State of
        // New York != New York. Official forms that should match
        // their short name are SYNONYMS above (Republic of Iraq).
        const BARE_GENERIC_PREFIXES = new Set(['mount', 'river', 'مدينه', 'نهر',
          'عاصمه', 'اماره', 'سلطنه', 'جزر', 'لغه', 'تطبيق', 'برنامج']);
        // لعبه deliberately absent: لعبة الحبار != الحبار.
        const TRAILING_GENERIC = new Set(['river', 'app', 'language',
          'عاصمه']); // Nile River == Nile, WhatsApp app == WhatsApp;
        // trailing city does not strip (Kansas City != Kansas) —
        // known city forms are SYNONYMS (New York City, Mexico City).
        const NO_STRIP_JOINED = new Set(['cityofgod', 'riverphoenix', 'مدينهجزاير',
          'جزرقمر']); // City of God != God, مدينة الجزائر != الجزائر
        // (city vs country), جزر القمر != القمر
        const stripGenericPrefix = (input) => {
          let words = input;
          if (NO_STRIP_JOINED.has(words.join(''))) return words;
          for (;;) {
            if (words.length > 1
                && TRAILING_GENERIC.has(words[words.length - 1])
                && words.slice(0, -1).join('').length >= 2) {
              words = words.slice(0, -1); continue;
            }
            if (words.length > 1 && words[0] === 'the'
                && words.slice(1).join('').length >= 2) { words = words.slice(1); continue; }
            if (words.length <= 1) return words;
            if (words[1] === 'of' && GENERIC_OF_PREFIXES.has(words[0])) {
              if (words.slice(2).join('').length < 2) return words;
              words = words.slice(2); continue;
            }
            if (!BARE_GENERIC_PREFIXES.has(words[0])) return words;
            if (words.slice(1).join('').length < 2) return words;
            words = words.slice(1);
          }
        };
      // Spoken C++/C# forms fold to the symbol form, so a natural guess
      // (سي بلس بلس, c plus plus, سي شارب, c sharp) matches an answer
      // stored as C++/C# — and vice versa. Runs on normalized words, so
      // ال stripping already turned الشارب into شارب, السي into سي.
      const foldSpokenCodeNames = (words) => {
        const out = [];
        for (let i = 0; i < words.length; i++) {
          const [a, b, c] = [words[i], words[i + 1], words[i + 2]];
          if ((a === 'سي' && b === 'بلس' && c === 'بلس')
              || (a === 'c' && b === 'plus' && c === 'plus')) {
            out.push('c++'); i += 2;
          } else if ((a === 'سي' && b === 'شارب')
              || (/^[a-z]$/.test(a || '') && (b === 'sharp' || b === 'شارب'))) {
            // Any single-letter sharp name: F# == f sharp, Q# == q sharp.
            out.push(`${a === 'سي' ? 'c' : a}#`); i += 1;
          } else if (a === 'cplusplus') out.push('c++');
          else if (a === 'csharp') out.push('c#');
          else out.push(a);
        }
        return out;
      };

      // Trailing Roman-numeral installment folds to its digit
      // (Frozen II == Frozen 2, GTA V == GTA 5). I/IX/X are
      // excluded: X is identity in Mega Man X / Xbox X, and a
      // trailing I is too often a pronoun/initial.
      const ROMAN_TRAILING = Object.assign(Object.create(null), {
        ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8',
      });
      // English plural fold, per word: pears == pear and
      // grape == grapes both directions, strawberries ==
      // strawberry. ss/us/is endings and known non-plurals keep
      // their s (glass, hummus, tennis, Paris, news, series).
      const PLURAL_KEEP_S = new Set(['news', 'series', 'species',
        'lens', 'paris', 'texas', 'cosmos', 'chaos', 'atlas', 'alias',
        'canvas', 'christmas', 'physics', 'mathematics', 'beatles']);
      const foldEnglishPlural = (w) => {
        if (!/^[a-z]+$/.test(w) || PLURAL_KEEP_S.has(w)) return w;
        if (w.length >= 5 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
        if (w.length >= 5 && /(?:s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
        if (w.length >= 4 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) {
          return w.slice(0, -1);
        }
        return w;
      };
      function canonicalAnswer(str) {
        // Leading English article is not part of the answer identity
        // (Beatles == The Beatles), mirroring Arabic ال stripping.
        let words = foldSpokenCodeNames(
          stripGenericPrefix(normalizeGameAnswer(str).split(' ').filter(Boolean)));
        if (words.length > 1 && ROMAN_TRAILING[words[words.length - 1]]) {
          words = [...words.slice(0, -1),
            ROMAN_TRAILING[words[words.length - 1]]];
        }
        const joined = words.map(foldEnglishPlural).join('')
          // Joined compound names: عبدالرحمن == عبد الرحمن,
          // صلاحالدين == صلاح الدين, شرمالشيخ == شرم الشيخ
          // (medial ال after a known compound head; عبدالله is
          // untouched — remainder له is under the 3-char floor).
          .replace(/^(عبد|نور|صلاح|سيف|شمس|بدر|نصر|فتح|شرم|ابو)ال(?=.{3,})/, '$1');
        return ANSWER_SYNONYMS[joined] || joined;
      }
      // CANONICAL-PARITY-END
      // Shared editor/import collision check: returns a problem string
      // when a name/alias canonically collides with a DIFFERENT item
      // (same-item alias repeats are allowed, as in import), or when a
      // token has no guessable canonical form at all.
      function answerCollisionProblem(items, label) {
        const owner = new Map();
        for (let i = 0; i < items.length; i++) {
          for (const token of [items[i].name, ...(items[i].aliases || [])]) {
            if (hasMixedScriptToken(token)) {
              return `${label}: «${token}» تخلط حروف عربية وإنجليزية بنفس الكلمة — ما تنخمن أبداً، افصلها لكلمتين`;
            }
            const canon = canonicalAnswer(token);
            // Punctuation-only tokens (e.g. «؟؟؟»/«،،» — Arabic
            // punctuation survives normalize's ؀-ۿ range, so canon is
            // non-empty) are not guessable: require a letter/digit.
            if (!/[\p{L}\p{N}]/u.test(canon)) return `${label}: «${token}» ما بيها حروف أو أرقام تنخمن`;
            if (canon.length > 120) return `${label}: «${token}» صورتها باللعبة أطول من 120 حرف — ما تنخمن أبداً (حد التخمين)`;
            const prev = owner.get(canon);
            if (prev !== undefined && prev !== i) {
              return `${label}: «${token}» تصادم ويا إجابة #${prev + 1} (نفس الإجابة بصيغة اللعبة)`;
            }
            owner.set(canon, i);
          }
        }
        return '';
      }

      // Duplicate-title warning (v123): normalised comparison so
      // diacritics/tatweel/ة-ه/ى-ي/punctuation variants still match.
      function normalizeTitle(t) {
        // Worker canonical title key (space-join + generic-prefix
        // + article folding): "Top 10 languages" == "Top10
        // languages" and "The Beatles songs" == "Beatles songs"
        // are duplicate titles, matching worker duplicate_title.
        return canonicalAnswer(cleanText(t));
      }
      function findDuplicateQuestions(title, target, id) {
        const norm = normalizeTitle(title);
        if (!norm) return [];
        const dupes = [];
        [['questions', 'الفردي'], ['daily', 'تحدي اليوم']].forEach(([pool, label]) => {
          Object.values(state[pool] || {}).forEach((q) => {
            if (pool === target && q.id === id) return; // editing itself
            if (normalizeTitle(q.title) === norm) {
              dupes.push({ key: `${pool}:${q.id}`, text: `${label} «${q.id}»: ${cleanText(q.title || '')}` });
            }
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
        // Editor holds exactly 10 rows: a stored question with
        // more items would silently lose the extras on save.
        // Warn in-editor (persistent while editing, not a toast
        // that auto-hides before the admin decides to save).
        if (Array.isArray(items) && items.length > 10) {
          const warn = document.createElement('p');
          warn.className = 'text-xs font-bold text-[var(--accent)]';
          warn.setAttribute('role', 'alert');
          warn.textContent = `تنبيه: هذا السؤال مخزّن بـ ${items.length} إجابة، والمحرر يعرض أول 10 بس — الحفظ راح يحذف الـ ${items.length - 10} الزايدة نهائياً. إذا ما تريد تخسرها، سد المحرر بدون حفظ.`;
          container.appendChild(warn);
        }
        for (let i = 0; i < 10; i++) {
          const it = items[i] || {};
          const pts = i === 0 ? '+30' : i === 1 ? '+20' : '+10';
          const aliasesStr = toStringArray(it.aliases).join(' | ');
          const row = document.createElement('div');
          row.className = 'grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded-lg bg-[var(--bg-soft)]/70 border border-[var(--border)]/30';
          row.innerHTML = `
            <div class="sm:col-span-1 flex items-center gap-1.5 font-hand font-bold text-sm">
              <span class="w-6 h-6 rounded border border-[var(--border)] bg-[var(--bg-card)] flex items-center justify-center">${i + 1}</span>
              <span class="text-[10px] text-[var(--ink-muted)] sm:hidden">${pts}</span>
            </div>
            <input type="text" data-row="${i}" data-field="name" dir="auto" aria-label="الإجابة رقم ${i + 1}" required autocomplete="off" autocorrect="off" spellcheck="false" placeholder="الإجابة #${i + 1} (${pts})" value="${escapeHtml(it.name || '')}" class="adm-input sm:col-span-4 text-xs font-semibold" />
            <input type="text" data-row="${i}" data-field="aliases" dir="auto" aria-label="مرادفات الإجابة رقم ${i + 1}" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="مرادفات — افصلها بـ | (اختياري)" value="${escapeHtml(aliasesStr)}" class="adm-input sm:col-span-3 text-xs" />
            <input type="text" data-row="${i}" data-field="fact" dir="auto" aria-label="معلومة الإجابة رقم ${i + 1}" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="معلومة تظهر بعد كشف الإجابة" value="${escapeHtml(it.fact || '')}" class="adm-input sm:col-span-4 text-xs" />
          `;
          container.appendChild(row);
        }
      }

      function syncMqTypeUI() {
        $('mq-date-wrap').classList.toggle('hidden', $('mq-type').value !== 'daily');
      }
      $('mq-type').addEventListener('change', syncMqTypeUI);

      function openQuestionModal(target, existingQ = null, fromSuggestion = null) {
        questionModalGen += 1;
        rebasedQuestionKey = '';
        setEditorFormDisabled('modal-question', false); // clear any stale save lock
        state.editingQuestion = existingQ && existingQ.id ? { target, id: existingQ.id } : null;
        // Snapshot at OPEN, not submit: a refresh landing while the
        // modal is open must not let stale editor text overwrite an
        // intervening change — the fresh check compares to this.
        state.editingSnapshot = state.editingQuestion ? recordSnapshot(existingQ) : null;
        state.pendingSuggestionId = fromSuggestion ? fromSuggestion.id : null;
        state.pendingSuggestionStatus = fromSuggestion ? getSuggStatus(fromSuggestion) : null;

        const banner = $('mq-sugg-banner');
        if (fromSuggestion) {
          const cleanAuthor = cleanText(fromSuggestion.author || '').trim().slice(0, 200);
          const who = cleanAuthor
            ? `من «${cleanAuthor}»${fromSuggestion.authorUid ? ` (UID: ${cleanText(fromSuggestion.authorUid).slice(0, 128)})` : ''}`
            : 'من متابع';
          const parts = [`تحويل اقتراح ${who} — عند الحفظ راح يتحوّل الاقتراح تلقائياً إلى «معتمد ✓».`];
          // Carry the suggestion's category intent into the editor
          // visibly: 'new_cat' means the suggester proposed a NEW
          // category (its name, if any, is in the note) — it must
          // not silently become 'gen' or the first category. A
          // category that no longer exists is likewise flagged,
          // not remapped. The flagged orphan option below keeps
          // the value, and save validation refuses it until the
          // admin picks (or first creates) a real category.
          const suggCat = typeof fromSuggestion.category === 'string'
            ? cleanText(fromSuggestion.category).trim().slice(0, 80) : '';
          const proposedCat = cleanText(
            fromSuggestion.proposedCategory || fromSuggestion.newCategory || '').trim().slice(0, 200);
          if (suggCat === 'new_cat') {
            parts.push(`الاقتراح طلب قسماً جديداً مقترحاً${proposedCat ? `: «${proposedCat}»` : ''} — ما انختار أي قسم تلقائياً؛ أنشئ القسم أولاً من تبويب الأقسام أو اختر قسماً موجوداً قبل الحفظ.`);
          } else if (!suggCat) {
            parts.push('الاقتراح بدون قسم — اختر قسماً موجوداً قبل الحفظ.');
          } else if (!hasOwn(state.categories, suggCat)) {
            parts.push(`قسم الاقتراح «${suggCat}» ما عاد موجود — ما حوّلناه لقسم ثاني؛ اختر قسماً موجوداً قبل الحفظ.`);
          }
          const suggNote = cleanText(fromSuggestion.note || '', true).trim();
          if (suggNote) parts.push(`ملاحظة الاقتراح: ${suggNote.slice(0, 1000)}`);
          banner.textContent = parts.join(' ');
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
          banner.textContent = '';
        }

        $('mq-heading').textContent = state.editingQuestion
          ? (target === 'daily' ? 'تعديل سؤال تحدي اليوم' : 'تعديل السؤال الفردي')
          : (target === 'daily' ? 'إضافة سؤال تحدي اليوم' : 'إضافة سؤال فردي جديد');

        $('mq-type').value = target;
        $('mq-type').disabled = Boolean(state.editingQuestion);
        syncMqTypeUI();

        // Preserve an orphaned category instead of silently
        // recategorising: a missing/'new_cat'/empty category stays
        // as a flagged temp option (save validation then refuses
        // it for a new/converted question until the admin picks a
        // real category; an existing question keeping its own
        // orphaned category is the one allowed case).
        [...$('mq-cat').options].forEach((o) => { if (o.dataset.temp) o.remove(); });
        if (existingQ && !hasOwn(state.categories, existingQ.category || '')) {
          const opt = document.createElement('option');
          opt.value = existingQ.category || '';
          opt.textContent = existingQ.category === 'new_cat'
            ? 'قسم جديد مقترح — اختر قسماً موجوداً'
            : existingQ.category
              ? (state.editingQuestion
                ? `${existingQ.category} (قسم محذوف)`
                : `${existingQ.category} (قسم محذوف — اختر قسماً موجوداً)`)
              : 'بدون قسم — اختر قسماً موجوداً';
          opt.dataset.temp = '1';
          $('mq-cat').appendChild(opt);
        }
        $('mq-cat').value = existingQ
          ? (existingQ.category || '')
          : ($('mq-cat').options[0] ? $('mq-cat').options[0].value : '');

        $('mq-id').value = state.editingQuestion ? existingQ.id : '';
        $('mq-id').disabled = Boolean(state.editingQuestion);
        $('mq-title').value = existingQ ? (existingQ.title || '') : '';
        $('mq-lang').value = existingQ ? (existingQ.lang === 'en' || existingQ.lang === 'ar' ? existingQ.lang : (/[\u0600-\u06FF]/.test(existingQ.title || '') ? 'ar' : 'en')) : 'ar';
        $('mq-date').value = existingQ && isValidDateKey(existingQ.date) ? existingQ.date : '';
        state.editingOriginalDate = existingQ ? String(existingQ.date || '') : '';
        $('mq-pool').value = existingQ ? toStringArray(existingQ.validPool).join('\n') : '';
        $('paste-box').classList.add('hidden');
        $('paste-textarea').value = '';
        adminBusySet('paste-pending', false);

        buildItemRows(existingQ ? toArray(existingQ.items).map((it) => (typeof it === 'string' ? { name: it } : it)) : []);
        $('modal-question').classList.remove('hidden');
        captureEditorOpen('modal-question');
      }

      const openEditorOrPointToCategories = (target) => {
        if (!Object.keys(state.categories).length) {
          toast('ماكو أقسام بعد — أنشئ قسماً أولاً وبعدين ضيف الأسئلة');
          switchTab('categories');
          return;
        }
        openQuestionModal(target, null);
      };
      $('btn-add-question').addEventListener('click', () => openEditorOrPointToCategories('questions'));
      $('btn-add-daily').addEventListener('click', () => openEditorOrPointToCategories('daily'));

      // Unsaved pasted text must survive an SW-update reload:
      // expose it through the busy flag while the textarea holds
      // anything (cleared on modal open/close/save/logout).
      function syncPasteBusy() {
        adminBusySet('paste-pending', Boolean($('paste-textarea').value.trim()));
      }
      $('btn-toggle-paste').addEventListener('click', () => {
        const box = $('paste-box');
        box.classList.toggle('hidden');
        $('btn-toggle-paste').setAttribute('aria-expanded',
          box.classList.contains('hidden') ? 'false' : 'true');
        syncPasteBusy();
      });
      $('paste-textarea').addEventListener('input', syncPasteBusy);

      $('btn-apply-paste').addEventListener('click', () => {
        const allLines = $('paste-textarea').value
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const lines = allLines.slice(0, 10);
        if (!lines.length) { toast('الصق سطراً واحداً على الأقل'); return; }
        lines.forEach((line, i) => {
          const parts = line.split('|').map((x) => x.trim());
          const nameEl = document.querySelector(`[data-row="${i}"][data-field="name"]`);
          const aliasEl = document.querySelector(`[data-row="${i}"][data-field="aliases"]`);
          const factEl = document.querySelector(`[data-row="${i}"][data-field="fact"]`);
          // Empty segments CLEAR the field (an empty pasted name
          // must not leave the old answer in place); extra |
          // segments belong to the fact, not the bin.
          if (nameEl) nameEl.value = parts[0] || '';
          if (aliasEl) aliasEl.value = parts[1] !== undefined
            ? splitCsv(parts[1]).join(' | ') : '';
          if (factEl) factEl.value = parts.length > 2 ? parts.slice(2).join(' | ') : '';
        });
        syncPasteBusy(); // text stays in the box until the question is saved
        const notes = [];
        if (allLines.length > 10) notes.push(`انترك ${allLines.length - 10} سطر زايد عن 10`);
        if (lines.length < 10) notes.push(`الخانات من ${lines.length + 1} إلى 10 بقت مثل ما هي — راجعها`);
        toast(`تم تعبئة ${lines.length} خانات${notes.length ? ` — ${notes.join('؛ ')}` : ''}`);
      });

      $('question-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const target = state.editingQuestion ? state.editingQuestion.target : $('mq-type').value;
        const prefix = target === 'daily' ? 'd' : safeKey($('mq-cat').value, 'q').slice(0, 4);
        const id = state.editingQuestion
          ? state.editingQuestion.id
          : safeKey($('mq-id').value, prefix);

        const title = cleanText($('mq-title').value).trim();
        if (!title) { editorFieldError('modal-question', $('mq-title'), 'اكتب عنوان السؤال'); return; }
        // Manual-editor validation parity with JSON import: same caps
        // and checks, so the editor cannot save what import rejects.
        if (title.length > 200) { editorFieldError('modal-question', $('mq-title'), 'عنوان السؤال أطول من 200 حرف'); return; }
        if (!/[\p{L}\p{N}]/u.test(title)) { toast('عنوان السؤال لازم بيه حروف أو أرقام — مو علامات ترقيم بس'); return; }
        if (!state.editingQuestion) {
          const rawId = $('mq-id').value.trim();
          if (rawId && (!/^[A-Za-z0-9_-]{1,80}$/.test(rawId)
              || ['__proto__', 'constructor', 'prototype'].includes(rawId.toLowerCase()))) {
            toast('كود السؤال لازم حروف إنجليزية وأرقام و - أو _ بس (لحد 80 حرف)'); return;
          }
        }

        // Overwriting via "new question, existing ID" spreads the
        // existing record too, so unknown fields (difficulty/source)
        // are not silently lost unlike a normal edit.
        const original = hasOwn(state[target], id) ? state[target][id] : {};
        const originalItems = toArray(original.items);
        const items = [];
        for (let i = 0; i < 10; i++) {
          const name = cleanText(document.querySelector(`[data-row="${i}"][data-field="name"]`).value).trim();
          const aliases = splitEditorList(document.querySelector(`[data-row="${i}"][data-field="aliases"]`).value);
          const fact = cleanText(document.querySelector(`[data-row="${i}"][data-field="fact"]`).value).trim();
          if (!name) {
            editorFieldError('modal-question', document.querySelector(`[data-row="${i}"][data-field="name"]`), `املأ الإجابة رقم #${i + 1}`);
            return;
          }
          if (name.length > 120) { editorFieldError('modal-question', document.querySelector(`[data-row="${i}"][data-field="name"]`), `الإجابة رقم #${i + 1} أطول من 120 حرف`); return; }
          if (aliases.length > 20 || aliases.some((a) => a.length > 120)) {
            toast(`مرادفات الإجابة رقم #${i + 1} كثيرة (أكثر من 20) أو بيها مرادف أطول من 120 حرف`); return;
          }
          const aliasSep = listSeparatorProblem(aliases, `مرادفات الإجابة رقم #${i + 1}`);
          if (aliasSep) { toast(aliasSep); return; }
          if (fact.length > 500) { toast(`معلومة الإجابة رقم #${i + 1} أطول من 500 حرف`); return; }
          const origItem = (originalItems[i] && typeof originalItems[i] === 'object') ? originalItems[i] : {};
          items.push({ ...origItem, rank: i + 1, name, aliases, fact });
        }

        if (items.length !== 10) { toast('لازم 10 إجابات بالضبط'); return; }
        const collision = answerCollisionProblem(items, 'السؤال');
        if (collision) { editorFieldError('modal-question', $('mq-items-container').querySelector('input'), collision); return; }
        const validPool = splitEditorList($('mq-pool').value);
        if (validPool.length > 200 || validPool.some((v) => v.length > 120)) {
          toast('قائمة الكلمات المقبولة كبيرة (أكثر من 200) أو بيها قيمة أطول من 120 حرف'); return;
        }
        const poolSep = listSeparatorProblem(validPool, 'الكلمات المقبولة');
        if (poolSep) { toast(poolSep); return; }
        const poolProblem = validPoolProblem(validPool, items, 'السؤال');
        if (poolProblem) { editorFieldError('modal-question', $('mq-pool'), poolProblem); return; }

        // Spread the original first so unknown fields (difficulty, source,
        // future fields) survive an edit instead of being deleted by PUT.
        const payload = {
          ...original,
          id,
          // No 'gen' fallback: an empty/unpicked category must
          // fail validation below, not silently write a phantom
          // (possibly nonexistent) 'gen'.
          category: $('mq-cat').value,
          lang: $('mq-lang').value || 'ar',
          title,
          items,
          validPool,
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
            || (!hasOwn(state.categories, payload.category) && payload.category !== (original.category || ''))) {
          toast('اختر قسماً موجوداً للسؤال'); return;
        }
        if (target === 'daily' && payload.date && !isValidDateKey(payload.date)) {
          toast('تاريخ الظهور غير صالح'); return;
        }
        if (!['ar', 'en'].includes(payload.lang)) { toast('لغة السؤال غير صالحة'); return; }
        // One ID must never live in both pools (import enforces this;
        // the editor now does too). A new question reusing the other
        // pool's ID is blocked outright — there is no overwrite path
        // for the other pool from here.
        const otherPool = target === 'daily' ? 'questions' : 'daily';
        const crossPoolQ = hasOwn(state[otherPool], id) ? state[otherPool][id] : null;
        if (crossPoolQ && !state.editingQuestion) {
          toast(`المعرّف «${id}» مستخدم أصلاً بسؤال ${otherPool === 'daily' ? 'تحدي اليوم' : 'فردي'}: ${cleanText(crossPoolQ.title || '')} — اختر معرّف ثاني`);
          return;
        }
        // One Daily question per date+language: a second one for the
        // same day/language would make one of them unreachable.
        if (target === 'daily' && payload.date) {
          const sameDay = Object.values(state.daily).find((q) =>
            q.id !== id && q.date === payload.date && questionLang(q) === payload.lang);
          if (sameDay) {
            toast(`أكو سؤال تحدي يومي ${payload.lang === 'ar' ? 'عربي' : 'English'} مجدول أصلاً بتاريخ ${payload.date}: «${sameDay.id}» ${cleanText(sameDay.title || '')} — غيّر التاريخ أو عدّل ذاك السؤال`);
            return;
          }
        }
        const btn = $('btn-save-question');
        if (!lockBtn(btn)) return;
        // SW-reload guard for the whole save (confirms included):
        // a reload mid-save must not lose the editor or interrupt
        // the write. The try starts immediately: if a confirm
        // throws (e.g. dialog.js failed to load), the finally
        // below still releases the busy count and button exactly
        // once instead of pinning the SW-reload guard forever.
        adminBusyStart('question-save');
        const modalGen = questionModalGen;
        const sid = state.pendingSuggestionId;
        const sidStatus = state.pendingSuggestionStatus;
        setModalCloseDisabled('modal-question', true);
        setEditorFormDisabled('modal-question', true);
        try {
          const gen = sessionGen;
          // What the stale checks above were based on, for the fresh
          // cross-record re-check before the write: a cross-pool twin
          // the admin already confirmed (editing) may stay, and a
          // category that was already orphaned may stay orphaned —
          // anything that APPEARED/VANISHED since aborts the save.
          const crossPoolExistedListed = Boolean(crossPoolQ);
          const categoryExistedListed = hasOwn(state.categories, payload.category);
          // v146 snapshot the record this save is based on (the edited
          // question, or the existing one a new save would overwrite,
          // or null for a genuinely new ID) for the fresh re-check
          // after the confirms below.
          const snapshotQ = state.editingQuestion
            ? state.editingSnapshot
            : recordSnapshot(hasOwn(state[target], id) ? state[target][id] : null);
          if (state.editingQuestion && !snapshotQ) {
            toast('هذا السؤال ما عاد موجود بالقائمة — يمكن انحذف. ما انحفظ شي، حدّث البيانات وحاول مجدداً');
            return;
          }
          if (state.editingQuestion && rebasedQuestionKey === `${target}:${id}`) {
            if (!(await window.SullamDialog.confirm(
              `هذا السؤال تغيّر من مكان ثاني بعد ما فتحت المحرر، والقائمة تحدثت بنسخته الجديدة. الحفظ هسة راح يكتب فوق ذاك التغيير بنص المحرر الحالي. متأكد تريد تستبدله؟\n«${id}»: ${cleanText(title)}`,
              { danger: true }))) return;
            rebasedQuestionKey = '';
          }
          const titleIsAr = /[\u0600-\u06FF]/.test(title);
          if ((payload.lang === 'ar') !== titleIsAr) {
            if (!(await window.SullamDialog.confirm('لغة السؤال المختارة ما تطابق عنوان السؤال. متأكد تريد تحفظه هيج؟'))) return;
          }
          if (!state.editingQuestion && hasOwn(state[target], id)) {
            if (!(await window.SullamDialog.confirm(`يوجد سؤال بنفس المعرّف «${id}»: ${cleanText(state[target][id].title || '')}. الحفظ راح يستبدله. متأكد؟`, { danger: true }))) return;
          }
          const caseTwin = Object.keys(state[target]).find((k) => k !== id && k.toLowerCase() === id.toLowerCase())
            || Object.keys(state[otherPool]).find((k) => k.toLowerCase() === id.toLowerCase());
          if (caseTwin && !state.editingQuestion) {
            if (!(await window.SullamDialog.confirm(`تنبيه: المعرّف «${id}» يختلف بس بحالة الأحرف عن معرّف موجود «${caseTwin}» — هذا يسبب لخبطة. متأكد تريد تحفظه؟`, { danger: true }))) return;
          }
          if (target === 'daily' && payload.date && payload.date < getBaghdadDate()) {
            if (!(await window.SullamDialog.confirm(`تاريخ الظهور ${payload.date} بالماضي — السؤال لا راح ينجدول ولا يدخل الدوران التلقائي. متأكد تريد تحفظه هيج؟`, { danger: true }))) return;
          }
          if (target === 'daily' && !payload.date && state.editingOriginalDate
              && !isValidDateKey(state.editingOriginalDate)) {
            if (!(await window.SullamDialog.confirm(`التاريخ القديم «${cleanText(state.editingOriginalDate)}» غير صالح، والحفظ راح يحذفه ويحوّل السؤال للدوران التلقائي. متأكد؟`, { danger: true }))) return;
          }
          if (crossPoolQ && state.editingQuestion) {
            if (!(await window.SullamDialog.confirm(`تنبيه: المعرّف «${id}» موجود هم بال${otherPool === 'daily' ? 'يومي' : 'فردي'}: ${cleanText(crossPoolQ.title || '')}. هذا التكرار موجود من قبل — الحفظ راح يعدّل هذا السؤال بس وما يصلح التكرار. متأكد؟`))) return;
          }
          const leaks = answerLeakWarnings(title, items);
          if (leaks.length) {
            if (!(await window.SullamDialog.confirm(`تنبيه تسريب إجابات: ${leaks.join('؛ ')}. هذا يكشف إجابات قبل التخمين. متأكد تريد تحفظ هيج؟`, { danger: true }))) return;
          }
          const dupes = findDuplicateQuestions(title, target, id);
          const confirmedDupeKeys = new Set(dupes.map((d) => d.key));
          if (dupes.length) {
            const shown = dupes.slice(0, 3).map((d) => d.text).join('؛ ') + (dupes.length > 3 ? ` (+${dupes.length - 3})` : '');
            if (!(await window.SullamDialog.confirm(`تنبيه: أكو سؤال بنفس العنوان تقريباً: ${shown}. متأكد تريد تحفظ هذا كسؤال ثاني؟`))) return;
          }
          if (!genOk(gen)) return;
          btn.textContent = 'جارٍ الحفظ...';
          // v146 fresh re-check after confirm: abort (keeping the
          // editor open with the admin's text) if the question
          // changed, vanished, or appeared while confirming — the
          // PUT must not clobber/resurrect/overwrite it unconfirmed.
          const freshQ = await freshRecordCheck(
            `${target}/${encodeURIComponent(id)}`, id, snapshotQ, true, gen);
          if (!genOk(gen)) return;
          if (freshQ.status !== 'ok') {
            applyFreshRecord(target, id, freshQ);
            // Rebase the editing snapshot to the fresh record so
            // a retry is not stuck comparing against the stale
            // snapshot forever; retry asks an explicit overwrite
            // confirm (rebasedQuestionKey). Vanished: no rebase —
            // recreating must be a deliberate new question.
            if (state.editingQuestion && freshQ.fresh) {
              state.editingSnapshot = recordSnapshot(freshQ.fresh);
              rebasedQuestionKey = `${target}:${id}`;
            }
            // Lists/stats only: don't rebuild the open editor's
            // category select mid-save (populateCategorySelects
            // preserves the value now, but there is no need to
            // touch the editor the admin is still looking at).
            renderStats(); renderQuestionsList(); renderDailyList();
            renderCategoriesList(); renderSuggestionsList();
            toast(freshQ.status === 'vanished'
              ? 'هذا السؤال انحذف من مكان ثاني وانت تأكد — ما انحفظ شي حتى ما يرجع. حدّثنا القائمة'
              : 'هذا السؤال تغيّر من مكان ثاني وانت تأكد — ما انحفظ شي حتى ما نكتب فوق التغيير. راجع وحاول مرة ثانية');
            return;
          }
          // Fresh cross-record invariants: the category / cross-pool
          // / Daily-slot checks above ran on possibly stale state
          // (the editor and confirms can sit open for minutes).
          // Re-read all three immediately before writing and abort
          // with the editor still open on any conflict — a failed
          // re-read throws and nothing is written blind.
          const [freshQsRaw, freshDailyRaw, freshCatRaw] = await Promise.all([
            dbRequest('questions', 'GET', undefined, false, gen),
            dbRequest('daily', 'GET', undefined, false, gen),
            dbRequest(`categories/${encodeURIComponent(payload.category)}`, 'GET', undefined, false, gen),
          ]);
          const freshMaps = {
            questions: normalizeMap(freshQsRaw, true),
            daily: normalizeMap(freshDailyRaw, true),
          };
          const freshOtherRaw = hasOwn(freshMaps[otherPool], id)
            ? freshMaps[otherPool][id] : null;
          if (!genOk(gen)) return;
          const renderListsOnly = () => {
            renderStats(); renderQuestionsList(); renderDailyList();
            renderCategoriesList(); renderSuggestionsList();
          };
          const freshOther = (freshOtherRaw && typeof freshOtherRaw === 'object' && !Array.isArray(freshOtherRaw))
            ? { ...normalizeQuestionRecord(freshOtherRaw), id } : null;
          if (freshOther) state[otherPool][id] = freshOther;
          else delete state[otherPool][id];
          if (freshOther && !crossPoolExistedListed) {
            renderListsOnly();
            toast(`توقف الحفظ، ما انكتب شي: المعرّف «${id}» صار مستخدم بسؤال ${otherPool === 'daily' ? 'تحدي اليوم' : 'فردي'} من مكان ثاني: ${cleanText(freshOther.title || '')} — اختر معرّف ثاني`);
            return;
          }
          const freshCat = (freshCatRaw && typeof freshCatRaw === 'object' && !Array.isArray(freshCatRaw))
            ? { ...freshCatRaw, id: payload.category } : null;
          if (freshCat) state.categories[payload.category] = freshCat;
          else delete state.categories[payload.category];
          if (!freshCat && (categoryExistedListed || payload.category !== (original.category || ''))) {
            renderListsOnly();
            toast(`توقف الحفظ، ما انكتب شي: القسم «${payload.category}» ما عاد موجود (انحذف من مكان ثاني) — اختر قسماً موجوداً وحاول مجدداً`);
            return;
          }
          // Fresh duplicate-title check (the submit-time check ran
          // on possibly stale state): a twin title added meanwhile
          // that the admin never confirmed aborts the save. Titles
          // already known at submit (dupes) were confirmed.
          const freshDupe = ['questions', 'daily'].flatMap((pool) =>
            Object.values(freshMaps[pool])
              .filter((q) => !(pool === target && q.id === id)
                && normalizeTitle(q.title) === normalizeTitle(title))
              .map((q) => ({ pool, q })));
          // Identity-aware: a DIFFERENT duplicate added during
          // confirmation was never confirmed, even if another
          // duplicate was.
          const unconfirmedDupe = freshDupe.find((d) => !confirmedDupeKeys.has(`${d.pool}:${d.q.id}`)) || null;
          if (unconfirmedDupe) {
            state.questions = freshMaps.questions;
            state.daily = freshMaps.daily;
            renderListsOnly();
            toast(`توقف الحفظ، ما انكتب شي: صار أكو سؤال بنفس العنوان من مكان ثاني: ${unconfirmedDupe.pool === 'daily' ? 'يومي' : 'فردي'} «${unconfirmedDupe.q.id}» ${cleanText(unconfirmedDupe.q.title || '')} — راجع وحاول مجدداً`);
            return;
          }
          if (target === 'daily' && payload.date) {
            const freshDailyMap = freshMaps.daily;
            state.daily = freshDailyMap;
            const slotHolder = Object.values(freshDailyMap).find((q) =>
              q.id !== id && q.date === payload.date && questionLang(q) === payload.lang);
            if (slotHolder) {
              renderListsOnly();
              toast(`توقف الحفظ، ما انكتب شي: أكو سؤال تحدي يومي ${payload.lang === 'ar' ? 'عربي' : 'English'} انجدول من مكان ثاني بتاريخ ${payload.date}: «${slotHolder.id}» ${cleanText(slotHolder.title || '')} — غيّر التاريخ أو عدّل ذاك السؤال`);
              return;
            }
          }
          // Date/slot revalidate immediately before the PUT: the
          // confirms above can sit open across midnight, and the
          // fresh slot check must still hold for this payload.
          if (target === 'daily' && payload.date && !isValidDateKey(payload.date)) {
            toast('توقف الحفظ، ما انكتب شي: تاريخ الظهور غير صالح — راجع التاريخ وحاول مجدداً');
            return;
          }
          if (!['ar', 'en'].includes(payload.lang)) {
            toast('توقف الحفظ، ما انكتب شي: لغة السؤال غير صالحة');
            return;
          }
          // Fresh suggestion check before publishing a conversion:
          // another tab may have rejected/deleted/converted it
          // while the editor was open — publishing then would
          // duplicate or override that moderation silently.
          if (sid) {
            const suggFresh = await readSuggestionFresh(sid, gen);
            if (!genOk(gen)) return;
            if (!suggFresh.fresh) {
              delete state.suggestions[sid];
              renderListsOnly();
              toast('توقف الحفظ، ما انكتب شي: الاقتراح الأصلي انحذف من مكان ثاني وانت تحرر — راجع قبل ما تنشره كسؤال');
              return;
            }
            const freshStatus = getSuggStatus(suggFresh.fresh);
            const convertedTo = suggFresh.fresh.convertedQuestionId || '';
            const convertedExists = convertedTo
              && (hasOwn(state.questions, convertedTo) || hasOwn(state.daily, convertedTo));
            if ((sidStatus != null && freshStatus !== sidStatus)
                || (convertedTo && convertedTo !== id && convertedExists)) {
              state.suggestions[sid] = { ...suggFresh.fresh, id: sid };
              renderListsOnly();
              toast(`توقف الحفظ، ما انكتب شي: حالة الاقتراح الأصلي تغيرت من مكان ثاني (صارت: ${{ new: 'جديد', approved: 'معتمد ✓', rejected: 'مرفوض' }[freshStatus]}${convertedTo ? `، ومرتبط بسؤال «${cleanText(convertedTo)}»` : ''}) — حدّثنا القائمة، راجع قبل النشر`);
              return;
            }
          }
          await dbRequest(`${target}/${encodeURIComponent(id)}`, 'PUT', payload, false, gen,
            ifMatch(freshQ.etag));
          if (!genOk(gen)) return;
          state[target][id] = payload;
          // Cross-record invariants were checked on fresh reads,
          // but the write is conditional only on this record: a
          // second tab could take the Daily slot / cross-pool id
          // or delete the category in the gap. Post-write verify
          // and roll back a brand-new record that lost the race
          // instead of reporting plain success.
          if (!state.editingQuestion) {
            try {
              const [pc, pq, pd] = await Promise.all([
                dbRequest('categories', 'GET', undefined, false, gen),
                dbRequest('questions', 'GET', undefined, false, gen),
                dbRequest('daily', 'GET', undefined, false, gen),
              ]);
              if (!genOk(gen)) return;
              const postCats = normalizeMap(pc, false);
              const postQs = normalizeMap(pq, true);
              const postDaily = normalizeMap(pd, true);
              state.categories = postCats; state.questions = postQs; state.daily = postDaily;
              const twin = target === 'daily' ? postQs[id] : postDaily[id];
              const slotClash = target === 'daily' && payload.date
                ? Object.values(postDaily).find((q) => q.id !== id
                    && q.date === payload.date && questionLang(q) === payload.lang)
                : null;
              const catGone = !hasOwn(postCats, payload.category);
              if (twin || slotClash) {
                // Roll back ONLY our own just-written record: if
                // the record at this id no longer canonically
                // equals the payload we PUT, another tab/admin
                // overwrote it in the gap and deleting it would
                // destroy THEIR record. Likewise no ETag means no
                // conditional delete — skip rather than delete
                // unconditional. Every outcome is reported as it
                // actually is; never claim the rollback landed
                // when it was skipped or failed.
                const own = await dbRequest(`${target}/${encodeURIComponent(id)}`,
                  'GET', undefined, false, gen, { wantEtag: true }).catch(() => null);
                if (!genOk(gen)) return;
                let rolledBack = false;
                let rollbackNote = '';
                if (!own) {
                  rollbackNote = 'تعذر التحقق من السؤال الجديد حتى نمسحه (فشل الاتصال) — ممكن بعده موجود، حدّث البيانات وراجع قبل ما تعيد الحفظ';
                } else if (!own.data) {
                  delete state[target][id];
                  rolledBack = true;
                  rollbackNote = 'السؤال الجديد ما عاد موجود أصلاً';
                } else if (JSON.stringify(canonicalRecordValue(own.data))
                    !== JSON.stringify(canonicalRecordValue(payload))) {
                  state[target][id] = { ...normalizeQuestionRecord(own.data), id };
                  rollbackNote = 'ما انمسح السؤال: النسخة الموجودة هسة تغيرت من مكان ثاني بعد حفظنا، فمسحها كان راح يدمر تعديل غيرنا — راجعها واحذفها يدوياً إذا لازم';
                } else if (!own.etag) {
                  state[target][id] = { ...normalizeQuestionRecord(own.data), id };
                  rollbackNote = 'ما انمسح السؤال: الخادم ما رجّع ETag حتى نمسحه بشكل مشروط، وما نمسح بدون شرط — احذفه يدوياً من القائمة';
                } else {
                  try {
                    await dbRequest(`${target}/${encodeURIComponent(id)}`, 'DELETE',
                      undefined, false, gen, ifMatch(own.etag));
                    if (!genOk(gen)) return;
                    delete state[target][id];
                    rolledBack = true;
                  } catch (delErr) {
                    if (!genOk(gen)) return;
                    state[target][id] = { ...normalizeQuestionRecord(own.data), id };
                    rollbackNote = (delErr && delErr.writeOutcomeUnknown)
                      ? 'نتيجة مسح السؤال الجديد مو معروفة (انقطع الاتصال) — ممكن بعده موجود، حدّث البيانات وراجع'
                      : 'مسح السؤال الجديد فشل فبعده موجود — احذفه يدوياً من القائمة';
                  }
                }
                renderDashboard();
                const clashNote = slotClash
                  ? `سؤال يومي ثاني («${slotClash.id}») أخذ تاريخ ${payload.date} (${payload.lang}) أثناء الحفظ — غيّر التاريخ وحاول مجدداً`
                  : `المعرّف «${id}» انخلق بال${target === 'daily' ? 'فردي' : 'يومي'} أثناء الحفظ — اختر معرّف ثاني`;
                toast(rolledBack
                  ? `توقف الحفظ وانمسح السؤال الجديد: ${clashNote}${rollbackNote ? ` (${rollbackNote})` : ''}`
                  : `توقف الحفظ، بس ${rollbackNote}: ${clashNote}`);
                return;
              }
              if (catGone) {
                renderDashboard();
                toast(`انحفظ السؤال، بس قسمه «${payload.category}» انحذف أثناء الحفظ فصار يتيماً — أنشئ القسم أو عدّل السؤال واختر قسماً موجوداً`);
                return;
              }
            } catch (e) { /* verify is best-effort; save already landed */ }
          }

          let suggestionMarkNote = '';
          // Auto-mark originating suggestion as approved — via the
          // ETag-conditional write, so a suggestion deleted (or
          // re-statused) while the editor was open is neither
          // resurrected as a ghost nor silently overwritten.
          // Attempted whenever sid is set (even if it left local
          // state), expected status = status at editor open, and
          // vanished/changed is a reported partial failure.
          if (sid) {
            const patch = {
              status: 'approved',
              convertedQuestionId: id,
              reviewedAt: { '.sv': 'timestamp' },
            };
            try {
              const marked = await writeSuggestionStatus(sid, patch, sidStatus, gen);
              if (marked.status === 'ok') {
                state.suggestions[sid] = { ...marked.fresh, ...patch, id: sid, reviewedAt: Date.now() };
              } else if (marked.status === 'vanished') {
                delete state.suggestions[sid];
                suggestionMarkNote = 'الاقتراح الأصلي انحذف قبل ما يتعلم «معتمد»';
              } else {
                if (marked.fresh) state.suggestions[sid] = { ...marked.fresh, id: sid };
                suggestionMarkNote = 'حالة الاقتراح الأصلي تغيرت فما تعلم «معتمد» — اعتمده يدوياً بزر «اعتماد» بتبويب الاقتراحات إذا بعده يستحق';
              }
            } catch (sErr) {
              suggestionMarkNote = 'تعذر تحديث حالة الاقتراح الأصلي إلى «معتمد» — اعتمده يدوياً بزر «اعتماد» بتبويب الاقتراحات';
              console.warn('Could not update suggestion status:', sErr);
            }
            if (state.pendingSuggestionId === sid) {
              state.pendingSuggestionId = null; state.pendingSuggestionStatus = null;
            }
          }

          if (modalGen === questionModalGen) {
            $('modal-question').classList.add('hidden');
            // Saved: the pasted source text (answers included) must
            // not linger in the hidden textarea after the busy flag
            // drops — clear it with the flag.
            $('paste-textarea').value = '';
            adminBusySet('paste-pending', false);
          }
          renderDashboard();
          if (modalGen === questionModalGen) finishEditorSave('modal-question');
          toast(suggestionMarkNote
            ? `انحفظ السؤال ونشر، بس ${suggestionMarkNote}`
            : 'تم حفظ السؤال ونشره فوراً على الموقع ✓');
        } catch (err) {
          if (err && err.writeOutcomeUnknown) {
            toast('انقطع الاتصال أثناء الحفظ — نتيجته مو معروفة: ممكن انحفظ فعلاً. حدّثنا البيانات حتى تشوف الحقيقة قبل ما تعيد الحفظ');
            // Rebase after refresh so a retry is not stuck seeing
            // its own landed write as "changed elsewhere"; the
            // retry still asks the explicit overwrite confirm.
            refreshAll().then(() => {
              if (state.editingQuestion && hasOwn(state[target], id)) {
                state.editingSnapshot = recordSnapshot(state[target][id]);
                rebasedQuestionKey = `${target}:${id}`;
              }
            }).catch(() => {});
          } else handleDbError(err);
        } finally {
          adminBusyEnd('question-save');
          // Gen-guard unlocks: a stale save finishing after the
          // editor was reopened must not unlock the NEW editor.
          if (modalGen === questionModalGen) {
            setModalCloseDisabled('modal-question', false);
            setEditorFormDisabled('modal-question', false);
            btn.disabled = false;
            btn.textContent = 'حفظ السؤال في Firebase';
          }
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
        catModalGen += 1;
        rebasedCatKey = '';
        setEditorFormDisabled('modal-cat', false);
        state.editingCatId = existing ? existing.id : null;
        state.editingCatSnapshot = existing ? recordSnapshot(existing) : null;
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
        captureEditorOpen('modal-cat');
      }

      $('btn-add-cat').addEventListener('click', () => openCategoryModal(null));

      $('cat-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const saveBtn = e.target.querySelector('[type="submit"]');
        if (saveBtn && !lockBtn(saveBtn)) return;
        adminBusyStart('category-save'); // SW-reload guard (see question-save)
        const modalGen = catModalGen;
        setModalCloseDisabled('modal-cat', true);
        setEditorFormDisabled('modal-cat', true);
        try {
          const gen = sessionGen;
          const name = cleanText($('mc-name').value).trim();
          if (!name || name.length > 80 || !/[\p{L}\p{N}]/u.test(name)) { editorFieldError('modal-cat', $('mc-name'), 'اسم القسم لازم يكون بين 1 و80 حرف وبيه حروف أو أرقام — مو رموز/فراغات بس'); return; }
          // v139 category validation: a typed ID must already be a
          // valid key (safeKey silently mangling it created surprises),
          // order must be a sane integer.
          const rawCatId = $('mc-id').value.trim().toLowerCase();
          if (!state.editingCatId && rawCatId && (!/^[a-z0-9_-]{1,40}$/.test(rawCatId)
              || ['__proto__', 'constructor', 'prototype', 'new_cat'].includes(rawCatId))) {
            if (rawCatId === 'new_cat') { toast('المعرّف new_cat محجوز لاقتراحات الأقسام الجديدة — اختر غيره'); return; }
            toast('كود القسم لازم حروف إنجليزية صغيرة وأرقام و - أو _ بس'); return;
          }
          const orderVal = Number($('mc-order').value);
          if (!Number.isInteger(orderVal) || orderVal < 1 || orderVal > 999) {
            editorFieldError('modal-cat', $('mc-order'), 'ترتيب القسم لازم رقم بين 1 و999'); return;
          }
          const id = state.editingCatId || safeKey($('mc-id').value, 'cat');
          // v146 snapshot for the fresh re-check after confirm (see
          // freshRecordCheck): edited category, the existing one a
          // new save would overwrite, or null for a new ID.
          const snapshotCat = state.editingCatId
            ? state.editingCatSnapshot
            : recordSnapshot(state.categories[id]);
          if (state.editingCatId && !snapshotCat) {
            toast('هذا القسم ما عاد موجود بالقائمة — يمكن انحذف. ما انحفظ شي، حدّث البيانات وحاول مجدداً');
            return;
          }
          if (state.editingCatId && rebasedCatKey === id) {
            if (!(await window.SullamDialog.confirm(
              `هذا القسم تغيّر من مكان ثاني بعد ما فتحت المحرر، والقائمة تحدثت بنسخته الجديدة. الحفظ هسة راح يكتب فوق ذاك التغيير. متأكد؟\n«${id}»: ${cleanText(name)}`,
              { danger: true }))) return;
            rebasedCatKey = '';
          }
          if (!state.editingCatId && state.categories[id]) {
            if (!(await window.SullamDialog.confirm(`يوجد قسم بنفس المعرّف «${id}»: ${cleanText(state.categories[id].name || '')}. الحفظ من نموذج «قسم جديد» راح يغيّر اسمه بس ويحافظ على لونه وأيقونته وترتيبه وباقي حقوله — لتعديلها استخدم «تعديل» على القسم نفسه. متأكد؟`, { danger: true }))) return;
          }
          // New-form overwrite must not reset icon/color/order or
          // drop extra fields to form defaults: spread the
          // existing category and change only the name.
          const existingCat = state.categories[id] || null;
          const originalCat = existingCat || {};
          const payload = (!state.editingCatId && existingCat)
            ? { ...existingCat, id, name }
            : {
              ...originalCat,
              id,
              name,
              color: $('mc-color').value || originalCat.color || 'var(--accent-2)',
              icon: sanitizeCategoryIcon($('mc-icon-preset').value || originalCat.icon || ''),
              order: orderVal,
            };
          if (!genOk(gen)) return;
          // v146 fresh re-check after confirm: abort (editor stays
          // open) if the category changed/vanished/appeared meanwhile.
          const freshCat = await freshRecordCheck(
            `categories/${encodeURIComponent(id)}`, id, snapshotCat, false, gen);
          if (!genOk(gen)) return;
          if (freshCat.status !== 'ok') {
            applyFreshRecord('categories', id, freshCat);
            if (state.editingCatId && freshCat.fresh) {
              state.editingCatSnapshot = recordSnapshot(freshCat.fresh);
              rebasedCatKey = id;
            }
            renderDashboard();
            toast(freshCat.status === 'vanished'
              ? 'هذا القسم انحذف من مكان ثاني وانت تأكد — ما انحفظ شي حتى ما يرجع. حدّثنا القائمة'
              : 'هذا القسم تغيّر من مكان ثاني وانت تأكد — ما انحفظ شي حتى ما نكتب فوق التغيير. راجع وحاول مرة ثانية');
            return;
          }
          await dbRequest(`categories/${encodeURIComponent(id)}`, 'PUT', payload, false, gen,
            ifMatch(freshCat.etag));
          if (!genOk(gen)) return;
          state.categories[id] = payload;
          if (modalGen === catModalGen) $('modal-cat').classList.add('hidden');
          renderDashboard();
          if (modalGen === catModalGen) finishEditorSave('modal-cat');
          toast('تم حفظ القسم ✓');
        } catch (err) {
          if (err && err.writeOutcomeUnknown) {
            toast('انقطع الاتصال أثناء الحفظ — نتيجته مو معروفة: ممكن انحفظ فعلاً. حدّثنا البيانات حتى تشوف الحقيقة');
            refreshAll().then(() => {
              if (state.editingCatId && hasOwn(state.categories, state.editingCatId)) {
                state.editingCatSnapshot = recordSnapshot(state.categories[state.editingCatId]);
                rebasedCatKey = state.editingCatId;
              }
            }).catch(() => {});
          } else handleDbError(err);
        } finally {
          adminBusyEnd('category-save');
          if (modalGen === catModalGen) {
            setModalCloseDisabled('modal-cat', false);
            setEditorFormDisabled('modal-cat', false);
            unlockBtn(saveBtn);
          }
        }
      });

      /* -------------------------------------------------------------------
         PURGE REJECTED SUGGESTIONS
         ------------------------------------------------------------------- */
      $('btn-purge-rejected').addEventListener('click', async (ev) => {
        // Capture the button now: ev.currentTarget is null once
        // dispatch ends, so unlocking via it after an await was
        // a no-op that left the button disabled.
        const purgeBtn = ev.currentTarget;
        if (!lockBtn(purgeBtn)) return;
        adminBusyStart('suggestion-purge'); // SW-reload guard for the multi-step delete
        const purgeUnlocks = [];
        const gen = sessionGen;
        try {
          const rejIds = Object.values(state.suggestions)
            .filter((s) => getSuggStatus(s) === 'rejected')
            .map((s) => s.id);
          if (!rejIds.length) return;
          // Lock every candidate card for the whole purge:
          // Convert/Delete/Return-to-new must not run on a card
          // being purged underneath it.
          for (const rid of rejIds) {
            const unlock = beginCardAction(`sugg:${rid}`, null);
            if (!unlock) {
              purgeUnlocks.forEach((u) => u());
              toast('أكو إجراء جارٍ على واحد من الاقتراحات المرفوضة — انتظر يخلص وحاول مجدداً');
              return;
            }
            purgeUnlocks.push(unlock);
          }
          renderSuggestionsList();
          if (!(await window.SullamDialog.confirm(`متأكد تريد حذف الاقتراحات المرفوضة المحمّلة (${rejIds.length}) نهائياً؟${suggestionsCapped ? ' تنبيه: التحميل محدود بأحدث الاقتراحات، فممكن أكو مرفوضة أقدم مو محمّلة ما راح تنمسح.' : ''}`, { danger: true }))) return;
          if (!genOk(gen)) return;
          // Conditional purge (rounds12-20): fresh-read each
          // candidate with its ETag; ANY read error aborts the
          // whole purge (a failed read is not "already gone"),
          // then each delete is If-Match conditional so a record
          // un-rejected/changed in the gap is spared, never
          // bulk-PATCHed away.
          const freshRows = [];
          for (let i = 0; i < rejIds.length; i += 20) {
            const batch = rejIds.slice(i, i + 20);
            const rows = await Promise.all(batch.map((id) =>
              readSuggestionFresh(id, gen)));
            if (!genOk(gen)) return;
            batch.forEach((id, j) => freshRows.push({ id, ...rows[j] }));
          }
          let spared = 0; let purged = 0; let vanished = 0;
          for (const row of freshRows) {
            if (!row.fresh) { delete state.suggestions[row.id]; vanished += 1; continue; }
            if (getSuggStatus(row.fresh) !== 'rejected') {
              // Re-read before writing back: the up-front snapshot
              // may predate another tab's delete/change.
              const again = await readSuggestionFresh(row.id, gen);
              if (!genOk(gen)) return;
              if (again.fresh) state.suggestions[row.id] = { ...again.fresh, id: row.id };
              else delete state.suggestions[row.id];
              spared += 1; continue;
            }
            const result = await deleteSuggestionConditional(row.id, 'rejected', gen);
            if (!genOk(gen)) return;
            if (result.status === 'ok') { delete state.suggestions[row.id]; purged += 1; }
            else if (result.status === 'vanished') { delete state.suggestions[row.id]; vanished += 1; }
            else {
              if (result.fresh) state.suggestions[row.id] = { ...result.fresh, id: row.id };
              spared += 1;
            }
          }
          renderDashboard();
          toast(purged
            ? `تم مسح ${purged} اقتراح مرفوض${spared ? ` — وانترك ${spared} تغيّرت حالته` : ''}${vanished ? ` — و${vanished} كان محذوف قبل` : ''}`
            : spared ? 'ماكو اقتراحات مرفوضة للمسح — تحدثت القائمة' : 'الاقتراحات المرفوضة انحذفت قبل');
        } catch (err) {
          // Partial progress must show: already-purged/spared rows
          // and counts re-render even on failure.
          if (genOk(gen)) renderDashboard();
          if (err && err.writeOutcomeUnknown) {
            toast('انقطع الاتصال أثناء المسح — نتيجته مو معروفة: ممكن انمسحت فعلاً. حدّث البيانات حتى تشوف الحقيقة');
            refreshAll().catch(() => {});
          } else handleDbError(err);
        } finally {
          purgeUnlocks.forEach((u) => u());
          adminBusyEnd('suggestion-purge'); unlockBtn(purgeBtn);
          if (genOk(gen)) renderSuggestionsList();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen()) return;
        [['modal-question', 'question-save'], ['modal-cat', 'category-save']].forEach(([id, reason]) => {
          const el = $(id);
          if (el && !el.classList.contains('hidden') && !(adminBusyCounts.get(reason) > 0)) {
            closeEditor(id); // confirms before discarding unsaved work
          }
        });
      });

      /* -------------------------------------------------------------------
         DELEGATED LIST ACTIONS (EDIT / DELETE / COPY / SUGGESTIONS)
         ------------------------------------------------------------------- */
      document.addEventListener('click', async (e) => {
        const gen = sessionGen;
        const closeId = e.target.closest('[data-close]')?.dataset.close;
        if (closeId) {
          const savingReason = closeId === 'modal-question' ? 'question-save'
            : closeId === 'modal-cat' ? 'category-save' : null;
          if (savingReason && (adminBusyCounts.get(savingReason) || 0) > 0) {
            toast('جارٍ الحفظ — انتظر يخلص قبل ما تسد المحرر');
            return;
          }
          await closeEditor(closeId); // dirty-confirm + focus restore
          return;
        }

        const showMore = e.target.closest('[data-show-more]');
        if (showMore) {
          const kind = showMore.dataset.showMore;
          if (hasOwn(renderLimits, kind)) {
            renderLimits[kind] += 100;
            if (kind === 'questions') renderQuestionsList();
            else if (kind === 'daily') renderDailyList();
            else if (kind === 'suggestions') renderSuggestionsList();
            else if (kind === 'players') renderPlayers();
            else if (kind === 'categories') renderCategoriesList();
            const next = document.querySelector(`[data-show-more="${kind}"]`);
            const listEl = { questions: 'list-questions', daily: 'list-daily',
              suggestions: 'list-suggestions', players: 'list-players',
              categories: 'list-categories' }[kind];
            const focusTarget = next
              || (listEl && $(listEl) && [...$(listEl).querySelectorAll('button:not([disabled])')].pop());
            if (focusTarget) { try { focusTarget.focus({ preventScroll: true }); } catch (e) {} }
          }
          return;
        }

        const suggFilterBtn = e.target.closest('[data-sugg-filter]');
        if (suggFilterBtn) {
          state.suggFilter = suggFilterBtn.dataset.suggFilter;
          renderLimits.suggestions = 100;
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
          adminBusyStart('question-delete'); // SW-reload guard (confirm + write)
          try {
            const snapshotQ = recordSnapshot(q); // v146 fresh re-check basis
            if (!(await window.SullamDialog.confirm(`حذف ${target === 'daily' ? 'سؤال تحدي اليوم' : 'السؤال الفردي'} «${id}»: "${cleanText(q.title || '')}" نهائياً؟`, { danger: true }))) return;
            if (!genOk(gen)) return;
            // v146 fresh re-check after confirm: never delete a
            // question that changed (or already vanished) while the
            // dialog sat open — that is not what was confirmed.
            const freshQ = await freshRecordCheck(
              `${target}/${encodeURIComponent(id)}`, id, snapshotQ, true, gen);
            if (!genOk(gen)) return;
            if (freshQ.status !== 'ok') {
              applyFreshRecord(target, id, freshQ);
              renderDashboard();
              toast(freshQ.status === 'vanished'
                ? 'هذا السؤال انحذف قبل من مكان ثاني — حدّثنا القائمة'
                : 'هذا السؤال تغيّر من مكان ثاني وانت تأكد — ما انحذف شي، حدّثنا القائمة وراجع قبل الحذف');
              return;
            }
            await dbRequest(`${target}/${encodeURIComponent(id)}`, 'DELETE', undefined, false, gen, ifMatch(freshQ.etag));
            if (!genOk(gen)) return;
            delete state[target][id];
            // Unlink loaded suggestions pointing at the deleted
            // question so re-conversion under a new id is not
            // blocked by a dangling convertedQuestionId.
            const linked = Object.values(state.suggestions)
              .filter((sg) => sg.convertedQuestionId === id);
            let unlinkFailed = 0;
            for (const sg of linked) {
              try {
                const marked = await writeSuggestionStatus(sg.id,
                  { convertedQuestionId: null }, null, gen);
                if (marked.status === 'ok') {
                  state.suggestions[sg.id] = { ...marked.fresh, id: sg.id };
                  delete state.suggestions[sg.id].convertedQuestionId;
                } else unlinkFailed += 1;
              } catch (e) { unlinkFailed += 1; }
              if (!genOk(gen)) return;
            }
            renderDashboard();
            toast(unlinkFailed
              ? `تم حذف السؤال — بس ${unlinkFailed} اقتراح بعده مرتبط بيه، إعادة تحويله ممكن تحتاج نفس الكود`
              : 'تم حذف السؤال');
          } catch (err) {
            if (err && err.writeOutcomeUnknown) {
              toast('انقطع الاتصال أثناء الكتابة — نتيجتها مو معروفة: ممكن انطبقت فعلاً. حدّثنا البيانات حتى تشوف الحقيقة');
              refreshAll().catch(() => {});
            } else handleDbError(err);
          } finally { adminBusyEnd('question-delete'); unlockBtn(delQ); }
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
          adminBusyStart('category-delete'); // SW-reload guard (confirm + write)
          try {
            const snapshotCat = recordSnapshot(c); // v146 fresh re-check basis
            const msg = (used + usedDaily) > 0
              ? `تنبيه: القسم «${id}» "${cleanText(c.name || '')}" مرتبط بـ ${used} سؤال و ${usedDaily} سؤال يومي! حذف القسم يخلي هاي الأسئلة بدون قسم. متأكد تريد حذفه؟`
              : `حذف القسم «${id}» "${cleanText(c.name || '')}" نهائياً؟`;
            if (!(await window.SullamDialog.confirm(msg, { danger: true }))) return;
            if (!genOk(gen)) return;
            // v146 fresh re-check after confirm: abort if the
            // category changed/vanished, or if the linked-question
            // counts the confirm quoted are no longer true.
            const freshCat = await freshRecordCheck(
              `categories/${encodeURIComponent(id)}`, id, snapshotCat, false, gen);
            if (!genOk(gen)) return;
            if (freshCat.status !== 'ok') {
              applyFreshRecord('categories', id, freshCat);
              renderDashboard();
              toast(freshCat.status === 'vanished'
                ? 'هذا القسم انحذف قبل من مكان ثاني — حدّثنا القائمة'
                : 'هذا القسم تغيّر من مكان ثاني وانت تأكد — ما انحذف شي، حدّثنا القائمة وراجع قبل الحذف');
              return;
            }
            const [freshQs, freshDaily] = await Promise.all([
              dbRequest('questions', 'GET', undefined, false, gen),
              dbRequest('daily', 'GET', undefined, false, gen),
            ]);
            if (!genOk(gen)) return;
            const freshQMap = normalizeMap(freshQs, true);
            const freshDailyMap = normalizeMap(freshDaily, true);
            const freshUsed = Object.values(freshQMap).filter((q) => q.category === id).length;
            const freshUsedDaily = Object.values(freshDailyMap).filter((q) => q.category === id).length;
            state.questions = freshQMap;
            state.daily = freshDailyMap;
            if (freshUsed !== used || freshUsedDaily !== usedDaily) {
              renderDashboard();
              toast(`تغيّر عدد الأسئلة المرتبطة بهذا القسم وانت تأكد (صار ${freshUsed} سؤال و ${freshUsedDaily} يومي) — ما انحذف شي، حدّثنا القائمة وراجع قبل الحذف`);
              return;
            }
            await dbRequest(`categories/${encodeURIComponent(id)}`, 'DELETE', undefined, false, gen, ifMatch(freshCat.etag));
            if (!genOk(gen)) return;
            delete state.categories[id];
            // A question created in this category between the
            // fresh count check and the DELETE is now orphaned:
            // detect it and restore the category (create-only)
            // rather than reporting plain success.
            try {
              const [pq2, pd2] = await Promise.all([
                dbRequest('questions', 'GET', undefined, false, gen),
                dbRequest('daily', 'GET', undefined, false, gen),
              ]);
              if (!genOk(gen)) return;
              state.questions = normalizeMap(pq2, true);
              state.daily = normalizeMap(pd2, true);
              const linkedNow = [...Object.values(state.questions), ...Object.values(state.daily)]
                .filter((q) => q.category === id).length;
              if (linkedNow > used + usedDaily) {
                const ghost = await dbRequest(`categories/${encodeURIComponent(id)}`,
                  'GET', undefined, false, gen, { wantEtag: true }).catch(() => null);
                let restored = false;
                if (ghost && !ghost.data) {
                  await dbRequest(`categories/${encodeURIComponent(id)}`, 'PUT',
                    { ...c, id }, false, gen, ifMatch(ghost.etag))
                    .then(() => { restored = true; }).catch(() => {});
                }
                if (restored) state.categories[id] = { ...c, id };
                renderDashboard();
                toast(restored
                  ? `رجّعنا القسم: انخلق سؤال بيه أثناء الحذف (${linkedNow} مرتبط هسة) — راجع الأسئلة المرتبطة قبل الحذف`
                  : `انحذف القسم، بس أكو ${linkedNow} سؤال مرتبط بيه صار يتيماً — أنشئ القسم من جديد أو عدّل الأسئلة`);
                return;
              }
            } catch (e) { /* best-effort verify */ }
            renderDashboard();
            toast('تم حذف القسم');
          } catch (err) {
            if (err && err.writeOutcomeUnknown) {
              toast('انقطع الاتصال أثناء الكتابة — نتيجتها مو معروفة: ممكن انطبقت فعلاً. حدّثنا البيانات حتى تشوف الحقيقة');
              refreshAll().catch(() => {});
            } else handleDbError(err);
          } finally { adminBusyEnd('category-delete'); unlockBtn(delCat); }
          return;
        }

        const useSugg = e.target.closest('[data-use-sugg]');
        if (useSugg) {
          if (!hasOwn(state.suggestions, useSugg.dataset.useSugg)) return;
          const s = state.suggestions[useSugg.dataset.useSugg];
          const unlockCard = beginCardAction(`sugg:${useSugg.dataset.useSugg}`, useSugg);
          if (!unlockCard) return; // another action on this suggestion is in flight (registry, survives re-render)
          try {
          const mappedItems = toSuggestionItems(s).map((name, idx) => ({
            rank: idx + 1,
            name,
            aliases: [],
            fact: '',
          }));
          openQuestionModal('questions', {
            id: '',
            // Pass the suggestion's category through untouched:
            // 'new_cat' (proposed new category) or a category
            // that no longer exists must reach the editor as a
            // flagged orphan requiring an admin pick (banner +
            // temp option in openQuestionModal), never silently
            // remapped to 'gen'. A real existing category
            // converts exactly as before.
            category: typeof s.category === 'string' ? s.category : '',
            title: s.title || '',
            lang: s.lang === 'en' ? 'en' : 'ar',
            items: mappedItems,
            validPool: [],
          }, s);
          } finally { unlockCard(); }
          return;
        }

        const statusBtn = e.target.closest('[data-status-sugg]');
        if (statusBtn) {
          const id = statusBtn.dataset.statusSugg;
          const nextStatus = statusBtn.dataset.status;
          if (!hasOwn(state.suggestions, id) || !genOk(gen)) return;
          // Lock the WHOLE card: Delete/Convert on this suggestion
          // must not run while the status change is in flight.
          const unlockCard = beginCardAction(`sugg:${id}`, statusBtn);
          if (!unlockCard) return;
          adminBusyStart('suggestion-status'); // SW-reload guard for the write
          try {
            // Fresh status check + ETag-conditional write: a stale
            // card must neither overwrite a status another admin/tab
            // just set nor resurrect a suggestion deleted meanwhile
            // as a ghost {status, reviewedAt}. A failed fresh read
            // throws to handleDbError and writes nothing.
            const listedStatus = getSuggStatus(state.suggestions[id]);
            const patch = { status: nextStatus, reviewedAt: { '.sv': 'timestamp' } };
            const result = await writeSuggestionStatus(id, patch, listedStatus, gen);
            if (!genOk(gen)) return;
            if (result.status === 'vanished') {
              delete state.suggestions[id];
              renderDashboard(); toast('هذا الاقتراح انحذف قبل'); return;
            }
            if (result.status === 'changed') {
              const freshStatus = getSuggStatus(result.fresh);
              state.suggestions[id] = { ...result.fresh, id };
              renderDashboard();
              toast(`حالة الاقتراح تغيرت من وقت ما انحملت القائمة (صارت: ${{ new: 'جديد', approved: 'معتمد ✓', rejected: 'مرفوض' }[freshStatus]}) — ما سوينا شي، حدّثنا القائمة`);
              return;
            }
            state.suggestions[id] = { ...result.fresh, id, status: nextStatus, reviewedAt: Date.now() };
            renderDashboard();
            toast(nextStatus === 'rejected' ? 'تم رفض الاقتراح' : nextStatus === 'approved' ? 'تم اعتماد الاقتراح ✓' : 'تم إرجاع الاقتراح إلى الجديدة');
          } catch (err) {
            if (err && err.writeOutcomeUnknown) {
              toast('انقطع الاتصال أثناء الكتابة — نتيجتها مو معروفة: ممكن انطبقت فعلاً. حدّثنا البيانات حتى تشوف الحقيقة');
              refreshAll().catch(() => {});
            } else handleDbError(err);
          } finally { adminBusyEnd('suggestion-status'); unlockCard(); }
          return;
        }

        const delSugg = e.target.closest('[data-del-sugg]');
        if (delSugg) {
          const id = delSugg.dataset.delSugg;
          if (!hasOwn(state.suggestions, id) || !genOk(gen)) return;
          // Lock the WHOLE card before the confirm dialog even
          // opens: status/convert on this suggestion must not run
          // while a delete is being confirmed or executed.
          const unlockCard = beginCardAction(`sugg:${id}`, delSugg);
          if (!unlockCard) return;
          adminBusyStart('suggestion-delete'); // SW-reload guard (confirm + write)
          try {
            const listedStatus = getSuggStatus(state.suggestions[id]);
            const statusLabel = (st) => ({ new: 'جديد', approved: 'معتمد ✓', rejected: 'مرفوض' }[st]);
            // Fresh status BEFORE confirming: deleting based on a
            // stale card could delete a suggestion another admin
            // just approved/converted. Abort + refresh instead.
            const pre = await readSuggestionFresh(id, gen);
            if (!genOk(gen)) return;
            if (!pre.fresh) {
              delete state.suggestions[id];
              renderDashboard(); toast('هذا الاقتراح انحذف قبل'); return;
            }
            if (getSuggStatus(pre.fresh) !== listedStatus) {
              state.suggestions[id] = { ...pre.fresh, id };
              renderDashboard();
              toast(`حالة الاقتراح تغيرت من وقت ما انحملت القائمة (صارت: ${statusLabel(getSuggStatus(pre.fresh))}) — ما انحذف شي، حدّثنا القائمة وراجع قبل الحذف`);
              return;
            }
            if (!(await window.SullamDialog.confirm(`حذف الاقتراح «${id}» نهائياً؟\nالعنوان: ${cleanText(pre.fresh.title || 'بدون عنوان')}\nبواسطة: ${cleanText(pre.fresh.author || 'بدون اسم')} (${cleanText(pre.fresh.authorUid || 'بدون UID')})\nالحالة: ${statusLabel(listedStatus)}`, { danger: true }))) return;
            if (!genOk(gen)) return;
            // Fresh status again after the dialog + ETag-conditional
            // DELETE: changed/vanished while confirming aborts, and
            // a delete landing in the read/write gap cannot be
            // undone or misreported as our success.
            const result = await deleteSuggestionConditional(id, listedStatus, gen);
            if (!genOk(gen)) return;
            if (result.status === 'vanished') {
              delete state.suggestions[id];
              renderDashboard(); toast('هذا الاقتراح انحذف قبل'); return;
            }
            if (result.status === 'changed') {
              state.suggestions[id] = { ...result.fresh, id };
              renderDashboard();
              toast(`حالة الاقتراح تغيرت وانت تأكد (صارت: ${statusLabel(getSuggStatus(result.fresh))}) — ما انحذف شي، حدّثنا القائمة وراجع قبل الحذف`);
              return;
            }
            delete state.suggestions[id];
            renderDashboard();
            toast('تم حذف الاقتراح');
          } catch (err) {
            if (err && err.writeOutcomeUnknown) {
              toast('انقطع الاتصال أثناء الكتابة — نتيجتها مو معروفة: ممكن انطبقت فعلاً. حدّثنا البيانات حتى تشوف الحقيقة');
              refreshAll().catch(() => {});
            } else handleDbError(err);
          } finally { adminBusyEnd('suggestion-delete'); unlockCard(); }
        }
      });

      /* -------------------------------------------------------------------
         SEED / IMPORT FROM ./data/*.json & EXPORT BACKUP
         ------------------------------------------------------------------- */
      // Returns { complete, coreComplete } or null when nothing was
      // downloaded. complete = everything incl. suggestions fresh;
      // coreComplete = categories/questions/daily fresh (what a
      // question import needs before writing). Callers that write
      // MUST abort when coreComplete is false — an incomplete/stale
      // backup never silently precedes a write.
      // Cross-tab write heartbeat (148): busy tracking is per-tab,
      // so tab B could export a "complete" backup mid-import in
      // tab A. Import/seed stamp localStorage while writing;
      // export refuses while another tab's stamp is fresh.
      const adminTabId = Math.random().toString(36).slice(2);
      // Per-tab stamp keys: a single shared slot let concurrent
      // imports overwrite/clear each other's stamp, so an export
      // could label a torn snapshot complete.
      function markCrossTabWrite() {
        try {
          localStorage.setItem(`sullam_admin_write_at:${adminTabId}`,
            JSON.stringify({ tab: adminTabId, at: Date.now() }));
        } catch (e) {}
      }
      function clearCrossTabWrite() {
        try { localStorage.removeItem(`sullam_admin_write_at:${adminTabId}`); } catch (e) {}
        try {
          const cur = JSON.parse(localStorage.getItem('sullam_admin_write_at') || 'null');
          if (cur && cur.tab === adminTabId) localStorage.removeItem('sullam_admin_write_at');
        } catch (e) {}
      }
      function otherTabWriting() {
        try {
          const fresh = (cur) => Boolean(cur && cur.tab !== adminTabId
            && Number.isFinite(cur.at) && Date.now() - cur.at < 30000);
          if (fresh(JSON.parse(localStorage.getItem('sullam_admin_write_at') || 'null'))) return true;
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key || !key.startsWith('sullam_admin_write_at:')) continue;
            if (key === `sullam_admin_write_at:${adminTabId}`) continue;
            let cur = null;
            try { cur = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
            if (fresh(cur)) return true;
            // Prune long-dead stamps so they cannot accumulate.
            if (cur && Number.isFinite(cur.at) && Date.now() - cur.at > 3600000) {
              try { localStorage.removeItem(key); } catch (e) {}
            }
          }
          return false;
        } catch (e) { return false; }
      }
      async function downloadBackup() {
        const gen0 = sessionGen;
        // Fetch FRESH data first: exporting the last-loaded snapshot
        // could silently omit changes made in another tab since.
        // Wait out any in-flight refresh, then refresh ourselves.
        while (refreshInFlight) {
          try { await refreshInFlight; } catch (e) { /* refreshAll reports its own errors */ }
        }
        if (gen0 !== sessionGen || !state.session) return null;
        const refreshed = await refreshAll();
        if (gen0 !== sessionGen || !state.session) return null;
        if (!bankEverLoaded) {
          toast('ما نزلت نسخة احتياطية: البيانات بعدها ما انحملت بنجاح — حدّث البيانات وحاول مجدداً');
          return null;
        }
        // Recheck busy immediately before the snapshot: a save /
        // import / delete that started during the refresh must not
        // be half-captured. (Our own callers' export/import holds
        // are the only allowed busy reasons.)
        if (otherTabWriting()) {
          toast('ما نزلت نسخة احتياطية: أكو استيراد/كتابة جارية بتبويب ثاني — انتظر تخلص وحاول مجدداً حتى تكون النسخة متسقة');
          return null;
        }
        const busyReasons = [...adminBusyCounts.entries()]
          .filter(([reason, n]) => n > 0
            && !['backup-export', 'json-import', 'seed-import', 'seed-confirm'].includes(reason))
          .map(([reason]) => reason);
        if (busyReasons.length) {
          toast('ما نزلت نسخة احتياطية: أكو عملية جارية هسة — انتظر تخلص وحاول مجدداً حتى تكون النسخة متسقة');
          return null;
        }
        const missing = [];
        if (corruptRecordsDropped > 0) missing.push('corrupt-records');
        if (suggestionsError) missing.push('suggestions');
        if (suggestionsCapped) missing.push('suggestions-capped');
        if (!refreshed || coreBankStale) missing.push('stale-core-bank');
        // Players are NOT in the snapshot: their load error must
        // not mark the backup incomplete (nor blame suggestions).
        const incomplete = missing.length > 0;
        const coreComplete = refreshed && !coreBankStale;
        const staleAgeSec = lastBankLoadedAt
          ? Math.max(0, Math.round((Date.now() - lastBankLoadedAt) / 1000)) : null;
        const snapshot = {
          formatVersion: 2,
          exportedAt: new Date().toISOString(),
          ...(incomplete ? { incomplete: true, missing } : {}),
          ...(staleAgeSec !== null && staleAgeSec > 120 ? { staleAgeSec } : {}),
          counts: {
            categories: Object.keys(state.categories).length,
            questions: Object.keys(state.questions).length,
            daily: Object.keys(state.daily).length,
            suggestions: Object.keys(state.suggestions).length,
            suggestionsCapped,
          },
          categories: state.categories,
          questions: state.questions,
          daily: state.daily,
          suggestions: state.suggestions,
        };
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = incomplete
          ? `sullam-backup-INCOMPLETE-${getBaghdadDate()}.json`
          : `sullam-backup-${getBaghdadDate()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        if (incomplete) {
          toast(!coreComplete
            ? `تنبيه: النسخة الاحتياطية ناقصة/قديمة (INCOMPLETE${staleAgeSec !== null ? `، عمر البيانات ${staleAgeSec} ثانية` : ''}) — آخر تحديث للبنك فشل، لا تعتمد عليها كنسخة كاملة`
            : `تنبيه: النسخة الاحتياطية ناقصة (INCOMPLETE: ${missing.join('، ')}) — الجزء الناقص مو كامل بالملف`);
        }
        return { complete: !incomplete, coreComplete };
      }

      /* -------------------------------------------------------------------
         JSON FILE IMPORT (v128): { questions: [...], daily: [...] }
         Merge-only: existing IDs / duplicate titles are skipped, never
         overwritten. Everything is validated before any write, a backup
         downloads first, and writes go in chunks of 50 with honest
         partial-failure reporting.
         ------------------------------------------------------------------- */
      const JSON_IMPORT_MAX_BYTES = 20 * 1024 * 1024; // a full backup must be re-importable
      const JSON_IMPORT_CHUNK = 50;
      const JSON_IMPORT_MAX_RECORDS = 5000;

      function jsonImportList(value) {
        if (Array.isArray(value)) return value;
        if (value && typeof value === 'object') {
          return Object.entries(value).map(([k, v]) =>
            (v && typeof v === 'object' && !Array.isArray(v) && !v.id) ? { ...v, id: k } : v);
        }
        return null;
      }

      // Strict string list: an array of strings, or one CSV string.
      // Numbers/objects/booleans are REJECTED (null), never coerced
      // via String(x) into "123" / "[object Object]".
      function strictStringList(v) {
        if (v == null) return [];
        if (typeof v === 'string') return splitCsv(cleanText(v));
        const arr = toArray(v);
        if (!Array.isArray(v) && !(v && typeof v === 'object')) return null;
        if (arr.some((x) => typeof x !== 'string')) return null;
        return arr.map((x) => cleanText(x).trim()).filter(Boolean);
      }
      // Bounded diagnostic value: a crafted file must not echo a
      // multi-MB id/key into status/DOM strings.
      const shortVal = (v) => cleanText(String(v ?? '')).slice(0, 60);
      const isPlainScalar = (v) =>
        typeof v === 'string' ? v.length <= 500
          : typeof v === 'number' ? Number.isFinite(v)
            : typeof v === 'boolean';
      // Unknown fields: safe scalars are preserved (backup restore
      // of editor-kept fields like source), anything else is
      // dropped WITH a warning — never silently, never raw objects.
      function collectUnknownFields(rec, known, label, warnings) {
        const extra = {};
        // Caps: at most 5 unknown scalar fields preserved per
        // record (a crafted file must not bloat the bank / public
        // categories node with megabytes of extra fields), at
        // most 100 keys scanned, warnings bounded.
        let preserved = 0; let dropped = 0; let scanned = 0;
        for (const k of Object.keys(rec)) {
          if (known.includes(k)) continue;
          scanned += 1;
          if (scanned > 100) { dropped += 1; continue; }
          if (preserved < 5 && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(k) && isPlainScalar(rec[k])) {
            extra[k] = typeof rec[k] === 'string' ? cleanText(rec[k]) : rec[k];
            preserved += 1;
          } else dropped += 1;
        }
        if (dropped && warnings.length < 200) {
          warnings.push(`${label}: ${dropped} حقل غير معروف انترك (الحد 5 حقول بسيطة محفوظة بكل سجل)`);
        }
        return extra;
      }

      // Validate + whitelist one pool. Returns { records, problems, warnings }.
      // records are clean copies safe to PATCH into RTDB.
      // allowedCategoryIds (seed/backup import): categories the file
      // itself brings count as existing, on top of the bank's.
      function validateJsonImportPool(list, pool, allowedCategoryIds = null) {
        const label = pool === 'daily' ? 'اليومي' : 'الفردي';
        const problems = [];
        const warnings = [];
        const records = [];
        const seenIds = new Set();
        const today = getBaghdadDate();
        list.forEach((rec, idx) => {
          const at = `${label} #${idx + 1}`;
          if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
            problems.push(`${at}: سجل غير صالح`); return;
          }
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)
              || ['__proto__', 'constructor', 'prototype'].includes(id.toLowerCase())) {
            problems.push(`${at}: معرّف غير صالح «${shortVal(rec.id)}»`); return;
          }
          if (seenIds.has(id.toLowerCase())) { problems.push(`${label}: معرّف مكرر (أو يختلف بحالة الأحرف بس) «${id}»`); return; }
          seenIds.add(id.toLowerCase());
          const title = typeof rec.title === 'string' ? cleanText(rec.title).trim() : '';
          if (!title || title.length > 200 || !/[\p{L}\p{N}]/u.test(title)) {
            problems.push(`${label} «${id}»: عنوان فارغ/طويل/بدون حروف أو أرقام`); return;
          }
          if (rec.lang != null && typeof rec.lang !== 'string') {
            problems.push(`${label} «${id}»: lang لازم نص`); return;
          }
          const rawLang = rec.lang == null ? '' : rec.lang.trim().toLowerCase();
          if (rawLang && rawLang !== 'ar' && rawLang !== 'en') {
            problems.push(`${label} «${id}»: لغة غير صالحة «${shortVal(rawLang)}»`); return;
          }
          const lang = rawLang || (/[\u0600-\u06FF]/.test(title) ? 'ar' : 'en');
          if (rawLang && (lang === 'ar') !== /[\u0600-\u06FF]/.test(title)) {
            warnings.push(`${label} «${id}»: اللغة المعلنة (${lang}) ما تطابق عنوان السؤال — راح ينحفظ مثل ما هو`);
          }
          if (rec.category != null && typeof rec.category !== 'string') {
            problems.push(`${label} «${id}»: category لازم نص`); return;
          }
          if (rec.category == null || (typeof rec.category === 'string' && !rec.category.trim())) {
            problems.push(`${label} «${id}»: category مفقود — لازم يحدد القسم صراحة (ما ينحط بـ gen تلقائياً)`);
            return;
          }
          const category = rec.category.trim();
          if (!/^[A-Za-z0-9_-]{1,40}$/.test(category) || category === 'new_cat') {
            problems.push(`${label} «${id}»: قسم غير صالح «${shortVal(category)}»`); return;
          }
          if (!Object.prototype.hasOwnProperty.call(state.categories, category)
              && !(allowedCategoryIds && allowedCategoryIds.has(category))) {
            // Orphaned question (its category was deleted): skip
            // with a warning instead of making the whole backup
            // un-importable. Create the category and re-import to
            // restore it (merge-only keeps that safe).
            warnings.push(`${label} «${id}»: قسمه «${shortVal(category)}» مو موجود — انترك هالمرة، أنشئ القسم وارجع استورد حتى يرجع`);
            return;
          }
          if (rec.mode != null && (typeof rec.mode !== 'string'
              || rec.mode !== (pool === 'daily' ? 'daily' : 'solo'))) {
            problems.push(`${label} «${id}»: mode ما يطابق مكانه بالملف`); return;
          }
          let difficulty;
          if (rec.difficulty != null && rec.difficulty !== '') {
            if (typeof rec.difficulty !== 'number' || !Number.isFinite(rec.difficulty)
                || rec.difficulty < -10 || rec.difficulty > 10) {
              problems.push(`${label} «${id}»: difficulty لازم رقم بين -10 و10`); return;
            }
            difficulty = rec.difficulty;
          }
          let difficultyLabel;
          if (rec.difficultyLabel != null && rec.difficultyLabel !== '') {
            if (typeof rec.difficultyLabel !== 'string'
                || !['easy', 'medium', 'hard'].includes(rec.difficultyLabel.trim().toLowerCase())) {
              problems.push(`${label} «${id}»: difficultyLabel غير صالح`); return;
            }
            difficultyLabel = rec.difficultyLabel.trim().toLowerCase();
          }
          let date;
          if (rec.date != null && rec.date !== '') {
            if (pool !== 'daily') {
              warnings.push(`${label} «${id}»: date على سؤال فردي انترك`);
            } else if (typeof rec.date !== 'string' || !isValidDateKey(rec.date.trim())) {
              problems.push(`${label} «${id}»: تاريخ غير صالح «${shortVal(rec.date)}»`); return;
            } else {
              date = rec.date.trim();
              if (date < today) {
                warnings.push(`${label} «${id}»: تاريخه ${date} بالماضي — لا ينجدول ولا يدخل الدوران`);
              }
            }
          }
          const rawItems = jsonImportList(rec.items);
          if (!rawItems || rawItems.length !== 10) {
            problems.push(`${label} «${id}»: لازم 10 إجابات بالضبط`); return;
          }
          const items = [];
          let itemProblem = '';
          rawItems.forEach((it, i) => {
            if (itemProblem) return;
            if (!it || typeof it !== 'object' || Array.isArray(it)) {
              itemProblem = `${label} «${id}»: إجابة #${i + 1} غير صالحة`; return;
            }
            const name = typeof it.name === 'string' ? cleanText(it.name).trim() : '';
            if (!name || name.length > 120) {
              itemProblem = `${label} «${id}»: إجابة #${i + 1} فارغة أو طويلة`; return;
            }
            const aliases = strictStringList(it.aliases);
            if (aliases === null || aliases.length > 20 || aliases.some((a) => a.length > 120)) {
              itemProblem = `${label} «${id}»: مرادفات إجابة #${i + 1} لازم نصوص (حد 20، كل واحد 120 حرف)`; return;
            }
            const aliasSep = listSeparatorProblem(aliases, `${label} «${id}» مرادفات إجابة #${i + 1}`);
            if (aliasSep) { itemProblem = aliasSep; return; }
            if (it.fact != null && typeof it.fact !== 'string') {
              itemProblem = `${label} «${id}»: معلومة إجابة #${i + 1} لازم نص`; return;
            }
            const fact = it.fact == null ? '' : cleanText(it.fact).trim();
            if (fact.length > 500) {
              itemProblem = `${label} «${id}»: معلومة إجابة #${i + 1} أطول من 500 حرف`; return;
            }
            if (it.rank != null && (typeof it.rank !== 'number' || !Number.isInteger(it.rank)
                || it.rank < 1 || it.rank > 10)) {
              itemProblem = `${label} «${id}»: rank إجابة #${i + 1} لازم رقم صحيح 1-10`; return;
            }
            const rank = it.rank == null ? i + 1 : it.rank;
            const extra = collectUnknownFields(it, ['rank', 'name', 'aliases', 'fact'],
              `${label} «${id}» إجابة #${i + 1}`, warnings);
            items.push({ ...extra, rank, name, aliases, fact });
          });
          if (itemProblem) { problems.push(itemProblem); return; }
          const collision = answerCollisionProblem(items, `${label} «${id}»`);
          if (collision) { problems.push(collision); return; }
          if (new Set(items.map((it) => it.rank)).size !== 10) {
            problems.push(`${label} «${id}»: rank مكرر بين الإجابات`); return;
          }
          items.sort((a, b) => a.rank - b.rank);
          items.forEach((it, i) => { it.rank = i + 1; });
          const validPool = strictStringList(rec.validPool);
          if (validPool === null || validPool.length > 200 || validPool.some((v) => v.length > 120)) {
            problems.push(`${label} «${id}»: validPool لازم نصوص (حد 200، كل واحد 120 حرف)`); return;
          }
          const poolSep = listSeparatorProblem(validPool, `${label} «${id}» validPool`);
          if (poolSep) { problems.push(poolSep); return; }
          const poolProblem = validPoolProblem(validPool, items, `${label} «${id}»`);
          if (poolProblem) { problems.push(poolProblem); return; }
          answerLeakWarnings(title, items).forEach((leak) => {
            warnings.push(`${label} «${id}»: تسريب إجابة — ${leak}`);
          });
          const extra = collectUnknownFields(rec,
            ['id', 'category', 'lang', 'title', 'items', 'validPool', 'difficulty', 'difficultyLabel', 'date', 'mode'],
            `${label} «${id}»`, warnings);
          const clean = { ...extra, id, category, lang, title, items, validPool };
          if (difficulty !== undefined) clean.difficulty = difficulty;
          else if (difficultyLabel) clean.difficulty = { easy: 1, medium: 2, hard: 3 }[difficultyLabel];
          if (difficultyLabel) clean.difficultyLabel = difficultyLabel;
          if (date) clean.date = date;
          records.push(clean);
        });
        return { records, problems, warnings };
      }

      // Backup categories: whitelist + sanitized icon. Invalid
      // categories are problems (questions may depend on them).
      function validateJsonImportCategories(list) {
        const problems = []; const warnings = []; const records = [];
        const seen = new Set();
        list.forEach((rec, idx) => {
          if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
            problems.push(`الأقسام #${idx + 1}: سجل غير صالح`); return;
          }
          const id = typeof rec.id === 'string' ? rec.id : '';
          if (!/^[a-z0-9_-]{1,40}$/.test(id)
              || ['__proto__', 'constructor', 'prototype', 'new_cat'].includes(id)) {
            problems.push(`الأقسام #${idx + 1}: معرّف غير صالح «${shortVal(rec.id)}»`); return;
          }
          if (seen.has(id)) { problems.push(`الأقسام: معرّف مكرر «${id}»`); return; }
          seen.add(id);
          const name = typeof rec.name === 'string' ? cleanText(rec.name).trim() : '';
          if (!name || name.length > 80 || !/[\p{L}\p{N}]/u.test(name)) { problems.push(`الأقسام «${id}»: اسم غير صالح`); return; }
          let color = rec.color == null || rec.color === '' ? 'var(--accent-2)'
            : typeof rec.color === 'string' ? rec.color.trim() : '';
          if (!['var(--accent)', 'var(--accent-2)', 'var(--brass)', 'var(--sage)'].includes(color)) {
            // Custom colours round-trip through the editor/export;
            // coerce like the game does instead of rejecting the
            // whole backup.
            warnings.push(`الأقسام «${id}»: لون غير معروف «${shortVal(color)}» تحوّل للون الافتراضي`);
            color = 'var(--accent-2)';
          }
          if (rec.icon != null && typeof rec.icon !== 'string') {
            problems.push(`الأقسام «${id}»: أيقونة لازم نص`); return;
          }
          const icon = sanitizeCategoryIcon(rec.icon || '');
          if (rec.icon && icon !== String(rec.icon).trim()) {
            warnings.push(`الأقسام «${id}»: الأيقونة اتنظفت لقائمة السماح`);
          }
          let order = idx + 1;
          if (rec.order != null) {
            if (typeof rec.order !== 'number' || !Number.isInteger(rec.order)
                || rec.order < 1 || rec.order > 999) {
              problems.push(`الأقسام «${id}»: ترتيب لازم رقم 1-999`); return;
            }
            order = rec.order;
          }
          const extra = collectUnknownFields(rec, ['id', 'name', 'color', 'icon', 'order'],
            `الأقسام «${id}»`, warnings);
          records.push({ ...extra, id, name, color, icon, order });
        });
        return { records, problems, warnings };
      }

      // Backup suggestions: strict whitelist; an invalid suggestion
      // is skipped with a warning (it must not block restoring the
      // question bank), never coerced from objects.
      function validateJsonImportSuggestions(list) {
        const warnings = []; const records = [];
        const seen = new Set();
        const strField = (v, max) => (typeof v === 'string' && cleanText(v).trim().length <= max)
          ? cleanText(v).trim() : null;
        list.forEach((rec, idx) => {
          const skip = (why) => warnings.push(`الاقتراحات #${idx + 1}: انترك (${why})`);
          if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { skip('سجل غير صالح'); return; }
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)
              || ['__proto__', 'constructor', 'prototype'].includes(id.toLowerCase())) { skip('معرّف غير صالح'); return; }
          if (seen.has(id)) { skip(`معرّف مكرر «${id}»`); return; }
          seen.add(id);
          const title = strField(rec.title, 200);
          if (!title) { skip(`«${id}» عنوان غير صالح`); return; }
          const clean = { id, title };
          const optStr = (key, max) => {
            if (rec[key] == null || rec[key] === '') return true;
            const v = strField(rec[key], max);
            if (v === null) return false;
            clean[key] = v; return true;
          };
          if (!optStr('category', 40) || !optStr('author', 60) || !optStr('authorUid', 128)
              || !optStr('note', 1000) || !optStr('answers', 2000)
              || !optStr('convertedQuestionId', 80)
              || !optStr('proposedCategory', 80) || !optStr('newCategory', 80)) {
            skip(`«${id}» حقل نصي غير صالح/طويل`); return;
          }
          if (clean.category && !/^[A-Za-z0-9_-]{1,40}$/.test(clean.category)) { skip(`«${id}» قسم غير صالح`); return; }
          if (rec.mode != null && rec.mode !== '') {
            if (rec.mode !== 'quick' && rec.mode !== 'top10') { skip(`«${id}» mode غير صالح`); return; }
            clean.mode = rec.mode;
          }
          if (rec.lang != null && rec.lang !== '') {
            if (rec.lang !== 'ar' && rec.lang !== 'en') { skip(`«${id}» lang غير صالح`); return; }
            clean.lang = rec.lang;
          }
          clean.status = ['new', 'approved', 'rejected'].includes(rec.status) ? rec.status : 'new';
          if (rec.items != null) {
            const items = strictStringList(rec.items);
            if (items === null || items.length > 10 || items.some((x) => x.length > 120)) {
              skip(`«${id}» items غير صالحة`); return;
            }
            if (items.length) clean.items = items;
          }
          ['createdAt', 'reviewedAt'].forEach((k) => {
            // Millisecond epoch within a sane window only; a
            // seconds/year-9999 value is corrupt, drop it.
            if (typeof rec[k] === 'number' && Number.isFinite(rec[k])
                && rec[k] >= Date.UTC(2000, 0, 1) && rec[k] <= Date.now() + 7 * 86400000) {
              clean[k] = Math.round(rec[k]);
            } else if (rec[k] != null) {
              warnings.push(`الاقتراحات «${id}»: ${k} غير صالح وانترك`);
            }
          });
          if (!clean.createdAt) clean.createdAt = Date.now();
          if (!clean.authorUid) clean.authorUid = 'restored-backup';
          if (!clean.category) clean.category = 'new_cat';
          records.push(clean);
        });
        return { records, warnings };
      }

      function parseJsonImportFile(root, allowedCategoryIds = null) {
        if (!bankEverLoaded) {
          return { problems: ['بيانات البنك بعدها ما انحملت — حدّث البيانات وحاول اختيار الملف مجدداً'], warnings: [] };
        }
        if (!root || typeof root !== 'object' || Array.isArray(root)) {
          return { problems: ['الملف لازم يكون كائن JSON بيه questions و/أو daily (أو نسخة احتياطية كاملة)'], warnings: [] };
        }
        const warnings = [];
        const knownRoot = ['questions', 'daily', 'categories', 'suggestions',
          'exportedAt', 'incomplete', 'missing', 'formatVersion', 'counts', 'staleAgeSec'];
        const unknownRoot = Object.keys(root).filter((k) => !knownRoot.includes(k));
        if (unknownRoot.length) {
          // A typo like "question" beside a valid daily array must
          // not silently drop the intended records.
          return { problems: [`حقول غير معروفة بالملف: ${unknownRoot.slice(0, 10).map(shortVal).join('، ')}${unknownRoot.length > 10 ? ` (+${unknownRoot.length - 10} بعد)` : ''} — تأكد من الصيغة`], warnings };
        }
        if (root.exportedAt != null
            && (typeof root.exportedAt !== 'string'
              || !Number.isFinite(Date.parse(root.exportedAt)))) {
          warnings.push('exportedAt بالملف غير صالح — انترك، وباقي السجلات تنفحص عادي');
        }
        if (root.incomplete) {
          const missing = Array.isArray(root.missing) ? root.missing.slice(0, 10).map(shortVal).join('، ') : '';
          if (Array.isArray(root.missing)
              && root.missing.some((m) => ['stale-core-bank'].includes(m))) {
            return { problems: ['هاي نسخة احتياطية ناقصة/قديمة (INCOMPLETE) من البنك نفسه — ما تنستورد. نزّل نسخة كاملة جديدة.'], warnings };
          }
          warnings.push(`الملف نسخة احتياطية ناقصة (INCOMPLETE${missing ? `: ${missing}` : ''}) — الاستيراد راح يضيف الموجود بالملف بس`);
        }
        const questions = root.questions == null ? [] : jsonImportList(root.questions);
        const daily = root.daily == null ? [] : jsonImportList(root.daily);
        const categories = root.categories == null ? [] : jsonImportList(root.categories);
        const suggestions = root.suggestions == null ? [] : jsonImportList(root.suggestions);
        if (!questions || !daily || !categories || !suggestions) {
          return { problems: ['questions و daily و categories و suggestions لازم يكونن قوائم (أو كائنات بمعرّفات)'], warnings };
        }
        const total = questions.length + daily.length + categories.length + suggestions.length;
        if (!total) return { problems: ['الملف ما بيه أي سجل'], warnings };
        if (total > JSON_IMPORT_MAX_RECORDS || categories.length > 200) {
          return { problems: [`الملف بيه ${total} سجل — الحد ${JSON_IMPORT_MAX_RECORDS} سجل (و200 قسم) بكل استيراد`], warnings };
        }
        const cats = validateJsonImportCategories(categories);
        warnings.push(...cats.warnings);
        const allowed = new Set([
          ...(allowedCategoryIds || []),
          ...cats.records.map((c) => c.id),
        ]);
        const q = validateJsonImportPool(questions, 'questions', allowed.size ? allowed : null);
        const d = validateJsonImportPool(daily, 'daily', allowed.size ? allowed : null);
        const sugg = validateJsonImportSuggestions(suggestions);
        warnings.push(...q.warnings, ...d.warnings, ...sugg.warnings);
        const problems = [...cats.problems, ...q.problems, ...d.problems];
        const dailyIds = new Set(d.records.map((r) => r.id.toLowerCase()));
        q.records.forEach((rec) => {
          if (dailyIds.has(rec.id.toLowerCase())) problems.push(`معرّف مكرر بين الفردي واليومي: «${rec.id}»`);
        });
        const seenDailySlots = new Map();
        d.records.forEach((rec) => {
          if (!rec.date) return;
          const slot = `${rec.date}|${rec.lang}`;
          if (seenDailySlots.has(slot)) {
            problems.push(`تحدي يومي مكرر لنفس التاريخ واللغة (${rec.date}، ${rec.lang === 'ar' ? 'عربي' : 'English'}): «${seenDailySlots.get(slot)}» و«${rec.id}»`);
          } else {
            seenDailySlots.set(slot, rec.id);
          }
        });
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
        // Imported suggestions keep file-supplied author/UID and
        // approved status (backup restore) — say so explicitly in
        // the confirm warnings, never silently.
        const approvedSugg = sugg.records.filter((r) => r.status === 'approved').length;
        const attributedSugg = sugg.records.filter((r) => r.authorUid && r.authorUid !== 'restored-backup').length;
        if (approvedSugg || attributedSugg) {
          warnings.push(`الاقتراحات المستوردة تحمل نسبتها وحالتها من الملف نفسه: ${attributedSugg} منسوبة لـ UID من الملف و${approvedSugg} بحالة «معتمد» — تأكد إن الملف موثوق`);
        }
        const validTotal = q.records.length + d.records.length
          + cats.records.length + sugg.records.length;
        if (!validTotal && !problems.length) {
          problems.push(`الملف ما بيه أي سجل صالح للاستيراد (${warnings.length} تحذير/سجل متروك) — راجع التحذيرات`);
        }
        return {
          questions: q.records, daily: d.records,
          categories: cats.records, suggestions: sugg.records,
          problems, warnings: warnings.slice(0, 500),
        };
      }

      function setJsonImportStatus(msg) {
        const el = $('json-import-status');
        if (el) el.textContent = msg || '';
      }

      $('json-import-file').addEventListener('change', async (ev) => {
        // v146 session+sequence guard: file.text() is async, so a
        // slow first file must not overwrite the pending/status of
        // a second file chosen after it, and a read finishing after
        // logout/re-login must not resurrect a pending import (or
        // its status/button) under the next session. Every select
        // bumps the sequence; login/logout clear pending and bump
        // it too (clearJsonImportPending).
        const gen = sessionGen;
        const seq = ++jsonImportSelectSeq;
        const stillCurrent = () => seq === jsonImportSelectSeq && genOk(gen);
        if (!genOk(gen)) { clearJsonImportPending(); return; }
        const file = ev.target.files && ev.target.files[0];
        jsonImportPending = null;
        adminBusySet('json-import-pending', false);
        $('btn-import-json').disabled = true;
        if (!file) { setJsonImportStatus(''); return; }
        if (file.size > JSON_IMPORT_MAX_BYTES) {
          ev.target.value = ''; // rejected selection must not linger in the input
          setJsonImportStatus('الملف أكبر من 20MB — ما انقرأ.');
          return;
        }
        adminBusyStart('json-import-select'); // reload must not lose the chosen file mid-read
        try {
          const text = await file.text();
          if (!stillCurrent()) return; // superseded select or session ended
          const parsed = parseJsonImportFile(JSON.parse(text));
          if (parsed.problems.length) {
            ev.target.value = ''; // invalid file: clear the selection (still current, checked above)
            setJsonImportStatus(`ما يصلح للاستيراد (${parsed.problems.length} مشكلة): ${parsed.problems.slice(0, 10).join('؛ ')}${parsed.problems.length > 10 ? ` (+${parsed.problems.length - 10})` : ''}`);
            return;
          }
          jsonImportPending = parsed;
          adminBusySet('json-import-pending', true); // pending file: SW reload would lose it
          $('btn-import-json').disabled = false;
          setJsonImportStatus(`جاهز: ${parsed.categories.length} قسم + ${parsed.questions.length} سؤال فردي + ${parsed.daily.length} تحدي يومي + ${parsed.suggestions.length} اقتراح. الموجود مسبقاً راح ينترك بدون استبدال.${parsed.warnings.length ? ` تحذيرات (${[...new Set(parsed.warnings)].length}): ${[...new Set(parsed.warnings)].slice(0, 5).join('؛ ')}` : ''}`);
        } catch (err) {
          if (!stillCurrent()) return; // a newer selection owns the input now — don't clear it
          ev.target.value = ''; // unreadable/invalid JSON: clear the selection
          setJsonImportStatus(err instanceof SyntaxError
            ? 'الملف مو JSON صالح (خطأ بصياغته) — ما انقرأ منه شي. تأكد إنه نسخة احتياطية/ملف استيراد صحيح وحاول مجدداً.'
            : 'تعذر قراءة الملف — تأكد إنه JSON صحيح.');
        } finally {
          adminBusyEnd('json-import-select');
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
        const existingIdsLower = new Set(
          [...Object.keys(state.questions || {}), ...Object.keys(state.daily || {})]
            .map((k) => k.toLowerCase()));
        const plan = { categories: [], questions: [], daily: [], suggestions: [] };
        const skippedDetails = [];
        const takenDailySlots = new Set(
          Object.values(state.daily || {})
            .filter((q) => q.date)
            .map((q) => `${q.date}|${questionLang(q)}`));
        (parsed.categories || []).forEach((rec) => {
          if (hasOwn(state.categories, rec.id)) {
            skippedDetails.push(`قسم «${rec.id}» موجود`);
          } else plan.categories.push(rec);
        });
        ['questions', 'daily'].forEach((pool) => {
          (parsed[pool] || []).forEach((rec) => {
            const slot = pool === 'daily' && rec.date ? `${rec.date}|${rec.lang}` : '';
            let reason = '';
            if (existingIdsLower.has(rec.id.toLowerCase())) reason = 'المعرّف موجود بالبنك';
            else if (existingTitles.has(normalizeTitle(rec.title))) reason = 'العنوان موجود بالبنك';
            else if (slot && takenDailySlots.has(slot)) reason = `موعد ${rec.date} (${rec.lang}) محجوز`;
            if (reason) {
              skippedDetails.push(`${pool === 'daily' ? 'يومي' : 'فردي'} «${rec.id}» ${cleanText(rec.title).slice(0, 40)}: ${reason}`);
              return;
            }
            if (slot) takenDailySlots.add(slot);
            plan[pool].push(rec);
          });
        });
        (parsed.suggestions || []).forEach((rec) => {
          // Loaded page only; freshImportConflict re-checks each
          // chunk against the server before writing.
          if (hasOwn(state.suggestions, rec.id)) {
            skippedDetails.push(`اقتراح «${rec.id}» موجود`);
          } else plan.suggestions.push(rec);
        });
        return { plan, skipped: skippedDetails.length, skippedDetails };
      }

      // Import-race revalidation, run IMMEDIATELY before each
      // chunk/job PATCH (JSON import chunks and seed jobs alike):
      // the plan was built from state that another tab/admin may
      // have changed since (during the confirm, the backup
      // download, or an earlier chunk) — a category deleted, or
      // an ID/title/Daily slot taken meanwhile, must not be
      // overwritten or orphaned by a merge-only PATCH. Fresh-reads
      // categories+questions+daily, syncs local state to them,
      // and returns a conflict description (caller aborts the
      // remaining writes and reports partial progress honestly)
      // or null when the chunk may proceed. A failed fresh read
      // throws — never PATCH blind. mergeOnly=false (seed
      // overwrite) may replace the SAME id in the SAME pool (what
      // the admin confirmed), but per chunk it still revalidates
      // cross-pool id collisions, titles owned by a different id,
      // and Daily slots owned by a different id (rounds12-20):
      // those were never part of the confirmed replacement.
      // (Residual: read→PATCH is not atomic, so a write landing
      // in that sub-second gap can still race; this narrows the
      // window from minutes to that gap.)
      // Conditional per-record import writes: a merge-only chunk
      // PATCH could overwrite a record created between the fresh
      // conflict read and the PATCH. Each record is PUT with
      // If-Match on the ETag just read (absent-record ETag for
      // merge-only), so a same-id record landing in the gap
      // answers 412 and is reported as a conflict, never
      // overwritten. Returns count written; throws with
      // err.importWritten / err.importConflict on failure.
      async function writeImportChunk(pool, records, gen, mergeOnly = true) {
        let written = 0;
        let firstError = null;
        for (let i = 0; i < records.length && !firstError; i += 10) {
          const batch = records.slice(i, i + 10);
          const results = await Promise.all(batch.map(async (rec) => {
            const path = `${pool}/${encodeURIComponent(rec.id)}`;
            const r = await dbRequest(path, 'GET', undefined, false, gen, { wantEtag: true });
            if (!genOk(gen)) throw new Error('NOT_SIGNED_IN');
            if (mergeOnly && r.data) {
              const err = new Error('IMPORT_CONFLICT');
              err.importConflict = `السجل «${rec.id}» انخلق بالبنك أثناء الاستيراد`;
              throw err;
            }
            try {
              await dbRequest(path, 'PUT', rec, false, gen, ifMatch(r.etag));
            } catch (e) {
              if (e && e.message === 'ETAG_MISMATCH') {
                const err = new Error('IMPORT_CONFLICT');
                err.importConflict = `السجل «${rec.id}» تغيّر/انخلق بالبنك أثناء الاستيراد`;
                throw err;
              }
              throw e;
            }
            return true;
          }).map((pr) => pr.then(() => null, (e) => e)));
          results.forEach((e) => { if (!e) written += 1; else if (!firstError) firstError = e; });
        }
        if (firstError) { firstError.importWritten = written; throw firstError; }
        return written;
      }
      async function freshImportConflict(records, pool, gen, mergeOnly = true) {
        if (pool === 'categories' && !mergeOnly) return null;
        if (pool === 'suggestions') {
          for (const rec of records) {
            const fresh = await dbRequest(`suggestions/${encodeURIComponent(rec.id)}`,
              'GET', undefined, false, gen);
            if (!genOk(gen)) throw new Error('NOT_SIGNED_IN');
            if (fresh) return `الاقتراح «${rec.id}» موجود أصلاً بالبنك`;
          }
          return null;
        }
        const [freshCatsRaw, freshQsRaw, freshDailyRaw] = await Promise.all([
          dbRequest('categories', 'GET', undefined, false, gen),
          dbRequest('questions', 'GET', undefined, false, gen),
          dbRequest('daily', 'GET', undefined, false, gen),
        ]);
        if (!genOk(gen)) throw new Error('NOT_SIGNED_IN');
        const freshCats = normalizeMap(freshCatsRaw, false);
        const freshQs = normalizeMap(freshQsRaw, true);
        const freshDaily = normalizeMap(freshDailyRaw, true);
        state.categories = freshCats;
        state.questions = freshQs;
        state.daily = freshDaily;
        if (pool === 'categories') {
          const hit = records.find((r) => hasOwn(freshCats, r.id));
          return hit ? `القسم «${hit.id}» موجود أصلاً بالبنك` : null;
        }
        // Owner-aware maps: overwrite may keep its own title/slot.
        const titleOwner = new Map(); // normalized title -> pool:id (lower)
        [['questions', freshQs], ['daily', freshDaily]].forEach(([poolName, m]) => {
          Object.values(m).forEach((q) => {
            const key = normalizeTitle(q.title);
            if (key && !titleOwner.has(key)) {
              titleOwner.set(key, `${poolName}:${String(q.id).toLowerCase()}`);
            }
          });
        });
        const slotOwner = new Map(); // date|lang -> daily id (lower)
        Object.values(freshDaily).filter((q) => q.date).forEach((q) => {
          const key = `${q.date}|${questionLang(q)}`;
          if (!slotOwner.has(key)) slotOwner.set(key, String(q.id).toLowerCase());
        });
        const ownPool = pool === 'daily' ? freshDaily : freshQs;
        const otherPool = pool === 'daily' ? freshQs : freshDaily;
        const otherIdsLower = new Set(Object.keys(otherPool).map((k) => k.toLowerCase()));
        const ownIdsLower = new Set(Object.keys(ownPool).map((k) => k.toLowerCase()));
        for (const rec of records) {
          if (!hasOwn(freshCats, rec.category)) {
            return `القسم «${String(rec.category)}» مو موجود بالبنك هسة`;
          }
          const idLower = rec.id.toLowerCase();
          // Cross-pool id collision blocks even seed overwrite.
          if (otherIdsLower.has(idLower)) {
            return `المعرّف «${rec.id}» مستخدم أصلاً بال${pool === 'daily' ? 'فردي' : 'يومي'}`;
          }
          if (mergeOnly && ownIdsLower.has(idLower)) {
            return `المعرّف «${rec.id}» مستخدم أصلاً بسؤال موجود بالبنك`;
          }
          const titleKey = normalizeTitle(rec.title);
          const owner = titleKey ? titleOwner.get(titleKey) : '';
          if (owner && owner !== `${pool}:${idLower}`) {
            return `عنوان «${String(rec.title || '').slice(0, 60)}» موجود أصلاً بسؤال بالبنك`;
          }
          if (pool === 'daily' && rec.date && !isValidDateKey(rec.date)) {
            return `تاريخ التحدي اليومي «${String(rec.date)}» غير صالح`;
          }
          if (pool === 'daily' && rec.date) {
            const slot = slotOwner.get(`${rec.date}|${questionLang(rec)}`);
            if (slot && slot !== idLower) {
              return `تاريخ التحدي اليومي ${rec.date} (${questionLang(rec) === 'ar' ? 'عربي' : 'English'}) محجوز أصلاً بسؤال ثاني`;
            }
          }
        }
        return null;
      }

      let jsonImporting = false;
      $('btn-import-json').addEventListener('click', async () => {
        if (jsonImporting || !jsonImportPending) return;
        const gen = sessionGen;
        const btn = $('btn-import-json');
        const fileInput = $('json-import-file');
        if (otherTabWriting()) {
          setJsonImportStatus('توقف الاستيراد، ما انكتب شي: أكو كتابة/استيراد جارٍ بتبويب ثاني — انتظر يخلص وحاول مجدداً.');
          return;
        }
        jsonImporting = true;
        adminBusyStart('json-import');
        markCrossTabWrite();
        const writeHeartbeat = setInterval(markCrossTabWrite, 10000);
        try {
          btn.disabled = true;
          fileInput.disabled = true;
          // v147: abort if the fresh-state load failed — planning
          // against stale state could overwrite/duplicate records.
          const refreshed = await refreshAll(); // fresh existing IDs/titles/categories
          if (!genOk(gen)) return;
          if (!refreshed) {
            setJsonImportStatus('توقف الاستيراد، ما انكتب شي: تعذر تحديث البيانات الحالية — حدّث وحاول مجدداً.');
            return;
          }
          // Re-validate against fresh categories, then split new vs skip.
          const parsed = parseJsonImportFile({
            questions: jsonImportPending.questions,
            daily: jsonImportPending.daily,
            categories: jsonImportPending.categories || [],
            suggestions: jsonImportPending.suggestions || [],
          });
          if (parsed.problems.length) {
            setJsonImportStatus(`توقف الاستيراد، ما انكتب شي: ${parsed.problems.slice(0, 10).join('؛ ')}`);
            return;
          }
          let { plan, skipped, skippedDetails } = buildJsonImportPlan(parsed);
          const poolCount = (pl) => pl.categories.length + pl.questions.length
            + pl.daily.length + pl.suggestions.length;
          const newCount = poolCount(plan);
          if (!newCount) {
            setJsonImportStatus(`كل سجلات الملف موجودة مسبقاً (${skipped} انترك: ${skippedDetails.slice(0, 5).join('؛ ')}) — ما انكتب شي.`);
            toast('كل سجلات الملف موجودة مسبقاً ✓');
            return;
          }
          // Dedupe warnings (pending + re-parse double-counted
          // them), leak warnings first, with explicit counts.
          const allWarnings = [...new Set([
            ...(jsonImportPending.warnings || []), ...parsed.warnings])]
            .sort((a, b) => (b.includes('تسريب') ? 1 : 0) - (a.includes('تسريب') ? 1 : 0));
          const leakCount = allWarnings.filter((w) => w.includes('تسريب')).length;
          const ok = await window.SullamDialog.confirm(
            `راح ينضاف ${newCount} سجل: ${plan.categories.length} قسم، ${plan.questions.length} سؤال فردي، ${plan.daily.length} تحدي يومي، ${plan.suggestions.length} اقتراح — وينترك ${skipped} موجود مسبقاً بدون استبدال${skippedDetails.length ? ` (${skippedDetails.slice(0, 5).join('؛ ')}${skippedDetails.length > 5 ? ` +${skippedDetails.length - 5}` : ''})` : ''}. تنزل نسخة احتياطية من بنك الأسئلة (أقسام/أسئلة/يومي) قبل الكتابة، وإذا تعذرت يتوقف الاستيراد.${allWarnings.length ? `\nتحذيرات (${allWarnings.length}${leakCount ? `، منها ${leakCount} تسريب إجابة` : ''}): ${allWarnings.slice(0, 5).join('؛ ')}${allWarnings.length > 5 ? ` (+${allWarnings.length - 5})` : ''}` : ''}\nمتأكد؟`);
          if (!ok || !genOk(gen)) return;

          // v137 re-plan after confirm: refresh + re-validate + rebuild
          // the plan against current state, intersected with what the
          // admin actually confirmed (never write more than confirmed,
          // never overwrite something added while the dialog was open).
          const confirmedIds = {
            categories: new Set(plan.categories.map((r) => r.id)),
            questions: new Set(plan.questions.map((r) => r.id)),
            daily: new Set(plan.daily.map((r) => r.id)),
            suggestions: new Set(plan.suggestions.map((r) => r.id)),
          };
          const refreshedAfterConfirm = await refreshAll();
          if (!genOk(gen)) return;
          if (!refreshedAfterConfirm) { // v147: same abort as pre-confirm
            setJsonImportStatus('توقف الاستيراد، ما انكتب شي: تعذر تحديث البيانات الحالية — حدّث وحاول مجدداً.');
            return;
          }
          const reparsed = parseJsonImportFile({
            questions: jsonImportPending.questions,
            daily: jsonImportPending.daily,
            categories: jsonImportPending.categories || [],
            suggestions: jsonImportPending.suggestions || [],
          });
          if (reparsed.problems.length) {
            setJsonImportStatus(`توقف الاستيراد، ما انكتب شي: ${reparsed.problems.slice(0, 10).join('؛ ')}`);
            return;
          }
          const replanned = buildJsonImportPlan(reparsed);
          plan = {
            categories: replanned.plan.categories.filter((r) => confirmedIds.categories.has(r.id)),
            questions: replanned.plan.questions.filter((r) => confirmedIds.questions.has(r.id)),
            daily: replanned.plan.daily.filter((r) => confirmedIds.daily.has(r.id)),
            suggestions: replanned.plan.suggestions.filter((r) => confirmedIds.suggestions.has(r.id)),
          };
          skipped += (confirmedIds.categories.size - plan.categories.length)
            + (confirmedIds.questions.size - plan.questions.length)
            + (confirmedIds.daily.size - plan.daily.length)
            + (confirmedIds.suggestions.size - plan.suggestions.length);
          if (!poolCount(plan)) {
            setJsonImportStatus(`كل السجلات صارت موجودة مسبقاً (${skipped} انترك) — ما انكتب شي.`);
            return;
          }

          const backup = await downloadBackup();
          if (!genOk(gen)) return;
          if (!backup || !backup.coreComplete) {
            setJsonImportStatus('توقف الاستيراد، ما انكتب شي: تعذر تنزيل نسخة احتياطية كاملة وحديثة من البنك قبل الكتابة — حدّث البيانات وحاول مجدداً.');
            return;
          }
          const done = { categories: 0, questions: 0, daily: 0, suggestions: 0 };
          const doneSummary = () => `أقسام ${done.categories}، فردي ${done.questions}، يومي ${done.daily}، اقتراحات ${done.suggestions}`;
          const remainingCount = () => poolCount(plan)
            - (done.categories + done.questions + done.daily + done.suggestions);
          for (const pool of ['categories', 'questions', 'daily', 'suggestions']) {
            for (let i = 0; i < plan[pool].length; i += JSON_IMPORT_CHUNK) {
              if (!genOk(gen)) return;
              const chunk = plan[pool].slice(i, i + JSON_IMPORT_CHUNK);
              let conflict = null;
              if (otherTabWriting()) conflict = 'أكو كتابة جارية بتبويب ثاني';
              try {
                // Revalidate against a FRESH read immediately
                // before this chunk's PATCH: a category deleted
                // or an ID/title/Daily slot taken since the plan
                // (confirm, backup, earlier chunks) aborts the
                // remaining import instead of overwriting it or
                // landing an orphan. The pending file is kept,
                // so a retry stays merge-only and safe.
                if (!conflict) conflict = await freshImportConflict(chunk, pool, gen);
                if (!genOk(gen)) return;
                if (!conflict) {
                  done[pool] += await writeImportChunk(pool, chunk, gen, true);
                  if (!genOk(gen)) return;
                  setJsonImportStatus(`دا يستورد… ${doneSummary()}`);
                }
              } catch (err) {
                if (!genOk(gen)) return; // stale session: don't touch the next session's UI
                if (err && Number.isFinite(err.importWritten)) done[pool] += err.importWritten;
                if (err && err.importConflict) {
                  setJsonImportStatus(`توقف الاستيراد حتى ما يكتب فوق بيانات موجودة بالبنك: انضاف ${doneSummary()}، وباقي ${remainingCount()} ما انكتب لأن ${err.importConflict}. الملف بعده جاهز — راجع وحاول مجدداً، وإعادة الاستيراد آمنة لأن الموجود ينترك.`);
                  toast('توقف الاستيراد بنصه بسبب تعارض ويا بيانات البنك — شوف الحالة يم زر الاستيراد');
                  await refreshAll().catch(() => {});
                  return;
                }
                // Outcome honesty: a timeout/network failure DURING
                // this chunk's PATCH (err.writeOutcomeUnknown, set
                // in dbRequest only once the write was actually
                // sent) may have been applied server-side before
                // the connection died — report it as unknown, not
                // "not written". A definitive HTTP error response,
                // or a failure before the PATCH was sent (fresh
                // re-read, token refresh), means this chunk was
                // not written. Either way re-import is safe:
                // merge-only skips whatever already landed.
                if (err && err.writeOutcomeUnknown) {
                  const notAttempted = Math.max(0, remainingCount() - (chunk.length - (err.importWritten || 0)));
                  setJsonImportStatus(`فشل بنص الاستيراد وانقطع الاتصال أثناء كتابة دفعة من ${chunk.length} سجل (${pool}): نتيجتها مو معروفة — ممكن انكتبت كلها أو جزء منها قبل الانقطاع. المؤكد قبلها: ${doneSummary()}، وباقي ${notAttempted} ما انحاول أصلاً. حدّث البيانات حتى تشوف شنو وصل فعلاً، وإعادة الاستيراد آمنة لأن الموجود ينترك بدون استبدال.`);
                } else {
                  setJsonImportStatus(`فشل بنص الاستيراد: انضاف ${doneSummary()} قبل الفشل، وباقي ${remainingCount()} ما انكتب. راجع النسخة الاحتياطية، وإعادة الاستيراد آمنة لأن الموجود ينترك.`);
                }
                toast('فشل الاستيراد بنصه — شوف الحالة يم زر الاستيراد');
                await refreshAll().catch(() => {});
                return;
              }
              if (conflict) {
                setJsonImportStatus(`توقف الاستيراد حتى ما يكتب فوق بيانات موجودة بالبنك: انضاف ${doneSummary()}، وباقي ${remainingCount()} ما انكتب لأن ${conflict}. الملف بعده جاهز — راجع وحاول مجدداً، وإعادة الاستيراد آمنة لأن الموجود ينترك.`);
                toast('توقف الاستيراد بنصه بسبب تعارض ويا بيانات البنك — شوف الحالة يم زر الاستيراد');
                if (genOk(gen)) await refreshAll().catch(() => {});
                return;
              }
            }
          }
          jsonImportPending = null;
          fileInput.value = '';
          setJsonImportStatus(`تم: انضاف ${doneSummary()}، وانترك ${skipped} موجود مسبقاً${skippedDetails.length ? ` (${skippedDetails.slice(0, 10).join('؛ ')}${skippedDetails.length > 10 ? ` +${skippedDetails.length - 10}` : ''})` : ''}.`);
          toast(`تم استيراد ${done.categories + done.questions + done.daily + done.suggestions} سجل جديد ✓`);
          await refreshAll();
        } catch (err) {
          handleDbError(err);
        } finally {
          // This operation's own guard/count always release, even
          // if the session ended mid-import — leaking them would
          // block every later import and pin the SW-reload guard.
          jsonImporting = false;
          clearInterval(writeHeartbeat);
          clearCrossTabWrite();
          adminBusyEnd('json-import');
          // UI + pending-file flag belong to the session that
          // started the import: a stale finally landing after
          // logout/re-login must not touch the next session's
          // button/input or its pending-file busy flag.
          if (gen === sessionGen) {
            // Pending file survives a failed/aborted import: keep
            // the busy flag up for it; cleared only when consumed.
            adminBusySet('json-import-pending', Boolean(jsonImportPending));
            fileInput.disabled = false;
            btn.disabled = !jsonImportPending;
          }
        }
      });

      let importing = false;
      async function importFromLocalData(overwrite = false) {
        if (importing) return;
        const gen = sessionGen;
        const importBtns = ['btn-import-merge', 'btn-import-overwrite']
          .map((id) => $(id)).filter(Boolean);
        if (otherTabWriting()) {
          toast('توقف الاستيراد، ما انكتب شي: أكو كتابة/استيراد جارٍ بتبويب ثاني — انتظر يخلص وحاول مجدداً.');
          return;
        }
        importing = true;
        adminBusyStart('seed-import');
        markCrossTabWrite();
        const seedHeartbeat = setInterval(markCrossTabWrite, 10000);
        try {
          importBtns.forEach((b) => { b.disabled = true; });
          // v147: abort if the fresh-state load failed — merge/
          // overwrite checks against stale state are unsafe.
          const refreshed = await refreshAll(); // fresh state so merge checks are not stale
          if (!genOk(gen)) return;
          if (!refreshed) {
            toast('توقف الاستيراد، ما انكتب شي: تعذر تحديث البيانات الحالية — حدّث وحاول مجدداً.');
            return;
          }
          // Seed fetches go through fetchTimeout with the JSON
          // parse inside the timeout window (consume callback):
          // a hung connection or a body that never finishes
          // streaming must not wedge the import (and its busy
          // flag) forever.
          const fetchSeedJson = (url) => fetchTimeout(url, { cache: 'no-store' }, 15000,
            async (res) => ({ ok: res.ok, data: res.ok ? await res.json() : null }));
          const [catRes, qRes, dRes, enRes] = await Promise.all([
            fetchSeedJson('./data/categories.json'),
            fetchSeedJson('./data/questions.json'),
            fetchSeedJson('./data/daily.json'),
            fetchSeedJson('./data/questions-en.json').catch(() => null),
          ]);
          if (!genOk(gen)) return;
          if (!catRes.ok || !qRes.ok || !dRes.ok) {
            throw new Error('تعذر قراءة ملفات data/ (تأكد إنك فاتح الصفحة من رابط الموقع)');
          }
          const catsArr = catRes.data;
          const qsArr = qRes.data;
          const dailyArr = dRes.data;
          let enWarning = '';
          if (enRes && enRes.ok) {
            if (Array.isArray(enRes.data) && Array.isArray(qsArr)) qsArr.push(...enRes.data);
            else if (!Array.isArray(enRes.data)) enWarning = 'ملف الأسئلة الإنجليزية مو قائمة — تم تجاهله.';
          } else {
            enWarning = 'تعذر تحميل الأسئلة الإنجليزية — تم تجاهلها.';
          }

          // Validate everything before any write, at full
          // JSON-import strength: seed records used to pass
          // through raw (any item count, uncapped titles, bad
          // lang/difficulty/validPool, duplicate titles, and
          // cross-pool IDs overwriting each other) in one giant
          // unchunked PATCH per collection. Now questions/daily
          // go through the same parseJsonImportFile validation
          // and whitelisting as a JSON file import (exactly 10
          // items, title/item/alias/fact/validPool caps, lang,
          // difficulty, category existence, duplicate IDs/titles
          // within and across pools, Daily date+language slots),
          // categories are whitelisted field by field, and the
          // writes below are chunked like the JSON import.
          // Buttons stay disabled in the page; this is defence in
          // depth so re-enabling them can never write raw data.
          const problems = [];
          [['الأقسام', catsArr], ['الأسئلة', qsArr], ['اليومي', dailyArr]]
            .forEach(([label, arr]) => {
              if (!Array.isArray(arr)) problems.push(`${label}: الملف مو قائمة`);
            });
          const cleanCats = [];
          const seenCatIds = new Set();
          if (Array.isArray(catsArr)) {
            catsArr.forEach((rec, idx) => {
              if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
                problems.push(`الأقسام #${idx + 1}: سجل غير صالح`); return;
              }
              // Category ids must match the RTDB rules exactly:
              // lowercase slug /^[a-z0-9_-]{1,40}$/ (an uppercase
              // seed id would be validation-denied at PATCH time,
              // possibly after earlier chunks already wrote).
              const id = typeof rec.id === 'string' ? rec.id : '';
              if (!/^[a-z0-9_-]{1,40}$/.test(id)
                  || ['__proto__', 'constructor', 'prototype'].includes(id)) {
                problems.push(`الأقسام #${idx + 1}: معرّف غير صالح «${shortVal(rec.id)}»`); return;
              }
              if (seenCatIds.has(id)) {
                problems.push(`الأقسام: معرّف مكرر «${id}»`); return;
              }
              seenCatIds.add(id);
              const name = typeof rec.name === 'string' ? rec.name.trim() : '';
              if (!name || rec.name.length > 80) {
                problems.push(`الأقسام «${id}»: اسم القسم لازم نص بين 1 و80 حرف`); return;
              }
              const color = rec.color == null || rec.color === ''
                ? 'var(--accent-2)' : String(rec.color).trim();
              if (!['var(--accent)', 'var(--accent-2)', 'var(--brass)', 'var(--sage)'].includes(color)) {
                problems.push(`الأقسام «${id}»: لون غير صالح «${shortVal(color)}»`); return;
              }
              if (rec.icon != null && typeof rec.icon !== 'string') {
                problems.push(`الأقسام «${id}»: أيقونة لازم نص`); return;
              }
              // Store only the attribute-allowlist sanitized form:
              // '</svg><details…>'-style injection can never land,
              // and valid icons with droppable attributes coerce
              // instead of rejecting the whole seed.
              const icon = sanitizeCategoryIcon(rec.icon || '');
              let order = idx + 1;
              if (rec.order != null) {
                order = Number(rec.order);
                if (!Number.isInteger(order) || order < 1 || order > 999) {
                  problems.push(`الأقسام «${id}»: ترتيب القسم لازم رقم بين 1 و999`); return;
                }
              }
              cleanCats.push({ id, name, color, icon, order });
            });
          }
          // Categories a seed question may reference: those the
          // seed itself brings (cleanCats, written first below)
          // plus those already in the bank. Anything else would
          // land as an orphan question.
          const seedCategoryIds = new Set([
            ...Object.keys(state.categories),
            ...cleanCats.map((c) => c.id),
          ]);
          // Seed-specific pre-checks the import validator would
          // soften: a seed record must name its category
          // explicitly (no silent 'gen' default), and redacted
          // records (no items — the current data/ files) abort
          // the whole import before any write.
          const seedPreCheck = (arr, label) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((rec, idx) => {
              if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return;
              const at = rec.id ? `${label} «${String(rec.id)}»` : `${label} #${idx + 1}`;
              if (typeof rec.category !== 'string' || !rec.category.trim()) {
                problems.push(`${at}: قسم مفقود — ملف data/ لازم يحدد القسم صراحة`);
              }
              const items = rec.items;
              if (!items || (Array.isArray(items) && !items.length)
                  || (typeof items === 'object' && !Object.keys(items).length)) {
                problems.push(`${at}: بدون إجابات (ملف محجوب) — الاستيراد موقوف حتى ما يمسح البنك`);
              }
            });
          };
          seedPreCheck(qsArr, 'الأسئلة');
          seedPreCheck(dailyArr, 'اليومي');
          let parsedSeed = { questions: [], daily: [], problems: [] };
          if (Array.isArray(qsArr) && Array.isArray(dailyArr)
              && (qsArr.length || dailyArr.length)) {
            parsedSeed = parseJsonImportFile(
              { questions: qsArr, daily: dailyArr }, seedCategoryIds);
            problems.push(...parsedSeed.problems);
          }
          if (problems.length) {
            toast(`تم إيقاف الاستيراد، ما انكتب شي: ${problems.slice(0, 10).join('؛ ')}${problems.length > 10 ? ` (+${problems.length - 10})` : ''}`);
            return;
          }

          const catRecords = cleanCats.filter((c) =>
            overwrite || !hasOwn(state.categories, c.id));
          let seedPlan;
          let seedSkipped = cleanCats.length - catRecords.length;
          if (!overwrite) {
            // Merge-only, exactly like JSON import: existing IDs
            // (either pool), duplicate titles and taken Daily
            // slots are skipped, never overwritten.
            const built = buildJsonImportPlan(parsedSeed);
            seedPlan = built.plan;
            seedSkipped += built.skipped;
          } else {
            seedPlan = { questions: parsedSeed.questions, daily: parsedSeed.daily };
            // Overwrite replaces same-pool records by design, but
            // must still never create a cross-pool twin ID, a
            // duplicate title against a DIFFERENT bank question,
            // or a second Daily question for a taken
            // date+language slot. Any of those aborts pre-write.
            const bankProblems = [];
            const titleOwner = new Map();
            ['questions', 'daily'].forEach((pool) => {
              Object.values(state[pool]).forEach((q) => {
                const norm = normalizeTitle(q.title);
                if (norm && !titleOwner.has(norm)) titleOwner.set(norm, `${pool}:${q.id}`);
              });
            });
            const dailySlotOwner = new Map(
              Object.values(state.daily).filter((q) => q.date)
                .map((q) => [`${q.date}|${questionLang(q)}`, q.id]));
            ['questions', 'daily'].forEach((pool) => {
              const other = pool === 'questions' ? 'daily' : 'questions';
              seedPlan[pool].forEach((rec) => {
                if (hasOwn(state[other], rec.id)) {
                  bankProblems.push(`المعرّف «${rec.id}» موجود أصلاً ب${other === 'daily' ? 'اليومي' : 'الفردي'} بالبنك — الاستبدال راح يخلق نسخة ثانية بنفس المعرّف`);
                }
                const owner = titleOwner.get(normalizeTitle(rec.title));
                if (owner && owner !== `${pool}:${rec.id}`) {
                  bankProblems.push(`عنوان «${String(rec.title).slice(0, 60)}» موجود أصلاً بسؤال ثاني بالبنك (${owner})`);
                }
                if (pool === 'daily' && rec.date) {
                  const slotOwner = dailySlotOwner.get(`${rec.date}|${rec.lang}`);
                  if (slotOwner && slotOwner !== rec.id) {
                    bankProblems.push(`تاريخ التحدي اليومي ${rec.date} (${rec.lang === 'ar' ? 'عربي' : 'English'}) محجوز أصلاً بسؤال «${slotOwner}» بالبنك`);
                  }
                }
              });
            });
            if (bankProblems.length) {
              toast(`تم إيقاف الاستيراد، ما انكتب شي: ${bankProblems.slice(0, 3).join('؛ ')}${bankProblems.length > 3 ? ` (+${bankProblems.length - 3})` : ''}`);
              return;
            }
          }

          // Chunked writes (JSON_IMPORT_CHUNK per PATCH, like the
          // JSON import) instead of one giant PATCH per
          // collection: a failure mid-way leaves a known,
          // reported prefix written, not an all-or-nothing blob
          // whose outcome a timeout makes unknowable.
          const jobs = [];
          const addJobs = (label, path, records) => {
            for (let i = 0; i < records.length; i += JSON_IMPORT_CHUNK) {
              jobs.push({ label, path, records: records.slice(i, i + JSON_IMPORT_CHUNK) });
            }
          };
          addJobs('الأقسام', 'categories', catRecords);
          addJobs('الأسئلة', 'questions', seedPlan.questions);
          addJobs('اليومي', 'daily', seedPlan.daily);

          if (!jobs.length) {
            toast('كل أسئلة data/ موجودة مسبقاً في Firebase ✓');
            return;
          }

          // Automatic backup of current DB state before writing anything.
          const seedBackup = await downloadBackup();
          if (!genOk(gen)) return;
          if (!seedBackup || !seedBackup.coreComplete) {
            toast('توقف الاستيراد، ما انكتب شي: تعذر تنزيل نسخة احتياطية كاملة وحديثة قبل الكتابة.');
            return;
          }
          if (enWarning) toast(enWarning);
          if (parsedSeed.warnings && parsedSeed.warnings.length) {
            toast(`تحذيرات استيراد data/ (${parsedSeed.warnings.length}): ${parsedSeed.warnings.slice(0, 3).join('؛ ')}`);
          }

          // Sequential chunk writes with honest reporting. Same
          // race shape as JSON import: revalidate against a
          // FRESH read immediately before each chunk's PATCH
          // (merge-only ID/title/slot + category existence;
          // overwrite still revalidates category existence) and
          // abort the remaining chunks on conflict rather than
          // overwriting a record another tab/admin just added or
          // landing a question in a deleted category.
          if (!genOk(gen)) return;
          const doneCounts = { categories: 0, questions: 0, daily: 0 };
          const doneSummary = () =>
            `أقسام ${doneCounts.categories}، أسئلة ${doneCounts.questions}، يومي ${doneCounts.daily}`;
          const remainingRecords = (fromIdx) => jobs.slice(fromIdx)
            .reduce((n, job) => n + job.records.length, 0);
          for (let jobIdx = 0; jobIdx < jobs.length; jobIdx++) {
            const { label, path, records } = jobs[jobIdx];
            if (!genOk(gen)) return;
            let conflict = otherTabWriting() ? 'أكو كتابة جارية بتبويب ثاني' : null;
            try {
              if (!conflict) conflict = await freshImportConflict(records, path, gen, !overwrite);
              if (!genOk(gen)) return;
              if (!conflict) {
                doneCounts[path] += await writeImportChunk(path, records, gen, !overwrite);
                if (!genOk(gen)) return;
              }
            } catch (err) {
              if (!genOk(gen)) return; // stale session: stay silent under the next login
              if (err && Number.isFinite(err.importWritten)) doneCounts[path] += err.importWritten;
              if (err && err.importConflict) {
                toast(`توقف الاستيراد حتى ما يكتب فوق بيانات موجودة بالبنك لأن ${err.importConflict}. اللي نجح قبلها: ${doneSummary()}. اللي ما انكتب: ${remainingRecords(jobIdx) - (err.importWritten || 0)} سجل. راجع النسخة الاحتياطية اللي نزلت وحاول مجدداً.`);
                await refreshAll().catch(() => {});
                return;
              }
              // Same outcome honesty as JSON import: a timeout/
              // network failure during this chunk's PATCH may
              // have applied it — never report it as not written.
              if (err && err.writeOutcomeUnknown) {
                toast(`فشل استيراد ${label} وانقطع الاتصال أثناء كتابة دفعة من ${records.length}: نتيجتها مو معروفة — ممكن انكتبت كلها أو جزء منها قبل الانقطاع. المؤكد قبلها: ${doneSummary()}. الباقي ${remainingRecords(jobIdx + 1)} ما انحاول أصلاً. حدّث البيانات حتى تشوف شنو وصل فعلاً، وراجع النسخة الاحتياطية اللي نزلت.`);
              } else {
                toast(`فشل استيراد ${label}. اللي نجح قبلها: ${doneSummary()}. اللي ما انكتب: ${remainingRecords(jobIdx)} سجل. راجع النسخة الاحتياطية اللي نزلت.`);
              }
              await refreshAll().catch(() => {});
              return;
            }
            if (conflict) {
              toast(`توقف الاستيراد حتى ما يكتب فوق بيانات موجودة بالبنك لأن ${conflict}. اللي نجح قبلها: ${doneSummary()}. اللي ما انكتب: ${remainingRecords(jobIdx)} سجل. راجع النسخة الاحتياطية اللي نزلت وحاول مجدداً.`);
              if (genOk(gen)) await refreshAll().catch(() => {});
              return;
            }
          }
          toast(`تم الاستيراد: ${doneSummary()}${seedSkipped ? `، وانترك ${seedSkipped} موجود مسبقاً` : ''} — ونزلت نسخة احتياطية قبل الاستيراد`);
          await refreshAll();
        } catch (err) {
          handleDbError(err);
        } finally {
          importing = false;
          clearInterval(seedHeartbeat);
          clearCrossTabWrite();
          adminBusyEnd('seed-import');
          importBtns.forEach((b) => { b.disabled = true; }); // stays disabled post-lock
        }
      }

      // First-run pointer (seed import from data/ is disabled
      // post-lock): go create the first category.
      $('btn-seed-now').addEventListener('click', () => { switchTab('categories'); openCategoryModal(null); });
      $('btn-import-merge').addEventListener('click', () => importFromLocalData(false));
      $('btn-import-overwrite').addEventListener('click', async () => {
        adminBusyStart('seed-confirm');
        try {
          if (await window.SullamDialog.confirm('تحذير: راح يستبدل أي سؤال يحمل نفس الكود بنسخته الأصلية داخل data/. متأكد؟', { danger: true })) {
            await importFromLocalData(true);
          }
        } finally { adminBusyEnd('seed-confirm'); }
      });

      $('btn-export-json').addEventListener('click', async (ev) => {
        // Capture the button now (ev.currentTarget is null after
        // dispatch, so unlocking via it after the await was a
        // no-op) and hold the SW-reload busy flag for the whole
        // export: downloadBackup may wait on an in-flight
        // refresh, and a controllerchange reload landing during
        // that wait would lose the download entirely.
        const exportBtn = ev.currentTarget;
        if (!lockBtn(exportBtn)) return;
        adminBusyStart('backup-export');
        try {
          // Any in-flight write (import, save, delete, player
          // action) blocks export: a snapshot taken mid-write is
          // neither the before nor the after state.
          const busyWrite = [...adminBusyCounts.entries()]
            .some(([reason, n]) => reason !== 'backup-export' && n > 0);
          if (busyWrite) {
            toast('ما نزلت نسخة احتياطية: أكو عملية كتابة دا تشتغل هسة — انتظر تخلص وحاول مجدداً');
            return;
          }
          // Success toast only for a complete backup; incomplete /
          // aborted exports already toasted their warning inside.
          const result = await downloadBackup();
          if (result && result.complete) toast('تم تحميل النسخة الاحتياطية الكاملة ✓');
        } finally { adminBusyEnd('backup-export'); unlockBtn(exportBtn); }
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
      if (saved && logoutStampKillsSession(saved)) {
        // Explicit logout in another tab (possibly while this
        // duplicate was discarded) wins over the restored copy.
        saveSession(null);
        showLogin();
        toast('تم تسجيل الخروج من تبويب ثاني');
      } else if (saved && (!saved.lastActivityAt || Date.now() - Number(saved.lastActivityAt) > IDLE_MS)) { // v120: no timestamp = unknown age, discard
        saveSession(null); // idle-expired while tab was closed/restored
        showLogin();
        toast('انتهت الجلسة بسبب عدم النشاط — سجّل الدخول مجدداً');
      } else if (saved) {
        state.session = saved;
        verifiedAdmin = false; // restored != verified: re-probe below
        lastActivityAt = Number(saved.lastActivityAt) || Date.now();
        // Anchor to the last verified activity, not to this restore:
        // reloading must not grant a fresh 30min unverified window.
        unverifiedSince = lastActivityAt;
        armIdleTimer();
        // Restored session: verify admin access BEFORE rendering
        // the dashboard shell (a stored non-admin session must not
        // re-enter it on every reload).
        showLogin();
        setLoginVerifying(true);
        const bootGen = sessionGen;
        verifyAdminAccess(bootGen).then((isAdmin) => {
          if (bootGen === sessionGen) setLoginVerifying(false);
          if (bootGen !== sessionGen || !state.session) return;
          if (isAdmin === false) { rejectNonAdminSession(); return; }
          if (isAdmin === null) {
            const errEl = $('login-error');
            if (errEl) {
              errEl.textContent = 'تعذر التحقق من صلاحية الأدمن بسبب الاتصال — ما انفتحت اللوحة. سجّل الدخول مجدداً.';
              errEl.classList.remove('hidden');
            }
            return;
          }
          showDashboard();
        }).catch(() => { if (bootGen === sessionGen) showLogin(); });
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
      // Exact identity for confirm dialogs: display name alone is
      // not unique and is player-spoofable, so every irreversible
      // confirm names @username + email/provider + full UID.
      function playerIdentity(uid, pl) {
        const p = pl && typeof pl === 'object' ? pl : {};
        return [
          `اللاعب: ${cleanText(p.name || 'بدون اسم')}${p.username ? ` (@${cleanText(p.username)})` : ''}`,
          `الحساب: ${cleanText(p.email || 'ضيف بدون إيميل')} · الدخول: ${cleanText(p.provider || '-')}`,
          `UID: ${cleanText(uid)}`,
        ].join('\n');
      }
      const isCorruptPlayer = (raw) => !raw || typeof raw !== 'object' || Array.isArray(raw);
      const effectiveBanned = (uid, pl) =>
        Boolean(pl && pl.banned) || Boolean(bannedUidSet && bannedUidSet.has(uid));
      // Delete a player's board rows (current periods + golden).
      // Returns { denied, unknown } labels so the UI never lies:
      // a timeout-unknown delete is not a denial and not a success.
      async function cleanupPlayerBoards(uid, gen, capturedKeys = null) {
        // Captured (pre-confirm) + current periods: a confirm
        // spanning Baghdad midnight/week rollover must not miss
        // the just-ended period's rows.
        const periods = [baghdadKeys()];
        if (capturedKeys) periods.push(capturedKeys);
        const seenPaths = new Set();
        const targets = [[`leaderboardGolden/${encodeURIComponent(uid)}`, 'الذهبية']];
        periods.forEach((k) => {
          [[`leaderboardDaily/${k.day}/${encodeURIComponent(uid)}`, 'اليومية'],
           [`leaderboardWeekly/${k.week}/${encodeURIComponent(uid)}`, 'الأسبوعية'],
           [`leaderboardChallenge/${k.windowId}/${encodeURIComponent(uid)}`, 'تحدي اليوم']]
            .forEach(([path, label]) => {
              if (!seenPaths.has(path)) { seenPaths.add(path); targets.push([path, label]); }
            });
        });
        const denied = [];
        const unknown = [];
        for (const [path, label] of targets) {
          if (!genOk(gen)) break;
          try { await dbRequest(path, 'DELETE', undefined, false, gen); }
          catch (e) {
            if (!genOk(gen)) break;
            if (e && e.writeOutcomeUnknown) unknown.push(label);
            else denied.push(label);
          }
        }
        return { denied, unknown };
      }
      function boardCleanupNote(result) {
        const notes = [];
        if (result.denied.length) notes.push(`ما انحذف من لوحات: ${result.denied.join('، ')}`);
        if (result.unknown.length) notes.push(`حذف لوحات ${result.unknown.join('، ')} نتيجته مو معروفة (انقطع الاتصال) — حدّث وتحقق`);
        return notes;
      }
      // Orphan-claim cleanup only (player already gone). Returns
      // 'none'|'deleted'|'not-owner'|'failed'|'unknown'.
      // Candidate claim keys: stored usernameKey AND the canonical
      // key of username/name (missing/mismatched usernameKey must
      // not leave the real claim orphaned and the name locked).
      function claimCandidateKeys(pl) {
        const keys = [];
        const stored = String((pl && pl.usernameKey) || '');
        if (stored) keys.push(stored);
        const expected = expectedUsernameKey((pl && (pl.username || pl.name)) || '');
        if (expected && !keys.includes(expected)) keys.push(expected);
        return keys;
      }
      async function deleteUsernameClaim(pl, uid, gen) {
        const keys = claimCandidateKeys(pl || {});
        // A uid may own a second claim (rename/pending-release).
        // Enumerate via the reverse index when rules let admin
        // read it; when they do not, say so instead of implying
        // the name was fully freed.
        let enumFailed = false;
        try {
          const owned = await dbRequest(`usernameOwner/${encodeURIComponent(uid)}`,
            'GET', undefined, false, gen);
          if (owned && typeof owned === 'object') {
            Object.keys(owned).forEach((k) => { if (!keys.includes(k)) keys.push(k); });
          }
        } catch (e) { enumFailed = true; }
        const suffix = enumFailed ? '-unenumerated' : '';
        if (!keys.length) {
          try {
            await dbRequest(`usernameOwner/${encodeURIComponent(uid)}`,
              'DELETE', undefined, false, gen);
          } catch (e) { return 'failed-owner-index' + suffix; }
          return 'none' + suffix;
        }
        let deletedAny = false; let sawOtherOwner = false;
        for (const key of keys) {
          try {
            // ETag-conditional delete: only lands if the claim
            // still holds exactly the value we read (owner = uid).
            // A claim released and re-claimed by a NEW owner in
            // the gap answers 412 and is never deleted.
            const r = await dbRequest(`usernames/${encodeURIComponent(key)}`,
              'GET', undefined, false, gen, { wantEtag: true });
            if (!genOk(gen)) return 'failed' + suffix;
            const owner = r && r.data;
            const ownerUid = owner && typeof owner === 'object' ? (owner.uid || owner.value) : owner;
            if (ownerUid !== uid) { if (ownerUid) sawOtherOwner = true; continue; }
            await dbRequest(`usernames/${encodeURIComponent(key)}`, 'DELETE',
              undefined, false, gen, ifMatch(r.etag));
            deletedAny = true;
          } catch (e) {
            if (e && e.message === 'ETAG_MISMATCH') { sawOtherOwner = true; continue; }
            return (e && e.writeOutcomeUnknown ? 'unknown' : 'failed') + suffix;
          }
        }
        // Remove the reverse index node itself: leaving it keeps
        // the name key tied to the deleted account forever.
        try {
          await dbRequest(`usernameOwner/${encodeURIComponent(uid)}`,
            'DELETE', undefined, false, gen);
        } catch (e) { return (deletedAny ? 'deleted' : 'failed') + '-owner-index' + suffix; }
        if (deletedAny) return 'deleted' + suffix;
        return (sawOtherOwner ? 'not-owner' : 'none') + suffix;
      }
      // Erasure helpers (player delete): suggestions attributed to
      // the uid, historical board rows across all periods, and
      // dailyClaims across all windows. Exact-uid matches only;
      // failures are reported, never silently claimed complete.
      // Snapshot erasure targets BEFORE deleting the player, so
      // the sweep cannot wipe data a rebuilt profile creates
      // while it runs. Best-effort: a failed capture falls back
      // to listing at sweep time (recreated-profile guard still
      // applies between stages).
      async function captureErasureTargets(uid, gen) {
        const periods = {};
        let suggIds = null;
        await Promise.all([
          ...['leaderboardDaily', 'leaderboardWeekly', 'leaderboardChallenge', 'dailyClaims']
            .map(async (node) => {
              try {
                const rows = await dbRequest(node, 'GET', undefined, false, gen, { query: 'shallow=true' });
                periods[node] = rows && typeof rows === 'object' ? Object.keys(rows) : [];
              } catch (e) { /* fall back to sweep-time listing */ }
            }),
          (async () => {
            try {
              const rows = await dbRequest('suggestions', 'GET', undefined, false, gen, {
                query: `orderBy=${encodeURIComponent('"authorUid"')}&equalTo=${encodeURIComponent(JSON.stringify(String(uid)))}`,
              });
              suggIds = rows && typeof rows === 'object' && !Array.isArray(rows)
                ? Object.keys(rows).filter((id) => rows[id] && rows[id].authorUid === uid) : [];
            } catch (e) { /* fall back */ }
          })(),
        ]);
        return { periods, suggIds };
      }
      async function profileReappeared(uid, gen) {
        try {
          const fresh = await dbRequest(`players/${encodeURIComponent(uid)}`,
            'GET', undefined, false, gen);
          return Boolean(fresh && typeof fresh === 'object' && !Array.isArray(fresh)
            && (fresh.name || fresh.username || fresh.email || fresh.provider));
        } catch (e) { return false; }
      }
      async function erasePlayerSuggestions(uid, gen, onlyIds = null) {
        let rows;
        try {
          rows = await dbRequest('suggestions', 'GET', undefined, false, gen, {
            query: `orderBy=${encodeURIComponent('"authorUid"')}&equalTo=${encodeURIComponent(JSON.stringify(String(uid)))}`,
          });
        } catch (e) { return { deleted: 0, failed: true }; }
        let ids = rows && typeof rows === 'object' && !Array.isArray(rows)
          ? Object.keys(rows).filter((id) => rows[id] && rows[id].authorUid === uid) : [];
        // Only ids captured BEFORE the player delete: a suggestion
        // submitted by a rebuilt profile during the sweep is new
        // data, not part of the confirmed erasure.
        if (Array.isArray(onlyIds)) ids = ids.filter((id) => onlyIds.includes(id));
        let deleted = 0; let failed = false;
        for (let i = 0; i < ids.length; i += 20) {
          const batch = ids.slice(i, i + 20);
          const results = await Promise.all(batch.map(async (id) => {
            try {
              const r = await readSuggestionFresh(id, gen);
              if (!r.fresh || r.fresh.authorUid !== uid) return 'skip';
              await dbRequest(`suggestions/${encodeURIComponent(id)}`, 'DELETE',
                undefined, false, gen, ifMatch(r.etag));
              delete state.suggestions[id];
              return 'ok';
            } catch (e) { return 'fail'; }
          }));
          if (!genOk(gen)) return { deleted, failed: true };
          deleted += results.filter((x) => x === 'ok').length;
          if (results.includes('fail')) failed = true;
        }
        return { deleted, failed };
      }
      async function erasePlayerPeriodRows(uid, gen, capturedPeriods = null) {
        // Shallow-list period keys, then delete uid's row in each.
        const nodes = ['leaderboardDaily', 'leaderboardWeekly', 'leaderboardChallenge', 'dailyClaims'];
        let deleted = 0; let failed = false; let truncated = false;
        for (const node of nodes) {
          let periods;
          if (capturedPeriods && Array.isArray(capturedPeriods[node])) {
            periods = Object.fromEntries(capturedPeriods[node].map((k) => [k, true]));
          } else {
            try {
              periods = await dbRequest(node, 'GET', undefined, false, gen, { query: 'shallow=true' });
            } catch (e) { failed = true; continue; }
          }
          if (!genOk(gen)) return { deleted, failed: true, truncated };
          const keys = periods && typeof periods === 'object' ? Object.keys(periods) : [];
          // No 1000 cap: sweep every listed period in batches, or
          // rows beyond the slice stay un-erasable forever.
          const use = keys;
          for (let i = 0; i < use.length; i += 20) {
            const batch = use.slice(i, i + 20);
            const results = await Promise.all(batch.map(async (period) => {
              try {
                await dbRequest(`${node}/${encodeURIComponent(period)}/${encodeURIComponent(uid)}`,
                  'DELETE', undefined, false, gen);
                return 'ok';
              } catch (e) { return 'fail'; }
            }));
            if (!genOk(gen)) return { deleted, failed: true, truncated };
            deleted += results.filter((x) => x === 'ok').length;
            if (results.includes('fail')) failed = true;
          }
        }
        return { deleted, failed, truncated };
      }
      function claimFailureNote(status) {
        const base = String(status || '').replace(/-unenumerated$/, '');
        const notes = [];
        if (base === 'failed') notes.push('حجز الاسم ما انحذف');
        if (base === 'unknown') notes.push('حذف حجز الاسم نتيجته مو معروفة (انقطع الاتصال)');
        if (base === 'not-owner') notes.push('حجز الاسم مو باسم هذا اللاعب فما انمس');
        if (String(status || '').endsWith('-unenumerated')) {
          notes.push('ما قدرنا نتحقق من حجز اسم ثاني لهذا الحساب (القواعد ما تسمح بقراءة فهرس الأسماء) — ممكن اسم قديم بعده محجوز');
        }
        return notes.join('؛ ');
      }
      // Fresh whole-player identity: name, username, usernameKey,
      // email AND provider must all match the listed card — any
      // change means this is not the account the admin saw.
      async function freshPlayerIdentity(uid, listed, gen, expectedProvider) {
        const r = await dbRequest(`players/${encodeURIComponent(uid)}`,
          'GET', undefined, false, gen, { wantEtag: true });
        const fresh = r && r.data;
        const etag = (r && r.etag) || null;
        if (!genOk(gen)) return { status: 'stale-session', fresh: null, etag };
        if (isCorruptPlayer(fresh)) return { status: 'vanished', fresh: null, etag };
        const fields = ['name', 'username', 'usernameKey', 'email', 'provider'];
        if (fields.some((f) => String(fresh[f] || '') !== String(listed[f] || ''))
            || (expectedProvider && String(fresh.provider || '') !== expectedProvider)) {
          return { status: 'changed', fresh, etag };
        }
        return { status: 'ok', fresh, etag };
      }
      // Tombstone read WITH its ETag: ban/unban writes are
      // conditional on this exact version (If-Match), so a
      // concurrent ban/unban in the gap answers 412 instead of
      // being silently overwritten by a stale card's write.
      async function freshTombstoneRecord(uid, gen) {
        const r = await dbRequest(`bannedUids/${encodeURIComponent(uid)}`,
          'GET', undefined, false, gen, { wantEtag: true });
        return { banned: Boolean(r && r.data === true), etag: (r && r.etag) || null };
      }
      async function freshTombstone(uid, gen) {
        return (await freshTombstoneRecord(uid, gen)).banned;
      }
      // Mirror of multiplayer.js usernameKey() for mismatch flagging:
      // stored usernameKey must equal the canonical key of username.
      // Charset is the RULES charset (database.rules.json usernameKey
      // + worker USERNAME_KEY_RULES_RE), narrower than the client
      // NAME_KEY_CHARSET: U+063B-U+063F (and U+0640/U+0670, stripped
      // above) can never be stored, so a name carrying them has no
      // valid key — deriving one here would flag a correct absence
      // as a mismatch. multiplayer.js/worker canonicalNameKey still
      // accept U+063B-U+063F and only fail at the rules write.
      function expectedUsernameKey(name) {
        const CHARSET = /^[a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]+$/;
        let out = String(name || '').normalize('NFKC').normalize('NFD')
          .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
          .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
          .normalize('NFC')
          .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
          .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
          .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
          // Homoglyph + Latin folds: exact mirror of multiplayer
          // usernameKey / worker canonicalNameKey (v157), or valid
          // claims flag as mismatched here.
          .replace(/[یے]/g, 'ي').replace(/[کڪ]/g, 'ك')
          .replace(/[ھہ]/g, 'ه').replace(/[ٲٳٵ]/g, 'ا')
          .replace(/\u06B5/g, 'ل').replace(/ڕ/g, 'ر')
          .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
          .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
          .toLowerCase()
          .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
          .replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ð/g, 'd')
          .replace(/þ/g, 'th').replace(/ł/g, 'l').replace(/ı/g, 'i');
        for (const ch of out) {
          if (/\p{L}/u.test(ch) && !CHARSET.test(ch)) return '';
        }
        return out.replace(/[^a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]/g, '');
      }
      function playerSearchText(uid, pl) {
        return [pl.name, pl.username, pl.username ? '@' + pl.username : '', pl.usernameKey,
          pl.email, pl.provider, uid,
          pl.email ? '' : 'حساب ضيف guest',
          effectiveBanned(uid, pl) ? 'محظور banned' : ''].filter(Boolean).join(' ');
      }
      // Exact-UID lookup past PLAYERS_LOAD_CAP: search only covers
      // the loaded page, so a player outside it was unreachable.
      // A single-token UID-shaped query that is not already loaded
      // fetches players/<uid> (+ its ban tombstone) directly.
      async function lookupPlayerByUid(uid) {
        const gen = sessionGen;
        const seq = ++playerUidLookupSeq;
        try {
          const [rawPl, tomb] = await Promise.all([
            dbRequest(`players/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen),
            dbRequest(`bannedUids/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen)
              .catch(() => undefined),
          ]);
          if (seq !== playerUidLookupSeq || gen !== sessionGen || !state.session) return;
          const input = $('players-search');
          if (!input || input.value.trim() !== uid) return; // query moved on
          if (bannedUidSet && tomb !== undefined) {
            if (tomb === true) bannedUidSet.add(uid); else bannedUidSet.delete(uid);
          }
          if (rawPl !== null && rawPl !== undefined) {
            directPlayerEntry = [uid, rawPl];
            directOrphanUid = null;
            toast('انوجد اللاعب بالـ UID المباشر (خارج الصفحة المحمّلة)');
          } else if (tomb === true) {
            directPlayerEntry = null;
            directOrphanUid = uid;
            toast('ماكو بيانات لاعب لهذا الـ UID، بس أكو سجل حظر دائم');
          } else {
            directPlayerEntry = null; directOrphanUid = null;
            toast('ماكو لاعب بهذا الـ UID بالضبط');
          }
          renderPlayers(gen);
        } catch (e) {
          if (seq === playerUidLookupSeq && gen === sessionGen && state.session) {
            toast('تعذر البحث المباشر بالـ UID — تحقق من الاتصال');
          }
        }
      }
      async function loadPlayers() {
        const gen = sessionGen;
        const seq = ++playersSeq;
        directPlayerEntry = null; directOrphanUid = null; playerUidLookupSeq += 1;
        const box = $('list-players');
        const btn = $('btn-load-players');
        if (btn) btn.disabled = true;
        box.innerHTML = '<p class="text-sm">جارٍ التحميل…</p>';
        try {
          const [players, bannedRaw] = await Promise.all([
            // Bounded download (see PLAYERS_LOAD_CAP).
            dbRequest('players', 'GET', undefined, false, gen,
              { query: `orderBy=${encodeURIComponent('"$key"')}&limitToLast=${PLAYERS_LOAD_CAP}` }),
            dbRequest('bannedUids', 'GET', undefined, false, gen).catch(() => undefined),
          ]);
          if (seq !== playersSeq || gen !== sessionGen || !state.session) return;
          playerEntries = Object.entries(players && typeof players === 'object' && !Array.isArray(players) ? players : {});
          playersCapped = playerEntries.length >= PLAYERS_LOAD_CAP;
          prunePlayerSearchCache();
          bannedUidSet = bannedRaw === undefined ? null
            : new Set(Object.entries(bannedRaw && typeof bannedRaw === 'object' ? bannedRaw : {})
                .filter(([, v]) => v === true).map(([k]) => k));
          playerStatsError = false;
          renderPlayerStats();
          renderPlayers(gen);
        } catch (e) {
          if (seq !== playersSeq || gen !== sessionGen || !state.session) return;
          // No stale actionable list survives a failed load:
          // typing in search must not resurrect it over the error.
          playerEntries = [];
          playersCapped = false;
          bannedUidSet = null; // unknown: suppress orphan cards on a failed load
          prunePlayerSearchCache();
          playerStatsError = true;
          renderPlayerStats();
          box.innerHTML = `<p class="text-sm text-[var(--accent)]">${e && e.message === 'PERMISSION_DENIED'
            ? 'تعذر تحميل اللاعبين — هذا الحساب ما عنده صلاحية أدمن.'
            : 'تعذر تحميل اللاعبين — تحقق من الاتصال واضغط «تحديث قائمة اللاعبين».'}</p>`;
          handleDbError(e);
        } finally {
          if (btn && gen === sessionGen) btn.disabled = false;
        }
      }
      function renderPlayers(gen = sessionGen) {
        const box = $('list-players');
        if (!box) return;
        const q = (($('players-search') && $('players-search').value) || '').trim();
        const listedUids = new Set(playerEntries.map(([uid]) => uid));
        // Direct-UID entry renders alongside the loaded page (stats
        // still count playerEntries only).
        const renderEntries = (directPlayerEntry && !listedUids.has(directPlayerEntry[0]))
          ? [...playerEntries, directPlayerEntry] : playerEntries;
        // While capped, a banned uid outside the loaded page is NOT
        // a tombstone-only orphan — suppress orphan cards entirely
        // (except the one exact UID the admin explicitly fetched).
        const orphans = (!playersCapped && !playerStatsError && bannedUidSet)
          ? [...bannedUidSet].filter((uid) => !listedUids.has(uid))
          : (directOrphanUid && !listedUids.has(directOrphanUid) ? [directOrphanUid] : []);
        const playerTokens = searchTokens(q);
        const matched = renderEntries
          .map(([uid, rawPl]) => {
            // Cached normalized haystack: re-normalizing every
            // record per search keystroke froze huge lists.
            const bannedNow = effectiveBanned(uid, isCorruptPlayer(rawPl) ? {} : rawPl);
            let cached = playerSearchCache.get(uid);
            if (!cached || cached.raw !== rawPl || cached.banned !== bannedNow) {
              cached = {
                raw: rawPl, banned: bannedNow,
                hay: normalizeSearchText(
                  playerSearchText(uid, isCorruptPlayer(rawPl) ? {} : rawPl)
                  + (isCorruptPlayer(rawPl) ? ' تالف corrupt' : '')),
                nameKey: normalizeSearchText((rawPl && rawPl.name) || ''),
              };
              playerSearchCache.set(uid, cached);
            }
            return { entry: [uid, rawPl], hay: cached.hay, nameKey: cached.nameKey, uid: String(uid) };
          })
          .filter((d) => tokensMatch(d.hay, playerTokens))
          .sort((a, b) => a.nameKey.localeCompare(b.nameKey) || a.uid.localeCompare(b.uid))
          .map((d) => d.entry);
        const matchedOrphans = orphans.filter((uid) =>
          tokensMatch(normalizeSearchText(`${uid} محظور banned سجل دائم`), playerTokens));
        const empty = $('players-search-empty');
        if (empty) empty.classList.toggle('hidden', matched.length + matchedOrphans.length > 0 || !q);
        box.innerHTML = '';
        if (!renderEntries.length && !orphans.length) {
          box.innerHTML = playerStatsError
            ? '<p class="text-sm text-[var(--accent)]">تعذر تحميل اللاعبين — اضغط «تحديث قائمة اللاعبين».</p>'
            : '<p class="text-sm text-[var(--ink-muted)]">لا يوجد لاعبون مسجلون بعد.</p>'
              + (bannedUidSet === null
                ? '<p class="text-xs text-[var(--accent)]">تنبيه: تعذر تحميل سجل الحظر الدائم (bannedUids) — ممكن أكو سجلات حظر يتيمة مو معروضة.</p>'
                : '');
          return;
        }
        if (playersCapped) {
          const capNote = document.createElement('p');
          capNote.className = 'text-xs font-bold text-[var(--accent)]';
          capNote.textContent = `⚠ القائمة مقصوصة: انحمّل آخر ${PLAYERS_LOAD_CAP} لاعب بس (حسب المفتاح) — البحث والإحصائيات تشمل المحمّلين بس. للاعب خارج الصفحة الصق الـ UID الكامل بالضبط بالبحث وراح ينجاب مباشرة.`;
          box.appendChild(capNote);
        }
        if (bannedUidSet === null) {
          const note = document.createElement('p');
          note.className = 'text-xs text-[var(--accent)]';
          note.textContent = 'تنبيه: تعذر تحميل سجل الحظر الدائم (bannedUids) — حالة الحظر المعروضة ممكن تكون ناقصة.';
          box.appendChild(note);
        }
        const totalCards = matched.length + matchedOrphans.length;
        const shown = matched.slice(0, renderLimits.players);
        const shownOrphans = matchedOrphans.slice(0, Math.max(0, renderLimits.players - shown.length));
        matched.slice(0, renderLimits.players).forEach(([uid, rawPl]) => {
          box.appendChild(buildPlayerCard(uid, rawPl, gen));
        });
        shownOrphans.forEach((uid) => box.appendChild(buildOrphanBanCard(uid, gen)));
        if (totalCards > shown.length + shownOrphans.length) {
          const wrap = document.createElement('div');
          wrap.innerHTML = showMoreBtn('players', shown.length + shownOrphans.length, totalCards);
          box.appendChild(wrap.firstElementChild);
        }
      }
      function buildOrphanBanCard(uid, gen) {
        const card = document.createElement('div');
        card.className = 'sketch-soft p-4';
        card.dataset.cardKey = `player:${uid}`;
        card.innerHTML = `
          <div class="mb-2">
            <strong>سجل حظر دائم بدون بيانات لاعب</strong>
            <span class="text-xs font-bold text-[var(--accent)]">محظور</span>
            <div class="text-xs text-[var(--ink-muted)]" dir="ltr">UID: ${escapeHtml(uid)}</div>
            <div class="text-xs">بيانات اللاعب محذوفة بس الحظر بعده ساري — رفع الحظر يمسح السجل الدائم بس.</div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-act="orphan-unban" aria-label="رفع الحظر الدائم عن ${escapeHtml(uid)}" class="sketch-btn btn-blue px-3 py-1.5 text-xs">رفع الحظر الدائم</button>
            <button type="button" data-act="orphan-boards" aria-label="تنظيف صفوف لوحات ${escapeHtml(uid)}" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تنظيف صفوف اللوحات الحالية</button>
          </div>`;
        if (inFlightCards.has(`player:${uid}`)) {
          card.dataset.adminBusy = '1';
          card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        }
        card.querySelector('[data-act="orphan-boards"]').addEventListener('click', async (ev) => {
          const unlockCard = beginCardAction(`player:${uid}`, ev.currentTarget);
          if (!unlockCard) return;
          adminBusyStart('player-board-cleanup');
          try {
            if (!(await window.SullamDialog.confirm(
              `حذف صفوف هذا الحساب المحظور من لوحات المتصدرين الحالية؟\nUID: ${cleanText(uid)}`, { danger: true }))) return;
            if (!genOk(gen)) return;
            // Fresh-verify the orphan state: a profile recreated /
            // unbanned since the card rendered must not lose rows.
            const [tombNow, playerNow] = await Promise.all([
              dbRequest(`bannedUids/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen),
              dbRequest(`players/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen),
            ]);
            if (!genOk(gen)) return;
            if (tombNow !== true || !isCorruptPlayer(playerNow)) {
              toast('حالة هذا الحساب تغيرت (رجع ملفه أو انرفع الحظر) — ما نظفنا شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            const boards = await cleanupPlayerBoards(uid, gen);
            if (!genOk(gen)) return;
            const notes = boardCleanupNote(boards);
            toast(notes.length ? `تنظيف اللوحات جزئي — ${notes.join('؛ ')}` : 'انمسحت صفوفه من اللوحات الحالية');
          } catch (e) { handleDbError(e); }
          finally { unlockCard(); adminBusyEnd('player-board-cleanup'); }
        });
        card.querySelector('[data-act="orphan-unban"]').addEventListener('click', async (ev) => {
          const unlockCard = beginCardAction(`player:${uid}`, ev.currentTarget);
          if (!unlockCard) return;
          adminBusyStart('player-unban');
          try {
            if (!(await window.SullamDialog.confirm(
              `رفع الحظر الدائم عن هذا الحساب؟\nUID: ${cleanText(uid)}\nما أكو بيانات لاعب — بس سجل الحظر راح ينمسح.`, { danger: true }))) return;
            if (!genOk(gen)) return;
            const fresh = await freshTombstoneRecord(uid, gen);
            if (!genOk(gen)) return;
            if (!fresh.banned) { toast('سجل الحظر ما عاد موجود — حدّثنا القائمة'); loadPlayers(); return; }
            if (!fresh.etag) {
              toast('الخادم ما رجّع ETag لسجل الحظر — ما رفعنا الحظر بدون كتابة مشروطة، حدّثنا القائمة وحاول مجدداً');
              loadPlayers(); return;
            }
            // Conditional delete: a tombstone re-written (re-ban)
            // after this read answers 412 and is not removed.
            await dbRequest(`bannedUids/${encodeURIComponent(uid)}`, 'DELETE',
              undefined, false, gen, ifMatch(fresh.etag));
            if (!genOk(gen)) return;
            toast('انرفع الحظر الدائم');
            loadPlayers();
          } catch (e) {
            if (e && e.writeOutcomeUnknown) {
              toast('انقطع الاتصال أثناء رفع الحظر — نتيجته مو معروفة، حدّثنا القائمة حتى تشوف الحقيقة');
              loadPlayers();
            } else handleDbError(e);
          } finally { unlockCard(); adminBusyEnd('player-unban'); }
        });
        return card;
      }
      function buildPlayerCard(uid, rawPl, gen) {
        const corrupt = isCorruptPlayer(rawPl);
        const pl = corrupt ? {} : rawPl;
        const st = pl.stats && typeof pl.stats === 'object' ? pl.stats : {};
        const banned = effectiveBanned(uid, pl);
        const tombstoneOnly = banned && !pl.banned;
        const realEmail = pl.email && !String(pl.email).endsWith('@sullam-guest.local');
        const photo = safePhotoUrl(pl.photoURL || pl.photo);
        const card = document.createElement('div');
        card.className = 'sketch-soft p-4';
        card.dataset.cardKey = `player:${uid}`;
        card.innerHTML = corrupt ? `
          <div class="mb-2">
            <strong>سجل لاعب تالف</strong>${banned ? ' <span class="text-xs font-bold text-[var(--accent)]">محظور (سجل دائم)</span>' : ''}
            <div class="text-xs text-[var(--ink-muted)]" dir="ltr">UID: ${escapeHtml(uid)}</div>
            <div class="text-xs">هذا السجل مو كائن لاعب صالح — يقدر ينحذف بس، بدون حظر/تصفير.${banned ? ' سجل الحظر الدائم يبقى بعد الحذف ويظهر كبطاقة يتيمة لرفع الحظر.' : ''}</div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-act="delete-corrupt" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف السجل التالف</button>
          </div>` : `
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div class="min-w-0 flex items-start gap-2.5">
              ${photo ? `<button type="button" data-photo-load="${escapeHtml(photo)}" aria-label="عرض صورة اللاعب" title="اضغط لعرض الصورة" class="w-10 h-10 rounded-full border border-[var(--border)] bg-[var(--bg-soft)] shrink-0 font-bold text-sm">${escapeHtml(String(pl.name || '؟').trim().slice(0, 1) || '؟')}</button>` : '<span aria-hidden="true" class="w-10 h-10 rounded-full border border-dashed border-[var(--border)] bg-[var(--bg-soft)] shrink-0 flex items-center justify-center font-bold text-sm">؟</span>'}
              <div class="min-w-0">
                <strong dir="auto"><bdi>${escapeHtml(pl.name || 'لاعب')}</bdi></strong>${pl.username ? ` <span class="text-xs text-[var(--ink-muted)]" dir="auto">@<bdi>${escapeHtml(pl.username)}</bdi></span>` : ''}
                ${pl.usernameKey ? `<span class="text-[11px] text-[var(--ink-muted)]" dir="ltr">@${escapeHtml(pl.usernameKey)}</span>` : (pl.username ? '<span class="text-[11px] font-bold text-[var(--accent)]">⚠ بدون usernameKey</span>' : '')}
                ${pl.usernameKey && expectedUsernameKey(pl.username || pl.name || '') !== String(pl.usernameKey) ? '<span class="text-[11px] font-bold text-[var(--accent)]">⚠ usernameKey ما يطابق الاسم</span>' : ''}
                ${banned ? `<span class="text-xs font-bold text-[var(--accent)]">محظور${tombstoneOnly ? ' (سجل دائم)' : ''}</span>` : ''}
                <div class="text-xs text-[var(--ink-muted)]" dir="ltr">${escapeHtml(pl.email || 'حساب ضيف')}</div>
                <div class="text-[11px] text-[var(--ink-muted)]" dir="ltr">UID: ${escapeHtml(uid)}</div>
                <div class="text-xs">الدخول: ${escapeHtml(pl.provider || '-')} · الجولات: ${Number(st.games) || 0} · النقاط: ${Number(st.totalScore) || 0} · أفضل دقيقة ذهبية: ${Math.min(600, statNum(st.bestGolden))}</div>
              </div>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-act="ban" class="sketch-btn ${banned ? 'btn-blue' : 'btn-red'} px-3 py-1.5 text-xs">${banned ? 'رفع الحظر' : 'حظر الحساب'}</button>
            ${realEmail && (pl.provider === 'password' || pl.provider === 'email') ? '<button type="button" data-act="reset" class="sketch-btn btn-paper px-3 py-1.5 text-xs">إرسال رابط تغيير الرمز</button>' : ''}
            ${pl.provider === 'guest-pin' && !realEmail ? '<button type="button" data-act="pin-reset" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تصفير PIN</button>' : ''}
            ${banned ? '<button type="button" data-act="boards" class="sketch-btn btn-paper px-3 py-1.5 text-xs">تنظيف صفوف اللوحات</button>' : ''}
            <button type="button" data-act="delete" class="sketch-btn btn-paper px-3 py-1.5 text-xs text-[var(--accent)]">حذف بيانات اللاعب</button>
          </div>`;
        // Contextual accessible names for repeated card actions.
        const playerLabel = cleanText(pl.name || pl.username || uid);
        card.querySelectorAll('[data-act]').forEach((b) => {
          b.setAttribute('aria-label', `${b.textContent.trim()}: ${playerLabel} (${uid})`);
        });
        // Photo click-to-load: player-controlled photo URLs are
        // never fetched until the admin asks (tracking/privacy).
        const photoBtn = card.querySelector('[data-photo-load]');
        if (photoBtn) photoBtn.addEventListener('click', () => {
          const img = document.createElement('img');
          img.src = photoBtn.dataset.photoLoad;
          img.alt = '';
          img.referrerPolicy = 'no-referrer';
          img.className = 'w-10 h-10 rounded-full object-cover border border-[var(--border)] shrink-0';
          img.addEventListener('error', () => {
            const ph = document.createElement('span');
            ph.className = 'w-10 h-10 rounded-full border border-dashed border-[var(--border)] bg-[var(--bg-soft)] shrink-0 flex items-center justify-center font-bold text-sm';
            ph.textContent = '؟';
            img.replaceWith(ph);
          });
          photoBtn.replaceWith(img);
        });
        if (inFlightCards.has(`player:${uid}`)) {
          card.dataset.adminBusy = '1';
          card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        }
        const identityAbort = (result, actionLabel) => {
          if (result.status === 'stale-session') return true;
          if (result.status === 'vanished') {
            toast(`هذا اللاعب انحذف قبل من مكان ثاني — ما صار ${actionLabel}، حدّثنا القائمة`);
            loadPlayers(); return true;
          }
          if (result.status === 'changed') {
            toast(`بيانات هذا اللاعب تغيرت من وقت ما انحملت القائمة — ما صار ${actionLabel}، حدّثنا القائمة وراجع الهوية قبل ما تعيد`);
            loadPlayers(); return true;
          }
          return false;
        };
        // Timeout-unknown delete reconciliation: re-read; if the
        // player is actually gone, finish board cleanup and say so;
        // if present, say it was NOT deleted. Never claim either
        // way without evidence.
        let lastDeleteContext = null;
        // deletedUids tombstone write that REPORTS failure as a
        // partial note instead of swallowing it (.catch(()=>{})):
        // a failed PUT means a queued record may resurrect the
        // deleted player; a failed DELETE means a live player may
        // stay blocked by the tombstone. Returns '' on success.
        const tombstoneNote = async (method) => {
          try {
            await dbRequest(`deletedUids/${encodeURIComponent(uid)}`,
              method, method === 'PUT' ? true : undefined, false, gen);
            return '';
          } catch (e) {
            if (e && e.writeOutcomeUnknown) {
              return method === 'PUT'
                ? 'نتيجة كتابة سجل منع الرجوع (deletedUids) مو معروفة (انقطع الاتصال) — ممكن بياناته ترجع إذا أكو كتابة معلّقة'
                : 'نتيجة مسح سجل منع الرجوع (deletedUids) مو معروفة (انقطع الاتصال) — ممكن اللاعب بعده ممنوع من الرجوع';
            }
            return method === 'PUT'
              ? 'سجل منع الرجوع (deletedUids) ما انكتب — ممكن بياناته ترجع إذا أكو كتابة معلّقة، راقب القائمة'
              : 'سجل منع الرجوع (deletedUids) ما انمسح — اللاعب ممكن يبقى ممنوعاً من الرجوع رغم بقاء حسابه';
          }
        };
        const reconcileUnknownDelete = async (label) => {
          const ctx = lastDeleteContext || {};
          try {
            const fresh = await dbRequest(`players/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen);
            if (!genOk(gen)) return;
            if (isCorruptPlayer(fresh)) {
              // Confirmed gone: run the SAME remaining steps as
              // the normal path (claim release, boards, and for
              // full delete period rows + suggestions), with
              // partial notes instead of plain success.
              const notes = [];
              if (ctx.kind === 'delete' || ctx.kind === 'corrupt') {
                const tn = await tombstoneNote('PUT');
                if (tn) notes.push(tn);
              }
              if (ctx.fresh) {
                const claimStatus = await deleteUsernameClaim(ctx.fresh, uid, gen);
                const cn = claimFailureNote(claimStatus);
                if (cn) notes.push(cn);
              }
              const boards = await cleanupPlayerBoards(uid, gen, ctx.capturedKeys || null);
              notes.push(...boardCleanupNote(boards));
              if (ctx.kind === 'delete') {
                const periods = await erasePlayerPeriodRows(uid, gen,
                  ctx.targets ? ctx.targets.periods : null);
                if (periods.failed) notes.push('بعض صفوف اللوحات القديمة/dailyClaims ما انحذفت');
                const sugg = await erasePlayerSuggestions(uid, gen,
                  ctx.targets ? ctx.targets.suggIds : null);
                if (sugg.failed) notes.push('بعض اقتراحاته ما انحذفت');
                renderDashboard();
              }
              if (!genOk(gen)) return;
              toast(`${label} انطبق فعلاً رغم انقطاع الاتصال${notes.length ? ` — جزئياً: ${notes.join('؛ ')}` : ' واكتملت بقية خطواته'}`);
            } else {
              // Still present: a pre-written deletedUids tombstone
              // must not block this live player.
              let tn = '';
              if (ctx.kind === 'delete' || ctx.kind === 'corrupt') {
                tn = await tombstoneNote('DELETE');
              }
              toast(`انقطع الاتصال، بس تحققنا: اللاعب بعده موجود فما انحذف — حاول مجدداً${tn ? ` — جزئياً: ${tn}` : ''}`);
            }
          } catch (e2) {
            toast('انقطع الاتصال ونتيجة الحذف مو معروفة — حدّث القائمة حتى تشوف الحقيقة قبل أي خطوة ثانية');
          }
          loadPlayers();
        };

        const corruptBtn = card.querySelector('[data-act="delete-corrupt"]');
        if (corruptBtn) corruptBtn.addEventListener('click', async (ev) => {
          const unlockCard = beginCardAction(`player:${uid}`, ev.currentTarget);
          if (!unlockCard) return;
          adminBusyStart('player-delete');
          try {
            if (state.session && uid === state.session.uid) { toast('ما تقدر تحذف حسابك الأدمن نفسه'); return; }
            const capturedKeys = baghdadKeys();
            if (!(await window.SullamDialog.confirm(
              `حذف سجل اللاعب التالف؟\nUID: ${cleanText(uid)}${banned ? '\nتنبيه: أكو سجل حظر دائم لهذا الحساب وراح يبقى بعد حذف السجل التالف (يظهر كبطاقة يتيمة).' : ''}`, { danger: true }))) return;
            if (!genOk(gen)) return;
            const freshR = await dbRequest(`players/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen, { wantEtag: true });
            const fresh = freshR && freshR.data;
            if (!genOk(gen)) return;
            if (!isCorruptPlayer(fresh)) {
              toast('السجل تغيّر وصار لاعباً صالحاً — ما انحذف شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            if (fresh === null || fresh === undefined) {
              toast('السجل انحذف قبل — حدّثنا القائمة'); loadPlayers(); return;
            }
            lastDeleteContext = { kind: 'corrupt', fresh: null, capturedKeys };
            const tombNote = await tombstoneNote('PUT');
            try {
              await dbRequest(`players/${encodeURIComponent(uid)}`, 'DELETE', undefined, false, gen, ifMatch(freshR.etag));
            } catch (e) {
              if (!(e && e.writeOutcomeUnknown)) {
                const tn = await tombstoneNote('DELETE');
                if (tn && e && typeof e === 'object') e.tombstoneNote = tn;
              }
              throw e;
            }
            if (!genOk(gen)) return;
            const boards = await cleanupPlayerBoards(uid, gen, capturedKeys);
            if (!genOk(gen)) return;
            const notes = [...boardCleanupNote(boards), tombNote].filter(Boolean);
            toast(`انحذف السجل التالف${banned ? ' — وسجل الحظر الدائم بعده باقي' : ''}${notes.length ? ` — ${notes.join('؛ ')}` : ''}`);
            loadPlayers();
          } catch (e) {
            if (e && e.writeOutcomeUnknown) await reconcileUnknownDelete('حذف السجل التالف');
            else { handleDbError(e); if (e && e.tombstoneNote) toast(e.tombstoneNote); }
          } finally { unlockCard(); adminBusyEnd('player-delete'); }
        });

        const boardsBtn = card.querySelector('[data-act="boards"]');
        if (boardsBtn) boardsBtn.addEventListener('click', async (ev) => {
          const unlockCard = beginCardAction(`player:${uid}`, ev.currentTarget);
          if (!unlockCard) return;
          adminBusyStart('player-board-cleanup');
          try {
            const pre = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(pre, 'تنظيف اللوحات')) return;
            // Fresh banned state only — never the stale list-load
            // bannedUidSet (effectiveBanned), which could still
            // claim banned after an unban elsewhere.
            if (!pre.fresh.banned && !(await freshTombstone(uid, gen).catch(() => false))) {
              toast('هذا اللاعب ما عاد محظور — ما نظفنا لوحاته، حدّثنا القائمة');
              loadPlayers(); return;
            }
            if (!(await window.SullamDialog.confirm(
              `حذف صفوف هذا اللاعب المحظور من لوحات المتصدرين الحالية؟\n${playerIdentity(uid, pre.fresh)}`, { danger: true }))) return;
            if (!genOk(gen)) return;
            // Repeat identity + tombstone AFTER the confirm: the
            // dialog can sit open while the player is unbanned
            // (or the profile changed/deleted) elsewhere, and
            // board rows must not be wiped for a player who is
            // no longer banned. A failed tombstone re-read throws
            // to handleDbError — abort, never clean up blind.
            const post = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(post, 'تنظيف اللوحات')) return;
            if (!post.fresh.banned && !(await freshTombstone(uid, gen))) {
              toast('هذا اللاعب ما عاد محظور — ما نظفنا لوحاته، حدّثنا القائمة');
              loadPlayers(); return;
            }
            if (!genOk(gen)) return;
            const boards = await cleanupPlayerBoards(uid, gen);
            if (!genOk(gen)) return;
            const notes = boardCleanupNote(boards);
            toast(notes.length ? `تنظيف اللوحات جزئي — ${notes.join('؛ ')}` : 'انمسحت صفوفه من اللوحات الحالية');
          } catch (e) { handleDbError(e); }
          finally { unlockCard(); adminBusyEnd('player-board-cleanup'); }
        });

        const banBtn = card.querySelector('[data-act="ban"]');
        if (banBtn) banBtn.addEventListener('click', async (ev) => {
          const unlockCard = beginCardAction(`player:${uid}`, ev.currentTarget);
          if (!unlockCard) return;
          adminBusyStart('player-ban');
          try {
            if (state.session && uid === state.session.uid) { toast('ما تقدر تحظر حسابك الأدمن نفسه'); return; }
            const listedBanned = banned;
            const capturedKeys = baghdadKeys();
            const pre = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(pre, 'حظر/رفع حظر')) return;
            // Fresh tombstone, never the stale list-load set; a
            // failed read aborts (throws) instead of guessing.
            const preTomb = await freshTombstone(uid, gen);
            if (!genOk(gen)) return;
            const freshBanned = Boolean(pre.fresh.banned) || preTomb;
            if (freshBanned !== listedBanned) {
              toast('حالة الحظر تغيرت من وقت ما انحملت القائمة — ما سوينا شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            const guestNote = !realEmail
              ? '\nتنبيه: حساب ضيف — الحظر ممكن يكون نهائياً لهذا الحساب، واللاعب يقدر يسوي حساب ضيف جديد.'
              : '';
            const confirmMsg = freshBanned
              ? `رفع الحظر عن هذا الحساب؟ نقاطه القديمة باللوحات ما ترجع.\n${playerIdentity(uid, pre.fresh)}`
              : `حظر هذا الحساب؟ راح تنحذف نقاطه من لوحات المتصدرين الحالية هم (الصفوف القديمة/الاقتراحات تبقى).${guestNote}\n${playerIdentity(uid, pre.fresh)}`;
            if (!(await window.SullamDialog.confirm(confirmMsg, { danger: true }))) return;
            if (!genOk(gen)) return;
            const post = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(post, 'حظر/رفع حظر')) return;
            // Fresh tombstone state too (another tab may have
            // banned/unbanned while the dialog sat open). Keep
            // its ETag: the tombstone write below is conditional
            // on exactly this version.
            const curTombRec = await freshTombstoneRecord(uid, gen);
            if (!genOk(gen)) return;
            const curTomb = curTombRec.banned;
            const curBanned = Boolean(post.fresh.banned) || curTomb;
            if (curBanned !== freshBanned) {
              toast('حالة الحظر تغيرت وانت تأكد — ما سوينا شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            const target = !curBanned;
            // ETag of the banned CHILD itself (the whole-record
            // ETag from freshPlayerIdentity does not match the
            // child path): the flag write is conditional on this
            // exact child version, so a concurrent ban/unban or
            // delete+recreate in the gap answers 412 instead of
            // being overwritten. Verify the child still agrees
            // with the identity read before trusting either.
            const bannedChild = await dbRequest(
              `players/${encodeURIComponent(uid)}/banned`,
              'GET', undefined, false, gen, { wantEtag: true });
            if (!genOk(gen)) return;
            if (Boolean(bannedChild && bannedChild.data) !== Boolean(post.fresh.banned)) {
              toast('حالة الحظر تغيرت وانت تأكد — ما سوينا شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            if (!curTombRec.etag || !(bannedChild && bannedChild.etag)) {
              // No ETag = no conditional write. Abort BEFORE any
              // write rather than fall back to unconditional
              // ban/unban writes (the documented no-ETag fallback
              // is suggestion status PATCH only, not this).
              toast('الخادم ما رجّع ETag لحالة الحظر — ما سوينا شي بدون كتابة مشروطة، حدّثنا القائمة وحاول مجدداً');
              loadPlayers(); return;
            }
            // Order keeps the safe side partial: ban writes the
            // tombstone first (tombstone alone = banned); unban
            // clears the record first (tombstone alone = still
            // banned until it too is removed).
            let partialNote = '';
            // bannedUidSet updates ONLY on a definitive tombstone
            // outcome: an unknown-outcome write may or may not have
            // landed, so the set must not claim either way (the
            // loadPlayers() below re-reads the truth).
            let tombstoneDefinitive = false;
            // Flag-only write: rules grant admin only the banned
            // child (whole-record PUT is delete-only at the parent
            // and trips child validates like email===admin email,
            // which made unban impossible). Post-write re-check
            // removes a {banned}-only ghost if the record was
            // deleted in the gap instead of resurrecting it.
            const writePlayerBanned = async () => {
              await dbRequest(`players/${encodeURIComponent(uid)}/banned`,
                'PUT', target, false, gen, ifMatch(bannedChild.etag));
              const after = await dbRequest(`players/${encodeURIComponent(uid)}`,
                'GET', undefined, false, gen, { wantEtag: true }).catch(() => undefined);
              const afterData = after && after.data;
              if (afterData && typeof afterData === 'object' && !Array.isArray(afterData)
                  && Object.keys(afterData).every((k) => k === 'banned')) {
                // {banned}-only ghost (record deleted in the gap
                // while the child was absent, so its ETag still
                // matched): remove it ONLY conditionally on the
                // version just read — an unconditional whole-
                // record DELETE could wipe a profile recreated
                // in between. No ETag / failed delete is reported
                // via ghostNote, never silently swallowed.
                let ghostNote = '';
                if (!after.etag) {
                  ghostNote = 'وبقى سجل {banned} يتيم ما انمسح (الخادم ما رجّع ETag) — راجع القائمة';
                } else {
                  try {
                    await dbRequest(`players/${encodeURIComponent(uid)}`,
                      'DELETE', undefined, false, gen, ifMatch(after.etag));
                  } catch (delErr) {
                    ghostNote = (delErr && delErr.writeOutcomeUnknown)
                      ? 'ونتيجة مسح سجل {banned} اليتيم مو معروفة (انقطع الاتصال) — راجع القائمة'
                      : 'وسجل {banned} اليتيم ما انمسح بشكل مؤكد — راجع القائمة';
                  }
                }
                const err = new Error('ETAG_MISMATCH');
                if (ghostNote) err.ghostNote = ghostNote;
                throw err;
              }
            };
            const writeTombstone = () => dbRequest(
              `bannedUids/${encodeURIComponent(uid)}`,
              target ? 'PUT' : 'DELETE', target ? true : undefined,
              false, gen, ifMatch(curTombRec.etag));
            if (target) {
              await writeTombstone();
              tombstoneDefinitive = true; // ban tombstone landed for sure
              if (!genOk(gen)) return;
              try { await writePlayerBanned(); }
              catch (e) {
                if (e && e.message === 'ETAG_MISMATCH') {
                  if (bannedUidSet) bannedUidSet.add(uid);
                  const boardsE = await cleanupPlayerBoards(uid, gen, capturedKeys);
                  const notesE = boardCleanupNote(boardsE);
                  toast(`بيانات اللاعب تغيرت أو انحذفت وانت تأكد — سجل الحظر الدائم انكتب وانمسحت صفوفه من اللوحات الحالية، حدّثنا القائمة وراجع${e.ghostNote ? ` — ${e.ghostNote}` : ''}${notesE.length ? ` — ${notesE.join('؛ ')}` : ''}`);
                  loadPlayers(); return;
                }
                partialNote = (e && e.writeOutcomeUnknown)
                  ? 'سجل الحظر الدائم انكتب، بس نتيجة تعليم السجل نفسه محظوراً مو معروفة (انقطع الاتصال) — حدّث القائمة حتى تشوف الحقيقة'
                  : 'سجل الحظر الدائم انكتب، بس تعليم السجل نفسه محظوراً فشل';
              }
            } else {
              try { await writePlayerBanned(); }
              catch (e) {
                if (e && e.message === 'ETAG_MISMATCH') {
                  toast(`بيانات اللاعب تغيرت أو انحذفت وانت تأكد — ما انرفع الحظر، حدّثنا القائمة وراجع${e.ghostNote ? ` — ${e.ghostNote}` : ''}`);
                  loadPlayers(); return;
                }
                throw e;
              }
              if (!genOk(gen)) return;
              try { await writeTombstone(); tombstoneDefinitive = true; }
              catch (e) {
                partialNote = (e && e.writeOutcomeUnknown)
                  ? 'انرفع حظر السجل، بس نتيجة مسح سجل الحظر الدائم مو معروفة (انقطع الاتصال) — ممكن الحظر بعده ساري وممكن انرفع، حدّث القائمة حتى تشوف الحقيقة'
                  : 'انرفع حظر السجل، بس سجل الحظر الدائم ما انمسح فالحظر بعده ساري';
              }
            }
            if (!genOk(gen)) return;
            if (bannedUidSet && tombstoneDefinitive) {
              if (target) bannedUidSet.add(uid); else bannedUidSet.delete(uid);
            }
            const boards = target ? await cleanupPlayerBoards(uid, gen, capturedKeys) : { denied: [], unknown: [] };
            if (!genOk(gen)) return;
            const notes = [...boardCleanupNote(boards), partialNote].filter(Boolean);
            toast((target
              ? (notes.length ? 'انحظر الحساب جزئياً' : 'انحظر الحساب وانمسحت نقاطه من اللوحات الحالية')
              : (notes.length ? 'انرفع الحظر جزئياً' : 'انرفع الحظر')) + (notes.length ? ` — ${notes.join('؛ ')}` : ''));
            loadPlayers();
          } catch (e) {
            if (e && e.writeOutcomeUnknown) {
              // Reconcile instead of guessing: read both ban sources.
              try {
                const [freshPl, freshTomb] = await Promise.all([
                  dbRequest(`players/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen),
                  dbRequest(`bannedUids/${encodeURIComponent(uid)}`, 'GET', undefined, false, gen).catch(() => undefined),
                ]);
                if (!genOk(gen)) return;
                const nowBanned = Boolean(freshPl && freshPl.banned) || freshTomb === true;
                if (nowBanned && !banned) {
                  const boards = await cleanupPlayerBoards(uid, gen);
                  const notes = boardCleanupNote(boards);
                  toast(`الحظر انطبق فعلاً رغم انقطاع الاتصال${notes.length ? ` — ${notes.join('؛ ')}` : ''}`);
                } else if (!nowBanned && banned) {
                  toast('رفع الحظر انطبق فعلاً رغم انقطاع الاتصال');
                } else {
                  toast('انقطع الاتصال، بس تحققنا: حالة الحظر ما تغيرت — حاول مجدداً');
                }
              } catch (e2) {
                toast('انقطع الاتصال ونتيجة الحظر مو معروفة — حدّث القائمة حتى تشوف الحقيقة');
              }
              loadPlayers();
            } else handleDbError(e);
          } finally { unlockCard(); adminBusyEnd('player-ban'); }
        });

        const resetBtn = card.querySelector('[data-act="reset"]');
        if (resetBtn) resetBtn.addEventListener('click', async () => {
          const unlockCard = beginCardAction(`player:${uid}`, resetBtn);
          if (!unlockCard) return;
          adminBusyStart('player-password-reset');
          // Cross-tab cooldown: localStorage stamp per uid (the
          // in-memory Map alone was bypassed by a second tab /
          // reload). Rechecked again right before sending.
          const resetCooldownLeft = () => {
            let stored = 0;
            try { stored = Number(localStorage.getItem(`sullam_admin_reset_${uid}`)) || 0; } catch (e) {}
            return 60000 - (Date.now() - Math.max(resetSentAt.get(uid) || 0, stored));
          };
          const markResetSent = () => {
            resetSentAt.set(uid, Date.now());
            try { localStorage.setItem(`sullam_admin_reset_${uid}`, String(Date.now())); } catch (e) {}
          };
          try {
            if (resetCooldownLeft() > 0) {
              toast('انرسل رابط لهذا اللاعب قبل شوية — انتظر دقيقة قبل ما ترسل ثاني');
              return;
            }
            const pre = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(pre, 'إرسال رابط')) return;
            if (!pre.fresh.email || !(pre.fresh.provider === 'password' || pre.fresh.provider === 'email')) {
              toast('هذا الحساب ما عنده إيميل/دخول بكلمة مرور — ما انرسل شي، حدّثنا القائمة');
              loadPlayers(); return;
            }
            if (!(await window.SullamDialog.confirm(
              `إرسال رابط تغيير الرمز؟\n${playerIdentity(uid, pre.fresh)}`, { danger: true }))) return;
            if (!genOk(gen)) return;
            if (resetCooldownLeft() > 0) {
              toast('انرسل رابط لهذا اللاعب من تبويب ثاني قبل شوية — انتظر دقيقة');
              return;
            }
            const post = await freshPlayerIdentity(uid, pl, gen);
            if (identityAbort(post, 'إرسال رابط')) return;
            const res = await fetchAuthJson(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(API_KEY)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Firebase-Locale': 'ar' },
              body: JSON.stringify({
                requestType: 'PASSWORD_RESET',
                email: post.fresh.email,
                continueUrl: `${location.origin}/`,
              }),
            });
            if (!genOk(gen)) return;
            if (!res.ok) {
              const code = String((res.data && res.data.error && res.data.error.message) || '');
              if (/TOO_MANY_ATTEMPTS/.test(code)) toast('طلبات كثيرة — Firebase وقّف الإرسال مؤقتاً، حاول بعد دقائق');
              else if (/EMAIL_NOT_FOUND|USER_NOT_FOUND/.test(code)) toast('Firebase Auth ما عنده حساب بهذا الإيميل — ممكن الإيميل باللعبة قديم/مختلف عن حساب الدخول');
              else if (/USER_DISABLED/.test(code)) toast('حساب الدخول هذا معطّل في Firebase');
              else toast('تعذر إرسال رابط تغيير الرمز');
              return;
            }
            markResetSent();
            toast(`انرسل رابط تغيير الرمز إلى ${cleanText(post.fresh.email)}`);
          } catch (e) {
            if (e && ['PERMISSION_DENIED', 'VALIDATION_DENIED', 'NOT_SIGNED_IN'].includes(e.message)) handleDbError(e);
            else if (e && (e.isNetworkOrTimeout || e.writeOutcomeUnknown || e.message === 'MALFORMED_JSON')) {
              markResetSent(); // may have sent: cooldown still applies
              toast('انقطع الاتصال أثناء الإرسال — الرابط ممكن انرسل فعلاً، خلي اللاعب يراجع بريده قبل ما تعيد الإرسال');
            } else toast('تعذر إرسال رابط تغيير الرمز');
          } finally { unlockCard(); adminBusyEnd('player-password-reset'); }
        });

        // Shared PIN-reset / delete sequence. Atomic claim+player
        // (+tombstone preserve) when the uid is path-safe.
        const runPlayerDelete = async (kind) => {
          const isPin = kind === 'pin';
          const label = isPin ? 'تصفير PIN' : 'حذف';
          if (state.session && uid === state.session.uid) {
            toast(isPin ? 'ما تقدر تصفّر حسابك الأدمن نفسه' : 'ما تقدر تحذف حسابك الأدمن نفسه');
            return;
          }
          const capturedKeys = baghdadKeys();
          const pre = await freshPlayerIdentity(uid, pl, gen, isPin ? 'guest-pin' : undefined);
          if (identityAbort(pre, label)) return;
          if (isPin && realEmail) {
            toast('هذا الحساب عنده إيميل حقيقي — تصفير PIN مو إله، ما سوينا شي');
            loadPlayers(); return;
          }
          // Fresh tombstone (never the stale list-load set): a
          // lifted ban must not be resurrected, and a banned
          // guest must not PIN-reset back in under a fresh uid.
          const preTomb = await freshTombstone(uid, gen);
          if (!genOk(gen)) return;
          const preBanned = Boolean(pre.fresh.banned) || preTomb;
          if (isPin && preBanned) {
            toast('هذا اللاعب محظور — تصفير PIN يحرر اسمه لحساب جديد ويلغي الحظر عملياً. ارفع الحظر أولاً إذا هذا قرار مقصود، وبعدين صفّر الـ PIN');
            loadPlayers(); return;
          }
          const scope = isPin
            ? 'راح تنحذف بياناته ويتحرر الـ username (إذا الحجز باسمه فعلاً) ويقدر يسوي حساب جديد بنفس الاسم وPIN جديد، ونقاطه من اللوحات الحالية تنحذف. حساب الدخول نفسه ما ينحذف من Firebase Auth، وصفوف اللوحات القديمة واقتراحاته تبقى.'
            : `راح تنحذف بياناته من اللعبة، ويتحرر اسمه إذا الحجز باسمه فعلاً، وتنحذف صفوفه من اللوحات (الحالية والقديمة)، وسجلات تحدي اليوم (dailyClaims)، واقتراحاته المنسوبة لحسابه. حساب الدخول نفسه ما ينحذف من Firebase Auth من هاي اللوحة (يقدر يسجل دخول وينبني ملف جديد فارغ).${preBanned ? ' تنبيه: هذا اللاعب محظور — سجل الحظر الدائم يبقى بعد الحذف، فحسابه نفسه يبقى محظوراً.' : ''}`;
          if (!(await window.SullamDialog.confirm(
            `${isPin ? 'تصفير PIN لهذا اللاعب؟' : 'حذف بيانات هذا اللاعب من اللعبة؟'}\n${playerIdentity(uid, pre.fresh)}\n${scope}`,
            { danger: true }))) return;
          if (!genOk(gen)) return;
          const post = await freshPlayerIdentity(uid, pl, gen, isPin ? 'guest-pin' : undefined);
          if (post.status === 'vanished') {
            const orphan = await deleteUsernameClaim(pre.fresh, uid, gen);
            if (!genOk(gen)) return;
            const orphanNote = orphan.startsWith('deleted')
              ? ' — نظّفنا حجز الاسم اليتيم مالته'
              : (claimFailureNote(orphan) ? ` — ${claimFailureNote(orphan)}` : '');
            toast(`هذا اللاعب انحذف وانت تأكد — ما صار ${label} من عندنا، حدّثنا القائمة${orphanNote}`);
            loadPlayers(); return;
          }
          if (identityAbort(post, label)) return;
          const postTombRec = await freshTombstoneRecord(uid, gen);
          if (!genOk(gen)) return;
          const preserveBan = Boolean(post.fresh.banned) || postTombRec.banned;
          if (isPin && preserveBan) {
            toast('صار هذا اللاعب محظوراً وانت تأكد — ما انصفّر الـ PIN، حدّثنا القائمة');
            loadPlayers(); return;
          }
          // Tombstone first (safe side): if the conditional player
          // delete then fails, the ban is preserved, never lost.
          // Conditional on the tombstone version just read: a
          // concurrent unban in the gap answers 412 and aborts
          // the delete instead of resurrecting a lifted ban; no
          // ETag aborts rather than writing unconditional.
          if (preserveBan) {
            if (!postTombRec.etag) {
              toast('الخادم ما رجّع ETag لسجل الحظر — ما صار حذف بدون كتابة مشروطة تحفظ الحظر، حدّثنا القائمة وحاول مجدداً');
              loadPlayers(); return;
            }
            await dbRequest(`bannedUids/${encodeURIComponent(uid)}`, 'PUT', true,
              false, gen, ifMatch(postTombRec.etag));
            if (!genOk(gen)) return;
            if (bannedUidSet) bannedUidSet.add(uid);
          }
          // Capture erasure targets + context BEFORE the delete
          // (timeout-unknown reconciliation needs them too).
          const targets = isPin ? null : await captureErasureTargets(uid, gen);
          if (!genOk(gen)) return;
          lastDeleteContext = { kind, fresh: post.fresh, capturedKeys, targets };
          // Deletion tombstone BEFORE the delete: an in-flight /
          // queued record must not resurrect stats/boards in the
          // gap. Removed again if the delete definitively fails.
          let tombNote = '';
          if (!isPin) {
            tombNote = await tombstoneNote('PUT');
            if (!genOk(gen)) return;
          }
          // Conditional player delete (If-Match on the fresh read):
          // a profile recreated/changed in the gap is not deleted.
          try {
            await dbRequest(`players/${encodeURIComponent(uid)}`, 'DELETE',
              undefined, false, gen, ifMatch(post.etag));
          } catch (e) {
            let tn = '';
            if (!isPin && !(e && e.writeOutcomeUnknown)) {
              tn = await tombstoneNote('DELETE');
            }
            if (e && e.message === 'ETAG_MISMATCH') {
              toast(`بيانات اللاعب تغيرت وانت تأكد — ما صار ${label}، حدّثنا القائمة وراجع الهوية${tn ? ` — جزئياً: ${tn}` : ''}`);
              loadPlayers(); return;
            }
            if (tn && e && typeof e === 'object') e.tombstoneNote = tn;
            throw e;
          }
          if (!genOk(gen)) return;
          // Claim after the player is gone, ETag-conditional per
          // candidate key (stored + canonical): a new owner's
          // claim is never deleted, a missing/mismatched
          // usernameKey no longer orphans the real claim.
          if (await profileReappeared(uid, gen)) {
            toast(`${label} انطبق، بس اللاعب سجّل دخول وبنى ملفاً جديداً أثناء التنظيف — وقفنا بقية المسح حتى ما نمسح بياناته الجديدة، حدّثنا القائمة${tombNote ? ` — جزئياً: ${tombNote}` : ''}`);
            loadPlayers(); return;
          }
          const claimStatus = await deleteUsernameClaim(post.fresh, uid, gen);
          if (!genOk(gen)) return;
          let claimNote = claimFailureNote(claimStatus);
          if (claimStatus.startsWith('none') && (post.fresh.username || post.fresh.usernameKey)) {
            claimNote = 'ما لقينا حجز اسم باسمه — الاسم حر أو الحجز تحت مفتاح ثاني ما نعرفه';
          }
          const boards = await cleanupPlayerBoards(uid, gen, capturedKeys);
          if (!genOk(gen)) return;
          const notes = [...boardCleanupNote(boards), claimNote, tombNote].filter(Boolean);
          if (!isPin) {
            // Erasure: dailyClaims + historical board rows +
            // attributed suggestions (exact uid only).
            if (await profileReappeared(uid, gen)) {
              notes.push('رجع ملف اللاعب أثناء المسح — وقفنا مسح الفترات/الاقتراحات حتى ما نمسح بيانات جديدة');
              toast(`انحذفت بيانات اللاعب جزئياً — ${notes.join('؛ ')}`);
              loadPlayers(); return;
            }
            const periods = await erasePlayerPeriodRows(uid, gen, targets ? targets.periods : null);
            if (!genOk(gen)) return;
            if (periods.failed) notes.push('بعض صفوف اللوحات القديمة/dailyClaims ما انحذفت');
            const sugg = await erasePlayerSuggestions(uid, gen, targets ? targets.suggIds : null);
            if (!genOk(gen)) return;
            if (sugg.failed) notes.push('بعض اقتراحاته ما انحذفت');
            else if (sugg.deleted) notes.push(`انحذفت اقتراحاته (${sugg.deleted})`);
            renderDashboard();
          }
          toast((isPin
            ? (notes.length ? 'انصفّر الـ PIN جزئياً' : 'انصفّر الـ PIN — يقدر يسوي حساب جديد بنفس الاسم')
            : (notes.length ? 'انحذفت بيانات اللاعب جزئياً' : 'انحذفت بيانات اللاعب'))
            + (notes.length ? ` — ${notes.join('؛ ')}` : ''));
          loadPlayers();
        };

        const pinResetBtn = card.querySelector('[data-act="pin-reset"]');
        if (pinResetBtn) pinResetBtn.addEventListener('click', async () => {
          const unlockCard = beginCardAction(`player:${uid}`, pinResetBtn);
          if (!unlockCard) return;
          adminBusyStart('player-pin-reset');
          try { await runPlayerDelete('pin'); }
          catch (e) {
            if (e && e.writeOutcomeUnknown) await reconcileUnknownDelete('تصفير PIN');
            else { handleDbError(e); if (e && e.tombstoneNote) toast(e.tombstoneNote); }
          } finally { unlockCard(); adminBusyEnd('player-pin-reset'); }
        });
        const deleteBtn = card.querySelector('[data-act="delete"]');
        if (deleteBtn) deleteBtn.addEventListener('click', async () => {
          const unlockCard = beginCardAction(`player:${uid}`, deleteBtn);
          if (!unlockCard) return;
          adminBusyStart('player-delete');
          try { await runPlayerDelete('delete'); }
          catch (e) {
            if (e && e.writeOutcomeUnknown) await reconcileUnknownDelete('حذف بيانات اللاعب');
            else { handleDbError(e); if (e && e.tombstoneNote) toast(e.tombstoneNote); }
          } finally { unlockCard(); adminBusyEnd('player-delete'); }
        });
        return card;
      }
      const loadPlayersBtn = $('btn-load-players');
      if (loadPlayersBtn) loadPlayersBtn.addEventListener('click', loadPlayers);
      const playersSearch = $('players-search');
      let playerUidLookupTimer = null;
      const debouncedRenderPlayers = debounce(() => {
        renderLimits.players = 100;
        renderPlayers();
      });
      if (playersSearch) playersSearch.addEventListener('input', () => {
        debouncedRenderPlayers();
        // Exact-UID escape hatch (capped page only): wait for the
        // paste/typing to settle, then fetch that one record if it
        // is not already in the loaded page.
        clearTimeout(playerUidLookupTimer);
        const q = playersSearch.value.trim();
        if (playersCapped && /^[A-Za-z0-9_-]{16,128}$/.test(q)
            && !playerEntries.some(([uid]) => uid === q)
            && !(directPlayerEntry && directPlayerEntry[0] === q)
            && directOrphanUid !== q) {
          playerUidLookupTimer = setTimeout(() => lookupPlayerByUid(q), 600);
        }
      });
      document.querySelectorAll('[data-tab="players"]').forEach((b) => b.addEventListener('click', loadPlayers));
    })();
