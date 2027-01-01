// Pure round logic for the sullam verifier Worker. No network, no storage:
// index.js owns HTTP/auth/bank/DO persistence and calls these transitions.
// Scoring mirrors js/app.js today exactly:
//   rank 1 = 30, rank 2 = 20, ranks 3-10 = 10 (max 130/question)
//   attempts 5/question; real-but-wrong word costs 1, unrecognized is free
//   hints: max 3, -20 points, requires score >= 20
//   Golden Minute: 60s continuous run, next question on finish/exhaust,
//   difficulty level rises every 10 correct, wrong answers cost no time.
import { AL_EXCEPTIONS, answerLeakCount, buildUniverse, canonical, canonicalLeaksAny, closeAnswerPairCount, hasMixedScriptToken, isRealWord, matchDistance, normalize } from './validation.js';

export const MODES = ['solo', 'daily', 'speed'];
export const ATTEMPTS_PER_QUESTION = 5;
export const HINT_COST = 20;
export const SPEED_RUN_MS = 60_000;
export const MAX_GUESSES_PER_ROUND = 60; // oracle cap: unrecognized/wrong count; Golden correct guesses excluded (v113)
export const MAX_GUESS_CHARS = 120;
export const MAX_BODY_BYTES = 8192; // v136: 100 excludeIds alone exceeded 2KB and 413'd solo start
export const RESULT_TOKEN_TTL_MS = 30 * 60_000; // replay is consume-guarded; 30m lets a pending record retry server-side
// Rounds12-20: a short signing secret is brute-forceable offline
// from any issued token; below 32 chars the Worker fails closed
// (health signingConfigured:false, finish/record 500) instead of
// signing with a weak secret. Core sign/verify stay secret-agnostic
// for unit tests; the env boundary enforces the length.
export const MIN_SIGNING_SECRET_CHARS = 32;
export function signingSecretConfigured(secret) {
  return typeof secret === 'string' && secret.length >= MIN_SIGNING_SECRET_CHARS;
}

// --- v137 claimed-username identity ---
// Canonical username key: the ONLY identity a board name may come from.
// NFKC + Latin accent fold, strip tatweel/diacritics/invisibles, Arabic
// letter folds, lowercase, strip every non letter/digit. A letter from
// any script other than Latin/Arabic rejects the whole name ('') so
// lookalike-script impersonation (Cyrillic аdmin) cannot claim a key
// that merely looks like someone else's. Mirrored in js/multiplayer.js
// usernameKey(); keep the two in sync.
// \u06D5 (ە, Kurdish) sits in the gap between the ranges below and
// must be allowed explicitly, or Kurdish names (هەولێر) reject whole.
const NAME_KEY_CHARSET = /^[a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]+$/;
export function canonicalNameKey(raw) {
  let s = String(raw || '').normalize('NFKC').normalize('NFD')
    .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .normalize('NFC')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
    // Arabic-script homoglyphs fold to the Arabic letter they
    // render as, so علی (Persian ی) and علي are ONE claim, and a
    // lookalike reserved name cannot claim a distinct key.
    .replace(/[یے]/g, 'ي').replace(/[کڪ]/g, 'ك')
    .replace(/[ھہ]/g, 'ه').replace(/[ٲٳٵ]/g, 'ا')
    .replace(/\u06B5/g, 'ل').replace(/ڕ/g, 'ر')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
    .toLowerCase()
    // Latin letters NFD does not decompose fold to their base
    // (mirror of client usernameKey; after lowercase so Æ/Ø/Ł fold).
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
    .replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ð/g, 'd')
    .replace(/þ/g, 'th').replace(/ł/g, 'l').replace(/ı/g, 'i');
  // Reject non-Latin/Arabic/digit scripts outright (before stripping,
  // so a foreign letter cannot hide inside an otherwise clean key).
  for (const ch of s) {
    if (/\p{L}/u.test(ch) && !NAME_KEY_CHARSET.test(ch)) return '';
  }
  return s.replace(/[^a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]/g, '');
}
// مشرف/دعم reserved alongside المشرف/الدعم (bare forms were claimable).
// 'ayad' deliberately NOT reserved: owner left it available.
const RESERVED_NAME_KEYS = new Set(['admin','administrator','sullam','ayadiino','ayadino','support','moderator','mod','owner','system','official','guest','player','staff','mushref','da3m','ادمن','مشرف','المشرف','دعم','الدعم','سلم','ضيف','لاعب','المدير','مدير','ادارة','رسمي','موثق','helpdesk','verified']);
// v139: reserved as a SUBSTRING too (xadminx, sullamking) for words long
// enough not to false-positive ('mod' stays exact-only: modern/mohammed).
// ضيف stays exact-only even though it is short: مضيف (host) is a normal
// name and must board — mirror of the client exception in
// js/multiplayer.js isReservedNameKey. سلم likewise (مسلم). دعم is the
// one short word that IS contains-reserved (دعمي/يدعم = support
// impersonation), matching the rules-draft substring denylist.
const RESERVED_CONTAINS = [...RESERVED_NAME_KEYS].filter((w) => (w.length >= 4 && w !== 'ضيف') || w === 'دعم');
// v139 offensive board-name filter, mirrored from js/multiplayer.js
// isOffensiveName: unambiguous substrings + whole-segment short words +
// religion+hostility. Board names come only from claimed usernames, but
// a claim made before a filter existed (or via direct RTDB writes under
// older rules) must still never board.
const OFFENSIVE_SUBSTRINGS = ['fuck','bitch','bastard','whore','slut','cunt','pussy','asshole','bullshit','shithole','motherfuck','faggot','nigger','nigga','porn','pedophile','paedophile','terrorist','rapist','sharmout','sharmuta','sharmoota','sharmouta','sharmoot','fvck','phuck','fuxck','qahba','kahba','manyouk','manyuk','manyook','khaneeth','ibnalkalb','retard','isis','daesh','ارهابي','شرموط','قحبه','عاهره','منيوك','خنيث','لواطي','طيز','كسامك','كساختك','ابنالكلب','ابنالحمار','ياكلب','ياحمار','ينيك'];
const OFFENSIVE_SEGMENTS = new Set(['ass','sex','cum','tit','tits','dick','cock','shit','piss','fck','btch','fuk','rape','nazi','hitler','kalb','himar','teez','tiz','fag','hoe','kunt','shyt','pedo','kkk','neek','kos','zob','looti','ahmaq','ghabi','داعش','كس','زب','عير','نيك','كلب','حمار','غبي','احمق','وسخ','قذر','حقير','سافل','منحط','تافه','خنزير','قرد','زباله','خره','خرا','قحبه','شرموطه','عاهره']);
const NAME_ALLOW_SEGMENTS = new Set(['scunthorpe','essex','sexton','cumberland','hassan','kassem','qassem','assassin','mashita','dickens','cockburn','titus','analysis','grape','shiitake','therapist','snigger','cocktail','peacock','assess','asset','fukuoka','fukuda','زبير','نيكولاس','كساب']);
const RELIGION_TERMS = ['allah','islam','muhammad','mohammed','muslim','quran','prophet','jesus','christ','christian','jew','mosque','church','synagogue','bible','torah','الله','الاسلام','اسلام','النبي','محمد','القران','الرسول','مسلم','مسيح','يهود','كنيسه','مسجد','الانجيل','التوراه'];
const HOSTILE_TERMS = ['fuck','hate','kill','anti','stupid','shit','bitch','dog','pig','death','burn','bomb','terror','curse','سب','شتم','لعن','كفر','استهزا','سخريه','ضد','عدو','يكره','كاره','اهانه','اساءه','قتل','حرق','كلب','حمار','غبي','وسخ','قذر','حقير','تافه','خنزير'];
const RELIGION_INSULT_PHRASES = ['سبالله','سبالنبي','شتمالله','لعنالله','لعنالنبي','كفربالله','ضدالاسلام','عدوالاسلام','يكرهالاسلام','اهانهالاسلام','اساءهالاسلام','ضدالنبي','عدوالنبي','fuckallah','fuckislam','fuckmuhammad','fuckmuslim','antiislam','antimuslim','hateislam','killmuslim'];
// Doubling bypass (fuuck, assholle, buullshit, faaggot, شرمووط): pass B
// collapses EVERY 2+ letter run to one, and the LISTS are collapsed
// too, so assholle->ashole still matches asshole->ashole and
// faaggot->fagot matches faggot->fagot. The allow-list is collapsed
// the same way, so Hassan->hasan / shiitake->shitake still pass.
// Innocent collisions are excluded: nigger->niger (Niger/Nigeria),
// ass->as, piss->pis, teez->tez must not block normal names.
// Mirror of js/multiplayer.js; keep the two in sync.
const collapseRuns = (v) => v.replace(/(.)\1+/g, '$1');
const OFFENSIVE_SUBSTRINGS_COLLAPSED = OFFENSIVE_SUBSTRINGS.map(collapseRuns).filter((w) => w !== 'niger');
const OFFENSIVE_SEGMENTS_COLLAPSED = new Set([...OFFENSIVE_SEGMENTS].map(collapseRuns).filter((w) => !['as', 'pis', 'tez'].includes(w)));
const NAME_ALLOW_COLLAPSED = new Set([...NAME_ALLOW_SEGMENTS].map(collapseRuns));
const RELIGION_INSULT_PHRASES_COLLAPSED = RELIGION_INSULT_PHRASES.map(collapseRuns);
export function isOffensiveName(raw) {
  // One normalization for the filter (round11): the same accent /
  // Arabic-variant / invisible folding canonicalNameKey applies,
  // so shït, گلب and s\u200bex cannot board while their keys read
  // shit/كلب/sex. Two leet readings: English (7->t) and Arabizi
  // (7->ح as h, 6->ط as t, 5->خ as kh): qa7ba and 6eez both hit.
  const base = String(raw || '').normalize('NFKC').normalize('NFD')
    .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .normalize('NFC').toLowerCase()
    // Latin folds NFD does not decompose (union with canonicalNameKey):
    // słut/pußy/aßhole/ßex must read slut/pussy/asshole/sex (pass B
    // collapses the ss from ß). Arabic folds follow below.
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
    .replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ð/g, 'd')
    .replace(/þ/g, 'th').replace(/ł/g, 'l').replace(/ı/g, 'i')
    .replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
    .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
    .replace(/ە/g, 'ه').replace(/ێ/g, 'ي').replace(/ڕ/g, 'ر')
    .replace(/[یے]/g, 'ي').replace(/[کڪ]/g, 'ك').replace(/[ھہ]/g, 'ه')
    .replace(/[ٲٳٵ]/g, 'ا').replace(/\u06B5/g, 'ل')
    .replace(/ڵ/g, 'ل').replace(/ۆ/g, 'و')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0));
  const readings = [
    base.replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i')
      .replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't')
      .replace(/6/g, 't').replace(/\$/g, 's'),
    base.replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i')
      .replace(/7/g, 'h').replace(/6/g, 't').replace(/5/g, 'kh')
      .replace(/\$/g, 's'),
  ];
  // Segment words are STEMS (round11): sex123, shithead, الكلب,
  // كلب123, yakalb all boarded when only the exact segment
  // matched. Strip ال/يا prefixes and trailing digits, then the
  // word plus a short suffix still counts.
  const stemMatch = (seg, word) => {
    let v = seg.replace(/\d+$/, '');
    if (v.startsWith('ال') && v.length > 2) v = v.slice(2);
    if (v.startsWith('يا') && v.length > 2) v = v.slice(2);
    if (v.startsWith('ya') && v.length > 2) v = v.slice(2);
    if (v === word) return true;
    return v.startsWith(word) && v.length - word.length <= 5;
  };
  const check = (segments, allow, substrings, segmentSet, phrases, religionCombo) => {
    const words = [...segmentSet];
    if (segments.some((seg) => !allow.has(seg)
        && words.some((w) => stemMatch(seg, w)))) return true;
    // Allow-listed words are excised wherever they appear, so
    // therapist123 / Scunthorpe123 pass like the bare forms.
    let joined = segments.join('');
    for (const a of [...allow].sort((x, y) => y.length - x.length)) {
      if (a.length >= 4) joined = joined.split(a).join('');
    }
    if (joined && words.some((w) => stemMatch(joined, w))) return true;
    if (substrings.some((w) => joined.includes(w))) return true;
    if (phrases.some((w) => joined.includes(w))) return true;
    if (religionCombo) {
      // Innocent substrings must not arm the combo: IslamSkill,
      // MuslimWhatever, BombayMuslim, MuslimPigeon, سبحان الله.
      let probe = joined;
      for (const innocent of ['skill', 'whatever', 'bombay', 'pigeon', 'سبحان']) {
        probe = probe.split(innocent).join('');
      }
      if (RELIGION_TERMS.some((w) => probe.includes(w))
          && HOSTILE_TERMS.some((w) => probe.includes(w))) return true;
    }
    return false;
  };
  for (const norm of readings) {
    const rawSegments = norm.replace(/[^a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]+/g, ' ')
      .split(' ').filter(Boolean);
    if (!rawSegments.length) continue;
    // Pass A: collapse 3+ runs only, so legit doubles stay intact.
    if (check(rawSegments.map((seg) => seg.replace(/(.)\1{2,}/g, '$1')),
      NAME_ALLOW_SEGMENTS, OFFENSIVE_SUBSTRINGS, OFFENSIVE_SEGMENTS,
      RELIGION_INSULT_PHRASES, true)) return true;
    // Pass B: collapse 2+ runs against the collapsed lists; the
    // religion combo is not rechecked (الله->اله false positives).
    if (check(rawSegments.map(collapseRuns),
      NAME_ALLOW_COLLAPSED, OFFENSIVE_SUBSTRINGS_COLLAPSED,
      OFFENSIVE_SEGMENTS_COLLAPSED, RELIGION_INSULT_PHRASES_COLLAPSED, false)) return true;
  }
  return false;
}
const leetDecode = (k) => k.replace(/0/g,'o').replace(/[1!|]/g,'i').replace(/3/g,'e').replace(/4/g,'a').replace(/5/g,'s').replace(/7/g,'t').replace(/8/g,'b');
// Reserved even with leet substitutions and/or trailing digits:
// admin, adm1n, 4dmin, admin123, ادمن٩٩ all count as reserved.
const RESERVED_ALLOW = new Set(['systematic', 'ecosystem', 'guesthouse', 'ownership', 'مدعم']);
export function isReservedNameKey(key) {
  const k = String(key || '');
  if (!k) return true;
  const noTrail = k.replace(/\d+$/, '');
  if (RESERVED_ALLOW.has(noTrail)) return false;
  const leetL = (v) => leetDecode(v.replace(/1/g, 'l')); // su11am -> sullam
  const base = [k, noTrail, leetDecode(k), leetDecode(noTrail), leetL(k), leetL(noTrail)];
  // Doubled-letter bypass (addmin, admiin) collapses too.
  const variants = [...base, ...base.map(collapseRuns)];
  if (variants.some((c) => /^mod(team|erator|s|z|\d)/.test(c))) return true; // modteam, not modern
  // لعبةسلم boards the brand; مسلم alone must not.
  if (variants.some((c) => c.split('مسلم').join('').includes('سلم')
      && c !== 'مسلم')) return true;
  return variants.some((c) => RESERVED_NAME_KEYS.has(c))
    || variants.some((c) => RESERVED_CONTAINS.some((w) => c.includes(w))); // v139 contains
}
// Board display name (v137): ONLY the claimed username, and only when
// canonical(username) === stored usernameKey AND usernames/<key> is
// owned by this uid. Never prof.name, never an email prefix: both are
// unclaimed free text and were the impersonation hole. Anything else
// boards as لاعب.
export function boardNameFromProfile(prof, ownerUid, uid) {
  if (!prof || typeof prof.username !== 'string' || !uid) return 'لاعب';
  // Mirror client validateUsername: letters/digits/marks only,
  // at least one letter. A direct-write username like '$upport'
  // or '12345' is not a claimed username and never boards.
  if (!/\p{L}/u.test(prof.username) || /[^\p{L}\p{N}\p{M}]/u.test(prof.username)) return 'لاعب';
  const key = canonicalNameKey(prof.username);
  const altKey = canonicalNameKey(prof.username.replace(/@/g, 'a').replace(/!/g, 'i'));
  if (key.length < 2 || key.length > 40 || isReservedNameKey(key)
      || isReservedNameKey(altKey) || isOffensiveName(prof.username)) return 'لاعب';
  if (prof.usernameKey !== key) return 'لاعب';
  if (ownerUid !== uid) return 'لاعب';
  const display = prof.username.normalize('NFKC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 40)
    .replace(/[\uD800-\uDBFF]$/, '').trim(); // never split a surrogate pair
  return display || 'لاعب';
}
// --- Server rate-limited writes: suggestions + username claims ---
// Pure validation/decision helpers for POST /api/suggest and
// POST /api/username/claim (index.js owns auth/DO/RTDB). Validation
// mirrors database.rules.json so a value the Worker accepts is never
// denied by the rules validate layer, and authorUid/status/createdAt
// are forced server-side (client copies are ignored, never trusted).
const BIDI_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
export function cleanSuggestText(v, { multiline = false } = {}) {
  if (typeof v !== 'string') return null;
  let out = v;
  if (multiline) {
    // Keep \n (answers list) and \t; strip every other control/bidi.
    out = out.replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
  } else {
    out = out.replace(/[\r\n\t]+/g, ' ').replace(BIDI_CONTROL_RE, '');
  }
  return out.trim();
}
export const SUGGEST_ID_RE = /^s_[a-z0-9]{6,10}_[a-z0-9]{5,14}$/;
export function validateSuggestion(body, uid, now = Date.now()) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('bad_suggestion');
  const id = typeof body.id === 'string' ? body.id : '';
  if (!SUGGEST_ID_RE.test(id)) return bad('bad_suggestion_id');
  const title = cleanSuggestText(body.title);
  if (title === null || title.length < 5 || title.length > 160
      || !/[A-Za-z0-9\u0621-\u064A]/.test(title)) return bad('bad_suggestion_title');
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(category)) return bad('bad_suggestion_category');
  const mode = body.mode == null ? 'quick' : body.mode;
  if (mode !== 'quick' && mode !== 'top10') return bad('bad_suggestion_mode');
  const lang = body.lang == null ? 'ar' : body.lang;
  if (lang !== 'ar' && lang !== 'en') return bad('bad_suggestion_lang');
  const value = {
    id, title, category, mode, lang,
    status: 'new', authorUid: String(uid || ''), createdAt: now,
  };
  if (!value.authorUid) return bad('bad_suggestion');
  // proposedCategory (admin conversion reads it for 'new_cat'
  // suggestions) must ride the stored record, not be dropped by
  // validation; newCategory is the legacy alias for the same field.
  const proposedRaw = body.proposedCategory != null ? body.proposedCategory : body.newCategory;
  if (proposedRaw != null) {
    const proposed = cleanSuggestText(proposedRaw);
    if (proposed === null || proposed.length > 80) return bad('bad_suggestion_proposedCategory');
    if (proposed) value.proposedCategory = proposed;
  }
  for (const [field, max, multiline] of [['author', 60, false], ['note', 400, true], ['answers', 1000, true]]) {
    if (body[field] == null) continue;
    const cleaned = cleanSuggestText(body[field], { multiline });
    if (cleaned === null || cleaned.length > max) return bad(`bad_suggestion_${field}`);
    if (cleaned) value[field] = cleaned;
  }
  if (body.items != null) {
    if (!Array.isArray(body.items) || body.items.length > 10) return bad('bad_suggestion_items');
    const items = [];
    for (const raw of body.items) {
      const item = cleanSuggestText(raw);
      if (item === null || item.length < 1 || item.length > 80) return bad('bad_suggestion_items');
      items.push(item);
    }
    if (items.length) value.items = items;
  }
  // Cross-field: a top10 suggestion needs at least 3 items (the
  // client form requires it; rules mirror this) — mode alone with
  // 0-2 items is a malformed record the admin cannot convert.
  if (mode === 'top10' && (!value.items || value.items.length < 3)) {
    return bad('bad_suggestion_items');
  }
  return { ok: true, value };
}
// Category existence: a suggestion files under a category that
// currently exists, or 'new_cat' (proposed new category, its name
// in proposedCategory/note). An unknown slug is a deleted/typo'd
// category and must not silently misfile. When the known list is
// empty the existence check cannot run (categories degraded to
// the client's static fallback), so only the slug shape gates.
export function suggestionCategoryKnown(category, knownCategoryIds) {
  if (category === 'new_cat') return true;
  const known = (Array.isArray(knownCategoryIds) ? knownCategoryIds : [])
    .map((c) => String((c && typeof c === 'object' ? c.id : c) || '')).filter(Boolean);
  return known.length === 0 || known.includes(category);
}
// Existing suggestion id: absent = create, own = idempotent retry
// (same id re-sent after an ambiguous failure), other = conflict.
export function suggestionExistingDecision(existing, uid) {
  if (!existing || typeof existing !== 'object') return 'create';
  return existing.authorUid === uid ? 'idempotent' : 'conflict';
}
// Username claim key: must already BE its canonical key (the client
// canonicalises; a non-canonical key is a direct-write attempt), pass
// reserved/offensive checks, and fit the rules charset/length so the
// verifier write is never validate-denied.
const USERNAME_KEY_RULES_RE = /^[a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]+$/;
export function usernameClaimVariants(key) {
  // Mirror of client claimVariantKeys (js/multiplayer.js): legacy
  // claims under EVERY pre-fold homoglyph canonicalNameKey now
  // folds (ی/ے, ک/ڪ, ھ/ہ, ٲ/ٳ/ٵ, U+06B5, ڕ), not only Persian
  // ی/ک. Combinations bounded: full cross-product up to 64 keys,
  // beyond that all-single-substitutions + uniform variants.
  const src = String(key || '');
  const alts = { 'ي': ['ی', 'ے'], 'ك': ['ک', 'ڪ'], 'ه': ['ھ', 'ہ'],
    'ا': ['ٲ', 'ٳ', 'ٵ'], 'ل': ['\u06B5'], 'ر': ['ڕ'] };
  let combos = [''];
  for (const ch of src) {
    const opts = alts[ch] ? [ch, ...alts[ch]] : [ch];
    const next = [];
    for (const c of combos) for (const o of opts) next.push(c + o);
    combos = next;
    if (combos.length > 64) break;
  }
  let variants;
  if (combos.length <= 64 && combos.join('').length === src.length * combos.length) {
    variants = combos;
  } else {
    variants = [src];
    [...src].forEach((ch, i) => {
      (alts[ch] || []).forEach((o) => variants.push(src.slice(0, i) + o + src.slice(i + 1)));
    });
    Object.entries(alts).forEach(([from, tos]) => {
      tos.forEach((to) => variants.push(src.split(from).join(to)));
    });
  }
  return [...new Set(variants)].filter((v) => v && v !== src);
}
export function validateUsernameClaim(key) {
  const bad = (error) => ({ ok: false, error });
  if (typeof key !== 'string' || key.length < 2 || key.length > 18) return bad('bad_username_key');
  if (!/^[a-z\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]/.test(key)) return bad('bad_username_key');
  if (canonicalNameKey(key) !== key) return bad('bad_username_key');
  if (!USERNAME_KEY_RULES_RE.test(key) || !/[a-z\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]/.test(key)) {
    return bad('bad_username_key');
  }
  if (isReservedNameKey(key) || isOffensiveName(key)) return bad('username_reserved');
  return { ok: true, key, variants: usernameClaimVariants(key) };
}
export function usernameExistingDecision(existing, uid) {
  if (existing == null || existing === '') return 'free';
  return existing === uid ? 'own' : 'taken';
}
// One-active-claim bound: at most 2 owned canonical name groups (a
// rename claims the new key before releasing the old; legacy Persian
// variants canonicalise into their key's group and never double-count).
export const USERNAME_MAX_OWNED = 2;
export function usernameOwnedDecision(ownedKeys, key) {
  const groups = new Set((Array.isArray(ownedKeys) ? ownedKeys : [])
    .map((k) => canonicalNameKey(k)).filter(Boolean));
  if (groups.has(key)) return { ok: true, already: true, groups: groups.size };
  if (groups.size >= USERNAME_MAX_OWNED) return { ok: false, error: 'username_limit', groups: groups.size };
  return { ok: true, already: false, groups: groups.size };
}
// Authoritative rate-limit decision over admitted-hit timestamps.
// Rules: {limit, windowMs} rolling, or {limit, baghdadDay:true} for a
// Baghdad calendar-day cap. Only ADMITTED hits are recorded (the
// returned hits list); a rejected hit consumes nothing. retryAfterMs
// is when the tightest violated rule next admits.
export function rateLimitDecision(hits, rules, now = Date.now()) {
  const ruleList = (Array.isArray(rules) ? rules : [])
    .filter((r) => r && Number(r.limit) > 0 && (r.baghdadDay || Number(r.windowMs) > 0));
  const dayStart = baghdadDailyWindow(now).expiresAt - 24 * 3600 * 1000;
  const countsFor = (t) => ruleList.some((r) => (r.baghdadDay
    ? t >= dayStart : now - t < Number(r.windowMs)));
  const kept = (Array.isArray(hits) ? hits : [])
    .map(Number).filter((t) => Number.isFinite(t) && t <= now + 60_000 && countsFor(t))
    .sort((a, b) => a - b).slice(-500);
  let retryAfterMs = 0;
  let violated = '';
  for (const rule of ruleList) {
    const limit = Math.floor(Number(rule.limit));
    const inWindow = rule.baghdadDay
      ? kept.filter((t) => t >= dayStart)
      : kept.filter((t) => now - t < Number(rule.windowMs));
    if (inWindow.length < limit) continue;
    const wait = rule.baghdadDay
      ? baghdadDailyWindow(now).expiresAt - now
      : inWindow[inWindow.length - limit] + Number(rule.windowMs) - now;
    if (wait > retryAfterMs) { retryAfterMs = wait; violated = rule.baghdadDay ? 'day' : 'window'; }
  }
  if (retryAfterMs > 0) return { ok: false, retryAfterMs, violated, hits: kept };
  return { ok: true, retryAfterMs: 0, hits: [...kept, now], at: now };
}
export const SPEED_SKIP_CAP = 5; // v137 Golden skips per run

