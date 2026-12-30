/* Sullam accounts: email/guest sign-in, profile, leaderboards (no online rooms). */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };
  // Strip zero-width / bidi-control / control chars so names cannot spoof
  // another player with invisible characters (e.g. "admin\u200B").
  const cleanName = (raw, max = 40) => {
    // Slice by UTF-16 units (RTDB .length), never splitting a surrogate pair.
    let out = String(raw || '').normalize('NFKC')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (out.length > max) { out = out.slice(0, max); if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1); }
    return out.trim();
  };
  const RESERVED_NAMES = new Set(['admin','administrator','sullam','ayadiino','support','moderator','mod','owner','system','official','guest','player','ادمن','المشرف','الدعم','سلم','ضيف','لاعب']);
  // Offensive username filter (v130): profanity/insults AR+EN and insults
  // to God/Islam. Normal religious names (Abdullah, Mohammed, Ahmed,
  // عبدالله، محمد، نور الإسلام) must pass: religion words alone are fine,
  // only religion + hostility/insult combinations are blocked. Short or
  // ambiguous words (ass, sex, كس، زب) match whole segments only, so
  // Hassan/Essex/زبير pass; unambiguous words match as substrings.
  const OFFENSIVE_SUBSTRINGS = ['fuck','bitch','bastard','whore','slut','cunt','pussy','asshole','bullshit','shithole','motherfuck','faggot','nigger','nigga','porn','pedophile','paedophile','terrorist','rapist','sharmout','sharmuta','qahba','kahba','manyouk','manyuk','khaneeth','ibnalkalb','شرموط','قحبه','عاهره','منيوك','خنيث','لواطي','طيز','كسامك','كساختك','ابنالكلب','ابنالحمار','ياكلب','ياحمار','ينيك'];
  const OFFENSIVE_SEGMENTS = new Set(['ass','sex','cum','tit','tits','dick','cock','shit','piss','fck','btch','rape','nazi','hitler','kalb','himar','teez','tiz','كس','زب','عير','نيك','كلب','حمار','غبي','احمق','وسخ','قذر','حقير','سافل','منحط','تافه','خنزير','قرد','زباله','خره','خرا','قحبه','شرموطه','عاهره']);
  const NAME_ALLOW_SEGMENTS = new Set(['scunthorpe','essex','sexton','cumberland','hassan','kassem','qassem','assassin','mashita','dickens','cockburn','titus','analysis','grape','shiitake','زبير','نيكولاس','كساب']);
  const RELIGION_TERMS = ['allah','islam','muhammad','mohammed','muslim','quran','prophet','الله','الاسلام','اسلام','النبي','محمد','القران','الرسول','مسلم'];
  const HOSTILE_TERMS = ['fuck','hate','kill','anti','stupid','shit','bitch','dog','pig','death','burn','bomb','terror','ضد','عدو','يكره','كاره','اهانه','اساءه','قتل','حرق','كلب','حمار','غبي','وسخ','قذر','حقير','تافه','خنزير'];
  function isOffensiveName(raw) {
    const norm = String(raw || '').normalize('NFKC').toLowerCase()
      .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i')
      .replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't').replace(/\$/g, 's');
    const segments = norm.replace(/[^a-z0-9؀-ۿ]+/g, ' ').split(' ')
      .filter(Boolean).map((s) => s.replace(/(.)\1{2,}/g, '$1'));
    if (!segments.length) return false;
    if (segments.some((s) => OFFENSIVE_SEGMENTS.has(s))) return true;
    const joined = segments.filter((s) => !NAME_ALLOW_SEGMENTS.has(s)).join('');
    if (OFFENSIVE_SUBSTRINGS.some((w) => joined.includes(w))) return true;
    // Insult to God/Islam: explicit phrases (سب الله، لعن النبي...) or a
    // religion term combined with hostility. سبحان الله must pass, so
    // bare سب/لعن are not hostile terms on their own.
    const RELIGION_INSULT_PHRASES = ['سبالله','سبالنبي','شتمالله','لعنالله','لعنالنبي','كفربالله','ضدالاسلام','عدوالاسلام','يكرهالاسلام','اهانهالاسلام','اساءهالاسلام','ضدالنبي','عدوالنبي','fuckallah','fuckislam','fuckmuhammad','fuckmuslim','antiislam','antimuslim','hateislam','killmuslim'];
    if (RELIGION_INSULT_PHRASES.some((w) => joined.includes(w))) return true;
    if (RELIGION_TERMS.some((w) => joined.includes(w)) &&
        HOSTILE_TERMS.some((w) => joined.includes(w))) return true;
    return false;
  }
  // END offensive username filter
  const avatarNeed = (src) => { const a = AVATARS.find(([x]) => x === src); return a ? a[1] : null; };
  const Config = window.SullamConfig || {};
  const setGate = (open) => { const g = $('login-gate'); if (g) g.style.display = open ? '' : 'none'; document.body.classList.toggle('gate-open', !!open); };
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
  const applyAuthLanguage = () => { try { auth.languageCode = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar'; } catch (e) {} };
  // Firebase template action URL is blocked (v134): after the default
  // Firebase verify/reset page, continue back to the game home.
  const authActionSettings = () => ({ url: location.origin + '/index.html', handleCodeInApp: false });
  const db = firebase.database();
  let user = null;
  let authKnown = false;
  let authWatchdogFired = false; // 8s with no auth event: offer reload (v111)
  let authBusy = false;
  let authGen = 0; // bumped per auth event; stale async continuations abort (v102)
  let bannedRef = null;
  let avatarRenderGen = 0; // stale avatar/profile loads must not paint over a newer render/save (v117)

  // Registered = email login with a VERIFIED email (owner decision v92:
  // Daily requires verification). Guests and unverified email accounts
  // are blocked from Daily/leaderboards.
  const isRegisteredUser = (u) => Boolean(u && !u.isAnonymous && u.email && !u.email.endsWith('@sullam-guest.local') && u.emailVerified === true);
  const toast = (msg) => {
    if (window.SullamGame && window.SullamGame.toast) window.SullamGame.toast(msg);
  };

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
      modal.innerHTML = `<div class="sketch-card p-5 w-full max-w-[320px] text-center">
        <p class="text-2xl mb-1">🎉</p>
        <h3 class="font-black text-lg mb-2">فتحت أفاتار جديد!</h3>
        <img id="unlock-avatar-img" class="w-28 h-28 object-cover rounded-2xl mx-auto mb-2 border-2 border-[var(--border)]" alt="" />
        <p id="unlock-avatar-name" class="font-bold mb-4"></p>
        <button id="btn-unlock-use" class="sketch-btn btn-blue w-full py-2.5 text-sm mb-2">استخدمه هسه</button>
        <button id="btn-unlock-later" class="sketch-btn btn-paper w-full py-2.5 text-sm">بعدين</button>
      </div>`;
      document.body.appendChild(modal);
      modal.querySelector('#btn-unlock-later').addEventListener('click', () => modal.classList.add('hidden'));
      modal.querySelector('#btn-unlock-use').addEventListener('click', async () => {
        const srcNow = modal.dataset.src;
        const uid0 = modal.dataset.uid || '';
        modal.classList.add('hidden');
        if (!user || user.uid !== uid0 || avatarNeed(srcNow) === null) return;
        try {
          const stSnap = await withRetry(() => db.ref(`players/${uid0}/stats`).once('value'), 10000, 'profile stats');
          if (!user || user.uid !== uid0) return;
          if (num((stSnap.val() || {}).totalFound) / 10 < avatarNeed(srcNow)) { toast('هذا الأفاتار بعد ما انفتح'); return; }
          if (!user || user.uid !== uid0) return;
          await db.ref(`players/${uid0}`).update({ avatar: srcNow });
          avatarRenderGen += 1; // invalidate any profile/avatar load still in flight (v117)
          currentAvatar = srcNow;
          window.__sullamAvatar = srcNow;
          paintAccountAvatar();
          toast('صار هذا أفاتارك');
        } catch (e) { toast('تعذر حفظ الأفاتار'); }
      });
    }
    modal.dataset.src = src;
    modal.dataset.uid = user ? user.uid : '';
    modal.querySelector('#unlock-avatar-img').src = src;
    modal.querySelector('#unlock-avatar-name').textContent = name;
    modal.classList.remove('hidden');
  }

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
    } else if (user && user.photoURL && img) {
      img.src = user.photoURL;
      img.classList.remove('hidden');
      lab.classList.add('hidden');
    } else {
      lab.textContent = user ? ((user.displayName || '؟').slice(0, 1)) : '؟';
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

  const safePhoto = (v) => { const u = String(v || ''); return (u.length <= 500 && u.startsWith('https://')) ? u : ''; };
  const safeAvatar = (v) => AVATARS.some(([x]) => x === v) ? v : '';
  function renderAuthBar() {
    const bar = $('login-gate-card');
    if (!bar) return;
    bar.innerHTML = '';
    if (user) {
      const label = document.createElement('span');
      label.className = 'text-xs font-bold';
      const who = user.isAnonymous ? 'ضيف' : (user.displayName || user.email || 'لاعب');
      label.textContent = `مسجل دخول: ${who}`;
      const out = document.createElement('button');
      out.className = 'sketch-btn btn-paper px-3 py-1.5 text-xs';
      out.textContent = 'تسجيل خروج';
      out.addEventListener('click', () => signOutClean());
      bar.append(label, out);
      return;
    }
    const card = document.createElement('div');
    card.className = 'sketch-card p-5 w-full max-w-xl mx-auto text-center';
    card.innerHTML = `
      <h2 class="font-hand text-2xl font-bold mb-1">تسجيل الدخول للعب</h2>
      <p class="text-xs text-[var(--ink-muted)] mb-4">اختر طريقة الدخول حتى تلعب.</p>
      <form id="auth-email-form" method="post"><div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
        <input id="auth-email" type="email" aria-label="البريد الإلكتروني" dir="ltr" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="email@example.com" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none" />
        <input id="auth-password" type="password" aria-label="كلمة المرور" dir="ltr" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="كلمة المرور" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none" />
      </div>
      <div class="flex gap-2 mb-3">
        <button id="btn-email-signin" type="submit" class="sketch-btn btn-paper flex-1 py-2 text-xs">دخول بالإيميل</button>
        <button id="btn-email-register" type="button" class="sketch-btn btn-paper flex-1 py-2 text-xs">حساب جديد بالإيميل</button>
      </div>
      </form><button id="btn-forgot-password" class="text-xs font-bold underline mb-3">نسيت رمز حسابي</button>
      <button id="btn-guest-signin" class="sketch-btn btn-red w-full py-2.5 text-sm">الدخول كضيف</button>
      <div id="guest-name-step" class="hidden mt-3">
        <p class="text-xs text-[var(--ink-muted)] mb-2">اختر username خاص بيك — ما يقدر شخص ثاني ياخذه.</p>
        <input id="guest-name" type="text" aria-label="اسم المستخدم" maxlength="18" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="اكتب الـ username مالتك..." class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2.5 text-sm font-semibold focus:outline-none mb-1" />
        <p class="text-[11px] text-[var(--ink-muted)] mb-2">حرفين على الأقل، بدون مسافات</p>
        <button id="btn-guest-confirm" class="sketch-btn btn-red w-full py-2.5 text-sm">ابدأ اللعب بهذا الـ username</button>
        <button id="btn-guest-back" class="text-xs font-bold underline mt-2">رجوع لطرق الدخول</button>
      </div>`;
    bar.appendChild(card);
    $('btn-guest-signin').addEventListener('click', () => {
      ['auth-email','auth-password','btn-email-signin','btn-email-register','btn-forgot-password','btn-guest-signin'].forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
      const grid = card.querySelector('.grid'); if (grid) grid.classList.add('hidden');
      const flex = card.querySelector('.flex.gap-2'); if (flex) flex.classList.add('hidden');
      $('guest-name-step').classList.remove('hidden');
      $('guest-name').focus();
    });
    $('btn-guest-back').addEventListener('click', () => renderAuthBar());
    $('btn-guest-confirm').addEventListener('click', signInGuest);
    $('auth-email-form').addEventListener('submit', (e) => { e.preventDefault(); emailAuth(false); });
    $('guest-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') signInGuest(); });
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
    $('btn-email-register').addEventListener('click', () => emailAuth(true));
    $('btn-forgot-password').addEventListener('click', async () => {
      if (authBusy) { toast('جاري تسجيل الدخول… انتظر لحظة'); return; }
      const email = ($('auth-email').value || '').trim();
      if (!email) { toast('اكتب إيميلك أول وبعدين اضغط نسيت الرمز'); return; }
      // Busy + timeout (v115): a stalled send used to leave the button
      // live with no feedback, so repeated taps queued reset emails and
      // a hung request never resolved. authBusy also blocks a parallel
      // sign-in/register while the reset is in flight.
      authBusy = true;
      const btn = $('btn-forgot-password');
      const orig = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = 'جاري إرسال الرابط…'; }
      try {
        applyAuthLanguage();
        await withTimeout(auth.sendPasswordResetEmail(email, authActionSettings()), 10000, 'password reset');
        toast('انرسل رابط تغيير الرمز لإيميلك');
      } catch (e) { toast(authErrorText(e)); }
      finally {
        authBusy = false;
        const b2 = $('btn-forgot-password');
        if (b2 && b2 === btn) { b2.disabled = false; b2.textContent = orig; }
      }
    });
  }

  function authErrorText(e) {
    const code = (e && e.code) || '';
    if (code.includes('unauthorized-domain')) return 'رابط الموقع غير مضاف لنطاقات تسجيل الدخول المسموحة في Firebase — لازم ينضاف من لوحة Firebase';
    if (code.includes('internal-error')) return 'صار خطأ داخلي بتسجيل الدخول — حاول مرة ثانية (auth/internal-error)';
    if (code.includes('web-storage-unsupported') || code.includes('operation-not-supported')) return 'المتصفح يمنع نافذة الدخول — جرب مرة ثانية أو الدخول كضيف';
    if (code.includes('popup-closed') || code.includes('cancelled-popup')) return 'انغلقت نافذة الدخول قبل ما تكمل';
    if (code.includes('popup')) return 'انحظر نافذة الدخول — جرب الدخول كضيف أو بالإيميل';
    if (code.includes('user-not-found')) return 'هذا الإيميل غير مسجل — اضغط حساب جديد بالإيميل';
    if (code.includes('too-many-requests')) return 'محاولات كثيرة — انتظر دقائق وحاول مجدداً';
    if (code.includes('timeout')) return 'طال الاتصال — تحقق من النت وحاول مرة ثانية';
    if (code.includes('PERMISSION_DENIED') || code.includes('permission-denied')) return 'انرفض تسجيل الاسم — جرّب username ثاني';
    if (code.includes('network-request-failed')) return 'تعذر الاتصال — تحقق من النت وحاول مجدداً';
    if (code.includes('account-exists-with-different-credential')) return 'هذا الإيميل مسجل بطريقة دخول ثانية — جرب الدخول بالإيميل';
    if (code.includes('operation-not-allowed')) return 'طريقة الدخول هذه غير مفعلة حالياً';
    if (code.includes('wrong-password') || code.includes('invalid-credential')) return 'الإيميل أو كلمة المرور غير صحيحة';
    if (code.includes('email-already-in-use')) return 'هذا الإيميل مسجل — اضغط دخول بالإيميل';
    if (code.includes('weak-password')) return 'كلمة المرور ضعيفة — لازم حرف كبير وصغير ورقم';
    if (code.includes('invalid-email')) return 'اكتب إيميل صحيح';
    if (code.includes('api-key')) return 'مشكلة بمفتاح الدخول على هذا الرابط — جرب الدخول كضيف';
    return code ? `تعذر تسجيل الدخول (${code}) — حاول مرة ثانية` : 'تعذر تسجيل الدخول، حاول مرة ثانية';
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
    if (!u || u.isAnonymous || !u.email || u.email.endsWith('@sullam-guest.local')) return isRegisteredUser(u);
    try {
      await withTimeout((async () => { await u.reload(); await u.getIdToken(true); })(), 10000, 'verify refresh');
    } catch (e) {}
    return user === u && isRegisteredUser(u);
  }

  // v137 canonical username key — mirror of worker canonicalNameKey():
  // NFKC + Latin accent fold, strip tatweel/diacritics/invisibles,
  // Arabic folds, lowercase, strip non letter/digit; any letter from
  // a script other than Latin/Arabic rejects the name ('').
  const NAME_KEY_CHARSET = /^[a-z0-9\u0621-\u064A\u066E-\u06D3\u06FA-\u06FC\u06FF]+$/;
  function usernameKey(name) {
    let out = String(name || '').normalize('NFKC').normalize('NFD')
      .replace(/[\u0300-\u036F\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
      .normalize('NFC')
      .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/گ/g, 'ك').replace(/چ/g, 'ج').replace(/پ/g, 'ب').replace(/ڤ/g, 'ف')
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
      .toLowerCase();
    for (const ch of out) {
      if (/\p{L}/u.test(ch) && !NAME_KEY_CHARSET.test(ch)) return '';
    }
    return out.replace(/[^a-z0-9\u0621-\u064A\u066E-\u06D3\u06FA-\u06FC\u06FF]/g, '');
  }
  // Reserved even with leet substitutions and/or trailing digits
  // (admin, adm1n, 4dmin, admin123) — mirror of worker isReservedNameKey.
  function isReservedNameKey(key) {
    const k = String(key || '');
    if (!k) return true;
    const leet = (v) => v.replace(/0/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e')
      .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't').replace(/8/g, 'b');
    const noTrail = k.replace(/\d+$/, '');
    const leetL = (v) => leet(v.replace(/1/g, 'l')); // su11am -> sullam
    const variants = [k, noTrail, leet(k), leet(noTrail), leetL(k), leetL(noTrail)];
    // v139 reserved-contains mirror of worker: xadminx/sullamking are
    // reserved too; 'mod'/سلم/ضيف stay exact-only (modern/مسلم/مضيف).
    const contains = [...RESERVED_NAMES].filter((w) => w.length >= 4 && w !== 'ضيف');
    return variants.some((c) => RESERVED_NAMES.has(c))
      || variants.some((c) => contains.some((w) => c.includes(w)));
  }
  // Display name: only the chosen displayName/username. v137: NO
  // email-prefix fallback — an unclaimed prefix (admin@, ayad@) must
  // never pose as a player name; no displayName yet means لاعب until
  // the player claims a username in their profile.
  function safeDisplayName(u, max = 40) {
    if (!u) return 'لاعب';
    const raw = cleanName(u.displayName || (u.isAnonymous ? 'ضيف' : ''), max);
    const key = usernameKey(raw);
    if (!raw || key.length < 2 || isReservedNameKey(key) || isOffensiveName(raw)) return 'لاعب';
    return raw;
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

  // Claim a username for this uid. Read first: if we already own it there is
  // nothing to write (create-only RTDB rules would reject a same-value
  // rewrite); if someone else owns it, fail without a transaction.
  async function claimUsername(key, uid) {
    // Transaction only — no pre-read. On slow networks the extra RTDB
    // round-trip was where guest sign-in hung; the transaction itself
    // decides taken/free atomically (returning undefined aborts = taken).
    const ref = db.ref(`usernames/${key}`);
    const claim = await ref.transaction((cur) => (cur === null || cur === uid ? uid : undefined));
    return claim.committed;
  }

  // One retry on timeout/network failure: mobile connections stall a
  // single request often enough that failing the whole sign-in on the
  // first stall reads as "the button is broken".
  async function withRetry(fn, ms, label) {
    try { return await withTimeout(fn(), ms, label); }
    catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      if (!code.includes('timeout') && !code.includes('network')) throw e;
      return withTimeout(fn(), ms, label);
    }
  }

  async function signInGuest() {
    if (authBusy) { toast('جاري تسجيل الدخول… انتظر لحظة'); return; }
    if (!authKnown) { toast('جاري تجهيز تسجيل الدخول… حاول بعد ثواني'); return; }
    if (auth.currentUser) { toast('أنت مسجل دخول أصلاً'); return; }
    authBusy = true;
    const confirmBtn = $('btn-guest-confirm');
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'جاري الدخول…'; }
    const name = cleanName((($('guest-name') || {}).value || ''), 18);
    const key = usernameKey(name);
    if (key.length < 2 || !/[\p{L}\p{N}]/u.test(key)) { toast('اكتب username صحيح — حرفين على الأقل، بدون مسافات'); authBusy = false; if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'ابدأ اللعب بهذا الـ username'; } return; }
    if (isReservedNameKey(key)) { toast('هذا الاسم محجوز — اختر اسم ثاني'); authBusy = false; if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'ابدأ اللعب بهذا الـ username'; } return; }
    if (isOffensiveName(name)) { toast('هذا الاسم غير مقبول — اختر اسم ثاني'); authBusy = false; if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'ابدأ اللعب بهذا الـ username'; } return; }
    const progress = (t) => { const b = $('btn-guest-confirm'); if (b) b.textContent = t; };
    try {
      // Anonymous auth first, then claim via transaction. No username
      // pre-check read — it hung on slow mobile networks and the claim
      // transaction makes it redundant anyway.
      progress('جاري الدخول… (١/٣)');
      const cred = await withRetry(() => auth.signInAnonymously(), 25000, 'guest sign-in');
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
        try { await releaseUsernameClaim(key, cred.user.uid); } catch (eRel) {}
        if (auth.currentUser && auth.currentUser.uid === cred.user.uid) await withTimeout(auth.signOut(), 5000, 'guest rollback sign-out').catch(() => {}); // v120: stalled signOut must not wedge authBusy
        throw eClaim;
      }
      if (!claimed) {
        if (auth.currentUser && auth.currentUser.uid === cred.user.uid) await withTimeout(auth.signOut(), 5000, 'guest rollback sign-out').catch(() => {}); // v120: stalled signOut must not wedge authBusy
        toast('هذا الـ username مأخوذ — اختر واحد ثاني');
        return;
      }
      progress('جاري تجهيز حسابك… (٣/٣)');
      try {
        await withRetry(() => cred.user.updateProfile({ displayName: name }), 25000, 'profile');
        await withRetry(() => db.ref(`players/${cred.user.uid}`).update({ name, username: name, usernameKey: key, provider: 'guest' }), 25000, 'profile write');
      } catch (e2) {
        // Roll the claim back so a failed profile write cannot squat the name.
        try { await releaseUsernameClaim(key, cred.user.uid); } catch (e3) {}
        if (auth.currentUser && auth.currentUser.uid === cred.user.uid) await withTimeout(auth.signOut(), 5000, 'guest rollback sign-out').catch(() => {}); // v120: stalled signOut must not wedge authBusy // never sign out a switched-to account (v117)
        throw e2;
      }
      toast(`أهلاً ${name}`);
    } catch (e) {
      toast(authErrorText(e));
    } finally { authBusy = false; const b = $('btn-guest-confirm'); if (b) { b.disabled = false; b.textContent = 'ابدأ اللعب بهذا الـ username'; } }
  }

  async function emailAuth(register) {
    if (authBusy) { toast('جاري تسجيل الدخول… انتظر لحظة'); return; }
    if (!authKnown) { toast('جاري تجهيز تسجيل الدخول… حاول بعد ثواني'); return; }
    const email = ($('auth-email').value || '').trim();
    const password = $('auth-password').value || '';
    if (!email || !password) { toast('اكتب الإيميل وكلمة المرور'); return; }
    authBusy = true;
    try {
      if (register) {
        const cred = await withRetry(() => auth.createUserWithEmailAndPassword(email, password), 25000, 'email register');
        // Verification email on register (v91); Daily requires the
        // verified email (v92). A failed send must not fail the
        // registration — the profile banner offers resend.
        try {
          applyAuthLanguage();
          await withTimeout(cred.user.sendEmailVerification(authActionSettings()), 10000, 'verification email');
          toast('انشئ حسابك وانرسل رابط التأكيد لإيميلك — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك');
        } catch (e) {
          toast('انشئ حسابك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك');
        }
      } else {
        await withRetry(() => auth.signInWithEmailAndPassword(email, password), 25000, 'email sign-in');
      }
    } catch (e) { toast(authErrorText(e)); } finally { authBusy = false; }
  }


  async function signOutClean(opts = {}) {
    const uid0 = user ? user.uid : '';
    if (!uid0) return;
    if (!opts.force && user && user.isAnonymous && window.SullamDialog) {
      const ok = await window.SullamDialog.confirm('أنت داخل كضيف — تسجيل الخروج ينهي حساب الضيف ونقاطه، واسمك ممكن ينأخذ. متأكد؟', { title: 'تسجيل خروج الضيف', confirmText: 'تسجيل خروج', danger: true });
      if (!ok) return;
      if (!user || user.uid !== uid0) return;
    }
    clearUserLocalState();
    if (user && user.uid === uid0 && user.isAnonymous && user.displayName) {
      const key = usernameKey(user.displayName);
      if (key) {
        try {
          const released = await Promise.race([releaseUsernameClaim(key, uid0), new Promise((r) => setTimeout(() => r(false), 3000))]);
          if (!released) console.warn('[sullam] guest username claim was not released:', key);
        } catch (e) { console.warn('[sullam] guest username claim release failed:', e && e.code); }
      }
    }
    if (user && user.uid === uid0) await auth.signOut();
  }

  let prevUid = '';
  function clearUserLocalState() {
    avatarRenderGen += 1; // in-flight avatar loads belong to the old account (v117)
    currentAvatar = ''; window.__sullamAvatar = '';
    const pd = $('profile-drawer'); if (pd) pd.classList.add('hidden');
    const pb = $('profile-body'); if (pb) pb.innerHTML = ''; // no previous account data for next user
    document.body.classList.remove('overlay-open');
    try {
      ['sullam_daily','sullam_daily_claim','sullam_name','sullam_lb_name',
       'sullam_speed_best','sullam_seen','sullam_sugg_author','sullam_result_token'].forEach((k) => localStorage.removeItem(k));
    } catch (e) {}
    if (bannedRef) { try { bannedRef.off(); } catch (e) {} bannedRef = null; }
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
    toast('الاتصال بطيء — جارٍ التحقق من تسجيل الدخول، انتظر لحظة');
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
    user = u;
    if (window.SullamRetention && window.SullamRetention.setUser) window.SullamRetention.setUser(u ? u.uid : '');
    setGate(!u);
    if (bannedRef) { try { bannedRef.off(); } catch (e) {} bannedRef = null; }
    if (u) {
      // Live ban watch: banning a signed-in player forces sign-out now,
      // not only at next login.
      const uidB = u.uid;
      bannedRef = db.ref(`players/${uidB}/banned`);
      bannedRef.on('value', async (snap) => {
        if (snap.val() === true && user && user.uid === uidB && !stale()) {
          toast('هذا الحساب محظور من اللعب');
          await signOutClean({ force: true }); // banned: no cancel
        }
      }, () => {});
    }
    if (u) retryPendingRecord().catch(() => {});
    if (stale()) return;
    setGate(!u);
    if (!u) renderAuthBar();
    if (!u) clearUserLocalState();
    paintAccountAvatar();
    renderGoldenLeaderboard();
    if (window.SullamGame && window.SullamGame.updateDailyCard) window.SullamGame.updateDailyCard();
    if (u) {
      const uidA = u.uid;
      const avatarGenA = avatarRenderGen;
      db.ref(`players/${uidA}/avatar`).once('value').then((snap) => {
        if (!user || user.uid !== uidA || avatarGenA !== avatarRenderGen) return; // a newer render/save already painted (v117)
        const av = snap.val() || '';
        currentAvatar = avatarNeed(av) !== null ? av : '';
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
          const merged = { ...lock, uid: uidC };
          if (prevLocal && prevLocal.windowId === lock.windowId) {
            if (prevLocal.resultToken) merged.resultToken = prevLocal.resultToken;
            merged.recorded = Boolean(lock.recorded || prevLocal.recorded);
            merged.submittedLb = Boolean(lock.submittedLb || prevLocal.submittedLb);
            if (prevLocal.lbBoard) merged.lbBoard = prevLocal.lbBoard;
            if (prevLocal.lbEntryId) merged.lbEntryId = prevLocal.lbEntryId;
            if (prevLocal.lbName) merged.lbName = prevLocal.lbName;
          }
          localStorage.setItem('sullam_daily', JSON.stringify(merged));
        } else if (prevLocalDaily && prevLocalDaily.uid && prevLocalDaily.uid !== uidC) {
          try { localStorage.removeItem('sullam_daily'); } catch (e) {} // another account's record
        }
      } catch (e) {}
      if (!user || user.uid !== uidC || stale()) return;
      if (window.SullamGame) window.SullamGame.setPlayerName(safeDisplayName(u));
      db.ref(`players/${uidC}`).update({
        // v137: only write name from a real displayName — writing the
        // لاعب fallback would clobber the claimed profile name.
        ...(u.displayName ? { name: safeDisplayName(u) } : {}),
        email: (u.email && u.email.endsWith('@sullam-guest.local')) ? '' : (u.email || ''),
        provider: u.isAnonymous ? 'guest' : ((u.email && u.email.endsWith('@sullam-guest.local')) ? 'guest-pin' : ((u.providerData[0] || {}).providerId || 'email')),
        photo: u.photoURL || '',
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
      }).catch(() => {});
    }
  });


  /* ---------- Profile, stats, golden leaderboard, share, install ---------- */
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  // Service worker registration/update lives in js/theme-init.js.

  function todayKey() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Baghdad' });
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
    const baghdad = new Date(Date.now() + 3 * 3600 * 1000);
    const date = `${baghdad.getUTCFullYear()}-${String(baghdad.getUTCMonth() + 1).padStart(2, '0')}-${String(baghdad.getUTCDate()).padStart(2, '0')}`;
    return `${date}-0`;
  }


  // Server-side recording (v106): the verifier consumes the signed result
  // token and writes stats/boards itself. record_busy = the twin call
  // (recordResult vs challenge submit) holds the lease; wait and re-ask,
  // the second call then sees done/already instead of double-writing.
  async function serverRecord(token) { // v137: no client streak — server computes it
    for (let attempt = 0; ; attempt++) {
      try { return await window.SullamVerifier.record(token); }
      catch (e) {
        if (e && e.code === 'record_busy' && attempt < 4) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        throw e;
      }
    }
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

  async function recordResult(mode, score, found, roundId, opts = {}) {
    // v135: server-token recording ONLY. Legacy direct client writes to
    // stats/boards deleted (forgeable + double-count on partial failure;
    // live rules deny them anyway). No token / server failure = queue a
    // token retry, never write directly.
    if (!user) { toast('سجل دخولك حتى تنحفظ نتيجتك'); return false; }
    const uid0 = user.uid;
    if (!opts.token || !window.SullamVerifier || !window.SullamVerifier.record) return false;
    try {
      const resp = await serverRecord(opts.token);
      if (!user || user.uid !== uid0) return false;
      if (resp && resp.ok) {
        clearPendingRecord(uid0, roundId, mode);
        if (mode === 'daily') syncRetentionStreak(resp); // v137
        const newly = AVATARS.filter(([, need]) => need > (resp.prevFound || 0) / 10 && need <= (resp.newFound || 0) / 10);
        if (newly.length) { const [src, , nm] = newly[newly.length - 1]; setTimeout(() => { if (user && user.uid === uid0) showUnlockPopup(src, nm); }, 900); }
        renderGoldenLeaderboard();
        const drawer = $('profile-drawer');
        if (drawer && !drawer.classList.contains('hidden')) renderProfile();
        return true;
      }
      return false;
    } catch (e) {
      if (!user || user.uid !== uid0) return false;
      if (e && e.code === 'banned') return false;
      // v136: bad_token = expired/invalid result token (verifyResult
      // rejects exp too). It can never succeed on retry, so drop the
      // pending slot instead of re-queueing it on every sign-in.
      if (e && (e.code === 'bad_token' || e.code === 'expired' || e.code === 'token_expired')) {
        clearPendingRecord(uid0, roundId, mode);
        // v139 propagate: a dead Daily token recovers by clearing it
        // and resuming the server round (re-finish re-mints), which
        // only app.js can do — signal it instead of silently dropping.
        try { window.dispatchEvent(new CustomEvent('sullam:bad-token', { detail: { mode, roundId: roundId || '', windowId: opts.windowId || '' } })); } catch (e2) {}
        return false;
      }
      // Any other failure (network, record_unavailable): queue token
      // retry only, never fall back to direct writes. v136: preserve
      // the ORIGINAL queue time (opts.pendingAt from retryPendingRecord,
      // else any existing slot's at) so the 7-day window actually
      // expires instead of resetting on every failed retry.
      let at = Number(opts.pendingAt) || 0;
      if (!at) {
        try {
          const prev = JSON.parse(localStorage.getItem(pendingRecordKey(uid0, roundId, mode)) || 'null');
          if (prev && Number(prev.at)) at = Number(prev.at);
        } catch (e2) {}
      }
      if (!at) at = Date.now();
      if (Date.now() - at > 7 * 86400000) { clearPendingRecord(uid0, roundId, mode); return false; }
      try {
        savePendingRecord({ uid: uid0, mode, score, found, roundId: roundId || '', windowId: opts.windowId || '', token: opts.token, at }); // v137 windowId stamps daily flags on retry
      } catch (e2) {}
      toast('تعذر تأكيد حفظ النتيجة — نعيد المحاولة من تسجل دخولك');
      return false;
    }
  }
  let pendingRetryInFlight = false;
  async function retryPendingRecord() {
    if (!user || pendingRetryInFlight) return; // v137 online/focus + sign-in may race
    pendingRetryInFlight = true;
    try { await retryPendingRecordInner(); } finally { pendingRetryInFlight = false; }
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
      // Remove only this slot before attempting; a failure re-queues
      // the same keyed slot from recordResult, others stay untouched.
      try { localStorage.removeItem(key); } catch (e) {}
      if (Date.now() - (Number(pending.at) || 0) > 7 * 86400000) continue;
      const ok = await recordResult(pending.mode, pending.score, pending.found, pending.roundId, { token: pending.token || '', windowId: pending.windowId || '', pendingAt: Number(pending.at) || 0 }); // v136 preserve original at on requeue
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

  async function renderProfile() {
    const body = $('profile-body');
    if (!body) return;
    const renderGen = ++avatarRenderGen; // only the newest render may paint its async load (v117)
    // Pending avatar pick is per-open (v116): an unsaved pick from a
    // previous drawer open must not silently apply on the next save
    // (even a name-only save) or paint the header before saving.
    window.__sullamAvatar = currentAvatar;
    paintAccountAvatar();
    if (!user) {
      body.innerHTML = '<p class="text-sm mb-4">أنت غير مسجل دخول.</p>';
      const btn = document.createElement('button');
      btn.className = 'sketch-btn btn-blue w-full py-2.5 text-sm';
      btn.textContent = 'تسجيل الدخول';
      btn.addEventListener('click', () => {
        $('profile-drawer').classList.add('hidden');
        setGate(true);
        renderAuthBar();
      });
      body.appendChild(btn);
      return;
    }
    const name = safeDisplayName(user); // header fallback only; the name FIELD starts empty for a fresh profile (v139), never prefilled with the reserved لاعب fallback
    body.innerHTML = `
      <div class="flex items-center gap-3 mb-4">
        ${(!currentAvatar && user.photoURL) ? `<img src="${esc(user.photoURL)}" class="w-14 h-14 rounded-full border-2 border-[var(--border)] object-cover" alt="" />` : '<div id="profile-avatar-circle" class="w-14 h-14 rounded-full border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center text-3xl font-bold overflow-hidden shrink-0">' + (currentAvatar && currentAvatar.startsWith('assets/') ? `<img src="${esc(currentAvatar)}" class="w-full h-full object-cover rounded-full" alt="" />` : esc(currentAvatar || name.slice(0, 1))) + '</div>'}
        <div>
          <p class="font-bold i18n-skip">${esc(name)}</p>
          <p class="text-xs text-[var(--ink-muted)]" dir="ltr">${esc(user.email || 'حساب ضيف')}</p>
        </div>
      </div>
      <div id="profile-stats" class="sketch-soft p-3.5 mb-4 text-sm">جارٍ تحميل تقدمك…</div>
      ${(user.email && !user.emailVerified && !user.isAnonymous) ? '<div class="sketch-soft p-3.5 mb-4 text-sm"><p class="mb-2">إيميلك بعد ما تأكد — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم. شيّك السبام إذا ما وصلك الرابط.</p><button id="btn-resend-verify" class="sketch-btn btn-blue w-full py-2 text-xs">إعادة إرسال رابط التأكيد</button></div>' : ''}
      <label class="text-xs font-bold block mb-1" for="profile-name">الاسم</label>
      <input id="profile-name" type="text" maxlength="18" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="اختر username خاص بيك" value="${esc(user.displayName ? cleanName(user.displayName, 18) : '')}" class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm mb-2 focus:outline-none" />
      <label class="text-xs font-bold block mb-1">الأفاتار — كل 10 إجابات صحيحة = نقطة</label>
      <div id="avatar-picker" class="flex flex-wrap gap-2 mb-1"></div>
      <p id="avatar-hint" class="text-xs text-[var(--ink-muted)] mb-1"></p>
      <div class="h-2 rounded-full bg-[var(--bg-paper)] border border-[var(--border)] overflow-hidden mb-3"><div id="avatar-progress" class="h-full rounded-full" style="width:0%;background:var(--accent)"></div></div>
      <button id="btn-save-profile" class="sketch-btn btn-blue w-full py-2.5 text-sm mb-2">حفظ التعديلات</button>
      <button id="btn-install-app" class="sketch-btn btn-paper w-full py-2.5 text-sm mb-2">تثبيت اللعبة كتطبيق</button>
      <button id="btn-share-game" class="sketch-btn btn-paper w-full py-2.5 text-sm mb-2">مشاركة اللعبة / دعوة صديق</button>
      <a href="https://youtube.com/@ayadiino" target="_blank" rel="noopener" class="sketch-btn btn-yt w-full py-2.5 text-sm mb-2 flex items-center justify-center">قناة Ayadiino على يوتيوب</a>
      <button id="btn-profile-logout" class="sketch-btn btn-red w-full py-2.5 text-sm">تسجيل خروج</button>`;
    const resendBtn = $('btn-resend-verify');
    if (resendBtn) resendBtn.addEventListener('click', async () => { resendBtn.disabled = true; try { applyAuthLanguage(); await withTimeout(user.sendEmailVerification(authActionSettings()), 10000, 'verification email'); toast('انرسل رابط التأكيد لإيميلك — شيّك السبام إذا ما وصلك'); } catch (e) { toast(authErrorText(e)); } finally { resendBtn.disabled = false; } });
    $('btn-save-profile').addEventListener('click', async (ev) => {
      const saveBtn = ev.currentTarget;
      if (saveBtn.disabled) return;
      saveBtn.disabled = true;
      try { await saveProfileInner(); } finally { saveBtn.disabled = false; }
    });
    async function saveProfileInner() {
      const uid0 = user.uid;
      const newName = cleanName($('profile-name').value, 18);
      const rawAvatar = window.__sullamAvatar || '';
      const newAvatar = avatarNeed(rawAvatar) !== null ? rawAvatar : '';
      if (!newName) { toast('اكتب اسم صحيح'); return; }
      const key = usernameKey(newName);
      const oldKey = usernameKey(user.displayName || '');
      if (key.length < 2 || !/[\p{L}\p{N}]/u.test(key)) { toast('الاسم قصير أو غير صالح — اختر اسم ثاني'); return; }
      if (isReservedNameKey(key)) { toast('هذا الاسم محجوز — اختر اسم ثاني'); return; } // v139 no legacy exception: even keeping an old reserved name requires renaming
      if (isOffensiveName(newName)) { toast('هذا الاسم غير مقبول — اختر اسم ثاني'); return; } // v139 legacy offensive names must rename, avatar-only save no longer exempt
      let claimedNew = false;
      let renameStage = 'start'; // v139 rollback stage tracking
      const oldDisplayName = user.displayName || '';
      try {
        if (newAvatar && newAvatar !== currentAvatar) {
          const stSnap = await db.ref(`players/${uid0}/stats`).once('value');
          if (num((stSnap.val() || {}).totalFound) / 10 < avatarNeed(newAvatar)) {
            toast('هذا الأفاتار بعد ما انفتح — العب أكثر حتى تفتحه');
            return;
          }
        }
        const nameFields = { name: newName, username: newName, usernameKey: key };
        // v137: the saved name must be CLAIMED by this uid, always.
        // The old derived-name exceptions (email prefix shown in the
        // field, avatar-only save when someone else owned it) let an
        // unclaimed name pose as the player's identity; now a fresh
        // account picks a free username first, then saves.
        {
          const claimed = await withRetry(() => claimUsername(key, uid0), 10000, 'username claim');
          if (!user || user.uid !== uid0) { if (claimed && key !== oldKey) releaseUsernameClaim(key, uid0).catch(() => {}); return; }
          if (!claimed) { toast('هذا الاسم مأخوذ، اختر اسم ثاني'); return; }
          claimedNew = key !== oldKey;
        }
        renameStage = 'claimed';
        const u0 = user;
        await withRetry(() => u0.updateProfile({ displayName: newName }), 10000, 'profile update');
        renameStage = 'profileUpdated';
        if (!user || user.uid !== uid0) return;
        await withRetry(() => db.ref(`players/${uid0}`).update(newAvatar ? { ...nameFields, avatar: newAvatar } : nameFields), 10000, 'profile write');
        renameStage = 'dbWritten';
        if (!user || user.uid !== uid0) return;
        // Release the old claim (only if this uid owns it) so renames cannot
        // squat unlimited usernames.
        if (oldKey && oldKey !== key) {
          try { await releaseUsernameClaim(oldKey, uid0); } catch (e2) {}
        }
        if (window.SullamGame) window.SullamGame.setPlayerName(newName);
        avatarRenderGen += 1; // save wins over any profile load still in flight (v117)
        if (newAvatar) currentAvatar = newAvatar;
        paintAccountAvatar();
        toast('انحفظت تعديلات حسابك');
        renderProfile();
      } catch (e) {
        // v139 staged rollback: if the Auth displayName already moved
        // but the RTDB write failed, move it back before releasing
        // the new claim — otherwise displayName/usernameKey/claim
        // disagree and the board name falls back to لاعب.
        if (renameStage === 'profileUpdated' && user && user.uid === uid0) {
          try { await withTimeout(user.updateProfile({ displayName: oldDisplayName }), 5000, 'rename rollback'); } catch (e2) {}
        }
        if (claimedNew && renameStage !== 'dbWritten') {
          try { await releaseUsernameClaim(key, uid0); } catch (e2) {}
        }
        toast('تعذر حفظ التعديلات');
      }
    }
    $('btn-profile-logout').addEventListener('click', async () => {
      $('profile-drawer').classList.add('hidden');
      await signOutClean();
    });
    $('btn-share-game').addEventListener('click', () => shareGame());
    { const ib = $('btn-install-app');
      const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone;
      if (ib && standalone) ib.classList.add('hidden');
      else if (ib && !deferredInstall) ib.textContent = 'تثبيت اللعبة (من قائمة المتصفح)';
    }
    $('btn-install-app').addEventListener('click', async () => {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
      } else {
        toast('من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»');
      }
    });
    const profileUid = user.uid;
    try {
      const [snap, avSnap] = await withRetry(() => Promise.all([
        db.ref(`players/${profileUid}/stats`).once('value'),
        db.ref(`players/${profileUid}/avatar`).once('value'),
      ]), 10000, 'profile load');
      if (!user || user.uid !== profileUid || renderGen !== avatarRenderGen) return; // switched/re-rendered mid-load: don't paint stale account/avatar (v117)
      const st = snap.val() || {};
      // Always resync from RTDB, including "no avatar" — a stale pending
      // pick must not survive just because avSnap is empty (v116).
      currentAvatar = safeAvatar(avSnap.val() || '');
      window.__sullamAvatar = currentAvatar;
      paintAccountAvatar();
      const days = Object.entries(st.days || {}).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7);
      const picker = $('avatar-picker');
      if (picker) {
        const found = num(st.totalFound);
        const games = found / 10;
        const avatars = AVATARS;
        picker.innerHTML = '';
        const hint = $('avatar-hint');
        const nextAv = avatars.find(([, need]) => games < need);
        if (hint) hint.textContent = nextAv
          ? `نقاطك: ${Number(games.toFixed(1))} نقطة (${found} إجابة صحيحة) — الأفاتار الجاي ينفتح بـ ${nextAv[1]} نقطة`
          : `نقاطك: ${Number(games.toFixed(1))} نقطة (${found} إجابة صحيحة) — فتحت كل الأفاتارات`;
        const bar = $('avatar-progress');
        if (bar) {
          if (nextAv) {
            const prevNeed = Math.max(...avatars.filter(([, need]) => need <= games).map(([, need]) => need), 0);
            const pct = Math.min(100, Math.max(0, ((found - prevNeed * 10) / ((nextAv[1] - prevNeed) * 10)) * 100));
            bar.style.width = pct.toFixed(1) + '%';
          } else bar.style.width = '100%';
        }
        avatars.forEach(([src, need], idx) => {
          const b = document.createElement('button');
          const unlocked = games >= need;
          b.className = 'sketch-btn btn-paper w-14 h-14 relative overflow-hidden p-0';
          b.dataset.avatar = src;
          if (src === currentAvatar) b.style.outline = '3px solid var(--accent-2)';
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
          b.title = unlocked ? '' : `${need} نقطة`;
          b.addEventListener('click', () => {
            if (!unlocked) { toast(`ينفتح بعد ${need} نقطة — عندك ${Number(games.toFixed(1))} نقطة`); return; }
            window.__sullamAvatar = src;
            picker.querySelectorAll('button').forEach((x) => { x.style.outline = x.dataset.avatar === src ? '3px solid var(--accent-2)' : ''; });
            // Preview in the drawer only; header paints on save (v116).
            const circle = $('profile-avatar-circle');
            if (circle) circle.innerHTML = `<img src="${src}" class="w-full h-full object-cover rounded-full" alt="" />`;
            toast('اخترت الأفاتار — اضغط حفظ التعديلات');
          });
          picker.appendChild(b);
        });
      }
      const el = $('profile-stats');
      if (el) {
        el.innerHTML = `
          <p>الجولات: <strong>${num(st.games)}</strong> · مجموع النقاط: <strong>${num(st.totalScore)}</strong></p>
          <p>إجابات صحيحة: <strong>${num(st.totalFound)}</strong> · أفضل دقيقة ذهبية: <strong>${num(st.bestGolden)}</strong></p>
          ${days.length ? '<p class="font-bold mt-2 mb-1">الأيام السابقة:</p>' + days.map(([day, d]) => `<p class="text-xs">${esc(day)}: ${num(d.games)} جولة · ${num(d.score)} نقطة</p>`).join('') : '<p class="text-xs mt-2">العب أول جولة حتى يظهر تقدمك هنا.</p>'}`;
      }
    } catch (e) {
      const el = $('profile-stats');
      if (el && user && user.uid === profileUid && renderGen === avatarRenderGen) el.textContent = 'تعذر تحميل تقدمك — تحقق من النت وافتح البروفايل مرة ثانية';
    }
  }

  async function shareGame(text) {
    const url = location.protocol && location.protocol.startsWith('http')
      ? `${location.origin}${location.pathname}` : '';
    const data = { title: 'سُلَّم', text: text || 'تعال العب سُلَّم وياي — تحدي العشرة الكبار', url };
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
  async function fetchBoardEntries(path) {
    const attempts = [
      () => db.ref(path).orderByChild('score').limitToLast(50).once('value'),
      () => db.ref(path).once('value'),
      () => db.ref(path).once('value'),
    ];
    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
      try {
        const snap = await withTimeout(attempts[i](), 10000, 'leaderboard');
        const entries = [];
        snap.forEach((child) => entries.push({ key: child.key, value: child.val() }));
        return entries;
      } catch (e) {
        lastErr = e;
        const code = String((e && (e.code || e.message)) || '');
        if (window.console && console.warn) console.warn('leaderboard read failed', path, code);
        // Permission denied on the plain read too: retrying cannot help.
        if (i >= 1 && /permission|denied/i.test(code)) break;
      }
    }
    throw lastErr || new Error('leaderboard');
  }

  /* ---------- Daily Challenge leaderboard (leaderboardChallenge) ----------
     One create-only entry per registered player per day, keyed
     by uid, name taken from the profile — no free-text impersonation. */
  // v137: a failed challenge submit joins the pending-record queue
  // (server record writes stats+boards+challenge together), preserving
  // the original queue time so the 7-day expiry still applies.
  function queueChallengeRetry(done, uid0) {
    if (!done || !done.resultToken || !uid0) return;
    let at = 0;
    try {
      const prev = JSON.parse(localStorage.getItem(pendingRecordKey(uid0, done.roundId || '', 'daily')) || 'null');
      if (prev && Number(prev.at)) at = Number(prev.at);
    } catch (e) {}
    if (!at) at = Date.now();
    if (Date.now() - at > 7 * 86400000) return;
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
    try {
      const resp = await serverRecord(done.resultToken); // v137 server streak
      if (!user || user.uid !== uid0) return { ok: false, reason: 'account_changed' };
      if (resp && resp.ok) {
        syncRetentionStreak(resp);
        clearPendingRecord(uid0, done.roundId || '', 'daily');
        return { ok: true, already: Boolean(resp.already), name: cleanName(resp.name || '', 40) || 'لاعب', uid: uid0, streak: resp.streak };
      }
      queueChallengeRetry(done, uid0);
      return { ok: false, reason: 'server' };
    } catch (e) {
      if (!user || user.uid !== uid0) return { ok: false, reason: 'account_changed' };
      const steps = (e && e.data && e.data.stepsDone) || [];
      if (steps.includes('challenge')) return { ok: true, already: true, name: 'لاعب', uid: uid0 };
      if (e && e.code === 'banned') return { ok: false, reason: 'banned' };
      if (e && (e.code === 'bad_token' || e.code === 'expired' || e.code === 'token_expired')) {
        clearPendingRecord(uid0, done.roundId || '', 'daily');
        return { ok: false, reason: 'bad_token' }; // v139 caller clears token + resumes server round to re-mint
      }
      queueChallengeRetry(done, uid0); // v137: failure queues a pending retry
      return { ok: false, reason: 'network' };
    }
  }

  async function fetchChallengeLeaderboard(windowId) {
    const wid = /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(windowId || '')) ? windowId : challengeWindowId();
    try {
      const entries = await fetchBoardEntries(`leaderboardChallenge/${wid}`);
      const rows = [];
      entries.forEach(({ key, value: v }) => {
        if (!v || typeof v !== 'object') return;
        rows.push({
          _key: key,
          name: cleanName(v.name || 'لاعب', 40) || 'لاعب',
          score: Math.max(0, Math.min(130, Math.round(Number(v.score) || 0))),
          found: Math.max(0, Math.min(10, Math.round(Number(v.found) || 0))),
          total: Math.max(1, Math.min(10, Math.round(Number(v.total) || 10))),
          streak: Math.max(0, Math.min(3650, Math.round(Number(v.streak) || 0))),
          submittedAt: Number(v.submittedAt) || Number.MAX_SAFE_INTEGER,
        });
      });
      rows.sort((a, b) => (b.score - a.score) || (b.found - a.found) || (a.submittedAt - b.submittedAt));
      return { ok: true, rows: rows.slice(0, 20), myUid: user ? user.uid : '' };
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      return { ok: false, reason: /permission|denied/i.test(code) ? 'rules' : 'network', rows: [], myUid: user ? user.uid : '' };
    }
  }

  let lbTab = 'daily';
  let lbSeq = 0;
  function renderGoldenLeaderboard() {
    const list = $('golden-leaderboard-list');
    if (!list) return;
    const day = todayKey();
    const path = lbTab === 'daily' ? `leaderboardDaily/${day}`
      : lbTab === 'weekly' ? `leaderboardWeekly/${baghdadWeekKey()}`
      : lbTab === 'challenge' ? `leaderboardChallenge/${challengeWindowId()}`
      : 'leaderboardGolden';
    const tabAtStart = lbTab;
    const guestNote = $('lb-guest-note');
    if (guestNote) { guestNote.classList.toggle('hidden', isRegisteredUser(user)); guestNote.textContent = localStorage.getItem('sullam_lang')==='en' ? 'You are a guest or your email is unverified — your points do not count on the leaderboard.' : 'أنت ضيف أو إيميلك غير مؤكد — نقاطك ما تنحسب بلوحة المتصدرين.'; }
    const seq = ++lbSeq;
    document.querySelectorAll('[data-lb]').forEach((b) => {
      b.className = `sketch-btn ${b.dataset.lb === lbTab ? 'btn-blue' : 'btn-paper'} flex-1 py-1.5 text-xs`;
      b.onclick = () => { lbTab = b.dataset.lb; renderGoldenLeaderboard(); };
    });
    list.innerHTML = localStorage.getItem('sullam_lang')==='en' ? '<p class="text-xs text-[var(--ink-muted)]">Loading leaderboard…</p>' : '<p class="text-xs text-[var(--ink-muted)]">جارٍ تحميل الترتيب...</p>';
    fetchBoardEntries(path)
      .then((entries) => {
        if (seq !== lbSeq) return; // a newer tab render superseded this one
        const cap = tabAtStart === 'golden' ? 600 : tabAtStart === 'challenge' ? 130 : 10000000;
        const rows = [];
        entries.forEach(({ value: v }) => {
          if (!v || typeof v !== 'object') return;
          rows.push({
            name: cleanName(v.name || 'لاعب', 40) || 'لاعب',
            score: Math.min(num(v.score), cap),
          });
        });
        rows.sort((a, b) => b.score - a.score);
        rows.splice(10);
        list.innerHTML = rows.length
          ? rows.map((r, i) => `<p class="text-sm py-1 border-b border-dashed border-[var(--border)]">${i + 1}. <span class="i18n-skip">${esc(r.name)}</span> — <strong>${r.score}</strong> ${localStorage.getItem('sullam_lang')==='en'?'points':'نقطة'}</p>`).join('')
          : (localStorage.getItem('sullam_lang')==='en' ? '<p class="text-xs text-[var(--ink-muted)]">No results yet — play and be first.</p>' : '<p class="text-xs text-[var(--ink-muted)]">لا نتائج بعد — العب وكن أول المتصدرين.</p>');
      })
      .catch((e) => {
        if (seq !== lbSeq) return;
        const denied = /permission|denied/i.test(String((e && (e.code || e.message)) || ''));
        const en = localStorage.getItem('sullam_lang')==='en';
        const msg = denied
          ? (en ? 'The leaderboard is unavailable right now.' : 'اللوحة غير متاحة حالياً.')
          : (en ? 'Could not load the leaderboard — check your connection.' : 'تعذر تحميل الترتيب — تحقق من النت.');
        list.innerHTML = `<p class="text-xs text-[var(--accent)] font-semibold">${msg}</p><button type="button" id="lb-retry-btn" class="sketch-btn btn-paper px-3 py-1 text-xs mt-2">${en ? 'Retry' : 'إعادة المحاولة'}</button>`;
        const rb = $('lb-retry-btn'); if (rb) rb.onclick = () => renderGoldenLeaderboard();
      });
  }

  // Wire leaderboard tabs immediately (before auth resolves) so the home
  // board is never dead while sign-in is still loading.
  renderGoldenLeaderboard();
  const shareHomeBtn = $('btn-share-home');
  if (shareHomeBtn) shareHomeBtn.addEventListener('click', () => shareGame());
  const installHomeBtn = $('btn-install-home');
  function syncInstallBtn() {
    if (!installHomeBtn) return;
    const installed = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    installHomeBtn.classList.toggle('hidden', Boolean(installed));
    installHomeBtn.textContent = deferredInstall ? 'تثبيت اللعبة كتطبيق' : 'تثبيت اللعبة (من قائمة المتصفح)';
  }
  window.addEventListener('beforeinstallprompt', () => setTimeout(syncInstallBtn, 0));
  window.addEventListener('appinstalled', () => { deferredInstall = null; syncInstallBtn(); });
  syncInstallBtn();
  if (installHomeBtn) installHomeBtn.addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) {}
      deferredInstall = null; syncInstallBtn();
    } else {
      toast('من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»');
    }
  });
  const accountBtn = $('btn-account');
  if (accountBtn) {
    accountBtn.addEventListener('click', () => {
      if (window.SullamSound) window.SullamSound.open();
      $('profile-drawer').classList.remove('hidden'); document.body.classList.add('overlay-open'); renderProfile();
    });
  }
  // One close path for X and Android/browser Back (v118): Back used to
  // hide the drawer in app.js only, leaving body scroll locked
  // (overlay-open) and an unsaved avatar pick live.
  function closeProfile() {
    const pd = $('profile-drawer'); if (pd) pd.classList.add('hidden');
    document.body.classList.remove('overlay-open');
    window.__sullamAvatar = currentAvatar; paintAccountAvatar(); // drop unsaved pick (v116)
  }
  const closeProfileBtn = $('btn-close-profile');
  if (closeProfileBtn) closeProfileBtn.addEventListener('click', closeProfile);

  // v137: pending records retry when connectivity/focus returns, not
  // only at sign-in (a tab left open through a network drop).
  window.addEventListener('online', () => { retryPendingRecord().catch(() => {}); });
  window.addEventListener('focus', () => { retryPendingRecord().catch(() => {}); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) retryPendingRecord().catch(() => {});
  });

  async function saveDailyLock(lock) {
    if (!user || !lock) return;
    const uid0 = user.uid;
    // Strip resultToken (and anything else): RTDB rules $other:false
    // rejects the whole lock if the token rides along, and the signed
    // token must never sit in a client-writable node (v111).
    const clean = {};
    ['date','windowId','questionId','claimId','completedAt','score','found','total','slots','recorded','submittedLb','lbBoard'].forEach((k) => { if (lock[k] !== undefined) clean[k] = lock[k]; });
    try { await db.ref(`players/${uid0}/dailyLock`).set(clean); } catch (e) {}
  }

  window.SullamMultiplayer = { closeProfile, recordResult, shareGame, renderGoldenLeaderboard, submitChallengeResult, fetchChallengeLeaderboard, claimDailyAttempt, saveDailyLock,
    getUid: () => (user ? user.uid : ''),
    isGuest: () => !user || user.isAnonymous,
    authState: () => !user ? 'none' : user.isAnonymous ? 'guest' : isRegisteredUser(user) ? 'registered' : 'unverified',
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
