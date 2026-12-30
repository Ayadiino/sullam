/* Sync theme immediately to prevent white flash.
   External file (not inline) so CSP script-src needs no 'unsafe-inline'. */
(function () {
  try {
    var t = localStorage.getItem('sullam_theme');
    if (t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
  if ('serviceWorker' in navigator) {
    // Reload once when a NEW worker takes control (deploy), so an open /
    // installed PWA never keeps running stale HTML/JS for days. Guarded
    // so first install (no previous controller) does not reload.
    var hadController = Boolean(navigator.serviceWorker.controller);
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) return;
      // Defer reload mid-game: never yank a live round for an update.
      var busyUi = function () {
        if (window.__sullamInGame) return true;
        // Result review (end modal closed, revealed ladder / Daily card
        // on the play screen): not in-game any more, but an update
        // reload still yanks what the player is reading (v117).
        if (window.__sullamResultReview) return true;
        // Lobby waiting on friends, open modal/drawer, or a form being
        // typed in: an update reload must not yank that state (v110).
        var friends = document.getElementById('screen-friends');
        if (friends && !friends.classList.contains('hidden') && friends.offsetParent !== null) return true;
        var drawer = document.getElementById('profile-drawer');
        if (drawer && !drawer.classList.contains('hidden')) return true;
        var modals = document.querySelectorAll('[id^="modal-"]');
        for (var i = 0; i < modals.length; i++) if (!modals[i].classList.contains('hidden')) return true;
        // In-app confirm/prompt dialog (surrender, share…) is not a
        // modal-* node: reloading yanks it and any typed prompt (v111).
        if (document.querySelector('.sd-backdrop')) return true;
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
        var ae = document.activeElement;
        if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && isOpen(ae)) return true;
        var fields = document.querySelectorAll('#login-gate input, #profile-drawer input, #modal-suggest input, #modal-suggest textarea, #question-form input, #question-form textarea, #cat-form input, #login-email, #login-password');
        for (var j = 0; j < fields.length; j++) if (fields[j].value && isOpen(fields[j])) return true;
        return false;
      };
      var tryReload = function () {
        if (busyUi()) { setTimeout(tryReload, 5000); return; }
        reloading = true;
        window.location.reload();
      };
      tryReload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        var check = function () { reg.update().catch(function () {}); };
        check();
        setInterval(check, 30 * 60 * 1000);
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') check();
        });
        window.addEventListener('focus', check);
      }).catch(function () {});
    });
  }
})();
