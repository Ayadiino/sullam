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
    window.addEventListener('load', function () { navigator.serviceWorker.register('./sw.js').catch(function () {}); });
  }
})();
