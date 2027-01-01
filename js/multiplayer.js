/* Sullam accounts: email/guest sign-in, profile, leaderboards (no online rooms). */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };
  // Write-time language for dynamic auth/profile text (no walker flash).
  const isEn = () => {
    // Session language is the truth (i18n state / <html lang> set
    // pre-paint), not localStorage: storage can be blocked, stale,
    // or changed by another tab mid-session.
    try {
      if (window.SullamI18n && window.SullamI18n.getLang) return window.SullamI18n.getLang() === 'en';
      if (document.documentElement.lang) return document.documentElement.lang === 'en';
      return localStorage.getItem('sullam_lang') === 'en';
    } catch (e) { return false; }
  };
  const L = (ar, en) => (isEn() ? en : ar);
  // Pluralisation mirror of app.js countPhrase (Arabic 1/2/3-10/11+,
  // English singular/plural); fractional counts keep the singular
  // Arabic unit (1.5 نقطة) and plural English unit.
  function countPhrase(n, arForms, enOne, enMany) {
    const num = Math.max(0, Number(n) || 0);
    const shown = Number.isInteger(num) ? String(num) : String(Number(num.toFixed(1)));
    if (isEn()) return num === 1 ? `1 ${enOne}` : `${shown} ${enMany}`;
    if (num === 1) return arForms[0];
    if (num === 2) return arForms[1];
    if (!Number.isInteger(num)) return `${shown} ${arForms[3]}`;
    const r = num % 100;
    if (num === 0 || (r >= 3 && r <= 10)) return `${shown} ${arForms[2]}`;
    if (r === 2 && num === 2) return `${shown} ${arForms[1]}`;
    return `${shown} ${arForms[3]}`;
  }
  const pointsPhrase = (n) => countPhrase(n,
    ['نقطة وحدة', 'نقطتين', 'نقاط', 'نقطة'], 'point', 'points');
  const answersPhrase = (n) => countPhrase(n,
    ['إجابة صحيحة وحدة', 'إجابتين صحيحتين', 'إجابات صحيحة', 'إجابة صحيحة'],
    'correct answer', 'correct answers');
  const roundsPhrase = (n) => countPhrase(n,
    ['جولة وحدة', 'جولتين', 'جولات', 'جولة'], 'round', 'rounds');
  const avatarPointsPhrase = (n) => countPhrase(n,
    ['نقطة أفاتار وحدة', 'نقطتين أفاتار', 'نقاط أفاتار', 'نقطة أفاتار'],
    'avatar point', 'avatar points');
  // Cross-tab mutex (v157): guest provisioning, profile rename,
  // pending-claim release and guest sign-out/deletion must not race
  // across tabs (shared auth + shared localStorage, separate JS
  // state). Web Locks where available; otherwise a localStorage
  // lease with heartbeat + confirm re-read (best-effort: the
  // read-check-write is not atomic, so a >confirm-window stall
  // between another tab's read and write can still overlap — Web
  // Locks is the strict path). NOT auto-reentrant: a flow spawned
  // while this tab holds the lock queues behind it like another
  // tab; only callers that explicitly await a nested step inside
  // the locked flow pass { inline: true }.
  let authLockDepth = 0;
  async function withCrossTabLock(name, fn, opts = {}) {
    if (opts.inline && authLockDepth > 0) return fn();
    const run = async () => {
      authLockDepth += 1;
      try { return await fn(); } finally { authLockDepth -= 1; }
    };
    if (typeof navigator !== 'undefined' && navigator.locks
        && navigator.locks.request) {
      let fnStarted = false;
      const waitTimer = opts.onWait
        ? setTimeout(() => { try { opts.onWait(); } catch (e) {} }, 1500)
        : null;
      try {
        return await navigator.locks.request(name, async () => {
          fnStarted = true;
          if (waitTimer) clearTimeout(waitTimer);
          return run();
        });
      } catch (e) {
        if (waitTimer) clearTimeout(waitTimer);
        if (fnStarted) throw e; // fn itself failed: never re-run it
        // Lock API refused before fn ran: fall through to the lease.
      }
    }
    const leaseKey = `sullam_lock:${name}`;
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const readLease = () => {
      try { return JSON.parse(localStorage.getItem(leaseKey) || 'null'); }
      catch (e) { return undefined; } // storage blocked: fail open below
    };
    if (readLease() === undefined) return run();
    let waitNotified = false;
    const waitStarted = Date.now();
    for (;;) {
      const lease = readLease();
      if (lease === undefined) return run();
      if (!lease || lease.owner === token || !(Number(lease.expires) > Date.now())) {
        try {
          localStorage.setItem(leaseKey,
            JSON.stringify({ owner: token, expires: Date.now() + 15000 }));
        } catch (e) { return run(); }
        // Confirm window: a tab that read "free" just before our
        // write overwrites us within it and our re-read sees theirs.
        await new Promise((r) => setTimeout(r, 150));
        const confirm = readLease();
        if (confirm && confirm.owner === token) break;
        if (confirm === undefined) return run();
      }
      if (opts.onWait && !waitNotified && Date.now() - waitStarted > 1500) {
        waitNotified = true;
        try { opts.onWait(); } catch (e) {}
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const heartbeat = setInterval(() => {
      try {
        const lease = readLease();
        if (lease && lease.owner === token) {
          localStorage.setItem(leaseKey,
            JSON.stringify({ owner: token, expires: Date.now() + 15000 }));
        }
      } catch (e) {}
    }, 5000);
    try { return await run(); } finally {
      clearInterval(heartbeat);
      try {
        const lease = readLease();
        if (lease && lease.owner === token) localStorage.removeItem(leaseKey);
      } catch (e) {}
    }
  }
  const withAuthLock = (fn, opts) => withCrossTabLock('sullam-auth-v1', fn, opts);
  // Strip zero-width / bidi-control / control chars so names cannot spoof
  // another player with invisible characters (e.g. "admin\u200B").
  const cleanName = (raw, max = 40) => {
    // Slice by UTF-16 units (RTDB .length), never splitting a surrogate pair.
    let out = String(raw || '').slice(0, 500).normalize('NFKC')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (out.length > max) { out = out.slice(0, max); if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1); }
    return out.trim();
  };
  // مشرف/دعم reserved alongside المشرف/الدعم (bare forms were claimable).
  // 'ayad' deliberately NOT reserved: owner left it available.
  const RESERVED_NAMES = new Set(['admin','administrator','sullam','ayadiino','ayadino','support','moderator','mod','owner','system','official','guest','player','staff','mushref','da3m','ادمن','مشرف','المشرف','دعم','الدعم','سلم','ضيف','لاعب','المدير','مدير','ادارة','رسمي','موثق','helpdesk','verified']);
  // v139: reserved as a SUBSTRING too (xadminx, sullamking) for words long
  // enough not to false-positive ('mod' stays exact-only: modern/mohammed).
  // ضيف stays exact-only even though it is short: مضيف (host) is a normal
  // name and must board — mirror of the client exception in
  // js/multiplayer.js isReservedNameKey. سلم likewise (مسلم). دعم is the
  // one short word that IS contains-reserved (دعمي/يدعم = support
  // impersonation), matching the rules-draft substring denylist.
  const RESERVED_CONTAINS = [...RESERVED_NAMES].filter((w) => (w.length >= 4 && w !== 'ضيف') || w === 'دعم');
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
  function isOffensiveName(raw) {
    // One normalization for the filter (round11): the same accent /
    // Arabic-variant / invisible folding canonicalNameKey applies,
    // so shït, گلب and s\u200bex cannot board while their keys read
    // shit/كلب/sex. Two leet readings: English (7->t) and Arabizi
    // (7->ح as h, 6->ط as t, 5->خ as kh): qa7ba and 6eez both hit.
    const base = String(raw || '').normalize('NFKC').normalize('NFD')
      .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .normalize('NFC').toLowerCase()
      .replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
      .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
      // Homoglyph union with usernameKey/worker (v157): ے=ي, ڪ=ك,
      // ھ/ہ=ه, ٲٳٵ=ا, U+06B5=ل must not bypass the filter.
      .replace(/[یے]/g, 'ي').replace(/[کڪ]/g, 'ك')
      .replace(/[ھہ]/g, 'ه').replace(/[ٲٳٵ]/g, 'ا')
      .replace(/\u06B5/g, 'ل')
      .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
      .replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ð/g, 'd')
      .replace(/þ/g, 'th').replace(/ł/g, 'l').replace(/ı/g, 'i')
      .replace(/ە/g, 'ه').replace(/ێ/g, 'ي').replace(/ڕ/g, 'ر')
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
  // END offensive username filter
  const avatarNeed = (src) => { const a = AVATARS.find(([x]) => x === src); return a ? a[1] : null; };
  const Config = window.SullamConfig || {};
  const gateInerted = [];
  let gateState = null; // null until first paint: no focus steal on load
  const setGate = (open) => {
    const g = $('login-gate');
    const transition = gateState !== null && gateState !== Boolean(open);
    const active = document.activeElement;
    const focusInsideGate = Boolean(g && active && g.contains(active));
    gateState = Boolean(open);
    if (g) g.style.display = open ? '' : 'none';
    document.body.classList.toggle('gate-open', !!open);
    // aria-modal gate: everything behind it is inert while open.
    gateInerted.forEach(([el, prev]) => { try { el.inert = prev; } catch (e) {} });
    gateInerted.length = 0;
    if (open && g) {
      [...document.body.children].forEach((el) => {
        if (el === g || el.tagName === 'SCRIPT' || el.tagName === 'STYLE'
            || el.id === 'toast' || el.classList.contains('sd-backdrop')) return;
        gateInerted.push([el, el.inert]);
        try { el.inert = true; } catch (e) {}
      });
    }
    // Focus landing on real transitions only (P1): closing while
    // focus sits on a now-hidden gate control, or opening while
    // focus sits in the now-inert game, otherwise drops keyboard/
    // screen-reader users to <body> with no announcement. Same-state
    // repaints and cross-tab echoes never move focus mid-typing.
    if (transition) {
      try {
        if (open && !focusInsideGate) {
          const t = $('gate-title'); if (t) t.focus({ preventScroll: true });
        } else if (!open && (focusInsideGate || !active || active === document.body)) {
          const h = $('home-title'); if (h) h.focus({ preventScroll: true });
        }
      } catch (e) {}
    }
  };
  if (!window.firebase || !Config.firebase) {
    const card = $('login-gate-card');
    if (card) { card.innerHTML = '<p class="text-center text-sm mb-3" style="text-align:center">تعذر الاتصال بخدمة تسجيل الدخول.</p>'; const rb = document.createElement('button'); rb.className = 'sketch-btn btn-blue w-full py-2.5 text-sm'; rb.textContent = 'إعادة المحاولة'; rb.addEventListener('click', () => location.reload()); card.appendChild(rb); }
    setGate(true);
    return;
  }
  setGate(true);

  firebase.initializeApp(Config.firebase);
  const auth = firebase.auth();
  // Verification email language follows site language (v131): Firebase
  // sends its localized template for auth.languageCode (ar/en).
  const applyAuthLanguage = () => { try { auth.languageCode = isEn() ? 'en' : 'ar'; } catch (e) {} };
  // Firebase template action URL is blocked (v134): after the default
  // Firebase verify/reset page, continue back to the game home.
  const authActionSettings = () => ({ url: location.origin + '/index.html', handleCodeInApp: false });
  const db = firebase.database();
  let user = null;
  let authKnown = false;
  let authWatchdogFired = false; // 8s with no auth event: offer reload (v111)
  let authBusy = false;
  let emailAuthMode = 'signin'; // explicit sign-in vs register mode (round11)
  let guestProvisioning = false; // anonymous session exists but claim+profile not done: gate stays up
  // Provisional intent persisted BEFORE anonymous sign-in so a
  // reload/other tab knows this anonymous session is mid-claim
  // (and sign-out can derive the claim key even with no displayName).
  const GUEST_INTENT_KEY = 'sullam_guest_provisioning';
  const saveGuestIntent = (intent) => { try { localStorage.setItem(GUEST_INTENT_KEY, JSON.stringify(intent)); } catch (e) {} };
  // Raw intent regardless of age: an EXPIRED (or future-stamped)
  // intent matching the live anonymous session must trigger
  // verification/repair or the sign-out escape — treating expiry
  // as "no intent" silently completed a guest whose players
  // fields may never have been written.
  const parseGuestIntent = () => {
    try {
      const intent = JSON.parse(localStorage.getItem(GUEST_INTENT_KEY) || 'null');
      if (intent && typeof intent.key === 'string' && intent.key
          && typeof intent.name === 'string' && intent.name
          && Number.isFinite(Number(intent.at))) return intent;
    } catch (e) {}
    return null;
  };
  const guestIntentExpired = (intent) => {
    if (!intent) return true;
    const age = Date.now() - Number(intent.at);
    return !(age >= 0 && age < 30 * 60 * 1000);
  };
  const loadGuestIntent = () => {
    const intent = parseGuestIntent();
    return intent && !guestIntentExpired(intent) ? intent : null;
  };
  // Only the flow that owns the intent may clear it (v157): another
  // tab's provisioning intent must survive this tab's completion/
  // rollback/deletion. uid must match when the intent carries one;
  // a uid-less intent (saved before anonymous sign-in returned)
  // clears only on an exact key match.
  const clearGuestIntent = (uid, key) => {
    try {
      if (uid || key) {
        const intent = parseGuestIntent(); // expired owned intents clear too
        if (!intent) return;
        if (intent.uid && uid && intent.uid !== uid) return;
        if (!intent.uid && (!key || intent.key !== key)) return;
        if (intent.uid && !uid && intent.key !== key) return;
      }
      localStorage.removeItem(GUEST_INTENT_KEY);
    } catch (e) {}
  };
  let guestProvisionVerified = ''; // `${uid}:${key}` once players fields verified
  const guestIntentMatches = (intent, u) => Boolean(intent && u && u.isAnonymous
    && (intent.uid === u.uid
      || (!intent.uid && (!u.displayName
        || usernameKey(u.displayName || '') === intent.key))));
  // A matching intent stays provisional until the players fields are
  // VERIFIED (v157): displayName alone used to drop the gate after a
  // reload between updateProfile and the players write, leaving
  // username/usernameKey unwritten forever.
  const isProvisionalGuest = (u) => {
    if (!u || !u.isAnonymous) return false;
    if (guestProvisioning || !u.displayName) return true;
    // Expired matching intent included: provisional until the
    // players fields verify (resume repairs or offers escape).
    const intent = parseGuestIntent();
    return guestIntentMatches(intent, u)
      && guestProvisionVerified !== `${u.uid}:${intent.key}`;
  };
  let pendingGuestRestoreName = ''; // rollback: restore guest step with this name after auth event
  let authGen = 0; // bumped per auth event; stale async continuations abort (v102)
  let bannedRef = null;
  let bannedUidRef = null; // bannedUids/<uid> tombstone watch (round11)
  function detachBannedWatchers() {
    if (bannedRef) { try { bannedRef.off(); } catch (e) {} bannedRef = null; }
    if (bannedUidRef) { try { bannedUidRef.off(); } catch (e) {} bannedUidRef = null; }
  }
  let avatarRenderGen = 0; // stale avatar loads must not paint over a newer writer (v117)
  let profileLoadGen = 0; // profile stats load: a newer avatar writer must not discard it (round8)
  // Avatar writers (unlock-Use vs profile save): generation is taken
  // at CLICK time and the DB writes are serialised through one queue,
  // so the last click wins even when the earlier writer's network
  // round-trip finishes last. A superseded writer skips/omits its
  // avatar write and never paints, toasts, or bumps avatarRenderGen.
  // Round9: a writer that definitively fails BEFORE its avatar write
  // (claim taken, stats verification, locked avatar) must not kill
  // an earlier valid writer it superseded — the earlier writer is
  // restored as latest: a still-pending writer proceeds on its own,
  // an already-skipped writer re-runs its avatar-only write. A write
  // whose outcome is unknown (timeout/network mid-write) is a
  // barrier instead: it may have landed, so nothing older revives
  // over it. avatarWriterGen is the currently-winning generation;
  // generations come from a monotonic sequence so restoring an
  // earlier writer can never collide with a later click.
  let avatarWriterGen = 0;
  let avatarWriterSeq = 0;
  let avatarWritersInFlight = 0;
  const avatarWriterRecords = new Map();
  let avatarWriteTail = Promise.resolve();
  function enqueueAvatarWriter(fn) {
    const task = avatarWriteTail.then(fn, fn);
    avatarWriteTail = task.catch(() => {});
    return task;
  }
  function beginAvatarWriter(uid0, src) {
    const rec = { gen: ++avatarWriterSeq, uid: uid0, src: src || '', state: 'pending', revive: null };
    avatarWriterGen = rec.gen;
    avatarWriterRecords.set(rec.gen, rec);
    avatarWritersInFlight += 1;
    return rec;
  }
  function pruneAvatarWritersBefore(gen) {
    for (const g of [...avatarWriterRecords.keys()]) if (g < gen) avatarWriterRecords.delete(g);
  }
  function markAvatarWriterWritten(rec) {
    if (!rec) return;
    rec.state = 'written';
    pruneAvatarWritersBefore(rec.gen); // older writers never revive over a landed write
  }
  function markAvatarWriterUnknown(rec) {
    if (!rec) return;
    rec.state = 'unknown';
    pruneAvatarWritersBefore(rec.gen); // may have landed: same barrier as written
  }
  function markAvatarWriterDropped(rec) {
    if (!rec || rec.state !== 'pending') return;
    rec.state = 'dropped';
    avatarWriterRecords.delete(rec.gen);
  }
  const isDefinitiveAvatarWriteFailure = (e) =>
    /permission|denied/i.test(String((e && (e.code || e.message)) || ''));
  // Avatar-only re-run for a superseded writer whose successor
  // failed: serialised through the same queue, paints/toasts only
  // if it is still the winning writer for the still-signed-in uid.
  function makeAvatarRevive(rec, src) {
    rec.src = src; // validated avatar actually written (profile save may correct a locked pick)
    return async () => {
      if (!user || user.uid !== rec.uid) { markAvatarWriterDropped(rec); return; }
      let wrote = false;
      try {
        wrote = await enqueueAvatarWriter(async () => {
          if (rec.gen !== avatarWriterGen || !user || user.uid !== rec.uid) return false;
          await withTimeout(db.ref(`players/${rec.uid}`).update({ avatar: src }), 10000, 'avatar write');
          return true;
        });
      } catch (e) {
        if (isDefinitiveAvatarWriteFailure(e)) {
          if (rec.gen === avatarWriterGen && user && user.uid === rec.uid) toast(L('تعذر حفظ الأفاتار', 'Could not save the avatar'));
          await failAvatarWriter(rec);
        } else {
          markAvatarWriterUnknown(rec);
          if (rec.gen === avatarWriterGen && user && user.uid === rec.uid) toast(L('تعذر حفظ الأفاتار', 'Could not save the avatar'));
        }
        return;
      }
      if (!wrote) {
        // Superseded again while queued (a newer click owns the
        // avatar now) or the account switched: stay revivable only
        // in the superseded case.
        if (user && user.uid === rec.uid) rec.state = 'skipped';
        else markAvatarWriterDropped(rec);
        return;
      }
      markAvatarWriterWritten(rec);
      // Round10: a newer click during the revive write owns
      // paint/toast/currentAvatar now — the revive DB write may
      // have landed (queue is serialised, so the newer writer's
      // write lands after it), but painting/toasting here would
      // flash the superseded avatar over the newer choice. If the
      // newer writer later definitively fails, failAvatarWriter
      // repaints this written barrier (see below), so the final
      // paint is still correct even though this toast is skipped.
      if (rec.gen !== avatarWriterGen) return;
      if (!user || user.uid !== rec.uid) return;
      avatarRenderGen += 1; // avatar part of any in-flight load is stale now
      currentAvatar = src;
      window.__sullamAvatar = src;
      paintAccountAvatar();
      toast(L('صار هذا أفاتارك', 'This is now your avatar'));
    };
  }
  // A definitively-failed writer restores the most recent earlier
  // writer it superseded (skipping over writers that themselves
  // failed/dropped, stopping at a written/unknown barrier). A
  // non-latest failure only marks itself failed — the winning
  // writer is untouched — and a skipped writer stays revivable.
  async function failAvatarWriter(rec) {
    if (!rec || rec.state === 'written' || rec.state === 'unknown') return;
    if (rec.state === 'skipped' && rec.gen !== avatarWriterGen) return;
    const wasLatest = rec.gen === avatarWriterGen;
    rec.state = 'failed';
    avatarWriterRecords.delete(rec.gen);
    if (!wasLatest) return;
    for (let g = rec.gen - 1; g >= 1; g--) {
      const cand = avatarWriterRecords.get(g);
      if (!cand) continue;
      if (cand.state === 'written' || cand.state === 'unknown') {
        avatarWriterGen = cand.gen;
        // Round10: a written barrier may never have painted (its
        // paint was gated because this failing writer had
        // superseded it mid-write, e.g. an avatar revive). Now
        // that the newer writer definitively failed, the written
        // avatar is the final DB state — repaint it so the UI
        // matches. An unknown barrier may not have landed, so it
        // is never painted on guesswork. No toast here: the
        // failing writer already toasted its own failure.
        if (cand.state === 'written' && cand.src && user && user.uid === cand.uid
            && currentAvatar !== cand.src) {
          avatarRenderGen += 1;
          currentAvatar = cand.src;
          window.__sullamAvatar = cand.src;
          paintAccountAvatar();
        }
        return;
      }
      if ((cand.state === 'pending' || cand.state === 'skipped') && cand.uid === rec.uid) {
        avatarWriterGen = cand.gen;
        if (cand.state === 'skipped' && cand.revive) {
          cand.state = 'pending';
          avatarWritersInFlight += 1;
          try { await cand.revive(); } catch (e) {} finally { avatarWritersInFlight -= 1; }
        } else if (cand.state === 'skipped') {
          await failAvatarWriter(cand); // no re-run closure: keep restoring older writers
        }
        return;
      }
    }
    avatarWriterGen = 0;
  }
  // Profile rename vs sign-out mutex (round8): sign-out waits for an
  // in-flight profile save to finish/roll back while still signed in
  // (so a claimed new name is never squatted by a mid-save sign-out,
  // and the release targets the final displayName); a save cannot
  // start while a sign-out flight for the same uid is running.
  let profileSaveFlight = null; // { uid, promise }

  // Registered = email login with a VERIFIED email (owner decision v92:
  // Daily requires verification). Guests and unverified email accounts
  // are blocked from Daily/leaderboards.
  // Legacy guest-PIN accounts carry a synthetic @sullam-guest.local
  // email that can never receive mail: they are guests for every
  // verification purpose (no Daily, no verify banner/resend).
  const isLegacyGuestEmail = (email) => String(email || '').trim().toLowerCase().endsWith('@sullam-guest.local');
  const isLegacyGuestPin = (u) => Boolean(u && isLegacyGuestEmail(u.email));
  // Legacy PIN sign-in case-normalisation: the synthetic address
  // was minted from the lowercased username key, so typing it (or
  // the domain) in any case must reach the same account. Only the
  // legacy address is folded — a real email is passed through as
  // typed, and the PIN/password itself is never case-folded.
  const normalizeLegacyGuestEmail = (email) => {
    const cleaned = String(email || '').trim();
    return isLegacyGuestEmail(cleaned) ? cleaned.toLowerCase() : cleaned;
  };
  // The password rule the UI states (register hint + weak-password
  // copy): 6+ chars with an uppercase letter, a lowercase letter
  // and a digit. Enforced client-side on register (and reset in
  // auth-action.js); sign-in never enforces it (legacy PINs and
  // older passwords must still work).
  const passwordMeetsStatedRule = (password) => {
    const p = String(password || '');
    return p.length >= 6 && /\p{Lu}/u.test(p) && /\p{Ll}/u.test(p) && /\p{Nd}/u.test(p);
  };
  const isGuestUser = (u) => Boolean(u && (u.isAnonymous || isLegacyGuestPin(u)));
  // app.js exposes whether a finished round's result is still
  // unrecorded (finish-pending). Guard the shape: it may be a
  // function returning a boolean/{pending}, a boolean, or absent.
  function finishPending() {
    try {
      const fp = window.__sullamFinishPending;
      const res = typeof fp === 'function' ? fp() : fp;
      return Boolean(res && typeof res === 'object' ? res.pending : res);
    } catch (e) { return false; }
  }
  const isRegisteredUser = (u) => Boolean(u && !u.isAnonymous && u.email && !isLegacyGuestPin(u) && u.emailVerified === true);
  const toast = (msg) => {
    if (window.SullamGame && window.SullamGame.toast) window.SullamGame.toast(msg);
  };

  const AVATAR_NAMES_EN = { 'الطفل': 'Baby', 'التلميذ': 'Student', 'الفكرة': 'Idea', 'المستكشف': 'Explorer', 'البطل': 'Champion', 'الفارس': 'Knight', 'الساحر': 'Wizard', 'الملك الذهبي': 'Golden King' };
  const avatarDisplayName = (name) => (isEn() ? (AVATAR_NAMES_EN[name] || name) : name);
  const AVATARS = [
    ['assets/avatars/hero-01-baby.webp', 0, 'الطفل'], ['assets/avatars/hero-02-student.webp', 3, 'التلميذ'],
    ['assets/avatars/hero-03-idea.webp', 5, 'الفكرة'], ['assets/avatars/hero-04-explorer.webp', 9, 'المستكشف'],
    ['assets/avatars/hero-05-champion.webp', 23, 'البطل'], ['assets/avatars/hero-06-knight.webp', 45, 'الفارس'],
    ['assets/avatars/hero-07-wizard.webp', 80, 'الساحر'], ['assets/avatars/hero-08-king.webp', 130, 'الملك الذهبي'],
  ];

  function showUnlockPopup(src, name) {
    if (window.SullamSound) window.SullamSound.unlock();
    let modal = $('modal-avatar-unlock');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modal-avatar-unlock';
      modal.className = 'hidden fixed inset-0 z-[110] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4';
      modal.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="unlock-avatar-title" aria-describedby="unlock-avatar-name" class="sketch-card p-5 w-full max-w-[320px] text-center">
        <p class="text-2xl mb-1" aria-hidden="true">🎉</p>
        <h3 id="unlock-avatar-title" class="font-black text-lg mb-2">${L('فتحت أفاتار جديد!', 'You unlocked a new avatar!')}</h3>
        <img id="unlock-avatar-img" class="w-28 h-28 object-cover rounded-2xl mx-auto mb-2 border-2 border-[var(--border)]" alt="" />
        <p id="unlock-avatar-name" class="font-bold mb-4"></p>
        <button id="btn-unlock-use" class="sketch-btn btn-blue w-full py-2.5 text-sm mb-2">${L('استخدمه هسه', 'Use it now')}</button>
        <button id="btn-unlock-later" class="sketch-btn btn-paper w-full py-2.5 text-sm">${L('بعدين', 'Later')}</button>
      </div>`;
      document.body.appendChild(modal);
      modal.querySelector('#btn-unlock-later').addEventListener('click', () => modal.classList.add('hidden'));
      modal.querySelector('#btn-unlock-use').addEventListener('click', async () => {
        const srcNow = modal.dataset.src;
        const uid0 = modal.dataset.uid || '';
        modal.classList.add('hidden');
        if (!user || user.uid !== uid0 || avatarNeed(srcNow) === null) return;
        const rec = beginAvatarWriter(uid0, srcNow); // last click wins vs a profile save
        rec.revive = makeAvatarRevive(rec, srcNow);
        const writerGen = rec.gen;
        const isLatest = () => writerGen === avatarWriterGen;
        let stage = 'validating';
        try {
          const stSnap = await withRetry(() => db.ref(`players/${uid0}/stats`).once('value'), 10000, 'profile stats');
          if (!user || user.uid !== uid0) { markAvatarWriterDropped(rec); return; }
          if (num((stSnap.val() || {}).totalFound) / 10 < avatarNeed(srcNow)) {
            if (isLatest()) toast(L('هذا الأفاتار بعد ما انفتح', 'This avatar is not unlocked yet'));
            await failAvatarWriter(rec); // locked: restore any earlier valid writer
            return;
          }
          // Serialised with the profile-save avatar write; if a newer
          // click superseded this one while queued, skip the DB write
          // entirely instead of overwriting the newer avatar. A
          // skipped writer stays revivable if the newer one fails.
          stage = 'writing';
          const wrote = await enqueueAvatarWriter(async () => {
            if (!isLatest() || !user || user.uid !== uid0) return false;
            await withTimeout(db.ref(`players/${uid0}`).update({ avatar: srcNow }), 10000, 'avatar write');
            return true;
          });
          if (!wrote) {
            if (user && user.uid === uid0) rec.state = 'skipped';
            else markAvatarWriterDropped(rec);
            return; // stale writer: no paint/toast/gen bump
          }
          markAvatarWriterWritten(rec);
          if (!isLatest()) return; // newer click during the write owns paint/toast
          if (!user || user.uid !== uid0) return; // switched during save: don't paint over the new account
          avatarRenderGen += 1; // avatar part of any in-flight load is stale now
          currentAvatar = srcNow;
          window.__sullamAvatar = srcNow;
          paintAccountAvatar();
          toast(L('صار هذا أفاتارك', 'This is now your avatar'));
        } catch (e) {
          if (stage === 'writing' && !isDefinitiveAvatarWriteFailure(e)) {
            // Mid-write timeout/network: the avatar may have landed,
            // so no earlier writer revives over it.
            markAvatarWriterUnknown(rec);
            if (isLatest() && user && user.uid === uid0) toast(L('تعذر حفظ الأفاتار', 'Could not save the avatar'));
          } else {
            if (isLatest() && user && user.uid === uid0) toast(L('تعذر حفظ الأفاتار', 'Could not save the avatar'));
            await failAvatarWriter(rec);
          }
        } finally { avatarWritersInFlight -= 1; }
      });
    }
    // Re-label per show: a modal first built in EN kept English
    // heading/buttons after switching back to Arabic (and vice versa).
    const uh = modal.querySelector('h3');
    if (uh) uh.textContent = L('فتحت أفاتار جديد!', 'You unlocked a new avatar!');
    const useBtn = modal.querySelector('#btn-unlock-use');
    if (useBtn) useBtn.textContent = L('استخدمه هسه', 'Use it now');
    const laterBtn = modal.querySelector('#btn-unlock-later');
    if (laterBtn) laterBtn.textContent = L('بعدين', 'Later');
    modal.dataset.src = src;
    modal.dataset.uid = user ? user.uid : '';
    modal.querySelector('#unlock-avatar-img').src = src;
    modal.querySelector('#unlock-avatar-name').textContent = avatarDisplayName(name);
    modal.querySelector('#unlock-avatar-name').setAttribute('dir', 'auto');
    modal.classList.remove('hidden');
  }

  const firstGrapheme = (v) => {
    const str = String(v || '؟');
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        for (const part of seg.segment(str)) return part.segment;
      }
    } catch (e) {}
    return [...str][0] || '؟';
  };
  let currentAvatar = ''; window.__sullamAvatar='';
  function paintAccountAvatar() {
    const lab = $('account-label');
    const img = $('account-avatar');
    if (!lab) return;
    if (currentAvatar && currentAvatar.startsWith('assets/') && img) {
      img.src = currentAvatar;
      img.classList.remove('hidden');
      lab.classList.add('hidden');
    } else if (currentAvatar) {
      lab.textContent = currentAvatar;
      lab.className = 'text-lg leading-none';
      lab.classList.remove('hidden');
      if (img) img.classList.add('hidden');
    } else if (user && safePhoto(user.photoURL) && img) {
      img.src = safePhoto(user.photoURL);
      img.classList.remove('hidden');
      lab.classList.add('hidden');
    } else {
      lab.textContent = user ? firstGrapheme(user.displayName || '؟') : '؟';
      lab.className = 'text-sm font-bold';
      lab.classList.remove('hidden');
      if (img) img.classList.add('hidden');
    }
    const circle = $('profile-avatar-circle');
    if (circle && currentAvatar) {
      if (currentAvatar.startsWith('assets/')) circle.innerHTML = `<img src="${esc(currentAvatar)}" class="w-full h-full object-cover rounded-full" alt="" />`;
      else circle.textContent = currentAvatar;
    }
  }

  // Must match CSP img-src ('self' https://*.googleusercontent.com).
  function safePhoto(v) { const u = String(v || ''); return (u.length <= 500 && /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\//i.test(u) && !/[\s"'<>]/.test(u)) ? u : ''; }
  const safeAvatar = (v) => AVATARS.some(([x]) => x === v) ? v : '';
  // A stored avatar can be locked (threshold raised, stats reset, or a
  // forged/legacy write): displaying it is wrong and resending it on
  // profile save can make the whole save fail. Fall back to the
  // highest avatar the player's points actually unlock. An unknown/
  // empty avatar stays empty — never invent one they did not pick.
  const highestUnlockedAvatar = (totalFound) => {
    const games = num(totalFound) / 10;
    let best = '';
    for (const [src, need] of AVATARS) if (games >= need) best = src;
    return best;
  };
  const validatedAvatar = (v, totalFound) => {
    const need = avatarNeed(v);
    if (need === null) return '';
    return num(totalFound) / 10 >= need ? v : highestUnlockedAvatar(totalFound);
  };
  // Shared guest/profile username validator (round11): one rule set
  // for the guest step and profile rename — 2+ key chars, a letter,
  // no spaces/punctuation, not numeric-only, not reserved/offensive.
  function validateUsername(name) {
    const key = usernameKey(name);
    const marksOk = /^\p{L}/u.test(name)
      && ![...String(name)].some((ch) => /\p{M}/u.test(ch)
        && !/[\u0300-\u036F\u064B-\u065F\u0670\u06D6-\u06ED]/.test(ch))
      && !/\p{M}{3,}/u.test(name);
    if (key.length < 2 || key.length > 18 || !/\p{L}/u.test(name)
        || /[^\p{L}\p{N}\p{M}]/u.test(name) || !marksOk) {
      return L('اكتب username صحيح — 2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات',
        'Enter a valid username — 2 to 18 letters/numbers, starting with an Arabic or English letter, no spaces or symbols');
    }
    if (isReservedNameKey(key)) return L('هذا الاسم محجوز — اختر اسم ثاني', 'That username is reserved — pick another one');
    if (isOffensiveName(name)) return L('هذا الاسم غير مقبول — اختر اسم ثاني', 'That username is not allowed — pick another one');
    return '';
  }
  // Disable every gate control while an auth attempt is in flight
  // (round11): parallel taps queued duplicate sign-ins/resets.
  let authBusyFocus = null;
  function setAuthBusyUI(busy) {
    const card = $('login-gate-card');
    if (card) {
      // Disabling the focused control drops focus to <body>;
      // remember it and restore when the busy state clears.
      if (busy && card.contains(document.activeElement)) {
        authBusyFocus = document.activeElement;
      }
      card.setAttribute('aria-busy', busy ? 'true' : 'false');
      card.querySelectorAll('button,input').forEach((el) => {
        if (el.id === 'btn-auth-reload') return;
        el.disabled = busy || !authKnown;
        el.style.opacity = el.disabled ? '0.55' : '';
      });
      if (!busy && authBusyFocus) {
        const el = authBusyFocus;
        authBusyFocus = null;
        if (el.isConnected && !el.disabled
            && (!document.activeElement || document.activeElement === document.body)) {
          try { el.focus({ preventScroll: true }); } catch (e) {}
        }
      }
    }
  }
  // Show the guest username step (optionally restoring a typed name
  // after a rolled-back provisional guest sign-in).
  function showGuestStep(name) {
    const card = $('login-gate-card');
    if (!card || !$('guest-name-step')) return;
    ['auth-email-form', 'btn-forgot-password', 'btn-guest-signin'].forEach((id) => {
      const el = $(id); if (el) el.classList.add('hidden');
    });
    $('guest-name-step').classList.remove('hidden');
    if (name) $('guest-name').value = name;
    setAuthBusyUI(authBusy);
    try { $('guest-name').focus(); } catch (e) {}
  }

  const cleanEmail = (v) => String(v || '')
    .replace(/[\u0000-\u0020\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/＠/g, '@').replace(/．/g, '.').trim();
  // Cooldown keys are HASHED before they touch localStorage: the
  // reset key embeds the player's email, which used to sit in
  // plaintext in a storage key indefinitely. cyrb53 x2 (sync, no
  // WebCrypto await inside the cross-tab claim) — this is
  // anti-plaintext hygiene, not a secrecy boundary. Legacy
  // plaintext keys are honoured once (migrated on claim) and
  // pruned when expired, so old emails do not linger either.
  const mailKeyHash = (key) => {
    const cyrb = (str, seed) => {
      let h1 = 0xdeadbeef ^ seed; let h2 = 0x41c6ce57 ^ seed;
      for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
    };
    return cyrb(String(key), 1) + cyrb(String(key), 2);
  };
  const mailStorageKey = (key) => `sullam_mail_cooldown:h:${mailKeyHash(key)}`;
  const mailLegacyKey = (key) => `sullam_mail_cooldown:${key}`;
  function pruneMailCooldowns() {
    try {
      const now = Date.now();
      const dead = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('sullam_mail_cooldown:')) continue;
        const at = Number(localStorage.getItem(k)) || 0;
        if (!at || at > now || now - at >= 60000) dead.push(k);
      }
      dead.forEach((k) => { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) {}
  }
  function mailCooldownLeft(key) {
    try {
      let at = Number(localStorage.getItem(mailStorageKey(key))) || 0;
      if (!at) at = Number(localStorage.getItem(mailLegacyKey(key))) || 0;
      if (at > Date.now()) { // future stamp would block for the whole skew
        try { localStorage.removeItem(mailStorageKey(key)); } catch (e) {}
        try { localStorage.removeItem(mailLegacyKey(key)); } catch (e) {}
        return 0;
      }
      return Math.max(0, 60000 - (Date.now() - at));
    } catch (e) { return 0; }
  }
  function markMailSent(key, at = Date.now()) {
    try {
      localStorage.setItem(mailStorageKey(key), String(at));
      localStorage.removeItem(mailLegacyKey(key)); // migrate off plaintext
    } catch (e) {}
    return at;
  }
  // Claim the cooldown BEFORE any refresh/send (v157), atomically
  // across tabs: two tabs (or a refresh racing a send) used to both
  // pass the check and both send. Returns the claim timestamp, or
  // null when a recent claim already covers this minute.
  async function claimMailCooldown(key) {
    return withCrossTabLock('sullam-mail-v1', () => {
      pruneMailCooldowns();
      if (mailCooldownLeft(key) > 0) return null;
      return markMailSent(key);
    });
  }
  // Clear ONLY our own claim, and only on a definitive non-send:
  // timeout/network/unknown outcomes keep the cooldown because the
  // mail may already be on its way.
  function clearMailCooldown(key, at) {
    try {
      if (Number(localStorage.getItem(mailStorageKey(key))) === at) {
        localStorage.removeItem(mailStorageKey(key));
      }
      if (Number(localStorage.getItem(mailLegacyKey(key))) === at) {
        localStorage.removeItem(mailLegacyKey(key));
      }
    } catch (e) {}
  }
  const isDefinitiveMailNonSend = (e) => {
    const code = String((e && e.code) || '');
    return /invalid-email|missing-email|invalid-recipient|user-disabled|operation-not-allowed/.test(code);
  };
  // Persistent inline auth error (role=alert): toast alone is
  // transient/politeness-queued and easy to miss. Kept until the
  // next attempt or input change; toast stays as a supplement.
  // fieldIds: mark ONLY the offending field(s) invalid (an email
  // format error must not announce the password as invalid too).
  // Default (unknown/server errors) marks both, as before.
  function showAuthError(msg, fieldIds) {
    const el = $('auth-error');
    if (el) {
      el.textContent = msg || '';
      el.classList.toggle('hidden', !msg);
    }
    const targets = fieldIds && fieldIds.length ? fieldIds : ['auth-email', 'auth-password'];
    ['auth-email', 'auth-password'].forEach((id) => {
      const input = $(id);
      if (input) {
        if (msg && targets.includes(id)) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      }
    });
  }
  const authFail = (msg, fieldIds) => {
    showAuthError(msg, fieldIds);
    toast(msg);
    // Land keyboard/SR users on the field to fix (validation only:
    // callers pass fieldIds; server errors pass none).
    if (fieldIds && fieldIds.length) {
      const f = $(fieldIds[0]);
      if (f) try { f.focus(); } catch (e) {}
    }
  };
  const authErrorField = (e) => {
    const code = String((e && e.code) || '');
    if (code.includes('invalid-email') || code.includes('missing-email')) return ['auth-email'];
    if (code.includes('weak-password')) return ['auth-password'];
    return undefined;
  };
  function renderAuthBar() {
    const bar = $('login-gate-card');
    if (!bar) return;
    bar.innerHTML = '';
    if (user) {
      const label = document.createElement('span');
      label.className = 'text-xs font-bold';
      // Canonical Arabic label (v157): the i18n walker translates
      // the prefix to EN and restores the Arabic original on toggle
      // back; an EN-created label had no Arabic original to restore.
      const who = (user.isAnonymous || isLegacyGuestPin(user)) ? (user.displayName || 'ضيف') : (user.displayName || user.email || 'لاعب');
      label.textContent = `مسجل دخول: ${who}`;
      const out = document.createElement('button');
      out.className = 'sketch-btn btn-paper px-3 py-1.5 text-xs';
      out.textContent = L('تسجيل خروج', 'Sign out');
      out.addEventListener('click', () => signOutClean());
      bar.append(label, out);
      return;
    }
    const card = document.createElement('div');
    card.className = 'sketch-card p-5 w-full max-w-xl mx-auto text-center';
    card.innerHTML = `
      <h2 class="font-hand text-2xl font-bold mb-1">تسجيل الدخول للعب</h2>
      <p class="text-xs text-[var(--ink-muted)] mb-4">اختر طريقة الدخول حتى تلعب.</p>
      ${!authKnown ? `<p id="auth-checking" role="status" aria-live="polite" class="text-xs font-bold mb-3">${L('جارٍ التحقق من تسجيل دخولك…', 'Checking your sign-in…')}</p>` : ''}
      <form id="auth-email-form" method="post" novalidate><div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
        <div class="text-start"><label class="text-xs font-bold block mb-1" for="auth-email">${L('البريد الإلكتروني', 'Email')}</label>
        <input id="auth-email" type="email" aria-describedby="auth-error" dir="ltr" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="email@example.com" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2" /></div>
        <div class="text-start"><label class="text-xs font-bold block mb-1" for="auth-password">${L('كلمة المرور', 'Password')}</label>
        <input id="auth-password" type="password" aria-describedby="auth-password-hint auth-error" dir="ltr" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="كلمة المرور" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2" /></div>
      </div>
      <p id="auth-password-hint" class="hidden text-[11px] text-[var(--ink-muted)] mb-2">${L('كلمة المرور: 6 خانات على الأقل، وبيها حرف كبير وصغير ورقم.', 'Password: at least 6 characters, with an uppercase letter, a lowercase letter and a number.')}</p>
      <p id="auth-error" role="alert" class="hidden text-xs font-bold text-[var(--accent)] mb-2"></p>
      <div class="flex gap-2 mb-2" role="group" aria-label="${L('طريقة الدخول بالإيميل', 'Email sign-in method')}">
        <button id="btn-email-signin" type="button" aria-pressed="true" class="sketch-btn btn-paper flex-1 py-2 text-xs">${L('عندي حساب', 'I have an account')}</button>
        <button id="btn-email-register" type="button" aria-pressed="false" class="sketch-btn btn-paper flex-1 py-2 text-xs">${L('حساب جديد', 'New account')}</button>
      </div>
      <button id="btn-email-submit" type="submit" class="sketch-btn btn-blue w-full py-2.5 text-sm mb-3">دخول بالإيميل</button>
      </form><button id="btn-forgot-password" class="text-xs font-bold underline mb-3">نسيت كلمة المرور؟</button>
      <button id="btn-guest-signin" class="sketch-btn btn-red w-full py-2.5 text-sm">الدخول كضيف</button>
      <div id="guest-name-step" class="hidden mt-3">
        <p class="text-xs text-[var(--ink-muted)] mb-2">${L('اختر username خاص بيك — ما يقدر شخص ثاني ياخذه. حساب الضيف يعيش بهذا المتصفح بس: ما يسترجع وما يشتغل على جهاز ثاني، ومسح بيانات المتصفح يضيّعه وممكن يبقى الاسم محجوز.', 'Pick your own username — nobody else can take it. A guest account lives in this browser only: it cannot be recovered or used on another device, and clearing browser data loses it while the name may stay reserved.')}</p>
        <input id="guest-name" type="text" aria-label="${L('اسم المستخدم', 'Username')}" aria-describedby="guest-name-hint" maxlength="18" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="${L('اكتب الـ username مالتك...', 'Type your username...')}" class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2.5 text-sm font-semibold focus:outline-none focus:ring-2 mb-1" />
        <p id="guest-name-hint" class="text-[11px] text-[var(--ink-muted)] mb-2">${L('2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات', '2 to 18 letters/numbers, starting with an Arabic or English letter, no spaces or symbols')}</p>
        <button id="btn-guest-confirm" class="sketch-btn btn-red w-full py-2.5 text-sm">ابدأ اللعب بهذا الـ username</button>
        <button id="btn-guest-back" class="text-xs font-bold underline mt-2">رجوع لطرق الدخول</button>
      </div>
      <p class="text-[11px] text-[var(--ink-muted)] mt-4"><a href="./privacy" class="underline font-bold inline-flex items-center min-h-[44px] px-2">الخصوصية والشروط</a></p>`;
    bar.appendChild(card);
    $('btn-guest-signin').addEventListener('click', () => showGuestStep(''));
    $('btn-guest-back').addEventListener('click', () => {
      $('guest-name-step').classList.add('hidden');
      ['auth-email-form', 'btn-forgot-password', 'btn-guest-signin'].forEach((id) => {
        const el = $(id); if (el) el.classList.remove('hidden');
      });
      try { $('btn-guest-signin').focus(); } catch (e) {} // focus not left on hidden control
    });
    ['auth-email', 'auth-password'].forEach((id) => {
      const input = $(id);
      if (input) input.addEventListener('input', () => showAuthError(''));
    });
    $('btn-guest-confirm').addEventListener('click', signInGuest);
    // Explicit mode (round11): the tabs only switch mode; the submit
    // button (and Enter) acts on the selected mode, and the password
    // autocomplete follows it (current- vs new-password).
    const setEmailMode = (mode) => {
      emailAuthMode = mode;
      const reg = mode === 'register';
      $('btn-email-signin').className = `sketch-btn ${reg ? 'btn-paper' : 'btn-blue'} flex-1 py-2 text-xs`;
      $('btn-email-register').className = `sketch-btn ${reg ? 'btn-blue' : 'btn-paper'} flex-1 py-2 text-xs`;
      $('btn-email-signin').setAttribute('aria-pressed', reg ? 'false' : 'true');
      $('btn-email-register').setAttribute('aria-pressed', reg ? 'true' : 'false');
      $('btn-email-submit').textContent = reg ? L('إنشاء حساب بالإيميل','Create account with email') : L('دخول بالإيميل','Sign in with email');
      $('auth-password').setAttribute('autocomplete', reg ? 'new-password' : 'current-password');
      const hint = $('auth-password-hint');
      if (hint) hint.classList.toggle('hidden', !reg);
      showAuthError('');
    };
    $('btn-email-signin').addEventListener('click', () => setEmailMode('signin'));
    $('btn-email-register').addEventListener('click', () => setEmailMode('register'));
    setEmailMode(emailAuthMode);
    $('auth-email-form').addEventListener('submit', (e) => { e.preventDefault(); emailAuth(emailAuthMode === 'register'); });
    $('guest-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') signInGuest(); });
    $('guest-name').addEventListener('input', (e) => e.target.removeAttribute('aria-invalid'));
    if (!authKnown) card.querySelectorAll('button,input').forEach((el) => { el.disabled = true; el.style.opacity = '0.55'; });
    if (!authKnown && authWatchdogFired) {
      // Auth never answered: gate would stay disabled forever with only
      // a toast. Give an enabled reload escape hatch (v111).
      const rb = document.createElement('button');
      rb.id = 'btn-auth-reload'; rb.type = 'button';
      rb.className = 'sketch-btn btn-paper w-full py-2.5 text-sm mt-3';
      rb.textContent = 'الاتصال بطيء — إعادة تحميل الصفحة';
      rb.addEventListener('click', () => location.reload());
      card.appendChild(rb);
    }
    $('btn-forgot-password').addEventListener('click', async () => {
      if (authBusy) { toast(L('جاري تسجيل الدخول… انتظر لحظة', 'Signing in… wait a moment')); return; }
      const email = normalizeLegacyGuestEmail(cleanEmail($('auth-email').value || ''));
      if ($('auth-email')) $('auth-email').value = email;
      if (!email) { authFail(L('اكتب إيميلك أول وبعدين اضغط نسيت كلمة المرور', 'Enter your email first, then tap Forgot password'), ['auth-email']); return; }
      if (isLegacyGuestEmail(email)) { toast(L('هذا عنوان حساب ضيف قديم وما يستقبل أي رسائل، فما يوصل رابط تغيير كلمة المرور. سجل دخولك بالـ username مالتك قبل @sullam-guest.local وبرمز PIN مثل ما سويته بالضبط (حروف الإيميل الكبيرة والصغيرة ما تفرق)؛ وإذا ناسي الرمز ما نقدر نسترجع الحساب — ادخل كضيف أو أنشئ حساب بإيميلك الحقيقي', 'That is a legacy guest address and cannot receive mail, so no reset link can reach it. Sign in with your username before @sullam-guest.local and your PIN exactly as you set it (email letter case does not matter); if you have forgotten the PIN the account cannot be recovered — play as guest or create an account with your real email')); return; }
      const cooldownKey = `reset:${email.toLowerCase()}`;
      // Claim before the send (v157), cross-tab atomic.
      const mailClaim = await claimMailCooldown(cooldownKey);
      if (!mailClaim) {
        toast(L('انرسل رابط قبل شوية — شيّك إيميلك والسبام، وانتظر دقيقة قبل ما تطلب واحد ثاني', 'A link was sent recently — check your inbox and spam, and wait a minute before requesting another'));
        return;
      }
      // Busy + timeout (v115): a stalled send used to leave the button
      // live with no feedback, so repeated taps queued reset emails and
      // a hung request never resolved. authBusy also blocks a parallel
      // sign-in/register while the reset is in flight.
      authBusy = true;
      const btn = $('btn-forgot-password');
      const orig = btn ? btn.textContent : '';
      if (btn) btn.textContent = 'جاري إرسال الرابط…';
      setAuthBusyUI(true);
      try {
        applyAuthLanguage();
        await withTimeout(auth.sendPasswordResetEmail(email, authActionSettings()), 10000, 'password reset');
        toast(L('إذا هذا الإيميل مسجل، انرسل رابط تغيير كلمة المرور إله — شيّك السبام هم', 'If this email is registered, a password reset link was sent to it — check spam too'));
      } catch (e) {
        const code = String((e && e.code) || '');
        if (code.includes('user-not-found')) {
          // Same copy + cooldown kept: no enumeration, no probing.
          toast(L('إذا هذا الإيميل مسجل، انرسل رابط تغيير كلمة المرور إله — شيّك السبام هم', 'If this email is registered, a password reset link was sent to it — check spam too'));
        } else if (code.includes('timeout') || code.includes('network')) {
          toast(L('ممكن الرابط انرسل أصلاً — شيّك إيميلك والسبام قبل ما تطلب واحد ثاني', 'The link may already have been sent — check your inbox and spam before requesting another'));
        } else {
          if (isDefinitiveMailNonSend(e)) clearMailCooldown(cooldownKey, mailClaim);
          authFail(authErrorText(e), authErrorField(e));
        }
      }
      finally {
        authBusy = false;
        const b2 = $('btn-forgot-password');
        if (b2 && b2 === btn) b2.textContent = orig;
        setAuthBusyUI(false);
      }
    });
  }

  function authErrorText(e) {
    const code = (e && e.code) || '';
    if (code.includes('unauthorized-domain') || code.includes('internal-error')
        || code.includes('api-key') || code.includes('app-not-authorized')
        || code.includes('invalid-api-key')) {
      // Infrastructure/config failure: generic player copy, raw
      // code to console only (never Firebase-console instructions).
      try { console.warn('[sullam] auth config error:', code); } catch (e) {}
      return L('تسجيل الدخول غير متاح حالياً — جرّب الدخول كضيف أو حاول بعد شوية',
        'Sign-in is unavailable right now — try guest mode or come back later');
    }
    if (code.includes('web-storage-unsupported') || code.includes('operation-not-supported')) return 'المتصفح يمنع نافذة الدخول — جرب مرة ثانية أو الدخول كضيف';
    if (code.includes('popup-closed') || code.includes('cancelled-popup')) return 'انغلقت نافذة الدخول قبل ما تكمل';
    if (code.includes('popup')) return 'انحظر نافذة الدخول — جرب الدخول كضيف أو بالإيميل';
    // Enumeration-safe (v157): user-not-found reads exactly like a
    // wrong password, so sign-in cannot probe registered emails.
    if (code.includes('user-not-found')) return L('الإيميل أو كلمة المرور غير صحيحة', 'Email or password is incorrect');
    if (code === 'rate_limited') return L('محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية', 'Too many attempts too quickly — wait a minute and try again');
    if (code === 'verifier_unavailable' || code === 'verifier_timeout' || code === 'verifier_network') return L('خدمة حجز الاسم غير متاحة هسه — حاول بعد شوية', 'The username service is unavailable right now — try again shortly');
    if (code === 'username_limit') return L('وصلت حد الأسماء المحجوزة لحسابك — حرّر اسماً قديماً أولاً', 'You have reached the reserved-name limit for your account — release an old name first');
    if (code === 'username_claim_busy') return L('حجز الاسم مشغول هسه — انتظر شوية وحاول مرة ثانية', 'Username reservation is busy right now — wait a moment and try again');
    if (code === 'username_reserved') return L('هذا الاسم محجوز أو غير مقبول — اختر اسم ثاني', 'That username is reserved or not allowed — pick another one');
    if (code === 'username_variant_unverifiable') return L('تعذر التأكد من توفر الاسم — حاول مرة ثانية', 'Could not verify the username is available — try again');
    if (code === 'account_changed') return L('تغيّر الحساب أثناء العملية — حاول مرة ثانية', 'The account changed during the operation — try again');
    if (code.includes('too-many-requests')) return 'محاولات كثيرة — انتظر دقائق وحاول مجدداً';
    if (code.includes('timeout')) return 'طال الاتصال — تحقق من النت وحاول مرة ثانية';
    if (code.includes('PERMISSION_DENIED') || code.includes('permission-denied')) return 'انرفض تسجيل الاسم — جرّب username ثاني';
    if (code.includes('network-request-failed')) return 'تعذر الاتصال — تحقق من النت وحاول مجدداً';
    if (code.includes('account-exists-with-different-credential')) return 'هذا الإيميل مسجل بطريقة دخول ثانية — جرب الدخول بالإيميل';
    if (code.includes('operation-not-allowed')) return 'طريقة الدخول هذه غير مفعلة حالياً';
    if (code.includes('wrong-password') || code.includes('invalid-credential')) return L('الإيميل أو كلمة المرور غير صحيحة', 'Email or password is incorrect');
    // Enumeration-safe: never confirm the email is registered.
    if (code.includes('email-already-in-use')) return L('تعذر المتابعة بهذا الإيميل وكلمة المرور — شيّكهم وحاول مرة ثانية، أو اضغط دخول بالإيميل / نسيت كلمة المرور', 'Could not continue with this email and password — check them and try again, or use Sign in / Forgot password');
    if (code.includes('weak-password')) return L('كلمة المرور ضعيفة — لازم 6 خانات على الأقل، وبيها حرف كبير وصغير ورقم', 'Password is too weak — use at least 6 characters with an uppercase letter, a lowercase letter and a number');
    if (code.includes('invalid-email')) return 'اكتب إيميل صحيح';
    if (code) { try { console.warn('[sullam] auth error:', code); } catch (e) {} }
    return L('تعذر تسجيل الدخول — حاول مرة ثانية', 'Could not sign in — try again');
  }

  function withTimeout(promise, ms, label) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(label), { code: 'auth/timeout' })), ms))]);
  }

  // Fresh verification check before Daily (v92): emailVerified is cached
  // on the user object and inside the ID token, so a player who just
  // clicked the verification link still looked unverified until sign-out.
  // reload() refreshes the local flag, getIdToken(true) mints a token
  // whose email_verified claim the worker will accept. Timeout-guarded
  // and best-effort: on a stalled network we fall back to the cached
  // state instead of hanging the Daily button.
  async function refreshRegistered() {
    const u = user;
    if (!u || u.isAnonymous || !u.email || isLegacyGuestPin(u)) return isRegisteredUser(u);
    const wasVerified = Boolean(u.emailVerified);
    let tokenOk = false;
    try {
      await withTimeout((async () => {
        await u.reload();
        try { await u.getIdToken(true); tokenOk = true; }
        catch (e) { await u.getIdToken(true); tokenOk = true; }
      })(), 10000, 'verify refresh');
    } catch (e) {}
    if (user !== u || !isRegisteredUser(u)) return false;
    if (!wasVerified && u.emailVerified && !tokenOk) return false;
    return true;
  }

  // v137 canonical username key — mirror of worker canonicalNameKey():
  // NFKC + Latin accent fold, strip tatweel/diacritics/invisibles,
  // Arabic folds, lowercase, strip non letter/digit; any letter from
  // a script other than Latin/Arabic rejects the name ('').
  // \u06D5 (ە, Kurdish) sits between the ranges below and must be
  // listed explicitly or Kurdish names are rejected outright.
  const NAME_KEY_CHARSET = /^[a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]+$/;
  function usernameKey(name) {
    let out = String(name || '').normalize('NFKC').normalize('NFD')
      .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .normalize('NFC')
      .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
      // Arabic-script homoglyphs: exact mirror of worker
      // canonicalNameKey (علی=علي, ڪ=ك, ھ/ہ=ه, ٲٳٵ=ا, ڵ=ل, ڕ=ر),
      // or the claim key and the board key diverge (v157).
      .replace(/[یے]/g, 'ي').replace(/[کڪ]/g, 'ك')
      .replace(/[ھہ]/g, 'ه').replace(/[ٲٳٵ]/g, 'ا')
      .replace(/\u06B5/g, 'ل').replace(/ڕ/g, 'ر')
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
      .toLowerCase()
      .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
      .replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ð/g, 'd')
      .replace(/þ/g, 'th').replace(/ł/g, 'l').replace(/ı/g, 'i');
    for (const ch of out) {
      if (/\p{L}/u.test(ch) && !NAME_KEY_CHARSET.test(ch)) return '';
    }
    return out.replace(/[^a-z0-9\u0621-\u063A\u0641-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06FA-\u06FC\u06FF]/g, '');
  }
  const leetDecode = (k) => k.replace(/0/g,'o').replace(/[1!|]/g,'i').replace(/3/g,'e').replace(/4/g,'a').replace(/5/g,'s').replace(/7/g,'t').replace(/8/g,'b');
  // Reserved even with leet substitutions and/or trailing digits:
  // admin, adm1n, 4dmin, admin123, ادمن٩٩ all count as reserved.
  const RESERVED_ALLOW = new Set(['systematic', 'ecosystem', 'guesthouse', 'ownership', 'مدعم']);
  function isReservedNameKey(key) {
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
    return variants.some((c) => RESERVED_NAMES.has(c))
      || variants.some((c) => RESERVED_CONTAINS.some((w) => c.includes(w))); // v139 contains
  }
  // Display name: only the chosen displayName/username. v137: NO
  // email-prefix fallback — an unclaimed prefix (admin@, ayad@) must
  // never pose as a player name; no displayName yet means لاعب until
  // the player claims a username in their profile.
  // Symbol-leet reading for reserved checks: usernameKey strips
  // symbols, so $upport/@dmin/adm!n keyed as upport/dmin/admn and
  // boarded as impersonations. Decode the symbols to the letters
  // they stand for BEFORE keying, then run the reserved check on
  // that reading too.
  const symbolLeetKey = (raw) => usernameKey(String(raw || '')
    .replace(/\$/g, 's').replace(/@/g, 'a').replace(/[!|]/g, 'i')
    .replace(/€/g, 'e'));
  const isReservedDisplayName = (raw, key) => isReservedNameKey(key)
    || isReservedNameKey(symbolLeetKey(raw));
  function safeDisplayName(u, max = 40) {
    if (!u) return 'لاعب';
    const raw = cleanName(u.displayName || ((u.isAnonymous || isLegacyGuestPin(u)) ? 'ضيف' : ''), max);
    const key = usernameKey(raw);
    if (!raw || key.length < 2 || isReservedDisplayName(raw, key) || isOffensiveName(raw)) return 'لاعب';
    return raw;
  }
  // Board read filter: old rows written before the reserved/offensive
  // rules (or by a client that bypassed them) must not display an
  // impersonating/offensive name. The score stays, the name falls
  // back to لاعب — same fallback safeDisplayName uses. Generic
  // لاعب/ضيف/player/guest rows are already-sanitised fallbacks and
  // pass through unchanged.
  const BOARD_GENERIC_NAMES = new Set(['لاعب', 'ضيف', 'player', 'guest']);
  function boardDisplayName(raw) {
    if (typeof raw !== 'string') return L('لاعب', 'Player');
    const name = cleanName(raw, 40);
    if (!name) return L('لاعب', 'Player');
    const key = usernameKey(name);
    if (!key) return L('لاعب', 'Player');
    if (BOARD_GENERIC_NAMES.has(key)) {
      return (key === 'ضيف' || key === 'guest') ? L('ضيف', 'Guest') : L('لاعب', 'Player');
    }
    if (isReservedDisplayName(name, key) || isOffensiveName(name)) return L('لاعب', 'Player');
    return name;
  }

  // Release a username claim only if this uid owns it.
  // NOTE: a transaction whose update fn returns undefined for the initial
  // null placeholder (no cached value) ABORTS before reaching the server,
  // which is why the old transaction-based release silently never deleted
  // the claim and the name stayed "taken" after guest sign-out. Read first,
  // then remove.
  async function releaseUsernameClaim(key, uid) {
    if (!key || !uid) return false;
    // Time-bounded (v120): rollback paths await this before signOut;
    // on a stalled network the bare once()/remove() hung forever,
    // authBusy never cleared and the guest session was never signed
    // out. A timeout leaves the claim for a later retry to release.
    return withTimeout((async () => {
      const ref = db.ref(`usernames/${key}`);
      const snap = await ref.once('value');
      if (snap.val() !== uid) return false;
      await ref.remove();
      return true;
    })(), 5000, 'username claim release');
  }

  // Legacy claim variants: every pre-fold homoglyph usernameKey now
  // folds (ی/ے, ک/ڪ, ھ/ہ, ٲ/ٳ/ٵ, U+06B5, ڕ), not only Persian ی/ک.
  // Combinations are bounded: full cross-product up to 64 keys,
  // beyond that all-single-substitutions + uniform variants (the
  // worker re-checks server-side on claim).
  const claimVariantKeys = (key) => {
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
  };
  // Claim a username for this uid via the worker endpoint ONLY
  // (v157): the worker re-checks reserved/offensive/legacy variants
  // server-side and writes the claim with admin rights, so a client
  // can no longer squat a name the filters would reject. No direct
  // RTDB transaction fallback — if the verifier is disabled or the
  // endpoint is missing, fail honestly instead of writing directly.
  // Release stays a direct owner-checked delete (below).
  async function claimUsername(key, uid) {
    // Legacy variant pre-check, FAIL-CLOSED (v157): a visually
    // identical name claimed under the old key must read as taken,
    // and an unverifiable variant (read keeps failing) aborts the
    // claim rather than swallowing the error into a claim. The
    // worker checks again server-side; this keeps the client from
    // even attempting a claim it cannot verify.
    for (const variant of claimVariantKeys(key)) {
      let verified = false;
      for (let attempt = 0; attempt < 3 && !verified; attempt++) {
        try {
          const snap = await withTimeout(db.ref(`usernames/${variant}`).once('value'), 4000, 'username variant check');
          if (snap.val() && snap.val() !== uid) return false; // taken under legacy key
          verified = true;
        } catch (e) {
          const code = String((e && (e.code || e.message)) || '');
          if (attempt < 2 && /timeout|network/i.test(code)) {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          } else {
            const err = new Error('username_variant_unverifiable');
            err.code = 'username_variant_unverifiable';
            throw err;
          }
        }
      }
    }
    const verifier = window.SullamVerifier;
    if (!verifier || !verifier.claimUsername
        || (verifier.enabled && !verifier.enabled())) {
      const err = new Error('verifier_unavailable');
      err.code = 'verifier_unavailable';
      throw err;
    }
    // The worker claims for the ID-token uid: never claim while a
    // different account (or none) is signed in.
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      const err = new Error('account_changed');
      err.code = 'account_changed';
      throw err;
    }
    let res;
    try {
      res = await verifier.claimUsername(key);
    } catch (e) {
      if (e && e.code === 'username_taken') return false;
      throw e; // incl. rate_limited: propagates, never retried blindly here
    }
    if (res && res.ok && res.claimed) return true;
    if (res && ((res.ok && (res.claimed === false || res.taken))
        || res.error === 'username_taken' || res.code === 'username_taken')) return false;
    const err = new Error((res && (res.error || res.code)) || 'verifier_unavailable');
    err.code = err.message;
    throw err;
  }
  // Release legacy Persian-char variants of a claim this uid owns
  // (guest sign-out: the folded key alone would miss the old claim).
  // ALL-OR-NOTHING result (v157): true only when every variant is
  // verified no longer owned by this uid (released, absent, or
  // someone else's); any failed release returns false instead of
  // one success masking another variant still squatted.
  async function releaseClaimVariants(key, uid) {
    let allClear = true;
    for (const variant of claimVariantKeys(key)) {
      try { await releaseUsernameClaim(variant, uid); }
      catch (e) { allClear = false; }
    }
    return allClear;
  }

  // One retry on timeout/network failure: mobile connections stall a
  // single request often enough that failing the whole sign-in on the
  // first stall reads as "the button is broken".
  async function withRetry(fn, ms, label) {
    // Offline (rounds12-20): one bounded attempt only — retrying a
    // 25s auth timeout twice locked the gate for ~50s with no
    // network at all. The 'online' return / manual retry recovers.
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    try { return await withTimeout(fn(), offline ? Math.min(ms, 8000) : ms, label); }
    catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      if (offline || (!code.includes('timeout') && !code.includes('network'))) throw e;
      return withTimeout(fn(), ms, label);
    }
  }

  // v146 guest-claim rollback: a single release attempt that stalls
  // (5s timeout) or reads before a timed-out claim has landed used to
  // sign out anyway, squatting the name under a lost anonymous uid
  // forever. Retry the owner-checked release (with backoff, while
  // still signed in as that guest) BEFORE sign-out. Generation
  // guards: a newer release/sign-out supersedes a stale retry loop
  // (which must then not sign out from under it), and an auth switch
  // away from the guest uid aborts — releasing as another account
  // would be denied and signing it out would kill that account. The
  // guest's own late onAuthStateChanged (authGen bump, same uid)
  // does not abort the release.
  let guestClaimReleaseGen = 0;
  async function releaseGuestClaimWithRetry(key, uid) {
    if (!key || !uid) return { released: false, superseded: false };
    const gen = ++guestClaimReleaseGen;
    let seenAuthGen = authGen;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (gen !== guestClaimReleaseGen) return { released: false, superseded: true };
      if (seenAuthGen !== authGen) seenAuthGen = authGen; // auth event landed; uid check below decides
      if (!auth.currentUser || auth.currentUser.uid !== uid) return { released: false, superseded: false };
      try {
        // v147: a newer release may have superseded this one while
        // the release was in flight — report that even on success,
        // so the caller does not sign out from under the new owner.
        if (await releaseUsernameClaim(key, uid)) return { released: true, superseded: gen !== guestClaimReleaseGen };
      } catch (e) {}
      // false/throw: claim may not have landed yet (timed-out claim
      // transaction) or the release stalled — retry before sign-out.
      if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
    return { released: false, superseded: gen !== guestClaimReleaseGen };
  }
  // Round10 pending username-claim releases: a claim that could not
  // be released (old name after a successful rename, new name after
  // a rolled-back/held rename) used to be squatted silently forever
  // once its single release attempt stalled. Persist the key per
  // uid and retry on next sign-in / next profile save / before
  // sign-out. A pending key is only released when it is NEITHER the
  // current displayName key NOR the players usernameKey: if it is
  // one of them the rename state is still (partly) on that name and
  // releasing would free a name still in use; if it is both, it is
  // simply the current name again and the entry is dropped.
  const isUnknownOutcomeError = (e) =>
    /timeout|network/i.test(String((e && (e.code || e.message)) || ''));
  const pendingClaimReleaseStorageKey = (uid) => `sullam_pending_claim_release:${uid}`;
  function loadPendingClaimReleases(uid) {
    try {
      const raw = JSON.parse(localStorage.getItem(pendingClaimReleaseStorageKey(uid)) || '[]');
      return Array.isArray(raw) ? [...new Set(raw.filter((k) => typeof k === 'string' && k))] : [];
    } catch (e) { return []; }
  }
  function savePendingClaimReleases(uid, keys) {
    try {
      if (keys.length) localStorage.setItem(pendingClaimReleaseStorageKey(uid), JSON.stringify(keys.slice(-10)));
      else localStorage.removeItem(pendingClaimReleaseStorageKey(uid));
    } catch (e) {}
  }
  function rememberPendingClaimRelease(uid, key) {
    if (!uid || !key) return;
    const keys = loadPendingClaimReleases(uid);
    if (!keys.includes(key)) savePendingClaimReleases(uid, [...keys, key]);
  }
  function forgetPendingClaimRelease(uid, key) {
    if (!uid || !key) return;
    savePendingClaimReleases(uid, loadPendingClaimReleases(uid).filter((k) => k !== key));
  }
  // Bounded release for the old claim after a successful rename:
  // a few capped attempts, then persist for the retry paths above
  // instead of blocking the rename success indefinitely or
  // silently squatting the old name. Returns true when the claim
  // is no longer held by this uid (released, or never ours).
  async function releaseClaimBounded(key, uid) {
    if (!key || !uid) return true;
    // Canonical + legacy variants (v157): a rename/sign-out that
    // freed only the folded key left the Persian-char variant
    // squatted under this uid. Each key that still fails after
    // bounded retries is persisted individually for the retry
    // paths; the result is all-or-nothing.
    const keys = [key, ...claimVariantKeys(key)];
    const failed = new Set(keys);
    for (let attempt = 0; attempt < 3 && failed.size; attempt++) {
      for (const k of [...failed]) {
        try {
          await withTimeout(releaseUsernameClaim(k, uid), 3500, 'username claim release');
          failed.delete(k);
          forgetPendingClaimRelease(uid, k);
        } catch (e) { /* retry below, then persist */ }
      }
      if (failed.size && attempt < 2) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
    failed.forEach((k) => rememberPendingClaimRelease(uid, k));
    return failed.size === 0;
  }
  let pendingReleaseFlight = null; // { uid, promise, lockState } single-flight per uid
  function retryPendingClaimReleases(uid, opts = {}) {
    if (!uid || !user || user.uid !== uid) return Promise.resolve(false);
    if (pendingReleaseFlight && pendingReleaseFlight.uid === uid) {
      // Deadlock guard: a flight QUEUED behind the auth lock this
      // caller already holds (inline) will only run after we
      // release it — returning its promise to the lock-holder
      // wedges both. Report not-done; the queued flight still
      // runs (and re-checks the account) once the lock frees.
      if (opts.inline && authLockDepth > 0
          && pendingReleaseFlight.lockState === 'queued') {
        return Promise.resolve(false);
      }
      return pendingReleaseFlight.promise;
    }
    if (!loadPendingClaimReleases(uid).length) return Promise.resolve(true);
    const flight = { uid, promise: null, lockState: 'queued' };
    pendingReleaseFlight = flight;
    // Cross-tab auth lock (v157): a release in one tab must not race
    // a rename/provisioning/sign-out in another. lockState lets a
    // lock-holding flow tell a queued flight (never await it: it is
    // waiting for our lock) from a running one.
    flight.promise = withAuthLock(async () => {
      flight.lockState = 'held';
      try {
        let playersKey;
        try {
          const snap = await withTimeout(db.ref(`players/${uid}/usernameKey`).once('value'), 5000, 'pending release recheck');
          playersKey = snap.val() || '';
        } catch (e) { return false; } // unverifiable: keep every entry for a later retry
        for (const key of loadPendingClaimReleases(uid).slice(0, 3)) { // bounded per run; rest retry next sign-in/save
          if (!user || user.uid !== uid) return false;
          // Re-read immediately before each release: another tab may
          // have renamed back to this key (forgetting the pending
          // entry) since the snapshot above — freeing it then would
          // open a live-name impersonation window.
          if (!loadPendingClaimReleases(uid).includes(key)) continue;
          try {
            const snap2 = await withTimeout(db.ref(`players/${uid}/usernameKey`).once('value'), 5000, 'pending release recheck');
            playersKey = snap2.val() || '';
          } catch (e) { return false; }
          // A profile save owns claim changes now; it awaits this
          // flight before claiming, so aborting here (after any
          // already-started release settles) cannot race its claim.
          if (profileSaveFlight && profileSaveFlight.uid === uid) return false;
          const displayKey = usernameKey(user.displayName || '');
          if (key === displayKey && key === playersKey) { forgetPendingClaimRelease(uid, key); continue; }
          if (key === displayKey || key === playersKey) continue; // still in use on one side: keep held
          try {
            await releaseUsernameClaim(key, uid); // false = not ours any more: also done
            // Legacy variants too (v157); forget only when all clear.
            if (await releaseClaimVariants(key, uid)) {
              forgetPendingClaimRelease(uid, key);
            } else {
              claimVariantKeys(key).forEach((v) => rememberPendingClaimRelease(uid, v));
            }
          } catch (e) { /* keep the entry; next sign-in/save/sign-out retries */ }
        }
        return loadPendingClaimReleases(uid).length === 0;
      } finally {
        flight.lockState = 'done';
        if (pendingReleaseFlight === flight) pendingReleaseFlight = null;
      }
    }, { inline: Boolean(opts.inline) });
    return flight.promise;
  }
  // v150 sign-out tracking: every auth.signOut() promise is counted
  // per uid until it SETTLES. A username re-claim after a failed
  // sign-out is only safe when no sign-out promise for that uid is
  // still pending — a pending one can land after the re-claim and
  // squat the name under a lost anonymous uid forever.
  const unsettledSignOuts = new Map();
  function trackedSignOut(uid) {
    let promise;
    try { promise = auth.signOut(); } catch (e) { promise = Promise.reject(e); }
    unsettledSignOuts.set(uid, (unsettledSignOuts.get(uid) || 0) + 1);
    const done = () => {
      const n = (unsettledSignOuts.get(uid) || 1) - 1;
      if (n <= 0) unsettledSignOuts.delete(uid); else unsettledSignOuts.set(uid, n);
    };
    promise.then(done, done);
    return promise;
  }
  // v150 banned sign-out retry: persists beyond 3 attempts with
  // capped backoff (5s,10s,20s,40s, then 60s) while the same uid
  // stays signed in; each attempt re-checks `banned` fresh before
  // forcing (see signOutCleanInner) and the chain stops on unban
  // (watcher) or account switch/sign-out (auth handler + checks).
  let bannedRetryTimer = null;
  let bannedRetryUid = '';
  let bannedRetryAttempt = 0;
  function cancelBannedRetry(uid) {
    if (uid && bannedRetryUid !== uid) return;
    if (bannedRetryTimer) clearTimeout(bannedRetryTimer);
    bannedRetryTimer = null;
    bannedRetryUid = '';
    bannedRetryAttempt = 0;
  }
  function scheduleBannedRetry(uid, attempt) {
    if (bannedRetryTimer && bannedRetryUid === uid) return; // one chain per uid
    if (bannedRetryTimer) clearTimeout(bannedRetryTimer);
    bannedRetryUid = uid;
    bannedRetryAttempt = attempt;
    const delay = Math.min(5000 * Math.pow(2, Math.max(0, attempt - 1)), 60000);
    bannedRetryTimer = setTimeout(() => {
      bannedRetryTimer = null;
      const nextAttempt = bannedRetryAttempt;
      if (!user || user.uid !== uid) { cancelBannedRetry(uid); return; }
      signOutClean({ force: true, _forceAttempt: nextAttempt }).catch(() => {});
    }, delay);
  }
  async function freshBanned(uid) {
    // Round11 tombstone: banned if EITHER players/<uid>/banned or
    // bannedUids/<uid> says so; false only when both read false;
    // one unreadable + other false is unknown (retry, don't force).
    const read = async (path) => {
      try {
        const snap = await withTimeout(db.ref(path).once('value'), 5000, 'banned recheck');
        return snap.val() === true;
      } catch (e) { return null; }
    };
    const [a, b] = await Promise.all([read(`players/${uid}/banned`), read(`bannedUids/${uid}`)]);
    if (a === true || b === true) return true;
    if (a === false && b === false) return false;
    return null;
  }
  async function rollbackGuestSession(key, uid) {
    const res = await releaseGuestClaimWithRetry(key, uid);
    if (res.released) clearGuestIntent(uid, key);
    if (res.superseded) return; // a newer release/sign-out owns this session now
    // v120: stalled signOut must not wedge authBusy; never sign out a
    // switched-to account (v117).
    if (auth.currentUser && auth.currentUser.uid === uid) {
      await withTimeout(trackedSignOut(uid), 5000, 'guest rollback sign-out').catch(() => {});
    }
  }

  // Players-field verification (v157): provisioning is complete
  // only when name/username/usernameKey/provider all read back as
  // written — a landed updateProfile alone is not completion.
  async function verifyGuestPlayers(uid, name, key) {
    try {
      const snap = await withTimeout(db.ref(`players/${uid}`).once('value'), 5000, 'guest profile verify');
      const v = snap.val() || {};
      return v.name === name && v.username === name
        && v.usernameKey === key && v.provider === 'guest';
    } catch (e) { return false; } // unverifiable reads as incomplete, never complete
  }
  async function writeAndVerifyGuestProfile(u, name, key, ms = 25000) {
    if (u.displayName !== name) {
      await withRetry(() => u.updateProfile({ displayName: name }), ms, 'profile');
    }
    const fields = { name, username: name, usernameKey: key, provider: 'guest' };
    await withRetry(() => db.ref(`players/${u.uid}`).update(fields), ms, 'profile write');
    if (await verifyGuestPlayers(u.uid, name, key)) return true;
    // One rewrite + re-verify: a partial/stale read must not strand
    // a provisioning that a second write can complete.
    await withRetry(() => db.ref(`players/${u.uid}`).update(fields), ms, 'profile write');
    return verifyGuestPlayers(u.uid, name, key);
  }
  // Resume/complete a provisional guest on load (v157): a reload or
  // another tab restoring the anonymous session with a matching
  // intent finishes claim+profile under the auth lock instead of
  // sitting behind the gate (or worse, dropping it unverified).
  let guestResumeFlight = null;
  let guestResumeBlocked = ''; // uid:key:at whose claim read as taken
  function resumeGuestProvisioning(u) {
    if (!u || guestProvisioning) return;
    // Expired intent included: expiry triggers verify/repair below
    // (or the sign-out escape), never silent completion.
    const intent = parseGuestIntent();
    if (!guestIntentMatches(intent, u)) return;
    if (guestResumeFlight && guestResumeFlight.uid === u.uid) return;
    if (guestResumeBlocked === `${u.uid}:${intent.key}:${intent.at}`) return;
    const flight = { uid: u.uid, promise: null };
    guestResumeFlight = flight;
    flight.promise = withAuthLock(async () => {
      // Re-check inside the lock: the provisioning tab may have
      // completed (intent cleared) or rolled back while we waited.
      const intentNow = parseGuestIntent();
      if (!user || user.uid !== flight.uid || !user.isAnonymous) return;
      if (!guestIntentMatches(intentNow, user)) {
        // Intent gone but session alive with a name: the other tab
        // completed — verify before dropping this tab's gate.
        if (user.displayName
            && await verifyGuestPlayers(user.uid, user.displayName,
              usernameKey(user.displayName))) {
          guestProvisionVerified = `${user.uid}:${usernameKey(user.displayName)}`;
          setGate(false);
          paintAccountAvatar();
        }
        return;
      }
      const { key, name } = intentNow;
      guestProvisioning = true;
      setGate(true);
      setAuthBusyUI(true);
      try {
        // A stale/tampered intent whose name/key disagree (or no
        // longer passes the username rules) cannot be repaired by
        // claiming: keep the gate up with the sign-out escape.
        if (usernameKey(name) !== key || validateUsername(name)) {
          toast(L('تعذر إكمال تجهيز حساب الضيف — سجل خروجك من البطاقة واختر username ثاني',
            'Guest setup could not be completed — sign out from the card and pick another username'));
          renderAuthBar();
          return;
        }
        // Already fully written (reload after the writes, before
        // the intent clear): complete without re-claiming. This
        // verify-first path is also what an expired intent gets:
        // verified fields complete it, anything else repairs via
        // claim+write below or leaves the escape card up.
        let verified = user.displayName === name
          && await verifyGuestPlayers(user.uid, name, key);
        if (!verified) {
          const claimed = await withRetry(() => claimUsername(key, user.uid), 15000, 'username claim');
          if (!user || user.uid !== flight.uid) return;
          if (!claimed) {
            guestResumeBlocked = `${flight.uid}:${key}:${intentNow.at}`;
            toast(L('هذا الـ username مأخوذ — سجل خروجك من البطاقة واختر واحد ثاني',
              'That username is taken — sign out from the card and pick another'));
            renderAuthBar(); // sign-out escape stays available
            return;
          }
          verified = await writeAndVerifyGuestProfile(user, name, key, 15000);
        }
        if (!user || user.uid !== flight.uid) return;
        if (!verified) {
          toast(L('تعذر إكمال تجهيز حساب الضيف — بنحاول مرة ثانية، أو سجل خروجك من البطاقة',
            'Guest setup could not be completed — we will retry, or sign out from the card'));
          renderAuthBar();
          return;
        }
        guestProvisionVerified = `${flight.uid}:${key}`;
        clearGuestIntent(flight.uid, key);
        setGate(false);
        paintAccountAvatar();
        if (window.SullamGame && window.SullamGame.setPlayerName) {
          window.SullamGame.setPlayerName(name);
        }
        toast(`أهلاً ${name}`);
      } catch (e) {
        if (user && user.uid === flight.uid) {
          toast(authErrorText(e));
          renderAuthBar(); // escape stays; focus/online retries resume
        }
      } finally {
        guestProvisioning = false;
        setAuthBusyUI(false);
      }
    }).catch(() => {}).finally(() => {
      if (guestResumeFlight === flight) guestResumeFlight = null;
    });
  }

  let guestProvisionQueued = false;
  function signInGuest() {
    if (guestProvisionQueued) {
      toast(L('جاري تسجيل الدخول… انتظر لحظة', 'Signing in… wait a moment'));
      return;
    }
    guestProvisionQueued = true;
    // Busy UI at QUEUE time, not only once the lock is held: a
    // guest sign-in queued behind another tab's auth operation
    // left the gate fully tappable (parallel taps, editable name)
    // with no sign anything was in flight.
    setAuthBusyUI(true);
    const guestBtn = $('btn-guest-confirm');
    if (guestBtn) guestBtn.textContent = 'جاري الدخول…';
    // Serialised across tabs (v157): two tabs provisioning guests
    // raced the shared intent/auth state.
    withAuthLock(() => signInGuestInner(), {
      onWait: () => toast(L('جاري تجهيز الدخول من تبويب ثاني… انتظر لحظة',
        'Sign-in is being set up in another tab… wait a moment')),
    }).catch(() => {}).finally(() => {
      guestProvisionQueued = false;
      // Inner finally already restored UI on the normal path;
      // this covers queued-then-rejected/early-return paths and
      // never un-busies a different auth operation still running.
      setAuthBusyUI(authBusy);
      const b = $('btn-guest-confirm');
      if (b && !authBusy) b.textContent = 'ابدأ اللعب بهذا الـ username';
    });
  }
  async function signInGuestInner() {
    if (authBusy) { toast(L('جاري تسجيل الدخول… انتظر لحظة', 'Signing in… wait a moment')); return; }
    if (!authKnown) { toast(L('جاري تجهيز تسجيل الدخول… حاول بعد ثواني', 'Preparing sign-in… try again in a few seconds')); return; }
    if (auth.currentUser) { toast(L('أنت مسجل دخول أصلاً', 'You are already signed in')); return; }
    // No silent truncation: validate the full typed name so >18
    // chars rejects instead of claiming a different username.
    const name = cleanName((($('guest-name') || {}).value || ''), 40);
    const key = usernameKey(name);
    const invalid = validateUsername(name);
    if (invalid) {
      toast(invalid);
      const gn = $('guest-name');
      if (gn) { gn.setAttribute('aria-invalid', 'true'); try { gn.focus(); } catch (e) {} }
      return;
    }
    authBusy = true;
    // Round11 provisional guest: from here until claim+profile both
    // succeed the gate stays VISIBLE and non-interactive — the
    // anonymous auth event must not drop the player into the game
    // nameless, and a rollback restores this step with the name kept.
    guestProvisioning = true;
    let guestIncomplete = false;
    saveGuestIntent({ key, name, uid: '', at: Date.now() });
    pendingGuestRestoreName = '';
    setAuthBusyUI(true);
    const confirmBtn = $('btn-guest-confirm');
    if (confirmBtn) confirmBtn.textContent = 'جاري الدخول…';
    const progress = (t) => { const b = $('btn-guest-confirm'); if (b) b.textContent = t; };
    try {
      // Anonymous auth first, then claim via the worker endpoint
      // (v157; no direct RTDB transaction fallback).
      progress('جاري الدخول… (١/٣)');
      const cred = await withRetry(() => auth.signInAnonymously(), 25000, 'guest sign-in');
      saveGuestIntent({ key, name, uid: cred.user.uid, at: Date.now() });
      progress('جاري حجز الاسم… (٢/٣)');
      let claimed;
      try {
        claimed = await withRetry(() => claimUsername(key, cred.user.uid), 25000, 'username claim');
      } catch (eClaim) {
        // Never leave a nameless anonymous session signed in behind the
        // gate — but only sign out OUR guest uid: if the account already
        // switched (other tab / auth event), a bare signOut() would kill
        // that different account (v117). A timed-out claim may still have
        // landed server-side; release it first while still signed in
        // (release is owner-checked, so a taken name is untouched).
        pendingGuestRestoreName = name;
        await rollbackGuestSession(key, cred.user.uid); // v146 release-with-retry before sign-out
        throw eClaim;
      }
      if (!claimed) {
        pendingGuestRestoreName = name;
        if (auth.currentUser && auth.currentUser.uid === cred.user.uid) await withTimeout(trackedSignOut(cred.user.uid), 5000, 'guest rollback sign-out').catch(() => {}); // v120: stalled signOut must not wedge authBusy
        // Intent clears only once this session is really gone; a
        // stalled sign-out still needs it for the escape card.
        if (!auth.currentUser || auth.currentUser.uid !== cred.user.uid) {
          clearGuestIntent(cred.user.uid, key);
        }
        toast(L('هذا الـ username مأخوذ — اختر واحد ثاني', 'That username is taken — pick another'));
        return;
      }
      progress('جاري تجهيز حسابك… (٣/٣)');
      let verified;
      try {
        verified = await writeAndVerifyGuestProfile(cred.user, name, key);
      } catch (e2) {
        // Roll the claim back so a failed profile write cannot squat
        // the name (v146: release retried before sign-out).
        pendingGuestRestoreName = name;
        await rollbackGuestSession(key, cred.user.uid);
        throw e2;
      }
      if (!verified) {
        // Writes landed (or may have) but players fields could not
        // be verified: stay provisional with the intent intact so
        // resume-on-load/focus completes it — never drop the gate
        // unverified and never roll back a possibly-live profile.
        guestIncomplete = true;
        pendingGuestRestoreName = '';
        toast(L('تعذر تأكيد تجهيز حساب الضيف — بنحاول مرة ثانية، أو سجل خروجك من البطاقة',
          'Guest setup could not be verified — we will retry, or sign out from the card'));
        return;
      }
      guestProvisioning = false;
      guestProvisionVerified = `${cred.user.uid}:${key}`;
      clearGuestIntent(cred.user.uid, key);
      pendingGuestRestoreName = '';
      setGate(false); // claim+profile verified: only now drop the gate
      toast(`أهلاً ${name}`);
    } catch (e) {
      if (!pendingGuestRestoreName) pendingGuestRestoreName = name;
      toast(authErrorText(e));
    } finally {
      guestProvisioning = false;
      authBusy = false;
      const b = $('btn-guest-confirm');
      if (b) b.textContent = 'ابدأ اللعب بهذا الـ username';
      setAuthBusyUI(false);
      if (guestIncomplete && user && user.isAnonymous) {
        setGate(true);
        renderAuthBar(); // signed-in card: sign-out escape + resume retry
      }
      // Rollback restore: if the auth event already re-rendered the
      // gate, reopen the guest step now; if it has not landed yet,
      // the auth handler consumes pendingGuestRestoreName instead.
      else if (pendingGuestRestoreName && !auth.currentUser && $('guest-name-step')) {
        showGuestStep(pendingGuestRestoreName);
        pendingGuestRestoreName = '';
      } else if (pendingGuestRestoreName && user && user.isAnonymous) {
        // Rollback sign-out stalled (rounds12-20): the provisional
        // guest is still signed in behind the gate and the guest
        // form only said "already signed in" — a lock with no
        // escape. Render the signed-in card (sign-out button);
        // pendingGuestRestoreName survives, so signing out
        // restores the guest step with the typed name.
        renderAuthBar();
        toast(L('تعذر إكمال الدخول كضيف — سجل خروجك من البطاقة وحاول مرة ثانية',
          'Guest sign-in could not finish — sign out from the card and try again'));
      }
    }
  }

  let emailAuthQueued = false;
  function emailAuth(register) {
    if (emailAuthQueued) { toast(L('جاري تسجيل الدخول… انتظر لحظة', 'Signing in… wait a moment')); return; }
    emailAuthQueued = true;
    const onWait = () => toast(L('جاري إنهاء عملية حساب من تبويب ثاني… انتظر لحظة',
      'Finishing an account operation in another tab… wait a moment'));
    (async () => {
      // Cross-tab auth lock: email sign-in/register must not race a
      // guest provisioning / rename / sign-out in another tab. The
      // register continuation confirm is shown BETWEEN lock phases
      // (never while holding the lock, so another tab — or a banned
      // forced sign-out — is not queued behind an open dialog);
      // phase 2 revalidates the account state inside the lock.
      const phase = await withAuthLock(() => emailAuthInner(register, null), { onWait });
      if (!phase || !phase.needExistingConfirm) return;
      let ok = true;
      try {
        if (window.SullamDialog) {
        // Generic continuation (enumeration-safe): the same dialog
        // for email-already-in-use and for a create timeout, with
        // copy that reveals neither — only that continuing will
        // try the entered email+password as a sign-in.
        ok = await window.SullamDialog.confirm(
          L('نكمل بهذا الإيميل وكلمة السر اللي كتبتها؟ إذا طابقت حساباً نسجل دخولك بيه، وإذا لا ما يتغير شي وتكدر تحاول مرة ثانية.',
            'Continue with this email and the password you entered? If they match an account you will be signed in; if not, nothing changes and you can try again.'),
            { title: L('متابعة', 'Continue'), confirmText: L('متابعة', 'Continue'), cancelText: L('إلغاء', 'Cancel') });
        }
      } catch (e) { ok = false; }
      if (!ok) {
        toast(L('ما كملنا — تكدر تضغط دخول بالإيميل أو نسيت كلمة المرور أو تحاول إنشاء الحساب مرة ثانية',
          'We did not continue — you can sign in, use Forgot password, or try creating the account again'));
        finishEmailAuthUI(phase);
        return;
      }
      await withAuthLock(() => emailAuthInner(register, phase), { onWait });
    })().catch(() => {}).finally(() => { emailAuthQueued = false; });
  }
  // Shared busy-UI teardown; phase 1 defers it across the confirm
  // dialog (authBusy stays set in THIS tab while the lock is free).
  function finishEmailAuthUI(state) {
    authBusy = false;
    if ($('auth-password')) $('auth-password').value = '';
    const b2 = $('btn-email-submit');
    if (state && b2 && b2 === state.submitBtn) b2.textContent = state.submitOrig;
    setAuthBusyUI(false);
  }
  // Verification email + username prompt after a registration (or a
  // continuation sign-in) lands. Copy for the sign-in path stays
  // neutral: it must not claim the account pre-existed (a timed-out
  // create may have just made it) nor that it was just created.
  async function finishRegistration(regUser, regViaSignIn) {
    if (regUser.emailVerified) {
      toast(regViaSignIn
        ? L('سجلنا دخولك وإيميلك مؤكد — تقدر تلعب تحدي اليوم', 'Signed in and your email is verified — you can play the Daily Challenge')
        : L('تم إنشاء حسابك وإيميلك مؤكد — تقدر تلعب تحدي اليوم', 'Account created and your email is verified — you can play the Daily Challenge'));
    } else {
      // Claim the verify cooldown before sending (v157), same key
      // the profile resend uses: registering in two tabs, or
      // resending right after registering, sent duplicates.
      const cooldownKey = `verify:${regUser.uid}`;
      const mailClaim = await claimMailCooldown(cooldownKey);
      if (!mailClaim) {
        toast(regViaSignIn
          ? L('سجلنا دخولك وانرسل رابط التأكيد لإيميلك قبل شوية — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك', 'Signed in — a verification link was sent to your email recently. Verify your email to play the Daily Challenge, and check spam if it has not arrived')
          : L('تم إنشاء حسابك وانرسل رابط التأكيد لإيميلك قبل شوية — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك', 'Account created — a verification link was sent to your email recently. Verify your email to play the Daily Challenge, and check spam if it has not arrived'));
      } else {
        try {
          applyAuthLanguage();
          await withTimeout(regUser.sendEmailVerification(authActionSettings()), 10000, 'verification email');
          toast(regViaSignIn
            ? L('سجلنا دخولك وانرسل رابط التأكيد لإيميلك — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك', 'Signed in and a verification link was sent to your email — verify your email to play the Daily Challenge, and check spam if it has not arrived')
            : L('تم إنشاء حسابك وانرسل رابط التأكيد لإيميلك — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك', 'Account created and a verification link was sent to your email — verify your email to play the Daily Challenge, and check spam if it has not arrived'));
        } catch (e) {
          // Definitive non-send releases the claim so the profile
          // resend is not blocked for a mail that never left;
          // timeout/network keeps it.
          if (isDefinitiveMailNonSend(e)) clearMailCooldown(cooldownKey, mailClaim);
          toast(regViaSignIn
            ? L('سجلنا دخولك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك', 'Signed in — verify your email to play the Daily Challenge; you can resend the verification link from your profile')
            : L('تم إنشاء حسابك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك', 'Account created — verify your email to play the Daily Challenge; you can resend the verification link from your profile'));
        }
      }
    }
    if (!regUser.displayName) {
      // No username step in email registration: prompt for one
      // instead of silently boarding as generic Player.
      setTimeout(() => {
        if (user && user.uid === regUser.uid && !user.displayName) {
          toast(L('اختر username خاص بيك من بروفايلك حتى يظهر اسمك باللوحات', 'Pick your own username from your profile so your name shows on the leaderboards'));
        }
      }, 3600);
    }
  }
  // Phase 2 of the register continuation, run inside the auth lock
  // after the generic confirm: revalidate who (if anyone) is signed
  // in NOW — the dialog sat outside the lock, so another tab may
  // have signed in meanwhile. Never switch away from a different
  // account; failure copy is identical whatever the underlying
  // branch was (already-registered vs create-timeout).
  async function resumeExistingSignIn(email, password) {
    const matches = (u) => Boolean(u && !u.isAnonymous
      && String(u.email || '').trim().toLowerCase() === email.toLowerCase());
    const cur = auth.currentUser;
    if (matches(cur)) return cur;
    if (cur) {
      toast(L('تعذر المتابعة بهذا الإيميل وكلمة المرور — شيّكهم وحاول مرة ثانية، أو اضغط دخول بالإيميل / نسيت كلمة المرور',
        'Could not continue with this email and password — check them and try again, or use Sign in / Forgot password'));
      return null;
    }
    try {
      const cred = await withRetry(() => auth.signInWithEmailAndPassword(email, password), 25000, 'email register sign-in fallback');
      return cred.user;
    } catch (e2) {
      if (matches(auth.currentUser)) return auth.currentUser; // landed despite the timeout
      const code2 = String((e2 && e2.code) || '');
      if (code2.includes('wrong-password') || code2.includes('invalid-credential')
          || code2.includes('invalid-login-credentials') || code2.includes('user-not-found')) {
        toast(L('تعذر المتابعة بهذا الإيميل وكلمة المرور — شيّكهم وحاول مرة ثانية، أو اضغط دخول بالإيميل / نسيت كلمة المرور',
          'Could not continue with this email and password — check them and try again, or use Sign in / Forgot password'));
      } else {
        toast(L('طال الاتصال وما تأكدت المتابعة — جرّب دخول بالإيميل بنفس كلمة المرور، وإذا ما اشتغل حاول إنشاء الحساب مرة ثانية',
          'The connection stalled and continuing could not be confirmed — try signing in with the same password, and if that does not work try creating the account again'));
      }
      return null;
    }
  }
  async function emailAuthInner(register, resume) {
    if (resume) {
      // Phase 2: authBusy/UI were held across the confirm dialog.
      try {
        const regUser = await resumeExistingSignIn(resume.email, resume.password);
        if (regUser) await finishRegistration(regUser, true);
      } catch (e) { authFail(authErrorText(e), authErrorField(e)); } finally {
        finishEmailAuthUI(resume);
      }
      return null;
    }
    if (authBusy) { toast(L('جاري تسجيل الدخول… انتظر لحظة', 'Signing in… wait a moment')); return null; }
    if (!authKnown) { toast(L('جاري تجهيز تسجيل الدخول… حاول بعد ثواني', 'Preparing sign-in… try again in a few seconds')); return null; }
    const email = normalizeLegacyGuestEmail(cleanEmail($('auth-email').value || ''));
    if ($('auth-email')) $('auth-email').value = email;
    const password = $('auth-password').value || '';
    // Already-signed-in guard INSIDE the cross-tab lock (mirror of
    // signInGuestInner): this attempt may have queued while another
    // tab signed in, and proceeding would switch accounts. Sole
    // exception: a register attempt for the SAME email already
    // signed in — that is the continuation the create-error branch
    // below completes (already-in-use + curMatches), not a switch.
    const curAtStart = auth.currentUser;
    const sameEmailRegister = Boolean(register && curAtStart && !curAtStart.isAnonymous
      && email && String(curAtStart.email || '').trim().toLowerCase() === email.toLowerCase());
    if (curAtStart && !sameEmailRegister) { toast(L('أنت مسجل دخول أصلاً', 'You are already signed in')); return null; }
    // Local validation BEFORE clearing the password field: an
    // email-format/weak-password error used to silently empty it,
    // forcing a retype the copy never mentioned.
    if (!email || !password) {
      authFail(L('اكتب الإيميل وكلمة المرور', 'Enter your email and password'),
        [!email ? 'auth-email' : 'auth-password']);
      return null;
    }
    // novalidate form: cleanEmail normalisation (fullwidth ＠,
    // invisibles) runs first, then we validate the cleaned value.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      authFail(L('اكتب إيميل صحيح', 'Enter a valid email address'), ['auth-email']); return null;
    }
    if (register && !passwordMeetsStatedRule(password)) {
      authFail(L('كلمة المرور لازم تكون 6 خانات على الأقل، وبيها حرف كبير وصغير ورقم',
        'Password must be at least 6 characters, with an uppercase letter, a lowercase letter and a number'),
        ['auth-password']);
      return null;
    }
    showAuthError('');
    // Legacy guest-PIN domain can never receive mail: registering it
    // would create an unverifiable account with no recovery path.
    // Sign-in with it stays allowed (existing legacy guests).
    if (register && isLegacyGuestEmail(email)) { authFail(L('هذا نطاق حسابات ضيف قديمة وما يستقبل رسائل — ما تقدر تنشئ حساب بيه. استخدم إيميلك الحقيقي أو ادخل كضيف', 'That is a legacy guest-account domain that cannot receive mail — use your real email or play as guest'), ['auth-email']); return null; }
    // Validation passed: clear the typed password from the DOM now
    // (the gate is only hidden on success, and the value must not
    // sit in the page for the whole session; admin login likewise).
    if ($('auth-password')) $('auth-password').value = '';
    authBusy = true;
    setAuthBusyUI(true);
    const submitBtn = $('btn-email-submit');
    const submitOrig = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) submitBtn.textContent = register ? L('جاري إنشاء الحساب…','Creating account…') : L('جاري تسجيل الدخول…','Signing in…');
    const uiState = { submitBtn, submitOrig };
    let deferCleanup = false; // continuation confirm pending: phase 2 / cancel cleans up
    try {
      if (register) {
        let regUser = null;
        let regViaSignIn = false;
        try {
          const cred = await withRetry(() => auth.createUserWithEmailAndPassword(email, password), 25000, 'email register');
          regUser = cred.user;
        } catch (e) {
          // v148/v150: withRetry timeout — the first create may have
          // landed server-side while its response stalled, so the
          // retry hits email-already-in-use (or times out again).
          // 1) Already signed in as this email: that IS our
          //    registration — fall through to verification below.
          // 2) Signed in as nobody: hand back to emailAuth for the
          //    generic continuation confirm OUTSIDE the lock (same
          //    dialog for already-in-use and timeout, so neither
          //    branch reveals whether the email is registered),
          //    then phase 2 revalidates and sign-in-proves ownership.
          // 3) Signed in as a DIFFERENT account: never switch
          //    accounts from a register attempt; surface the error.
          const code = String((e && e.code) || '');
          const cur = auth.currentUser;
          const curMatches = Boolean(cur && !cur.isAnonymous
            && String(cur.email || '').trim().toLowerCase() === email.toLowerCase());
          if (curMatches && (code.includes('email-already-in-use') || code.includes('timeout'))) {
            regUser = cur;
          } else if (!cur && (code.includes('email-already-in-use') || code.includes('timeout'))) {
            deferCleanup = true;
            return { needExistingConfirm: true, email, password, ...uiState };
          } else throw e;
        }
        await finishRegistration(regUser, regViaSignIn);
      } else {
        try {
          await withRetry(() => auth.signInWithEmailAndPassword(email, password), 25000, 'email sign-in');
        } catch (e) {
          const code = String((e && e.code) || '');
          if (isLegacyGuestEmail(email)
              && (code.includes('wrong-password') || code.includes('invalid-credential')
                || code.includes('invalid-login-credentials') || code.includes('user-not-found'))) {
            // Legacy PIN guidance, keyed only on the typed domain
            // (same copy whether or not the account exists).
            authFail(L('ما طابق الدخول — إذا هذا حساب ضيف قديم، تأكد من الـ username قبل @sullam-guest.local ومن رمز PIN مثل ما سويته بالضبط (حروف الإيميل الكبيرة والصغيرة ما تفرق، والرمز نفسه حساس). ما اكو استرجاع إذا ناسي الرمز',
              'Sign-in did not match — for a legacy guest account, check the username before @sullam-guest.local and the PIN exactly as you set it (email letter case does not matter; the PIN itself is exact). There is no recovery if the PIN is forgotten'));
            return null;
          }
          throw e;
        }
      }
    } catch (e) { authFail(authErrorText(e), authErrorField(e)); } finally {
      if (!deferCleanup) finishEmailAuthUI(uiState);
    }
    return null;
  }

  // v150: one in-flight sign-out per uid. A second call for the same
  // uid (double-tap, profile + auth-bar, manual racing the banned
  // watcher) JOINS the running flight instead of releasing/signing
  // out twice; a forced (banned) join upgrades the flight — it
  // skips a still-open guest confirm and re-checks `banned` fresh.
  // A flight for a different uid (account switched mid-sign-out) is
  // awaited first, then the call re-evaluates against the live user.
  let signOutFlight = null;
  // Manual sign-out warnings in ONE confirm, shown BEFORE the auth
  // lock is taken (never while holding it: an open dialog must not
  // queue another tab's auth work or a banned forced sign-out).
  // signOutCleanInner revalidates the snapshot inside the lock.
  // Anonymous guest: sign-out deletes the account/profile/claim
  // and ends its points — but nameless stats, old board rows and
  // question suggestions may remain under the anonymous id, and
  // the copy says so instead of claiming a full wipe. Legacy
  // guest-PIN: sign-out keeps account/points/claim, sign back in
  // with the code. Cancel keeps the session exactly as it was. A
  // banned-force join while the confirm is open wins the race: the
  // dialog may stay on screen until tapped, but its answer is then
  // ignored.
  async function confirmSignOutWarnings(flight) {
    const u = user;
    if (!u || u.uid !== flight.uid) return false;
    flight.confirmSnapshot = {
      uid: u.uid,
      isAnonymous: Boolean(u.isAnonymous),
      legacy: isLegacyGuestPin(u),
    };
    const warnings = [];
    if (u.isAnonymous && !flight.skipConfirm) warnings.push(L('أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول.', 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID.'));
    else if (isLegacyGuestPin(u)) warnings.push(L('أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق).', 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter).'));
    if (finishPending()) { warnings.push(L('عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب.', 'You have a round result that is not saved yet — signing out may lose it.')); flight.warnedFinish = true; }
    if (!warnings.length) return true;
    if (!window.SullamDialog) { toast(warnings.join(' ')); return true; }
    try {
      const ok = await Promise.race([
        window.SullamDialog.confirm(`${warnings.join(' ')} ${L('متأكد؟', 'Are you sure?')}`, { title: isGuestUser(u) ? L('تسجيل خروج الضيف', 'Guest sign-out') : L('تسجيل الخروج', 'Sign out'), confirmText: L('تسجيل خروج', 'Sign out'), danger: true }),
        flight.forcePromise.then(() => 'force-signal'),
      ]);
      // 'force-signal' alone is not consent: only a same-uid banned
      // join (flight.force set before resolving) overrides cancel.
      return ok === true || flight.force;
    } catch (e) { return flight.force; }
  }
  function signOutClean(opts = {}) {
    const uid0 = user ? user.uid : '';
    if (!uid0) return Promise.resolve(false);
    if (signOutFlight) {
      if (signOutFlight.uid === uid0) {
        if (opts.force) {
          // Round10: count every forced join, even when the flight
          // is already forced. An unban abort (below) compares this
          // count across its recheck/reclaim window: a re-ban whose
          // watcher joined during that window must schedule a fresh
          // forced attempt instead of being swallowed by the abort.
          signOutFlight.forceRequests += 1;
          if (!signOutFlight.force) {
            signOutFlight.force = true;
            signOutFlight.attempt = Math.max(signOutFlight.attempt, Number(opts._forceAttempt) || 0);
            if (signOutFlight.forceResolve) signOutFlight.forceResolve();
          }
        }
        return signOutFlight.promise;
      }
      // A forced call for the new account also releases a stale
      // guest-confirm the old flight may still be waiting on (its
      // uid checks then abort it instead of blocking this sign-out).
      if (opts.force && signOutFlight.forceResolve) signOutFlight.forceResolve();
      const retry = () => (user && user.uid === uid0 ? signOutClean(opts) : false);
      return signOutFlight.promise.then(retry, retry);
    }
    const flight = {
      uid: uid0,
      force: Boolean(opts.force),
      skipConfirm: Boolean(opts.skipConfirm), // caller already confirmed (Daily guest CTA)
      forceRequests: opts.force ? 1 : 0,
      attempt: Number(opts._forceAttempt) || 0,
      promise: null,
      forceResolve: null,
      forcePromise: null,
      lockState: 'queued',
      warnedFinish: false,
      confirmSnapshot: null,
      started: false,
    };
    flight.forcePromise = new Promise((resolve) => { flight.forceResolve = resolve; });
    signOutFlight = flight;
    flight.promise = (async () => {
      try {
        // Confirm FIRST, outside the auth lock; the inner flow
        // revalidates uid/account-type/finish-pending inside it.
        if (!flight.force) {
          flight.lockState = 'confirming';
          const ok = await confirmSignOutWarnings(flight);
          if (!ok && !flight.force) return false;
          if (!user || user.uid !== uid0) return false;
        }
        const runInner = async () => {
          flight.started = true;
          flight.lockState = 'held';
          return signOutCleanInner(flight);
        };
        // Banned-force is never queued: not behind the confirm
        // dialog (above) and not behind the cross-tab auth lock.
        // The forced inner flow releases no claim and deletes
        // nothing; it re-checks `banned` fresh before signing out.
        if (flight.force) return await runInner();
        // Cross-tab auth lock (v157): guest sign-out/deletion must
        // not race provisioning/rename/pending-release in another
        // tab. If a banned-force join lands while this manual
        // flight is still QUEUED for the lock, abandon the queued
        // request (its callback no-ops via flight.started when the
        // lock eventually frees) and run forced immediately.
        flight.lockState = 'queued';
        const lockPromise = withAuthLock(
          async () => (flight.started ? false : runInner()),
          {
            onWait: () => {
              if (!flight.force) toast(L('جاري إنهاء عملية حساب من تبويب ثاني… انتظر لحظة',
                'Finishing an account operation in another tab… wait a moment'));
            },
          });
        lockPromise.catch(() => {}); // abandoned-queue rejection must not surface
        const raced = await Promise.race([
          lockPromise.then((v) => ({ v })),
          flight.forcePromise.then(() => ({ forceSignal: true })),
        ]);
        if (raced.forceSignal && flight.force && !flight.started) {
          return await runInner();
        }
        return raced.forceSignal ? await lockPromise : raced.v;
      } finally {
        flight.lockState = 'done';
        if (signOutFlight === flight) signOutFlight = null;
      }
    })();
    return flight.promise;
  }

  // Round11 guest deletion: manual anonymous sign-out deletes what
  // the rules let the owner delete — profile fields (name/username/
  // claim handled by the caller, email/provider/photo/avatar/
  // lastSeen/dailyLock), per-uid local data, then the Auth account
  // itself. stats is verifier-only and banned admin-only, so those
  // cannot be client-deleted; failure is reported honestly instead
  // of claiming a full wipe. Never on banned-force (ban evasion).
  function purgeGuestLocalData(uid0) {
    try {
      const prefixes = [`sullam_pending_record:${uid0}:`, `sullam_finish_pending:${uid0}:`,
        `sullam_hint_${uid0}_`];
      const exact = [`sullam_retention_v1:${uid0}`, `sullam_finish_discarded:${uid0}`,
        `sullam_active_round:${uid0}`, `sullam_recorded_rounds:${uid0}`,
        `sullam_pending_claim_release:${uid0}`, `sullam_speed_best:${uid0}`,
        `sullam_xp_debited:${uid0}`, `sullam_xp_credited:${uid0}`];
      exact.forEach((k) => localStorage.removeItem(k));
      const doomed = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && prefixes.some((pre) => k.startsWith(pre))) doomed.push(k);
      }
      doomed.forEach((k) => localStorage.removeItem(k));
      const doomedSession = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith(`sullam_hint_${uid0}_`)
            || k === `sullam_hint_pending_${uid0}`
            || k === 'sullam_sugg_pending')) doomedSession.push(k);
      }
      doomedSession.forEach((k) => sessionStorage.removeItem(k));
    } catch (e) {}
  }
  async function deleteGuestProfileData(uid0, opts = {}) {
    let ok = true;
    try {
      await withTimeout(db.ref(`players/${uid0}`).update({
        name: null, username: null, usernameKey: null, email: null,
        provider: null, photo: null, avatar: null, lastSeen: null, dailyLock: null,
      }), 8000, 'guest profile delete');
    } catch (e) { ok = false; }
    // Local purge deferred until deletion/sign-out is CONFIRMED:
    // purging first left a still-signed-in guest with identity and
    // pending-release records wiped when both then failed.
    if (!opts.deferPurge) purgeGuestLocalData(uid0);
    return ok;
  }

  // One cleanup for EVERY confirmed guest-deletion exit (v157):
  // auth-delete success, delete-landed-despite-error, session-gone
  // mid-delete, late-landing sign-out and the plain sign-out
  // fallthrough used to each purge/clear/toast a different subset,
  // stranding local data, the intent, or the banned-retry chain.
  function finishGuestDeletionExit(uid0, guestKey, toastMsg) {
    cancelBannedRetry(uid0);
    purgeGuestLocalData(uid0);
    clearGuestIntent(uid0, guestKey);
    // Never wipe a switched-to account's local state.
    if (!user || user.uid === uid0) clearUserLocalState();
    if (toastMsg) toast(toastMsg);
    return true;
  }
  // Deletion copy is scoped to what was actually confirmed gone
  // (profile + canonical claim + legacy variants + pending claims):
  // nameless stats, old board rows and question suggestions are
  // not client-deletable and may remain under the anonymous id,
  // so no exit claims a full data wipe.
  const guestDeletionToast = (profileDeleted, released, pendingLeft) => (
    profileDeleted && released && !pendingLeft
      ? L('انحذف حساب الضيف وملفه واسمك تحرر — إحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول', 'Guest account and profile deleted and your name is free — nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID')
      : L('انحذف حساب الضيف، بس بعض بيانات ملفه أو اسمك ممكن بقى محجوز لأن تعذر حذفه/تحريره، وإحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول', 'Guest account deleted, but some of its profile data or your name may stay reserved because it could not be deleted/released, and nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID'));

  async function signOutCleanInner(flight) {
    const uid0 = flight.uid;
    if (!user || user.uid !== uid0) return false;
    // Revalidate inside the lock (manual flights confirmed BEFORE
    // taking it): the account type the warnings described must
    // still be the account signing out, and a finish-pending
    // result that appeared after the confirm was never warned
    // about — abort with a toast instead of opening a dialog
    // while holding the lock; retrying re-confirms with it shown.
    let warnedFinish = Boolean(flight.warnedFinish);
    let forceFinishWarned = false;
    if (!flight.force) {
      const snap = flight.confirmSnapshot;
      if (snap && (snap.uid !== uid0
          || snap.isAnonymous !== Boolean(user.isAnonymous)
          || snap.legacy !== isLegacyGuestPin(user))) {
        toast(L('تغيّر الحساب أثناء التأكيد — ما سجلنا خروجك، حاول مرة ثانية',
          'The account changed during confirmation — you were not signed out, try again'));
        return false;
      }
      if (finishPending() && !warnedFinish) {
        toast(L('عندك نتيجة جولة بعد ما انحفظت — وقفنا تسجيل الخروج حتى ما تضيع؛ انتظر تنحفظ أو سجل خروجك مرة ثانية إذا متأكد',
          'You have a round result that is not saved yet — sign-out was stopped so it is not lost; wait for it to save, or sign out again if you are sure'));
        return false;
      }
    }
    // Rename mutex: wait for an in-flight profile save (manual and
    // banned-force alike) so it completes or rolls back while still
    // signed in — never sign out from under a claimed new name.
    // New saves cannot start during this flight (save handler), so
    // one wait is enough; the loop is belt-and-braces.
    // lockState guard (v157): a save/pending flight QUEUED behind
    // this sign-out's auth lock must never be awaited here (it is
    // waiting for us — deadlock); it re-checks the account when it
    // finally runs. A running/finished flight is awaited as before.
    const awaitableFlight = (f) => f && f.uid === uid0 && f.lockState !== 'queued';
    while (awaitableFlight(profileSaveFlight) || awaitableFlight(pendingReleaseFlight)) {
      // Round10: also wait out a pending-claim-release retry — an
      // anonymous guest's old name can only be released while this
      // session is still authenticated as its owner. The loop
      // re-checks because a finishing save starts that retry.
      if (awaitableFlight(profileSaveFlight)) {
        toast('جاري حفظ تعديلات بروفايلك — بنسجل خروجك بعد ما يخلص الحفظ');
      }
      try { await (awaitableFlight(profileSaveFlight)
        ? profileSaveFlight.promise : pendingReleaseFlight.promise); } catch (e) {}
      if (!user || user.uid !== uid0) return false;
    }
    // Wait out in-flight unlock-avatar writes for this uid: one
    // landing between guest profile deletion and account deletion
    // resurrected players/<uid>/avatar under the deleted guest.
    // Bounded: writers are timeout-capped; a writer queued behind
    // a lock-held save drops itself on the uid check after sign-out.
    {
      let waitedMs = 0;
      while (avatarWritersInFlight > 0 && waitedMs < 12000
          && user && user.uid === uid0) {
        await new Promise((r) => setTimeout(r, 250));
        waitedMs += 250;
      }
      if (!user || user.uid !== uid0) return false;
    }
    // A result may have become finish-pending during the confirm /
    // save wait: it was never warned about, so abort (no dialog
    // under the lock) — retrying re-confirms with it shown.
    if (!flight.force && finishPending() && !warnedFinish) {
      toast(L('عندك نتيجة جولة بعد ما انحفظت — وقفنا تسجيل الخروج حتى ما تضيع؛ انتظر تنحفظ أو سجل خروجك مرة ثانية إذا متأكد',
        'You have a round result that is not saved yet — sign-out was stopped so it is not lost; wait for it to save, or sign out again if you are sure'));
      return false;
    }
    if (flight.force) {
      // v150: re-check `banned` FRESH before every forced attempt —
      // an unban since the watcher fired (or during backoff) aborts
      // the sign-out; an unreadable value retries later instead of
      // forcing blind or giving up on a still-banned session.
      const forceReqAtCheck = flight.forceRequests;
      const banned = await freshBanned(uid0);
      if (!user || user.uid !== uid0) { cancelBannedRetry(uid0); return false; }
      if (banned === false) {
        cancelBannedRetry(uid0);
        toast('انرفع الحظر عن حسابك — ما سجلنا خروجك');
        // Round10: a re-ban during the recheck joined this flight
        // and would be swallowed by this abort — schedule one
        // fresh forced attempt (it re-checks banned again; an
        // unban watcher event cancels the timer meanwhile).
        if (flight.forceRequests > forceReqAtCheck) scheduleBannedRetry(uid0, flight.attempt + 1);
        return false;
      }
      if (banned === null) {
        scheduleBannedRetry(uid0, flight.attempt + 1);
        if (flight.attempt < 2) toast(L('تعذر تسجيل الخروج — بنحاول مرة ثانية', 'Sign-out failed — we will try again'));
        return false;
      }
      // Banned force still signs out (security) even with an
      // unrecorded result — but say the result may be lost.
      if (finishPending()) { toast('حسابك محظور وبنسجل خروجك — نتيجة الجولة اللي ما انحفظت ممكن تضيع'); forceFinishWarned = true; }
    }
    // Local state is NOT cleared up front any more: if sign-out fails
    // the session is still alive, and the player must keep their
    // avatar/local records (and be able to retry) instead of sitting
    // signed-in behind a wiped UI. Clearing happens after a confirmed
    // sign-out (the auth event clears too; both are idempotent).
    // The guest username claim can only be released while still
    // authenticated as its owner (RTDB rules), so release stays
    // before sign-out — but a failed sign-out re-claims the name so
    // it is not freed while this guest session is still alive.
    // Round9: ANONYMOUS guests only. A legacy guest-PIN account can
    // sign back in with its code (same uid/points), so releasing
    // its claim would let another player take/impersonate the name.
    let guestKey = '';
    let guestReleased = false;
    // Banned-force NEVER releases the claim: the name stays
    // tombstoned under the banned uid instead of being instantly
    // reclaimable by a fresh anonymous uid.
    if (!flight.force && user && user.uid === uid0 && user.isAnonymous
        && (user.displayName || parseGuestIntent())) {
      const intentForKey = parseGuestIntent(); // expired intent still names the claim to release
      guestKey = usernameKey(user.displayName || '')
        || (intentForKey && (!intentForKey.uid || intentForKey.uid === uid0)
          ? intentForKey.key : '');
      if (guestKey) {
        try {
          // v146: retry the release before sign-out instead of racing
          // it at 3s and squatting the name; a forced (ban) sign-out
          // keeps the fast single-attempt path.
          {
            const res = await releaseGuestClaimWithRetry(guestKey, uid0);
            // v147: superseded by a newer release/sign-out — that
            // owner decides sign-out now; returning here stops this
            // stale call signing out from under it.
            if (res.superseded) { if (flight.force) scheduleBannedRetry(uid0, flight.attempt + 1); return false; }
            // Canonical AND variants (v157): one variant success
            // used to mask a failed canonical release (and vice
            // versa) in the deletion toast.
            const variantsClear = await releaseClaimVariants(guestKey, uid0);
            guestReleased = res.released && variantsClear;
            if (!guestReleased) console.warn('[sullam] guest username claim was not released:', guestKey);
          }
        } catch (e) { console.warn('[sullam] guest username claim release failed:', e && e.code); }
      }
    }
    if (!user || user.uid !== uid0) return false; // switched/signed out meanwhile; that path owns cleanup
    // Final finish-pending check at the last moment: a round may
    // have become unrecorded (or an in-flight finish may have
    // started failing) during the confirm / save-wait / claim
    // release above. Manual sign-out aborts instead of opening a
    // dialog under the lock (retrying re-confirms with the warning
    // shown) and re-claims the guest name if it was already
    // released; banned-force only toasts and still signs out.
    if (finishPending() && (flight.force ? !forceFinishWarned : !warnedFinish)) {
      if (flight.force) {
        toast('حسابك محظور وبنسجل خروجك — نتيجة الجولة اللي ما انحفظت ممكن تضيع');
        forceFinishWarned = true;
      } else {
        toast(L('عندك نتيجة جولة بعد ما انحفظت — وقفنا تسجيل الخروج حتى ما تضيع؛ انتظر تنحفظ أو سجل خروجك مرة ثانية إذا متأكد',
          'You have a round result that is not saved yet — sign-out was stopped so it is not lost; wait for it to save, or sign out again if you are sure'));
        if (guestKey && guestReleased && user && user.uid === uid0) {
          let reclaimed = false;
          if (!unsettledSignOuts.has(uid0)) {
            try { reclaimed = await withTimeout(claimUsername(guestKey, uid0), 5000, 'username re-claim'); } catch (e) {}
          }
          if (!reclaimed && user && user.uid === uid0) toast(L('أنت بعدك مسجل دخول، واسمك ممكن انأخذ لأن تعذر استرجاعه. حاول مرة ثانية', 'You are still signed in and your name may have been taken because it could not be reclaimed. Try again'));
        }
        paintAccountAvatar();
        return false;
      }
    }
    if (flight.force) {
      // Round10: re-check `banned` again IMMEDIATELY before signing
      // out. The check above ran before the guest claim release
      // (up to ~3s forced), so an admin unban during that window
      // used to still destroy the anonymous guest session. An
      // unban now aborts the sign-out and re-claims the guest name
      // if it was released; an unreadable value aborts this
      // attempt and retries via the backoff chain instead of
      // forcing blind. Neither path loops: the retry chain only
      // continues while fresh checks keep saying banned/unknown,
      // and the watcher cancels it on unban.
      const forceReqAtFinalCheck = flight.forceRequests;
      const bannedNow = await freshBanned(uid0);
      if (!user || user.uid !== uid0) { cancelBannedRetry(uid0); return false; }
      if (bannedNow !== true) {
        let reclaimed = true;
        if (guestKey && guestReleased) {
          reclaimed = false;
          // Guarded re-claim, same rule as the failed-sign-out
          // path: never re-claim while a sign-out promise for this
          // uid is still pending (it could land after and squat
          // the name under the dead anonymous uid).
          if (!unsettledSignOuts.has(uid0)) {
            try { reclaimed = await withTimeout(claimUsername(guestKey, uid0), 5000, 'username re-claim'); } catch (e) {}
          }
          if (reclaimed) guestReleased = false;
        }
        if (!user || user.uid !== uid0) { cancelBannedRetry(uid0); return false; }
        if (bannedNow === false) {
          cancelBannedRetry(uid0);
          toast(reclaimed
            ? 'انرفع الحظر عن حسابك — ما سجلنا خروجك'
            : 'انرفع الحظر عن حسابك — ما سجلنا خروجك، بس اسمك ممكن انأخذ لأن تعذر استرجاعه');
          // A re-ban during the recheck/reclaim joined this flight:
          // schedule a fresh forced attempt rather than swallowing
          // it (see the initial recheck above).
          if (flight.forceRequests > forceReqAtFinalCheck) scheduleBannedRetry(uid0, flight.attempt + 1);
          else await retryPendingClaimReleases(uid0, { inline: true }).catch(() => {});
        } else {
          scheduleBannedRetry(uid0, flight.attempt + 1);
          if (flight.attempt < 2) toast(L('تعذر تسجيل الخروج — بنحاول مرة ثانية', 'Sign-out failed — we will try again'));
        }
        paintAccountAvatar();
        return false;
      }
      if (finishPending() && !forceFinishWarned) {
        toast('حسابك محظور وبنسجل خروجك — نتيجة الجولة اللي ما انحفظت ممكن تضيع');
        forceFinishWarned = true;
      }
    }
    // Manual guest sign-out = real deletion (round11), attempted
    // while still authenticated as the owner. Auth delete can fail
    // (requires-recent-login / network): then fall through to a
    // plain sign-out and say the deletion was partial.
    let guestDeletePartial = false;
    let guestSnapshot = null;
    if (!flight.force && user && user.uid === uid0 && user.isAnonymous) {
      // Release every OTHER owned claim (pending old names) before
      // the account dies; anything left is reported, not purged.
      for (const pendingKey of loadPendingClaimReleases(uid0)) {
        if (pendingKey !== guestKey) await releaseClaimBounded(pendingKey, uid0);
      }
      const pendingLeft = loadPendingClaimReleases(uid0)
        .filter((k) => k !== guestKey).length;
      guestSnapshot = {
        name: user.displayName || null, username: user.displayName || null,
        usernameKey: guestKey || null, provider: 'guest',
        avatar: currentAvatar || null,
      };
      const profileDeleted = await deleteGuestProfileData(uid0, { deferPurge: true });
      if (!auth.currentUser || auth.currentUser.uid !== uid0) {
        // Session already gone/switched before the auth delete:
        // confirmed exit, same cleanup; copy stays partial because
        // the Auth account itself was never confirmed deleted.
        return finishGuestDeletionExit(uid0, guestKey,
          L('سجلت خروجك وحذفنا بيانات ملفك المحلية، بس تعذر تأكيد حذف حساب الضيف نفسه — اسمك ممكن يبقى محجوز، وإحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول',
            'Signed out and your local profile data was deleted, but deleting the guest account itself could not be confirmed — your name may stay reserved, and nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID'));
      }
      try {
        await withTimeout(auth.currentUser.delete(), 8000, 'guest account delete');
        return finishGuestDeletionExit(uid0, guestKey,
          guestDeletionToast(profileDeleted, guestReleased, pendingLeft));
      } catch (e) {
        if (!auth.currentUser || auth.currentUser.uid !== uid0) {
          // Delete landed despite the error/timeout: same cleanup,
          // same full-vs-partial copy as the success path.
          return finishGuestDeletionExit(uid0, guestKey,
            guestDeletionToast(profileDeleted, guestReleased, pendingLeft));
        }
        guestDeletePartial = true;
      }
    }
    const signOutPromise = trackedSignOut(uid0);
    try {
      await withTimeout(signOutPromise, 8000, 'sign-out');
    } catch (e) {
      // v150: distinguish a DEFINITIVE rejection (promise settled,
      // session definitely alive — re-claiming the name is safe)
      // from a TIMEOUT (promise still pending — it may land at any
      // moment, and re-claiming now would squat the name under the
      // about-to-die anonymous uid with no way to release it).
      let rejected = !(e && e.code === 'auth/timeout');
      if (!rejected) {
        // Extended grace: wait up to 10s more for the promise to
        // settle or the session to change before judging it.
        let outcome = null;
        signOutPromise.then(() => { outcome = 'resolved'; }, () => { outcome = 'rejected'; });
        for (let i = 0; i < 40; i++) {
          if (outcome || !auth.currentUser || auth.currentUser.uid !== uid0) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        rejected = outcome === 'rejected';
        if (!outcome) {
          // Still pending after the grace: track it to settlement.
          // The name was released before sign-out and is NOT
          // re-claimed, so a late landing frees it (no squat); a
          // late rejection leaves the session alive with the name
          // possibly taken — say so, and never auto-re-claim then
          // (it could race a newer sign-out or a rename).
          signOutPromise.then(() => {
            if (!auth.currentUser || auth.currentUser.uid !== uid0) {
              if (guestDeletePartial) {
                // Confirmed deletion exit landing late: same
                // cleanup helper as every other exit (v157).
                finishGuestDeletionExit(uid0, guestKey,
                  L('سجلت خروجك وحذفنا بيانات ملفك المحلية، بس تعذر حذف حساب الضيف نفسه — نقاطه ما ترجع واسمك ممكن يبقى محجوز، وإحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول', 'Signed out and your local profile data was deleted, but the guest account itself could not be deleted — its points will not return and your name may stay reserved, and nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID'));
              } else {
                cancelBannedRetry(uid0);
                if (!user || user.uid === uid0) clearUserLocalState();
                if (guestKey && guestReleased) toast('اكتمل تسجيل الخروج — واسمك تحرر');
              }
            }
          }, () => {
            if (auth.currentUser && auth.currentUser.uid === uid0 && user && user.uid === uid0) {
              toast(L('تعذر تسجيل الخروج — أنت بعدك مسجل دخول، واسمك ممكن انأخذ. حاول مرة ثانية', 'Sign-out failed — you are still signed in and your name may have been taken. Try again'));
            }
          });
        }
      }
      if (!auth.currentUser || auth.currentUser.uid !== uid0) {
        // Session is gone (or switched) despite the error: fall
        // through to the success cleanup below.
      } else {
        // Still signed in. Re-claim ONLY on a definitive rejection
        // with no other sign-out promise for this uid still pending
        // (an earlier timed-out attempt landing later would squat
        // the re-claimed name exactly the same way).
        let nameLost = false;
        if (guestKey && guestReleased) {
          if (rejected && !unsettledSignOuts.has(uid0)) {
            try {
              const reclaimed = await withTimeout(claimUsername(guestKey, uid0), 5000, 'username re-claim');
              if (!reclaimed) nameLost = true; // taken in the release window
            } catch (e2) { nameLost = true; }
          } else {
            nameLost = true; // pending sign-out: name left released, may be taken
          }
        }
        if (!auth.currentUser || auth.currentUser.uid !== uid0) {
          // Signed out / switched while re-claiming: not a failure.
          if (guestDeletePartial) {
            return finishGuestDeletionExit(uid0, guestKey,
              L('سجلت خروجك وحذفنا بيانات ملفك المحلية، بس تعذر حذف حساب الضيف نفسه — نقاطه ما ترجع واسمك ممكن يبقى محجوز، وإحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول', 'Signed out and your local profile data was deleted, but the guest account itself could not be deleted — its points will not return and your name may stay reserved, and nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID'));
          }
          cancelBannedRetry(uid0);
          if (!user || user.uid === uid0) clearUserLocalState();
          return true;
        }
        if (flight.force) {
          // Banned: keep retrying with capped backoff for as long
          // as this uid stays signed in and banned (each attempt
          // re-checks fresh); toast only the first failures so a
          // long outage does not spam every minute.
          scheduleBannedRetry(uid0, flight.attempt + 1);
          if (flight.attempt < 2) toast(L('تعذر تسجيل الخروج — بنحاول مرة ثانية', 'Sign-out failed — we will try again'));
          else console.warn('[sullam] banned sign-out still failing, retry scheduled:', flight.attempt + 1);
        } else {
          toast(nameLost
            ? L('تعذر تسجيل الخروج — أنت بعدك مسجل دخول، واسمك ممكن انأخذ. حاول مرة ثانية', 'Sign-out failed — you are still signed in and your name may have been taken. Try again')
            : L('تعذر تسجيل الخروج — أنت بعدك مسجل دخول، شيّك النت وحاول مرة ثانية', 'Sign-out failed — you are still signed in. Check your connection and try again'));
        }
        if (guestSnapshot && guestDeletePartial && auth.currentUser
            && auth.currentUser.uid === uid0) {
          // Deletion + sign-out both failed: restore the profile
          // fields deleted above; local data was never purged.
          // Split writes: usernameKey in the same atomic update is
          // rejected by rules when the claim was already released,
          // taking name/avatar down with it. Restore the rest
          // first, then usernameKey only once the claim is verified
          // owned again (re-claiming when safe).
          const { usernameKey: snapKey, avatar: snapAvatar, ...snapRest } = guestSnapshot;
          let restoreOk = true;
          try { await withTimeout(db.ref(`players/${uid0}`).update(snapRest), 5000, 'guest profile restore'); }
          catch (e2) { restoreOk = false; }
          if (snapAvatar) {
            try { await withTimeout(db.ref(`players/${uid0}`).update({ avatar: snapAvatar }), 5000, 'guest avatar restore'); }
            catch (e2) { restoreOk = false; }
          }
          if (snapKey) {
            let claimOwned = false;
            try {
              const snap = await withTimeout(db.ref(`usernames/${snapKey}`).once('value'), 5000, 'guest claim recheck');
              claimOwned = snap.val() === uid0;
              if (!claimOwned && !snap.val() && !unsettledSignOuts.has(uid0)) {
                claimOwned = await withTimeout(claimUsername(snapKey, uid0), 5000, 'guest username re-claim');
              }
            } catch (e2) {}
            if (claimOwned) {
              try { await withTimeout(db.ref(`players/${uid0}`).update({ usernameKey: snapKey }), 5000, 'guest usernameKey restore'); }
              catch (e2) { restoreOk = false; }
            } else restoreOk = false;
          }
          if (!restoreOk && user && user.uid === uid0) {
            toast(L('تعذر استرجاع كل بيانات ملفك — حاول تحفظ اسمك من بروفايلك', 'Some profile data could not be restored — try saving your name from your profile'));
          }
        }
        paintAccountAvatar();
        return false;
      }
    }
    if (guestDeletePartial) {
      return finishGuestDeletionExit(uid0, guestKey,
        L('سجلت خروجك وحذفنا بيانات ملفك المحلية، بس تعذر حذف حساب الضيف نفسه — نقاطه ما ترجع واسمك ممكن يبقى محجوز، وإحصاءات بدون اسم وصفوف لوحات قديمة واقتراحاتك ممكن تبقى مرتبطة بمعرّف مجهول', 'Signed out and your local profile data was deleted, but the guest account itself could not be deleted — its points will not return and your name may stay reserved, and nameless statistics, old leaderboard rows and your suggestions may remain linked to an anonymous ID'));
    }
    cancelBannedRetry(uid0);
    if (!user || user.uid === uid0) clearUserLocalState();
    if (!flight.force && ((guestKey && !guestReleased)
        // Round10: an anonymous guest's pending old-name release
        // can never be retried after this session dies — say so
        // instead of silently squatting it.
        || (guestKey && loadPendingClaimReleases(uid0).length))) {
      toast(L('سجلت خروجك — بس اسمك ممكن يبقى محجوز لأن تعذر تحريره', 'Signed out — but your name may stay reserved because it could not be released'));
    }
    return true;
  }

  let prevUid = '';
  function clearUserLocalState() {
    avatarRenderGen += 1; // in-flight avatar loads belong to the old account (v117)
    profileLoadGen += 1; // in-flight profile load belongs to the old account
    currentAvatar = ''; window.__sullamAvatar = '';
    const pd = $('profile-drawer'); if (pd) pd.classList.add('hidden');
    const unlock = $('modal-avatar-unlock'); if (unlock) unlock.classList.add('hidden');
    // Every overlay must close before the login gate opens: a modal
    // left visible under/above the gate is inert and keyboard-dead
    // (Tab trap targets it, focus cannot land).
    ['modal-rules', 'modal-leaderboard', 'modal-end', 'modal-suggest'
     ].forEach((id) => {
      const el = $(id); if (el) el.classList.add('hidden');
    });
    if (window.SullamDialog && window.SullamDialog.closeAll) {
      try { window.SullamDialog.closeAll(); } catch (e) {}
    }
    const pb = $('profile-body'); if (pb) pb.innerHTML = ''; // no previous account data for next user
    document.body.classList.remove('overlay-open');
    try {
      ['sullam_daily','sullam_daily_claim','sullam_name','sullam_lb_name',
       'sullam_speed_best','sullam_seen','sullam_sugg_author','sullam_result_token'].forEach((k) => localStorage.removeItem(k));
    } catch (e) {}
    detachBannedWatchers();
    if (window.SullamRetention && window.SullamRetention.setUser) window.SullamRetention.setUser('');
    if (window.SullamGame && window.SullamGame.resetUserLocalState) window.SullamGame.resetUserLocalState();
  }

  let authSeen = false;
  setTimeout(() => { if (!authSeen && !user) renderAuthBar(); }, 1200); // disabled buttons until auth known
  // Auth watchdog: if onAuthStateChanged has not fired yet, the gate
  // stays DISABLED (v108). Enabling sign-in before the first auth event
  // let a guest sign-in supersede a still-restoring email session and
  // orphan/squat the guest name. Only warn; the first event enables.
  setTimeout(() => {
    if (authSeen || user) return;
    authWatchdogFired = true;
    renderAuthBar(); // re-paint disabled + reload button
    toast(L('الاتصال بطيء — جارٍ التحقق من تسجيل الدخول، انتظر لحظة', 'Slow connection — checking sign-in, wait a moment'));
  }, 8000);
  auth.onAuthStateChanged(async (u) => {
    const gen0 = ++authGen;
    const stale = () => gen0 !== authGen;
    authSeen = true; authKnown = true;
    // v139 capture this device's Daily record BEFORE any clear/delete
    // below (clearUserLocalState + the removeItem further down used
    // to destroy it before the lock merge read it, so the token/
    // recorded flags merge never actually happened).
    let prevLocalDaily = null;
    const prevUidAtCapture = prevUid;
    try { prevLocalDaily = JSON.parse(localStorage.getItem('sullam_daily') || 'null'); } catch (e) {}
    // Direct account switch (no sign-out in between): tear the old account's
    // avatar/local state down before anything of the new account loads.
    if (u && prevUid && u.uid !== prevUid) clearUserLocalState();
    if (!u) prevUid = ''; else prevUid = u.uid;
    if (bannedRetryUid && (!u || u.uid !== bannedRetryUid)) cancelBannedRetry(bannedRetryUid);
    user = u;
    if (window.SullamRetention && window.SullamRetention.setUser) {
      window.SullamRetention.setUser(u ? u.uid : '', { registered: isRegisteredUser(u) });
    }
    // Provisional guest (round11): anonymous session exists but the
    // username claim/profile have not landed — gate stays visible
    // and non-interactive until signInGuest drops it on success.
    setGate(!u || isProvisionalGuest(u));
    if (guestProvisioning && u && u.isAnonymous) setAuthBusyUI(true);
    else if (u && isProvisionalGuest(u)) {
      // Restored/other-tab provisional guest (v157): gate stays up
      // with a signed-in card (sign-out escape) while resume
      // completes claim+profile and verifies the players fields;
      // a nameless guest with no intent only gets the escape card.
      renderAuthBar();
      resumeGuestProvisioning(u);
    }
    detachBannedWatchers();
    if (u) {
      // Live ban watch on BOTH nodes (round11 tombstone): banning a
      // signed-in player forces sign-out now, not only at next login.
      const uidB = u.uid;
      const onBannedSnap = async (snap) => {
        if (snap.val() !== true) {
          // One node clearing is not an unban if the other still
          // tombstones this uid — verify both before cancelling.
          if ((await freshBanned(uidB)) === false) cancelBannedRetry(uidB);
          return;
        }
        if (user && user.uid === uidB && !stale()) {
          // A retry chain or flight already owns this sign-out:
          // joining/upgrading it is enough, no duplicate toast or
          // backoff reset. Each attempt re-checks banned fresh.
          if (bannedRetryTimer && bannedRetryUid === uidB) return;
          if (!(signOutFlight && signOutFlight.uid === uidB)) toast('هذا الحساب محظور من اللعب');
          await signOutClean({ force: true }); // banned: no cancel
        }
      };
      bannedRef = db.ref(`players/${uidB}/banned`);
      bannedRef.on('value', onBannedSnap, () => {});
      bannedUidRef = db.ref(`bannedUids/${uidB}`);
      bannedUidRef.on('value', onBannedSnap, () => {});
      // Round11: hydrate streak + Golden best from server stats on
      // sign-in (uid/gen guarded inside), not only after a Daily.
      fetchServerStats(uidB, gen0).catch(() => {});
    }
    if (u) retryPendingRecord().catch(() => {});
    // Round10: retry any persisted username-claim release for this
    // account (old name after a rename, held/rolled-back new name).
    if (u) retryPendingClaimReleases(u.uid).catch(() => {});
    if (stale()) return;
    setGate(!u || isProvisionalGuest(u));
    if (!u) {
      renderAuthBar();
      // Rolled-back provisional guest: restore the username step
      // with the typed name preserved (round11).
      if (pendingGuestRestoreName) {
        showGuestStep(pendingGuestRestoreName);
        pendingGuestRestoreName = '';
      }
    }
    if (!u) clearUserLocalState();
    paintAccountAvatar();
    renderGoldenLeaderboard();
    if (window.SullamGame && window.SullamGame.updateDailyCard) window.SullamGame.updateDailyCard();
    if (u) {
      const uidA = u.uid;
      const avatarGenA = avatarRenderGen;
      // Fetch totalFound alongside so a locked stored avatar falls
      // back to the highest unlocked one instead of being displayed.
      // Each read fails independently: if stats are unavailable we
      // keep the stored avatar for now (profile load re-validates)
      // rather than blanking a possibly legit avatar on a stall.
      Promise.all([
        db.ref(`players/${uidA}/avatar`).once('value').catch(() => null),
        db.ref(`players/${uidA}/stats/totalFound`).once('value').catch(() => null),
      ]).then(([snap, foundSnap]) => {
        if (!snap) return;
        if (!user || user.uid !== uidA || avatarGenA !== avatarRenderGen) return; // a newer render/save already painted (v117)
        const av = snap.val() || '';
        currentAvatar = foundSnap
          ? validatedAvatar(av, foundSnap.val())
          : (avatarNeed(av) !== null ? av : '');
        window.__sullamAvatar = currentAvatar;
        paintAccountAvatar();
      }).catch(() => {});
    }
    if (u) {
      const uidC = u.uid;
      try {
        const lockSnap = await withTimeout(db.ref(`players/${uidC}/dailyLock`).once('value'), 10000, 'daily lock');
        const lock = lockSnap.val();
        if (user && user.uid === uidC && lock && lock.windowId) {
          // v137 lock merge: the RTDB lock has no resultToken/lbName
          // (rules strip them); preserve this device's same-window
          // token + recorded/submitted flags instead of clobbering.
          // v139: prevLocal captured before the delete above, and
          // only merged when its uid stamp matches this account
          // (legacy unstamped records merge only if no switch happened).
          const prevLocal = (prevLocalDaily && (prevLocalDaily.uid === uidC
            || (!prevLocalDaily.uid && (!prevUidAtCapture || prevUidAtCapture === uidC))))
            ? prevLocalDaily : null;
          // Stale-lock guard: a server lock from an OLDER window
          // (saveDailyLock failed that day, or this device already
          // finished a newer Daily) must never overwrite the newer
          // local record — that erased today's completion/token and
          // reopened the attempt. Re-read fresh: a newer record may
          // also have been written while the lock fetch was in
          // flight. Window ids are YYYY-MM-DD-N, so string order is
          // chronological order.
          let freshLocal = null;
          try { freshLocal = JSON.parse(localStorage.getItem('sullam_daily') || 'null'); } catch (e) {}
          const freshMatched = (freshLocal && (freshLocal.uid === uidC
            || (!freshLocal.uid && (!prevUidAtCapture || prevUidAtCapture === uidC))))
            ? freshLocal : null;
          const validWindow = (r) => Boolean(r && /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(r.windowId || '')));
          const localNewer = [freshMatched, prevLocal]
            .filter((r) => validWindow(r)
              && (!validWindow(lock) || String(r.windowId) > String(lock.windowId)))
            .sort((a, b) => String(b.windowId).localeCompare(String(a.windowId)))[0] || null;
          if (localNewer) {
            // Keep the newer local record. Restore it only if the
            // account-switch clear deleted it from storage; if the
            // fresh record is already the newer one, leave storage
            // exactly as that record left it.
            if (!freshMatched || freshMatched.windowId !== localNewer.windowId) {
              try { localStorage.setItem('sullam_daily', JSON.stringify(localNewer)); } catch (e) {}
            }
          } else {
            const merged = { ...lock, uid: uidC };
            // Merge same-window token/flags from BOTH local records:
            // prevLocal (captured at auth event) and freshMatched
            // (re-read after the lock fetch — a record written while
            // the fetch was in flight, e.g. the Daily just finished
            // in another tab, carries the newest token/flags and
            // must not be clobbered by the tokenless server lock).
            // Fresh wins on token/lb fields; flags OR together.
            for (const local of [prevLocal, freshMatched]) {
              if (!local || local.windowId !== lock.windowId) continue;
              if (local.resultToken) merged.resultToken = local.resultToken;
              merged.recorded = Boolean(merged.recorded || local.recorded);
              merged.submittedLb = Boolean(merged.submittedLb || local.submittedLb);
              if (local.lbBoard) merged.lbBoard = local.lbBoard;
              if (local.lbEntryId) merged.lbEntryId = local.lbEntryId;
              if (local.lbName) merged.lbName = local.lbName;
            }
            localStorage.setItem('sullam_daily', JSON.stringify(merged));
          }
        } else if (prevLocalDaily && prevLocalDaily.uid && prevLocalDaily.uid !== uidC) {
          // Another account's record — but only delete what is still
          // that record; a fresh record for THIS account written
          // during the lock fetch must survive.
          try {
            const cur = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
            if (!cur || (cur.uid && cur.uid !== uidC)) localStorage.removeItem('sullam_daily');
          } catch (e) {}
        }
        if (user && user.uid === uidC && window.SullamGame && window.SullamGame.updateDailyCard) {
          window.SullamGame.updateDailyCard(); // card was painted before the lock merge/keep above
        }
      } catch (e) {}
      if (!user || user.uid !== uidC || stale()) return;
      if (window.SullamGame) window.SullamGame.setPlayerName(safeDisplayName(u));
      db.ref(`players/${uidC}`).update({
        // v137: only write name from a real displayName — writing the
        // لاعب fallback would clobber the claimed profile name.
        // Only a real (non-fallback) name: writing لاعب for an
        // invalid legacy displayName is rules-rejected and failed
        // the whole email/provider/photo/lastSeen sync update.
        ...(u.displayName && safeDisplayName(u) !== 'لاعب'
          ? { name: safeDisplayName(u) } : {}),
        email: isLegacyGuestPin(u) ? '' : (u.email || ''),
        provider: u.isAnonymous ? 'guest' : (isLegacyGuestPin(u) ? 'guest-pin' : ((u.providerData[0] || {}).providerId || 'email')),
        photo: safePhoto(u.photoURL),
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
      }).catch(() => {});
    }
  });


  /* ---------- Profile, stats, golden leaderboard, share, install ---------- */
  let deferredInstall = null;
  const isStandaloneApp = () => Boolean(
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || window.navigator.standalone);
  // Platform-specific install instructions (round11): iOS has no
  // install prompt, Android/desktop use the browser menu.
  function installInstructions() {
    const ua = navigator.userAgent || '';
    const en = isEn();
    if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
      return en ? 'Tap Share, then "Add to Home Screen" to install Sullam.'
        : 'اضغط زر المشاركة وبعدين «إضافة إلى الشاشة الرئيسية» حتى تثبت سُلَّم.';
    }
    if (/android/i.test(ua)) {
      return en ? 'Open the browser menu (⋮) and choose "Install app" / "Add to Home screen".'
        : 'افتح قائمة المتصفح (⋮) واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
    }
    return en ? 'Use your browser menu / address-bar install icon to install Sullam.'
      : 'من قائمة المتصفح أو أيقونة التثبيت بشريط العنوان اختر «تثبيت التطبيق».';
  }
  let installInFlight = null;
  async function runInstallPrompt() {
    if (installInFlight) return installInFlight; // single-flight: prompt() twice throws
    installInFlight = (async () => {
      if (isStandaloneApp()) { toast(L('اللعبة مثبّتة أصلاً على جهازك', 'The game is already installed on your device')); return; }
      if (!deferredInstall) { toast(installInstructions()); return; }
      const promptEvent = deferredInstall;
      deferredInstall = null; // consumed even if prompt() throws
      try {
        promptEvent.prompt();
        await promptEvent.userChoice;
      } catch (e) {
        toast(installInstructions());
      } finally {
        syncInstallBtn();
      }
    })();
    try { return await installInFlight; }
    finally { installInFlight = null; }
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  // Service worker registration/update lives in js/theme-init.js.

  const serverNowMs = () => Date.now() + Math.max(-2 * 86400000, Math.min(2 * 86400000,
    Number(window.SullamGame && window.SullamGame.getServerClockOffset
      ? window.SullamGame.getServerClockOffset() : 0) || 0));
  function todayKey() {
    return new Date(serverNowMs() + 3 * 3600000).toISOString().slice(0, 10); // Baghdad = UTC+3, no DST
  }

  // ISO week (Mon-start) of the Baghdad date, e.g. 2026-W52. Both the
  // weekly-board write and read use this so timezones cannot split boards.
  function baghdadWeekKey() {
    const [y, m, d] = todayKey().split('-').map(Number);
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

  function challengeWindowId() {
    // 24-hour Daily: one window per Baghdad day, id keeps the -0 suffix
    // so existing RTDB rules/regexes for window ids stay valid.
    const baghdad = new Date(serverNowMs() + 3 * 3600 * 1000);
    const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth() + 1).padStart(2, '0')}-${String(baghdad.getUTCDate()).padStart(2, '0')}`;
    return `${date}-0`;
  }


  // Server-side recording (v106): the verifier consumes the signed result
  // token and writes stats/boards itself. record_busy = the twin call
  // (recordResult vs challenge submit) holds the lease; wait and re-ask,
  // the second call then sees done/already instead of double-writing.
  async function serverRecord(token) { // v137: no client streak — server computes it
    // Local XP total rides along for stats.xp max-sync (rounds12-20).
    let xpClaim = 0;
    try {
      const ret = window.SullamRetention;
      if (ret && ret.getState) xpClaim = Number(ret.getState().xp) || 0;
    } catch (e) {}
    for (let attempt = 0; ; attempt++) {
      try { return await window.SullamVerifier.record(token, xpClaim); }
      catch (e) {
        if (e && e.code === 'record_busy' && attempt < 4) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        throw e;
      }
    }
  }
  // Round11: adopt streak fields from a players/<uid>/stats object
  // (auth fetch + profile load share this), and hydrate the Golden
  // best uid-scoped so a fresh device shows the real best.
  function syncStatsToClient(uid0, st) {
    if (!st || typeof st !== 'object') return;
    if (Number.isFinite(Number(st.dailyStreak)) || Number.isFinite(Number(st.xp))) {
      syncRetentionStreak({
        streak: st.dailyStreak,
        dailyBestStreak: st.dailyBestStreak,
        dailyFreezes: st.dailyFreezes,
        lastDailyDate: st.lastDailyDate,
        xp: st.xp,
        statsGames: st.games,
      });
    }
    const bestGolden = Math.max(0, Math.min(600, Math.round(Number(st.bestGolden) || 0)));
    if (bestGolden > 0) {
      if (window.SullamGame && window.SullamGame.hydrateSpeedBest) {
        window.SullamGame.hydrateSpeedBest(uid0, bestGolden);
      } else {
        try {
          const k = `sullam_speed_best:${uid0}`;
          const prev = JSON.parse(localStorage.getItem(k) || 'null');
          if (!prev || bestGolden > (Number(prev.score) || 0)) {
            localStorage.setItem(k, JSON.stringify({ score: bestGolden, found: 0, total: 0, timeLeft: 0, won: false, updatedAt: Date.now() }));
          }
        } catch (e) {}
      }
    }
  }
  async function fetchServerStats(uid0, gen0) {
    const snap = await withTimeout(db.ref(`players/${uid0}/stats`).once('value'), 10000, 'stats fetch');
    if (!user || user.uid !== uid0 || gen0 !== authGen) return; // uid/gen guard
    syncStatsToClient(uid0, snap.val() || {});
  }
  // v137: adopt the server-computed streak into local retention.
  function syncRetentionStreak(resp) {
    try {
      if (window.SullamRetention && window.SullamRetention.syncServerStreak) {
        window.SullamRetention.syncServerStreak(resp);
      }
    } catch (e) {}
  }

  // Pending-record slots are keyed per uid+round (v119): one failed
  // result no longer overwrites another, and a success clears only its
  // own slot. Legacy single-slot key is migrated on retry.
  const pendingRecordKey = (uid, roundId, mode) =>
    `sullam_pending_record:${uid}:${roundId || mode || 'result'}`;
  let pendingRetryTimer = null;
  // v139: a queued record retries on a timer too, not only on
  // sign-in/online/focus — a tab left open on a flaky connection
  // must not hold the result until the token is long dead.
  function schedulePendingRetry() {
    if (pendingRetryTimer) return;
    pendingRetryTimer = setTimeout(() => {
      pendingRetryTimer = null;
      retryPendingRecord().catch(() => {});
    }, 90_000);
  }
  function savePendingRecord(entry) {
    try { localStorage.setItem(pendingRecordKey(entry.uid, entry.roundId, entry.mode), JSON.stringify(entry)); } catch (e) {}
    schedulePendingRetry();
  }
  function clearPendingRecord(uid, roundId, mode) {
    try { localStorage.removeItem(pendingRecordKey(uid, roundId, mode)); } catch (e) {}
  }

  // Queue (or re-queue) a pending record under its OWNER uid,
  // preserving the original queue time (pendingAt from the retry
  // loop, else any existing slot's at) so the 7-day window actually
  // expires instead of resetting on every failed retry. Past the
  // cap the slot is cleared and false returned. Round9: this runs
  // even when the account switched/signed out mid-attempt — the
  // retry loop removed the slot before attempting, and a first
  // attempt in flight at sign-out has no slot yet; either way the
  // result must land back under uid0, never be dropped.
  // Discard tombstone (app.js markRoundDiscarded): a discarded
  // result must never be re-queued/recorded by an in-flight
  // failure landing after the Discard in another tab.
  function isDiscardedRound(uid0, roundId) {
    if (!uid0 || !roundId) return false;
    try {
      const list = JSON.parse(localStorage.getItem(`sullam_finish_discarded:${uid0}`) || '[]');
      return Array.isArray(list) && list.some((d) => d && d.roundId === roundId);
    } catch (e) { return false; }
  }
  function queuePendingRecord(uid0, mode, score, found, roundId, windowId, token, pendingAt) {
    if (isDiscardedRound(uid0, roundId)) {
      clearPendingRecord(uid0, roundId, mode);
      return false;
    }
    let at = Number(pendingAt) || 0;
    if (!at) {
      try {
        const prev = JSON.parse(localStorage.getItem(pendingRecordKey(uid0, roundId, mode)) || 'null');
        if (prev && Number(prev.at)) at = Number(prev.at);
      } catch (e) {}
    }
    if (!at) at = Date.now();
    if (Date.now() - at > 7 * 86400000) { clearPendingRecord(uid0, roundId, mode); return false; }
    savePendingRecord({ uid: uid0, mode, score, found, roundId: roundId || '', windowId: windowId || '', token, at });
    return true;
  }

  async function recordResult(mode, score, found, roundId, opts = {}) {
    // v135: server-token recording ONLY. Legacy direct client writes to
    // stats/boards deleted (forgeable + double-count on partial failure;
    // live rules deny them anyway). No token / server failure = queue a
    // token retry, never write directly.
    if (!user) { toast(L('سجل دخولك حتى تنحفظ نتيجتك', 'Sign in so your result is saved')); return false; }
    const uid0 = user.uid;
    if (!opts.token || !window.SullamVerifier || !window.SullamVerifier.record) return false;
    try {
      const resp = await serverRecord(opts.token);
      if (resp && resp.ok) {
        // Recorded server-side even if the account switched while
        // the call was in flight: clear the OWNER's slot either
        // way, but paint/toast only for the still-signed-in owner.
        clearPendingRecord(uid0, roundId, mode);
        invalidateBoardCache(); // own new row must show on next board read
        if (!user || user.uid !== uid0) return false;
        syncRetentionStreak(resp); // v137 streak (daily) + xp max-adopt (all modes)
        const newly = resp.already ? [] : AVATARS.filter(([, need]) => need > (resp.prevFound || 0) / 10 && need <= (resp.newFound || 0) / 10);
        if (newly.length) { const [src, , nm] = newly[newly.length - 1]; setTimeout(() => { if (user && user.uid === uid0) showUnlockPopup(src, nm); }, 900); }
        renderGoldenLeaderboard();
        const drawer = $('profile-drawer');
        if (drawer && !drawer.classList.contains('hidden')) renderProfile();
        return true;
      }
      // Non-ok response is a failure like any other: keep the
      // result queued under its owner (a pending-retry attempt
      // already removed its slot before trying).
      queuePendingRecord(uid0, mode, score, found, roundId, opts.windowId || '', opts.token, opts.pendingAt);
      if (user && user.uid === uid0 && !opts.fromPendingRetry) {
        toast(L('نتيجتك محفوظة على جهازك — بنعيد حفظها تلقائياً من يرجع الاتصال. لا تسجل خروجك', 'Your result is saved on this device — we will retry automatically when the connection returns. Do not sign out'));
      }
      return false;
    } catch (e) {
      const switched = !user || user.uid !== uid0;
      // Banned: existing semantics kept — no re-queue, so a banned
      // uid's result does not retry forever (a slot the retry loop
      // removed stays removed).
      if (e && (e.code === 'banned' || e.code === 'player_deleted')) {
        // Permanent: never re-queue (player_deleted used to retry
        // for 7 days with a misleading sign-in toast).
        clearPendingRecord(uid0, roundId, mode);
        if (e.code === 'player_deleted' && !switched) {
          toast(L('تعذر حفظ النتيجة لأن الحساب ما عاد موجود', 'The result could not be saved because the account no longer exists'));
        }
        return false;
      }
      // bad_token = expired/invalid result token (verifyResult
      // rejects exp too); the token itself can never succeed on
      // retry. Round9: ANY mode with a roundId is recoverable —
      // app.js re-finishes the stored roundId directly (worker
      // keeps finished rounds 7d for re-mint) and records with the
      // fresh token, for solo/speed as well as Daily. Keep/re-save
      // the slot first (original at preserved, 7-day cap; the
      // successful recovered record clears it), then dispatch the
      // recovery event. Only a roundId-less result (Daily keeps
      // its same-window resume fallback) or a >7-day slot clears.
      // If the account switched mid-attempt the slot is still kept
      // under uid0 but no event fires under the new account — the
      // retry on uid0's next sign-in re-hits bad_token and
      // dispatches then.
      if (e && (e.code === 'bad_token' || e.code === 'expired' || e.code === 'token_expired')) {
        const recoverable = Boolean(roundId)
          || (mode === 'daily' && opts.windowId && opts.windowId === challengeWindowId());
        if (!recoverable) { clearPendingRecord(uid0, roundId, mode); return false; }
        const kept = queuePendingRecord(uid0, mode, score, found, roundId, opts.windowId || '', opts.token, opts.pendingAt);
        if (kept && !switched) {
          try { window.dispatchEvent(new CustomEvent('sullam:bad-token', { detail: { mode, roundId: roundId || '', windowId: opts.windowId || '', score, found, uid: uid0 } })); } catch (e2) {}
        }
        return false;
      }
      // Any other failure (network, record_unavailable): queue the
      // token retry under the owner uid, switch or not; toast only
      // the still-signed-in owner.
      queuePendingRecord(uid0, mode, score, found, roundId, opts.windowId || '', opts.token, opts.pendingAt);
      if (!switched) toast(L('نتيجتك محفوظة على جهازك — بنعيد حفظها تلقائياً من يرجع الاتصال. لا تسجل خروجك', 'Your result is saved on this device — we will retry automatically when the connection returns. Do not sign out'));
      return false;
    }
  }
  let pendingRetryInFlight = false;
  async function retryPendingRecord() {
    if (!user) return;
    if (pendingRetryInFlight) { schedulePendingRetry(); return; }
    pendingRetryInFlight = true;
    try {
      // Cross-tab single-flight where Web Locks exist: two tabs
      // retrying one slot resurrect it and re-fire the unlock popup.
      if (navigator.locks && navigator.locks.request) {
        await navigator.locks.request('sullam-pending-record', { ifAvailable: true },
          async (lock) => {
            // Lock held elsewhere: reschedule — if that tab dies
            // mid-retry, this tab must still re-check on a timer.
            if (lock) await retryPendingRecordInner();
            else schedulePendingRetry();
          });
      } else await retryPendingRecordInner();
    } finally { pendingRetryInFlight = false; }
  }
  async function retryPendingRecordInner() {
    if (!user) return;
    // Migrate the legacy single slot into its keyed slot (whoever it
    // belongs to) so it is not lost or overwritten.
    try {
      const legacy = JSON.parse(localStorage.getItem('sullam_pending_record') || 'null');
      if (legacy && legacy.uid) savePendingRecord(legacy);
      if (legacy) localStorage.removeItem('sullam_pending_record');
    } catch (e) {}
    const keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('sullam_pending_record:')) keys.push(k);
      }
    } catch (e) {}
    for (const key of keys) {
      if (!user) return; // signed out mid-retry: leave the rest queued
      let pending = null;
      try { pending = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
      if (!pending || pending.uid !== user.uid) continue;
      if (isDiscardedRound(pending.uid, pending.roundId || '')) {
        try { localStorage.removeItem(key); } catch (e) {}
        continue;
      }
      if (Date.now() - (Number(pending.at) || 0) > 7 * 86400000) {
        try { localStorage.removeItem(key); } catch (e) {}
        continue;
      }
      // Slot STAYS during the attempt: tab death mid-retry must not
      // lose the result. Success/banned/dead clear it in
      // recordResult; failure re-queues the same slot.
      const ok = await recordResult(pending.mode, pending.score, pending.found, pending.roundId, { token: pending.token || '', windowId: pending.windowId || '', pendingAt: Number(pending.at) || 0, fromPendingRetry: true });
      if (ok && pending.mode === 'daily') {
        // v137: server record includes the challenge step, so a
        // queued Daily that finally lands is recorded + submitted.
        try {
          const done = JSON.parse(localStorage.getItem('sullam_daily') || 'null');
          if (done && (!pending.windowId || done.windowId === pending.windowId)) {
            const updated = { ...done, recorded: true, submittedLb: true, lbBoard: 'challenge' };
            localStorage.setItem('sullam_daily', JSON.stringify(updated));
            saveDailyLock(updated);
          }
        } catch (e) {}
      }
      if (!ok) schedulePendingRetry(); // v139 keep the timer chain alive
      if (ok && pending.roundId) {
        try {
          try { localStorage.removeItem('sullam_recorded_rounds'); } catch (e) {} // legacy shared list (v116)
          const recKey = `sullam_recorded_rounds:${pending.uid}`;
          const recorded = JSON.parse(localStorage.getItem(recKey) || '[]');
          if (!recorded.includes(pending.roundId)) localStorage.setItem(recKey, JSON.stringify([...recorded, pending.roundId].slice(-50)));
        } catch (e) {}
      }
    }
  }

  const resendInFlight = new Map(); // uid -> promise (rounds12-20)
  // Unsaved username typed in the profile drawer, per uid, kept
  // across close/reopen (in-memory only): uid -> { value, base },
  // where base is the displayName it was typed against, so a draft
  // is dropped instead of restored over a rename made elsewhere.
  const profileNameDrafts = new Map();
  async function renderProfile() {
    const body = $('profile-body');
    if (!body) return;
    const renderGen = ++profileLoadGen; // only the newest render may paint its async load
    avatarRenderGen += 1; // discard avatar loads started before this open (unsaved-pick guard, v116)
    const avatarGenAtOpen = avatarRenderGen;
    // Pending avatar pick is per-open (v116): an unsaved pick from a
    // previous drawer open must not silently apply on the next save
    // (even a name-only save) or paint the header before saving.
    window.__sullamAvatar = currentAvatar;
    paintAccountAvatar();
    if (!user) {
      body.innerHTML = `<p class="text-sm mb-4">${L('أنت غير مسجل دخول.', 'You are not signed in.')}</p>`;
      const btn = document.createElement('button');
      btn.className = 'sketch-btn btn-blue w-full py-2.5 text-sm';
      btn.textContent = L('تسجيل الدخول', 'Sign in');
      btn.addEventListener('click', () => {
        $('profile-drawer').classList.add('hidden');
        setGate(true);
        renderAuthBar();
      });
      body.appendChild(btn);
      return;
    }
    const name = safeDisplayName(user); // header fallback only; the name FIELD starts empty for a fresh profile (v139), never prefilled with the reserved لاعب fallback
    // Name field prefill is NOT truncated to 18: a legacy displayName
    // longer than today's limit must show in full (maxlength only
    // caps typing), or an avatar-only save silently renamed the
    // player to the truncated value. saveProfileInner treats that
    // unchanged long name as no rename at all.
    body.innerHTML = `
      <div class="flex items-center gap-3 mb-4">
        ${'<div id="profile-avatar-circle" class="w-14 h-14 rounded-full border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center text-3xl font-bold overflow-hidden shrink-0">' + (currentAvatar && currentAvatar.startsWith('assets/') ? `<img src="${esc(currentAvatar)}" class="w-full h-full object-cover rounded-full" alt="" />` : (!currentAvatar && safePhoto(user.photoURL)) ? `<img src="${esc(safePhoto(user.photoURL))}" class="w-full h-full object-cover rounded-full" alt="" />` : esc(currentAvatar || firstGrapheme(name))) + '</div>'}
        <div>
          <p class="font-bold i18n-skip" dir="auto"><bdi>${esc(name)}</bdi></p>
          <p class="text-xs text-[var(--ink-muted)]" dir="${(user.isAnonymous || isLegacyGuestPin(user) || !user.email) ? (isEn() ? 'ltr' : 'rtl') : 'ltr'}">${esc((user.isAnonymous || isLegacyGuestPin(user)) ? L('حساب ضيف', 'Guest account') : (user.email || L('حساب ضيف', 'Guest account')))}</p>
        </div>
      </div>
      <div id="profile-stats" class="sketch-soft p-3.5 mb-4 text-sm">${L('جارٍ تحميل تقدمك…', 'Loading your progress…')}</div>
      ${(user.email && !user.emailVerified && !user.isAnonymous && !isLegacyGuestPin(user)) ? '<div class="sketch-soft p-3.5 mb-4 text-sm"><p class="mb-2">إيميلك بعد ما تأكد — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم. شيّك السبام إذا ما وصلك الرابط.</p><button id="btn-resend-verify" class="sketch-btn btn-blue w-full py-2 text-xs">إعادة إرسال رابط التأكيد</button></div>' : ''}
      <label class="text-xs font-bold block mb-1" for="profile-name">${L('اسم المستخدم (username)', 'Username')}</label>
      <p id="profile-name-hint" class="text-[11px] text-[var(--ink-muted)] mb-1">${L('2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات. تغييره يحرر اسمك القديم وممكن شخص ثاني ياخذه.', '2 to 18 letters/numbers, starting with an Arabic or English letter, no spaces or symbols. Changing it releases your old username for others to claim.')}</p>
      <input id="profile-name" type="text" aria-describedby="profile-name-hint" maxlength="18" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${L('اختر username خاص بيك', 'Pick your own username')}" value="${esc(user.displayName ? cleanName(user.displayName) : '')}" class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm mb-2 focus:outline-none focus:ring-2" />
      <p id="avatar-picker-label" class="text-xs font-bold block mb-1">${L('الأفاتار — كل 10 إجابات صحيحة = نقطة أفاتار', 'Avatar — every 10 correct answers = 1 avatar point')}</p>
      <div id="avatar-picker" role="group" aria-labelledby="avatar-picker-label" aria-describedby="avatar-hint" class="flex flex-wrap gap-2 mb-1"></div>
      <p id="avatar-hint" class="text-xs text-[var(--ink-muted)] mb-1"></p>
      <div id="avatar-progress-track" role="progressbar" aria-labelledby="avatar-picker-label" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" class="h-2 rounded-full bg-[var(--bg-paper)] border border-[var(--border)] overflow-hidden mb-3"><div id="avatar-progress" class="h-full rounded-full" style="width:0%;background:var(--accent)"></div></div>
      <button id="btn-save-profile" class="sketch-btn btn-blue w-full py-2.5 text-sm mb-2">${L('حفظ التعديلات', 'Save changes')}</button>
      <button id="btn-install-app" class="sketch-btn btn-paper w-full py-2.5 text-sm mb-2">${L('تثبيت اللعبة كتطبيق', 'Install as app')}</button>
      <button id="btn-share-game" class="sketch-btn btn-paper w-full py-2.5 text-sm mb-2">${L('مشاركة اللعبة / دعوة صديق', 'Share game / invite a friend')}</button>
      <a href="https://youtube.com/@ayadiino" target="_blank" rel="noopener" class="sketch-btn btn-yt w-full py-2.5 text-sm mb-2 flex items-center justify-center">${L('قناة Ayadiino على يوتيوب', 'Ayadiino on YouTube')}</a>
      <button id="btn-profile-logout" class="sketch-btn btn-red w-full py-2.5 text-sm">${L('تسجيل خروج', 'Sign out')}</button>`;
    const resendBtn = $('btn-resend-verify');
    if (resendBtn) {
      if (user && resendInFlight.has(user.uid)) resendBtn.disabled = true;
      resendBtn.addEventListener('click', async () => {
        if (!user || user.isAnonymous || isLegacyGuestPin(user)) return;
        const uid0 = user.uid;
        if (resendInFlight.has(uid0)) return; // one send per account
        const cooldownKey = `verify:${uid0}`;
        // Claim before refresh/send (v157), cross-tab atomic: the
        // refresh window used to let another tab send in parallel.
        const mailClaim = await claimMailCooldown(cooldownKey);
        if (!mailClaim) {
          toast(L('انرسل رابط قبل شوية — شيّك إيميلك والسبام، وانتظر دقيقة قبل ما تطلب واحد ثاني', 'A link was sent recently — check your inbox and spam, and wait a minute before requesting another'));
          return;
        }
        // Verified elsewhere since the banner painted? Refresh
        // before sending a redundant link. Already-verified is a
        // definitive non-send: release the claim.
        if (await refreshRegistered()) {
          clearMailCooldown(cooldownKey, mailClaim);
          toast(L('إيميلك مؤكد أصلاً — تقدر تلعب تحدي اليوم', 'Your email is already verified — you can play the Daily Challenge'));
          if (user && user.uid === uid0) renderProfile();
          return;
        }
        if (!user || user.uid !== uid0 || resendInFlight.has(uid0)) {
          clearMailCooldown(cooldownKey, mailClaim); // definitive non-send
          return;
        }
        const u0 = user;
        resendBtn.disabled = true;
        applyAuthLanguage();
        const rawSend = u0.sendEmailVerification(authActionSettings());
        resendInFlight.set(uid0, rawSend); // guard until the SEND settles, not the timeout race
        rawSend.then(() => { if (resendInFlight.get(uid0) === rawSend) resendInFlight.delete(uid0); },
                     () => { if (resendInFlight.get(uid0) === rawSend) resendInFlight.delete(uid0); });
        try {
          await withTimeout(rawSend, 10000, 'verification email');
          toast(L('انرسل رابط التأكيد لإيميلك — شيّك السبام إذا ما وصلك', 'Verification link sent — check spam if it does not arrive'));
        } catch (e) {
          const code = String((e && e.code) || '');
          if (code.includes('timeout') || code.includes('network')) {
            toast(L('ممكن الرابط انرسل أصلاً — شيّك إيميلك والسبام قبل ما تطلب واحد ثاني', 'The link may already have been sent — check your inbox and spam before requesting another'));
          } else {
            if (isDefinitiveMailNonSend(e)
                || code.includes('user-not-found')) {
              clearMailCooldown(cooldownKey, mailClaim);
            }
            // Resend path only: user-not-found here means the signed-in
            // account is gone, not a wrong email/password (authErrorText's
            // enumeration-safe sign-in copy would mislead).
            toast(code.includes('user-not-found')
              ? L('انتهت جلستك — سجل دخولك مرة ثانية', 'Your session has expired — sign in again')
              : authErrorText(e));
          }
        } finally {
          const live = $('btn-resend-verify');
          if (live && user && user.uid === uid0 && !resendInFlight.has(uid0)) live.disabled = false;
        }
      });
    }
    $('btn-save-profile').addEventListener('click', async (ev) => {
      const saveBtn = ev.currentTarget;
      if (saveBtn.disabled || !user) return;
      // Rename mutex (round8): one save at a time (a re-rendered
      // drawer must not start a second rename over the first), and
      // no save may start while a sign-out for this uid is running
      // — sign-out waits for the save that is already in flight.
      if (profileSaveFlight && profileSaveFlight.uid === user.uid) { toast(L('جاري حفظ تعديلاتك… انتظر لحظة', 'Saving your changes… wait a moment')); return; }
      if (signOutFlight && signOutFlight.uid === user.uid) { toast(L('جاري تسجيل الخروج — ما ينحفظ تعديل هسه', 'Signing out — changes cannot be saved right now')); return; }
      // A timed-out sign-out may still land: starting a rename now
      // could claim names under a session about to die.
      if (unsettledSignOuts.has(user.uid)) { toast(L('جاري تسجيل الخروج — ما ينحفظ تعديل هسه', 'Signing out — changes cannot be saved right now')); return; }
      saveBtn.disabled = true;
      const flight = { uid: user.uid, promise: null, lockState: 'queued' };
      profileSaveFlight = flight;
      flight.promise = (async () => {
        // Cross-tab auth lock (v157): rename serialised against
        // provisioning/pending-release/sign-out in other tabs.
        // The finally below runs after the lock releases, so its
        // pending-release retry queues normally instead of nesting.
        try {
          await withAuthLock(async () => {
            flight.lockState = 'held';
            await saveProfileInner();
          }, {
            onWait: () => toast(L('جاري إنهاء عملية حساب من تبويب ثاني… انتظر لحظة',
              'Finishing an account operation in another tab… wait a moment')),
          });
        } catch (e) { /* saveProfileInner toasts its own failures */ }
        finally {
          flight.lockState = 'done';
          saveBtn.disabled = false;
          if (flight.avatarRec) avatarWritersInFlight -= 1;
          if (profileSaveFlight === flight) profileSaveFlight = null;
          // Round10: next-save retry of persisted claim releases
          // (this save's old/held name, or an earlier one). Runs
          // after the save flight clears so it cannot race a claim;
          // sign-out waits for it via pendingReleaseFlight.
          retryPendingClaimReleases(flight.uid).catch(() => {});
        }
      })();
      await flight.promise;
    });
    async function saveProfileInner() {
      const uid0 = user.uid;
      // Legacy displayName longer than today's 18-char limit, left
      // exactly as prefilled: NOT a rename. An avatar-only save must
      // not truncate/claim/rewrite it (the worker claim would reject
      // the long key anyway); only an edited field is a rename, and
      // it must then satisfy the current limit.
      const fieldName = cleanName($('profile-name').value);
      const currentName = cleanName(user.displayName || '');
      const unchangedLongName = currentName.length > 18 && fieldName === currentName;
      // No 18-char truncation here either: an edited field still over
      // the limit must fail validation below, not silently save its
      // first 18 chars as a rename the player never typed.
      const newName = unchangedLongName ? currentName : fieldName;
      const rawAvatar = window.__sullamAvatar || '';
      const newAvatar = avatarNeed(rawAvatar) !== null ? rawAvatar : '';
      if (!newName) { toast(L('اكتب اسم صحيح', 'Enter a valid name')); return; }
      const key = usernameKey(newName);
      const oldKey = usernameKey(user.displayName || '');
      // Round11: profile rename shares the guest username validator
      // (no spaces/punctuation/numeric-only; reserved/offensive
      // rejected with no legacy exception — v139; the unchanged
      // long name above is not a rename, so it is not re-validated).
      const invalidName = unchangedLongName ? '' : validateUsername(newName);
      if (invalidName) {
        toast(invalidName);
        const pn = $('profile-name');
        if (pn) { pn.setAttribute('aria-invalid', 'true'); try { pn.focus(); } catch (e) {} }
        return;
      }
      // Avatar writer generation (round8): taken at save-click time
      // (validation above is synchronous) only when the picked
      // avatar actually differs — a name-only save must not
      // supersede an unlock-Use click, and vice versa last click wins.
      // Round9: capture whether ANY avatar writer was already in
      // flight at save start — a locked-avatar correction queued
      // behind that writer would overwrite the avatar it just chose
      // (generation equality alone cannot see it: the writer's gen
      // is already inside writerGenAtStart), so the correction is
      // suppressed for this save and a later save/load re-corrects.
      const writerGenAtStart = avatarWriterGen;
      const avatarWriterInFlightAtStart = avatarWritersInFlight > 0;
      const avatarRec = (newAvatar && newAvatar !== currentAvatar) ? beginAvatarWriter(uid0, newAvatar) : null;
      const writerGen = avatarRec ? avatarRec.gen : 0;
      if (avatarRec && profileSaveFlight && profileSaveFlight.uid === uid0) profileSaveFlight.avatarRec = avatarRec;
      let avatarWritten = false;
      let avatarWriteAttempted = false; // sticky: any attempt that included the avatar
      let claimedNew = false;
      let renameStage = 'start'; // v139 rollback stage tracking
      // Round10: which rename steps were ATTEMPTED, so a timeout
      // (unknown outcome — the step may have landed server-side)
      // is never rolled back blindly. See reconcileUnknownRename.
      let claimAttempted = false;
      let profileUpdateAttempted = false;
      let playersWriteAttempted = false;
      const oldDisplayName = user.displayName || '';
      const nameFields = { name: newName, username: newName, usernameKey: key };
      // Validate the avatar on EVERY save, not only when it changed:
      // a locked stored avatar used to ride along unchanged and fail
      // (or corrupt) an otherwise fine name save. A locked avatar no
      // longer blocks the save — the highest unlocked avatar is
      // written instead, which also corrects the stored value. If
      // stats cannot be read, the avatar is simply omitted from the
      // write (stored value untouched) and the name still saves.
      let avatarToWrite = '';
      let effectiveAvatar = currentAvatar;
      let avatarNote = '';
      // Shared success paint/toast (normal save + round10 unknown-
      // outcome reconcile that completed the rename forward).
      const finishSaveSuccess = (oldReleaseFailed) => {
        if (window.SullamGame) window.SullamGame.setPlayerName(newName);
        // Only the latest avatar writer paints/bumps: a save
        // superseded by a later unlock-Use click must not paint its
        // avatar over it or discard the profile load (round8).
        const avatarIsLatest = writerGen
          ? writerGen === avatarWriterGen
          : avatarWriterGen === writerGenAtStart && !avatarWriterInFlightAtStart;
        if (avatarWritten && avatarIsLatest) {
          avatarRenderGen += 1; // avatar part of any in-flight load is stale now
          currentAvatar = effectiveAvatar; window.__sullamAvatar = effectiveAvatar;
          paintAccountAvatar();
        } else if ((writerGen && !avatarIsLatest)
            || (!writerGen && avatarNote === 'locked' && !avatarIsLatest)) {
          avatarNote = 'superseded';
        }
        toast((avatarNote === 'superseded'
          ? 'انحفظ اسمك — والأفاتار اللي اخترته أخيراً هو اللي بقى'
          : avatarNote === 'locked'
            ? 'انحفظت تعديلاتك — أفاتارك السابق كان مقفل، فبدلناه بأعلى أفاتار مفتوح عندك'
            : avatarNote === 'unverified'
              ? 'انحفظ اسمك — بس تعذر تأكيد الأفاتار، فما انحفظ هالمرة'
              : 'انحفظت تعديلات حسابك')
          // Round10: old claim still held after bounded retries —
          // persisted for next sign-in/save, and said out loud.
          + (oldReleaseFailed ? ' — بس اسمك القديم بعد ما تحرر، بنحاول تحريره مرة ثانية' : ''));
        renderProfile();
      };
      // Round10 unknown-outcome barrier for the rename steps
      // (claim / updateProfile / players write): a timeout on both
      // withRetry attempts may mean the step LANDED. Blind rollback
      // then squatted the new claim, or released it while
      // displayName/players already showed the new name (anyone
      // could claim it and impersonate). Instead: re-read the
      // actual state (claim owners, reloaded displayName, players
      // fields) and reconcile to a consistent end state —
      // complete the rename forward (the player's intent) when
      // the new claim is ours/free, roll displayName/players back
      // only when the new claim is verified someone else's, and
      // otherwise leave the new claim HELD (never released) with
      // pending-release entries whose guards only release once
      // displayName and players agree the name is not in use.
      // Returns { outcome: 'forward'|'back'|'held', claimTaken,
      // avatarState: 'written'|'not'|'unknown', oldReleaseFailed }.
      const reconcileUnknownRename = async () => {
        const readVal = async (path) => {
          try {
            const snap = await withTimeout(db.ref(path).once('value'), 5000, 'rename recheck');
            return snap.val();
          } catch (e) { return undefined; } // unknown, not "empty"
        };
        const u0 = user;
        const [claimOwner, oldClaimOwner, pName, pUsername, pKey, pAvatar, displayName] = await Promise.all([
          readVal(`usernames/${key}`),
          (oldKey && oldKey !== key) ? readVal(`usernames/${oldKey}`) : Promise.resolve(undefined),
          readVal(`players/${uid0}/name`),
          readVal(`players/${uid0}/username`),
          readVal(`players/${uid0}/usernameKey`),
          readVal(`players/${uid0}/avatar`),
          (async () => {
            // Local displayName only moves on a confirmed response;
            // reload() is the only way to see a landed-but-lost
            // updateProfile. Not attempted = still the old name.
            if (!profileUpdateAttempted) return oldDisplayName;
            try {
              await withTimeout(u0.reload(), 5000, 'rename recheck');
              return u0.displayName || '';
            } catch (e) { return undefined; }
          })(),
        ]);
        const avatarStateFromRead = () => {
          if (!avatarRec) return 'not';
          if (avatarToWrite && pAvatar === avatarToWrite) return 'written';
          if (pAvatar !== undefined) return 'not';
          return avatarWriteAttempted ? 'unknown' : 'not';
        };
        if (!user || user.uid !== uid0) {
          return { outcome: 'held', claimTaken: false, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
        }
        const playersForward = pKey === key && pName === newName && pUsername === newName;
        const displayForward = displayName === newName;
        if (claimOwner !== undefined && claimOwner !== null && claimOwner !== uid0) {
          // Verified someone else's claim: the new name must not
          // stay on displayName/players. Roll those back to the
          // old name (re-claiming the old key first if it is free)
          // and verify; anything unverifiable stays held.
          const playersBack = pKey !== undefined && pKey !== key && pName !== newName && pUsername !== newName;
          if (displayName === oldDisplayName && playersBack) {
            return { outcome: 'back', claimTaken: true, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
          }
          try {
            if (oldKey && oldKey !== key && oldClaimOwner === null) {
              if (!(await withTimeout(claimUsername(oldKey, uid0), 6000, 'username re-claim'))) throw new Error('old claim taken');
            } else if (oldKey && oldKey !== key && oldClaimOwner !== uid0) {
              throw new Error('old claim unverifiable');
            }
            if (displayName !== oldDisplayName) {
              await withTimeout(u0.updateProfile({ displayName: oldDisplayName }), 6000, 'rename rollback');
            }
            if (!playersBack) {
              const oldFields = oldDisplayName
                ? { name: oldDisplayName, username: oldDisplayName, usernameKey: oldKey }
                : { name: null, username: '', usernameKey: '' };
              await withTimeout(db.ref(`players/${uid0}`).update(oldFields), 6000, 'rename rollback write');
            }
            return { outcome: 'back', claimTaken: true, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
          } catch (e) {
            if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
            return { outcome: 'held', claimTaken: true, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
          }
        }
        // Claim is ours, free, or unreadable: complete forward.
        // The claim transaction itself decides ownership when the
        // read could not; a verified-taken result there means the
        // displayName/players were never moved by this save's
        // later steps only if they still read as the old name —
        // otherwise it is held for a same-name retry to resolve.
        try {
          if (claimOwner !== uid0) {
            claimAttempted = true;
            const claimed = await withTimeout(claimUsername(key, uid0), 6000, 'username claim');
            if (!claimed) {
              const stillBack = displayName === oldDisplayName
                && pKey !== undefined && pKey !== key && pName !== newName && pUsername !== newName;
              if (stillBack) return { outcome: 'back', claimTaken: true, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
              throw new Error('claim taken mid-rename');
            }
            claimedNew = key !== oldKey;
          }
          if (!user || user.uid !== uid0) throw new Error('account switched');
          if (!displayForward) {
            profileUpdateAttempted = true;
            await withTimeout(u0.updateProfile({ displayName: newName }), 6000, 'profile update');
          }
          let avatarState = avatarStateFromRead();
          if (!playersForward || (avatarRec && avatarToWrite && avatarState !== 'written'
              && writerGen === avatarWriterGen)) {
            const writeOnce = async () => {
              const includeAvatar = Boolean(avatarToWrite && (writerGen
                ? writerGen === avatarWriterGen
                : avatarNote === 'locked' && avatarWriterGen === writerGenAtStart && !avatarWriterInFlightAtStart));
              avatarWritten = includeAvatar;
              if (includeAvatar) avatarWriteAttempted = true;
              playersWriteAttempted = true;
              await withTimeout(db.ref(`players/${uid0}`).update(
                includeAvatar ? { ...nameFields, avatar: avatarToWrite } : nameFields),
              6000, 'profile write');
              return includeAvatar;
            };
            const included = (writerGen || avatarToWrite)
              ? await enqueueAvatarWriter(writeOnce) : await writeOnce();
            avatarState = included ? 'written' : avatarStateFromRead();
            if (avatarRec && !included && avatarState === 'written' && !avatarWriteAttempted) avatarState = 'not';
          } else if (avatarRec) {
            avatarWritten = avatarState === 'written';
          }
          renameStage = 'dbWritten';
          forgetPendingClaimRelease(uid0, key); // current name now, never a pending release
          let oldReleaseFailed = false;
          if (oldKey && oldKey !== key) oldReleaseFailed = !(await releaseClaimBounded(oldKey, uid0));
          return { outcome: 'forward', claimTaken: false, avatarState, oldReleaseFailed };
        } catch (e) {
          // Still unresolved: leave the new claim held and persist
          // guarded pending releases for both names. Their guards
          // release a key only once displayName AND players agree
          // it is not in use, so this cannot free a live name; a
          // same-name save retry completes the rename instead.
          rememberPendingClaimRelease(uid0, key);
          if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
          return { outcome: 'held', claimTaken: false, avatarState: avatarStateFromRead(), oldReleaseFailed: false };
        }
      };
      let avatarSuppressed = false;
      try {
        // Stale-drawer re-read (rounds12-20): this drawer may have
        // sat open while another tab/device renamed or changed the
        // avatar. Saving the stale field would silently revert
        // that rename. Re-read first; warn + refresh instead.
        {
          const readVal = async (path) => {
            try {
              const snap = await withTimeout(db.ref(path).once('value'), 5000, 'profile re-read');
              return snap.val();
            } catch (e) { return undefined; } // unknown: proceed as before
          };
          const [serverKey, serverAvatar] = await Promise.all([
            readVal(`players/${uid0}/usernameKey`),
            readVal(`players/${uid0}/avatar`),
          ]);
          if (!user || user.uid !== uid0) { markAvatarWriterDropped(avatarRec); return; }
          if (typeof serverKey === 'string' && serverKey
              && serverKey !== key && serverKey !== oldKey) {
            toast(L('اسمك تغيّر من مكان ثاني — حدّثنا الحقول، راجعها واحفظ مرة ثانية',
              'Your name was changed elsewhere — fields refreshed, review and save again'));
            if (avatarRec) await failAvatarWriter(avatarRec);
            renderProfile();
            return;
          }
          if (typeof serverAvatar === 'string' && serverAvatar
              && avatarNeed(serverAvatar) !== null
              && serverAvatar !== currentAvatar
              && rawAvatar === currentAvatar) {
            // No pick in this drawer, but the avatar changed
            // elsewhere: adopt it, never overwrite with the stale one.
            currentAvatar = serverAvatar;
            window.__sullamAvatar = serverAvatar;
            effectiveAvatar = serverAvatar;
            avatarSuppressed = true;
            paintAccountAvatar();
          }
        }
        if (newAvatar && !avatarSuppressed) {
          try {
            const stSnap = await withRetry(() => db.ref(`players/${uid0}/stats/totalFound`).once('value'), 10000, 'profile stats'); // bare once() hung the save button forever on a stalled network
            if (!user || user.uid !== uid0) { markAvatarWriterDropped(avatarRec); return; }
            avatarToWrite = validatedAvatar(newAvatar, stSnap.val());
            effectiveAvatar = avatarToWrite;
            if (avatarToWrite !== newAvatar) avatarNote = 'locked';
          } catch (eAv) {
            if (!user || user.uid !== uid0) { markAvatarWriterDropped(avatarRec); return; }
            if (newAvatar !== currentAvatar) avatarNote = 'unverified';
          }
        }
        // Validated avatar: if a newer writer supersedes this save
        // and then definitively fails, this save's avatar choice is
        // re-run avatar-only (the name part already saved by then).
        if (avatarRec && avatarToWrite) avatarRec.revive = makeAvatarRevive(avatarRec, avatarToWrite);
        // Round10: a pending-claim-release retry must settle before
        // this save claims (it aborts once this save flight exists,
        // so this only waits out an already-started release and
        // cannot race the claim below).
        if (pendingReleaseFlight && pendingReleaseFlight.uid === uid0
            && pendingReleaseFlight.lockState !== 'queued') {
          try { await pendingReleaseFlight.promise; } catch (e) {}
          if (!user || user.uid !== uid0) { markAvatarWriterDropped(avatarRec); return; }
        }
        // A queued pending flight is waiting for this save's auth
        // lock (v157): never await it here; its display/players
        // guards make its later run safe.
        // v137: the saved name must be CLAIMED by this uid, always.
        // The old derived-name exceptions (email prefix shown in the
        // field, avatar-only save when someone else owned it) let an
        // unclaimed name pose as the player's identity; now a fresh
        // account picks a free username first, then saves. The
        // unchanged legacy long name claims nothing: it is already
        // the player's name and no rename is happening.
        if (!unchangedLongName) {
          claimAttempted = true;
          const claimed = await withRetry(() => claimUsername(key, uid0), 10000, 'username claim');
          if (!user || user.uid !== uid0) {
            markAvatarWriterDropped(avatarRec);
            // Cannot release as the switched-to account (rules deny
            // it and the claim would squat): persist a guarded
            // pending release for this uid's next sign-in/save.
            if (claimed && key !== oldKey) rememberPendingClaimRelease(uid0, key);
            return;
          }
          if (!claimed) {
            toast(L('هذا الاسم مأخوذ، اختر اسم ثاني', 'That name is taken, pick another'));
            if (avatarRec) await failAvatarWriter(avatarRec); // claim failure must not kill an earlier valid writer
            return;
          }
          claimedNew = key !== oldKey;
        }
        renameStage = 'claimed';
        const u0 = user;
        if (!unchangedLongName) {
          profileUpdateAttempted = true;
          await withRetry(() => u0.updateProfile({ displayName: newName }), 10000, 'profile update');
        }
        renameStage = 'profileUpdated';
        if (!user || user.uid !== uid0) {
          markAvatarWriterDropped(avatarRec);
          // Switched mid-rename: guarded pending releases only —
          // they cannot free either name while it is still in use.
          if (!unchangedLongName) rememberPendingClaimRelease(uid0, key);
          if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
          return;
        }
        // Serialised with the unlock-Use avatar write. The avatar
        // is included only if this save is still the latest avatar
        // writer at write time (re-checked per retry); a superseded
        // save still writes its name fields, never the stale avatar.
        const writePlayers = () => withRetry(() => {
          // Writer save: include only while still latest. Name-only
          // save: include only a locked-avatar correction, and only
          // if no unlock-Use click intervened since the save click
          // AND no avatar writer was in flight at save start
          // (writing the fallback would overwrite its chosen avatar).
          const includeAvatar = Boolean(avatarToWrite && (writerGen
            ? writerGen === avatarWriterGen
            : avatarNote === 'locked' && avatarWriterGen === writerGenAtStart && !avatarWriterInFlightAtStart));
          avatarWritten = includeAvatar;
          if (includeAvatar) avatarWriteAttempted = true;
          if (unchangedLongName) {
            // Avatar-only write: name/username/usernameKey stay
            // exactly as stored, and playersWriteAttempted stays
            // false so an avatar timeout never enters rename
            // reconcile (which would try to claim the long key).
            return includeAvatar
              ? db.ref(`players/${uid0}`).update({ avatar: avatarToWrite })
              : Promise.resolve();
          }
          playersWriteAttempted = true;
          return db.ref(`players/${uid0}`).update(includeAvatar ? { ...nameFields, avatar: avatarToWrite } : nameFields);
        }, 10000, 'profile write');
        if (writerGen || avatarToWrite) await enqueueAvatarWriter(writePlayers);
        else await writePlayers();
        renameStage = 'dbWritten';
        if (avatarRec) {
          if (avatarWritten) markAvatarWriterWritten(avatarRec);
          else if (avatarToWrite) avatarRec.state = 'skipped'; // superseded: revivable if the successor fails
          // else unverified: stays pending until the fail trigger below
        }
        if (!user || user.uid !== uid0) {
          markAvatarWriterDropped(avatarRec);
          if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
          return;
        }
        forgetPendingClaimRelease(uid0, key); // current name now, never a pending release
        // Release the old claim (only if this uid owns it) so renames cannot
        // squat unlimited usernames. Round10: bounded retries, then
        // persisted for next sign-in/save with an honest toast
        // suffix — a single stalled release used to squat the old
        // name silently forever.
        let oldReleaseFailed = false;
        if (oldKey && oldKey !== key) {
          oldReleaseFailed = !(await releaseClaimBounded(oldKey, uid0));
        }
        if (!user || user.uid !== uid0) { markAvatarWriterDropped(avatarRec); return; } // switched during save: don't paint/toast over the new account
        finishSaveSuccess(oldReleaseFailed);
        // A writer still pending here never wrote its avatar
        // (stats unverified): restore/re-run any earlier valid
        // writer this save superseded.
        if (avatarRec && avatarRec.state === 'pending') await failAvatarWriter(avatarRec);
      } catch (e) {
        // Round10: settle the avatar writer from a verified avatar
        // state when reconcile could read it; otherwise keep the
        // existing barrier/restore rules.
        const settleAvatarWriter = async (avatarState) => {
          if (!avatarRec || avatarRec.state !== 'pending') return;
          if (avatarState === 'written') {
            markAvatarWriterWritten(avatarRec);
            if (writerGen === avatarWriterGen && user && user.uid === uid0) {
              avatarRenderGen += 1;
              currentAvatar = effectiveAvatar; window.__sullamAvatar = effectiveAvatar;
              paintAccountAvatar();
            }
          } else if (avatarState === 'unknown'
              || (avatarState === undefined && avatarWriteAttempted && !isDefinitiveAvatarWriteFailure(e))) {
            markAvatarWriterUnknown(avatarRec); // may have landed: barrier
          } else if (avatarState !== undefined && avatarToWrite && writerGen !== avatarWriterGen) {
            avatarRec.state = 'skipped'; // superseded: revivable if the successor fails
          } else {
            await failAvatarWriter(avatarRec); // verified not landed / never attempted
          }
        };
        const renameAttempted = claimAttempted || profileUpdateAttempted || playersWriteAttempted;
        if (renameStage !== 'dbWritten' && renameAttempted && isUnknownOutcomeError(e)) {
          // Unknown outcome: the attempted step may have landed.
          // Never release the new claim or roll displayName back
          // blindly — verify and reconcile (see above). A switched
          // account cannot be verified/released as its owner, so
          // persist guarded pending releases and stay silent over
          // the new account's UI.
          if (!user || user.uid !== uid0) {
            rememberPendingClaimRelease(uid0, key);
            if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
            if (avatarRec && avatarRec.state === 'pending') {
              if (avatarWriteAttempted) markAvatarWriterUnknown(avatarRec);
              else markAvatarWriterDropped(avatarRec);
            }
            return;
          }
          const res = await reconcileUnknownRename();
          if (!user || user.uid !== uid0) { await settleAvatarWriter(res.avatarState); return; }
          if (res.outcome === 'forward') {
            if (avatarRec && res.avatarState === 'written') markAvatarWriterWritten(avatarRec);
            if (avatarRec && res.avatarState === 'unknown' && !avatarNote) avatarNote = 'unverified';
            finishSaveSuccess(res.oldReleaseFailed);
            if (avatarRec && avatarRec.state === 'pending') await settleAvatarWriter(res.avatarState);
          } else if (res.outcome === 'back') {
            toast(res.claimTaken ? 'هذا الاسم مأخوذ، اختر اسم ثاني' : 'تعذر حفظ التعديلات');
            await settleAvatarWriter(res.avatarState);
          } else {
            toast('تعذر تأكيد حفظ الاسم — الاسم الجديد يبقى محجوز إلك، حاول تحفظ نفس الاسم مرة ثانية بعد شوية');
            await settleAvatarWriter(res.avatarState);
          }
          return;
        }
        // Definitive failure: v139 staged rollback. If the Auth
        // displayName already moved but the RTDB write failed,
        // move it back before releasing the new claim — otherwise
        // displayName/usernameKey/claim disagree and the board
        // name falls back to لاعب. Round10: the new claim is only
        // released once displayName is VERIFIED back on the old
        // name; a failed/unverifiable rollback leaves the claim
        // held (guarded pending releases + honest toast) instead
        // of freeing a name displayName still shows.
        let displayRolledBack = unchangedLongName || renameStage !== 'profileUpdated';
        if (!unchangedLongName && renameStage === 'profileUpdated' && user && user.uid === uid0) {
          try {
            await withTimeout(user.updateProfile({ displayName: oldDisplayName }), 5000, 'rename rollback');
            displayRolledBack = true;
          } catch (e2) {
            try {
              await withTimeout(user.reload(), 5000, 'rename rollback recheck');
              displayRolledBack = (user.displayName || '') === oldDisplayName;
            } catch (e3) { displayRolledBack = false; }
          }
        }
        if (!user || user.uid !== uid0) {
          // Switched: cannot roll back/release as the owner.
          if (claimedNew && renameStage !== 'dbWritten') rememberPendingClaimRelease(uid0, key);
          if (renameStage === 'profileUpdated' && oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
          if (avatarRec && avatarRec.state === 'pending') {
            if (avatarWriteAttempted && !isDefinitiveAvatarWriteFailure(e)) markAvatarWriterUnknown(avatarRec);
            else markAvatarWriterDropped(avatarRec);
          }
          return;
        }
        if (claimedNew && renameStage !== 'dbWritten') {
          if (displayRolledBack) {
            // Bounded + persisted on failure (round10), same as
            // the old-claim release after a successful rename.
            await releaseClaimBounded(key, uid0);
          } else {
            rememberPendingClaimRelease(uid0, key);
            if (oldKey && oldKey !== key) rememberPendingClaimRelease(uid0, oldKey);
          }
        }
        toast(!displayRolledBack
          ? 'تعذر تأكيد حفظ الاسم — الاسم الجديد يبقى محجوز إلك، حاول تحفظ نفس الاسم مرة ثانية بعد شوية'
          : ['rate_limited', 'verifier_unavailable', 'username_variant_unverifiable']
              .includes(String((e && e.code) || ''))
            ? authErrorText(e)
            : 'تعذر حفظ التعديلات');
        await settleAvatarWriter(undefined);
      }
    }
    $('btn-profile-logout').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = L('جارٍ تسجيل الخروج…', 'Signing out…');
      try {
        const ok = await Promise.race([
          signOutClean(),
          new Promise((r) => setTimeout(() => r('timeout'), 20000)),
        ]);
        if (ok === 'timeout') toast(L('تسجيل الخروج طول أكثر من اللازم — شيّك النت وحاول مرة ثانية', 'Sign-out is taking too long — check your connection and try again'));
        else if (ok || !user) closeProfile();
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    });
    $('btn-share-game').addEventListener('click', () => shareGame());
    { const ib = $('btn-install-app');
      if (ib && isStandaloneApp()) ib.classList.add('hidden');
      else if (ib && !deferredInstall) ib.textContent = 'تثبيت اللعبة (من قائمة المتصفح)';
    }
    $('btn-install-app').addEventListener('click', () => runInstallPrompt());
    const profileUid = user.uid;
    try {
      // v178: stats and avatar settle independently — Promise.all
      // let one stalled RTDB read pin «جارٍ تحميل تقدمك…» for the
      // whole timeout (and longer on the old cached build).
      const [statsRes, avRes] = await Promise.allSettled([
        withTimeout(db.ref(`players/${profileUid}/stats`).once('value'), 4000, 'profile stats'),
        withTimeout(db.ref(`players/${profileUid}/avatar`).once('value'), 4000, 'profile avatar'),
      ]);
      if (statsRes.status !== 'fulfilled') throw statsRes.reason;
      const snap = statsRes.value;
      const avSnap = avRes.status === 'fulfilled' ? avRes.value : null;
      if (!user || user.uid !== profileUid || renderGen !== profileLoadGen) return; // switched/re-rendered mid-load
      const st = snap.val() || {};
      syncStatsToClient(profileUid, st); // round11 streak/Golden hydrate on profile too
      // Resync avatar from RTDB (including "no avatar", v116; locked
      // stored avatar falls back to highest unlocked) — UNLESS an
      // avatar writer painted a newer avatar while this load was in
      // flight: then keep the writer's avatar, but still paint the
      // stats/picker below instead of discarding the whole load.
      if (avatarGenAtOpen === avatarRenderGen) {
        currentAvatar = validatedAvatar((avSnap && avSnap.val()) || currentAvatar || '', st.totalFound);
        window.__sullamAvatar = currentAvatar;
      }
      paintAccountAvatar();
      // Normalize day rows (rounds12-20): malformed/future keys and
      // null rows used to render garbage or throw on d.games.
      const days = Object.entries(st.days && typeof st.days === 'object' ? st.days : {})
        .filter(([day, d]) => /^\d{4}-\d{2}-\d{2}$/.test(day)
          && !Number.isNaN(Date.parse(`${day}T00:00:00Z`))
          && day <= todayKey() && d && typeof d === 'object')
        .map(([day, d]) => [day, {
          games: Math.min(10000, num(d.games)),
          score: Math.min(1000000, num(d.score)),
        }])
        .sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7);
      const picker = $('avatar-picker');
      if (picker) {
        const found = num(st.totalFound);
        const games = found / 10;
        const avatars = AVATARS;
        picker.innerHTML = '';
        const hint = $('avatar-hint');
        const nextAv = avatars.find(([, need]) => games < need);
        if (hint) hint.textContent = nextAv
          ? L(`نقاط الأفاتار: ${avatarPointsPhrase(Number(games.toFixed(1)))} (${answersPhrase(found)}) — الأفاتار الجاي ينفتح بـ ${avatarPointsPhrase(nextAv[1])}`,
              `Your avatar points: ${avatarPointsPhrase(Number(games.toFixed(1)))} (${answersPhrase(found)}) — next avatar unlocks at ${avatarPointsPhrase(nextAv[1])}`)
          : L(`نقاط الأفاتار: ${avatarPointsPhrase(Number(games.toFixed(1)))} (${answersPhrase(found)}) — فتحت كل الأفاتارات`,
              `Your avatar points: ${avatarPointsPhrase(Number(games.toFixed(1)))} (${answersPhrase(found)}) — you unlocked every avatar`);
        const bar = $('avatar-progress');
        if (bar) {
          let pct = 100;
          if (nextAv) {
            const prevNeed = Math.max(...avatars.filter(([, need]) => need <= games).map(([, need]) => need), 0);
            pct = Math.min(100, Math.max(0, ((found - prevNeed * 10) / ((nextAv[1] - prevNeed) * 10)) * 100));
          }
          bar.style.width = pct.toFixed(1) + '%';
          const track = $('avatar-progress-track');
          if (track) {
            track.setAttribute('aria-valuenow', String(Math.round(pct)));
            if (hint) track.setAttribute('aria-valuetext', hint.textContent);
          }
        }
        avatars.forEach(([src, need, avName], idx) => {
          const b = document.createElement('button');
          const unlocked = games >= need;
          b.className = 'sketch-btn btn-paper w-14 h-14 relative overflow-hidden p-0';
          b.dataset.avatar = src;
          b.setAttribute('aria-label', unlocked
            ? L(`أفاتار ${avName}`, `${AVATAR_NAMES_EN[avName] || avName} avatar`)
            : L(`أفاتار ${avName} — ينفتح بـ ${avatarPointsPhrase(need)}`, `${AVATAR_NAMES_EN[avName] || avName} avatar — unlocks at ${avatarPointsPhrase(need)}`));
          b.setAttribute('aria-pressed', src === currentAvatar ? 'true' : 'false');
          if (src === currentAvatar) { b.style.outline = '3px solid var(--accent-2)'; b.style.outlineOffset = '2px'; }
          const im = document.createElement('img');
          im.src = src;
          im.alt = '';
          im.className = 'w-full h-full object-cover';
          if (!unlocked) {
            const prevNeed = idx > 0 ? avatars[idx - 1][1] : 0;
            const prog = Math.min(1, Math.max(0, (found - prevNeed * 10) / ((need - prevNeed) * 10)));
            const blur = (7 - prog * 6).toFixed(2);
            const sat = (0.35 + prog * 0.6).toFixed(2);
            const bri = (0.6 + prog * 0.38).toFixed(2);
            im.style.filter = `blur(${blur}px) saturate(${sat}) brightness(${bri})`;
            im.style.transform = 'scale(1.15)';
            const badge = document.createElement('span');
            badge.textContent = need;
            badge.className = 'absolute bottom-0.5 right-1 text-[10px] font-bold leading-none text-white';
            badge.style.textShadow = '0 1px 3px #000';
            b.append(im, badge);
          } else {
            b.appendChild(im);
          }
          b.title = unlocked ? '' : avatarPointsPhrase(need);
          b.addEventListener('click', () => {
            if (!unlocked) { toast(L(`ينفتح بـ ${avatarPointsPhrase(need)} — عندك ${avatarPointsPhrase(Number(games.toFixed(1)))}`, `Unlocks at ${avatarPointsPhrase(need)} — you have ${avatarPointsPhrase(Number(games.toFixed(1)))}`)); return; }
            window.__sullamAvatar = src;
            picker.querySelectorAll('button').forEach((x) => { x.style.outline = x.dataset.avatar === src ? '3px solid var(--accent-2)' : ''; x.style.outlineOffset = x.dataset.avatar === src ? '2px' : ''; x.setAttribute('aria-pressed', x.dataset.avatar === src ? 'true' : 'false'); });
            // Preview in the drawer only; header paints on save (v116).
            const circle = $('profile-avatar-circle');
            if (circle) circle.innerHTML = `<img src="${src}" class="w-full h-full object-cover rounded-full" alt="" />`;
            toast(L('اخترت الأفاتار — اضغط حفظ التعديلات', 'Avatar selected — press Save changes'));
          });
          picker.appendChild(b);
        });
      }
      const el = $('profile-stats');
      if (el) {
        // Effective streak (mirror of retention.js): a stored streak
        // whose last Daily is too old to save reads 0, not the stale
        // count. Freezes default to 1 when the server stats carry no
        // dailyFreezes yet (retention's starting shield); an explicit
        // stored 0 still shows 0.
        const profileFreezes = (st.dailyFreezes == null || st.dailyFreezes === ''
          || !Number.isFinite(Number(st.dailyFreezes)))
          ? 1 : Math.min(3, num(st.dailyFreezes));
        const storedStreak = num(st.dailyStreak);
        let effectiveStreak = storedStreak;
        if (storedStreak && typeof st.lastDailyDate === 'string'
            && /^\d{4}-\d{2}-\d{2}$/.test(st.lastDailyDate)) {
          const lastMs = Date.parse(`${st.lastDailyDate}T00:00:00Z`);
          const validLast = Number.isFinite(lastMs)
            && new Date(lastMs).toISOString().slice(0, 10) === st.lastDailyDate;
          const diffDays = validLast
            ? Math.round((Date.parse(`${todayKey()}T00:00:00Z`) - lastMs) / 86400000)
            : NaN;
          if (!(diffDays <= 1 || (diffDays === 2 && profileFreezes > 0))) {
            effectiveStreak = 0;
          }
        }
        el.innerHTML = `
          <p>${L('الجولات:', 'Rounds:')} <strong>${num(st.games)}</strong> · ${L('مجموع النقاط:', 'Total points:')} <strong>${num(st.totalScore)}</strong></p>
          <p>${L('إجابات صحيحة:', 'Correct answers:')} <strong>${num(st.totalFound)}</strong> · ${L('أفضل دقيقة ذهبية:', 'Best Golden Minute:')} <strong>${Math.min(num(st.bestGolden), 600)}</strong></p>
          <p>${L('سلسلة تحدي اليوم:', 'Daily streak:')} <strong>${effectiveStreak}</strong> · ${L('أعلى سلسلة:', 'Best streak:')} <strong>${Math.max(num(st.dailyBestStreak), effectiveStreak)}</strong> · ${L('دروع:', 'Shields:')} <strong>${profileFreezes}</strong> · XP: <strong>${num(st.xp)}</strong></p>
          ${days.length ? `<p class="font-bold mt-2 mb-1">${L('الأيام السابقة:', 'Previous days:')}</p>` + days.map(([day, d]) => {
            // Localized date; strip any window slot suffix
            // (YYYY-MM-DD-0) — the slot is not a date.
            const dateKey = String(day).slice(0, 10);
            let label = dateKey;
            try {
              label = new Intl.DateTimeFormat(isEn() ? 'en-GB' : 'ar-IQ-u-nu-latn',
                { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
                .format(new Date(`${dateKey}T00:00:00Z`));
            } catch (e) {}
            return `<p class="text-xs">${esc(label)}: ${roundsPhrase(num(d.games))} · ${pointsPhrase(num(d.score))}</p>`;
          }).join('') : `<p class="text-xs mt-2">${L('العب أول جولة حتى يظهر تقدمك هنا.', 'Play your first round and your progress will show here.')}</p>`}`;
      }
    } catch (e) {
      const el = $('profile-stats');
      if (el && user && user.uid === profileUid && renderGen === profileLoadGen) {
        el.textContent = '';
        const msg = document.createElement('span');
        msg.textContent = L('تعذر تحميل تقدمك — تحقق من النت وحاول مرة ثانية ', 'Could not load your progress — check your connection and try again ');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'sketch-btn btn-paper px-3 py-1 text-xs font-bold';
        retry.textContent = L('حاول مرة ثانية', 'Try again');
        retry.addEventListener('click', () => renderProfile());
        el.append(msg, retry);
      }
    }
  }

  let shareInFlight = null;
  async function shareGame(text) {
    if (shareInFlight) return shareInFlight; // double-tap: one share sheet
    shareInFlight = shareGameInner(text);
    try { return await shareInFlight; }
    finally { shareInFlight = null; }
  }
  async function shareGameInner(text) {
    // Built at click time with the canonical production URL
    // (round11): preview/workers.dev copies must not share themselves.
    const url = 'https://sullam.xyz/';
    const enShare = isEn();
    const data = { title: enShare ? 'Sullam' : 'سُلَّم', text: text || (enShare ? 'Come play Sullam with me — the Top 10 Challenge' : 'تعال العب سُلَّم وياي — تحدي العشرة الكبار'), url };
    if (navigator.share) {
      try { await navigator.share(data); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const full = url ? `${data.text} ${url}` : data.text;
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(full);
        copied = true;
      }
    } catch (e) {}
    if (!copied) {
      const t = document.createElement('textarea');
      t.value = full;
      document.body.appendChild(t);
      t.select();
      try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
      t.remove();
    }
    toast(copied ? 'اننسخ رابط الدعوة' : 'تعذر النسخ — انسخ الرابط يدوياً من شريط العنوان');
  }

  /* ---------- Daily claim-at-start (dailyClaims) ----------
     Create-only claim written when a Daily attempt STARTS, so abandoning
     and reloading cannot farm retries. Enforcement activates when the
     hardened RTDB rules (database.rules.json) are deployed: until then
     the write is permission-denied and the caller continues with a console
     warning instead of breaking Daily. Only a definitive already-claimed
     result (the node exists) blocks play. */
  async function claimDailyAttempt(info) {
    // Verifier mode: the Durable Object claim is authoritative;
    // never pay a doomed direct dailyClaims transaction (Phase B
    // rules deny client creates).
    if (window.SullamVerifier && window.SullamVerifier.enabled()) {
      return { ok: true, claimId: '', enforced: true };
    }
    if (!(await refreshRegistered())) return { ok: false, reason: 'guest' };
    const wid = String((info && info.windowId) || '');
    if (!/^\d{4}-\d{2}-\d{2}-[0-2]$/.test(wid)) return { ok: false, reason: 'window' };
    const uid0 = user.uid;
    const payload = {
      uid: uid0,
      windowId: wid,
      questionId: String((info && info.questionId) || '').slice(0, 80),
      lang: info && info.lang === 'en' ? 'en' : 'ar',
      startedAt: firebase.database.ServerValue.TIMESTAMP,
    };
    const ref = db.ref(`dailyClaims/${wid}/${uid0}`);
    try {
      const result = await Promise.race([
        ref.transaction((cur) => (cur === null ? payload : undefined)),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
      ]);
      if (result.committed) return { ok: true, claimId: `${wid}/${uid0}`, enforced: true };
      const snap = await ref.once('value');
      if (snap.exists()) return { ok: false, reason: 'already-claimed', claimId: `${wid}/${uid0}` };
      return { ok: false, reason: 'rules' };
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      return { ok: false, reason: /permission|denied/i.test(code) ? 'rules' : 'network' };
    }
  }


  // Leaderboard read with fallback (v125): the ordered query needs a
  // live .indexOn "score" rule; if live rules lack it (or the ordered
  // query stalls), RTDB rejects and the board showed a generic
  // "check your connection" even on a fine connection. Fall back to a
  // plain read of the same public path and sort client-side (callers
  // already sort + slice). Repo rules allow public read on all four
  // board paths and define the index; this keeps the board working
  // even when live rules lag the repo.
  // Board read cache/dedupe (rounds12-20): concurrent renders of
  // the same board share one read, and a 30s cache absorbs tab
  // flipping / repaints. A successful record invalidates it
  // (invalidateBoardCache) so the player's own new row shows.
  const boardCache = new Map(); // path -> {at, entries}
  const boardInFlight = new Map(); // path -> {gen, promise}
  let boardCacheGen = 0;
  function invalidateBoardCache() {
    boardCacheGen += 1; // pre-record in-flight reads can no longer repaint/re-cache stale rows
    boardCache.clear();
    boardInFlight.clear();
  }
  async function fetchBoardEntries(path, opts = {}) {
    const gen = boardCacheGen;
    if (!opts.force) {
      const hit = boardCache.get(path);
      if (hit && Date.now() - hit.at < 30000) return hit.entries.slice();
      const flight = boardInFlight.get(path);
      if (flight && flight.gen === gen) return flight.promise;
    }
    const entry = { gen, promise: null };
    entry.promise = fetchBoardEntriesInner(path)
      .then((entries) => {
        if (gen === boardCacheGen && boardInFlight.get(path) === entry) {
          boardCache.set(path, { at: Date.now(), entries });
          if (boardCache.size > 12) boardCache.delete(boardCache.keys().next().value);
        }
        return entries.slice();
      })
      .finally(() => {
        if (boardInFlight.get(path) === entry) boardInFlight.delete(path);
      });
    boardInFlight.set(path, entry);
    return entry.promise;
  }
  async function fetchBoardEntriesInner(path) {
    // ONE shared deadline for ordered + fallback (rounds12-20):
    // two sequential 10s timeouts left the board loading 20s.
    const deadline = Date.now() + 10000;
    const readEntries = async (query, capCollect = 0) => {
      const remaining = Math.max(500, deadline - Date.now());
      const snap = await withTimeout(query.once('value'), remaining, 'leaderboard');
      const entries = [];
      snap.forEach((child) => {
        entries.push({ key: child.key, value: child.val() });
        // Bounded collection on the plain full read: periodically
        // keep only the current top rows so a huge board cannot
        // balloon memory (download already happened; this bounds
        // what we retain/process). Returning true cancels forEach.
        if (capCollect && entries.length >= capCollect * 2) {
          entries.sort((a, b) => (Number(b.value && b.value.score) || 0)
            - (Number(a.value && a.value.score) || 0));
          entries.length = capCollect;
        }
      });
      return entries;
    };
    // v181 REST-first: boards are public-read; the RTDB websocket
    // stalls on some phones (10s SDK deadline before any fallback),
    // while ordered HTTPS REST answers in well under a second.
    try {
      const base = String((Config.firebase && Config.firebase.databaseURL) || '').replace(/\/+$/, '');
      if (/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.firebasedatabase\.app$/.test(base)) {
        const restRead = async (limit) => {
          const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctl ? setTimeout(() => ctl.abort(), 6000) : null;
          try {
            const res = await fetch(`${base}/${path}.json?orderBy=%22score%22&limitToLast=${limit}`, {
              cache: 'no-store', signal: ctl ? ctl.signal : undefined,
            });
            if (!res.ok) throw new Error(`board_rest_${res.status}`);
            const raw = await res.json().catch(() => null);
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
            return Object.entries(raw).map(([key, value]) => ({ key, value }));
          } finally { if (timer) clearTimeout(timer); }
        };
        let entries = await restRead(200);
        if (entries.length >= 200) {
          const scores = entries.map((e) => Number(e.value && e.value.score) || 0).sort((a, b) => b - a);
          if (scores[19] === scores[scores.length - 1]) entries = await restRead(1000);
        }
        return entries;
      }
    } catch (restErr) { /* fall through to SDK read */ }
    try {
      // 200, not 50: with limitToLast(50) a tie at the challenge
      // top-20 (or golden/daily top-10) cutoff silently dropped tied
      // rows before the client-side tiebreak sort ever saw them.
      const entries = await readEntries(db.ref(path).orderByChild('score').limitToLast(200));
      // Round11 tie truncation: if the 200 cap cut through a tie at
      // the displayed cutoff (top-20), tied rows beyond the cap were
      // dropped arbitrarily. Rounds12-20: widen the ORDERED read
      // (bounded 1000) instead of a plain full-board download.
      if (entries.length >= 200) {
        const scores = entries.map((e) => Number(e.value && e.value.score) || 0)
          .sort((a, b) => b - a);
        if (scores[19] === scores[scores.length - 1]) {
          try {
            const widened = await readEntries(db.ref(path).orderByChild('score').limitToLast(1000));
            // >1000 tied at the cutoff: fetch the whole tied score
            // band so the found/earliest tiebreak sees every row
            // that could rank, not an arbitrary key-ordered subset.
            const wScores = widened.map((e) => Number(e.value && e.value.score) || 0)
              .sort((a, b) => b - a);
            if (widened.length >= 1000 && wScores[19] === wScores[wScores.length - 1]) {
              const band = await readEntries(
                db.ref(path).orderByChild('score').equalTo(wScores[wScores.length - 1]));
              const byKey = new Map(widened.map((e) => [e.key, e]));
              band.forEach((e) => byKey.set(e.key, e));
              return [...byKey.values()];
            }
            return widened;
          } catch (e) { return entries; }
        }
      }
      return entries;
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      if (window.console && console.warn) console.warn('leaderboard read failed', path, code);
      // v179: boards are public-read, so a stalled RTDB websocket
      // (Ayad's phone: board stuck on loading, then error) must not
      // kill the board — plain HTTPS REST read of the same public
      // path bypasses the websocket entirely. Verified live:
      // leaderboardDaily/<today> and leaderboardGolden answer null
      // (empty) over REST while the SDK read stalls.
      try {
        const base = String((Config.firebase && Config.firebase.databaseURL) || '').replace(/\/+$/, '');
        if (/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.firebasedatabase\.app$/.test(base)) {
          const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctl ? setTimeout(() => ctl.abort(), 6000) : null;
          try {
            const res = await fetch(`${base}/${path}.json`, {
              cache: 'no-store', signal: ctl ? ctl.signal : undefined,
            });
            if (res.ok) {
              const raw = await res.json().catch(() => null);
              if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                return Object.entries(raw).slice(0, 1000)
                  .map(([key, value]) => ({ key, value }));
              }
              return []; // null = empty board, a real answer
            }
          } finally { if (timer) clearTimeout(timer); }
        }
      } catch (restErr) { /* fall through to SDK fallback/throw */ }
      if (code.includes('timeout')) throw e;
      return readEntries(db.ref(path), 1000);
    }
  }

  /* ---------- Daily Challenge leaderboard (leaderboardChallenge) ----------
     One create-only entry per registered player per day, keyed
     by uid, name taken from the profile — no free-text impersonation. */
  // v137: a failed challenge submit joins the pending-record queue
  // (server record writes stats+boards+challenge together), preserving
  // the original queue time so the 7-day expiry still applies.
  function queueChallengeRetry(done, uid0) {
    if (!done || !done.resultToken || !uid0) return;
    if (isDiscardedRound(uid0, done.roundId || '')) {
      clearPendingRecord(uid0, done.roundId || '', 'daily');
      return;
    }
    let at = 0;
    try {
      const prev = JSON.parse(localStorage.getItem(pendingRecordKey(uid0, done.roundId || '', 'daily')) || 'null');
      if (prev && Number(prev.at)) at = Number(prev.at);
    } catch (e) {}
    if (!at) at = Date.now();
    if (Date.now() - at > 7 * 86400000) { clearPendingRecord(uid0, done.roundId || '', 'daily'); return; }
    savePendingRecord({
      uid: uid0, mode: 'daily', score: num(done.score), found: num(done.found),
      roundId: done.roundId || '', windowId: done.windowId || '',
      token: done.resultToken, at,
    });
  }

  async function submitChallengeResult(done) {
    // v135: server-token only, legacy direct challenge-board write deleted.
    if (!isRegisteredUser(user)) return { ok: false, reason: 'guest' };
    if (!done || !/^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(done.windowId || ''))) {
      return { ok: false, reason: 'window' };
    }
    const uid0 = user.uid;
    if (!done.resultToken || !window.SullamVerifier || !window.SullamVerifier.record) {
      return { ok: false, reason: 'no_token' };
    }
    // Round9: every failure re-queues under the OWNER uid before
    // any account_changed return — the pending-retry loop removed
    // the slot before attempting, and a first attempt in flight at
    // sign-out/switch has no slot yet; returning account_changed
    // without re-queueing dropped the result. Success after a
    // switch still clears the owner's slot (already recorded
    // server-side). Banned keeps existing semantics: no re-queue.
    try {
      const resp = await serverRecord(done.resultToken); // v137 server streak
      if (resp && resp.ok) {
        clearPendingRecord(uid0, done.roundId || '', 'daily');
        invalidateBoardCache();
        if (!user || user.uid !== uid0) return { ok: false, reason: 'account_changed' };
        syncRetentionStreak(resp);
        return { ok: true, already: Boolean(resp.already), name: boardDisplayName(resp.name), uid: uid0, streak: resp.streak };
      }
      queueChallengeRetry(done, uid0);
      if (!user || user.uid !== uid0) return { ok: false, reason: 'account_changed' };
      return { ok: false, reason: 'server' };
    } catch (e) {
      const switched = !user || user.uid !== uid0;
      const steps = (e && e.data && e.data.stepsDone) || [];
      if (steps.includes('challenge')) {
        clearPendingRecord(uid0, done.roundId || '', 'daily'); // already recorded server-side
        if (switched) return { ok: false, reason: 'account_changed' };
        return { ok: true, already: true, name: L('لاعب', 'Player'), uid: uid0 };
      }
      if (e && (e.code === 'banned' || e.code === 'player_deleted')) {
        clearPendingRecord(uid0, done.roundId || '', 'daily');
        return { ok: false, reason: switched ? 'account_changed' : e.code };
      }
      if (e && (e.code === 'bad_token' || e.code === 'expired' || e.code === 'token_expired')) {
        // v146: keep/create the pending slot BEFORE the caller's
        // direct re-finish recovery attempt; it is cleared by the
        // successful recovered submit (or after a definitive
        // failure), never up front — clearing here lost yesterday's
        // result when recovery then failed or midnight had passed.
        // Switched mid-attempt: slot kept under uid0, recovery runs
        // when uid0's retry re-hits bad_token after sign-in.
        queueChallengeRetry(done, uid0);
        return { ok: false, reason: switched ? 'account_changed' : 'bad_token' };
      }
      queueChallengeRetry(done, uid0); // v137: failure queues a pending retry
      return { ok: false, reason: switched ? 'account_changed' : 'network' };
    }
  }

  async function fetchChallengeLeaderboard(windowId, force) {
    const wid = /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(windowId || '')) ? windowId : challengeWindowId();
    try {
      const entries = await fetchBoardEntries(`leaderboardChallenge/${wid}`, { force: Boolean(force) });
      const rows = [];
      entries.forEach(({ key, value: v }) => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) return;
        if (typeof v.name !== 'string' || v.score == null || v.score === ''
            || !Number.isFinite(Number(v.score))) return;
        rows.push({
          _key: key,
          name: boardDisplayName(v.name),
          score: Math.max(0, Math.min(130, Math.round(Number(v.score) || 0))),
          found: Math.max(0, Math.min(10, Math.round(Number(v.found) || 0))),
          total: Math.max(1, Math.min(10, Math.round(Number(v.total) || 10))),
          streak: Math.max(0, Math.min(3650, Math.round(Number(v.streak) || 0))),
          submittedAt: Number(v.submittedAt) || Number.MAX_SAFE_INTEGER,
        });
      });
      // Deterministic: score, then found, then earliest submission,
      // then key — equal rows must not shuffle between loads.
      rows.sort((a, b) => (b.score - a.score) || (b.found - a.found) || (a.submittedAt - b.submittedAt) || String(a._key).localeCompare(String(b._key)));
      return { ok: true, rows: rows.slice(0, 20), myUid: user ? user.uid : '' };
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      return { ok: false, reason: /permission|denied/i.test(code) ? 'rules' : 'network', rows: [], myUid: user ? user.uid : '' };
    }
  }

  let lbTab = 'daily';
  let lbSeq = 0;
  function renderGoldenLeaderboard(force) {
    const list = $('golden-leaderboard-list');
    if (!list) return;
    const day = todayKey();
    const path = lbTab === 'daily' ? `leaderboardDaily/${day}`
      : lbTab === 'weekly' ? `leaderboardWeekly/${baghdadWeekKey()}`
      : lbTab === 'challenge' ? `leaderboardChallenge/${challengeWindowId()}`
      : 'leaderboardGolden';
    const tabAtStart = lbTab;
    const guestNote = $('lb-guest-note');
    if (guestNote) { guestNote.classList.toggle('hidden', !authKnown || isRegisteredUser(user)); guestNote.textContent = isEn() ? 'You are a guest or your email is unverified — your points do not count on the leaderboard.' : 'أنت ضيف أو إيميلك غير مؤكد — نقاطك ما تنحسب بلوحة المتصدرين.'; }
    const seq = ++lbSeq;
    document.querySelectorAll('[data-lb]').forEach((b) => {
      b.className = `sketch-btn ${b.dataset.lb === lbTab ? 'btn-blue' : 'btn-paper'} flex-1 py-1.5 text-xs`;
      b.removeAttribute('role');
      b.removeAttribute('aria-selected');
      b.setAttribute('aria-pressed', b.dataset.lb === lbTab ? 'true' : 'false');
      if (b.parentElement) {
        b.parentElement.removeAttribute('role');
        b.parentElement.setAttribute('role', 'group');
        b.parentElement.setAttribute('aria-label', L('لوحة المتصدرين', 'Leaderboard'));
      }
      b.onclick = () => { lbTab = b.dataset.lb; renderGoldenLeaderboard(); };
    });
    let caption = $('lb-board-caption');
    if (!caption && list.parentElement) {
      caption = document.createElement('p');
      caption.id = 'lb-board-caption';
      caption.className = 'text-[11px] text-[var(--ink-muted)] mb-1';
      list.parentElement.insertBefore(caption, list);
    }
    if (caption) caption.textContent = (lbTab === 'daily'
      ? L('أعلى 10 — مجموع نقاط كل الأنماط اليوم بتوقيت بغداد (أول 40 لعبة تنحسب)', 'Top 10 — cumulative points from all modes today, Baghdad time (first 40 games count)')
      : lbTab === 'weekly'
        ? L('أعلى 10 — مجموع نقاط كل الأنماط هالأسبوع بتوقيت بغداد، الأسبوع يبدي الاثنين (أول 200 لعبة تنحسب)', 'Top 10 — cumulative points from all modes this week, Baghdad time, week starts Monday (first 200 games count)')
        : lbTab === 'challenge'
          ? L('أعلى 20 — نتيجة تحدي اليوم بتوقيت بغداد', 'Top 20 — today’s Daily Challenge result, Baghdad time')
          : L('أعلى 10 — أفضل نتيجة دقيقة ذهبية على الإطلاق', 'Top 10 — all-time best Golden Minute score'))
      + L(' · التعادل للأسبق', ' · ties go to the earlier result');
    list.innerHTML = isEn() ? '<p class="text-xs text-[var(--ink-muted)]">Loading leaderboard…</p>' : '<p class="text-xs text-[var(--ink-muted)]">جارٍ تحميل الترتيب...</p>';
    fetchBoardEntries(path, { force: Boolean(force) })
      .then((entries) => {
        if (seq !== lbSeq) return; // a newer tab render superseded this one
        const cap = tabAtStart === 'golden' ? 600 : tabAtStart === 'challenge' ? 130
          : tabAtStart === 'weekly' ? 120000 : 24000;
        const rows = [];
        entries.forEach(({ key, value: v }) => {
          if (!v || typeof v !== 'object' || Array.isArray(v)) return;
          if (typeof v.name !== 'string' || !Number.isFinite(Number(v.score))
              || v.score === '' || v.score == null) return; // no fake Player/0 rows
          // Legacy score:0 rows (pre-filter placeholders) never board
          // on golden/daily/weekly; a challenge 0 is a real played
          // result and stays.
          if (tabAtStart !== 'challenge' && num(v.score) === 0) return;
          rows.push({
            _key: key,
            name: boardDisplayName(v.name),
            score: Math.min(num(v.score), cap),
            found: Math.min(num(v.found), tabAtStart === 'challenge' ? 10 : 60),
            games: num(v.games),
            at: Number(v.submittedAt) || Number(v.at) || Number.MAX_SAFE_INTEGER,
          });
        });
        // Deterministic tiebreaks (score-only sort shuffled tied
        // rows by fetch order): score, found, earliest at, then key.
        rows.sort((a, b) => (b.score - a.score) || (b.found - a.found) || (a.at - b.at) || String(a._key).localeCompare(String(b._key)));
        const myUid = user ? user.uid : '';
        const myIdx = myUid ? rows.findIndex((r) => r._key === myUid) : -1;
        const myRow = myIdx >= 0 ? rows[myIdx] : null;
        const top = rows.slice(0, tabAtStart === 'challenge' ? 20 : 10);
        const countedCap = tabAtStart === 'daily' ? 40 : tabAtStart === 'weekly' ? 200 : 0;
        const myLine = myRow
          ? `<p class="text-xs font-bold py-1">${L('ترتيبك', 'Your rank')}: #${myIdx + 1} — <strong>${pointsPhrase(myRow.score)}</strong>${countedCap ? ` · ${L(`انحسبت ${Math.min(myRow.games, countedCap)}/${countedCap} لعبة`, `${Math.min(myRow.games, countedCap)}/${countedCap} games counted`)}` : ''}</p>`
          : '';
        list.innerHTML = (top.length
          ? top.map((r, i) => `<p class="text-sm py-1 border-b border-dashed border-[var(--border)]${r._key === myUid ? ' font-bold' : ''}">${i + 1}. <bdi class="i18n-skip" dir="auto">${esc(r.name)}</bdi>${r._key === myUid ? ` <span class="text-[10px]">${L('(أنت)', '(you)')}</span>` : ''} — <strong>${pointsPhrase(r.score)}</strong></p>`).join('')
          : (isEn() ? '<p class="text-xs text-[var(--ink-muted)]">No results yet — play and be first.</p>' : '<p class="text-xs text-[var(--ink-muted)]">لا نتائج بعد — العب وكن أول المتصدرين.</p>'))
          + myLine;
      })
      .catch((e) => {
        if (seq !== lbSeq) return;
        const denied = /permission|denied/i.test(String((e && (e.code || e.message)) || ''));
        const en = isEn();
        const msg = denied
          ? (en ? 'The leaderboard is unavailable right now.' : 'اللوحة غير متاحة حالياً.')
          : (en ? 'Could not load the leaderboard — check your connection.' : 'تعذر تحميل الترتيب — تحقق من النت.');
        list.innerHTML = `<p class="text-xs text-[var(--accent)] font-semibold">${msg}</p><button type="button" id="lb-retry-btn" class="sketch-btn btn-paper px-3 py-1 text-xs mt-2">${en ? 'Retry' : 'إعادة المحاولة'}</button>`;
        const rb = $('lb-retry-btn'); if (rb) rb.onclick = () => renderGoldenLeaderboard(true);
      });
  }

  // Wire leaderboard tabs immediately (before auth resolves) so the home
  // board is never dead while sign-in is still loading.
  renderGoldenLeaderboard();
  // Round11: boards roll over at Baghdad midnight (daily/weekly/
  // challenge paths change) and on return to a visible tab whose
  // day changed while hidden — a board left open overnight must not
  // keep showing yesterday's rows.
  let boardDayKey = todayKey();
  const refreshBoardsIfDayChanged = () => {
    if (todayKey() === boardDayKey) return;
    boardDayKey = todayKey();
    renderGoldenLeaderboard();
    if (window.SullamGame && window.SullamGame.updateDailyCard) window.SullamGame.updateDailyCard();
  };
  const scheduleBoardMidnight = () => {
    const baghdad = new Date(serverNowMs() + 3 * 3600 * 1000);
    const nextMidnightUtc = Date.UTC(baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate() + 1) - 3 * 3600 * 1000;
    setTimeout(() => { refreshBoardsIfDayChanged(); scheduleBoardMidnight(); },
      Math.max(1000, nextMidnightUtc - serverNowMs() + 1000));
  };
  scheduleBoardMidnight();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshBoardsIfDayChanged();
  });
  const shareHomeBtn = $('btn-share-home');
  if (shareHomeBtn) shareHomeBtn.addEventListener('click', () => shareGame());
  const installHomeBtn = $('btn-install-home');
  function syncInstallBtn() {
    if (!installHomeBtn) return;
    installHomeBtn.classList.toggle('hidden', isStandaloneApp());
    installHomeBtn.textContent = deferredInstall ? 'تثبيت اللعبة كتطبيق' : 'تثبيت اللعبة (من قائمة المتصفح)';
  }
  window.addEventListener('beforeinstallprompt', () => setTimeout(syncInstallBtn, 0));
  window.addEventListener('appinstalled', () => { deferredInstall = null; syncInstallBtn(); });
  syncInstallBtn();
  if (installHomeBtn) installHomeBtn.addEventListener('click', () => runInstallPrompt());
  let profileReturnFocus = null;
  // Unsaved username across close/reopen, per uid (like
  // rerenderProfilePreserving across a language switch): capture on
  // close only when the field actually differs from the prefill, and
  // restore on reopen only against the same displayName it was typed
  // over — a rename made elsewhere while closed wins over the draft.
  function captureProfileNameDraft() {
    if (!user) return;
    const input = $('profile-name');
    if (!input) return;
    const base = user.displayName || '';
    if (input.value === (base ? cleanName(base) : '')) {
      profileNameDrafts.delete(user.uid);
      return;
    }
    profileNameDrafts.delete(user.uid); // refresh eviction order
    profileNameDrafts.set(user.uid, { value: input.value, base });
    while (profileNameDrafts.size > 8) {
      profileNameDrafts.delete(profileNameDrafts.keys().next().value);
    }
  }
  function restoreProfileNameDraft() {
    if (!user) return;
    const draft = profileNameDrafts.get(user.uid);
    if (!draft) return;
    if (draft.base !== (user.displayName || '')) {
      profileNameDrafts.delete(user.uid);
      return;
    }
    const input = $('profile-name');
    if (input) input.value = draft.value;
  }
  function openProfile() {
    const pd = $('profile-drawer');
    if (!pd) return;
    const wasHidden = pd.classList.contains('hidden');
    profileReturnFocus = document.activeElement;
    pd.classList.remove('hidden');
    document.body.classList.add('overlay-open');
    renderProfile(); // paints the name field synchronously
    if (wasHidden) restoreProfileNameDraft();
    if (user && !user.isAnonymous && !user.emailVerified && !isLegacyGuestPin(user)) {
      const uid0 = user.uid;
      refreshRegistered().then((registered) => {
        const drawer = $('profile-drawer');
        if (registered && user && user.uid === uid0 && drawer && !drawer.classList.contains('hidden')) {
          rerenderProfilePreserving(); // verified elsewhere: drop the stale banner, keep typed name/pick
        }
      }).catch(() => {});
    }
    const closeBtn = $('btn-close-profile');
    if (closeBtn) { try { closeBtn.focus(); } catch (e) {} }
  }
  const accountBtn = $('btn-account');
  if (accountBtn) {
    accountBtn.addEventListener('click', () => {
      if (window.SullamSound) window.SullamSound.open();
      openProfile();
    });
  }
  // One close path for X and Android/browser Back (v118): Back used to
  // hide the drawer in app.js only, leaving body scroll locked
  // (overlay-open) and an unsaved avatar pick live.
  function closeProfile() {
    const pd = $('profile-drawer');
    if (pd && !pd.classList.contains('hidden')) captureProfileNameDraft();
    if (pd) pd.classList.add('hidden');
    document.body.classList.remove('overlay-open');
    window.__sullamAvatar = currentAvatar; paintAccountAvatar(); // drop unsaved pick (v116)
    if (profileReturnFocus && document.contains(profileReturnFocus)) {
      try { profileReturnFocus.focus(); } catch (e) {}
    }
    profileReturnFocus = null;
  }
  const closeProfileBtn = $('btn-close-profile');
  if (closeProfileBtn) closeProfileBtn.addEventListener('click', closeProfile);
  // Drawer Escape + backdrop click (round11).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.repeat) return; // held-key repeat closes nothing more
    // A dialog above the drawer owns Escape (rounds12-20): closing
    // both on one press lost the drawer behind a confirm.
    if (window.SullamDialog && window.SullamDialog.isOpen && window.SullamDialog.isOpen()) return;
    // Only the topmost overlay closes (mirror app.js
    // topmostOverlayId z-order): an overlay stacked above the
    // drawer (avatar-unlock/suggest/leaderboard) owns this Escape
    // and the drawer must survive it.
    const order = ['modal-avatar-unlock', 'modal-suggest', 'modal-leaderboard',
      'profile-drawer', 'modal-end', 'modal-rules'];
    const topId = order.find((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
    if (topId === 'profile-drawer') closeProfile();
  });
  { const pd = $('profile-drawer');
    if (pd) pd.addEventListener('click', (e) => { if (e.target === pd) closeProfile(); }); }

  // v137: pending records retry when connectivity/focus returns, not
  // only at sign-in (a tab left open through a network drop).
  const retryPendingAll = () => {
    retryPendingRecord().catch(() => {});
    if (user) retryPendingClaimReleases(user.uid).catch(() => {});
    if (user && isProvisionalGuest(user)) resumeGuestProvisioning(user);
  };
  window.addEventListener('online', retryPendingAll);
  window.addEventListener('focus', retryPendingAll);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) retryPendingAll();
  });

  async function saveDailyLock(lock) {
    if (!user || !lock) return;
    const uid0 = user.uid;
    // Strip resultToken (and anything else): RTDB rules $other:false
    // rejects the whole lock if the token rides along, and the signed
    // token must never sit in a client-writable node (v111).
    const clean = {};
    ['date','windowId','questionId','claimId','completedAt','score','found','total','slots','recorded','submittedLb','lbBoard'].forEach((k) => { if (lock[k] !== undefined) clean[k] = lock[k]; });
    try {
      const ref = db.ref(`players/${uid0}/dailyLock`);
      const validWindow = (w) => /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(w || ''));
      // Transaction: a stale save must never overwrite a newer
      // window, and recorded/submittedLb merge monotonically for
      // the same window (read-compare-then-set raced across tabs).
      await withTimeout(ref.transaction((cur) => {
        if (cur && validWindow(cur.windowId)
            && (!validWindow(clean.windowId) || String(cur.windowId) > String(clean.windowId))) {
          return undefined; // abort: newer lock wins
        }
        if (cur && cur.windowId === clean.windowId) {
          return {
            ...cur, ...clean,
            recorded: Boolean(cur.recorded || clean.recorded),
            submittedLb: Boolean(cur.submittedLb || clean.submittedLb),
          };
        }
        return clean;
      }), 10000, 'daily lock save');
    } catch (e) {}
  }

  // Language-switch repaint of L()-written surfaces, preserving
  // typed inputs / guest step / unsaved avatar pick.
  function rerenderAuthPreserving() {
    const gate = $('login-gate');
    if (gate && gate.classList.contains('hidden')) return;
    if (user) { renderAuthBar(); return; }
    const email = ($('auth-email') || {}).value || '';
    const password = ($('auth-password') || {}).value || '';
    const authError = $('auth-error');
    const authErrorText = authError && !authError.classList.contains('hidden')
      ? authError.textContent : '';
    const guestName = ($('guest-name') || {}).value || '';
    const guestStepOpen = $('guest-name-step')
      && !$('guest-name-step').classList.contains('hidden');
    renderAuthBar();
    if ($('auth-email') && email) $('auth-email').value = email;
    if ($('auth-password') && password) $('auth-password').value = password;
    if (authErrorText && $('auth-error')) {
      $('auth-error').textContent = authErrorText;
      $('auth-error').classList.remove('hidden');
    }
    if (guestStepOpen) showGuestStep(guestName);
    setAuthBusyUI(authBusy); // recreated controls keep busy state
  }
  function rerenderProfilePreserving() {
    const drawer = $('profile-drawer');
    if (!drawer || drawer.classList.contains('hidden')) return;
    const typed = ($('profile-name') || {}).value;
    const pick = window.__sullamAvatar;
    renderProfile();
    if (typed != null && $('profile-name')) $('profile-name').value = typed;
    if (pick) window.__sullamAvatar = pick;
  }
  window.SullamMultiplayer = { closeProfile, openProfile, signOutClean, recordResult, shareGame, renderGoldenLeaderboard, submitChallengeResult, fetchChallengeLeaderboard, claimDailyAttempt, saveDailyLock, clearPendingRecord, rerenderAuthPreserving, rerenderProfilePreserving,
    getUid: () => (user ? user.uid : ''),
    isGuest: () => !user || user.isAnonymous || isLegacyGuestPin(user),
    authState: () => !user ? 'none' : (user.isAnonymous || isLegacyGuestPin(user)) ? 'guest' : isRegisteredUser(user) ? 'registered' : 'unverified',
    isRegistered: () => isRegisteredUser(user),
    refreshRegistered,
    getIdToken: async () => {
      const uid0 = user && user.uid;
      if (!user) return '';
      const token = await user.getIdToken();
      return user && user.uid === uid0 ? token : '';
    },
  };
})();