// Solo abandon/harvest bound (server-side, index.js solo-active DO):
// starting a new solo round while the previous one is live and
// unfinished is an abandon. Legit "another question" browsing gets
// SOLO_ABANDON_CAP abandons per rolling hour; past that the start
// resumes the live round instead of minting a fresh oracle (new
// attempts/guess cap) — surrender/finish it to move on. The DO also
// remembers the last SOLO_SEEN_MAX served solo question ids per uid
// so exclusion no longer trusts the client's excludeIds alone
// (dropping the list used to re-roll the same question with reset
// attempts). Alt accounts are not bound by this (known deferred).
export const SOLO_ABANDON_CAP = 15;
export const SOLO_ABANDON_WINDOW_MS = 3600_000;
export const SOLO_SEEN_MAX = 100;
export function soloAbandonDecision(abandons, now = Date.now()) {
  const kept = (Array.isArray(abandons) ? abandons : [])
    .map(Number).filter((t) => Number.isFinite(t)
      && now - t < SOLO_ABANDON_WINDOW_MS && t <= now + 60_000)
    .sort((a, b) => a - b);
  if (kept.length >= SOLO_ABANDON_CAP) {
    return { ok: false, abandons: kept,
      retryAfterMs: Math.max(1000, kept[0] + SOLO_ABANDON_WINDOW_MS - now) };
  }
  return { ok: true, abandons: kept, retryAfterMs: 0 };
}
// Merge client-sent exclusions with the server-remembered served
// ids. Server ids are authoritative and newest, so they ride last
// (selectStartQuestion drops OLDEST exclusions first when the pool
// floor forces a fallback, and slices to the last 100).
export function mergeExcludeIds(clientIds, serverIds) {
  const clean = (list) => (Array.isArray(list) ? list : [])
    .map(String).filter((id) => id && id.length <= 80);
  const out = [];
  const seenAt = new Map();
  for (const id of [...clean(clientIds), ...clean(serverIds)]) {
    if (seenAt.has(id)) out[seenAt.get(id)] = '';
    seenAt.set(id, out.length);
    out.push(id);
  }
  return out.filter(Boolean).slice(-SOLO_SEEN_MAX);
}

// Server XP cap per round, by mode + found count. Guess XP is
// points x combo multiplier (x1/x2/x3); solo/Daily have one
// 10-item question (points 30/20/10x8, combo resets on wrong/hint),
// so the most `found` correct guesses can earn is the largest
// points paired with the largest multipliers a run of `found`
// consecutive correct guesses reaches: found=10 -> 330. Daily adds
// completion XP found*10 (+100 perfect) -> 530 max, not the old
// flat 1100 (which let a Daily token/claim credit ~2x the real
// maximum, and a found=1 round credit the full cap). Golden combo
// carries across questions, so its bound stays the loose
// 30pts x3 per found (found capped 60 -> 5400).
export function xpCapFor(mode, found, perfect = false) {
  const f = Math.max(0, Math.floor(Number(found) || 0));
  if (mode === 'speed') return Math.min(60, f) * 90;
  const n = Math.min(10, f);
  const points = [30, 20, 10, 10, 10, 10, 10, 10, 10, 10].slice(0, n);
  const mults = Array.from({ length: n },
    (_, k) => (k >= 4 ? 3 : k >= 2 ? 2 : 1)).sort((a, b) => b - a);
  const guessXp = points.reduce((sum, pts, i) => sum + pts * mults[i], 0);
  return guessXp + (mode === 'daily' ? n * 10 + (perfect ? 100 : 0) : 0);
}

export function toList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((v) => v !== null && v !== undefined);
  if (typeof raw === 'object') {
    return Object.entries(raw)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => (typeof v === 'object' && !Array.isArray(v) ? { ...v, _key: k } : v));
  }
  return [];
}

