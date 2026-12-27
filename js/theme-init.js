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
      var tryReload = function () {
        if (window.__sullamInGame) { setTimeout(tryReload, 5000); return; }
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
