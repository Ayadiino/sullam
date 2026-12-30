(function () {
  'use strict';

  const VALID_UNIVERSE = new Set();

  function normalize(str) {
    if (!str) return '';
    // v139 folds: NFKC + Latin accent fold, Arabic-Indic and Persian
    // digits to ASCII, Persian yeh/kaf to Arabic — any typing variant
    // of the same answer must match.
    return String(str)
      .normalize('NFKC').normalize('NFD')
      .replace(/[\u0300-\u036F]/g, '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
      .replace(/ی/g, 'ي').replace(/ک/g, 'ك').replace(/ۀ/g, 'ه')
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[^؀-ۿa-z0-9\s]/g, ' ')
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
      // Strip definite article except Allah: الله is not ال+له (v139).
      .map((w) => (w.length > 3 && w.startsWith('ال') && !w.startsWith('الله') ? w.slice(2) : w))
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
    // v137: substring containment no longer makes a guess a real word
    // (fragment oracle: guessing part of an answer cost an attempt
    // and confirmed containment). Exact/close edit distance only.
      const cw = canonical(w);
      // v137: short/fragment guesses are not real words via edit
      // distance either (برغ must not confirm برغر containment).
      if (cn.length >= 4 && cw.length >= 4 && !(cn.length < cw.length && isSubsequence(cn, cw))
          && editDistance(cn, cw) <= 1) return true;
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
        // v139 adjacent transposition costs 1, not 2.
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
        }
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
      // v137 close-answer tightening: short candidates (<=4) are exact
      // only; a pure-deletion fragment of ANY length is not close;
      // edit distance must be > 0 here (exact handled above; 0.4 = dialect sub)
      // and the guess may not be shorter than candidate-allowed.
      if (guess.length < c.length && isSubsequence(guess, c)) continue;
      const allowed = c.length >= 9 ? 2 : c.length >= 5 ? 1 : 0;
      if (!allowed || guess.length < c.length - allowed) continue;
      const dist = editDistance(guess, c);
      if (dist >= 0.4 && dist <= allowed) return true;
    }
    return false;
  }

  window.SullamValidation = { normalize, canonical, buildUniverse, isRealWord, matchesAnswer }; // v137 canonical exported for wrong-guess dedupe
})();