// Same normalization contract as js/app.js normalizeQuestion(), plus
// bank integrity: a question is playable only with EXACTLY 10 valid
// items. Short/overlong lists, punctuation-only names (canonical form
// empty — unguessable), and a canonical answer/alias claimed by two
// different items (ambiguous: one guess, two ranks) all reject the
// whole question instead of silently truncating/filtering it into a
// broken round. An alias repeating its OWN item's name (البرغر/برغر)
// is normal and allowed.
// Bank text hygiene (a85): strip bidi/control/invisible chars a
// legacy or direct-RTDB record may carry (they render as spoofing
// in titles/facts), and truncate without splitting a surrogate
// pair. Non-strings are rejected by callers, never String()-coerced
// ('[object Object]' must not become a guessable answer).
function cleanBankText(v, max) {
  return v.replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();
}
// Strip any fact that names another item's answer/alias (see
// normalizeQuestion). Mutates the items array it is given.
export function stripFactLeaks(items) {
  (items || []).forEach((it, i) => {
    if (!it.fact) return;
    const leaks = canonicalLeaksAny(it.fact,
      items.flatMap((other, j) => (j === i ? [] : [other.name, ...other.aliases])));
    if (leaks) it.fact = '';
  });
  return items;
}
export function normalizeQuestion(raw, fallbackKey, { deferFactLeaks = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const rawItems = toList(raw.items);
  if (rawItems.length !== 10) return null;
  const bankWarnings = [];
  const items = rawItems
    .map((it, idx) => {
      if (!it || typeof it !== 'object') return null;
      if (typeof it.name !== 'string') return null;
      const name = cleanBankText(it.name, 120);
      // Empty / punctuation-only (canonical() alone keeps Arabic
      // punctuation like ؟, so require a real letter/digit too).
      // Canonical form past the 120-char guess cap is unguessable
      // (NFKC-expanding ligatures: 10 raw chars -> 150 canonical),
      // so the question is rejected, not served broken.
      if (!canonical(name) || canonical(name).length > MAX_GUESS_CHARS
          || !/[\p{L}\p{N}]/u.test(name)) return null;
      // Mixed-script token (الدodo): Arabic+Latin in ONE token is
      // unguessable and passed every gate before — reject the whole
      // question like other unguessable names. normalizeBank counts
      // it as mixed_script_answer so the bad record is visible on
      // /api/health until an admin fixes the data. Separate Arabic
      // and Latin tokens (محمد Ali) and C++/C#/numbers stay legal.
      if (hasMixedScriptToken(name)) return null;
      return {
        rank: Number(it.rank) || idx + 1,
        name,
        // Filter BEFORE the cap (rounds12-20): 20 junk aliases used
        // to push a valid 21st alias out of the slice entirely.
        // CSV-string aliases (admin editor/import shape) split
        // like validPool instead of being silently dropped.
        // Canonical dedupe per item (keep first form) BEFORE the cap:
        // الملح/ملح-style variants of one alias used to eat several of
        // the 20 slots. An alias repeating the item's own name stays
        // (normal shape); cross-item claims still reject below.
        aliases: (() => {
          const seenAlias = new Set();
          return (typeof it.aliases === 'string'
            ? it.aliases.split(/[,،]+/) : toList(it.aliases))
            .filter((a) => typeof a === 'string')
            .map((a) => cleanBankText(a, 120))
            .filter((a) => {
              // Mixed-script alias: drop + warn, keep the question
              // (the name itself is still guessable).
              if (hasMixedScriptToken(a)) { bankWarnings.push('mixed_script_alias'); return false; }
              const key = canonical(a);
              if (!key || key.length > MAX_GUESS_CHARS
                  || !/[\p{L}\p{N}]/u.test(a) || seenAlias.has(key)) return false;
              seenAlias.add(key);
              return true;
            })
            .slice(0, 20);
        })(),
        fact: typeof it.fact === 'string' ? cleanBankText(it.fact, 500) : '',
      };
    });
  if (items.some((it) => !it)) return null;
  const claimed = new Map(); // canonical answer/alias -> item index
  for (let i = 0; i < items.length; i++) {
    for (const form of [items[i].name, ...items[i].aliases]) {
      const key = canonical(form);
      if (claimed.has(key) && claimed.get(key) !== i) return null;
      claimed.set(key, i);
    }
  }
  // A fact naming ANOTHER item's answer leaks it at reveal of
  // this item (and mid-round via found-item facts): strip the
  // fact, keep the question playable. Bank load DEFERS this scan
  // (deferFactLeaks): facts are only ever served for the one
  // selected question, and scanning 10 facts x ~385 questions on
  // every cold isolate was the dominant bank-load CPU cost
  // (seconds, vs a free-plan Worker's ~10ms request budget).
  // snapshotQuestion() performs the identical strip for the
  // selected question before it enters a round — do not serve
  // bank items to a client by any path that skips snapshotQuestion.
  if (!deferFactLeaks) stripFactLeaks(items);
  items.sort((a, b) => a.rank - b.rank);
  items.forEach((it, idx) => { it.rank = idx + 1; });
  if (typeof raw.title !== 'string') return null;
  const title = cleanBankText(raw.title, 200);
  if (!title || !/[\p{L}\p{N}]/u.test(title)) return null;
  // Title-leak quarantine: publicQuestion serves the title before
  // guessing, so a title containing an answer/alias (canonical
  // n-gram, synonyms/prefixes included) gives that answer away.
  // Reject the whole question; normalizeBank counts it as
  // title_answer_leak on health so an admin can fix the title.
  // (Fact leaks above only strip the fact: facts are post-guess.)
  if (canonicalLeaksAny(title,
    items.flatMap((it) => [it.name, ...it.aliases]))) return null;
  const rawLang = String(raw.lang || '').trim().toLowerCase();
  const diff = (raw.difficulty == null || raw.difficulty === '') ? NaN : Number(raw.difficulty);
  // difficultyLabel (admin import shape) is preserved, and mapped
  // onto the numeric difficulty scale when no number is stored, so
  // Golden ordering honours it instead of dropping it (round11).
  const rawLabel = String(raw.difficultyLabel || '').trim().toLowerCase();
  const difficultyLabel = ['easy', 'medium', 'hard'].includes(rawLabel) ? rawLabel : undefined;
  const labelDiff = { easy: 1, medium: 2, hard: 3 }[difficultyLabel];
  // Invalid date (2026-02-30, free text) is cleared, not kept: a
  // kept invalid date is neither scheduled nor unscheduled in
  // pickDailyQuestion. normalizeBank counts it as a health warning.
  const rawDate = raw.date ? String(raw.date).trim().slice(0, 10) : '';
  const date = rawDate && Number.isFinite(streakDateMs(rawDate)) ? rawDate : '';
  // Rounds12-20: an invalid date must NEVER rotate — clearing it
  // alone turned the question unscheduled and pickDailyQuestion
  // served it in rotation. The flag excludes it from every pick
  // until an admin fixes the date.
  const invalidDate = Boolean(rawDate) && !date;
  // validPool: CSV string accepted (admin editor shape), entries
  // must carry a real letter/digit (punctuation-only is not a real
  // word), canonical duplicates collapse to the first form.
  const rawPool = typeof raw.validPool === 'string'
    ? raw.validPool.split(/[,،]+/) : toList(raw.validPool);
  const seenPool = new Set();
  const validPool = [];
  // validPool entries duplicating an answer/alias (canonically,
  // synonyms included) shadow the scoring path: drop + warn.
  const answerCanon = new Set(claimed.keys());
  // Scan past junk entries (bounded work): slicing to 1000 BEFORE
  // filtering let 1000 punctuation entries evict every valid word.
  for (const v of rawPool.slice(0, 5000)) {
    if (typeof v !== 'string') continue;
    const entry = cleanBankText(v, 120);
    if (!entry || !/[\p{L}\p{N}]/u.test(entry)) continue;
    // Mixed-script pool entry can never be typed as a real word:
    // drop + warn like a pool entry duplicating an answer.
    if (hasMixedScriptToken(entry)) { bankWarnings.push('mixed_script_valid_pool'); continue; }
    const key = canonical(entry);
    if (!key || key.length > MAX_GUESS_CHARS || seenPool.has(key)) continue;
    if (answerCanon.has(key)) { bankWarnings.push('valid_pool_duplicates_answer'); continue; }
    // Close confusables (Paris/Parish, فلفل/فلافل) are KEPT, as the
    // admin editor allows: applyGuess checks an exact validPool
    // match as real-but-wrong BEFORE fuzzy matching, so the pool
    // entry is exactly how a distinct near-answer word is blocked
    // from fuzzy-scoring as that answer. Dropping it here (the old
    // valid_pool_close_to_answer rule) defeated that mechanism.
    seenPool.add(key);
    validPool.push(entry);
    if (validPool.length >= 200) break;
  }
  // Difficulty conflict: numeric wins (speedDifficulty), label is
  // display metadata; a disagreement is a health warning.
  if (difficultyLabel && Number.isFinite(diff)
      && Math.round(Math.max(1, Math.min(3, diff))) !== labelDiff) {
    bankWarnings.push('difficulty_conflict');
  }
  return {
    id: String(raw.id || fallbackKey || '').trim().slice(0, 80),
    category: String(raw.category || 'gen').trim().slice(0, 40),
    lang: (rawLang === 'ar' || rawLang === 'en') ? rawLang : (/[؀-ۿ]/.test(title) ? 'ar' : 'en'),
    title,
    date,
    ...(invalidDate ? { invalidDate: true } : {}),
    ...(bankWarnings.length ? { bankWarnings } : {}),
    difficulty: Number.isFinite(diff) ? Math.max(-10, Math.min(10, diff)) : labelDiff,
    ...(difficultyLabel ? { difficultyLabel } : {}),
    items,
    validPool,
    // Precomputed normalized pool for isRealWord (round11 perf).
    validPoolNorm: [...new Set(validPool.map((v) => normalize(v)).filter(Boolean))],
    validPoolCanon: [...new Set(validPool.map((v) => canonical(v)).filter(Boolean))],
  };
}

const CATEGORY_SLUG = /^[A-Za-z0-9_-]{1,40}$/;
export function normalizeBank({ questions, daily, categories }) {
  // RTDB key is canonical (admin forces id = key); a record whose embedded
  // id disagrees with its key is canonicalised to the key.
  const canon = (q) => {
    const n = normalizeQuestion(q, q && q._key, { deferFactLeaks: true });
    if (n && q && q._key) n.id = String(q._key).slice(0, 80);
    return n;
  };
  const rawQs = toList(questions);
  const rawDs = toList(daily);
  // Duplicate ids weight selection and make /init snapshot the
  // first copy; empty ids can never be excluded. First copy wins,
  // empty ids get a stable synthetic id (round11).
  const dedupe = (list, poolName) => {
    const seen = new Set();
    // Synthetic ids live in a namespace real ids cannot collide
    // with by construction AND are checked against every real id
    // in the pool (a real 'q-noid-0' used to collide with the
    // synthetic one and dedupe dropped a real question).
    const realIds = new Set(list.map((q) => q.id).filter(Boolean));
    const out = [];
    let dup = 0; let empty = 0;
    list.forEach((q, i) => {
      if (!q.id) {
        let candidate = `__noid_${poolName}_${i}`;
        while (realIds.has(candidate) || seen.has(candidate)) candidate += '_';
        q.id = candidate; empty += 1;
      }
      if (seen.has(q.id)) { dup += 1; return; }
      seen.add(q.id); out.push(q);
    });
    return { out, dup, empty };
  };
  const dq = dedupe(rawQs.map(canon).filter(Boolean), 'q');
  const dd = dedupe(rawDs.map(canon).filter(Boolean), 'd');
  const qs = dq.out;
  const ds = dd.out
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
  // Bank-integrity warnings (round11): counted for /api/health,
  // never a load failure — one bad record must not take the bank
  // down, but it must not silently shrink/misfile either.
  const warningCounts = {};
  const warn = (code, n = 1) => { if (n > 0) warningCounts[code] = (warningCounts[code] || 0) + n; };
  warn('duplicate_question_id', dq.dup + dd.dup);
  warn('empty_question_id', dq.empty + dd.empty);
  // Mixed-script answer names (الدodo): normalizeQuestion rejects
  // the whole question, so count from the RAW records — the warning
  // must survive the rejection or the bad data stays invisible.
  for (const raw of [...rawQs, ...rawDs]) {
    for (const it of toList(raw && raw.items)) {
      if (it && typeof it.name === 'string' && hasMixedScriptToken(it.name)) {
        warn('mixed_script_answer');
      }
    }
  }
  // v180 CPU: title-leak scan only rejected records (few), not whole bank.
  const _keptIds=new Set([...qs,...ds].map(q=>q.id));
  for (const raw of [...rawQs, ...rawDs]) {
    if (!raw || typeof raw.title !== 'string') continue;
    if (_keptIds.has(String(raw._key||raw.id||''))) continue;
    const leaks = canonicalLeaksAny(raw.title, toList(raw.items)
      .filter((it) => it && typeof it === 'object')
      .flatMap((it) => [it.name,
        ...(typeof it.aliases === 'string' ? it.aliases.split(/[,،]+/) : toList(it.aliases))]));
    if (leaks) warn('title_answer_leak');
  }
  // Invalid Daily dates (cleared in normalizeQuestion above).
  for (const raw of rawDs) {
    const d = raw && raw.date ? String(raw.date).trim().slice(0, 10) : '';
    if (d && !Number.isFinite(streakDateMs(d))) warn('invalid_daily_date');
  }
  // Non-slug categories can never be picked from the category grid;
  // orphan categories (slug, but no such category node) likewise.
  // Orphan check only when a category list actually loaded — an
  // empty list means static fallback, not "everything is orphaned".
  const catIds = new Set((Array.isArray(categories) ? categories : [])
    .map((c) => String((c && typeof c === 'object' ? c.id : c) || '')).filter(Boolean));
  for (const q of [...qs, ...ds]) {
    if (!CATEGORY_SLUG.test(q.category)) warn('non_slug_category');
    else if (catIds.size && !catIds.has(q.category)) warn('orphan_category');
  }
  // Same id in both pools: admin import rejects it; live bank keeps
  // serving but the collision is visible.
  const soloIds = new Set(qs.map((q) => q.id).filter(Boolean));
  warn('cross_pool_duplicate_id',
    new Set(ds.map((q) => q.id).filter((id) => id && soloIds.has(id))).size);
  // Items within close-match distance of each other (ambiguous
  // guesses award neither; see applyGuess).
  // Rounds12-20 health warnings: duplicate Daily slot (same valid
  // date+lang: only the first ever serves), duplicate canonical
  // title across both pools, per-question warnings collected in
  // normalizeQuestion (validPool/difficulty), canonical fact/title
  // answer leaks (synonyms + generic prefixes included).
  const slotSeen = new Set();
  for (const q of ds) {
    if (!q.date) continue;
    const slot = `${q.date}|${q.lang}`;
    if (slotSeen.has(slot)) warn('duplicate_daily_slot');
    slotSeen.add(slot);
  }
  const titleSeen = new Set();
  for (const q of [...qs, ...ds]) {
    const key = canonical(String(q.title || '').replace(/^\s*(تحدي اليوم|daily challenge)\s*:\s*/i, ''));
    if (key && titleSeen.has(key)) warn('duplicate_title');
    if (key) titleSeen.add(key);
    for (const w of q.bankWarnings || []) warn(w);
    delete q.bankWarnings; // health-only; never rides round snapshots
  }
  // Rejected counts ride along so a partially-invalid bank is visible
  // on /api/health instead of silently shrinking (bank.js partial).
  // Universe from the SOLO pool only (round11 Daily oracle): Daily
  // answers/validPool must not confirm real-but-wrong deductions in
  // a Daily round; the Daily question's own validPool still counts
  // via isRealWord's own-pool check.
  return {
    questions: qs, daily: ds, universe: buildUniverse(qs),
    rejected: { questions: rawQs.length - qs.length, daily: rawDs.length - ds.length },
    warningCounts,
    warnings: Object.entries(warningCounts).map(([code, n]) => `${code}:${n}`),
  };
}

// What the browser may see before guessing: no names/aliases/facts/validPool.
export function publicQuestion(q) {
  return {
    id: q.id,
    title: q.title,
    category: q.category,
    lang: q.lang,
    total: q.items.length,
    ranks: q.items.map((it) => it.rank),
  };
}

export function baghdadDailyWindow(nowMs) {
  // 24-hour Daily: one window per Baghdad day (midnight to midnight).
  // Id keeps the -0 suffix for RTDB rules/regex compatibility.
  const baghdad = new Date(nowMs + 3 * 3600 * 1000);
  const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth() + 1).padStart(2, '0')}-${String(baghdad.getUTCDate()).padStart(2, '0')}`;
  const nextDayBaghdadMs = Date.UTC(
    baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate() + 1, 0, 0, 0
  );
  return {
    id: `${date}-0`,
    date,
    slot: 0,
    expiresAt: nowMs + Math.max(0, nextDayBaghdadMs - baghdad.getTime()),
  };
}

// Authoritative end of a Daily window: derived from the window id's
// Baghdad date when present (a supplied expiry can never extend play
// past it), else the supplied expiry capped at the current window's
// end, else the current window's end. A window that already ended
// stays ended — starting/resuming across Baghdad midnight must not
// mint a fresh +2h of play on yesterday's Daily.
export function dailyWindowEndAt(dailyWindowId, suppliedExpiresAt, now) {
  const m = /^(\d{4})-(\d{2})-(\d{2})-[0-2]$/.exec(String(dailyWindowId || ''));
  if (m) {
    const end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1) - 3 * 3600 * 1000;
    if (Number.isFinite(end)) return end;
  }
  const currentEnd = baghdadDailyWindow(now).expiresAt;
  const supplied = Number(suppliedExpiresAt) || 0;
  return supplied > 0 ? Math.min(supplied, currentEnd) : currentEnd;
}

// Same deterministic Daily pick as js/app.js pickTodayDailyQuestion().
export function pickDailyQuestion(dailyPool, win, lang) {
  // Invalid-date questions never rotate (see normalizeQuestion).
  const pool0 = dailyPool.filter((q) => (q.lang || 'ar') === lang && !q.invalidDate);
  if (!pool0.length) return null;
  if (win.slot === 0) {
    const scheduled = pool0.find((q) => q.date === win.date);
    if (scheduled) return scheduled;
  }
  const unscheduled = pool0.filter((q) => !q.date);
  // Scheduled-only pool: never serve a FUTURE scheduled question
  // early (its answers could be learned before its date). Past
  // scheduled questions remain eligible as the fallback pool.
  const pool = unscheduled.length ? unscheduled
    : pool0.filter((q) => q.date && q.date <= win.date);
  if (!pool.length) return null;
  return pool[dailyPickHash(win.date, lang, win.slot) % pool.length];
}

// v136 FNV-1a hash of date+lang+slot — identical to js/app.js
// pickTodayDailyQuestion(). Old YYYYMMDD*3 seed collapsed to index 0
// whenever the pool size was divisible by 3 (slot is 0).
export function dailyPickHash(date, lang, slot) {
  const s = `${date}:${lang || 'ar'}:${slot || 0}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

// v139 titles endpoint: ONLY today's Daily picks (ar+en) leave the
// server — the full daily pool titles were a future-question scrape.
export function todayDailyTitles(bank, now = Date.now()) {
  const win = baghdadDailyWindow(now);
  const picks = ['ar', 'en'].map((lang) => pickDailyQuestion(bank.daily, win, lang)).filter(Boolean);
  const seen = new Set();
  return picks.filter((q) => !seen.has(q.id) && seen.add(q.id)).map(publicQuestion);
}

