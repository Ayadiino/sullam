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
      .replace(/گ/g, 'ك')
      .replace(/چ/g, 'ج')
      .replace(/پ/g, 'ب')
      .replace(/ڤ/g, 'ف')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
      .join(' ');
  }

  const SYNONYMS = {
    'برغر': 'برغر', 'بركر': 'برغر', 'برجر': 'برغر', 'همبرغر': 'برغر', 'همبركر': 'برغر', 'همبرجر': 'برغر',
    'بيتزا': 'بيتزا', 'بيتزه': 'بيتزا', 'باستا': 'باستا', 'معكرونه': 'باستا', 'مكرونه': 'باستا', 'سباغيتي': 'باستا',
    'شاورما': 'شاورما', 'كص': 'شاورما', 'قص': 'شاورما', 'دولمه': 'دولمه', 'دولمة': 'دولمه',
    'كبه': 'كبه', 'كبة': 'كبه', 'كنافه': 'كنافه', 'كنافة': 'كنافه', 'بقلاوه': 'بقلاوه', 'بقلاوة': 'بقلاوه',
    'كهوه': 'قهوه', 'قهوة': 'قهوه', 'جاي': 'شاي', 'چاي': 'شاي', 'سمبوسه': 'سمبوسه', 'سمبوسة': 'سمبوسه',
    'فلافل': 'فلافل', 'طعميه': 'فلافل', 'كباب': 'كباب', 'تكه': 'تكه', 'تكة': 'تكه',
  };
  function canonical(str) {
    const n = normalize(str).replace(/\s+/g, '');
    return SYNONYMS[n] || n;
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
    const cn = canonical(s);
    for (const w of VALID_UNIVERSE) {
      if (w.length >= 3 && (w.includes(n) || n.includes(w))) return true;
      const cw = canonical(w);
      if (cw.length >= 4 && editDistance(cn, cw) <= 1) return true;
    }
    return false;
  }

  function compact(str) {
    return normalize(str).replace(/\s+/g, '');
  }

  const DIALECT_PAIRS = ['قك', 'كغ', 'قغ', 'جك', 'ذز', 'ثس', 'ضظ', 'طت', 'صس', 'حخ', 'عه'];
  function subCost(x, y) {
    if (x === y) return 0;
    return DIALECT_PAIRS.some((p) => p.includes(x) && p.includes(y)) ? 0.4 : 1;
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
          dp[i - 1][j - 1] + subCost(a[i - 1], b[j - 1])
        );
      }
    }
    return dp[m][n];
  }

  // Close answers count as correct: العراق/عراق, السليمانية/سليمانية,
  // ماينكرافت/ماين كرافت, الكتاب/كتاب, small spelling slips.
  function isSubsequence(short, long) {
    let i = 0;
    for (const ch of long) { if (ch === short[i]) i += 1; if (i === short.length) return true; }
    return i === short.length;
  }

  function matchesAnswer(raw, item, exactOnly) {
    const guess = canonical(raw);
    if (!guess) return false;
    const candidates = [item.name, ...(item.aliases || [])].map(canonical).filter(Boolean);
    for (const c of candidates) {
      if (guess === c) return true;
      if (exactOnly) continue;
      // Fragment guard: a pure deletion of the answer (answer minus a
      // letter) is a fragment, not a close answer. Substitutions like
      // بركر/برغر still count via synonyms/edit distance below.
      if (guess.length < c.length && c.length <= 6 && isSubsequence(guess, c)) continue;
      const allowed = c.length >= 9 ? 2 : c.length >= 4 ? 1 : 0;
      if (allowed && editDistance(guess, c) <= allowed) return true;
    }
    return false;
  }

  window.SullamValidation = { normalize, buildUniverse, isRealWord, matchesAnswer };
})();
