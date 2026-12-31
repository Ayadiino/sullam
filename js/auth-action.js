/* Sullam branded Firebase auth-action handler (v133).
   Firebase email links (verifyEmail / resetPassword) land here instead of
   the default firebaseapp.com page once the console action URL is set to
   this page. The oobCode is stripped from the address bar immediately and
   never logged. It is kept in memory plus sessionStorage (same tab only,
   cleared on success/definitive failure/tab close, 15-minute freshness)
   so a reload does not burn the link's usability and force the player
   to request a new email. Restore is strict (v150): the URL must carry
   a mode matching the stored mode (a bare auth-action.html visit never
   resurrects a stored code, and a mismatched mode never restores the
   other mode's code), and a future/expired timestamp is rejected.
   A reset attempt with an UNKNOWN outcome (timeout/network) locks the
   password fields: only a retry with the SAME password, a definitive
   outcome, or a new link may proceed — editing the password and
   retrying would leave the player unsure which password was set if
   the first attempt actually landed. The unknown flag is persisted
   with the stored code so a reload shows the honest maybe-reset
   guidance if the code turns out consumed (a reload re-verifies the
   code first, so a still-valid code is a definitive not-landed). */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  var mode = params.get('mode') || '';
  var code = params.get('oobCode') || '';

  // Language: Firebase appends lang=<site language>; fall back to the
  // language the player chose on the site, then Arabic.
  var langParam = (params.get('lang') || '').toLowerCase();
  var storedLang = '';
  try { storedLang = localStorage.getItem('sullam_lang') || ''; } catch (e) {}
  var lang = langParam.indexOf('en') === 0 ? 'en'
    : langParam.indexOf('ar') === 0 ? 'ar'
    : storedLang === 'en' ? 'en' : 'ar';

  // Theme + language/dir before first paint (this file loads in <head>).
  // NOTE: the link's lang param applies to THIS page only — it must
  // not overwrite the player's chosen game language in localStorage.
  var applyAuthTheme = function () {
    var theme = null;
    try { theme = localStorage.getItem('sullam_theme'); } catch (e) {}
    if (theme !== 'dark' && theme !== 'light') theme = null; // invalid -> OS
    var osDark = false;
    try { osDark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) {}
    var dark = theme === 'dark' || (!theme && osDark);
    document.documentElement.classList.toggle('dark', dark);
    try { document.documentElement.style.colorScheme = dark ? 'dark' : 'light'; } catch (e) {}
    // Browser chrome must follow the theme too (meta shipped a static
    // dark colour, so light players got a dark status bar).
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', dark ? '#181613' : '#FAF5EB');
    return dark;
  };
  applyAuthTheme();
  // Cross-tab theme change + OS auto-dark while this page is open.
  window.addEventListener('storage', function (e) {
    if (e.key === 'sullam_theme') applyAuthTheme();
  });
  try {
    var themeMq = window.matchMedia('(prefers-color-scheme: dark)');
    var onThemeOsChange = function () {
      var pinned = null;
      try { pinned = localStorage.getItem('sullam_theme'); } catch (e) {}
      if (pinned !== 'dark' && pinned !== 'light') applyAuthTheme();
    };
    if (themeMq.addEventListener) themeMq.addEventListener('change', onThemeOsChange);
    else if (themeMq.addListener) themeMq.addListener(onThemeOsChange);
  } catch (e) {}
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
  // EN: hide the Arabic static shell until DOMContentLoaded has
  // translated it (same i18n-pending pattern as theme-init.js).
  // Timeout fallback guarantees the page can never stay hidden.
  if (lang === 'en') {
    try {
      document.documentElement.classList.add('i18n-pending');
      var pendingStyle = document.createElement('style');
      pendingStyle.textContent = 'html.i18n-pending body{visibility:hidden}';
      (document.head || document.documentElement).appendChild(pendingStyle);
      setTimeout(function () { document.documentElement.classList.remove('i18n-pending'); }, 3000);
    } catch (e) {}
  }

  // Persist/restore the code in sessionStorage (see header): a fresh
  // link overwrites any stored one. A reload restores a still-fresh
  // stored code ONLY when the URL mode matches the stored mode —
  // our own strip below keeps `mode` (and `lang`) in the URL, so a
  // genuine reload still matches, while a bare auth-action.html
  // visit or a mismatched mode restores nothing and clears the
  // stored copy so it cannot resurrect behind a later visit.
  var STORAGE_KEY = 'sullam_auth_action';
  var restoredUnknown = false; // a previous reset attempt timed out (see header)
  function clearStoredCode() {
    try { window.sessionStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }
  function markStoredUnknown() {
    try {
      var stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (stored && stored.code === code && stored.mode === mode) {
        stored.unknown = 1; stored.ts = Date.now(); // recovery window runs from the timed-out attempt (a8), not link open
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      }
    } catch (e) {}
  }
  function clearStoredUnknown() {
    restoredUnknown = false;
    try {
      var stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (stored && stored.unknown) {
        delete stored.unknown;
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      }
    } catch (e) {}
  }
  if (code && (mode === 'verifyEmail' || mode === 'resetPassword')) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ code: code, mode: mode, ts: Date.now() }));
    } catch (e) {}
  } else if (code) {
    clearStoredCode();
  } else {
    try {
      var stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || 'null');
      var storedTs = stored ? Number(stored.ts) : NaN;
      var nowMs = Date.now();
      if (stored && stored.code && (stored.mode === 'verifyEmail' || stored.mode === 'resetPassword')
          && mode === stored.mode
          && isFinite(storedTs) && storedTs <= nowMs
          && nowMs - storedTs < 15 * 60 * 1000) {
        code = String(stored.code);
        restoredUnknown = Boolean(stored.unknown);
        // mode already equals stored.mode (required above).
      } else {
        clearStoredCode();
      }
    } catch (e) { clearStoredCode(); }
  }

  // Strip ONLY the one-time code from the URL/history immediately;
  // from here on it lives only in the `code` variable +
  // sessionStorage. `mode`/`lang` stay so a reload carries the mode
  // the restore check above requires.
  try {
    var keep = new URLSearchParams();
    if (mode === 'verifyEmail' || mode === 'resetPassword') keep.set('mode', mode);
    if (langParam) keep.set('lang', langParam);
    var keepStr = keep.toString();
    window.history.replaceState(null, '', window.location.pathname + (keepStr ? '?' + keepStr : ''));
  } catch (e) {}

  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise(function (_, reject) {
      setTimeout(function () {
        var err = new Error('timeout');
        err.code = 'auth/timeout';
        reject(err);
      }, ms);
    })]);
  }
  function isDefinitiveCodeError(err) {
    var c = err && err.code ? String(err.code) : '';
    return c === 'auth/expired-action-code' || c === 'auth/invalid-action-code'
      || c === 'auth/user-disabled' || c === 'auth/user-not-found';
  }

  var TEXT = {
    ar: {
      checking: 'جارٍ التحقق…',
      verifyTitle: 'تأكيد الإيميل',
      verifyBody: 'اضغط الزر حتى تأكد إيميلك وتكدر تلعب تحدي اليوم.',
      verifyButton: 'تأكيد إيميلي',
      verifying: 'جارٍ تأكيد الإيميل…',
      verifiedTitle: 'تم تأكيد إيميلك ✓',
      verifiedBody: 'إذا سجلت دخولك بهذا الحساب، تكدر تلعب تحدي اليوم وتنحسب نقاطك. ارجع للعبة من الزر تحت.',
      resetTitle: 'كلمة مرور جديدة',
      resetBody: 'اكتب كلمة مرور جديدة لحسابك:',
      newPassword: 'كلمة المرور الجديدة',
      confirmPassword: 'أعد كتابة كلمة المرور',
      resetButton: 'حفظ كلمة المرور',
      resetting: 'جارٍ الحفظ…',
      resetDoneTitle: 'تم تغيير كلمة المرور ✓',
      resetDoneBody: 'سجل دخولك بكلمة المرور الجديدة. ارجع للعبة من الزر تحت.',
      home: 'الرجوع للعبة',
      badLinkTitle: 'الرابط ما يشتغل',
      badLink: 'هذا الرابط ناقص أو منتهي أو مستخدم قبل. اطلب رابط جديد من داخل اللعبة.',
      mismatch: 'كلمتا المرور مو متطابقات.',
      tooShort: 'كلمة المرور لازم تكون 6 خانات على الأقل.',
      tooLong: 'كلمة المرور طويلة جداً (الحد الأقصى 128 خانة).',
      weak: 'كلمة المرور ضعيفة — اختر 6 خانات على الأقل بيها حرف كبير وحرف صغير ورقم.',
      passwordHint: '6 خانات على الأقل، وبيها حرف كبير وحرف صغير ورقم.',
      expired: 'انتهت صلاحية الرابط أو استُخدم قبل. اطلب رابط جديد من داخل اللعبة.',
      network: 'ماكو اتصال. شيّك النت وحاول مرة ثانية.',
      timeout: 'طال الاتصال وما وصلنا رد. شيّك النت وحاول مرة ثانية.',
      retry: 'حاول مرة ثانية',
      forAccount: 'هذا الرابط خاص بالحساب:',
      signedInAsOther: 'تنبيه: أنت مسجل دخول حالياً بحساب ثاني (%s) — هذا الرابط ما راح يغيّر حسابك الحالي.',
      maybeVerified: 'ممكن إيميلك تأكد أصلاً من المحاولة السابقة — ارجع للعبة وسجل دخولك، وإذا بعد ما تأكد اطلب رابط جديد.',
      maybeReset: 'ممكن كلمة المرور تغيرت أصلاً من المحاولة السابقة — ارجع للعبة وجرب تسجل دخولك بكلمة المرور اللي كتبتها هنا بالضبط، وإذا ما اشتغلت اطلب رابط جديد.',
      resetUnknown: 'ما وصلنا رد مؤكد، فما نعرف إذا تغيرت كلمة المرور أو لا. لا تغير كلمة المرور المكتوبة — اضغط «حاول مرة ثانية بنفس كلمة المرور» حتى نعيد المحاولة بيها بالضبط، أو ارجع للعبة وجرّب تسجل دخولك بيها. إذا ما اشتغلت اطلب رابط جديد.',
      retrySamePassword: 'حاول مرة ثانية بنفس كلمة المرور',
      tooMany: 'محاولات هواية. انتظر شوية وحاول مرة ثانية.',
      generic: 'صار خطأ. حاول مرة ثانية، وإذا استمر اطلب رابط جديد من داخل اللعبة.'
    },
    en: {
      checking: 'Checking…',
      verifyTitle: 'Verify your email',
      verifyBody: 'Tap the button to verify your email and unlock the Daily Challenge.',
      verifyButton: 'Verify my email',
      verifying: 'Verifying your email…',
      verifiedTitle: 'Email verified ✓',
      verifiedBody: 'Once you sign in with this account, you can play the Daily Challenge and your points will count. Use the button below to go back to the game.',
      resetTitle: 'New password',
      resetBody: 'Choose a new password for your account:',
      newPassword: 'New password',
      confirmPassword: 'Repeat the new password',
      resetButton: 'Save password',
      resetting: 'Saving…',
      resetDoneTitle: 'Password changed ✓',
      resetDoneBody: 'Sign in with your new password. Use the button below to go back to the game.',
      home: 'Back to the game',
      badLinkTitle: 'This link does not work',
      badLink: 'This link is incomplete, expired, or already used. Request a new one from inside the game.',
      mismatch: 'The two passwords do not match.',
      tooShort: 'Password must be at least 6 characters.',
      tooLong: 'That password is too long (128 characters maximum).',
      weak: 'That password is too weak — use at least 6 characters with an uppercase letter, a lowercase letter and a number.',
      passwordHint: 'At least 6 characters, with an uppercase letter, a lowercase letter and a number.',
      expired: 'This link has expired or was already used. Request a new one from inside the game.',
      network: 'No connection. Check your internet and try again.',
      timeout: 'The connection timed out with no reply. Check your internet and try again.',
      retry: 'Try again',
      forAccount: 'This link belongs to the account:',
      signedInAsOther: 'Note: you are currently signed in as a different account (%s) — this link will not change your current account.',
      maybeVerified: 'Your email may already be verified from the previous attempt — go back to the game and sign in, and request a new link if it is still unverified.',
      maybeReset: 'Your password may already have changed from the previous attempt — go back to the game and try signing in with the exact password you entered here, and request a new link if it does not work.',
      resetUnknown: 'We got no confirmed reply, so we do not know whether your password changed. Do not edit the password above — tap “Try again with the same password” to retry with exactly that password, or go back to the game and try signing in with it. If that does not work, request a new link.',
      retrySamePassword: 'Try again with the same password',
      tooMany: 'Too many attempts. Wait a bit and try again.',
      generic: 'Something went wrong. Try again, and if it continues request a new link from inside the game.'
    }
  };
  var t = TEXT[lang];

  function errorText(err) {
    var c = err && err.code ? String(err.code) : '';
    if (c === 'auth/expired-action-code' || c === 'auth/invalid-action-code' ||
        c === 'auth/user-disabled' || c === 'auth/user-not-found') return t.expired;
    if (c === 'auth/weak-password') return t.weak;
    if (c === 'auth/network-request-failed') return t.network;
    if (c === 'auth/timeout') return t.timeout;
    if (c === 'auth/too-many-requests') return t.tooMany;
    return t.generic;
  }

  document.addEventListener('DOMContentLoaded', function () {
    // Brand heading/logo follow the page language (the static HTML
    // ships the Arabic forms; EN links must not show them).
    var brand = lang === 'en' ? 'Sullam' : 'سُلَّم';
    var brandH1 = document.querySelector('main h1');
    if (brandH1) brandH1.textContent = brand;
    var brandImg = document.querySelector('main img');
    if (brandImg) brandImg.alt = brand;
    // v150 attempt generation: every new attempt (and every terminal
    // state) bumps this, so a stale attempt settling late can never
    // overwrite a newer attempt's success/error UI.
    var attemptGen = 0;
    var title = document.getElementById('auth-title');
    var message = document.getElementById('auth-message');
    var emailEl = document.getElementById('auth-email');
    var confirmBtn = document.getElementById('auth-confirm');
    var form = document.getElementById('auth-reset-form');
    var errorEl = document.getElementById('auth-error');
    var home = document.getElementById('auth-home');
    home.textContent = t.home;

    function showError(text) {
      errorEl.textContent = text;
      errorEl.classList.remove('hidden');
    }
    function clearError() {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
    function showHome() {
      home.classList.remove('hidden');
      home.classList.add('flex');
    }
    // Terminal states: move focus to the home link so keyboard/SR
    // users land on the way out instead of a now-hidden button/form.
    function focusHome() {
      showHome();
      try { home.focus({ preventScroll: true }); }
      catch (e) { try { home.focus(); } catch (e2) {} }
    }
    // Definitive outcomes (success / dead link) clear the typed
    // passwords from the DOM: the form is only hidden, and the
    // values must not sit in the page afterwards. Unknown outcomes
    // deliberately keep them for the same-password retry.
    function clearPasswordFields() {
      ['auth-new-password', 'auth-confirm-password'].forEach(function (id) {
        var field = document.getElementById(id);
        if (field) field.value = '';
      });
    }
    function badLink(messageOverride) {
      attemptGen += 1; // invalidate any attempt still in flight
      // Definitive: the code is dead, so drop the stored copy too.
      clearStoredCode();
      clearPasswordFields();
      title.textContent = t.badLinkTitle;
      message.textContent = messageOverride || t.badLink;
      confirmBtn.classList.add('hidden');
      form.classList.add('hidden');
      focusHome();
    }
    function succeed(titleText, bodyText) {
      attemptGen += 1; // invalidate any attempt still in flight
      clearStoredCode(); // one-time code is spent
      clearPasswordFields();
      title.textContent = titleText;
      message.textContent = bodyText;
      confirmBtn.classList.add('hidden');
      form.classList.add('hidden');
      clearError();
      showHome();
      // No timed auto-redirect: it yanked screen-reader users away
      // mid-read (browse-mode navigation fires no keydown to cancel
      // it). Focus the outcome title so it is announced; the home
      // link is the next stop and the explicit way back.
      title.setAttribute('tabindex', '-1');
      try { title.focus({ preventScroll: true }); }
      catch (e) { try { title.focus(); } catch (e2) {} }
    }

    // The home escape is ALWAYS visible, including while checking /
    // verifying / resetting — a stalled request must never trap the
    // player on this page with no way back to the game.
    showHome();

    if (!code || (mode !== 'verifyEmail' && mode !== 'resetPassword')) {
      badLink();
      return;
    }
    if (!window.firebase || !window.SullamConfig || !window.SullamConfig.firebase) {
      title.textContent = t.badLinkTitle;
      showError(t.network);
      focusHome();
      return;
    }

    if (!firebase.apps.length) firebase.initializeApp(window.SullamConfig.firebase);
    var auth = firebase.auth();
    auth.languageCode = lang;

    // Show which account a link belongs to, and warn when the player
    // is signed in as someone else (verifying/resetting B while
    // signed in as A otherwise looks like it silently did nothing).
    function warnIfSignedInAsOther(linkEmail) {
      if (!linkEmail) return;
      var done = false;
      var check = function (user) {
        if (done) return;
        if (!user) return; // wait for a real auth state / timeout
        done = true;
        var mine = user.email || '';
        if (user.isAnonymous || /@sullam-guest\.local$/i.test(mine)) return;
        if (mine && mine.toLowerCase() !== String(linkEmail).toLowerCase()
            && errorEl.classList.contains('hidden')) {
          // Never overwrite a success/form error already shown (a7).
          showError(t.signedInAsOther.replace('%s', mine));
        }
      };
      try {
        if (auth.currentUser) { check(auth.currentUser); return; }
        var unsub = auth.onAuthStateChanged(function (user) {
          check(user);
          if (done && unsub) unsub();
        });
        setTimeout(function () { done = true; if (unsub) unsub(); }, 3000);
      } catch (e) {}
    }
    function showLinkEmail(email) {
      if (!email) return;
      // Label in page direction, address isolated LTR (a54); long
      // addresses wrap via #auth-email overflow-wrap (a10).
      emailEl.textContent = '';
      emailEl.appendChild(document.createTextNode(t.forAccount + ' '));
      var bdi = document.createElement('bdi');
      bdi.setAttribute('dir', 'ltr');
      bdi.textContent = email;
      emailEl.appendChild(bdi);
      emailEl.classList.remove('hidden');
      warnIfSignedInAsOther(email);
    }

    if (mode === 'verifyEmail') {
      // Wait for a tap instead of applying on load: mail scanners that
      // prefetch links must not burn the one-time code before the player
      // sees the page.
      title.textContent = t.verifyTitle;
      message.textContent = t.verifyBody;
      confirmBtn.textContent = t.verifyButton;
      confirmBtn.classList.remove('hidden');
      var verifyBusy = false;
      var verifyUnknown = restoredUnknown;
      // Identify the account BEFORE applying (checkActionCode does
      // not consume the code, so mail-scanner safety is unchanged).
      (function identifyVerify() {
        var gen = ++attemptGen;
        withTimeout(auth.checkActionCode(code), 15000).then(function (info) {
          if (gen !== attemptGen) return;
          if (info && info.operation && info.operation !== 'VERIFY_EMAIL') { badLink(); return; }
          // Code still valid: an earlier timed-out attempt did not land.
          verifyUnknown = false;
          clearStoredUnknown();
          showLinkEmail(info && info.data && info.data.email);
        }).catch(function (err) {
          if (gen !== attemptGen) return;
          if (isDefinitiveCodeError(err)) {
            clearStoredCode();
            confirmBtn.classList.add('hidden');
            title.textContent = t.badLinkTitle;
            message.textContent = verifyUnknown ? t.maybeVerified : t.badLink;
            focusHome();
          }
          // Network/timeout: keep the tap-to-verify button; applying
          // will surface the real outcome.
        });
      })();
      confirmBtn.addEventListener('click', function () {
        if (verifyBusy) return;
        verifyBusy = true;
        var gen = ++attemptGen;
        confirmBtn.disabled = true;
        confirmBtn.textContent = t.verifying;
        clearError();
        withTimeout(auth.applyActionCode(code), 15000).then(function () {
          if (gen !== attemptGen) return; // stale attempt
          verifyBusy = false;
          succeed(t.verifiedTitle, t.verifiedBody);
        }).catch(function (err) {
          if (gen !== attemptGen) return; // stale attempt
          verifyBusy = false;
          var errCode = err && err.code ? String(err.code) : '';
          if (errCode === 'auth/timeout' || errCode === 'auth/network-request-failed'
              || (!isDefinitiveCodeError(err) && errCode !== 'auth/too-many-requests')) {
            // Unknown outcome: the verify may have landed. Persist
            // it so a reload + dead code reads as maybe-verified.
            verifyUnknown = true;
            markStoredUnknown();
          }
          if (isDefinitiveCodeError(err)) {
            clearStoredCode();
            confirmBtn.classList.add('hidden');
            // Invalid after an unknown outcome may mean the first
            // attempt actually landed and consumed the code — say so
            // instead of a misleading "expired link".
            showError(verifyUnknown ? t.maybeVerified : errorText(err));
            focusHome();
          } else {
            confirmBtn.disabled = false;
            confirmBtn.textContent = t.verifyButton;
            showError(errorText(err));
            showHome();
          }
        });
      });
      return;
    }

    // resetPassword: verify the code first (does not consume it), show
    // which account it belongs to, then collect the new password.
    // A timeout/network failure here is NOT a bad link: keep the code
    // (stored copy included) and offer an in-page retry instead of
    // declaring the link dead.
    var checkingReset = false;
    function checkResetCode() {
      if (checkingReset) return;
      checkingReset = true;
      var gen = ++attemptGen;
      // Single state while checking: no form, no retry button, no
      // stale email/error from a previous attempt.
      title.textContent = t.checking;
      message.textContent = '';
      clearError();
      emailEl.classList.add('hidden');
      form.classList.add('hidden');
      confirmBtn.disabled = true;
      confirmBtn.classList.add('hidden');
      withTimeout(auth.verifyPasswordResetCode(code), 15000).then(function (email) {
        if (gen !== attemptGen) return; // stale attempt
        checkingReset = false;
        clearStoredUnknown(); // code still valid: a timed-out attempt definitively did not land
        title.textContent = t.resetTitle;
        message.textContent = t.resetBody;
        showLinkEmail(email);
        document.getElementById('auth-new-label').textContent = t.newPassword;
        document.getElementById('auth-confirm-label').textContent = t.confirmPassword;
        document.getElementById('auth-reset-submit').textContent = t.resetButton;
        var hintEl = document.getElementById('auth-password-hint');
        if (hintEl) hintEl.textContent = t.passwordHint;
        confirmBtn.disabled = true;
        confirmBtn.classList.add('hidden');
        form.classList.remove('hidden');
        document.getElementById('auth-new-password').focus();
      }).catch(function (err) {
        if (gen !== attemptGen) return; // stale attempt
        checkingReset = false;
        if (isDefinitiveCodeError(err)) { badLink(restoredUnknown ? t.maybeReset : null); return; }
        // Single state on failure: form/email stay hidden, only the
        // retry button (plus home) is offered.
        title.textContent = t.resetTitle;
        message.textContent = '';
        emailEl.classList.add('hidden');
        form.classList.add('hidden');
        showError(errorText(err));
        confirmBtn.textContent = t.retry;
        confirmBtn.disabled = false;
        confirmBtn.classList.remove('hidden');
        showHome();
      });
    }
    confirmBtn.addEventListener('click', checkResetCode);
    checkResetCode();

    var resetBusy = false;
    var resetUnknown = false; // unknown outcome: fields stay locked, same-password retry only
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (resetBusy) return;
      clearError();
      var next = document.getElementById('auth-new-password').value;
      var again = document.getElementById('auth-confirm-password').value;
      if (next.length < 6) { showError(t.tooShort); return; }
      if (next.length > 128) { showError(t.tooLong); return; }
      // Enforce the stated rule client-side (hint + weak copy promise
      // an uppercase letter, a lowercase letter and a number) instead
      // of relying on Firebase's length-only weak-password check.
      if (!/\p{Lu}/u.test(next) || !/\p{Ll}/u.test(next) || !/\p{Nd}/u.test(next)) {
        showError(t.weak); return;
      }
      if (next !== again) { showError(t.mismatch); return; }
      resetBusy = true;
      var gen = ++attemptGen;
      var submit = document.getElementById('auth-reset-submit');
      var newField = document.getElementById('auth-new-password');
      var confirmField = document.getElementById('auth-confirm-password');
      // Lock the password fields for the whole attempt: the password
      // being submitted cannot be edited mid-flight (a timeout retry
      // must submit the same password the first attempt may have set).
      newField.disabled = true;
      confirmField.disabled = true;
      submit.disabled = true;
      submit.textContent = t.resetting;
      withTimeout(auth.confirmPasswordReset(code, next), 15000).then(function () {
        if (gen !== attemptGen) return; // stale attempt
        resetBusy = false;
        succeed(t.resetDoneTitle, t.resetDoneBody);
      }).catch(function (err) {
        if (gen !== attemptGen) return; // stale attempt
        resetBusy = false;
        var errCode = err && err.code ? String(err.code) : '';
        // Unknown outcome (timeout / lost connection / generic): the
        // reset may already have landed. Lock the password fields
        // until a definitive outcome or a new link — the only retry
        // allowed is with the SAME password, so whichever attempt
        // landed, the player knows exactly which password to try.
        if (errCode === 'auth/timeout' || errCode === 'auth/network-request-failed'
            || (!isDefinitiveCodeError(err) && errCode !== 'auth/weak-password'
                && errCode !== 'auth/too-many-requests')) {
          resetUnknown = true;
          markStoredUnknown();
        }
        if (isDefinitiveCodeError(err)) {
          clearStoredCode();
          clearPasswordFields(); // definitive: no retry with these fields
          form.classList.add('hidden');
          // Invalid after an unknown outcome may mean the password
          // already changed on the first attempt (see verify path).
          showError(resetUnknown ? t.maybeReset : errorText(err));
          focusHome();
        } else if (errCode === 'auth/weak-password') {
          // Definitive rejection: this password was not set by this
          // or any earlier same-password attempt. Unlock to choose
          // a stronger one.
          resetUnknown = false;
          clearStoredUnknown();
          newField.disabled = false;
          confirmField.disabled = false;
          submit.disabled = false;
          submit.textContent = t.resetButton;
          showError(errorText(err));
        } else if (resetUnknown) {
          // Fields stay locked (values preserved for the retry);
          // only the submit re-arms, labelled for the same password.
          // too-many-requests after an unknown outcome lands here
          // too: it does not prove the first attempt did not land.
          newField.disabled = true;
          confirmField.disabled = true;
          submit.disabled = false;
          submit.textContent = t.retrySamePassword;
          showError(t.resetUnknown);
        } else {
          newField.disabled = false;
          confirmField.disabled = false;
          submit.disabled = false;
          submit.textContent = t.resetButton;
          showError(errorText(err));
        }
        showHome();
      });
    });
  });

  // Reveal the EN shell only after the handler above has run its
  // synchronous translation (registered second, so it runs second,
  // including that handler's early returns). The 3s head-script
  // timeout is the fallback if this never fires.
  document.addEventListener('DOMContentLoaded', function () {
    document.documentElement.classList.remove('i18n-pending');
  });
})();