// One difficulty scale for Golden ordering (round11): label and
// explicit number and alias-derived used to mix incompatible
// scales (hard-labelled scored -2, explicit 1 scored +1, so every
// unlabelled question sorted before every rated one). Now:
// easy=1, medium=2, hard=3; explicit numbers clamp to [1,4]
// (EN bank uses 1-4); alias-derived maps avgAliases 0->3 (fewest
// accepted forms = hardest), 1->2, 2+->1, same [1,3] band.
export function speedDifficulty(q) {
  // Numeric wins over the label on conflict (rounds12-20): the
  // number is the finer-grained, admin-entered scale.
  if (q && typeof q.difficulty === 'number' && Number.isFinite(q.difficulty)) {
    return Math.max(1, Math.min(4, q.difficulty));
  }
  const label = { easy: 1, medium: 2, hard: 3 }[q && q.difficultyLabel];
  if (label) return label;
  const items = q.items || [];
  if (!items.length) return 2;
  const avgAliases = items.reduce((sum, it) => sum + ((it.aliases || []).length), 0) / items.length;
  return Math.max(1, Math.min(3, 3 - avgAliases));
}

export function cleanExcludeIds(excludeIds) {
  return (Array.isArray(excludeIds) ? excludeIds : []).slice(-100)
    .map(String).filter((id) => id && id.length <= 80);
}

// Golden pick with recently-seen exclusion applied AFTER the
// difficulty window is accounted for (round11): the anti-targeting
// floor is on the WINDOW the pick actually comes from (at least a
// sixth of the pool, min 4, capped at the full window size), not
// on the pre-window pool — excluding down to 23 fresh of 90 used
// to leave an 8-question seed window. Below the floor, drop the
// OLDEST exclusions first (recent fallback, like solo) instead of
// abandoning exclusion entirely. Difficulty ties shuffle: a
// stable sort made windows fixed bank-order slices.
export function pickSpeedQuestion(pool, usedIds, level, lastId, rand = Math.random, excludeIds = []) {
  let candidates = pool.filter((q) => !usedIds.includes(q.id));
  if (!candidates.length) {
    candidates = pool.filter((q) => q.id !== lastId);
    if (!candidates.length) candidates = pool;
  }
  if (!candidates.length) return null;
  const windowOf = (list) => {
    const third = Math.max(1, Math.ceil(list.length / 3)); // v139 ceil: floor stranded the hardest tail
    const start = Math.min(list.length - third, level * third);
    return { third, start };
  };
  const excludeList = cleanExcludeIds(excludeIds);
  if (excludeList.length) {
    const fullWindow = windowOf(candidates).third;
    const floor = Math.min(fullWindow, Math.max(4, Math.ceil(candidates.length / 6)));
    for (let keep = excludeList.length; keep >= 0; keep--) {
      const recent = new Set(excludeList.slice(-keep));
      const cand = keep ? candidates.filter((q) => !recent.has(q.id)) : candidates;
      if (!cand.length) continue;
      if (windowOf(cand).third >= floor || keep === 0) { candidates = cand; break; }
    }
  }
  const keyed = candidates.map((q) => ({ q, d: speedDifficulty(q), r: rand() }));
  keyed.sort((a, b) => (a.d - b.d) || (a.r - b.r));
  const { third, start } = windowOf(keyed);
  const windowQs = keyed.slice(start, start + third);
  return windowQs[Math.floor(rand() * windowQs.length)].q;
}

function freshPlayer() {
  return {
    score: 0, combo: 0, attempts: ATTEMPTS_PER_QUESTION,
    found: [], hinted: [], wrongGuesses: [], seenGuesses: [], hintsUsed: 0, done: false,
    guessCount: 0, lastGuessAt: 0,
  };
}

// Round state stored ONLY server-side (Durable Object). `question` holds the
// full answer snapshot; it is never serialized to the client except found
// items and the final reveal.
// Round snapshots omit the precomputed pool forms: at max size
// they duplicated validPool twice and pushed the single DO
// storage value past its 128 KiB limit (Arabic ~2 bytes/char).
// isRealWord falls back to checking the pool directly.
export function snapshotQuestion(question) {
  if (!question || typeof question !== 'object') return question;
  const { validPoolNorm, validPoolCanon, ...rest } = question;
  // Bank load defers the fact-leak scan (see normalizeQuestion);
  // the selected question pays it here, once, on cloned items so
  // the cached bank object is never mutated by a round.
  if (Array.isArray(rest.items)) {
    rest.items = stripFactLeaks(rest.items.map((it) => ({ ...it })));
  }
  return rest;
}
export function createRoundState({ roundId, mode, lang, category, question, playerKey, uid, guest, registered, dailyWindowId, dailyWindowExpiresAt, excludeIds, now }) {
  const isSpeed = mode === 'speed';
  // Daily expiry IS the window end, never beyond it and never a fresh
  // +2h fallback when the window already ended during start (the
  // midnight-crossing bug). May be <= now: guesses then round_expired,
  // finish/reveal still work.
  const dailyEnd = mode === 'daily'
    ? dailyWindowEndAt(dailyWindowId, dailyWindowExpiresAt, now) : 0;
  return {
    roundId, mode, lang, category: category || question.category,
    question: snapshotQuestion(question), questionId: question.id,
    hostKey: playerKey,
    dailyWindowId: dailyWindowId || '',
    startedAt: now,
    dailyWindowExpiresAt: dailyEnd,
    expiresAt: isSpeed ? now + SPEED_RUN_MS
      : mode === 'daily' ? dailyEnd
      : now + 2 * 3600 * 1000, // solo: generous idle expiry
    players: { [playerKey]: { ...freshPlayer(), uid: uid || '', guest: Boolean(guest),
      // Board eligibility snapshot at round start (undefined on
      // legacy rounds created before this field existed).
      ...(registered === undefined ? {} : { registered: Boolean(registered) }) } },
    // Golden Minute run totals (mode 'speed' only)
    usedIds: [question.id], lastQuestionId: question.id,
    // Recently-seen exclusions persist for the whole Golden run:
    // /next applies them too, not only the seed (round11).
    excludeIds: cleanExcludeIds(excludeIds),
    questionsDone: 0, correctItems: 0, level: 0, runHintsUsed: 0, skipsUsed: 0, lastHint: null, hintHistory: [],
    finished: false, finishedAt: 0, resultToken: '',
    xpEarned: 0, // server-tracked retention XP for this round (rounds12-20)
  };
}

// Finished-round retention (all modes): the round DO is kept
// until finishedAt + 7 days so a finished-but-unrecorded result
// (queued pending record, dead tab, token expired at 30m) can
// still re-finish — re-minting the same jti/payload — and record
// days later. Daily additionally floors at windowEnd + 48h (the
// old guarantee) in case finishedAt is missing/corrupt; with a
// real finishedAt the 7-day term always dominates, since a Daily
// finishes inside its 24h window. Retention is storage only:
// expiresAt never moves, so guesses/hints in the retention
// window stay round_finished/round_expired, never playable
// again. Unfinished rounds return 0 here and keep their init
// alarm (solo/speed expiresAt + 2h; Daily windowEnd + 7d so the
// recovery scan can still surface a played-but-unfinished round
// — storage only, play still ends at the window end). The record
// ledger alarm in index.js (token exp + 7d) outlives the last
// possible re-mint, so a
// re-minted same-jti token can never record twice after the
// ledger is deleted.
export const FINISHED_ROUND_RETENTION_MS = 7 * 24 * 3600 * 1000;
export const FINISHED_DAILY_FLOOR_MS = 48 * 3600 * 1000;
export function finishedRoundRetentionUntil(state, now = Date.now()) {
  if (!state || !state.finished) return 0;
  const player = state.players ? state.players[state.hostKey] : null;
  const payloadAt = player && player.resultPayload
    ? Number(player.resultPayload.finishedAt) || 0 : 0;
  const finishedAt = Number(state.finishedAt) || payloadAt
    || Number(state.expiresAt) || now;
  let until = finishedAt + FINISHED_ROUND_RETENTION_MS;
  if (state.mode === 'daily') {
    const end = /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(state.dailyWindowId || ''))
      ? dailyWindowEndAt(state.dailyWindowId, 0, now)
      : Number(state.dailyWindowExpiresAt) || Number(state.expiresAt) || 0;
    if (end > 0) until = Math.max(until, end + FINISHED_DAILY_FLOOR_MS);
  }
  return until;
}

function playerView(state, p) {
  return {
    score: p.score,
    combo: p.combo || 0,
    found: p.found.length,
    attemptsLeft: p.attempts,
    hintsUsed: state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed,
    done: p.done || state.finished,
    finished: Boolean(state.finished),
    // Player exhausted attempts / found all but /finish never landed
    // (lost response, reload): client must call finish to recover the
    // score/token instead of being told already_played (v108).
    needsFinish: Boolean(p.done && !p.resultToken),
    // Finish landed (token issued) but recording/board submit may have
    // died with the tab: hand the round back so the client re-finishes
    // (idempotent, same token) and records instead of already_played
    // with the result silently unrecorded (v110).
    needsRecord: Boolean(p.done && p.resultToken),
    total: state.question.items.length,
  };
}

export function roundView(state, playerKey) {
  const p = state.players[playerKey];
  return {
    roundId: state.roundId,
    mode: state.mode,
    question: publicQuestion(state.question),
    expiresAt: state.expiresAt,
    startedAt: state.startedAt,
    serverNow: Date.now(),
    dailyWindowId: state.dailyWindowId || undefined,
    foundItems: p ? p.found.map((i) => ({
      rank: state.question.items[i].rank,
      name: state.question.items[i].name,
      fact: state.question.items[i].fact || '',
    })) : [],
    // Paid hints ride the view so a reload / device switch / lost
    // hint response can resync rank+letter instead of re-buying.
    // Only hints this player already paid for are listed.
    hints: p ? hintHistoryOf(state, playerKey).map((h) => ({
      rank: h.response.rank, firstLetter: h.response.firstLetter,
      questionId: h.response.questionId,
    })) : [],
    hintedRanks: p ? (p.hinted || []).map((i) => state.question.items[i].rank) : [],
    // Golden run totals ride the view so a resumed run does not
    // restart its client totals at zero.
    ...(state.mode === 'speed' ? {
      questionsDone: state.questionsDone || 0,
      correctItems: state.correctItems || 0,
      skipsUsed: state.skipsUsed || 0,
    } : {}),
    ...(p ? playerView(state, p) : {}),
  };
}

// Returns {status, body} style result; mutates state. Caller persists.
export function applyGuess(state, playerKey, rawGuess, universe, now) {
  const p = state.players[playerKey];
  if (!p) return { error: 'not_joined', http: 403 };
  if (state.finished) return { error: 'round_finished', http: 409 };
  if (now >= state.expiresAt && state.mode !== 'solo') {
    return { error: 'round_expired', http: 409, expired: true };
  }
  if (p.done || p.attempts <= 0 || p.found.length >= state.question.items.length) {
    return { error: 'player_done', http: 409 };
  }
  if (typeof rawGuess !== 'string') return { error: 'empty_guess', http: 400 };
  const raw = rawGuess.trim();
  if (!raw) return { error: 'empty_guess', http: 400 };
  if (raw.length > MAX_GUESS_CHARS) return { error: 'guess_too_long', http: 400 };
  // Canonical-empty guesses (punctuation/emoji only, incl. Arabic
  // punctuation canonical() keeps) are empty_guess BEFORE the cap
  // increment / seen list (round11): they carry no word to judge.
  const wrongKey = canonical(raw); // v137 canonical dedupe: الملح/ملح/بركر variants count once
  if (!wrongKey || !/[\p{L}\p{N}]/u.test(wrongKey)) {
    return { error: 'empty_guess', http: 400 };
  }
  // NFKC-expanding guesses (ligatures, ﷺ) can canonicalise far
  // past the raw cap and bloat seenGuesses/DO storage; no real
  // answer canonicalises past the 120-char name cap.
  if (wrongKey.length > MAX_GUESS_CHARS) return { error: 'guess_too_long', http: 400 };
  p.lastGuessAt = now;

  const items = state.question.items;
  // Round11 close-match ambiguity: smallest qualifying distance
  // wins (exact 0 beats another item's close match); a tie between
  // two items awards NEITHER and counts as a real-but-wrong word
  // (attempt deducted below), instead of first-in-rank-order
  // silently stealing the guess.
  let idx = -1;
  let bestDist = Infinity;
  let ambiguous = false;
  const tied = [];
  items.forEach((it, i) => {
    const d = matchDistance(raw, it);
    if (d < bestDist) { bestDist = d; idx = i; ambiguous = false; tied.length = 0; tied.push(i); }
    else if (d === bestDist && d !== Infinity) { ambiguous = true; tied.push(i); }
  });
  if (ambiguous) {
    // A tie between an already-found item and exactly one unfound
    // item awards the unfound one (the found item must not block
    // it forever); a tie between unfound items awards neither.
    const unfoundTied = tied.filter((i) => !p.found.includes(i));
    if (bestDist > 0 && unfoundTied.length === 1 && tied.length > 1) {
      idx = unfoundTied[0]; ambiguous = false;
    } else idx = -1;
  }
  // Exact validPool match is real-but-wrong BEFORE fuzzy matching:
  // a pool word within close-match distance of an answer used to
  // score correct (the pool is the admin's list of intended wrong
  // answers). Only fuzzy wins (bestDist > 0) are overridden — an
  // exact answer match (bestDist 0) still beats a legacy pool entry
  // duplicating it. Falls through to isRealWord below, which
  // confirms the pool word and deducts the attempt.
  if (idx !== -1 && bestDist > 0) {
    const poolCanon = Array.isArray(state.question.validPoolCanon)
      ? state.question.validPoolCanon
      : (state.question.validPool || []).map((v) => canonical(v));
    if (poolCanon.includes(wrongKey)) { idx = -1; ambiguous = false; }
  }
  // v139: repeats never burn the oracle cap — already-found, already-
  // wrong and repeat-unrecognized are recognised BEFORE the cap check
  // and cap increment, so re-sending a guess (lost response, double
  // tap) cannot truncate a legitimate round at 60.
  if (!Array.isArray(p.wrongGuesses)) p.wrongGuesses = [];
  if (!Array.isArray(p.seenGuesses)) p.seenGuesses = [];
  if (idx !== -1 && p.found.includes(idx)) {
    // Include name/fact + full foundItems so a client that lost the
    // original 'correct' response can resync its ladder (v104).
    // No leak: these are answers this player already found.
    return { result: 'already_found', rank: items[idx].rank, name: items[idx].name, fact: items[idx].fact || '', scoreDelta: 0,
      foundItems: p.found.map((i) => ({ rank: items[i].rank, name: items[i].name, fact: items[i].fact || '' })),
      ...playerView(state, p) };
  }
  if (idx === -1 && p.wrongGuesses.includes(wrongKey)) {
    return { result: 'already_wrong', scoreDelta: 0, ...playerView(state, p) }; // v126 repeat wrong: no attempt deducted
  }
  if (idx === -1 && p.seenGuesses.includes(wrongKey)) {
    return { result: 'unrecognized', scoreDelta: 0, ...playerView(state, p) }; // repeat gibberish: free
  }
  if (p.guessCount >= MAX_GUESSES_PER_ROUND) return { error: 'guess_cap', http: 429 };
  p.seenGuesses.push(wrongKey); // canonical-empty returned above

  if (idx !== -1) {
    // Golden (speed): a new correct guess does not consume the oracle
    // cap — a fast legitimate run must not truncate at 60 total guesses
    // with time left (v113). Solo/daily keep counting every new guess.
    if (state.mode !== 'speed') p.guessCount += 1;
    p.found.push(idx);
    p.combo += 1;
    let pts = idx === 0 ? 30 : idx === 1 ? 20 : 10;
    const comboBonus = 0, speedBonus = 0;
    p.score += pts;
    // Retention XP mirrors js/retention.js onCorrectAnswer:
    // base points x combo multiplier (x2 from 3, x3 from 5).
    // Tracked server-side so stats.xp can sync across devices
    // instead of living only in one browser's localStorage.
    state.xpEarned = Math.min(
      // Clamp at accumulation too: a corrupted/legacy round state
      // must not carry inflated XP into the signed token. Golden
      // found spans questions (correctItems + live found).
      xpCapFor(state.mode,
        state.mode === 'speed'
          ? (Number(state.correctItems) || 0) + p.found.length
          : p.found.length),
      (Number(state.xpEarned) || 0)
        + pts * (p.combo >= 5 ? 3 : p.combo >= 3 ? 2 : 1));
    const questionDone = p.found.length >= items.length;
    if (questionDone && state.mode !== 'speed') p.done = true;
    return {
      result: 'correct', rank: items[idx].rank, name: items[idx].name,
      fact: items[idx].fact || '', scoreDelta: pts, comboBonus, speedBonus,
      questionDone, ...playerView(state, p),
    };
  }

  p.guessCount += 1; // new unrecognized + real-wrong both feed the oracle cap
  // An ambiguous close guess IS a real word (close to two answers):
  // it costs an attempt even if the universe would not confirm it.
  if (!ambiguous && !isRealWord(raw, state.question, universe)) {
    return { result: 'unrecognized', scoreDelta: 0, ...playerView(state, p) };
  }

  p.wrongGuesses.push(wrongKey);
  p.attempts -= 1;
  p.combo = 0;
  const questionDone = p.attempts <= 0;
  if (questionDone && state.mode !== 'speed') p.done = true;
  return {
    result: 'close-wrong', scoreDelta: 0, questionDone,
    ...(ambiguous ? { ambiguous: true } : {}),
    ...playerView(state, p),
  };
}

