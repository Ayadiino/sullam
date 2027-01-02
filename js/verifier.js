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
      // A signed-in user whose token fetch fails must not silently
      // become an anonymous/IP guest request (misleading errors).
      const err = new Error('verifier_session');
      err.code = 'verifier_session';
      throw err;
    }
  }

  async function call(path, payload) {
    // ONE deadline for the WHOLE call — ID-token fetch, request AND
    // body parse. Previously the timer started only after idToken()
    // resolved and was cleared before res.json(), so a hung token
    // fetch or a stalled body left callers' busy flags set forever.
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) controller.abort(); // cancel fetch/body too
        const err = new Error('verifier_timeout');
        err.code = 'verifier_timeout';
        reject(err);
      }, TIMEOUT_MS);
    });
    const work = (async () => {
      const token = await idToken();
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
      }
      const data = await res.json().catch((e) => {
        // An abort mid-body is a timeout, not an empty success.
        if ((controller && controller.signal.aborted) || (e && e.name === 'AbortError')) {
          const err = new Error('verifier_timeout');
          err.code = 'verifier_timeout';
          throw err;
        }
        if (res.ok) {
          const err = new Error('verifier_bad_response');
          err.code = 'verifier_bad_response';
          throw err;
        }
        return {};
      });
      if (!res.ok) {
        const err = new Error(data.error || `verifier_${res.status}`);
        err.code = data.error || '';
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    })();
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  window.SullamVerifier = {
    enabled: () => Boolean(base()),
    titles: () => call('/api/bank/titles', {}),
    start: (payload) => call('/api/round/start', payload),
    guess: (roundId, guess, questionId) => call('/api/round/guess', { roundId, guess, questionId: questionId || '' }), // questionId binds Golden guesses to the seen question (worker stale check)
    // expectedHintsUsed: worker stale guard — a second tab that
    // already bought a hint makes this a 409 stale_hint resync
    // instead of a second -20 charge (idempotent replay by
    // hintRequestId is checked first worker-side, so a lost
    // response still replays free). Omitted when unknown.
    hint: (roundId, questionId, hintRequestId, expectedHintsUsed) => call('/api/round/hint', {
      roundId, questionId: questionId || '', hintRequestId: hintRequestId || '',
      ...(Number.isFinite(Number(expectedHintsUsed)) && expectedHintsUsed != null
        ? { expectedHintsUsed: Math.max(0, Math.round(Number(expectedHintsUsed))) } : {}),
    }),
    next: (roundId, fromQuestionId, skip) => call('/api/round/next', { roundId, fromQuestionId: fromQuestionId || '', skip: !!skip }),
    finish: (roundId, reveal) => call('/api/round/finish', { roundId, reveal: Boolean(reveal) }),
    view: (roundId) => call('/api/round/view', { roundId }),
    // xp = local retention total for stats.xp max-sync (rounds12-20)
    record: (token, xp) => call('/api/result/record', { token, xp: Number(xp) || 0 }),
    // Server rate-limited writes (direct RTDB creates close in rules
    // Phase B): suggest(payload) -> {ok, id, created|already};
    // claimUsername(key) -> {ok, claimed, taken, key}. Rate limits
    // surface as err.code 'rate_limited' with err.data.retryAfterMs
    // (and err.data.daily for the suggestion day cap).
    // v182 visit-source count: anonymous, fire-and-forget, no
    // token attached. Failure is silent — counting must never
    // affect gameplay.
    visit: (src) => {
      try {
        if (!base()) return;
        fetch(`${base()}/api/visit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ src: String(src || '') }),
          keepalive: true,
        }).catch(() => {});
      } catch (e) { /* silent */ }
    },
    suggest: (payload) => call('/api/suggest', payload || {}),
    claimUsername: (key) => call('/api/username/claim', { key: String(key || '') }),
  };
})();
