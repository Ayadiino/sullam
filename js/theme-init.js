/* Sync theme + language/dir immediately to prevent white flash and
   an Arabic-RTL first paint for English players.
   External file (not inline) so CSP script-src needs no 'unsafe-inline'. */
(function () {
  var root = document.documentElement;
  // Critical canvas colours (match --bg-paper) + native color-scheme,
  // injected from this head script so they apply before body paint
  // even while the stylesheets are still loading. Class-driven, so
  // the in-page toggle keeps working with no inline-style override.
  try {
    var st = document.createElement('style');
    st.textContent = ':root{color-scheme:light;background:#FAF5EB}'
      + 'html.dark{color-scheme:dark;background:#181613}';
    (document.head || root).appendChild(st);
  } catch (e) {}
  var osDark = function () {
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return false; }
  };
  var storedTheme = function () {
    var t = null;
    try { t = localStorage.getItem('sullam_theme'); } catch (e) { return null; }
    if (t !== 'dark' && t !== 'light') {
      // Invalid/corrupt value: clear it and fall back to the OS
      // preference instead of pinning light on an OS-dark device.
      if (t) { try { localStorage.removeItem('sullam_theme'); } catch (e) {} }
      return null;
    }
    return t;
  };
  var applyTheme = function () {
    var t = storedTheme();
    var dark = t === 'dark' || (!t && osDark());
    root.classList.toggle('dark', dark);
    // Pages ship TWO theme-color metas (light/dark media queries);
    // setting only the first left browser chrome stale (a97/a99).
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', dark ? '#181613' : '#FAF5EB');
    // Cross-tab theme/sound: sync toggle icons/aria-pressed here,
    // since app.js only syncs them on init/click (a98/a100).
    var moon = document.getElementById('icon-moon');
    var sun = document.getElementById('icon-sun');
    if (moon) moon.classList.toggle('hidden', dark);
    if (sun) sun.classList.toggle('hidden', !dark);
    var bt = document.getElementById('btn-theme');
    if (bt) bt.setAttribute('aria-pressed', dark ? 'true' : 'false');
  };
  applyTheme();
  // The admin panel is Arabic-only; never flip its direction.
  var isAdmin = /management-/.test(window.location.pathname || '');
  // Bilingual-by-design pages (404) keep their authored lang/dir:
  // flipping root to en/ltr made screen readers pronounce the Arabic
  // blocks as English. Marker is on <html> (readable in <head>),
  // because the 404 page is served at arbitrary nested paths where
  // a pathname check cannot recognise it.
  var isBilingual = root.hasAttribute('data-bilingual');
  var applyLang = function () {
    if (isAdmin || isBilingual) return;
    var lang = 'ar';
    try { lang = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar'; } catch (e) {}
    root.lang = lang;
    root.dir = lang === 'en' ? 'ltr' : 'rtl';
    // Meta description follows the language too (EN text rides on
    // data-en-description; the authored Arabic is captured once).
    try {
      var desc = document.querySelector('meta[name="description"]');
      if (desc && desc.dataset.enDescription) {
        if (!desc.dataset.arDescription) desc.dataset.arDescription = desc.getAttribute('content') || '';
        desc.setAttribute('content', lang === 'en' ? desc.dataset.enDescription : desc.dataset.arDescription);
      }
    } catch (e) {}
  };
  applyLang();
  // EN static flash: hide the Arabic static shell until i18n.js
  // has translated it (it removes .i18n-pending on first apply).
  // Inline critical CSS from this head script; a timeout fallback
  // guarantees the page can never stay hidden if i18n fails.
  try {
    // Only pages whose script removes .i18n-pending may hide: the
    // bilingual 404 loads theme-init but no i18n.js, so EN users
    // stared at a blank page for the full 3s fallback (a57/a59/a94).
    // Marker, not pathname: index/privacy carry data-i18n-shell on
    // <html>; the old pathname regex missed preview subpaths and
    // any non-canonical serving path, flashing Arabic at EN users.
    var isShellPage = root.hasAttribute('data-i18n-shell');
    if (!isAdmin && isShellPage && root.lang === 'en') {
      root.classList.add('i18n-pending');
      var st2 = document.createElement('style');
      st2.textContent = 'html.i18n-pending body{visibility:hidden}';
      (document.head || root).appendChild(st2);
      setTimeout(function () { root.classList.remove('i18n-pending'); }, 3000);
    }
  } catch (e) {}
  // Cross-tab sync + OS auto-dark changes (only while the player has
  // not pinned an explicit theme).
  window.addEventListener('storage', function (e) {
    if (e.key === 'sullam_theme') applyTheme();
    else if (e.key === 'sullam_lang') applyLang();
    else if (e.key === 'sullam_sfx_muted' || e.key === 'sullam_music_muted') {
      var sfxOff = false, musicOff = false;
      try {
        sfxOff = localStorage.getItem('sullam_sfx_muted') === '1';
        musicOff = localStorage.getItem('sullam_music_muted') === '1';
      } catch (err) {}
      var pairs = [['icon-sound-on', sfxOff], ['icon-sound-off', !sfxOff],
        ['icon-music-on', musicOff], ['icon-music-off', !musicOff]];
      for (var i = 0; i < pairs.length; i++) {
        var el = document.getElementById(pairs[i][0]);
        if (el) el.classList.toggle('hidden', pairs[i][1]);
      }
      var bs = document.getElementById('btn-sound');
      if (bs) bs.setAttribute('aria-pressed', sfxOff ? 'true' : 'false');
      var bm = document.getElementById('btn-music');
      if (bm) bm.setAttribute('aria-pressed', musicOff ? 'true' : 'false');
      // Gate mute mirrors the combined state (label = state text,
      // as syncGateControls writes it); it used to stay stale here.
      var gm = document.getElementById('gate-btn-mute');
      if (gm) {
        var allOff = sfxOff && musicOff;
        var gmEn = (document.documentElement.lang || '').indexOf('en') === 0;
        gm.textContent = gmEn ? (allOff ? 'Sound: off' : 'Sound: on') : (allOff ? 'الصوت: مكتوم' : 'الصوت: شغال');
        gm.setAttribute('aria-label', gm.textContent);
        gm.setAttribute('aria-pressed', allOff ? 'true' : 'false');
      }
    }
  });
  try {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onOsChange = function () { if (!storedTheme()) applyTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onOsChange);
    else if (mq.addListener) mq.addListener(onOsChange);
  } catch (e) {}
  if ('serviceWorker' in navigator) {
    // Reload once when a NEW worker takes control (deploy), so an open /
    // installed PWA never keeps running stale HTML/JS for days. Guarded
    // so first install (no previous controller) does not reload.
    var hadController = Boolean(navigator.serviceWorker.controller);
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; } // first install: no reload, but later updates this session count
      if (reloading) return;
      // Defer reload mid-game: never yank a live round for an update.
      var busyUi = function () {
        // Only OPEN inputs count (v112): a value left in a hidden gate /
        // drawer / modal field (e.g. the login email after sign-in) used
        // to defer the update reload forever.
        var isOpen = function (el) {
          if (!el || (el.closest && el.closest('.hidden'))) return false;
          var r = el.getClientRects && el.getClientRects();
          if (!r || !r.length) return false;
          var cs = window.getComputedStyle ? getComputedStyle(el) : null;
          return !cs || (cs.display !== 'none' && cs.visibility !== 'hidden');
        };
        if (window.__sullamInGame) return true;
        // Admin import/paste in progress (flag set by the admin code):
        // an update reload mid-import would abort the write (round6).
        if (window.__sullamAdminBusy) return true;
        // Pasted-but-not-yet-applied bulk text is unsaved work even if
        // the paste box was toggled shut around it — but only while
        // the question modal is still open (round7). Once the modal
        // closes (saved or abandoned) the admin code drops its
        // paste-pending busy flag and clears the textarea on next
        // open, so leftover text in the closed modal is consumed
        // work: counting it here would resurrect the defer forever.
        // A missing modal node keeps the old fail-safe defer.
        var paste = document.getElementById('paste-textarea');
        var pasteModal = document.getElementById('modal-question');
        if (paste && paste.value && (!pasteModal || !pasteModal.classList.contains('hidden'))) return true;
        // Visible import/paste UI: the bulk-paste box inside
        // #modal-question, a chosen JSON import file awaiting import
        // (#json-import-file in #tab-tools — mere visibility of the
        // tools tab is idle state, not work, so only a selected file
        // counts), and any import/paste modal if one is added.
        if (isOpen(document.getElementById('paste-box'))) return true;
        var importFile = document.getElementById('json-import-file');
        if (importFile && ((importFile.files && importFile.files.length) || importFile.value)) return true;
        var importModals = document.querySelectorAll('[id^="modal-"][id*="import"], [id^="modal-"][id*="paste"], [id*="import-modal"], [id*="paste-modal"]');
        for (var k = 0; k < importModals.length; k++) if (isOpen(importModals[k])) return true;
        // Result review (end modal closed, revealed ladder / Daily card
        // on the play screen): not in-game any more, but an update
        // reload still yanks what the player is reading (v117).
        if (window.__sullamResultReview) return true;
        // Open modal/drawer or a form being typed in: an update
        // reload must not yank that state (v110).
        var drawer = document.getElementById('profile-drawer');
        if (drawer && !drawer.classList.contains('hidden')) return true;
        // isOpen(), not a bare hidden-class check (round10): the
        // selector also matches non-root children such as
        // #modal-lb-date / #modal-lb-body inside #modal-leaderboard,
        // which never carry .hidden themselves — the old check read
        // them as a permanently open modal, so busyUi() stayed true
        // forever and the update reload never fired on index.
        // isOpen() walks closest('.hidden'), so children of a closed
        // modal do not count, while a genuinely open modal root
        // (visible, has client rects) still defers the reload.
        var modals = document.querySelectorAll('[id^="modal-"]');
        for (var i = 0; i < modals.length; i++) if (isOpen(modals[i])) return true;
        // In-app confirm/prompt dialog (surrender, share…) is not a
        // modal-* node: reloading yanks it and any typed prompt (v111).
        if (document.querySelector('.sd-backdrop')) return true;
        var ae = document.activeElement;
        if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && isOpen(ae)) return true;
        var fields = document.querySelectorAll('#login-gate input, #profile-drawer input, #modal-suggest input, #modal-suggest textarea, #question-form input, #question-form textarea, #cat-form input, #login-email, #login-password');
        for (var j = 0; j < fields.length; j++) if (fields[j].value && isOpen(fields[j])) return true;
        return false;
      };
      var breakerRetryScheduled = false;
      var announceUpdate = function () {
        // Never reload unannounced (focus/reading position loss,
        // incl. privacy/404 which have no #toast): a visible
        // bilingual aria-live banner, then a short delay.
        try {
          if (document.getElementById('sullam-update-banner')) return;
          var en = (document.documentElement.lang || '').indexOf('en') === 0;
          var banner = document.createElement('div');
          banner.id = 'sullam-update-banner';
          banner.setAttribute('role', 'status');
          banner.setAttribute('aria-live', 'polite');
          banner.textContent = isBilingual
            ? 'يتوفر تحديث — سيُعاد تحميل الصفحة · Update available — reloading'
            : en ? 'Update available — reloading the page'
              : 'يتوفر تحديث — سيُعاد تحميل الصفحة';
          banner.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:400;margin-inline:auto;width:max-content;max-width:calc(100vw - 24px);padding:10px 16px;border:2px solid var(--border,#2B2620);border-radius:14px;background:var(--bg-card,#FFFDF7);color:var(--ink,#2B2620);font-weight:700;font-size:14px;text-align:center;box-shadow:3px 3px 0 var(--shadow,#2B2620)';
          (document.body || root).appendChild(banner);
        } catch (e) {}
      };
      // Claim the cross-tab reload slot. Returns 'claimed',
      // 'wait' (another tab claimed recently), or 'breaker'.
      var claimReloadSlot = function () {
        try {
          var now = Date.now();
          var last = Number(localStorage.getItem('sullam_sw_reload_at')) || 0;
          // A future-dated stamp (clock skew/corruption) deferred
          // the update reload forever (a70): ignore it.
          if (last > now) last = 0;
          if (now - last < 4000) return 'wait';
          // Reload-loop breaker (a66): if served sw.js flaps between
          // versions, controllerchange reloads must not loop.
          try {
            var stamps = JSON.parse(sessionStorage.getItem('sullam_sw_reloads') || '[]')
              .filter(function (t) { return now - t < 60000; });
            if (stamps.length >= 3) return 'breaker';
            stamps.push(now);
            sessionStorage.setItem('sullam_sw_reloads', JSON.stringify(stamps));
          } catch (e2) {}
          localStorage.setItem('sullam_sw_reload_at', String(now));
        } catch (e) {}
        return 'claimed';
      };
      var tryReload = function () {
        if (busyUi()) { setTimeout(tryReload, 5000); return; }
        // Multi-tab coordination: tabs claim a reload slot and
        // stagger, instead of every open tab reloading in the same
        // instant. The claim read-check-write runs under a Web Lock
        // where available — a bare localStorage RMW let two tabs
        // both read the stale stamp and both reload together.
        var proceed = function (claim) {
          if (claim === 'wait') { setTimeout(tryReload, 4100); return; }
          if (claim === 'breaker') {
            // Do not strand the tab on the old shell forever:
            // retry once the 60s breaker window has expired.
            if (!breakerRetryScheduled) {
              breakerRetryScheduled = true;
              setTimeout(function () { breakerRetryScheduled = false; tryReload(); }, 61000);
            }
            return;
          }
          announceUpdate();
          setTimeout(function () {
            if (busyUi()) { setTimeout(tryReload, 5000); return; }
            reloading = true;
            window.location.reload();
          }, 2500);
        };
        if (navigator.locks && navigator.locks.request) {
          navigator.locks.request('sullam-sw-reload', function () { return claimReloadSlot(); })
            .then(proceed, function () { proceed(claimReloadSlot()); });
        } else {
          proceed(claimReloadSlot());
        }
      };
      tryReload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function (reg) {
        var lastCheck = 0;
        var check = function () {
          // Throttle focus/visibility/pageshow storms (a66).
          var now = Date.now();
          if (now - lastCheck < 5 * 60 * 1000) return;
          lastCheck = now;
          reg.update().catch(function () {});
        };
        check();
        setInterval(check, 30 * 60 * 1000);
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') check();
        });
        window.addEventListener('focus', check);
        // bfcache restore: check for a newer worker too.
        window.addEventListener('pageshow', function (ev) {
          if (ev.persisted) check();
        });
      }).catch(function () {});
    });
  }
})();