// Generic-prefix sets mirror canonical()'s stripGenericPrefix in
// validation.js (keep in sync): bare Mount/مدينة/نهر-type prefixes,
// "<generic> of X", and leading "the" are not answer identity, so
// they are not the hint letter either (Mount Everest -> E, مدينة
// بغداد -> ب, City of London -> L, The Beatles -> B). Compared on
// normalize()d tokens, so المدينة/عاصمة/MOUNT match too.
const HINT_GENERIC_OF = new Set(['city', 'river', 'mount',
  'mountain', 'lake', 'island', 'islands', 'capital',
  'governorate', 'emirate', 'sultanate', 'desert', 'peak',
  'peninsula']);
const HINT_BARE_GENERIC = new Set(['mount', 'river', 'مدينه', 'نهر',
  'عاصمه', 'اماره', 'سلطنه', 'جزر', 'لغه', 'تطبيق', 'برنامج']);
// canonical() never strips these joined forms (City of God != God,
// River Phoenix != Phoenix, مدينة الجزائر != الجزائر, جزر القمر
// != القمر), so neither does the hint.
const HINT_NO_STRIP_JOINED = new Set(['cityofgod', 'riverphoenix',
  'مدينهجزاير', 'جزرقمر']);

// Hint first letter: skip leading punctuation/quotes/emoji/spaces
// («البرغر», 🍎تفاح) so the hint is a real letter/digit, drop the
// generic prefixes canonical() strips (above, repeatedly, only
// when a >=2-char remainder stays — Mount Io -> I, Mount I -> M,
// a bare مدينة stays م), then drop the definite article ال when
// something follows it (البرغر -> ب, نهر النيل -> ن), and take a
// whole code point so an astral letter never comes back as a lone
// surrogate half. ال alone (or ال plus only punctuation) hints ا
// — stripping it would leave nothing.
export function hintFirstLetter(name) {
  // Strip tatweel/diacritics/marks and fold ٱ->ا first, so a
  // malformed-unicode name (البرغـر, ٱلبرغر) hints its real
  // first letter, never tatweel or the unstripped article.
  let s = String(name || '')
    .replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/ٱ/g, 'ا')
    .replace(/^[^\p{L}\p{N}]+/u, '');
  // Generic-prefix strip on word tokens of the ORIGINAL string
  // (offsets preserved, so the remainder keeps its own spelling/
  // case and its ال for the article strip below).
  const tokens = [...s.matchAll(/[\p{L}\p{N}]+/gu)]
    .map((m) => ({ index: m.index, norm: normalize(m[0]) }));
  if (tokens.length > 1
      && !HINT_NO_STRIP_JOINED.has(tokens.map((t) => t.norm).join(''))) {
    const remainderLen = (from) => tokens.slice(from)
      .reduce((n, t) => n + t.norm.length, 0);
    let i = 0;
    for (;;) {
      if (i >= tokens.length - 1) break;
      const word = tokens[i].norm;
      if (!word) { i += 1; continue; } // standalone ال drops in canonical
      if (word === 'the') {
        if (remainderLen(i + 1) < 2) break;
        i += 1; continue;
      }
      if (tokens[i + 1].norm === 'of' && HINT_GENERIC_OF.has(word)) {
        if (remainderLen(i + 2) < 2) break;
        i += 2; continue;
      }
      if (!HINT_BARE_GENERIC.has(word)) break;
      if (remainderLen(i + 1) < 2) break;
      i += 1;
    }
    if (i > 0 && i < tokens.length) s = s.slice(tokens[i].index);
  }
  // الله/اللهم are not ال+له (rounds12-20): hinting ل for الله was
  // simply wrong; the article strip exempts them like normalize()
  // (whole word only — اللهب still strips to لهب).
  const bare = s.replace(/[ً-ٰٟـ]/g, '');
  const firstWord = normalize((bare.match(/[\p{L}\p{N}]+/u) || [''])[0]);
  if (s.startsWith('ال') && !AL_EXCEPTIONS.has(firstWord) && !/^الله(?![\p{L}\p{N}])/u.test(bare)
      && !/^اللهم(?![\p{L}\p{N}])/u.test(bare)) {
    const rest = s.slice(2).replace(/^[^\p{L}\p{N}]+/u, '');
    if (rest) s = rest;
  }
  return [...s][0] || '';
}

export function hintHistoryOf(state, playerKey) {
  const hist = Array.isArray(state.hintHistory) ? state.hintHistory : [];
  const out = hist.filter((h) => h && h.playerKey === playerKey && h.response);
  // Legacy rounds stored only lastHint.
  if (!out.length && state.lastHint && state.lastHint.playerKey === playerKey
      && state.lastHint.response) out.push(state.lastHint);
  return out;
}

export function applyHint(state, playerKey, now, rand = Math.random, questionId = '', hintRequestId = '', expectedHintsUsed = null) {
  const p = state.players[playerKey];
  if (!p) return { error: 'not_joined', http: 403 };
  // Hint idempotency: a retry carrying the same hintRequestId
  // (lost response) replays the stored hint instead of charging -20
  // and burning another hint. Round11 keeps the WHOLE history (cap
  // is 3), not only the latest: a retry of hint A after hint B was
  // bought in another tab used to charge a third time. The replay
  // merges the CURRENT player view (score/hintsUsed/finished), so
  // it can never regress the client's displayed score, and it is
  // honoured even after expiry/finish/question-advance because the
  // content was already paid for — questionId in the response says
  // which question it belongs to.
  const reqId = String(hintRequestId || '').slice(0, 80);
  if (reqId) {
    const prior = hintHistoryOf(state, playerKey)
      .find((h) => h.requestId === reqId);
    if (prior) {
      return {
        rank: prior.response.rank, firstLetter: prior.response.firstLetter,
        questionId: prior.response.questionId, scoreDelta: 0,
        replayed: true, ...playerView(state, p),
      };
    }
  }
  // Golden hints must name their question (like skip): an omitted
  // questionId could land after /next and charge on an unseen
  // question. Solo/Daily have one question; binding is optional.
  if (state.mode === 'speed' && !questionId) {
    return { error: 'stale_question', http: 409, questionId: state.questionId };
  }
  // Golden hint must name the question it was tapped on: a hint sent for
  // question A that lands after /next advanced to B must not charge -20
  // and burn a hint on a question the player has not seen yet (v107).
  if (questionId && questionId !== state.questionId) {
    return { error: 'stale_question', http: 409, questionId: state.questionId };
  }
  if (state.finished) return { error: 'round_finished', http: 409 };
  if (now >= state.expiresAt && state.mode !== 'solo') {
    return { error: 'round_expired', http: 409, expired: true };
  }
  if (p.done || p.attempts <= 0 || p.found.length >= state.question.items.length) {
    return { error: 'player_done', http: 409 };
  }
  const cap = 3;
  const used = state.mode === 'speed' ? state.runHintsUsed : p.hintsUsed;
  // Stale-state guard (mirrors guess/next): two tabs showing the
  // same hintsUsed both tapping Hint charged twice. A client
  // naming the count it saw gets a resync 409 instead of a second
  // charge when another tab already bought one.
  if (expectedHintsUsed != null && Number.isFinite(Number(expectedHintsUsed))
      && Number(expectedHintsUsed) !== used) {
    return { error: 'stale_hint', http: 409, ...playerView(state, p) };
  }
  if (used >= cap) return { error: 'hint_cap', http: 409, hintsUsed: used };
  if (p.score < HINT_COST) return { error: 'hint_needs_20', http: 409, score: p.score };
  const missing = state.question.items
    .map((it, i) => ({ it, i }))
    .filter((x) => !p.found.includes(x.i) && !p.hinted.includes(x.i));
  if (!missing.length) return { error: 'nothing_to_hint', http: 409 };
  const pick = missing[Math.floor(rand() * missing.length)];
  p.hinted.push(pick.i);
  p.hintsUsed += 1;
  if (state.mode === 'speed') state.runHintsUsed += 1;
  p.score -= HINT_COST;
  p.combo = 0;
  const firstLetter = hintFirstLetter(pick.it.name);
  const response = {
    rank: pick.it.rank, firstLetter, questionId: state.questionId, // v135 fact withheld from hints (often names answer)
    scoreDelta: -HINT_COST, ...playerView(state, p),
  };
  const entry = { requestId: reqId, playerKey, response };
  state.lastHint = entry;
  if (!Array.isArray(state.hintHistory)) state.hintHistory = [];
  state.hintHistory.push(entry);
  if (state.hintHistory.length > 6) state.hintHistory = state.hintHistory.slice(-6);
  return response;
}

// Golden Minute: fold current question into run totals and load the next.
// No next question (pool_empty) folds NOTHING: the current question
// stays live and unfolded, so a /next retry cannot double-fold its
// found items into the run totals (speedTotals already counts the
// live question via p.found / questionsDone + 1).
export function advanceSpeedQuestion(state, nextQuestion, opts = {}) {
  if (!nextQuestion) return false;
  const p = state.players[state.hostKey];
  state.questionsDone += 1;
  state.correctItems += p.found.length;
  state.level = Math.min(2, Math.floor(state.correctItems / 10));
  state.question = snapshotQuestion(nextQuestion);
  state.questionId = nextQuestion.id;
  state.lastQuestionId = nextQuestion.id;
  if (!state.usedIds.includes(nextQuestion.id)) state.usedIds.push(nextQuestion.id);
  const keepScore = p.score;
  const keepHints = state.runHintsUsed;
  const keepGuesses = p.guessCount; // oracle cap is per RUN, not per question
  const keepLastGuessAt = p.lastGuessAt || 0; // 200ms throttle survives /next
  // XP combo carries across a completed/exhausted question like
  // the client; only a voluntary skip resets it (wrong/hint
  // already reset it in applyGuess/applyHint).
  const keepCombo = opts.resetCombo ? 0 : (p.combo || 0);
  Object.assign(p, freshPlayer(), { score: keepScore, combo: keepCombo, hintsUsed: keepHints, guessCount: keepGuesses, lastGuessAt: keepLastGuessAt, uid: p.uid, guest: p.guest,
    ...(p.registered === undefined ? {} : { registered: p.registered }) });
  return true;
}

// Golden early-finish gate (v118): a result token must not be issued
// before the 60s run actually ends — an early /finish used to mint a
// recordable token (and mark the round finished) seconds in. Allowed
// at/after expiry (2s grace for client/server clock skew), or once the
// guess cap is hit (run is effectively over, client finishes then).
export function speedFinishAllowed(state, playerKey, now) {
  if (state.mode !== 'speed') return true;
  const p = state.players[playerKey];
  if (!p) return false;
  if (p.resultToken) return true; // idempotent re-finish / reveal
  if (now >= state.expiresAt - 2000) return true;
  if (p.guessCount >= MAX_GUESSES_PER_ROUND) return true;
  // Skip budget spent (voluntary + exhausted-zero advances) and the
  // current question is dead (attempts gone, nothing found): the
  // advance is refused, so finishing must be allowed or the player
  // is stuck watching the clock. The speed claim still holds until
  // expiry, so this cannot cycle runs faster.
  return (Number(state.skipsUsed) || 0) >= SPEED_SKIP_CAP
    && p.attempts <= 0 && p.found.length === 0;
}

export function speedTotals(state) {
  const p = state.players[state.hostKey];
  return {
    score: p.score,
    found: state.correctItems + p.found.length,
    questions: state.questionsDone + 1,
  };
}

// Reveal/finish payload: full items only now that the round is over for
// this player.
export function revealItems(state) {
  return state.question.items.map((it) => ({ rank: it.rank, name: it.name, fact: it.fact || '' }));
}

export function resultPayload(state, playerKey, now, revealed = false, opts = {}) {
  const p = state.players[playerKey];
  const totals = state.mode === 'speed'
    ? speedTotals(state)
    : { score: p.score, found: p.found.length, questions: 1 };
  return {
    v: 1,
    roundId: state.roundId,
    mode: state.mode,
    uid: p.uid || '',
    guest: Boolean(p.guest),
    // Eligibility + period-cap consumption decided at finish, not
    // at record: verifying later must not retroactively board
    // results farmed while unverified, and discarding a low
    // result must not refund its counted-game slot. null =
    // legacy round/token without the snapshot (record falls back
    // to current registration / row-count cap).
    registered: p.registered === undefined ? null : Boolean(p.registered),
    periodCounted: opts.periodCounted && typeof opts.periodCounted === 'object'
      ? { daily: Boolean(opts.periodCounted.daily), weekly: Boolean(opts.periodCounted.weekly) }
      : null,
    score: totals.score,
    found: totals.found,
    // Daily completion XP (retention onDailyComplete: found x10,
    // +100 perfect) rides the token too; the stats marker makes
    // the credit single-use like every other recorded field.
    // Mint-time cap (xpCapFor): even a round state whose xpEarned
    // was inflated before this clamp existed cannot sign a token
    // above what mode+found can actually earn (Daily max 530).
    xpEarned: Math.min(
      xpCapFor(state.mode, totals.found,
        state.mode === 'daily' && totals.found >= state.question.items.length),
      Math.max(0, Math.round(Number(state.xpEarned) || 0))
        + (state.mode === 'daily'
          ? totals.found * 10 + (totals.found >= state.question.items.length ? 100 : 0)
          : 0)),
    total: state.question.items.length,
    questionId: state.questionId,
    dailyWindowId: state.dailyWindowId || '',
    playerCount: Object.keys(state.players).length,
    revealed: Boolean(revealed),
    surrendered: Boolean(opts.surrendered),
    finishedAt: Number(opts.finishedAt) || now,
    iat: now,
    exp: now + RESULT_TOKEN_TTL_MS,
    jti: `${state.roundId}:${playerKey}`,
  };
}


// --- Server-side result recording (v106) pure helpers ---
// The signed payload is the only score source; these decide what gets
// written and compute each node's next value. index.js does the RTDB
// REST read/conditional-write loop and the single-use consume lease.
const recNum = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };

export function baghdadDateKey(nowMs) { return baghdadDailyWindow(nowMs).date; }

export function baghdadWeekKey(nowMs) { return baghdadWeekKeyForDate(baghdadDateKey(nowMs)); }
export function baghdadWeekKeyForDate(dateKey) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dow = (date.getUTCDay() + 6) % 7; // Mon=0
  date.setUTCDate(date.getUTCDate() - dow + 3); // Thursday of this week
  const isoYear = date.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const janDow = (jan4.getUTCDay() + 6) % 7;
  jan4.setUTCDate(jan4.getUTCDate() - janDow + 3);
  const week = 1 + Math.round((date - jan4) / (7 * 86400000));
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

