/* Sullam branded Firebase auth-action handler (v133).
   Firebase email links (verifyEmail / resetPassword) land here instead of
   the default firebaseapp.com page once the console action URL is set to
   this page. The oobCode is read once, stripped from the address bar, kept
   only in memory, and never logged or stored. */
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
  try {
    var theme = localStorage.getItem('sullam_theme');
    if (theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
    }
    localStorage.setItem('sullam_lang', lang);
  } catch (e) {}
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';

  // Strip the one-time code from the URL/history immediately; it lives
  // only in the `code` variable above from here on.
  try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}

  var TEXT = {
    ar: {
      checking: 'جارٍ التحقق…',
      verifyTitle: 'تأكيد الإيميل',
      verifyBody: 'اضغط الزر حتى تأكد إيميلك وتكدر تلعب تحدي اليوم.',
      verifyButton: 'تأكيد إيميلي',
      verifying: 'جارٍ تأكيد الإيميل…',
      verifiedTitle: 'تم تأكيد إيميلك ✓',
      verifiedBody: 'هسه تكدر تلعب تحدي اليوم وتنحسب نقاطك. دا نرجعك للعبة…',
      resetTitle: 'كلمة سر جديدة',
      resetBody: 'اكتب كلمة سر جديدة لحسابك:',
      newPassword: 'كلمة السر الجديدة',
      confirmPassword: 'أعد كتابة كلمة السر',
      resetButton: 'حفظ كلمة السر',
      resetting: 'جارٍ الحفظ…',
      resetDoneTitle: 'تم تغيير كلمة السر ✓',
      resetDoneBody: 'سجل دخولك بكلمة السر الجديدة. دا نرجعك للعبة…',
      home: 'الرجوع للعبة',
      badLinkTitle: 'الرابط ما يشتغل',
      badLink: 'هذا الرابط ناقص أو منتهي أو مستخدم قبل. اطلب رابط جديد من داخل اللعبة.',
      mismatch: 'كلمتا السر مو متطابقات.',
      tooShort: 'كلمة السر لازم تكون 6 حروف على الأقل.',
      weak: 'كلمة السر ضعيفة، اختر وحدة أقوى.',
      expired: 'انتهت صلاحية الرابط أو استُخدم قبل. اطلب رابط جديد من داخل اللعبة.',
      network: 'ماكو اتصال. شيّك النت وحاول مرة ثانية.',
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
      verifiedBody: 'You can now play the Daily Challenge and count your points. Taking you back to the game…',
      resetTitle: 'New password',
      resetBody: 'Choose a new password for your account:',
      newPassword: 'New password',
      confirmPassword: 'Repeat the new password',
      resetButton: 'Save password',
      resetting: 'Saving…',
      resetDoneTitle: 'Password changed ✓',
      resetDoneBody: 'Sign in with your new password. Taking you back to the game…',
      home: 'Back to the game',
      badLinkTitle: 'This link does not work',
      badLink: 'This link is incomplete, expired, or already used. Request a new one from inside the game.',
      mismatch: 'The two passwords do not match.',
      tooShort: 'Password must be at least 6 characters.',
      weak: 'That password is too weak, choose a stronger one.',
      expired: 'This link has expired or was already used. Request a new one from inside the game.',
      network: 'No connection. Check your internet and try again.',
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
    if (c === 'auth/too-many-requests') return t.tooMany;
    return t.generic;
  }

  document.addEventListener('DOMContentLoaded', function () {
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
    function badLink() {
      title.textContent = t.badLinkTitle;
      message.textContent = t.badLink;
      confirmBtn.classList.add('hidden');
      form.classList.add('hidden');
      showHome();
    }
    function succeed(titleText, bodyText) {
      title.textContent = titleText;
      message.textContent = bodyText;
      confirmBtn.classList.add('hidden');
      form.classList.add('hidden');
      clearError();
      showHome();
      setTimeout(function () { window.location.replace('./index.html'); }, 1800);
    }

    if (!code || (mode !== 'verifyEmail' && mode !== 'resetPassword')) {
      badLink();
      return;
    }
    if (!window.firebase || !window.SullamConfig || !window.SullamConfig.firebase) {
      title.textContent = t.badLinkTitle;
      showError(t.network);
      showHome();
      return;
    }

    if (!firebase.apps.length) firebase.initializeApp(window.SullamConfig.firebase);
    var auth = firebase.auth();
    auth.languageCode = lang;

    if (mode === 'verifyEmail') {
      // Wait for a tap instead of applying on load: mail scanners that
      // prefetch links must not burn the one-time code before the player
      // sees the page.
      title.textContent = t.verifyTitle;
      message.textContent = t.verifyBody;
      confirmBtn.textContent = t.verifyButton;
      confirmBtn.classList.remove('hidden');
      confirmBtn.addEventListener('click', function () {
        confirmBtn.disabled = true;
        confirmBtn.textContent = t.verifying;
        clearError();
        auth.applyActionCode(code).then(function () {
          succeed(t.verifiedTitle, t.verifiedBody);
        }).catch(function (err) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = t.verifyButton;
          showError(errorText(err));
          showHome();
        });
      });
      return;
    }

    // resetPassword: verify the code first (does not consume it), show
    // which account it belongs to, then collect the new password.
    title.textContent = t.checking;
    auth.verifyPasswordResetCode(code).then(function (email) {
      title.textContent = t.resetTitle;
      message.textContent = t.resetBody;
      if (email) {
        emailEl.textContent = email;
        emailEl.classList.remove('hidden');
      }
      document.getElementById('auth-new-label').textContent = t.newPassword;
      document.getElementById('auth-confirm-label').textContent = t.confirmPassword;
      document.getElementById('auth-reset-submit').textContent = t.resetButton;
      form.classList.remove('hidden');
      document.getElementById('auth-new-password').focus();
    }).catch(function () {
      badLink();
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      clearError();
      var next = document.getElementById('auth-new-password').value;
      var again = document.getElementById('auth-confirm-password').value;
      if (next.length < 6) { showError(t.tooShort); return; }
      if (next !== again) { showError(t.mismatch); return; }
      var submit = document.getElementById('auth-reset-submit');
      submit.disabled = true;
      submit.textContent = t.resetting;
      auth.confirmPasswordReset(code, next).then(function () {
        succeed(t.resetDoneTitle, t.resetDoneBody);
      }).catch(function (err) {
        submit.disabled = false;
        submit.textContent = t.resetButton;
        showError(errorText(err));
        showHome();
      });
    });
  });
})();
