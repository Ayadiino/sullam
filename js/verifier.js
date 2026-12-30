(function () {
  'use strict';
  // Client for the server answer verifier (worker/). Disabled unless
  // window.SULLAM_VERIFIER_URL is set in js/verifier-config.js.
  // When enabled, solo/daily/golden guesses are checked server-side
  // and this browser never receives answers/aliases/facts before reveal.
  const base = () => String(window.SULLAM_VERIFIER_URL || '').replace(/\/$/, '');
  const TIMEOUT_MS = 8000;

  async function idToken() {
    try {
      if (window.SullamMultiplayer && window.SullamMultiplayer.getIdToken) {
        return await window.SullamMultiplayer.getIdToken();
      }
      const user = window.firebase && firebase.auth && firebase.auth().currentUser;
      return user ? await user.getIdToken() : '';
    } catch (e) {
      return '';
    }
  }

  async function call(path, payload) {
    const token = await idToken();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch(`${base()}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload || {}),
        signal: controller ? controller.signal : undefined,
      });
    } catch (e) {
      const err = new Error(e && e.name === 'AbortError' ? 'verifier_timeout' : 'verifier_network');
      err.code = err.message;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `verifier_${res.status}`);
      err.code = data.error || '';
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  window.SullamVerifier = {
    enabled: () => Boolean(base()),
    titles: () => call('/api/bank/titles', {}),
    start: (payload) => call('/api/round/start', payload),
    guess: (roundId, guess) => call('/api/round/guess', { roundId, guess }),
    hint: (roundId, questionId, hintRequestId) => call('/api/round/hint', { roundId, questionId: questionId || '', hintRequestId: hintRequestId || '' }), // v137 idempotent hint replay
    next: (roundId, fromQuestionId, skip) => call('/api/round/next', { roundId, fromQuestionId: fromQuestionId || '', skip: !!skip }),
    finish: (roundId, reveal) => call('/api/round/finish', { roundId, reveal: Boolean(reveal) }),
    record: (token) => call('/api/result/record', { token }), // v137 streak computed server-side
  };
})();