// v137: a Daily result boards/streaks on its WINDOW date, not the
// finish/record date — finishing or retrying after Baghdad midnight
// must not move it onto tomorrow's boards or streak day.
export function recordDayWeek(payload, now) {
  const win = String((payload && payload.dailyWindowId) || '');
  if (payload && payload.mode === 'daily' && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(win)) {
    const day = win.slice(0, 10);
    if (!Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return { day, week: baghdadWeekKeyForDate(day) };
  }
  const at = Number(payload && payload.finishedAt) || now;
  return { day: baghdadDateKey(at), week: baghdadWeekKey(at) };
}

// v137 server-side Daily streak, round9 chronological recompute.
// Forward semantics (js/retention.js local display mirrors these;
// the server value wins on sync): consecutive day +1; one missed
// day burns a freeze shield and still +1; a longer gap (or one
// missed day with no freeze held) resets to 1. Freeze earnings:
// every 7th streak day AND a perfect Daily are SEPARATE earns —
// a perfect 7th day grants two freezes (cap 3, applied as each
// day is processed, so an earn at the cap is wasted that day).
//
// Out-of-order recovery is chronological, not arrival-order: the
// credited dates in a bounded window are re-processed in date
// order on every credit, so a late day's burns/earns slot into
// the timeline where they belong — an older gap is funded before
// a newer one, an earn dated after a gap never funds it, a late
// day's own earn funds only gaps after it, a milestone reached
// by joining segments funds the next gap, and cap waste is
// decided by the chronological balance, not by which record
// arrived first. Bounded state in stats (rules validate all of
// it; publish the rules delta before/with this Worker or the
// stats write is denied and recording queues fail-closed):
//   dailyRecentDates     credited Daily dates in the window
//                        (last 31 days). A date already listed
//                        (or == lastDailyDate) is a no-op, so a
//                        replay never double-credits.
//   dailyPerfectDates    which credited dates were perfect
//                        (last 31 days); without the dates, a
//                        perfect earn could not be placed on
//                        the timeline.
//   dailyFreezeBurnDates missing dates a freeze bridged
//                        (max 16). Burns after the anchor are
//                        derived by the recompute on every
//                        credit — a stored post-anchor burn the
//                        recompute no longer derives (a late
//                        day filled the gap, or the freeze was
//                        reallocated to an older gap) is dropped,
//                        never unioned back in. Only burns at
//                        or before the anchor (finalized, no
//                        longer recomputable) are preserved.
//   dailyAnchor*         finalized state (streak/freezes/best/
//                        last played date) after processing
//                        every credited date <= dailyAnchorDate.
//                        The anchor sits 31 days behind the
//                        newest credited date: dates at or
//                        before it can no longer arrive (a late
//                        date >30 days behind lastDailyDate is
//                        a no-op), so folding them into the
//                        anchor is exact, and every admissible
//                        late date lands in the window and is
//                        recomputed exactly given the anchor.
// Legacy state (written before the anchor/perfect fields): the
// anchor is seeded at lastDailyDate with the stored end values,
// so forward dates and late dates after it recompute exactly.
// A late date at/before that seeded anchor cannot be recomputed
// from first principles — perfect dates and pre-window history
// were never stored — so it is inserted by solving for an
// entering state that reproduces the stored end values over the
// stored recent dates (unknown perfects treated as not perfect);
// if no entering state reproduces them (cap waste or unknown
// perfects inside the stored window), an allocation-ordered
// incremental adjustment runs instead: older gap first, funding
// pools dated by the known perfect/burn/milestone events after
// each gap, joined milestone counted. That legacy path is a
// bounded transition (it ends once the anchor folds past the
// seeded date, within 31 days of forward play) and its residual
// is precise: unknown legacy perfect dates are attributed to
// the entering balance (and the stored end values themselves
// may already reflect the old arrival-order allocation), ambiguous entering states resolve to
// the most natural one (history starting inside the window,
// initial freeze held), and cap waste from unknown earns cannot
// be reconstructed. No order-independence is claimed for that
// path; the window recompute is order-independent by
// construction for every date it covers.
export const DAILY_RECENT_MAX = 31;
export const DAILY_PERFECT_MAX = 31;
export const DAILY_BURN_MAX = 16;
const DAY_MS = 86400000;
function streakDateMs(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return NaN;
  const ms = Date.parse(`${v}T00:00:00Z`);
  // Round-trip rejects overflow dates (2026-02-31) Date.parse rolls.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v ? ms : NaN;
}
function streakDateKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
function addDaysKey(key, days) { return streakDateKey(streakDateMs(key) + days * DAY_MS); }
function cleanStreakDates(raw, max) {
  // RTDB hands lists back as arrays or numeric-keyed objects.
  let entries = [];
  if (Array.isArray(raw)) entries = raw;
  else if (raw && typeof raw === 'object') {
    entries = Object.keys(raw).filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b)).map((k) => raw[k]);
  }
  return [...new Set(entries.filter((v) => Number.isFinite(streakDateMs(v))))]
    .sort().slice(-max);
}
// Chronological processing of credited dates (sorted, unique)
// from an anchor state. This is the single definition of the
// streak timeline; forward play is the one-date case.
function processDailyPlayed(anchor, played, perfectSet) {
  let streak = Math.min(3650, anchor.streak);
  let best = Math.max(streak, Math.min(3650, anchor.best));
  let freezes = Math.max(0, Math.min(3, anchor.freezes));
  let prev = anchor.lastDate || '';
  const burns = [];
  for (const date of played) {
    if (!prev) streak = 1;
    else {
      const diff = Math.round((streakDateMs(date) - streakDateMs(prev)) / DAY_MS);
      if (diff <= 0) continue; // duplicate / at-or-before anchor last played
      if (diff === 1) streak += 1;
      else if (diff === 2 && freezes > 0) {
        freezes -= 1; streak += 1;
        burns.push(addDaysKey(prev, 1));
      } else streak = 1;
    }
    streak = Math.min(3650, streak);
    freezes = Math.min(3, freezes
      + (streak % 7 === 0 ? 1 : 0) + (perfectSet.has(date) ? 1 : 0));
    best = Math.max(best, streak);
    prev = date;
  }
  return { streak, best, freezes, lastDate: prev, burns };
}
function cleanDailyAnchor(st) {
  const date = Number.isFinite(streakDateMs(st.dailyAnchorDate)) ? st.dailyAnchorDate : '';
  if (!date) return null;
  const num = (v, max) => (v == null || !Number.isFinite(Number(v)) ? null
    : Math.max(0, Math.min(max, Math.floor(Number(v)))));
  const streak = num(st.dailyAnchorStreak, 3650);
  const freezes = num(st.dailyAnchorFreezes, 3);
  const best = num(st.dailyAnchorBestStreak, 3650);
  if (streak === null || freezes === null || best === null) return null;
  const lastDate = Number.isFinite(streakDateMs(st.dailyAnchorLastDate))
    && st.dailyAnchorLastDate <= date ? st.dailyAnchorLastDate : '';
  return { date, streak, freezes, best: Math.max(streak, best), lastDate };
}
// Legacy fill at/before a seeded anchor: insert `date` into the
// stored timeline ending at the anchor. See header for the
// solve-then-fallback contract and its residual.
function legacyDailyInsert(anchor, timeline, legacyBurns, legacyPerfect, date, perfect) {
  const aLast = anchor.lastDate || anchor.date;
  const played = [...new Set([...timeline, ...(aLast && aLast <= anchor.date ? [aLast] : [])])].sort();
  const perfectSet = new Set(legacyPerfect);
  const present = new Set([...played, ...legacyBurns]);
  // Played count in the present run ending at aLast (current chain
  // component as stored; burns are connectors, not played days).
  let componentPlayed = 0;
  for (let ms = streakDateMs(aLast); present.has(streakDateKey(ms)); ms -= DAY_MS) {
    if (played.includes(streakDateKey(ms))) componentPlayed += 1;
  }
  const streakCandidates = [...new Set([
    0,
    Math.max(0, anchor.streak - componentPlayed),
    Math.max(0, anchor.streak - played.length),
  ])];
  const first = played[0] || date;
  const lastCandidates = ['', addDaysKey(first, -1), addDaysKey(first, -2)];
  const freezeCandidates = [...new Set([1, anchor.freezes, 0, 2, 3])];
  // Stored burns are evidence too: prefer an entering state
  // whose derived burns match them (unknown perfects otherwise
  // let several entering balances reproduce the end values while
  // funding different gaps).
  const storedBurns = legacyBurns.filter((d) => d > first && d < aLast);
  const solutions = [];
  for (const streakIn of streakCandidates) {
    for (const lastIn of lastCandidates) {
      if (lastIn && (lastIn >= date || (played.length && lastIn >= first))) continue;
      if (!lastIn && streakIn > 0) continue; // a streak needs a last played date
      if (lastIn && streakIn === 0) continue; // impossible: played => streak >= 1 (phantom entering state)
      for (const freezesIn of freezeCandidates) {
        const entering = { streak: streakIn, best: anchor.best, freezes: freezesIn, lastDate: lastIn };
        const base = processDailyPlayed(entering, played, perfectSet);
        if (base.streak !== anchor.streak || base.freezes !== anchor.freezes
          || (aLast && base.lastDate !== aLast)) continue;
        solutions.push({ entering, burnsMatch:
          JSON.stringify(base.burns) === JSON.stringify(storedBurns) });
      }
    }
  }
  if (solutions.length) {
    const insertedPerfect = new Set(perfectSet);
    if (perfect) insertedPerfect.add(date);
    // Prefer a solution whose insert does not inflate best beyond
    // the stored anchor best (a wrong entering state can reproduce
    // the end values while inventing a longer historical run).
    const evaluated = solutions.map((sol) => ({
      sol,
      out: processDailyPlayed(sol.entering, [...played, date].sort(), insertedPerfect),
    }));
    const chosen = evaluated.find((e) => e.sol.burnsMatch && e.out.best <= anchor.best)
      || evaluated.find((e) => e.out.best <= anchor.best)
      || evaluated.find((e) => e.sol.burnsMatch)
      || evaluated[0];
    const out = chosen.out;
    return { streak: out.streak, best: out.best, freezes: out.freezes, burns: out.burns };
  }
  // Fallback: allocation-ordered incremental adjustment. Older
  // gap before forward gap; a gap's funding pool is the anchor
  // balance dated back past known events after the gap (perfect
  // and current-chain milestone earns after it do not fund it,
  // burns after it are added back); the late day's own perfect /
  // joined-milestone earn funds only the forward gap.
  const bridged = legacyBurns.includes(date);
  const burns0 = legacyBurns.filter((d) => d !== date);
  const presentSet = new Set([...played, ...burns0, aLast]);
  const playedSet = new Set([...played, aLast]);
  const dateMs = streakDateMs(date);
  const segmentDates = [];
  for (let ms = dateMs - DAY_MS; presentSet.has(streakDateKey(ms)); ms -= DAY_MS) {
    if (playedSet.has(streakDateKey(ms))) segmentDates.unshift(streakDateKey(ms));
  }
  const segment = segmentDates.length + 1;
  // Walk the present run before the segment to its true start
  // (burn connectors included) for the older-gap position.
  let runStartMs = dateMs;
  for (let ms = dateMs - DAY_MS; presentSet.has(streakDateKey(ms)); ms -= DAY_MS) runStartMs = ms;
  const olderGapMs = runStartMs - DAY_MS;
  const olderDates = [];
  if (presentSet.has(streakDateKey(olderGapMs - DAY_MS))) {
    for (let ms = olderGapMs - DAY_MS; presentSet.has(streakDateKey(ms)); ms -= DAY_MS) {
      if (playedSet.has(streakDateKey(ms))) olderDates.unshift(streakDateKey(ms));
    }
  }
  const forwardPlayed = played.filter((d) => d > date && d <= aLast);
  const missingBetween = [];
  for (let ms = dateMs + DAY_MS; ms < streakDateMs(aLast); ms += DAY_MS) {
    if (!presentSet.has(streakDateKey(ms))) missingBetween.push(streakDateKey(ms));
  }
  // Current-chain milestone earn dates as stored (chain = last
  // anchor.streak played dates of the run ending at aLast, or the
  // whole run with a pruned offset when the chain crosses it).
  const runPlayed = [];
  for (let ms = streakDateMs(aLast); presentSet.has(streakDateKey(ms)); ms -= DAY_MS) {
    if (playedSet.has(streakDateKey(ms))) runPlayed.unshift(streakDateKey(ms));
  }
  const chainOffset = Math.max(0, anchor.streak - runPlayed.length);
  const chainStartIdx = Math.max(0, runPlayed.length - anchor.streak);
  const milestoneDates = runPlayed.filter((d, i) => i >= chainStartIdx
    && (chainOffset + i - chainStartIdx + 1) % 7 === 0);
  const poolAt = (gapKey) => anchor.freezes
    - legacyPerfect.filter((d) => d > gapKey).length
    - milestoneDates.filter((d) => d > gapKey).length
    + legacyBurns.filter((d) => d > gapKey).length;
  let olderBurn = '';
  if (olderDates.length && poolAt(streakDateKey(olderGapMs)) > 0) {
    olderBurn = streakDateKey(olderGapMs);
  }
  const joinedOlder = olderBurn ? olderDates.length : 0;
  const streakAtDate = joinedOlder + segment;
  const milestoneAtDate = Math.max(0, Math.floor(streakAtDate / 7)
    - Math.floor(joinedOlder / 7) - Math.floor((segment - 1) / 7));
  let forwardBurn = '';
  let connects = missingBetween.length === 0;
  if (missingBetween.length === 1) {
    const funding = poolAt(missingBetween[0])
      - (olderBurn ? 1 : 0) + (perfect ? 1 : 0) + milestoneAtDate;
    if (funding > 0) { forwardBurn = missingBetween[0]; connects = true; }
  }
  let streak = anchor.streak;
  let best = anchor.best;
  let milestoneEarn = milestoneAtDate;
  if (connects) {
    const componentDates = [...(olderBurn ? olderDates : []),
      ...segmentDates, date, ...forwardPlayed];
    const chainDates = new Set(played.slice(-Math.max(0, anchor.streak)));
    const overlap = componentDates.filter((d) => d !== date && chainDates.has(d)).length;
    const joined = anchor.streak + componentDates.length - overlap;
    milestoneEarn = Math.max(milestoneAtDate,
      Math.floor(Math.min(3650, joined) / 7)
      - Math.floor(anchor.streak / 7)
      - Math.floor(joinedOlder / 7)
      - Math.floor((segment - 1) / 7));
    streak = joined;
    best = Math.max(best, joined);
  } else {
    // Component containing the late date after the older burn:
    // older segment + segment + contiguous present run after it.
    let forwardRun = 0;
    for (let ms = dateMs + DAY_MS; presentSet.has(streakDateKey(ms)); ms += DAY_MS) {
      if (playedSet.has(streakDateKey(ms))) forwardRun += 1;
    }
    const component = joinedOlder + segment + forwardRun;
    milestoneEarn = Math.max(milestoneAtDate,
      Math.floor(component / 7) - Math.floor(joinedOlder / 7)
      - Math.floor((segment - 1) / 7) - Math.floor(forwardRun / 7));
    best = Math.max(best, component);
  }
  const freezes = anchor.freezes + (bridged ? 1 : 0)
    - (olderBurn ? 1 : 0) - (forwardBurn ? 1 : 0)
    + milestoneEarn + (perfect ? 1 : 0);
  const burns = [...burns0, ...(olderBurn ? [olderBurn] : []),
    ...(forwardBurn ? [forwardBurn] : [])].sort();
  return { streak, best, freezes, burns };
}
export function nextDailyStreak(prev, dateKey, perfect = false, todayKey = '') {
  const st = prev && typeof prev === 'object' ? prev : {};
  let streak = Math.min(3650, recNum(st.dailyStreak));
  let best = Math.max(streak, Math.min(3650, recNum(st.dailyBestStreak)));
  let freezes = st.dailyFreezes == null ? 1 : Math.min(3, recNum(st.dailyFreezes));
  let recent = cleanStreakDates(st.dailyRecentDates, DAILY_RECENT_MAX);
  let perfectDates = cleanStreakDates(st.dailyPerfectDates, DAILY_PERFECT_MAX);
  let burns = cleanStreakDates(st.dailyFreezeBurnDates, DAILY_BURN_MAX);
  const dateMs = streakDateMs(dateKey);
  const date = Number.isFinite(dateMs) ? dateKey : '';
  let last = Number.isFinite(streakDateMs(st.lastDailyDate)) ? st.lastDailyDate : '';
  // Future-dated stored state (skewed/tampered legacy writes)
  // froze the streak for months: a future recent date became
  // `last`, every real Daily read as too-old, and future perfect
  // dates later granted unearned freezes. Drop stored dates
  // after today (the credited date itself is allowed: a Daily
  // window date can sit a day ahead under clock skew).
  const todayEff = Number.isFinite(streakDateMs(todayKey))
    ? (date && date > todayKey ? date : todayKey) : '';
  if (todayEff) {
    recent = recent.filter((d) => d <= todayEff);
    perfectDates = perfectDates.filter((d) => d <= todayEff);
    burns = burns.filter((d) => d <= todayEff);
    if (last > todayEff) last = recent.length ? recent[recent.length - 1] : '';
  }
  // Heal state written before lastDailyDate was always persisted
  // in dailyRecentDates, and trust a credited recent date newer
  // than lastDailyDate as the newest credited day.
  if (last && !recent.includes(last)) recent = [...recent, last].sort();
  if (recent.length && recent[recent.length - 1] > last) last = recent[recent.length - 1];
  burns = burns.filter((d) => !recent.includes(d)); // a played date is not a burn
  // Anchor: stored finalized state, else seeded at lastDailyDate
  // from the stored end values (legacy), else epoch (new player).
  let anchor = cleanDailyAnchor(st);
  if (anchor && todayEff && anchor.date > todayEff) anchor = null; // future anchor: reseed below
  anchor = anchor
    || (last ? { date: last, streak, best, freezes, lastDate: last } : null);
  const finish = (end, outAnchor, outRecent, outPerfect, outBurns, resultLast) => {
    const floor = resultLast ? addDaysKey(resultLast, -(DAILY_RECENT_MAX - 1)) : '';
    const prune = (list, max) => [...new Set(list)]
      .filter((d) => !floor || d >= floor).sort().slice(-max);
    const outStreak = Math.min(3650, Math.max(0, end.streak));
    return {
      dailyStreak: outStreak,
      dailyBestStreak: Math.max(outStreak, Math.min(3650, Math.max(0, end.best))),
      dailyFreezes: Math.max(0, Math.min(3, end.freezes)),
      lastDailyDate: resultLast,
      // Always persist a non-empty list, including a single entry
      // duplicating lastDailyDate: dropping it loses that date
      // once a late day is recorded against the list. Empty lists
      // are omitted (RTDB deletes the node).
      ...(prune(outRecent, DAILY_RECENT_MAX).length
        ? { dailyRecentDates: prune(outRecent, DAILY_RECENT_MAX) } : {}),
      ...(prune(outPerfect, DAILY_PERFECT_MAX).length
        ? { dailyPerfectDates: prune(outPerfect, DAILY_PERFECT_MAX) } : {}),
      ...(prune(outBurns, DAILY_BURN_MAX).length
        ? { dailyFreezeBurnDates: prune(outBurns, DAILY_BURN_MAX) } : {}),
      ...(outAnchor && outAnchor.date ? {
        dailyAnchorDate: outAnchor.date,
        dailyAnchorStreak: Math.min(3650, Math.max(0, outAnchor.streak)),
        dailyAnchorFreezes: Math.max(0, Math.min(3, outAnchor.freezes)),
        dailyAnchorBestStreak: Math.max(
          Math.min(3650, Math.max(0, outAnchor.streak)),
          Math.min(3650, Math.max(0, outAnchor.best))),
        ...(outAnchor.lastDate ? { dailyAnchorLastDate: outAnchor.lastDate } : {}),
      } : {}),
    };
  };
  const current = { streak, best, freezes };
  if (!date) return finish(current, anchor, recent, perfectDates, burns, last);
  if (date === last || recent.includes(date)) {
    return finish(current, anchor, recent, perfectDates, burns, last);
  }
  if (last && date < last
    && streakDateMs(last) - dateMs > (DAILY_RECENT_MAX - 1) * DAY_MS) {
    // Too old to credit: record retention is days, nothing
    // legitimate arrives this late, and the anchor has finalized
    // everything at or before last-31.
    return finish(current, anchor, recent, perfectDates, burns, last);
  }
  const newLast = last && last > date ? last : date;
  let legacyBurns = burns;
  if (anchor && date <= anchor.date) {
    // Legacy fill at/before the seeded anchor: adjust the anchor
    // point, then recompute the window after it exactly.
    const adjusted = legacyDailyInsert(anchor,
      recent.filter((d) => d <= anchor.date),
      burns.filter((d) => d <= anchor.date),
      perfectDates.filter((d) => d <= anchor.date),
      date, perfect);
    const anchorLast = [anchor.lastDate, date,
      ...recent.filter((d) => d <= anchor.date)].filter(Boolean).sort().pop() || '';
    anchor = {
      ...anchor, streak: adjusted.streak, best: adjusted.best,
      freezes: adjusted.freezes, lastDate: anchorLast,
    };
    // Only the adjusted at/before-anchor burns carry over. Stored
    // post-anchor burns are NOT re-added: the window recompute
    // below re-derives that segment, and the adjustment may have
    // reallocated the freeze that funded one of them.
    legacyBurns = adjusted.burns;
    streak = adjusted.streak; best = adjusted.best; freezes = adjusted.freezes;
  }
  if (!anchor) {
    // New player (or malformed state with no lastDailyDate):
    // epoch anchor; any stored recent/perfect/burn lists without
    // a lastDailyDate are inconsistent and dropped, not revived.
    anchor = { date: '', streak: 0, best, freezes, lastDate: '' };
    recent = []; perfectDates = []; legacyBurns = [];
  }
  const outRecent = [...recent, date].sort();
  const outPerfect = perfect && !perfectDates.includes(date)
    ? [...perfectDates, date].sort() : perfectDates;
  const perfectSet = new Set(outPerfect);
  let windowPlayed = outRecent.filter((d) => d > anchor.date);
  // Fold finalized dates into the anchor (31 days behind the
  // newest credited date), then recompute the remaining window
  // chronologically from it.
  const target = addDaysKey(newLast, -DAILY_RECENT_MAX);
  let foldedBurns = [];
  if (!anchor.date || target > anchor.date) {
    const folded = processDailyPlayed(anchor,
      windowPlayed.filter((d) => d <= target), perfectSet);
    foldedBurns = folded.burns; // segment being finalized: keep its burns
    anchor = {
      date: target, streak: folded.streak, best: folded.best,
      freezes: folded.freezes, lastDate: folded.lastDate,
    };
    windowPlayed = windowPlayed.filter((d) => d > target);
  }
  const end = processDailyPlayed(anchor, windowPlayed, perfectSet);
  // Output burns are derived, not accumulated: preserved burns
  // at/before the (possibly just-folded) anchor, plus the folded
  // segment's burns, plus exactly what the window recompute
  // derives after the anchor. A stored post-anchor burn the
  // recompute no longer derives is stale and dropped here, so a
  // replay of the resulting state is a fixed point.
  return finish(end, anchor, outRecent, outPerfect,
    [...legacyBurns.filter((d) => d <= anchor.date),
      ...foldedBurns, ...end.burns], newLast);
}

