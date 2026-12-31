(function () {
  'use strict';
  // Server answer-verifier feature flag. Empty = disabled: gameplay is
  // exactly as before and no verifier requests are made.
  // To enable after deploying worker/ (see docs/SERVER_VERIFIER.md), set to
  // the Worker origin, e.g. 'https://sullam-verifier.<account>.workers.dev'
  // or '/api' style same-origin base if routed through the site Worker.
  // This is a public URL, not a secret.
  window.SULLAM_VERIFIER_URL = 'https://sullam-verifier.mhamadfaruq28.workers.dev';
})();
