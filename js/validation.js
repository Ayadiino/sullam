(function () {
  'use strict';

  // Round11: exact normalized forms + canonical forms bucketed by
  // length, precomputed in buildUniverse so a guess never
  // canonicalises the whole universe (mirror of worker validation).
  const VALID_UNIVERSE = { exact: new Set(), byLength: new Map(), deletions: new Map(), canonicalExact: new Set() };

  // Words whose leading ال is part of the word/name, not the
  // definite article (ألمانيا != مانيا, إلياس != ياس, ألغاز != غاز).
  // Checked on the hamza-folded form; the definite form still
  // strips once onto the exception (الألمنيوم -> المنيوم ==
  // ألمنيوم), which also fixes ال-initial science terms.
  const AL_EXCEPTIONS = new Set(['المانيا', 'البانيا', 'الاسكا',
    'البرتا', 'الينوي', 'الياس', 'اليس', 'اليسا', 'الفريد', 'البرت',
    'الكسندر', 'الدو', 'الهام', 'الغاز', 'العاب', 'الوان', 'الحان',
    'القاب', 'الماس', 'الان', 'المنيوم', 'الومنيوم', 'الكترون',
    'الكان', 'التزام', 'التهاب', 'التماس', 'التصاق', 'التحام']);
  function normalize(str) {
    if (!str) return '';
    // v139 folds: NFKC + Latin accent fold, Arabic-Indic and Persian
    // digits to ASCII, Persian yeh/kaf to Arabic — any typing variant
    // of the same answer must match.
    return String(str)
      .normalize('NFKC')
      // Round11 folds NFD cannot do: ß/æ/œ/ø/đ, & as the word "and"
      // (Tom & Jerry == Tom and Jerry), Arabic punctuation ؟،؛ as
      // separators (they sit inside the Arabic block the charset
      // below keeps, so ملح؟ used to fail while ملح! passed).
      .replace(/ß/g, 'ss').replace(/ẞ/g, 'SS')
      .replace(/æ/g, 'ae').replace(/Æ/g, 'AE')
      .replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
      .replace(/ø/g, 'o').replace(/Ø/g, 'O')
      .replace(/đ/g, 'd').replace(/Đ/g, 'D')
      .replace(/&/g, ' and ')
      .replace(/[؟،؛]/g, ' ')
      // Arabic numeric punctuation folds to the Latin forms so
      // ٥٠٪ == 50% and ١٫٥ == 1.5 (they survived inside the
      // Arabic charset block before); µ/μ is a unit prefix, not
      // silence (µm != m); .NET is not the word "net".
      .replace(/٪/g, '%').replace(/٫/g, '.').replace(/٬/g, ',')
      .replace(/[µμ]/g, 'micro').replace(/−/g, '-')
      .replace(/\.net(?![a-z])/gi, ' dotnet ')
      .normalize('NFD')
      .replace(/[\u0300-\u036F]/g, '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
      .replace(/ی/g, 'ي').replace(/ک/g, 'ك').replace(/ۀ/g, 'ه')
      // Kurdish letters (هەولێر): ە->ه ێ->ي ڕ->ر ڵ->ل ۆ->و
      .replace(/ە/g, 'ه').replace(/ێ/g, 'ي').replace(/ڕ/g, 'ر')
      .replace(/ڵ/g, 'ل').replace(/ۆ/g, 'و')
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[\u0600-\u0605\u0610-\u061A\u061C\u06D6-\u06ED\u06DD]/g, '') // worker parity: Arabic format/Quranic marks are not answer identity
      // Scientifically meaningful punctuation survives via
      // placeholders: decimal point / exponent / percent /
      // leading minus are identity (1.5 != 15, -5 != 5,
      // 10^3 != 103), while thousands commas and stray
      // dots (U.S.A.) still fold away.
      .replace(/(\d),(\d)/g, '$1$2')
      .replace(/(\d)\.(\d)/g, '$1\uE000$2')
      .replace(/(\d)\^(\d)/g, '$1\uE002$2')
      .replace(/(\d)%/g, '$1\uE001')
      .replace(/(^|\s)-(\d)/g, '$1\uE003$2')
      .replace(/[^؀-ۿa-z0-9+#\uE000-\uE003\s]/g, ' ') // +# kept: C, C++ and C# are different answers
      .replace(/\uE000/g, '.').replace(/\uE001/g, '%')
      .replace(/\uE002/g, '^').replace(/\uE003/g, '-')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      // Hamza-seat variants: مسئول == مسؤول, شئون == شؤون,
      // رءوس == رؤوس (ئو/ءو fold to ؤو before the seat folds;
      // شيء/رئيس keep ئ -> ي, سؤال keeps ؤ -> و).
      .replace(/ئو/g, 'ؤو').replace(/ءو/g, 'ؤو')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ء/g, '') // سما == سماء, شي == شيء
      .replace(/گ/g, 'ك')
      .replace(/چ/g, 'ج')
      .replace(/پ/g, 'ب')
      .replace(/ڤ/g, 'ف')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      // Strip definite article except Allah: الله is not ال+له (v139).
      .filter((w) => w !== 'ال') // آل سعود == سعود: standalone ال is not identity
      .map((w) => (w.length > 3 && w.startsWith('ال') && w !== 'الله' && w !== 'اللهم' && !AL_EXCEPTIONS.has(w) ? w.slice(2) : w)) // الله/اللهم exempt; اللهب -> لهب
      .join(' ');
  }

  // Null-prototype: canonical('constructor') must not resolve
  // through Object.prototype (worker parity).
  const SYNONYMS = Object.assign(Object.create(null), {
    'برغر': 'برغر', 'بركر': 'برغر', 'برجر': 'برغر', 'همبرغر': 'برغر', 'همبركر': 'برغر', 'همبرجر': 'برغر',
    'بيتزا': 'بيتزا', 'بيتزه': 'بيتزا', 'باستا': 'باستا', 'معكرونه': 'معكرونه', 'مكرونه': 'معكرونه', 'سباغيتي': 'سباغيتي',
    'شاورما': 'شاورما', 'كص': 'شاورما', 'دولمه': 'دولمه', 'دولمة': 'دولمه',
    'كبه': 'كبه', 'كبة': 'كبه', 'كنافه': 'كنافه', 'كنافة': 'كنافه', 'بقلاوه': 'بقلاوه', 'بقلاوة': 'بقلاوه',
    'كهوه': 'قهوه', 'قهوة': 'قهوه', 'جاي': 'شاي', 'چاي': 'شاي', 'سمبوسه': 'سمبوسه', 'سمبوسة': 'سمبوسه',
    'فلافل': 'فلافل', 'طعميه': 'فلافل', 'كباب': 'كباب', 'تكه': 'تكه', 'تكة': 'تكه',
    // True synonyms / short forms only (never hypernyms:
    // سباغيتي/معكرونة stay distinct from باستا, قص stays
    // distinct from شاورما). Keys are joined canonical forms
    // after ال-stripping and English plural folding, so e.g.
    // "United States" arrives as unitedstate.
    'سباكيتي': 'سباغيتي', 'راشي': 'طحينه', 'طرشي': 'مخلل',
    'فيولين': 'كمان', 'دربكه': 'طبله', 'دربوكه': 'طبله',
    'تفاحه': 'تفاح', 'موزه': 'موز', 'جبنه': 'جبن', 'بيضه': 'بيض',
    'برتقاله': 'برتقال', 'شيتا': 'فهد', 'ببر': 'نمر',
    'خرتيت': 'وحيدقرن', 'سيدقشطه': 'فرسنهر',
    'مملكهمتحده': 'بريطانيا', 'ولاياتمتحده': 'امريكا',
    'ولاياتمتحدهامريكيه': 'امريكا', 'جمهوريهمصر': 'مصر',
    'جمهوريهمصرعربيه': 'مصر', 'جمهوريهعراق': 'عراق',
    'مملكهعربيهسعوديه': 'سعوديه', 'اماراتعربيهمتحده': 'امارات',
    'جولف': 'غولف', 'رجبي': 'ركبي', 'بوكس': 'ملاكمه',
    'فوتبول': 'كرهقدم', 'مونديال': 'كاسعالم',
    'ببجي': 'pubg', 'فيفا': 'fifa', 'بايثون': 'python',
    'جافاسكريبت': 'javascript', 'ماينكرافت': 'minecraft',
    'واتساب': 'whatsapp', 'فورتنايت': 'fortnite',
    'soccer': 'football', 'pingpong': 'tabletennis', 'f1': 'formula1',
    'fiddle': 'violin', 'aubergine': 'eggplant',
    'courgette': 'zucchini', 'coriander': 'cilantro',
    'hamburger': 'burger', 'frenchfry': 'fry',
    'killerwhale': 'orca', 'cougar': 'puma', 'mountainlion': 'puma',
    'hippopotamus': 'hippo', 'uk': 'britain',
    'unitedkingdom': 'britain', 'greatbritain': 'britain',
    'usa': 'america', 'unitedstate': 'america',
    'unitedstateofamerica': 'america', 'ksa': 'saudiarabia',
    'uae': 'emirate', 'unitedarabemirate': 'emirate',
    'republicofiraq': 'iraq', 'newyorkcity': 'newyork',
    'mexicocity': 'mexico', 'cs2': 'counterstrike2',
    'beatle': 'beatles',
  });
  
  // Generic category prefix is not answer identity ONLY in the
  // unambiguous forms: bare Mount/مدينة/نهر (Mount Everest, مدينة
  // بغداد, نهر النيل) and "<generic> of X" (City of London). Other bare category nouns form compound
  // names whose remainder is a DIFFERENT answer (mountain lion !=
  // lion, sea turtle != turtle, جزيرة العرب != العرب, بحر العرب,
  // جبل طارق, River Phoenix, Lake District), so mountain/sea/
  // island/جزيره/بحر/جبل/... never strip bare. Repeated safe
  // prefixes strip repeatedly (مدينة مدينة بغداد, Mount Mount
  // Everest, the the Beatles); a bare prefix stays itself and a
  // 2-char remainder still strips (مدينة قم, Mount Io).
  // Worker parity (worker/src/validation.js).
  const GENERIC_OF_PREFIXES = new Set(['city', 'river', 'mount',
    'mountain', 'lake', 'island', 'islands', 'capital',
    'governorate', 'emirate', 'sultanate', 'desert', 'peak',
    'peninsula']); // political/region generics (state/
  // republic/kingdom/gulf/sea/...) do NOT strip: Republic
  // of China != China, Gulf of Mexico != Mexico, State of
  // New York != New York. Official forms that should match
  // their short name are SYNONYMS above (Republic of Iraq).
  const BARE_GENERIC_PREFIXES = new Set(['mount', 'river', 'مدينه', 'نهر',
    'عاصمه', 'اماره', 'سلطنه', 'جزر', 'لغه', 'تطبيق', 'برنامج']);
  // لعبه deliberately absent: لعبة الحبار != الحبار.
  const TRAILING_GENERIC = new Set(['river', 'app', 'language',
    'عاصمه']); // Nile River == Nile, WhatsApp app == WhatsApp;
  // trailing city does not strip (Kansas City != Kansas) —
  // known city forms are SYNONYMS (New York City, Mexico City).
  const NO_STRIP_JOINED = new Set(['cityofgod', 'riverphoenix', 'مدينهجزاير',
    'جزرقمر']); // City of God != God, مدينة الجزائر != الجزائر
  // (city vs country), جزر القمر != القمر
  const stripGenericPrefix = (input) => {
    let words = input;
    if (NO_STRIP_JOINED.has(words.join(''))) return words;
    for (;;) {
      if (words.length > 1
          && TRAILING_GENERIC.has(words[words.length - 1])
          && words.slice(0, -1).join('').length >= 2) {
        words = words.slice(0, -1); continue;
      }
      if (words.length > 1 && words[0] === 'the'
          && words.slice(1).join('').length >= 2) { words = words.slice(1); continue; }
      if (words.length <= 1) return words;
      if (words[1] === 'of' && GENERIC_OF_PREFIXES.has(words[0])) {
        if (words.slice(2).join('').length < 2) return words;
        words = words.slice(2); continue;
      }
      if (!BARE_GENERIC_PREFIXES.has(words[0])) return words;
      if (words.slice(1).join('').length < 2) return words;
      words = words.slice(1);
    }
  };
  // Mixed/foreign-script guard (bank validation, worker parity):
  // a token mixing Arabic and Latin letters (الدodo) is
  // unguessable, and so is any letter outside the Arabic/Latin
  // scripts (Cyrillic/Greek/Hebrew/CJK/...): normalize() strips
  // those letters, so a name carrying them could never be typed
  // to match and silently canonicalised to a different word.
  // Tokens split on anything that is not a letter/mark, so
  // legitimate forms stay legal: Arabic and Latin as SEPARATE
  // tokens (محمد Ali), symbols/digits attached to one script
  // (C++, C#, H2O, بغداد 2024).
  const ARABIC_LETTER = /\p{Script=Arabic}/u;
  const LATIN_LETTER = /\p{Script=Latin}/u;
  const ANY_LETTER = /\p{L}/u;
  function hasMixedScriptToken(str) {
    for (const token of String(str || '').split(/[^\p{L}\p{M}]+/u)) {
      if (!token) continue;
      if (ARABIC_LETTER.test(token) && LATIN_LETTER.test(token)) return true;
      for (const ch of token) {
        if (ANY_LETTER.test(ch) && !ARABIC_LETTER.test(ch)
            && !LATIN_LETTER.test(ch)) return true;
      }
    }
    return false;
  }
  const foldSpokenCodeNames = (words) => {
    const out = [];
    for (let i = 0; i < words.length; i++) {
      const [a, b, c] = [words[i], words[i + 1], words[i + 2]];
      if ((a === 'سي' && b === 'بلس' && c === 'بلس')
          || (a === 'c' && b === 'plus' && c === 'plus')) {
        out.push('c++'); i += 2;
      } else if ((a === 'سي' && b === 'شارب')
          || (/^[a-z]$/.test(a || '') && (b === 'sharp' || b === 'شارب'))) {
        // Any single-letter sharp name: F# == f sharp, Q# == q sharp.
        out.push(`${a === 'سي' ? 'c' : a}#`); i += 1;
      } else if (a === 'cplusplus') out.push('c++');
      else if (a === 'csharp') out.push('c#');
      else out.push(a);
    }
    return out;
  };
  // Trailing Roman-numeral installment folds to its digit
  // (Frozen II == Frozen 2, GTA V == GTA 5). I/IX/X are
  // excluded: X is identity in Mega Man X / Xbox X, and a
  // trailing I is too often a pronoun/initial.
  const ROMAN_TRAILING = Object.assign(Object.create(null), {
    ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8',
  });
  // English plural fold, per word: pears == pear and
  // grape == grapes both directions, strawberries ==
  // strawberry. ss/us/is endings and known non-plurals keep
  // their s (glass, hummus, tennis, Paris, news, series).
  const PLURAL_KEEP_S = new Set(['news', 'series', 'species',
    'lens', 'paris', 'texas', 'cosmos', 'chaos', 'atlas', 'alias',
    'canvas', 'christmas', 'physics', 'mathematics', 'beatles']);
  const foldEnglishPlural = (w) => {
    if (!/^[a-z]+$/.test(w) || PLURAL_KEEP_S.has(w)) return w;
    if (w.length >= 5 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
    if (w.length >= 5 && /(?:s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
    if (w.length >= 4 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) {
      return w.slice(0, -1);
    }
    return w;
  };
  function canonical(str) {
    // Leading English article is not part of the answer identity
    // (Beatles == The Beatles), mirroring Arabic ال stripping.
    let words = foldSpokenCodeNames(
      stripGenericPrefix(normalize(str).split(' ').filter(Boolean)));
    if (words.length > 1 && ROMAN_TRAILING[words[words.length - 1]]) {
      words = [...words.slice(0, -1),
        ROMAN_TRAILING[words[words.length - 1]]];
    }
    const joined = words.map(foldEnglishPlural).join('')
      // Joined compound names: عبدالرحمن == عبد الرحمن,
      // صلاحالدين == صلاح الدين, شرمالشيخ == شرم الشيخ
      // (medial ال after a known compound head; عبدالله is
      // untouched — remainder له is under the 3-char floor).
      .replace(/^(عبد|نور|صلاح|سيف|شمس|بدر|نصر|فتح|شرم|ابو)ال(?=.{3,})/, '$1');
    return SYNONYMS[joined] || joined;
  }

  function buildUniverse(allQuestions) {
    VALID_UNIVERSE.exact.clear();
    VALID_UNIVERSE.byLength.clear();
    VALID_UNIVERSE.deletions.clear();
    VALID_UNIVERSE.canonicalExact.clear();
    const add = (raw) => {
      const n = normalize(raw);
      if (n) VALID_UNIVERSE.exact.add(n);
      const c = canonical(raw);
      if (c) VALID_UNIVERSE.canonicalExact.add(c);
    };
    (allQuestions || []).forEach((q) => {
      (q.items || []).forEach((it) => {
        add(it.name);
        (it.aliases || []).forEach(add);
      });
      (q.validPool || []).forEach(add);
    });
    // Deletion-neighborhood index + length-3 forms (mirror worker).
    VALID_UNIVERSE.canonicalExact.forEach((c) => {
      // Over the 120-char guess cap a form can never be guessed;
      // indexing it builds one near-full-length deletion key per
      // character (NFKC-expanding names canonicalise to ~1800).
      if (c.length < 3 || c.length > 120) return;
      if (!VALID_UNIVERSE.byLength.has(c.length)) VALID_UNIVERSE.byLength.set(c.length, []);
      VALID_UNIVERSE.byLength.get(c.length).push(c);
      for (let i = 0; i < c.length; i++) {
        const key = c.slice(0, i) + c.slice(i + 1);
        if (!VALID_UNIVERSE.deletions.has(key)) VALID_UNIVERSE.deletions.set(key, []);
        VALID_UNIVERSE.deletions.get(key).push(c);
      }
    });
  }

  function isRealWord(raw, q) {
    const s = String(raw || '').trim();
    const n = normalize(s);
    if (!n) return false;
    if (q && Array.isArray(q.validPoolNorm)) {
      if (q.validPoolNorm.includes(n)) return true;
    } else if (((q && q.validPool) || []).some((v) => normalize(v) === n)) return true;
    if (VALID_UNIVERSE.exact.has(n)) return true;
    const cn = canonical(s);
    if (cn && VALID_UNIVERSE.canonicalExact.has(cn)) return true;
    if (cn && q && Array.isArray(q.validPoolCanon) && q.validPoolCanon.includes(cn)) return true;
    // Snapshot questions carry no precomputed pool forms; canonical-
    // check the (small) pool directly (worker parity).
    if (cn && q && !Array.isArray(q.validPoolCanon)
        && ((q.validPool) || []).some((v) => canonical(v) === cn)) return true;
    // Exact hits above win over the gibberish heuristics (worker
    // parity): a real one-char / triple-repeat pool word costs an
    // attempt; the heuristics only gate the close-match path.
    if (s.length < 2 || /(.)\1{2,}/.test(s)) return false;
    if (cn.length < 3) return false;
    // Two dialect substitutions cost 0.8 (<= 1) but share no
    // one-deletion key, so the deletion index below misses them
    // (قذب vs كزب). Probe guess variants with up to two dialect
    // substitutions against the exact canonical sets (own pool +
    // universe). Bounded: positions carrying a dialect letter
    // only, capped at 24 spots (worker parity).
    {
      const partners = (ch) => {
        const out = [];
        for (const pair of DIALECT_PAIRS) {
          if (pair[0] === ch) out.push(pair[1]);
          else if (pair[1] === ch) out.push(pair[0]);
        }
        return out;
      };
      const spots = [];
      for (let i = 0; i < cn.length; i++) {
        const ps = partners(cn[i]);
        if (ps.length) spots.push([i, ps]);
      }
      if (spots.length && spots.length <= 24) {
        const poolCanon = q && Array.isArray(q.validPoolCanon) ? q.validPoolCanon : null;
        const hit = (val) => VALID_UNIVERSE.canonicalExact.has(val)
          || (poolCanon && poolCanon.includes(val));
        for (const [i, ps] of spots) {
          for (const c of ps) if (hit(cn.slice(0, i) + c + cn.slice(i + 1))) return true;
        }
        for (let a = 0; a < spots.length; a++) {
          for (let b = a + 1; b < spots.length; b++) {
            const [i, ps] = spots[a]; const [j, qs] = spots[b];
            for (const c of ps) for (const d of qs) {
              if (hit(cn.slice(0, i) + c + cn.slice(i + 1, j) + d + cn.slice(j + 1))) return true;
            }
          }
        }
      }
    }
    const closeTo = (cw) => Math.abs(cn.length - cw.length) <= 1
      && !(cn.length < cw.length && isSubsequence(cn, cw)
        && (cw.length - cn.length > 1 || cw.startsWith(cn)))
      && editDistance(cn, cw) <= 1;
    const seen = new Set();
    const keys = [cn];
    for (let i = 0; i < cn.length; i++) keys.push(cn.slice(0, i) + cn.slice(i + 1));
    for (const key of keys) {
      if (key !== cn && VALID_UNIVERSE.canonicalExact.has(key) && closeTo(key)) return true;
      for (const cw of VALID_UNIVERSE.deletions.get(key) || []) {
        if (seen.has(cw)) continue;
        seen.add(cw);
        if (closeTo(cw)) return true;
      }
    }
    return false;
  }

  function compact(str) {
    return normalize(str).replace(/\s+/g, '');
  }

  // Genuine Iraqi mergers only. ح/خ, ع/ه and ص/س are distinct
  // phonemes (الخليفة != الحليفة, الصحافة != السخافة), so
  // they no longer get the 0.4 near-identical cost.
  const DIALECT_PAIRS = ['قك', 'كغ', 'قغ', 'جك', 'ذز', 'ثس', 'ضظ', 'طت'];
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

  // Fuzzy-match identity guards: edit distance alone cannot
  // tell a typo from a different answer when the differing
  // token IS the identity — installment/version numbers
  // (Avatar 2 != Avatar, FIFA 23 != FIFA 24), directional
  // opposites (North Korea != South Korea, شرق != غرب),
  // a trailing model letter (Xbox Series S != X, Dragon
  // Ball Z != Dragon Ball), or a known distinct confusable
  // word (photon != proton, فلفل != فلافل). Exact matches
  // still score; these only block the fuzzy path. The
  // confusable list is deliberately small — the general
  // mechanism is a validPool entry, which must be allowed
  // to stay close to an answer (see docs/QUESTION_FIXES.md).
  const DIRECTIONAL_OPPOSITES = [['north', 'south'],
    ['east', 'west'], ['upper', 'lower'], ['شمال', 'جنوب'],
    ['شرق', 'غرب'], ['شمالي', 'جنوبي'], ['شرقي', 'غربي'],
    ['شماليه', 'جنوبيه'], ['شرقيه', 'غربيه']];
  const CONFUSABLE_PAIRS = new Set([
    'photon|proton', 'ethane|methane', 'propane|propene',
    'custard|mustard', 'flute|lute', 'ايثان|ميثان',
    'فلافل|فلفل', 'ربابه|شبابه',
  'حليفه|خليفه', 'سخافه|صحافه',
  ]);
  const numericSeq = (c) => (c.match(/\d+(?:\.\d+)?/g) || []).join(',');
  const confusablePair = (a, b) => CONFUSABLE_PAIRS.has(
    [a, b].sort().join('|'));
  function fuzzyIdentityConflict(guessRaw, guessCanon,
      candRaw, candCanon) {
    if (numericSeq(guessCanon) !== numericSeq(candCanon)) return true;
    if (confusablePair(guessCanon, candCanon)) return true;
    const gt = normalize(guessRaw).split(' ').filter(Boolean);
    const ct = normalize(candRaw).split(' ').filter(Boolean);
    for (const [a, b] of DIRECTIONAL_OPPOSITES) {
      if ((gt.includes(a) && ct.includes(b))
          || (gt.includes(b) && ct.includes(a))) return true;
    }
    // Trailing single-letter identity: differing last token, or
    // one extra trailing single-letter token.
    if (gt.length === ct.length && gt.length > 1) {
      const head = gt.slice(0, -1).join(' ');
      if (head === ct.slice(0, -1).join(' ')
          && gt[gt.length - 1].length === 1
          && ct[ct.length - 1].length === 1
          && gt[gt.length - 1] !== ct[ct.length - 1]) return true;
    }
    const [short, long] = gt.length < ct.length ? [gt, ct] : [ct, gt];
    if (long.length === short.length + 1 && short.length >= 1
        && long.slice(0, -1).join(' ') === short.join(' ')
        && long[long.length - 1].length === 1) return true;
    return false;
  }
  // Smallest qualifying distance to an item (0 exact, else a close
  // distance within the allowance), or Infinity — worker parity.
  // Callers compare across items: smallest wins, ties award neither
  // (except found/unfound tie awards the unfound item).
  function matchDistance(raw, item, exactOnly) {
    const guess = canonical(raw);
    if (!guess) return Infinity;
    const candidateRaws = [item.name, ...(item.aliases || [])];
    const candidates = candidateRaws.map(canonical);
    // -ies ambiguity: strawberries->strawberry but movies->movie;
    // canonical folds ies->y, so also accept the -ie singular form.
    const iesAlt = (form, rawStr) => (/ies(?=$| )/.test(normalize(rawStr)) && form.endsWith('y')
      ? `${form.slice(0, -1)}ie` : null);
    const altGuess = iesAlt(guess, raw);
    if (altGuess && candidates.includes(altGuess)) return 0;
    if (candidateRaws.some((r, i) => iesAlt(candidates[i], r) === guess)) return 0;
    let best = Infinity;
    for (let ci = 0; ci < candidates.length; ci++) {
      const c = candidates[ci];
      if (!c) continue;
      if (guess === c) return 0;
      if (exactOnly) continue;
      if (fuzzyIdentityConflict(raw, guess, candidateRaws[ci], c)) continue;
      // Short candidates (<=4) exact only; a pure-deletion fragment
      // is not close EXCEPT a single internal deletion (Londn ->
      // London); a prefix fragment stays rejected (worker parity).
      if (guess.length < c.length && isSubsequence(guess, c)
          && (c.length - guess.length > 1 || c.startsWith(guess))) continue;
      const allowed = c.length >= 9 ? 2 : c.length >= 5 ? 1 : 0;
      if (!allowed || guess.length < c.length - allowed) continue;
      const dist = editDistance(guess, c);
      if (dist >= 0.4 && dist <= allowed && dist < best) best = dist;
    }
    return best;
  }

  function matchesAnswer(raw, item, exactOnly) {
    return matchDistance(raw, item, exactOnly) !== Infinity;
  }

  // Canonical answer-leak detection (worker parity): a fact naming
  // another item's answer leaks it at reveal.
  function canonicalLeaks(haystack, needle) {
    const target = canonical(needle);
    if (!target || target.length < 3) return false;
    const words = normalize(haystack).split(' ').filter(Boolean);
    // Window sized by the needle (worker parity): a fixed
    // 4-word cap could never equal a 5+-word film/anime title,
    // so such answers leaked verbatim in local-fallback facts.
    const needleWords = normalize(needle).split(' ').filter(Boolean).length;
    const maxN = Math.min(Math.min(10, needleWords + 2), words.length);
    for (let n = 1; n <= maxN; n++) {
      for (let i = 0; i + n <= words.length; i++) {
        if (canonical(words.slice(i, i + n).join(' ')) === target) return true;
      }
    }
    return false;
  }

  window.SullamValidation = { normalize, canonical, buildUniverse, isRealWord, matchesAnswer, matchDistance, hasMixedScriptToken, canonicalLeaks, editDistance }; // v137 canonical exported for wrong-guess dedupe
})();