// Streak state as of a past credited Daily date, reconstructed
// from the stored timeline — for already-applied record recovery
// (index.js), where the stats write landed but its meta did not,
// and later Dailies have since advanced the stored streak. The
// challenge row for that window must board the streak the player
// had on that date, not today's.
//
// Exact when the date is after the anchor: replay the window
// dates up to it from the anchor (recent/perfect lists are the
// timeline; burns after the anchor are derived, not read). Exact
// when the date is the newest credited day (stored end values)
// or the anchor's last played day (anchor values). Legacy state
// with no usable anchor falls back to the played/burn run ending
// at the date, and only when that run's start is inside the
// stored lists (a run reaching the earliest stored date may
// extend beyond them, so its length is not claimed; burn-list
// cap pruning can still truncate such a legacy run); there the
// as-of best/freezes are not reconstructable, so the current
// best (monotonic — never below the as-of best) and current
// freezes ride along as least-wrong display values. Returns
// null when the date has been finalized/pruned beyond
// reconstruction (at/before the anchor and not recoverable
// above) — the caller must not substitute the current streak.
export function dailyStreakAsOf(prev, dateKey, todayKey = '') {
  const st = prev && typeof prev === 'object' ? prev : {};
  if (!Number.isFinite(streakDateMs(dateKey))) return null;
  const date = dateKey;
  const streak = Math.min(3650, recNum(st.dailyStreak));
  const best = Math.max(streak, Math.min(3650, recNum(st.dailyBestStreak)));
  const freezes = st.dailyFreezes == null ? 1 : Math.min(3, recNum(st.dailyFreezes));
  let recent = cleanStreakDates(st.dailyRecentDates, DAILY_RECENT_MAX);
  let perfectDates = cleanStreakDates(st.dailyPerfectDates, DAILY_PERFECT_MAX);
  let burns = cleanStreakDates(st.dailyFreezeBurnDates, DAILY_BURN_MAX);
  let last = Number.isFinite(streakDateMs(st.lastDailyDate)) ? st.lastDailyDate : '';
  if (Number.isFinite(streakDateMs(todayKey))) {
    const cap = date > todayKey ? date : todayKey;
    recent = recent.filter((d) => d <= cap);
    perfectDates = perfectDates.filter((d) => d <= cap);
    burns = burns.filter((d) => d <= cap);
    if (last > cap) last = recent.length ? recent[recent.length - 1] : '';
  }
  if (last && !recent.includes(last)) recent = [...recent, last].sort();
  if (recent.length && recent[recent.length - 1] > last) last = recent[recent.length - 1];
  burns = burns.filter((d) => !recent.includes(d));
  let anchor = cleanDailyAnchor(st);
  if (anchor && Number.isFinite(streakDateMs(todayKey)) && anchor.date > todayKey
      && anchor.date > date) anchor = null;
  if (anchor && date > anchor.date) {
    const out = processDailyPlayed(anchor,
      recent.filter((d) => d > anchor.date && d <= date),
      new Set(perfectDates));
    return {
      streak: out.streak, dailyBestStreak: out.best,
      dailyFreezes: out.freezes, lastDailyDate: out.lastDate || date,
    };
  }
  if (date === last) {
    return { streak, dailyBestStreak: best, dailyFreezes: freezes, lastDailyDate: date };
  }
  if (anchor && date === anchor.lastDate) {
    return {
      streak: anchor.streak, dailyBestStreak: anchor.best,
      dailyFreezes: anchor.freezes, lastDailyDate: date,
    };
  }
  // Legacy run reconstruction from the stored played/burn lists.
  const playedSet = new Set(recent);
  if (!playedSet.has(date)) return null;
  const present = new Set([...recent, ...burns]);
  let count = 0;
  let runStart = date;
  for (let ms = streakDateMs(date); present.has(streakDateKey(ms)); ms -= DAY_MS) {
    runStart = streakDateKey(ms);
    if (playedSet.has(runStart)) count += 1;
  }
  const earliestKnown = [recent[0], burns[0]].filter(Boolean).sort()[0] || '';
  if (!earliestKnown || runStart <= earliestKnown) return null;
  return {
    streak: count, dailyBestStreak: Math.max(count, best),
    dailyFreezes: freezes, lastDailyDate: date,
  };
}

// Meta for an already-applied stats node (the write landed, its
// step-ledger/meta did not, and this is the pending retry —
// possibly after later games/Dailies landed too). The exact
// prevFound/newFound split at apply time is unrecoverable once
// later games may have added to totalFound: fabricating
// prev = current - this game's found can re-cross an avatar
// unlock threshold the player already crossed (mis-fired popup).
// prev = new = current total cannot cross any threshold; the
// honest cost is a possibly missed popup for this one game.
// Daily streak is as of the payload window date (above); when
// even that is unrecoverable, the streak is OMITTED (round11: a
// placeholder streak 0 was adopted by the client as a real reset;
// the challenge board row still writes 0 server-side), with
// lastDailyDate set to the window date so the client's
// stale-snapshot guard does not adopt anything over a newer
// local streak. Non-daily records do not move the streak, so
// the current bundle is theirs.
export function alreadyAppliedStatsMeta(prev, { mode, day, today } = {}) {
  const st = prev && typeof prev === 'object' ? prev : {};
  const totalFound = recNum(st.totalFound);
  const streak = Math.min(3650, recNum(st.dailyStreak));
  const current = {
    streak,
    dailyBestStreak: Math.max(streak, Math.min(3650, recNum(st.dailyBestStreak))),
    dailyFreezes: st.dailyFreezes == null ? 1 : Math.min(3, recNum(st.dailyFreezes)),
    lastDailyDate: Number.isFinite(streakDateMs(st.lastDailyDate)) ? st.lastDailyDate : '',
    xp: Math.min(1000000, recNum(st.xp)),
  };
  if (mode !== 'daily') return { prevFound: totalFound, newFound: totalFound, ...current };
  const asOf = dailyStreakAsOf(st, day, today || '');
  if (asOf) return { prevFound: totalFound, newFound: totalFound, ...asOf, xp: current.xp };
  return {
    prevFound: totalFound, newFound: totalFound,
    // No streak key: unknown, not zero (see header).
    dailyBestStreak: current.dailyBestStreak,
    dailyFreezes: current.dailyFreezes,
    lastDailyDate: Number.isFinite(streakDateMs(day)) ? day : current.lastDailyDate,
    xp: current.xp,
  };
}

// Mirrors the client's old recordResult gating exactly, so switching to
// server recording changes who writes, not what counts:
// - surrendered-with-zero-found solo never records (round11: an
//   exhausted-attempts zero DOES record; `revealed` meant reveal
//   eligibility, so the old gate skipped exactly the played game
//   and would have recorded an early surrender)
// - stats for every signed-in uid (guests included)
// - boards (golden/daily/weekly) registered-only; challenge daily-only
// Farming cap (rounds12-20): period boards sum score over games,
// so unlimited solo/Golden grinding bought the daily/weekly top
// spot. Only the first N counted games per period add score
// (nextPeriodRow enforces it against the row's games count);
// stats/XP/challenge/golden-best are never capped.
export const PERIOD_COUNTED_GAMES_CAP = { daily: 40, weekly: 200 };
export function recordPlan(payload, registered) {
  const mode = String((payload && payload.mode) || '');
  if (!MODES.includes(mode)) return { skip: 'bad_mode', steps: [] };
  if (mode === 'solo' && recNum(payload.found) === 0
      && (payload.surrendered === true
        // Legacy tokens minted before the surrendered flag: keep
        // the old revealed-zero skip for them only.
        || (payload.surrendered == null && payload.revealed))) {
    return { skip: 'revealed_zero', steps: [] };
  }
  const cap = mode === 'speed' ? 600 : 130;
  const score = Math.min(cap, recNum(payload.score));
  const found = Math.min(mode === 'speed' ? 60 : 10, recNum(payload.found));
  // Server-tracked XP from the signed payload, clamped to what
  // this mode+found can actually earn (xpCapFor: Daily perfect
  // 530, solo perfect 330, Golden 90/found). A legacy token minted
  // under the old flat 1100 solo/Daily cap records at most the
  // real maximum for its found count.
  const total = Math.max(1, Math.min(10, recNum(payload.total) || 10));
  const xpEarned = Math.min(
    xpCapFor(mode, found, mode === 'daily' && found >= total),
    recNum(payload.xpEarned));
  const steps = ['stats'];
  // Board eligibility is the finish-time snapshot when the token
  // carries one: farming on unverified accounts then verifying
  // only the best must not retroactively board its results.
  // Legacy tokens (registered null/absent) fall back to the
  // record-time registration, as before.
  const boardEligible = payload.registered === true
    || (payload.registered == null && Boolean(registered));
  if (boardEligible) {
    // Round11: a zero-score game writes no golden/daily/weekly
    // board row (a 0 row only pollutes the boards / moves `at`);
    // stats, the Daily challenge row and the streak still record.
    if (score > 0) {
      if (mode === 'speed') steps.push('golden');
      steps.push('daily', 'weekly');
    }
    if (mode === 'daily' && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(payload.dailyWindowId || ''))) steps.push('challenge');
  }
  return { skip: '', steps, mode, score, found, xpEarned,
    periodCaps: { ...PERIOD_COUNTED_GAMES_CAP },
    periodCounted: payload.periodCounted && typeof payload.periodCounted === 'object'
      ? { daily: Boolean(payload.periodCounted.daily),
          weekly: Boolean(payload.periodCounted.weekly) }
      : null };
}

