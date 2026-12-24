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

  window.SullamValidation = { normalize, buildUniverse, isRealWord };
})();
