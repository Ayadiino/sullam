(function () {
  'use strict';

  const VALID_UNIVERSE = new Set();

  function normalize(str) {
    if (!str) return '';
    return String(str)
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[^\u0600-\u06FFa-z0-9\s]/g, ' ')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
      .join(' ');
  }

  function buildUniverse(allQuestions) {
    VALID_UNIVERSE.clear();
    (allQuestions || []).forEach((q) => {
      (q.items || []).forEach((it) => {
        VALID_UNIVERSE.add(normalize(it.name));
        (it.aliases || []).forEach((al) => VALID_UNIVERSE.add(normalize(al)));
      });
      (q.validPool || []).forEach((v) => VALID_UNIVERSE.add(normalize(v)));
    });
  }

  function isRealWord(raw, q) {
    const s = String(raw || '').trim();
    if (s.length < 2) return false;
    if (/(.)\1{2,}/.test(s)) return false;
    const n = normalize(s);
    if (!n) return false;
    if ((q.validPool || []).some((v) => normalize(v) === n)) return true;
    if (VALID_UNIVERSE.has(n)) return true;
    for (const w of VALID_UNIVERSE) {
      if (w.length >= 3 && (w.includes(n) || n.includes(w))) return true;
    }
    return false;
  }

  function compact(str) {
    return normalize(str).replace(/\s+/g, '');
  }

  function editDistance(a, b) {
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    return dp[m][n];
  }

  // Close answers count as correct: العراق/عراق, السليمانية/سليمانية,
  // ماينكرافت/ماين كرافت, الكتاب/كتاب, small spelling slips.
  function matchesAnswer(raw, item) {
    const guess = compact(raw);
    if (!guess) return false;
    const candidates = [item.name, ...(item.aliases || [])].map(compact).filter(Boolean);
    for (const c of candidates) {
      if (guess === c) return true;
      const allowed = c.length >= 9 ? 2 : c.length >= 5 ? 1 : 0;
      if (allowed && editDistance(guess, c) <= allowed) return true;
    }
    return false;
  }

  window.SullamValidation = { normalize, buildUniverse, isRealWord, matchesAnswer };
})();
