// Ported from js/validation.js (same project) so server-side close-answer
// matching behaves exactly like the client does today: بركر counts for
// البرغر, fragments do not. Keep the two in sync until the client copy is
// removed at verifier cutover.

// Words whose leading ال is part of the word/name, not the
// definite article (ألمانيا != مانيا, إلياس != ياس, ألغاز != غاز).
// Checked on the hamza-folded form; the definite form still
// strips once onto the exception (الألمنيوم -> المنيوم ==
// ألمنيوم), which also fixes ال-initial science terms.
export const AL_EXCEPTIONS = new Set(['المانيا', 'البانيا', 'الاسكا',
  'البرتا', 'الينوي', 'الياس', 'اليس', 'اليسا', 'الفريد', 'البرت',
  'الكسندر', 'الدو', 'الهام', 'الغاز', 'العاب', 'الوان', 'الحان',
  'القاب', 'الماس', 'الان', 'المنيوم', 'الومنيوم', 'الكترون',
    'البوم', 'السنه', 'الحاد', 'الكين', 'الدهيد', 'الفيه', 'الما', 'الين', 'اليكس', 'التراس',
  'الكان', 'التزام', 'التهاب', 'التماس', 'التصاق', 'التحام']);
const _normCache=new Map();
export function normalize(str) {
  if (!str) return '';
  const _k=String(str); if(_normCache.has(_k)) return _normCache.get(_k);
  const _r=normalizeUncached(_k); if(_normCache.size>=40000)_normCache.clear(); _normCache.set(_k,_r); return _r;
}
const _FAST_FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ؤ': 'و', 'ئ': 'ي', 'ء': '', 'گ': 'ك', 'چ': 'ج', 'پ': 'ب', 'ڤ': 'ف' };
function normalizeUncached(str) {
  // Fast path (bank-load CPU): plain Arabic/Latin letters, digits
  // and spaces need only the hamza/teh/alef-maqsura folds below,
  // lowercasing, and ال stripping — the full chain's NFKC/NFD and
  // ~50 replaces are identity on this alphabet. Anything else
  // (diacritics, tatweel U+0640, punctuation, accents, Persian/
  // Kurdish letters, Arabic-Indic digits, symbols) falls through
  // to the full chain. ئو/ءو seat folds are applied first, as in
  // the full chain (مسئول == مسؤول).
  if (/^[A-Za-z0-9\u0621-\u063A\u0641-\u064A ]+$/.test(str)) {
    return str
      .replace(/ئو|ءو/g, 'ؤو')
      .replace(/[أإآٱةىؤئءگچپڤ]/g, (c) => _FAST_FOLD[c])
      .toLowerCase()
      .split(' ')
      .filter((w) => w && w !== 'ال')
      .map((w) => (w.length > 3 && w.startsWith('ال') && w !== 'الله' && w !== 'اللهم' && !AL_EXCEPTIONS.has(w) ? w.slice(2) : w))
      .join(' ');
  }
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
    .replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .replace(/ð/g, 'd').replace(/Ð/g, 'D')
    .replace(/þ/g, 'th').replace(/Þ/g, 'TH')
    .replace(/ı/g, 'i').replace(/ŋ/g, 'n').replace(/Ŋ/g, 'N')
    .replace(/ħ/g, 'h').replace(/Ħ/g, 'H')
    .replace(/ŧ/g, 't').replace(/Ŧ/g, 'T')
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
    .replace(/[\u0600-\u0605\u0610-\u061A\u061C\u06D6-\u06ED\u06DD]/g, '') // Arabic format/Quranic marks are not answer identity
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
}); // null-prototype: canonical('constructor') must stay a string, not Object.prototype.constructor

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
// Mixed/foreign-script guard (bank validation): a token mixing
// Arabic and Latin letters (الدodo) is unguessable, and so is any
// letter outside the Arabic/Latin scripts (Cyrillic/Greek/Hebrew/
// CJK/...): normalize() strips those letters, so a name carrying
// them could never be typed to match and silently canonicalised
// to a different word. Tokens split on anything that is not a
// letter/mark, so legitimate forms stay legal: Arabic and Latin
// as SEPARATE tokens (محمد Ali), symbols/digits attached to one
// script (C++, C#, H2O, بغداد 2024).
const ARABIC_LETTER = /\p{Script=Arabic}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;
const ANY_LETTER = /\p{L}/u;
export function hasMixedScriptToken(str) {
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

// Spoken C++/C# forms fold to the symbol form, so a natural guess
// (سي بلس بلس, c plus plus, سي شارب, c sharp) matches an answer
// stored as C++/C# — and vice versa. Runs on normalized words, so
// ال stripping already turned الشارب into شارب, السي into سي.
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
const _canonCache=new Map();
export function canonical(str) {
  const _k=String(str||''); if(_canonCache.has(_k)) return _canonCache.get(_k);
  const _r=canonicalUncached(_k); if(_canonCache.size>=40000)_canonCache.clear(); _canonCache.set(_k,_r); return _r;
}
function canonicalUncached(str) {
  return canonicalNormalizedWords(normalize(str).split(' ').filter(Boolean));
}
// Canonical form of words that are ALREADY normalize() output.
// canonicalNgramSet builds hundreds of these per question at bank
// load; routing each through canonical(join) re-ran the full
// ~50-regex normalize() chain on text that was already normalized,
// which alone cost seconds of CPU per cold bank load.
function canonicalNormalizedWords(inputWords) {
  // Fast path: no generic/article prefix, no trailing generic, no
  // spoken code name, no trailing Roman numeral — the general
  // path below reduces to plural-fold + join + compound/synonym.
  const w0 = inputWords[0];
  const wLast = inputWords[inputWords.length - 1];
  if (w0 && w0 !== 'the' && !BARE_GENERIC_PREFIXES.has(w0)
      && inputWords[1] !== 'of'
      && !TRAILING_GENERIC.has(wLast)
      && !(inputWords.length > 1 && ROMAN_TRAILING[wLast])
      && !inputWords.some((w) => w === 'سي' || w === 'plus' || w === 'sharp'
        || w === 'شارب' || w === 'cplusplus' || w === 'csharp')) {
    const joined = inputWords.map(foldEnglishPlural).join('')
      .replace(/^(عبد|نور|صلاح|سيف|شمس|بدر|نصر|فتح|شرم|ابو)ال(?=.{3,})/, '$1');
    return SYNONYMS[joined] || joined;
  }
  // Leading English article is not part of the answer identity
  // (Beatles == The Beatles), mirroring Arabic ال stripping.
  let words = foldSpokenCodeNames(stripGenericPrefix(inputWords));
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

// Precomputed at bank load (round11): exact normalized forms for the
// O(1) hit, plus canonical forms bucketed by length so a guess only
// edit-distances same-length±1 candidates and never canonicalises
// the whole universe per guess. Callers pass ONLY the solo pool:
// daily answers/validPool in the universe were a Daily oracle (a
// real-but-wrong deduction confirmed a word lived in today's Daily
// bank); a Daily question's own validPool is still checked in
// isRealWord, so its intended real-wrong words still cost attempts.
export function buildUniverse(allQuestions) {
  const exact = new Set();
  const canonicalSet = new Set();
  const add = (raw) => {
    const n = normalize(raw);
    if (n) exact.add(n);
    const c = canonical(raw);
    if (c) canonicalSet.add(c);
  };
  (allQuestions || []).forEach((q) => {
    (q.items || []).forEach((it) => {
      add(it.name);
      (it.aliases || []).forEach(add);
    });
    (q.validPool || []).forEach(add);
  });
  const byLength = new Map();
  // Deletion-neighborhood index (rounds12-20): a guess within edit
  // distance 1 of a candidate always shares a one-deletion key with
  // it (substitution/transposition), equals a deletion of it
  // (candidate one longer), or has it as a deletion (candidate one
  // shorter, via canonicalExact). Querying those keys replaces the
  // length-bucket scan over the whole universe per guess.
  // Length-3 forms are indexed too: a 3-char guess one edit from a
  // real word (cta/cat) is a real word, not free gibberish.
  const deletions = new Map();
  for (const c of canonicalSet) {
    // Over the 120-char guess cap a form can never be guessed;
    // indexing it builds one near-full-length deletion key per
    // character (NFKC-expanding names canonicalise to ~1800).
    if (c.length < 3 || c.length > 120) continue;
    if (!byLength.has(c.length)) byLength.set(c.length, []);
    byLength.get(c.length).push(c);
    for (let i = 0; i < c.length; i++) {
      const key = c.slice(0, i) + c.slice(i + 1);
      if (!deletions.has(key)) deletions.set(key, []);
      deletions.get(key).push(c);
    }
  }
  return { exact, byLength, deletions, canonicalExact: canonicalSet };
}

// Genuine Iraqi mergers only. ح/خ, ع/ه and ص/س are distinct
// phonemes (الخليفة != الحليفة, الصحافة != السخافة), so
// they no longer get the 0.4 near-identical cost.
const DIALECT_PAIRS = ['قك', 'كغ', 'قغ', 'جك', 'ذز', 'ثس', 'ضظ', 'طت'];
function subCost(x, y) {
  if (x === y) return 0;
  return DIALECT_PAIRS.some((p) => p.includes(x) && p.includes(y)) ? 0.4 : 1;
}

export function editDistance(a, b) {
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

export function isRealWord(raw, q, universe) {
  const s = String(raw || '').trim();
  const n = normalize(s);
  if (!n) return false;
  // Own validPool: precomputed normalized forms when normalizeQuestion
  // supplied them (no per-guess canonicalisation); legacy snapshots
  // without them fall back to normalizing the (small) pool.
  if (Array.isArray(q && q.validPoolNorm)) {
    if (q.validPoolNorm.includes(n)) return true;
  } else if (((q && q.validPool) || []).some((v) => normalize(v) === n)) return true;
  const uni = universe && universe.exact ? universe : null;
  if (uni) {
    if (uni.exact.has(n)) return true;
  } else if (universe && typeof universe.has === 'function' && universe.has(n)) {
    return true; // legacy Set universe (exact hit only; no bucket scan)
  }
  const cn = canonical(s);
  // Canonical-exact hit: synonym/short forms (جاي for pool شاي) are
  // real words even below the close-match length floor. Own-pool
  // canonical forms ride validPoolNorm's sibling when present.
  if (cn && uni && uni.canonicalExact && uni.canonicalExact.has(cn)) return true;
  if (cn && q && Array.isArray(q.validPoolCanon) && q.validPoolCanon.includes(cn)) return true;
  // Snapshot questions carry no precomputed pool forms (DO size);
  // canonical-check the (small) pool directly so synonym forms
  // still count as real words.
  if (cn && q && !Array.isArray(q.validPoolCanon)
      && ((q.validPool) || []).some((v) => canonical(v) === cn)) return true;
  // Exact hits above win over the gibberish heuristics: a real
  // one-char or triple-repeat answer/pool word is a real word.
  // The heuristics still gate the close-match path below.
  if (s.length < 2 || /(.)\1{2,}/.test(s)) return false;
  if (cn.length < 3) return false;
  // Two dialect substitutions cost 0.8 (<= 1) but share no
  // one-deletion key, so the deletion index below misses them
  // (قذب vs كزب). Probe guess variants with up to two dialect
  // substitutions against the exact canonical sets (own pool +
  // universe). Bounded: positions carrying a dialect letter only.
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
      const hit = (v) => (uni && uni.canonicalExact && uni.canonicalExact.has(v))
        || (poolCanon && poolCanon.includes(v));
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
  if (!uni) return false;
  // v137: substring containment no longer makes a guess a real word
  // (fragment oracle: guessing part of an answer cost an attempt
  // and confirmed containment). Exact/close edit distance only.
  // Short/fragment guesses are not real words via edit distance
  // either (برغ must not confirm برغر containment: prefix fragment).
  const closeTo = (cw) => Math.abs(cn.length - cw.length) <= 1
    && !(cn.length < cw.length && isSubsequence(cn, cw)
      && (cw.length - cn.length > 1 || cw.startsWith(cn)))
    && editDistance(cn, cw) <= 1;
  if (uni.deletions) {
    const seen = new Set();
    const keys = [cn];
    for (let i = 0; i < cn.length; i++) keys.push(cn.slice(0, i) + cn.slice(i + 1));
    for (const key of keys) {
      // Candidate one shorter than the guess.
      if (key !== cn && uni.canonicalExact && uni.canonicalExact.has(key)
          && closeTo(key)) return true;
      for (const cw of uni.deletions.get(key) || []) {
        if (seen.has(cw)) continue;
        seen.add(cw);
        if (closeTo(cw)) return true;
      }
    }
    return false;
  }
  // Legacy universe without the deletion index: length buckets.
  for (let len = cn.length - 1; len <= cn.length + 1; len++) {
    for (const cw of uni.byLength.get(len) || []) {
      if (closeTo(cw)) return true;
    }
  }
  return false;
}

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
    // Word-merged forms (NorthKorea vs South Korea) have no
    // directional token; canonical() merges spaces, so check
    // the directional prefix on the merged form too.
    if ((guessCanon.startsWith(a) && candCanon.startsWith(b))
        || (guessCanon.startsWith(b) && candCanon.startsWith(a))) return true;
  }
  // Merged trailing model letter (XboxSeriesS vs Xbox Series X):
  // same merged length, long shared head, differing last letter.
  if (guessCanon.length === candCanon.length && guessCanon.length >= 8
      && guessCanon.slice(0, -1) === candCanon.slice(0, -1)
      && /[a-z\u0600-\u06FF]/.test(guessCanon.slice(-1))
      && /[a-z\u0600-\u06FF]/.test(candCanon.slice(-1))) return true;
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
// distance within the v137 allowance), or Infinity when the guess
// does not match the item at all. applyGuess compares these across
// items: smallest distance wins, a tie awards neither (round11 —
// first-in-rank-order used to steal a guess equally close to two
// answers).
export function matchDistance(raw, item, exactOnly) {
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
    // v137 close-answer tightening: short candidates (<=4) are exact
    // only; a pure-deletion fragment of ANY length is not close;
    // edit distance must be > 0 here (exact handled above; 0.4 = dialect sub)
    // and the guess may not be shorter than candidate-allowed.
    // Pure-deletion fragment of any length is not close, EXCEPT a
    // single internal deletion (Londn -> London, the commonest
    // typo): a prefix fragment (بغدا -> بغداد) stays rejected.
    if (guess.length < c.length && isSubsequence(guess, c)
        && (c.length - guess.length > 1 || c.startsWith(guess))) continue;
    const allowed = c.length >= 9 ? 2 : c.length >= 5 ? 1 : 0;
    if (!allowed || guess.length < c.length - allowed) continue;
    const dist = editDistance(guess, c);
    if (dist >= 0.4 && dist <= allowed && dist < best) best = dist;
  }
  return best;
}

export function matchesAnswer(raw, item, exactOnly) {
  return matchDistance(raw, item, exactOnly) !== Infinity;
}

// Warning heuristic for bank load (round11): pairs of items in one
// question whose canonical forms sit within close-match distance of
// each other, so one guess can be close to both. Counted as a bank
// warning, never a rejection — the live bank must keep loading, and
// the tie rule above already awards neither on an ambiguous guess.
const closePairCache = new Map(); // signature -> count, bounded
export function closeAnswerPairCount(items) {
  const forms = (items || []).map((it) => [...new Set(
    [it.name, ...(it.aliases || [])].map(canonical).filter(Boolean))]);
  const signature = forms.map((f) => f.join('\u0001')).join('\u0002');
  if (closePairCache.has(signature)) return closePairCache.get(signature);
  let pairs = 0;
  for (let i = 0; i < forms.length; i++) {
    for (let j = i + 1; j < forms.length; j++) {
      let close = false;
      for (const a of forms[i]) {
        if (close) break;
        for (const b of forms[j]) {
          if (a === b) continue; // canonical dup: normalizeQuestion rejects
          // Pairs the fuzzy identity guards keep apart (numbers,
          // directional opposites, known confusables) cannot tie
          // a guess, so they are not close-answer warnings.
          if (numericSeq(a) !== numericSeq(b)
              || confusablePair(a, b)) continue;
          if (DIRECTIONAL_OPPOSITES.some(([x, y]) =>
            (a.startsWith(x) && b.startsWith(y))
            || (a.startsWith(y) && b.startsWith(x)))) continue;
          // A guess can tie when it sits within each candidate's
          // own allowance (matchDistance is per-candidate), so the
          // pair is ambiguous up to allowed(a)+allowed(b) apart —
          // the min-length allowance missed the 8/9 boundary
          // (abcdefgh/abcdefgji, guess abcdefghi ties at 1+1).
          const allowOf = (len) => (len >= 9 ? 2 : len >= 5 ? 1 : 0);
          const allowed = allowOf(a.length) + allowOf(b.length);
          // Length prefilter before the quadratic edit distance.
          if (allowed && Math.abs(a.length - b.length) <= allowed
              && editDistance(a, b) <= allowed) { close = true; break; }
        }
      }
      if (close) pairs += 1;
    }
  }
  if (closePairCache.size >= 512) closePairCache.clear();
  closePairCache.set(signature, pairs);
  return pairs;
}

// Canonical answer-leak detection (rounds12-20): a title/fact leaks
// an answer when any word n-gram of it canonicalises to the answer's
// canonical form — so بركر leaks البرغر (synonym), "Everest" leaks
// "Mount Everest" and vice versa (generic prefix), "Beatles" leaks
// "The Beatles". Plain normalized containment missed all of those.
function canonicalNgramSet(haystack, maxWords = 10) {
  const words = normalize(haystack).split(' ').filter(Boolean);
  const set = new Set();
  // Window sized by the caller from the needle/term word count
  // (capped 10): a fixed 4-word cap could never equal a 5+-word
  // answer, so such answers leaked verbatim in titles/facts.
  const maxN = Math.min(Math.max(1, Math.min(10, maxWords)), words.length);
  for (let n = 1; n <= maxN; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      set.add(canonicalNormalizedWords(words.slice(i, i + n)));
    }
  }
  return set;
}
export function canonicalLeaks(haystack, needle) {
  const target = canonical(needle);
  if (!target || target.length < 3) return false;
  const needleWords = normalize(needle).split(' ').filter(Boolean).length;
  // +2: a generic prefix/article in the haystack ("the Mount
  // Everest") adds words the canonical form strips.
  return canonicalNgramSet(haystack, needleWords + 2).has(target);
}
// CPU-critical bank-load form of canonicalLeaks: normalizeQuestion
// used to call canonicalLeaks once per answer/alias, rebuilding the
// haystack n-gram set (and re-canonicalising every n-gram) for each
// term — ~seconds of CPU for a few hundred questions, far beyond a
// free-plan Worker request. Group terms by their exact needle word
// count so each distinct window is built once, preserving the
// per-term window semantics above exactly.
export function canonicalLeaksAny(haystack, terms) {
  const byWindow = new Map();
  for (const term of terms || []) {
    if (typeof term !== 'string') continue;
    const target = canonical(term);
    if (!target || target.length < 3) continue;
    const window = normalize(term).split(' ').filter(Boolean).length + 2;
    if (!byWindow.has(window)) byWindow.set(window, []);
    byWindow.get(window).push(target);
  }
  for (const [window, targets] of byWindow) {
    const set = canonicalNgramSet(haystack, window);
    if (targets.some((target) => set.has(target))) return true;
  }
  return false;
}
export function answerLeakCount(title, items) {
  // One n-gram set per haystack (title + each fact), tested
  // against every term: the per-term recompute was ~10^6
  // canonical() calls for one max-size question per bank load.
  const longestTermWords = Math.max(1, ...(items || []).flatMap(
    (it) => [it.name, ...(it.aliases || [])])
    .map((t) => normalize(t).split(' ').filter(Boolean).length));
  const titleSet = canonicalNgramSet(title, longestTermWords + 2);
  const factSets = (items || []).map((it) => (it.fact
    ? canonicalNgramSet(it.fact, longestTermWords + 2) : null));
  const leaksIn = (set, term) => {
    const target = canonical(term);
    return Boolean(target && target.length >= 3 && set.has(target));
  };
  let leaks = 0;
  (items || []).forEach((it, i) => {
    for (const term of [it.name, ...(it.aliases || [])]) {
      if (leaksIn(titleSet, term)) leaks += 1;
    }
    if (factSets[i]) (items || []).forEach((other, j) => {
      if (j === i) return;
      for (const term of [other.name, ...(other.aliases || [])]) {
        if (leaksIn(factSets[i], term)) leaks += 1;
      }
    });
  });
  return leaks;
}
