/* Sullam real multiplayer: email/guest sign-in + Firebase RTDB rooms.
   No ghost players: every player in a room is a signed-in person. */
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
  const RESERVED_NAMES = new Set(['admin','administrator','sullam','ayad','ayadiino','support','moderator','mod','owner','system','official','guest','player','ادمن','المشرف','الدعم','سلم','ضيف','لاعب']);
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
  const db = firebase.database();
  let user = null;
  let roomCode = null;
  let roomRef = null;
  let isHost = false;
  let startedQuestionId = null;
  let lastEmotes = {};
  let prevPlayerUids = new Set();
  let roomHostUid = '';
  let roomVisibility = 'private';
  let roomStatus = 'lobby';
  let roomStartedAt = 0;
  let roomTimerSecs = 90;
  let roomPlayersCache = {};
  let roomRoundId = '';
  let authKnown = false;
  let authBusy = false;
  let matchmakingRef = null;
  let mergingWorld = false;
  let hostAbsentSince = 0;
  let hostGraceTimer = null;
  let finishedWrittenFor = '';
  let queueTimer = null;
  let queueCode = '';
  let queueLastWrite = 0;
  let emotesSeeded = false;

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
          const stSnap = await db.ref(`players/${uid0}/stats`).once('value');
          if (num((stSnap.val() || {}).totalFound) / 10 < avatarNeed(srcNow)) { toast('هذا الأفاتار بعد ما انفتح'); return; }
          if (!user || user.uid !== uid0) return;
          await db.ref(`players/${uid0}`).update({ avatar: srcNow });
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
  function playerNode() {
    return {
      name: cleanName(user.displayName || (user.isAnonymous ? 'ضيف' : (user.email || 'لاعب').split('@')[0]), 40) || 'لاعب',
      photo: safePhoto(user.photoURL),
      avatar: safeAvatar(currentAvatar),
      attempts: 5,
      done: false,
      score: 0,
      found: 0,
      ready: true,
      joinedAt: firebase.database.ServerValue.TIMESTAMP,
      lastSeen: firebase.database.ServerValue.TIMESTAMP,
      roundId: '',
      online: true,
    };
  }

  // Presence: disconnect/reload marks offline, never deletes membership,
  // so a lobby reload can repair itself instead of vanishing.
  function armPresence(code) {
    if (!user || !code) return;
    const meRef = db.ref(`rooms/${code}/players/${user.uid}`);
    meRef.onDisconnect().cancel();
    meRef.onDisconnect().update({ online: false, lastSeen: firebase.database.ServerValue.TIMESTAMP });
  }
  let presenceRepairAt = 0;
  function repairPresence(code, room) {
    if (!user || !code || roomCode !== code) return;
    const me = room && room.players && room.players[user.uid];
    const inRoster = Boolean(room && room.roster && room.roster[user.uid]);
    const canRepair = me || inRoster || (room && room.hostUid === user.uid) || room.status === 'lobby' || room.status === 'finished';
    if (!canRepair || (me && me.online !== false)) return;
    if (Date.now() - presenceRepairAt < 3000) return;
    presenceRepairAt = Date.now();
    const uid0 = user.uid;
    const patch = me
      ? { online: true, lastSeen: firebase.database.ServerValue.TIMESTAMP }
      : playerNode();
    db.ref(`rooms/${code}/players/${uid0}`).update(patch)
      .then(() => { if (user && user.uid === uid0 && roomCode === code) armPresence(code); })
      .catch(() => {});
  }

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
      <h2 class="font-hand text-2xl font-bold mb-1">تسجيل الدخول للعب الجماعي</h2>
      <p class="text-xs text-[var(--ink-muted)] mb-4">اختر طريقة الدخول حتى تنشئ غرفة أو تنضم لأصدقائك.</p>
      <form id="auth-email-form"><div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
        <input id="auth-email" type="email" dir="ltr" placeholder="email@example.com" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none" />
        <input id="auth-password" type="password" dir="ltr" placeholder="كلمة المرور" class="w-full min-w-0 bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm focus:outline-none" />
      </div>
      <div class="flex gap-2 mb-3">
        <button id="btn-email-signin" type="submit" class="sketch-btn btn-paper flex-1 py-2 text-xs">دخول بالإيميل</button>
        <button id="btn-email-register" type="button" class="sketch-btn btn-paper flex-1 py-2 text-xs">حساب جديد بالإيميل</button>
      </div>
      </form><button id="btn-forgot-password" class="text-xs font-bold underline mb-3">نسيت رمز حسابي</button>
      <button id="btn-guest-signin" class="sketch-btn btn-red w-full py-2.5 text-sm">الدخول كضيف</button>
      <div id="guest-name-step" class="hidden mt-3">
        <p class="text-xs text-[var(--ink-muted)] mb-2">اختر username خاص بيك — ما يقدر شخص ثاني ياخذه.</p>
        <input id="guest-name" type="text" maxlength="18" placeholder="اكتب الـ username مالتك..." class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2.5 text-sm font-semibold focus:outline-none mb-1" />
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
    $('btn-email-register').addEventListener('click', () => emailAuth(true));
    $('btn-forgot-password').addEventListener('click', async () => {
      const email = ($('auth-email').value || '').trim();
      if (!email) { toast('اكتب إيميلك أول وبعدين اضغط نسيت الرمز'); return; }
      try {
        await auth.sendPasswordResetEmail(email);
        toast('انرسل رابط تغيير الرمز لإيميلك');
      } catch (e) { toast(authErrorText(e)); }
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

  function usernameKey(name) {
    return cleanName(name, 40).toLowerCase().replace(/[.#$[\]/\s]/g, '');
  }

  // Release a username claim only if this uid owns it.
  // NOTE: a transaction whose update fn returns undefined for the initial
  // null placeholder (no cached value) ABORTS before reaching the server,
  // which is why the old transaction-based release silently never deleted
  // the claim and the name stayed "taken" after guest sign-out. Read first,
  // then remove.
  async function releaseUsernameClaim(key, uid) {
    if (!key || !uid) return false;
    const ref = db.ref(`usernames/${key}`);
    const snap = await ref.once('value');
    if (snap.val() !== uid) return false;
    await ref.remove();
    return true;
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

  // Room ops: same anti-hang treatment as guest sign-in (v89). Every RTDB
  // await gets a timeout + one retry and a visible step, so a stalled
  // mobile connection can never leave create/join/start silently dead.
  const roomOp = (fn, label) => withRetry(fn, 10000, label);
  function roomErrorText(e, fallback) {
    const code = String((e && (e.code || e.message)) || '');
    if (code.includes('timeout') || code.includes('network')) return 'طال الاتصال — تحقق من النت وحاول مرة ثانية';
    return fallback + (code ? ': ' + code : '');
  }
  function setBtnBusy(id, busyText) {
    const b = $(id); if (!b) return () => {};
    const orig = b.textContent;
    b.disabled = true; b.textContent = busyText;
    return () => { const b2 = $(id); if (b2) { b2.disabled = false; if (b2.textContent === busyText) b2.textContent = orig; } };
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
    if (RESERVED_NAMES.has(key)) { toast('هذا الاسم محجوز — اختر اسم ثاني'); authBusy = false; if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'ابدأ اللعب بهذا الـ username'; } return; }
    const progress = (t) => { const b = $('btn-guest-confirm'); if (b) b.textContent = t; };
    try {
      // Anonymous auth first, then claim via transaction. No username
      // pre-check read — it hung on slow mobile networks and the claim
      // transaction makes it redundant anyway.
      progress('جاري الدخول… (١/٣)');
      const cred = await withRetry(() => auth.signInAnonymously(), 25000, 'guest sign-in');
      progress('جاري حجز الاسم… (٢/٣)');
      const claimed = await withRetry(() => claimUsername(key, cred.user.uid), 25000, 'username claim');
      if (!claimed) {
        await auth.signOut();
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
        await auth.signOut().catch(() => {});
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
          await cred.user.sendEmailVerification();
          toast('انشئ حسابك وانرسل رابط التأكيد لإيميلك — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك');
        } catch (e) {
          toast('انشئ حسابك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك');
        }
      } else {
        await withRetry(() => auth.signInWithEmailAndPassword(email, password), 25000, 'email sign-in');
      }
    } catch (e) { toast(authErrorText(e)); } finally { authBusy = false; }
  }


  function requireUser() {
    if (user) return true;
    toast('سجل دخولك أول حتى تلعب ويا أصدقائك');
    setGate(true); renderAuthBar();
    return false;
  }

  function genCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'SL';
    const rnd = new Uint32Array(6);
    (window.crypto || {}).getRandomValues ? crypto.getRandomValues(rnd) : rnd.forEach((_, i) => { rnd[i] = Math.floor(Math.random() * 4294967296); });
    for (let i = 0; i < 6; i++) out += chars[rnd[i] % chars.length];
    return out;
  }

  function stopQueueHeartbeat() { if (queueTimer) { clearInterval(queueTimer); queueTimer = null; } queueCode = ''; }
  async function queuePublicLobby(code) {
    if (!user || !code) return;
    const lang = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar';
    const write = () => { queueLastWrite = Date.now(); return db.ref(`matchmaking/${user.uid}`).set({ roomCode: code, lang, at: firebase.database.ServerValue.TIMESTAMP }); };
    if (queueCode === code && Date.now() - queueLastWrite < 60_000) return; // snapshot spam guard
    await write();
    db.ref(`matchmaking/${user.uid}`).onDisconnect().remove();
    if (queueCode !== code || !queueTimer) {
      stopQueueHeartbeat(); queueCode = code;
      // Heartbeat: queue entries older than 10 min are ignored by searchers,
      // so a waiting public host refreshes `at` every 3 minutes.
      queueTimer = setInterval(() => {
        if (!user || roomCode !== code || !isHost || roomVisibility !== 'public' || roomStatus !== 'lobby') { stopQueueHeartbeat(); return; }
        write().catch(() => {});
      }, 3 * 60 * 1000);
    }
  }
  function detachMatchmaking() {
    if (matchmakingRef) { try { matchmakingRef.off(); } catch (e) {} matchmakingRef = null; }
  }
  function removeQueue() {
    stopQueueHeartbeat();
    if (user) db.ref(`matchmaking/${user.uid}`).remove().catch(() => {});
  }
  function renderLobby(players) {
    const lp = $('lobby-players');
    if (!lp) return;
    lp.textContent = '';
    const list = Object.entries(players || {}).filter(([, pl]) => pl && pl.online !== false);
    const lc=$('lobby-count'); if(lc) lc.textContent=String(list.length);
    if (!list.length) {
      lp.innerHTML = '<span class="text-xs text-[var(--ink-muted)]">بانتظار اللاعبين… شارك الكود ويا أصدقائك</span>';
      return;
    }
    const status = $('lobby-status');
    const startBtn = $('btn-start-created-room');
    const host = user && roomHostUid === user.uid;
    if (status) status.textContent = host
      ? `أنت صاحب ${roomVisibility === 'public' ? 'الغرفة العامة (3 الى 6 لاعبين)' : 'الغرفة الخاصة'} — ${list.length} لاعب، ${list.length >= (roomVisibility === 'public' ? 3 : 2) ? 'اضغط ابدأ من تجهزون' : 'بانتظار لاعبين بعد'}`
      : `انضممت للغرفة — ${list.length} لاعب، بانتظار صاحب الغرفة يبدأ الجولة`;
    const regenBtn = $('btn-regen-code');
    if (regenBtn) regenBtn.classList.toggle('hidden', !host);
    if (startBtn) {
      startBtn.disabled = !host;
      startBtn.textContent = host ? `ابدأ الجولة الآن (${list.length} لاعب)` : 'بانتظار صاحب الغرفة…';
      startBtn.style.opacity = host ? '' : '0.55';
    }
    list.forEach(([uid, p]) => {
      const sp = document.createElement('span');
      const me = user && uid === user.uid;
      sp.className = `text-xs px-2.5 py-0.5 rounded-full border border-[var(--border)] ${me ? 'bg-[var(--ink)] text-[var(--bg-paper)] font-bold' : 'bg-[var(--bg-card)]'}`;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'i18n-skip';
      nameSpan.textContent = (p && p.name) || 'لاعب';
      sp.appendChild(nameSpan);
      if (me) sp.appendChild(document.createTextNode(' (أنت)'));
      lp.appendChild(sp);
    });
  }

  function listenRoom(code) {
    if (roomRef) roomRef.off();
    emotesSeeded = false;
    roomCode = code;
    try { sessionStorage.setItem('sullam_room', code); } catch (e) {}
    roomRef = db.ref(`rooms/${code}`);
    roomRef.on('value', (snap) => {
      const room = snap.val();
      if (!room) {
        const deadRef = roomRef;
        roomRef = null; roomCode = null; isHost = false; roomHostUid = '';
        roomStatus = 'lobby'; roomStartedAt = 0; roomPlayersCache = {};
        prevPlayerUids = new Set(); lastEmotes = {}; emotesSeeded = false; startedQuestionId = null; stopQueueHeartbeat();
        try { sessionStorage.removeItem('sullam_room'); } catch (e) {}
        if (deadRef) { try { deadRef.off(); } catch (e) {} }
        clearInviteUi();
        if (window.SullamGame && window.SullamGame.setRoomCode) window.SullamGame.setRoomCode(null);
        toast('انتهت الغرفة أو انحذفت');
        return;
      }
      roomStatus = room.status || 'lobby';
      if (roomStatus === 'playing') detachMatchmaking();
      roomStartedAt = Number(room.startedAt) || 0;
      roomTimerSecs = Number(room.timerSecs) || 90;
      roomPlayersCache = room.players || {};
      isHost = user && room.hostUid === user.uid;
      roomHostUid = room.hostUid || '';
      roomVisibility = room.visibility || 'private';
      if ((room.lang === 'ar' || room.lang === 'en') && window.SullamI18n && window.SullamI18n.setLangSession) window.SullamI18n.setLangSession(room.lang);
      roomRoundId = room.roundId || '';
      const visSel = $('room-visibility-select');
      if (visSel) { visSel.value = roomVisibility; visSel.disabled = true; visSel.title = 'نوع الغرفة يثبت من تنشئها'; }
      ['btn-leave-room','btn-leave-room-play'].forEach((id) => { const b = $(id); if (b) b.classList.remove('hidden'); });
      armPresence(code);
      repairPresence(code, room);
      if (window.SullamGame && window.SullamGame.setRoomVisibility) window.SullamGame.setRoomVisibility(roomVisibility);
      const nowUids = new Set(Object.keys(room.players || {}));
      nowUids.forEach((uid) => {
        if (!prevPlayerUids.has(uid) && prevPlayerUids.size && user && uid !== user.uid) {
          toast(`انضم ${(room.players[uid] && room.players[uid].name) || 'لاعب'} للغرفة — صرتوا ${nowUids.size} لاعبين`);
        }
      });
      prevPlayerUids = nowUids;
      renderLobby(room.players);
      // Public lobby host stays discoverable: queue on create/rematch/
      // migration-win and heartbeat while waiting; stop when not host/lobby.
      if (isHost && roomVisibility === 'public' && room.status === 'lobby') queuePublicLobby(code).catch(() => {});
      else stopQueueHeartbeat();
      if (room.status === 'lobby' && startedQuestionId) {
        // Host sent everyone back for a rematch: leave results, reset own
        // done/score so the next round's all-done gate is clean.
        startedQuestionId = null; finishedWrittenFor = '';
        if (user && room.players && room.players[user.uid]) syncScore(0, 0, 5, false);
        if (window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
      }
      if (window.SullamGame) {
        window.SullamGame.setRoomPlayers(room.players || {}, user ? user.uid : '');
      }
      if (user && room.hostUid && room.players && (!room.players[room.hostUid] || room.players[room.hostUid].online === false) && room.players[user.uid]) {
        if (!hostAbsentSince) hostAbsentSince = Date.now();
        const oldest = Object.entries(room.players).filter(([,pl]) => pl && pl.online !== false).sort((a, b) => ((a[1] && a[1].joinedAt) || 0) - ((b[1] && b[1].joinedAt) || 0))[0];
        // Grace for everyone: a host reload marks offline briefly and must
        // not lose the room. Re-read after grace (no snapshot may fire).
        if (Date.now() - hostAbsentSince < 8000) {
          if (!hostGraceTimer) hostGraceTimer = setTimeout(() => { hostGraceTimer = null; if (roomRef && roomCode === code) roomRef.once('value').then((sn) => { const r2 = sn.val(); if (r2 && roomCode === code) repairPresence(code, r2); }).catch(() => {}); if (roomCode === code) listenRoom(code); }, 8500);
        } else if (oldest) {
          db.ref(`rooms/${code}/hostUid`).transaction((cur) => (cur && room.players[cur] && room.players[cur].online !== false) ? cur : user.uid).then((r) => {
            if (r.committed && r.snapshot.val() === user.uid) { toast('صاحب الغرفة طلع — صرت أنت صاحب الغرفة'); if (roomVisibility === 'public' && roomStatus === 'lobby') queuePublicLobby(code).catch(() => {}); }
          }).catch(() => {});
        }
      } else hostAbsentSince = 0;
      // Host marks finished when everyone done (rematch gate / reveal).
      if (isHost && room.status === 'playing') {
        const ps = Object.values(room.players || {}).filter((pl) => pl && pl.online !== false);
        if (ps.length && ps.every((pl) => pl && pl.done) && finishedWrittenFor !== (room.roundId || code)) {
          finishedWrittenFor = room.roundId || code;
          db.ref(`rooms/${code}/status`).set('finished').catch(() => {});
        }
      }
      Object.entries(room.players || {}).forEach(([uid, rawP]) => {
        const p = rawP && typeof rawP === 'object' ? rawP : {};
        if (!emotesSeeded) { if (p.emoteAt) lastEmotes[uid] = p.emoteAt; return; } // seed: no stale replay on join/reload
        if (user && uid === user.uid) return;
        if (['😎','🔥','😱','👏','🐢'].includes(p.emote) && p.emoteAt && p.emoteAt !== lastEmotes[uid]) {
          lastEmotes[uid] = p.emoteAt;
          if (window.SullamGame && window.SullamGame.showEmote) window.SullamGame.showEmote(p.name || 'لاعب', p.emote);
        }
      });
      emotesSeeded = true;
      const enterBtn = $('btn-enter-round');
      if (enterBtn) enterBtn.classList.toggle('hidden', !(room.status === 'playing' && startedQuestionId !== (room.roundId || room.questionId)));
      if (room.status === 'playing' && room.questionId && (room.roundId || room.questionId) !== startedQuestionId) {
        startedQuestionId = room.roundId || room.questionId;
        const tryLoad = async (attempt) => {
          if (!window.SullamGame) return;
          const ok = await window.SullamGame.loadRoomQuestion(room.questionId, code, room.startedAt, room.timerSecs, room.roundId).catch(() => false);
          if (ok) { const b = $('btn-enter-round'); if (b) b.classList.add('hidden'); return; }
          if (attempt < 3 && roomCode === code) setTimeout(() => tryLoad(attempt + 1), [2000, 5000, 10000][attempt]);
          else { startedQuestionId = null; const b = $('btn-enter-round'); if (b) b.classList.remove('hidden'); }
        };
        tryLoad(0);
      }
    });
  }

  function paintInvite(code) {
    const disp = $('room-code-display');
    if (disp) disp.textContent = code.replace(/^(SL)(.+)$/, '$1-$2');
    const arc = $('active-room-code');
    if (arc) arc.textContent = code.replace(/^(SL)(.+)$/, '$1-$2');
    const invite = `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
    const qr = $('qr-image');
    if (qr) {
      // QR generated locally (js/vendor/qrcode.js): the private invite URL
      // must never be sent to a third-party QR service.
      try {
        const qrObj = window.qrcode(0, 'M');
        qrObj.addData(invite);
        qrObj.make();
        qr.src = qrObj.createDataURL(6, 12);
        qr.style.display = '';
      } catch (e) {
        qr.removeAttribute('src');
        qr.style.display = 'none';
      }
    }
    if (window.SullamGame) window.SullamGame.setRoomCode(code);
  }

  function clearInviteUi() {
    const qr = $('qr-image');
    if (qr) { qr.removeAttribute('src'); qr.style.display = 'none'; }
    const disp = $('room-code-display');
    if (disp) disp.textContent = '------';
    const arc = $('active-room-code');
    if (arc) arc.textContent = '';
    const st = $('lobby-status');
    if (st) st.textContent = 'أنشئ غرفة أو انضم لغرفة صديقك';
    const lp = $('lobby-players');
    if (lp) lp.textContent = '';
    const lc = $('lobby-count');
    if (lc) lc.textContent = '0';
    const startBtn = $('btn-start-created-room');
    if (startBtn) { startBtn.disabled = false; startBtn.textContent = 'ابدأ الجولة الآن'; startBtn.style.opacity = ''; }
    const visSel2 = $('room-visibility-select'); if (visSel2) visSel2.disabled = false;
    const regenBtn2 = $('btn-regen-code'); if (regenBtn2) regenBtn2.classList.remove('hidden');
    ['btn-leave-room','btn-leave-room-play','btn-enter-round'].forEach((id) => { const b = $(id); if (b) b.classList.add('hidden'); });
  }

  // Leave the current room cleanly: remove own player node + matchmaking
  // entry so no ghost blocks the lobby/queue, and clear invite UI state.
  async function leaveRoom() {
    const code = roomCode;
    const uid = user ? user.uid : '';
    detachMatchmaking();
    stopQueueHeartbeat();
    if (window.SullamI18n && window.SullamI18n.restoreLang) window.SullamI18n.restoreLang();
    if (code && uid && roomHostUid === uid) {
      const others = Object.entries(roomPlayersCache || {}).filter(([k, pl]) => k !== uid && pl && pl.online !== false)
        .sort((a, b) => ((a[1] && a[1].joinedAt) || 0) - ((b[1] && b[1].joinedAt) || 0));
      try {
        if (others.length) await Promise.race([db.ref(`rooms/${code}/hostUid`).set(others[0][0]), new Promise((r) => setTimeout(r, 1500))]);
        else await Promise.race([db.ref(`rooms/${code}`).remove(), new Promise((r) => setTimeout(r, 1500))]);
      } catch (e) {}
    }
    if (roomRef) { try { roomRef.off(); } catch (e) {} roomRef = null; }
    roomCode = null; isHost = false; roomHostUid = ''; roomStatus = 'lobby';
    roomStartedAt = 0; roomPlayersCache = {}; prevPlayerUids = new Set();
    lastEmotes = {}; emotesSeeded = false; startedQuestionId = null;
    try { sessionStorage.removeItem('sullam_room'); } catch (e) {}
    clearInviteUi();
    if (window.SullamGame && window.SullamGame.setRoomCode) window.SullamGame.setRoomCode(null);
    if (uid) {
      const jobs = [db.ref(`matchmaking/${uid}`).remove().catch(() => {})];
      if (code) jobs.push(db.ref(`rooms/${code}/players/${uid}`).remove().catch(() => {}));
      // Offline RTDB writes can stay pending forever; never block on them.
      await Promise.race([
        Promise.all(jobs),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    }
  }

  async function signOutClean() {
    if (user && user.isAnonymous && window.SullamDialog) {
      const ok = await window.SullamDialog.confirm('أنت داخل كضيف — تسجيل الخروج ينهي حساب الضيف ونقاطه، واسمك ممكن ينأخذ. متأكد؟', { title: 'تسجيل خروج الضيف', confirmText: 'تسجيل خروج', danger: true });
      if (!ok) return;
    }
    detachMatchmaking();
    try { await leaveRoom(); } catch (e) {}
    clearUserLocalState(); // home menus + no stale round for next session
    // A guest uid dies at sign-out; release its username claim (only if this
    // uid owns it) so the same person can return with the same name instead
    // of the name being squatted forever by a dead account.
    if (user && user.isAnonymous && user.displayName) {
      const key = usernameKey(user.displayName);
      const uid0 = user.uid;
      if (key) {
        try {
          const released = await Promise.race([
            releaseUsernameClaim(key, uid0),
            new Promise((r) => setTimeout(() => r(false), 3000)),
          ]);
          if (!released) console.warn('[sullam] guest username claim was not released:', key);
        } catch (e) {
          console.warn('[sullam] guest username claim release failed:', e && e.code);
        }
      }
    }
    await auth.signOut();
  }

  let creatingRoom = false;
  async function createRoom(visibility, opts = {}) {
    if (creatingRoom) { toast('جارٍ إنشاء الغرفة… انتظر لحظة'); return null; }
    creatingRoom = true;
    const restore = setBtnBusy('btn-start-created-room', 'جارٍ إنشاء الغرفة…');
    toast('جارٍ إنشاء الغرفة…');
    try { return await createRoomInner(visibility, opts); }
    catch (e) { toast(roomErrorText(e, 'تعذر إنشاء الغرفة')); return null; }
    finally { creatingRoom = false; restore(); }
  }

  async function createRoomInner(visibility, opts = {}) {
    if (!requireUser()) return null;
    if (!visibility) {
      const sel = $('room-visibility-select');
      visibility = sel ? sel.value : roomVisibility || 'private';
    }
    // Create-first (regen): keep the old room until the new one exists,
    // so a failed create never strands the host roomless.
    const oldCode = roomCode;
    const oldHostUid = roomHostUid;
    if (roomCode && !opts.createFirst) await leaveRoom();
    const step = (t) => { const b = $('btn-start-created-room'); if (b) b.textContent = t; };
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genCode();
      const ref = db.ref(`rooms/${code}`);
      step('جارٍ إنشاء الغرفة… (١/٢)');
      const snap = await roomOp(() => ref.once('value'), 'room code check');
      if (snap.exists()) continue;
      step('جارٍ إنشاء الغرفة… (٢/٢)');
      try {
        await roomOp(() => ref.set({
          hostUid: user.uid,
          status: 'lobby',
          visibility: visibility === 'public' ? 'public' : 'private',
          lang: localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar',
          createdAt: firebase.database.ServerValue.TIMESTAMP,
          players: { [user.uid]: playerNode() },
        }), 'room create');
      } catch (e) {
        // Adopt-on-timeout: the set may have committed server-side while
        // the ack stalled. Re-read; if we are host, use this room.
        const again = await roomOp(() => ref.once('value'), 'room adopt check').catch(() => null);
        const val = again && again.val();
        if (!val || val.hostUid !== user.uid) throw e;
      }
      armPresence(code);
      if (opts.createFirst && oldCode && oldCode !== code) {
        // New room exists: now clean the old one (delete if we hosted it).
        const uid0 = user.uid;
        const jobs = [db.ref(`rooms/${oldCode}/players/${uid0}`).remove().catch(() => {})];
        if (oldHostUid === uid0) jobs.push(db.ref(`rooms/${oldCode}`).remove().catch(() => {}));
        await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, 1500))]);
      }
      listenRoom(code);
      paintInvite(code);
      roomHostUid=user.uid; roomVisibility=visibility==='public'?'public':'private'; roomPlayersCache={[user.uid]:playerNode()}; renderLobby(roomPlayersCache);
      roomStatus = 'lobby'; isHost = true;
      if (visibility === 'public') { try { await roomOp(() => queuePublicLobby(code), 'public queue'); } catch (e) { toast('انشئت الغرفة بس تعذر نشرها بالبحث العام — شارك الكود يدوياً'); } }
      toast(visibility === 'public' ? 'انشئت غرفة عامة — بانتظار لاعبين ينضمون' : `انشئت غرفة خاصة ${code.replace(/^(SL)(.+)$/, '$1-$2')} — شارك الكود ويا صديقك بس`);
      return code;
    }
    toast('تعذر إنشاء غرفة، حاول مرة ثانية');
    return null;
  }

  let joiningRoom = false;
  async function joinRoom(codeRaw, opts = {}) {
    if (joiningRoom) { if (!opts.quiet) toast('جارٍ الانضمام… انتظر لحظة'); return false; }
    joiningRoom = true;
    const restore = opts.quiet ? () => {} : setBtnBusy('btn-join-room', 'جارٍ الانضمام…');
    if (!opts.quiet) toast('جارٍ الانضمام للغرفة...');
    try { return await joinRoomInner(codeRaw, opts); }
    catch (e) { if (!opts.quiet) toast(roomErrorText(e, 'تعذر الانضمام')); return false; }
    finally { joiningRoom = false; restore(); }
  }

  async function joinRoomInner(codeRaw, opts = {}) {
    if (!requireUser()) return false;
    const code = String(codeRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^SL[A-Z0-9]{6}$/.test(code)) {
      if (!opts.quiet) toast('اكتب كود غرفة صحيح (SL- وبعدها 6 أحرف/أرقام)');
      return false;
    }
    if (roomCode === code && roomPlayersCache && roomPlayersCache[user.uid]) {
      if (!opts.quiet) toast('أنت أصلاً بهذه الغرفة');
      if (window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
      return true;
    }
    const bannedSnap = await roomOp(() => db.ref(`players/${user.uid}/banned`).once('value'), 'ban check').catch(() => null);
    if (bannedSnap && bannedSnap.val() === true) { if (!opts.quiet) toast('حسابك محظور من اللعب الجماعي'); return false; }
    const ref = db.ref(`rooms/${code}`);
    const snap = await roomOp(() => ref.once('value'), 'room read');
    if (!snap.exists()) {
      if (!opts.quiet) toast('هذه الغرفة غير موجودة — تأكد من الكود');
      return false;
    }
    const room = snap.val();
    const existing = room.players && room.players[user.uid];
    const capJoin = room.visibility === 'public' ? 6 : 12;
    if (Object.values(room.players || {}).filter((pl) => pl && pl.online !== false).length >= capJoin && !existing) {
      if (!opts.quiet) toast(room.visibility === 'public' ? 'الغرفة العامة مليانة (6 لاعبين) — ابحث مرة ثانية' : 'الغرفة الخاصة مليانة (12 لاعب)');
      return false;
    }
    const inRoster = Boolean(room.roster && room.roster[user.uid]);
    if (room.status !== 'lobby' && room.status !== 'finished' && !existing && !inRoster) {
      if (!opts.quiet) toast('بدأت الجولة بهذه الغرفة، ما تكدر تنضم هسه');
      return false;
    }
    // Switching rooms: leave the old one first so no ghost remains there.
    if (roomCode && roomCode !== code) await leaveRoom();
    try {
    if (existing) {
      // Rejoin/reconnect must NOT reset score/found/attempts/done/joinedAt.
      const patch = {
        name: playerNode().name,
        photo: safePhoto(user.photoURL),
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
        online: true,
      };
      if (safeAvatar(currentAvatar)) patch.avatar = safeAvatar(currentAvatar);
      await roomOp(() => ref.child(`players/${user.uid}`).update(patch), 'room rejoin');
    } else {
      await roomOp(() => ref.child(`players/${user.uid}`).set(playerNode()), 'room join');
    }
    } catch (e) {
      // Join race: room filled/started between our read and write, and the
      // rules denied us. Re-read and say which, not raw PERMISSION_DENIED.
      if (e && e.code === 'PERMISSION_DENIED') {
        const again = (await roomOp(() => ref.once('value'), 'room re-read').catch(() => null))?.val();
        const banned2 = (await roomOp(() => db.ref(`players/${user.uid}/banned`).once('value'), 'ban re-check').catch(() => null))?.val() === true;
        if (!opts.quiet) {
          if (banned2) toast('حسابك محظور من اللعب الجماعي');
          else if (again && again.status === 'playing') toast('بدأت الجولة بهذه الغرفة، ما تكدر تنضم هسه');
          else if (again && Object.values(again.players || {}).filter((pl) => pl && pl.online !== false).length >= (again.visibility === 'public' ? 6 : 12)) toast('الغرفة ممتلئة — ابحث مرة ثانية');
          else toast('تعذر الانضمام: PERMISSION_DENIED');
        }
        return false;
      }
      throw e;
    }
    armPresence(code);
    listenRoom(code);
    paintInvite(code);
    if (window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
    if (!opts.quiet) toast(`تم الانضمام للغرفة ${code.replace(/^(SL)(.+)$/, '$1-$2')}`);
    return true;
  }


  // Live rules were tightened at rooms/$code (create/delete only), so a
  // multi-field update() at the room node depends on every child having
  // its own host .write in the LIVE rules; one missing child rule denies
  // the whole atomic update and guests never see status='playing'.
  // Write fields one by one, status LAST, and name the denied field.
  async function writeRoomStart(fields) {
    const order = ['questionId', 'timerSecs', 'startedAt', 'roundId'];
    for (const field of order) {
      try { await roomOp(() => db.ref(`rooms/${roomCode}/${field}`).set(fields[field]), 'room start ' + field); }
      catch (e) { e.message = `PERMISSION_DENIED (${field})`; throw e; }
    }
    try { await roomOp(() => db.ref(`rooms/${roomCode}/status`).set('playing'), 'room start status'); }
    catch (e) { e.message = 'PERMISSION_DENIED (status)'; throw e; }
  }

  let startingRoom = false;
  async function startRoom() {
    if (startingRoom) { toast('جارٍ بدء الجولة… انتظر لحظة'); return; }
    startingRoom = true;
    const restore = setBtnBusy('btn-start-created-room', 'جارٍ بدء الجولة…');
    try { await startRoomInner(); }
    catch (e) { toast(roomErrorText(e, 'تعذر بدء الجولة')); }
    finally { startingRoom = false; restore(); }
  }

  async function startRoomInner() {
    if (!requireUser()) return;
    if (!roomCode) {
      const code = await createRoom();
      if (!code) return;
      toast('شارك الكود، وبس يدخلون أصدقائك اضغط ابدأ');
      return;
    }
    if (!isHost) {
      toast('صاحب الغرفة هو اللي يبدأ الجولة');
      return;
    }
    if (roomStatus === 'playing' || roomStatus === 'finished') {
      const players = Object.values(roomPlayersCache || {});
      const allDone = players.length > 0 && players.every((p) => p && p.done);
      const expired = roomStartedAt > 0 && Date.now() >= roomStartedAt + roomTimerSecs * 1000;
      if (roomStatus === 'playing' && !allDone && !expired) {
        toast('الجولة بعدها شغالة — الريماتش بس من تخلص الجولة أو الكل يخلص');
        return;
      }
    }
    const minPlayers = roomVisibility === 'public' ? 3 : 2;
    const onlineCount = Object.values(roomPlayersCache || {}).filter((pl) => pl && pl.online !== false).length;
    if (onlineCount < minPlayers) {
      toast(roomVisibility === 'public' ? 'الغرفة العامة تبدي من 3 لاعبين الى 6 — بانتظار لاعبين بعد' : 'تحتاج لاعب ثاني على الأقل حتى تبدي الجولة');
      return;
    }
    toast('جارٍ بدء الجولة...');
    try {
      const sel0 = $('room-timer-select');
      const timerSecs = [60, 90, 120].includes(sel0 ? Number(sel0.value) : 90) ? Number(sel0.value) : 90;
      // Roster + timer must be in RTDB before verifier start: worker reads
      // timer from the room and join checks membership against roster.
      const roster = {}; Object.entries(roomPlayersCache || {}).forEach(([k, pl]) => { if (pl && pl.online !== false) roster[k] = true; });
      // Separate writes: one denied child must not sink the other, and a
      // failed roster write is not fatal (worker also accepts the players
      // node as membership proof).
      await roomOp(() => db.ref(`rooms/${roomCode}/timerSecs`).set(timerSecs), 'room timer'); // awaited: worker reads duration from RTDB, a silent deny desyncs expiry vs countdown
      await roomOp(() => db.ref(`rooms/${roomCode}/roster`).set(roster), 'room roster').catch(() => {});
      if (window.SullamVerifier && window.SullamVerifier.enabled()) {
        // Server picks the question and owns attempts/score; RTDB only
        // carries roundId+questionId+timer for guests to join the round.
        // Timeout only, no retry: a retry could create a second round.
        const resp = await withTimeout(window.SullamVerifier.start({
          mode: 'room',
          lang: localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar',
          roomCode, timerSecs, visibility: roomVisibility,
        }), 25000, 'verifier room start');
        startedQuestionId = null;
        await writeRoomStart({
          questionId: resp.question.id,
          timerSecs,
          startedAt: Number(resp.startedAt) || firebase.database.ServerValue.TIMESTAMP,
          roundId: resp.roundId,
        });
        removeQueue();
        toast('بدأت الجولة!');
        return;
      }
      const qid = window.SullamGame ? await withTimeout(window.SullamGame.randomQuestionId(), 25000, 'question pick') : null;
      if (!qid) {
        toast('الأسئلة ما تحملت بعد — تأكد من الإنترنت واضغط ابدأ مرة ثانية');
        return;
      }
      startedQuestionId = null;
      const sel = $('room-timer-select');
      await writeRoomStart({
        questionId: qid,
        timerSecs: sel ? Number(sel.value) || 90 : 90,
        startedAt: firebase.database.ServerValue.TIMESTAMP,
        roundId: Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      });
      removeQueue();
      toast('بدأت الجولة!');
    } catch (e) {
      const code = (e && e.code) || '';
      const msgs = {
        room_not_ready: 'الغرفة بعدها ما جاهزة — تأكد من عدد اللاعبين وحاول مرة ثانية',
        not_room_host: 'صاحب الغرفة هو اللي يبدأ الجولة',
        auth_required: 'سجل دخولك أول حتى تبدي الجولة',
        rate_limited: 'محاولات كثيرة — انتظر دقيقة وحاول مرة ثانية',
        room_check_failed: 'تعذر التحقق من الغرفة بالسيرفر — حاول مرة ثانية بعد لحظات',
        ban_check_failed: 'تعذر التحقق من الحساب بالسيرفر — حاول مرة ثانية بعد لحظات',
        not_room_member: 'أنت مو عضو بهذه الغرفة — انضم من جديد بالكود',
      };
      toast(msgs[code] || roomErrorText(e, 'تعذر بدء الجولة'));
    }
  }

  let searchingWorld = false;
  async function randomWorld() {
    if (searchingWorld) { toast('جارٍ البحث عن غرفة عامة… انتظر لحظة'); return; }
    searchingWorld = true;
    const restore = setBtnBusy('btn-random-world', 'جارٍ البحث…');
    try { await randomWorldInner(); }
    catch (e) { toast(roomErrorText(e, 'تعذر البحث عن غرفة عامة')); }
    finally { searchingWorld = false; restore(); }
  }

  async function randomWorldInner() {
    if (!requireUser()) return;
    detachMatchmaking();
    toast('جارٍ البحث عن غرفة عامة…');
    const queueRef = db.ref('matchmaking');
    const snap = await roomOp(() => queueRef.once('value'), 'matchmaking read');
    const myLang = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar';
    const now = Date.now();
    const entries = Object.entries(snap.val() || {});
    // Stale entries are skipped locally, never deleted: a skewed device
    // clock must not wipe other players' fresh queue entries.
    const waiting = entries
      .filter(([uid, v]) => uid !== user.uid && v && /^SL[A-Z0-9]{6}$/.test(String(v.roomCode || ''))
        && (v.lang || 'ar') === myLang
        && Number(v.at) > 0 && now - Number(v.at) <= 10 * 60 * 1000)
      .sort((a, b) => (Number(a[1].at) - Number(b[1].at)) || (a[0] < b[0] ? -1 : 1));
    // Try several candidates: the first may be full, playing, or deleted.
    for (const [, v] of waiting.slice(0, 5)) {
      const ok = await joinRoom(v.roomCode, { quiet: true });
      if (ok) {
        detachMatchmaking();
        if (window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
        toast('لقيت خصم وانضممت لغرفته — بانتظار صاحب الغرفة يبدأ');
        return;
      }
    }
    const code = await createRoom('public');
    if (!code) return;
    await roomOp(() => queuePublicLobby(code), 'public queue').catch(() => toast('انشئت غرفة الانتظار بس تعذر نشرها بالبحث — شارك الكود يدوياً'));
    // Live re-search: if another (older) waiting host appears, merge into
    // their room instead of both waiting forever as separate hosts.
    if (matchmakingRef) matchmakingRef.off();
    matchmakingRef = db.ref('matchmaking');
    matchmakingRef.on('value', async (snap2) => {
      if (mergingWorld || !user || roomStatus !== 'lobby' || !roomCode) return;
      const now2 = Date.now();
      const all = snap2.val() || {};
      const mine = all[user.uid];
      if (!mine || !(Number(mine.at) > 0)) return; // only merge from a queued host
      const myAt = Number(mine.at);
      const cands = Object.entries(all)
        .filter(([uid2, v]) => uid2 !== user.uid && v && /^SL[A-Z0-9]{6}$/.test(String(v.roomCode || '')) && v.roomCode !== roomCode
          && (v.lang || 'ar') === myLang && Number(v.at) > 0 && now2 - Number(v.at) <= 10 * 60 * 1000
          && (Number(v.at) < myAt || (Number(v.at) === myAt && uid2 < user.uid)))
        .sort((a, b) => (Number(a[1].at) - Number(b[1].at)) || (a[0] < b[0] ? -1 : 1));
      if (!cands.length) return;
      mergingWorld = true;
      try {
        const ok = await joinRoom(cands[0][1].roomCode, { quiet: true });
        if (ok) { detachMatchmaking(); toast('لقيت خصم وانضممت لغرفته — بانتظار صاحب الغرفة يبدأ'); }
      } finally { mergingWorld = false; }
    });
    if (window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
    const st = $('lobby-status');
    if (st) st.textContent = 'ما متوفرة غرفة عامة جاهزة — أنشأنا لك غرفة انتظار عامة (3 الى 6 لاعبين)، راح نعلمك من يدخل لاعب';
    toast('ما متوفرة غرفة عامة جاهزة — أنت بغرفة الانتظار');
  }

  function syncScore(score, found, attempts, done) {
    if (!user || !roomCode) return;
    db.ref(`rooms/${roomCode}/players/${user.uid}`).update({
      score: Math.min(250, Math.max(0, Math.round(score) || 0)),
      found: Math.min(10, Math.max(0, Math.round(found) || 0)),
      attempts: Math.min(5, Math.max(0, Math.round(attempts == null ? 5 : attempts) || 0)),
      done: Boolean(done),
      roundId: roomRoundId || '',
      online: true,
      avatar: currentAvatar || '',
      lastSeen: firebase.database.ServerValue.TIMESTAMP,
    }).catch(() => {});
  }

  let lastEmoteAt = 0;
  function sendEmote(emoji) {
    if (!user || !roomCode) return;
    if (!['😎','🔥','😱','👏','🐢'].includes(emoji)) return;
    if (Date.now() - lastEmoteAt < 1000) return;
    lastEmoteAt = Date.now();
    db.ref(`rooms/${roomCode}/players/${user.uid}`).update({
      emote: emoji,
      emoteAt: firebase.database.ServerValue.TIMESTAMP,
    }).catch((e) => toast('تعذر إرسال الإيموجي: ' + ((e && e.code) || 'PERMISSION_DENIED')));
  }

  async function rematch() {
    if (!roomCode) return;
    if (!isHost) {
      if (roomStatus === 'lobby' && window.SullamGame) window.SullamGame.showLobby();
      else toast('بانتظار صاحب الغرفة يرجعكم للوبي للريماتش');
      return;
    }
    if (roomStatus === 'playing') {
      const ps = Object.values(roomPlayersCache || {}).filter((pl) => pl && pl.online !== false);
      const allDone = ps.length > 0 && ps.every((pl) => pl.done);
      const expired = roomStartedAt > 0 && Date.now() >= roomStartedAt + roomTimerSecs * 1000;
      if (!allDone && !expired) { toast('الريماتش بس من تخلص الجولة أو الكل يخلص'); return; }
    }
    if (window.SullamDialog && !(await window.SullamDialog.confirm('ترجعون كلكم للوبي وتبدون جولة جديدة؟', { title: 'ريماتش', confirmText: 'رجوع للوبي' }))) return;
    // Rematch returns everyone to the lobby first (host presses Start
    // there) instead of auto-starting a new round under the results.
    try { await db.ref(`rooms/${roomCode}/status`).set('lobby'); } catch (e) {
      toast('تعذر الرجوع للوبي: ' + ((e && e.code) || 'PERMISSION_DENIED')); return;
    }
    if (roomVisibility === 'public') queuePublicLobby(roomCode).catch(() => {});
    toast('رجعتوا للوبي — اضغط ابدأ من تجهزون');
  }

  let prevUid = '';
  function clearUserLocalState() {
    currentAvatar = ''; window.__sullamAvatar = '';
    try {
      ['sullam_daily','sullam_daily_claim','sullam_name','sullam_lb_name',
       'sullam_speed_best','sullam_seen','sullam_sugg_author'].forEach((k) => localStorage.removeItem(k));
      sessionStorage.removeItem('sullam_room');
    } catch (e) {}
    if (window.SullamRetention && window.SullamRetention.reset) window.SullamRetention.reset();
    if (window.SullamGame && window.SullamGame.resetUserLocalState) window.SullamGame.resetUserLocalState();
    if (roomRef) { try { roomRef.off(); } catch (e) {} roomRef = null; }
    detachMatchmaking();
    stopQueueHeartbeat();
    roomCode = null; isHost = false; roomHostUid = ''; roomStatus = 'lobby'; roomStartedAt = 0; roomPlayersCache = {}; prevPlayerUids = new Set(); lastEmotes = {}; emotesSeeded = false; startedQuestionId = null;
    clearInviteUi();
    if (window.SullamGame && window.SullamGame.setRoomCode) window.SullamGame.setRoomCode(null);
  }

  let authSeen = false;
  setTimeout(() => { if (!authSeen && !user) renderAuthBar(); }, 1200); // disabled buttons until auth known
  auth.onAuthStateChanged(async (u) => {
    authSeen = true; authKnown = true;
    // Direct account switch (no sign-out in between): tear the old account's
    // room/avatar/local state down before anything of the new account loads.
    if (u && prevUid && u.uid !== prevUid) clearUserLocalState();
    if (!u) prevUid = ''; else prevUid = u.uid;
    user = u;
    setGate(!u);
    if (u) retryPendingRecord().catch(() => {});
    if (u && !roomCode) {
      try {
        const invite = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (/^SL[A-Z0-9]{6}$/.test(invite)) {
          const okInvite = await joinRoom(invite, { quiet: true });
          if (okInvite) {
            try { history.replaceState(null, '', location.pathname); } catch (e) {}
            toast('انضممت لغرفة الدعوة');
          } else {
            toast('تعذر دخول غرفة الدعوة — يمكن الغرفة انحذفت أو بدأت الجولة. اطلب كود جديد من صديقك');
          }
        }
        const saved = roomCode ? null : sessionStorage.getItem('sullam_room');
        if (saved && !/^SL[A-Z0-9]{6}$/.test(saved)) {
          sessionStorage.removeItem('sullam_room');
        } else if (saved) {
          const uid0 = u.uid;
          const snap = await db.ref(`rooms/${saved}`).once('value');
          const room = snap.val();
          if (!user || user.uid !== uid0 || roomCode) {
            // Signed out / switched / joined elsewhere while loading: do not resurrect.
          } else if (room && (room.players && room.players[uid0] || room.hostUid === uid0 || (room.roster && room.roster[uid0]) || room.status === 'lobby' || room.status === 'finished')) {
            const existing = room.players && room.players[uid0];
            try {
              await db.ref(`rooms/${saved}/players/${uid0}`).update(existing
                ? { online: true, lastSeen: firebase.database.ServerValue.TIMESTAMP }
                : playerNode());
            } catch (e) {}
            if (!user || user.uid !== uid0 || roomCode) return;
            armPresence(saved);
            listenRoom(saved);
            paintInvite(saved);
            if (room.status !== 'playing' && window.SullamGame && window.SullamGame.showLobby) window.SullamGame.showLobby();
          } else {
            sessionStorage.removeItem('sullam_room');
            clearInviteUi();
          }
        }
      } catch (e) {}
    }
    setGate(!u);
    const bar = $('auth-bar');
    if (bar) {
      bar.innerHTML = '';
      if (u) {
        const label = document.createElement('span');
        label.className = 'text-xs font-bold';
        label.textContent = `مسجل دخول: ${u.displayName || (u.isAnonymous ? 'ضيف' : (u.email || 'لاعب'))}`;
        const out = document.createElement('button');
        out.className = 'sketch-btn btn-paper px-3 py-1.5 text-xs';
        out.textContent = 'تسجيل خروج';
        out.addEventListener('click', () => signOutClean());
        bar.append(label, out);
      }
    }
    if (!u) renderAuthBar();
    if (!u) clearUserLocalState();
    paintAccountAvatar();
    renderGoldenLeaderboard();
    if (window.SullamGame && window.SullamGame.updateDailyCard) window.SullamGame.updateDailyCard();
    if (u) {
      const uidA = u.uid;
      db.ref(`players/${uidA}/avatar`).once('value').then((snap) => {
        if (!user || user.uid !== uidA) return;
        const av = snap.val() || '';
        currentAvatar = avatarNeed(av) !== null ? av : '';
        window.__sullamAvatar = currentAvatar;
        paintAccountAvatar();
      }).catch(() => {});
    }
    if (u) {
      const uidB = u.uid;
      db.ref(`players/${uidB}/banned`).once('value').then(async (snap) => {
        if (snap.val() === true && user && user.uid === uidB) {
          toast('هذا الحساب محظور من اللعب');
          await signOutClean();
        }
      }).catch(() => {});
    }
    if (u) {
      const uidC = u.uid;
      try { localStorage.removeItem('sullam_daily'); } catch (e) {}
      try {
        const lockSnap = await db.ref(`players/${uidC}/dailyLock`).once('value');
        const lock = lockSnap.val();
        if (user && user.uid === uidC && lock && lock.windowId) localStorage.setItem('sullam_daily', JSON.stringify(lock));
      } catch (e) {}
      if (!user || user.uid !== uidC) return;
      if (window.SullamGame) window.SullamGame.setPlayerName(cleanName(u.displayName || (u.isAnonymous ? 'ضيف' : (u.email || 'لاعب').split('@')[0]), 40) || 'لاعب');
      db.ref(`players/${u.uid}`).update({
        name: cleanName(u.displayName || (u.isAnonymous ? 'ضيف' : (u.email || 'لاعب').split('@')[0]), 40) || 'لاعب',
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

  async function recordResult(mode, score, found, roundId, opts = {}) {
    if (!user) { toast('سجل دخولك حتى تنحفظ نتيجتك'); return false; }
    const scoreCap = mode === 'speed' ? 600 : mode === 'room' ? 250 : 130;
    score = Math.min(scoreCap, Math.max(0, Math.round(score) || 0));
    found = Math.min(mode === 'speed' ? 60 : 10, Math.max(0, Math.round(found) || 0));
    const uid0 = user.uid;
    const registered = isRegisteredUser(user);
    let profName = '';
    try { const ps = await db.ref(`players/${uid0}`).once('value'); const prof = ps.val() || {}; profName = prof.username || prof.name || ''; } catch (e) {}
    if (!user || user.uid !== uid0) return false; // account switched mid-record
    const dispName = cleanName(profName || user.displayName || (user.isAnonymous ? 'ضيف' : (user.email || 'لاعب').split('@')[0]), 40) || 'لاعب';
    const day = todayKey(); const weekKey = baghdadWeekKey();
    let statsSaved = Boolean(opts.boardsOnly); let prevFound = 0; let newFound = 0; const failed = [];
    if (!opts.boardsOnly) {
      try {
        const tx = await db.ref(`players/${uid0}/stats`).transaction((st) => {
          st = st && typeof st === 'object' ? st : {};
          prevFound = num(st.totalFound);
          // Sanitize legacy shape: drop unknown fields, clamp caps, fix
          // day entries — otherwise rules ($other:false, bestGolden<=600)
          // reject every future transaction forever.
          const days = {};
          const rawDays = st.days && typeof st.days === 'object' ? st.days : {};
          Object.keys(rawDays).sort().slice(-59).forEach((k) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
            const v = rawDays[k] && typeof rawDays[k] === 'object' ? rawDays[k] : {};
            days[k] = { games: num(v.games), score: num(v.score) };
          });
          const d = days[day] || { games: 0, score: 0 };
          d.games = num(d.games) + 1; d.score = num(d.score) + score; days[day] = d;
          newFound = prevFound + found;
          const out = { games: num(st.games) + 1, totalScore: num(st.totalScore) + score,
            totalFound: newFound, days, lastPlayed: firebase.database.ServerValue.TIMESTAMP };
          const best = Math.min(600, Math.max(num(st.bestGolden), mode === 'speed' ? score : 0));
          if (best > 0 || mode === 'speed') out.bestGolden = best;
          return out;
        });
        statsSaved = tx.committed;
        if (!statsSaved) failed.push('الإحصائيات');
      } catch (e) { failed.push('الإحصائيات'); }
    }
    if (registered && (!user || user.uid !== uid0)) return false;
    if (registered) {
      const boardTx = async (path, apply) => {
        try { await db.ref(path).transaction((cur) => apply(cur && typeof cur === 'object' ? cur : null)); }
        catch (e) { failed.push('الليدر بورد'); }
      };
      if (mode === 'speed') await boardTx(`leaderboardGolden/${uid0}`, (prev) => {
        // Sanitize legacy golden row too (unknown fields / >600 rejected).
        const prevScore = Math.min(600, num(prev && prev.score));
        return (!prev || score > prevScore)
          ? { name: dispName, score, at: firebase.database.ServerValue.TIMESTAMP }
          : { name: cleanName(prev.name || dispName, 40) || dispName, score: prevScore, at: num(prev.at) || firebase.database.ServerValue.TIMESTAMP };
      });
      for (const path of [`leaderboardDaily/${day}/${uid0}`, `leaderboardWeekly/${weekKey}/${uid0}`]) {
        await boardTx(path, (prev) => ({ name: dispName, score: num(prev && prev.score) + score,
          games: num(prev && prev.games) + 1, at: firebase.database.ServerValue.TIMESTAMP }));
      }
    }
    if (failed.length) {
      // Queue for retry on next sign-in (same uid only). boardsOnly avoids
      // double-counting stats when only the board write failed.
      try {
        localStorage.setItem('sullam_pending_record', JSON.stringify({
          uid: uid0, mode, score, found, roundId: roundId || '', boardsOnly: statsSaved, at: Date.now(),
        }));
      } catch (e) {}
      toast(statsSaved ? 'انحفظت إحصائياتك بس تعذر تحديث الليدر بورد — نعيد المحاولة بعدين' : 'تعذر حفظ النتيجة — نعيد المحاولة من تسجل دخولك');
      return false;
    }
    try { localStorage.removeItem('sullam_pending_record'); } catch (e) {}
    const newly = AVATARS.filter(([, need]) => need > prevFound / 10 && need <= newFound / 10);
    if (statsSaved && newly.length) { const [src, , name] = newly[newly.length - 1]; setTimeout(() => { if (user && user.uid === uid0) showUnlockPopup(src, name); }, 900); }
    renderGoldenLeaderboard();
    const drawer = $('profile-drawer');
    if (statsSaved && drawer && !drawer.classList.contains('hidden')) renderProfile();
    return true;
  }
  async function retryPendingRecord() {
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem('sullam_pending_record') || 'null'); } catch (e) {}
    if (!pending || !user || pending.uid !== user.uid) return;
    if (Date.now() - (Number(pending.at) || 0) > 7 * 86400000) {
      try { localStorage.removeItem('sullam_pending_record'); } catch (e) {}
      return;
    }
    try { localStorage.removeItem('sullam_pending_record'); } catch (e) {}
    const ok = await recordResult(pending.mode, pending.score, pending.found, pending.roundId, { boardsOnly: Boolean(pending.boardsOnly) });
    if (ok && pending.roundId) {
      try {
        const recorded = JSON.parse(localStorage.getItem('sullam_recorded_rounds') || '[]');
        if (!recorded.includes(pending.roundId)) localStorage.setItem('sullam_recorded_rounds', JSON.stringify([...recorded, pending.roundId].slice(-50)));
      } catch (e) {}
    }
  }

  async function renderProfile() {
    const body = $('profile-body');
    if (!body) return;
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
    const name = cleanName(user.displayName || (user.isAnonymous ? 'ضيف' : (user.email || 'لاعب').split('@')[0]), 40) || 'لاعب';
    body.innerHTML = `
      <div class="flex items-center gap-3 mb-4">
        ${(!currentAvatar && user.photoURL) ? `<img src="${esc(user.photoURL)}" class="w-14 h-14 rounded-full border-2 border-[var(--border)] object-cover" alt="" />` : '<div id="profile-avatar-circle" class="w-14 h-14 rounded-full border-2 border-[var(--border)] bg-[var(--bg-soft)] flex items-center justify-center text-3xl font-bold overflow-hidden shrink-0">' + (currentAvatar && currentAvatar.startsWith('assets/') ? `<img src="${esc(currentAvatar)}" class="w-full h-full object-cover rounded-full" alt="" />` : esc(currentAvatar || name.slice(0, 1))) + '</div>'}
        <div>
          <p class="font-bold">${esc(name)}</p>
          <p class="text-xs text-[var(--ink-muted)]" dir="ltr">${esc(user.email || 'حساب ضيف')}</p>
        </div>
      </div>
      <div id="profile-stats" class="sketch-soft p-3.5 mb-4 text-sm">جارٍ تحميل تقدمك…</div>
      ${(user.email && !user.emailVerified && !user.isAnonymous) ? '<div class="sketch-soft p-3.5 mb-4 text-sm"><p class="mb-2">إيميلك بعد ما تأكد — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم. شيّك السبام إذا ما وصلك الرابط.</p><button id="btn-resend-verify" class="sketch-btn btn-blue w-full py-2 text-xs">إعادة إرسال رابط التأكيد</button></div>' : ''}
      <label class="text-xs font-bold block mb-1">الاسم</label>
      <input id="profile-name" type="text" maxlength="18" value="${esc(name)}" class="w-full bg-[var(--bg-paper)] border-2 border-[var(--border)] rounded-xl px-3 py-2 text-sm mb-2 focus:outline-none" />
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
    if (resendBtn) resendBtn.addEventListener('click', async () => { resendBtn.disabled = true; try { await user.sendEmailVerification(); toast('انرسل رابط التأكيد لإيميلك — شيّك السبام إذا ما وصلك'); } catch (e) { toast(authErrorText(e)); } finally { resendBtn.disabled = false; } });
    $('btn-save-profile').addEventListener('click', async () => {
      const uid0 = user.uid;
      const newName = cleanName($('profile-name').value, 18);
      const rawAvatar = window.__sullamAvatar || '';
      const newAvatar = avatarNeed(rawAvatar) !== null ? rawAvatar : '';
      if (!newName) { toast('اكتب اسم صحيح'); return; }
      const key = usernameKey(newName);
      const oldKey = usernameKey(user.displayName || '');
      if (key.length < 2 || !/[\p{L}\p{N}]/u.test(key)) { toast('الاسم قصير أو غير صالح — اختر اسم ثاني'); return; }
      if (RESERVED_NAMES.has(key) && key !== oldKey) { toast('هذا الاسم محجوز — اختر اسم ثاني'); return; }
      let claimedNew = false;
      try {
        if (newAvatar && newAvatar !== currentAvatar) {
          const stSnap = await db.ref(`players/${uid0}/stats`).once('value');
          if (num((stSnap.val() || {}).totalFound) / 10 < avatarNeed(newAvatar)) {
            toast('هذا الأفاتار بعد ما انفتح — العب أكثر حتى تفتحه');
            return;
          }
        }
        if (key !== oldKey) {
          const claimed = await claimUsername(key, uid0);
          if (!claimed) { toast('هذا الاسم مأخوذ، اختر اسم ثاني'); return; }
          claimedNew = true;
        }
        await user.updateProfile({ displayName: newName });
        await db.ref(`players/${uid0}`).update(newAvatar ? { name: newName, username: newName, usernameKey: key, avatar: newAvatar } : { name: newName, username: newName, usernameKey: key });
        // Release the old claim (only if this uid owns it) so renames cannot
        // squat unlimited usernames.
        if (oldKey && oldKey !== key) {
          try { await releaseUsernameClaim(oldKey, uid0); } catch (e2) {}
        }
        if (window.SullamGame) window.SullamGame.setPlayerName(newName);
        if (newAvatar) currentAvatar = newAvatar;
        paintAccountAvatar();
        toast('انحفظت تعديلات حسابك');
        renderProfile();
      } catch (e) {
        if (claimedNew) {
          try { await releaseUsernameClaim(key, uid0); } catch (e2) {}
        }
        toast('تعذر حفظ التعديلات');
      }
    });
    $('btn-profile-logout').addEventListener('click', async () => {
      $('profile-drawer').classList.add('hidden');
      await signOutClean();
    });
    $('btn-share-game').addEventListener('click', () => shareGame());
    $('btn-install-app').addEventListener('click', async () => {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
      } else {
        toast('من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»');
      }
    });
    try {
      const [snap, avSnap] = await Promise.all([
        db.ref(`players/${user.uid}/stats`).once('value'),
        db.ref(`players/${user.uid}/avatar`).once('value'),
      ]);
      const st = snap.val() || {};
      if (avSnap.val()) {
        currentAvatar = avSnap.val();
        window.__sullamAvatar = currentAvatar;
        paintAccountAvatar();
      }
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
            const circle = $('profile-avatar-circle');
            if (circle) circle.innerHTML = `<img src="${src}" class="w-full h-full object-cover rounded-full" alt="" />`;
            const lab = $('account-label');
            const img = $('account-avatar');
            if (img) { img.src = src; img.classList.remove('hidden'); }
            if (lab) lab.classList.add('hidden');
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
    } catch (e) {}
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

  /* ---------- Daily Challenge leaderboard (leaderboardChallenge) ----------
     One create-only entry per registered player per day, keyed
     by uid, name taken from the profile — no free-text impersonation. */
  async function submitChallengeResult(done) {
    if (!isRegisteredUser(user)) {
      return { ok: false, reason: 'guest' };
    }
    if (!done || !/^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(done.windowId || ''))) {
      return { ok: false, reason: 'window' };
    }
    const uid0 = user.uid;
    let name = cleanName(user.displayName || (user.email || 'لاعب').split('@')[0], 40) || 'لاعب';
    try {
      const pSnap = await db.ref(`players/${uid0}`).once('value');
      const prof = pSnap.val() || {};
      name = cleanName(prof.username || prof.name || name, 40) || name;
    } catch (e) {}
    const total = Math.max(1, Math.min(10, Math.round(Number(done.total) || 10)));
    const payload = {
      name,
      score: Math.max(0, Math.min(130, Math.round(Number(done.score) || 0))),
      found: Math.max(0, Math.min(total, Math.round(Number(done.found) || 0))),
      total,
      streak: Math.max(0, Math.min(3650, Math.round(Number(done.streak) || 0))),
      submittedAt: firebase.database.ServerValue.TIMESTAMP,
    };
    try {
      const ref = db.ref(`leaderboardChallenge/${done.windowId}/${uid0}`);
      const tx = ref.transaction((cur) => (cur === null ? payload : undefined));
      const result = await Promise.race([
        tx,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
      ]);
      if (result.committed) return { ok: true, name, uid: uid0 };
      // Not committed: an entry already exists. Confirm it is ours.
      const snap = await ref.once('value');
      if (snap.exists()) return { ok: true, already: true, name: cleanName((snap.val() || {}).name || name, 40), uid: uid0 };
      return { ok: false, reason: 'rules' };
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      return { ok: false, reason: /permission|denied/i.test(code) ? 'rules' : 'network' };
    }
  }

  async function fetchChallengeLeaderboard(windowId) {
    const wid = /^\d{4}-\d{2}-\d{2}-[0-2]$/.test(String(windowId || '')) ? windowId : challengeWindowId();
    try {
      const snap = await withRetry(() => db.ref(`leaderboardChallenge/${wid}`).orderByChild('score').limitToLast(20).once('value'), 8000, 'challenge leaderboard');
      const rows = [];
      snap.forEach((child) => {
        const v = child.val();
        if (!v || typeof v !== 'object') return;
        rows.push({
          _key: child.key,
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
    if (guestNote) guestNote.classList.toggle('hidden', isRegisteredUser(user));
    const seq = ++lbSeq;
    document.querySelectorAll('[data-lb]').forEach((b) => {
      b.className = `sketch-btn ${b.dataset.lb === lbTab ? 'btn-blue' : 'btn-paper'} flex-1 py-1.5 text-xs`;
      b.onclick = () => { lbTab = b.dataset.lb; renderGoldenLeaderboard(); };
    });
    list.innerHTML = '<p class="text-xs text-[var(--ink-muted)]">جارٍ تحميل الترتيب...</p>';
    withRetry(() => db.ref(path).orderByChild('score').limitToLast(10).once('value'), 8000, 'leaderboard')
      .then((snap) => {
        if (seq !== lbSeq) return; // a newer tab render superseded this one
        const cap = tabAtStart === 'golden' ? 600 : tabAtStart === 'challenge' ? 130 : 10000000;
        const rows = [];
        snap.forEach((child) => {
          const v = child.val();
          if (!v || typeof v !== 'object') return;
          rows.push({
            name: cleanName(v.name || 'لاعب', 40) || 'لاعب',
            score: Math.min(num(v.score), cap),
          });
        });
        rows.sort((a, b) => b.score - a.score);
        list.innerHTML = rows.length
          ? rows.map((r, i) => `<p class="text-sm py-1 border-b border-dashed border-[var(--border)]">${i + 1}. <span class="i18n-skip">${esc(r.name)}</span> — <strong>${r.score}</strong> نقطة</p>`).join('')
          : '<p class="text-xs text-[var(--ink-muted)]">لا نتائج بعد — العب وكن أول المتصدرين.</p>';
      })
      .catch(() => {
        if (seq !== lbSeq) return;
        list.innerHTML = '<p class="text-xs text-[var(--accent)] font-semibold">تعذر تحميل الترتيب — تحقق من النت.</p><button type="button" id="lb-retry-btn" class="sketch-btn btn-paper px-3 py-1 text-xs mt-2">إعادة المحاولة</button>';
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
  let leavingRoom=false;
  document.addEventListener('click', async (e) => {
    const b=e.target.closest && e.target.closest('#btn-leave-room,#btn-leave-room-play');
    if(!b || leavingRoom) return;
    const others=Object.keys(roomPlayersCache||{}).filter((k)=>!user||k!==user.uid).length;
    if(isHost && others>0 && !(await window.SullamDialog.confirm('أنت صاحب الغرفة — مغادرتك تنقل الصاحبية للاعب ثاني. متأكد؟', { title: 'مغادرة الغرفة', confirmText: 'مغادرة', danger: true }))) return;
    leavingRoom=true; b.disabled=true;
    try{ await leaveRoom(); toast('غادرت الغرفة'); if(window.SullamGame&&window.SullamGame.showHome) window.SullamGame.showHome(); else if(window.SullamGame&&window.SullamGame.showLobby) window.SullamGame.showLobby(); }
    finally{ leavingRoom=false; b.disabled=false; }
  });
  const enterRoundBtn = $('btn-enter-round');
  if (enterRoundBtn) enterRoundBtn.addEventListener('click', () => { startedQuestionId = null; if (roomRef) roomRef.once('value').then((snap) => { const room = snap.val(); if (room && window.SullamGame) window.SullamGame.loadRoomQuestion(room.questionId, roomCode, room.startedAt, room.timerSecs, room.roundId); }); });
  const accountBtn = $('btn-account');
  if (accountBtn) {
    accountBtn.addEventListener('click', () => {
      if (window.SullamSound) window.SullamSound.open();
      $('profile-drawer').classList.remove('hidden'); document.body.classList.add('overlay-open'); renderProfile();
    });
  }
  const closeProfile = $('btn-close-profile');
  if (closeProfile) closeProfile.addEventListener('click', () => { $('profile-drawer').classList.add('hidden'); document.body.classList.remove('overlay-open'); });

  window.SullamMultiplayer = { getRoomCode: () => roomCode, refreshLobby: () => renderLobby(roomPlayersCache), createRoom, joinRoom, startRoom, randomWorld, syncScore, sendEmote, rematch, recordResult, shareGame, renderGoldenLeaderboard, leaveRoom, submitChallengeResult, fetchChallengeLeaderboard, claimDailyAttempt,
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
    saveDailyLock: async (lock) => { if (user) { try { await db.ref(`players/${user.uid}/dailyLock`).set(lock); } catch (e) {} } } };
})();