// Applied-jti marker: each recorded node carries the result jtis
// that recently applied to it, so a transform replayed after a lost
// response / lease expiry is a no-op instead of a double count. A
// last-only marker was not enough: record A (response lost), record
// B overwrites the marker, then a late A retry applied again. So
// appliedJtis keeps a bounded recent list (oldest evicted first);
// appliedJti still holds the newest entry for backward compatibility
// with nodes written by older code (and readers that only know the
// string), and a legacy string-only node is honoured on read and
// folded into the list on the next write. Round11 raised the cap
// 16 -> 64: a pending retry can sit 7 days while 16+ intervening
// games evict its marker, double-counting on the late retry. The
// RTDB rules list indices must be raised to 0..63 in the SAME
// publish; until they are, index.js fails closed
// (503 record_marker_denied, pending retry after the rules are
// published) rather than writing marker-less, which a lost
// response would turn into a double count on retry.
// Rounds12-20: cap 64 -> 256 so the marker list outlives the
// 7-day record-retry window even for heavy players (64 games in
// 7 days evicted a pending marker and double-counted). Markers
// are stored HASHED (markerForJti): board rows are public-read,
// and a raw jti exposes roundId+playerKey of every recent game.
// Legacy raw markers are recognised and converted on read/write.
// RTDB rules indices must cover 0..255 in the same publish.
// 512 (was 256): the daily counted cap alone is 40/day, so 256
// markers could be evicted inside the 7-day pending-retry window
// by a heavy player (280+ records), double-counting a delayed
// retry whose step-ledger write had failed. Rules indices must
// cover 0..511 in the same publish.
export const APPLIED_JTI_RECENT_MAX = 512;
export function markerForJti(jti) {
  const raw = String(jti || '');
  if (/^h:[0-9a-f]{32}$/.test(raw)) return raw;
  // cyrb128: synchronous 128-bit hash (core stays pure/no-async).
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57; let h3 = 0x9e3779b1; let h4 = 0x85ebca6b;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    h3 = Math.imul(h3 ^ ch, 2246822507); h4 = Math.imul(h4 ^ ch, 3266489909);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067) ^ Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 951274213) ^ Math.imul(h1 ^ (h3 >>> 17), 2716044179);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 597399067) ^ Math.imul(h2 ^ (h4 >>> 19), 2869860233);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 951274213) ^ Math.imul(h3 ^ (h1 >>> 18), 2716044179);
  const hex = (h) => (h >>> 0).toString(16).padStart(8, '0');
  return `h:${hex(h2)}${hex(h1)}${hex(h4)}${hex(h3)}`;
}
export function appliedJtiList(prev) {
  if (!prev || typeof prev !== 'object') return [];
  const raw = prev.appliedJtis;
  let entries = [];
  if (Array.isArray(raw)) entries = raw;
  else if (raw && typeof raw === 'object') {
    // RTDB may hand the list back as a numeric-keyed object.
    entries = Object.keys(raw).filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b)).map((k) => raw[k]);
  }
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const marker = typeof v === 'string' && v ? markerForJti(v.slice(0, 160)) : '';
    if (marker && !seen.has(marker)) { seen.add(marker); out.push(marker); }
  };
  entries.slice(-512).forEach(push); // bound work on a malformed node
  // Legacy last-only marker is the newest known entry: move it last.
  const legacy = typeof prev.appliedJti === 'string' && prev.appliedJti
    ? markerForJti(prev.appliedJti.slice(0, 160)) : '';
  if (legacy) {
    const i = out.indexOf(legacy);
    if (i !== -1) out.splice(i, 1);
    out.push(legacy);
  }
  return out.slice(-APPLIED_JTI_RECENT_MAX);
}
export function alreadyApplied(prev, jti) {
  if (!jti || !prev || typeof prev !== 'object') return false;
  return appliedJtiList(prev).includes(markerForJti(String(jti).slice(0, 160)));
}
export function withAppliedMarker(value, jti, prev) {
  if (!jti) return value; // no marker supplied (pure-helper shape; index.js never writes this)
  const marker = markerForJti(String(jti).slice(0, 160));
  const appliedJtis = [...appliedJtiList(prev).filter((m) => m !== marker), marker]
    .slice(-APPLIED_JTI_RECENT_MAX);
  return { ...value, appliedJti: marker, appliedJtis };
}

export function nextStats(prev, { mode, score, found, day, now, finishedAt = 0, perfect = false, jti = '', xpEarned = 0, xpClaimed = 0 }) {
  const st = prev && typeof prev === 'object' ? prev : {};
  // Fractional legacy values heal UPWARD: rules require each
  // monotonic field >= its stored value, so flooring 100.5 to
  // 100 denied every stats write forever (boards after the stats
  // step never landed). Ceil keeps the write inside the delta
  // caps (<= old + cap) and lands an integer.
  const heal = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.ceil(n)) : 0; };
  const days = {};
  const rawDays = st.days && typeof st.days === 'object' ? st.days : {};
  Object.keys(rawDays).sort().slice(-59).forEach((k) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
    const v = rawDays[k] && typeof rawDays[k] === 'object' ? rawDays[k] : {};
    days[k] = { games: heal(v.games), score: heal(v.score) };
  });
  // The target day may have been pruned above (future-dated/tampered
  // entries crowding it out): seed from its stored values, or its
  // score resets downward and rules monotonicity denies the write.
  if (!days[day] && rawDays[day] && typeof rawDays[day] === 'object') {
    days[day] = { games: heal(rawDays[day].games), score: heal(rawDays[day].score) };
    const keys = Object.keys(days).sort();
    while (keys.length > 60) { const k = keys.shift(); if (k !== day) delete days[k]; }
  }
  const d = days[day] || { games: 0, score: 0 };
  // games delta cap is +1: a fractional 5.5 heals to 6 by the
  // increment itself (floor+1); ceiling first would write 7.
  d.games = Math.max(d.games, recNum(rawDays[day] && rawDays[day].games) + 1);
  d.score = heal(d.score) + score; days[day] = d;
  // v137 streak lives in stats: Daily advances it (date = window
  // date via recordDayWeek), every other mode preserves it untouched.
  const streakFields = mode === 'daily'
    ? nextDailyStreak(st, day, perfect, baghdadDateKey(now))
    : nextDailyStreak(st, '', false, baghdadDateKey(now));
  const out = {
    games: recNum(st.games) + 1,
    totalScore: heal(st.totalScore) + score,
    totalFound: heal(st.totalFound) + found,
    // Late record never moves lastPlayed backwards (max with prev).
    days, lastPlayed: Math.max(recNum(st.lastPlayed), Number(finishedAt) || now),
    ...streakFields,
  };
  const best = Math.min(600, Math.max(recNum(st.bestGolden), mode === 'speed' ? score : 0));
  if (best > 0 || mode === 'speed') out.bestGolden = best;
  // XP sync (rounds12-20): stats.xp is the cross-device retention
  // total. It only ever grows: server-earned XP for this round
  // adds to the stored total, and the client's local total rides
  // the record call as a max-sync seed (pre-sync history earned
  // offline/on another device is not lost; max() also prevents
  // double-counting when the claim already includes this round).
  // XP is cosmetic (rank display only, no board), the write is
  // verifier-only, and the claim is bounded to the local cap.
  // Claim bound: a first sync may seed pre-sync history up to a
  // plausibility cap, but once stats.xp exists a claim can never
  // exceed stored + this round's server-earned XP — a direct
  // record call cannot mint instant max rank.
  // Mode+found cap again at the stats write (defense in depth:
  // recordPlan already capped it, but nextStats must never credit
  // more than the round could earn whoever calls it — a Daily
  // record's claim cap below is stored+earned, so an inflated
  // earned would also raise the client-claim ceiling).
  const earnedXp = Math.min(xpCapFor(mode, found, perfect), recNum(xpEarned));
  const claimCap = heal(st.xp) > 0 ? heal(st.xp) + earnedXp : 500; // first-sync seed cap (was 2000: still half the top rank)
  const xp = Math.min(1000000, Math.max(
    heal(st.xp) + earnedXp,
    Math.min(claimCap, recNum(xpClaimed)),
  ));
  if (xp > 0) out.xp = xp;
  // Challenge row boards the streak held ON that Daily date, not the
  // end-of-timeline streak: a late-recorded Monday Daily after
  // Tuesday landed used to board Monday with Tuesday's streak.
  let challengeStreak = out.dailyStreak;
  if (mode === 'daily') {
    const asOf = dailyStreakAsOf(out, day, baghdadDateKey(now));
    if (asOf) challengeStreak = asOf.streak;
    else {
      // dailyStreakAsOf cannot reconstruct a legacy run reaching the
      // earliest stored date; count the played run ending ON `day`
      // in the merged timeline instead of boarding the final streak.
      const played = new Set(out.dailyRecentDates || []);
      const present = new Set([...played, ...(out.dailyFreezeBurnDates || [])]);
      if (played.has(day) && Number.isFinite(streakDateMs(day))) {
        let count = 0;
        for (let ms = streakDateMs(day); present.has(streakDateKey(ms)); ms -= DAY_MS) {
          if (played.has(streakDateKey(ms))) count += 1;
        }
        if (count > 0) challengeStreak = count;
      }
    }
  }
  return { value: withAppliedMarker(out, jti, prev), prevFound: heal(st.totalFound), newFound: out.totalFound, streak: out.dailyStreak, challengeStreak, dailyBestStreak: out.dailyBestStreak, dailyFreezes: out.dailyFreezes, lastDailyDate: out.lastDailyDate, dailyRecentDates: out.dailyRecentDates, dailyPerfectDates: out.dailyPerfectDates, dailyFreezeBurnDates: out.dailyFreezeBurnDates, xp };
}

export function nextGoldenRow(prev, { name, score, now, jti = '' }) {
  // Heal fractional legacy score upward (rules: score >= old
  // unless old > 600; flooring 100.5 denied every rewrite).
  const prevScore = Math.min(600, Math.max(0, Math.ceil(Number(prev && prev.score) || 0)));
  // Late record: `at` never moves backwards (max with prev).
  if (!prev || score > prevScore) return withAppliedMarker({ name, score, at: Math.max(recNum(prev && prev.at), now) }, jti, prev);
  // v137: keep the best score/date but refresh the name to the current
  // claimed username — a stale (possibly impersonated) name must not
  // persist on the board just because the score was not beaten.
  return withAppliedMarker({ name, score: prevScore, at: recNum(prev.at) || now }, jti, prev);
}

export function nextPeriodRow(prev, { name, score, now, jti = '', cap = 0, countedOverride = null }) {
  // Legacy/malformed prev values above the period maximum are
  // PRESERVED, not clamped down: rules validate score/games as
  // monotonic non-decreasing, so a clamped-down write was denied
  // forever and bricked recording (including the Daily challenge
  // step behind it) until the period rolled over. The row simply
  // freezes (counted=false below) at its legacy values.
  // Fractional legacy values heal upward for the same reason.
  const heal = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.ceil(n)) : 0; };
  const prevGames = heal(prev && prev.games);
  const prevScore = heal(prev && prev.score);
  // Farming cap: past the counted-games cap the row freezes
  // (score/games/at unchanged, name still refreshes, marker
  // still stamps so a replay stays a no-op). When the finish-time
  // period counter already decided counted/not-counted, that
  // stamp wins over the row's recorded-games count (discarded
  // low results consumed their slots at finish).
  // A row already at cap never counts again, stamp or not: at the
  // v2.0 cutover (or after a period-DO reset) the row can hold a
  // full cap from the old record-time system while the fresh DO
  // grants another full set of slots, doubling the cap.
  const counted = countedOverride != null
    ? Boolean(countedOverride) && !(cap > 0 && prevGames >= cap)
    : !(cap > 0 && prevGames >= cap);
  const added = counted ? recNum(score) : 0;
  return withAppliedMarker({
    name,
    score: prevScore + added,
    games: prevGames + (counted ? 1 : 0),
    // `at` is when the current total was achieved (tie-break), so
    // only a game that raises the total moves it — a 0-point extra
    // game must not push the row behind later achievers. Mirrors
    // nextGoldenRow keeping `at` when the best is not beaten.
    // A future legacy `at` would violate the rules at<=now+300000
    // validate on every write; clamp it to now (rules set no
    // lower bound on at, so this decrease is accepted).
    at: Math.min(
      added > 0 ? Math.max(recNum(prev && prev.at), now) : (recNum(prev && prev.at) || now),
      Math.max(now, recNum(prev && prev.at) > now + 300000 ? now : recNum(prev && prev.at))),
  }, jti, prev);
}

const enc = new TextEncoder();
function b64url(bytes) {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signResult(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function verifyResult(token, secret, now = Date.now()) {
  const raw = String(token || '');
  if (!raw || raw.length > 4096 || !secret) return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  // Malformed base64url (bad chars, impossible length) is a null,
  // never a throw (round11: atob/subtle.verify threw on garbage
  // tokens and surfaced as a 500 instead of bad_token).
  const b64urlOk = (v) => /^[A-Za-z0-9_-]+$/.test(v) && v.length % 4 !== 1;
  if (!body || !sig || !b64urlOk(body) || !b64urlOk(sig)) return null;
  let ok;
  try {
    const key = await hmacKey(secret);
    ok = await crypto.subtle.verify('HMAC', key, b64urlDecode(sig), enc.encode(body));
  } catch { return null; }
  if (!ok) return null; // subtle.verify is constant-time
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))); } catch { return null; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.v !== 1) return null;
  if (typeof payload.jti !== 'string' || !payload.jti || payload.jti.length > 160) return null;
  if (!MODES.includes(payload.mode)) return null;
  if (!Number.isFinite(payload.exp) || !Number.isFinite(payload.iat)) return null;
  if (payload.iat > now + 60_000) return null; // future-issued
  if (payload.exp <= now || payload.exp - payload.iat <= 0
      || payload.exp - payload.iat > RESULT_TOKEN_TTL_MS + 60_000) return null;
  return payload;
}

// --- Phase 1.1 pure helpers (unit-tested, used by index.js) ---

// Server-side question selection. Deliberately has NO questionId input:
// a client-supplied questionId is ignored by construction.
export function selectStartQuestion(bank, { mode, lang, category, excludeIds, win, rand = Math.random }) {
  if (mode === 'daily') return pickDailyQuestion(bank.daily, win, lang);
  if (mode === 'speed') {
    // Golden seed excludes recently-seen questions (client sends
    // its seen list with every start); pickSpeedQuestion applies
    // the anti-targeting floor to the difficulty window itself.
    const pool0 = bank.questions.filter((q) => (q.lang || 'ar') === lang);
    return pickSpeedQuestion(pool0, [], 0, '', rand, excludeIds);
  }
  let pool = bank.questions.filter((q) => (q.lang || 'ar') === lang);
  if (mode === 'solo') {
    pool = pool.filter((q) => q.category === (category || 'gen'));
    // v135: honour up to 100 seen ids (was 20, so solo repeats returned
    // after half the category). Anti-targeting floor: at least a quarter
    // of the pool (min 5) must stay in play, so a harvester cannot force
    // one specific question.
    const excludeList = (Array.isArray(excludeIds) ? excludeIds : []).slice(-100).map(String).filter((id) => id && id.length <= 80); // v136, oldest -> newest
    const floor = Math.max(5, Math.ceil(pool.length / 4));
    const fresh = pool.filter((q) => !excludeList.includes(q.id));
    if (fresh.length >= floor) pool = fresh;
    else if (pool.length > floor) {
      // v139 recent fallback: below the floor, drop the OLDEST
      // exclusions first and keep excluding the most recent ones, so
      // a long seen list still prevents immediate repeats instead of
      // falling back to the whole pool (which repeated at once).
      for (let keep = excludeList.length; keep > 0; keep--) {
        const recent = new Set(excludeList.slice(-keep));
        const cand = pool.filter((q) => !recent.has(q.id));
        if (cand.length >= floor) { pool = cand; break; }
      }
    }
    // Pool at/below the floor stays whole: exclusion cannot force a target.
  }
  return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
}

// Daily claim decision: first start claims; repeat start resumes same round.
export function claimDecision(existing, roundId) {
  if (!existing) return { ok: true, roundId, resumed: false };
  return { ok: false, reason: 'already_claimed', roundId: existing.roundId, resumed: true, finished: Boolean(existing.finished) };
}

// Single-use result-token consumption against a Map-like store
// (DO storage in production, Map in tests). Returns true exactly once.
export function consumeJti(seen, jti, exp, now) {
  for (const [k, v] of seen) if (v <= now) seen.delete(k);
  if (!jti || seen.has(jti)) return false;
  seen.set(jti, exp);
  return true;
}

// Uniform round-access error: not-found and not-owner are indistinguishable.
export function roundNotFound() {
  return { error: 'round_not_found', http: 404 };
}

// Strict JSON body parse with size cap; throws {http} errors, no stack leak.
export function parseJsonBody(text) {
  if (typeof text !== 'string' || text.length > MAX_BODY_BYTES) {
    throw Object.assign(new Error('body_too_large'), { http: 413 });
  }
  let body;
  try { body = JSON.parse(text || '{}'); } catch {
    throw Object.assign(new Error('bad_json'), { http: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('bad_json'), { http: 400 });
  }
  return body;
}

// Solo/daily reveal-farming gate: surrendering early must not extract the
// bank. Items only when attempts exhausted, all found, or speed timer expired.
export function canReveal(state, playerKey, now) {
  const p = state.players[playerKey];
  if (!p) return false;
  // Golden: expiry only — state.finished is set by the first finish call,
  // so including it let a double-finish reveal answers before 60s.
  if (state.mode === 'speed') return now >= state.expiresAt;
  // Daily surrender reveals (owner decision v94): attempt is consumed
  // for the day, so the player sees answers and cannot replay.
  if (state.mode === 'daily') return true;
  return p.attempts <= 0 || p.found.length >= state.question.items.length;
}
