/* Sullam real multiplayer: Google sign-in + Firebase RTDB rooms.
   No ghost players: every player in a room is a signed-in person. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const Config = window.SullamConfig || {};
  if (!window.firebase || !Config.firebase) return;

  firebase.initializeApp(Config.firebase);
  const auth = firebase.auth();
  const db = firebase.database();
  let user = null;
  let roomCode = null;
  let roomRef = null;
  let isHost = false;
  let startedQuestionId = null;

  const toast = (msg) => {
    if (window.SullamGame && window.SullamGame.toast) window.SullamGame.toast(msg);
  };

  function playerNode() {
    return {
      name: (user.displayName || 'لاعب').slice(0, 40),
      photo: user.photoURL || '',
      score: 0,
      found: 0,
      ready: true,
      joinedAt: firebase.database.ServerValue.TIMESTAMP,
      lastSeen: firebase.database.ServerValue.TIMESTAMP,
    };
  }

  function renderAuthBar() {
    const bar = $('auth-bar');
    if (!bar) return;
    if (user) {
      bar.innerHTML = '';
      const label = document.createElement('span');
      label.className = 'text-xs font-bold';
      label.textContent = `مسجل دخول: ${user.displayName || user.email || 'لاعب'}`;
      const out = document.createElement('button');
      out.className = 'sketch-btn btn-paper px-3 py-1.5 text-xs';
      out.textContent = 'تسجيل خروج';
      out.addEventListener('click', () => auth.signOut());
      bar.append(label, out);
    } else {
      bar.innerHTML = '';
      const btn = document.createElement('button');
      btn.className = 'sketch-btn btn-blue px-4 py-2 text-sm';
      btn.textContent = 'تسجيل الدخول بـ Google للعب الجماعي';
      btn.addEventListener('click', signIn);
      bar.appendChild(btn);
    }
  }

  async function signIn() {
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
      await auth.signInWithPopup(provider);
    } catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/popup-closed-by-user')) {
        await auth.signInWithRedirect(provider);
      } else {
        toast('تعذر تسجيل الدخول بـ Google، حاول مرة ثانية');
      }
    }
  }

  function requireUser() {
    if (user) return true;
    toast('سجل دخولك بـ Google أول حتى تلعب ويا أصدقائك');
    signIn();
    return false;
  }

  function genCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'SL';
    for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function renderLobby(players) {
    const lp = $('lobby-players');
    if (!lp) return;
    lp.textContent = '';
    const list = Object.entries(players || {});
    $('lobby-count').textContent = String(list.length);
    if (!list.length) {
      lp.innerHTML = '<span class="text-xs text-[var(--ink-muted)]">بانتظار اللاعبين… شارك الكود ويا أصدقائك</span>';
      return;
    }
    list.forEach(([uid, p]) => {
      const sp = document.createElement('span');
      const me = user && uid === user.uid;
      sp.className = `text-xs px-2.5 py-0.5 rounded-full border border-[var(--border)] ${me ? 'bg-[var(--ink)] text-[var(--bg-paper)] font-bold' : 'bg-[var(--bg-card)]'}`;
      sp.textContent = me ? `${p.name} (أنت)` : p.name;
      lp.appendChild(sp);
    });
  }

  function listenRoom(code) {
    if (roomRef) roomRef.off();
    roomCode = code;
    roomRef = db.ref(`rooms/${code}`);
    roomRef.on('value', (snap) => {
      const room = snap.val();
      if (!room) {
        toast('انتهت الغرفة أو انحذفت');
        return;
      }
      isHost = user && room.hostUid === user.uid;
      renderLobby(room.players);
      if (window.SullamGame) {
        window.SullamGame.setRoomPlayers(room.players || {}, user ? user.uid : '');
      }
      if (room.status === 'playing' && room.questionId && room.questionId !== startedQuestionId) {
        startedQuestionId = room.questionId;
        if (window.SullamGame) window.SullamGame.loadRoomQuestion(room.questionId, code);
      }
    });
  }

  async function createRoom() {
    if (!requireUser()) return null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genCode();
      const ref = db.ref(`rooms/${code}`);
      const snap = await ref.once('value');
      if (snap.exists()) continue;
      await ref.set({
        hostUid: user.uid,
        status: 'lobby',
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        players: { [user.uid]: playerNode() },
      });
      ref.child(`players/${user.uid}`).onDisconnect().remove();
      listenRoom(code);
      $('room-code-display').textContent = code;
      const invite = `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
      $('qr-image').src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(invite)}`;
      if (window.SullamGame) window.SullamGame.setRoomCode(code);
      toast(`انشئت الغرفة ${code} — شارك الكود ويا أصدقائك`);
      return code;
    }
    toast('تعذر إنشاء غرفة، حاول مرة ثانية');
    return null;
  }

  async function joinRoom(codeRaw) {
    if (!requireUser()) return false;
    const code = String(codeRaw || '').trim().toUpperCase();
    if (code.length < 3) {
      toast('اكتب كود غرفة صحيح');
      return false;
    }
    const ref = db.ref(`rooms/${code}`);
    const snap = await ref.once('value');
    if (!snap.exists()) {
      toast('هذه الغرفة غير موجودة — تأكد من الكود');
      return false;
    }
    const room = snap.val();
    if (room.status !== 'lobby' && !(room.players && room.players[user.uid])) {
      toast('بدأت الجولة بهذه الغرفة، ما تكدر تنضم هسه');
      return false;
    }
    await ref.child(`players/${user.uid}`).set(playerNode());
    ref.child(`players/${user.uid}`).onDisconnect().remove();
    listenRoom(code);
    $('room-code-display').textContent = code;
    if (window.SullamGame) window.SullamGame.setRoomCode(code);
    toast(`انضممت للغرفة ${code}`);
    return true;
  }

  async function startRoom() {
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
    const qid = window.SullamGame ? window.SullamGame.randomQuestionId() : null;
    if (!qid) {
      toast('لا توجد أسئلة متاحة حالياً');
      return;
    }
    startedQuestionId = null;
    await db.ref(`rooms/${roomCode}`).update({
      status: 'playing',
      questionId: qid,
      startedAt: firebase.database.ServerValue.TIMESTAMP,
    });
  }

  async function randomWorld() {
    if (!requireUser()) return;
    toast('جارٍ البحث عن خصوم…');
    const queueRef = db.ref('matchmaking');
    const snap = await queueRef.once('value');
    const waiting = Object.entries(snap.val() || {})
      .filter(([uid, v]) => uid !== user.uid && v && v.roomCode);
    if (waiting.length) {
      const [, v] = waiting[0];
      const ok = await joinRoom(v.roomCode);
      if (ok) {
        await queueRef.child(waiting[0][0]).remove();
        toast('لقيت خصم! بانتظار صاحب الغرفة يبدأ');
        return;
      }
    }
    const code = await createRoom();
    if (!code) return;
    await queueRef.child(user.uid).set({
      roomCode: code,
      at: firebase.database.ServerValue.TIMESTAMP,
    });
    queueRef.child(user.uid).onDisconnect().remove();
    toast('أنت بالانتظار — أول لاعب يدخل راح ينضم لغرفتك');
  }

  function syncScore(score, found) {
    if (!user || !roomCode) return;
    db.ref(`rooms/${roomCode}/players/${user.uid}`).update({
      score: Math.max(0, Math.round(score) || 0),
      found: Math.max(0, Math.round(found) || 0),
      lastSeen: firebase.database.ServerValue.TIMESTAMP,
    }).catch(() => {});
  }

  auth.onAuthStateChanged(async (u) => {
    user = u;
    renderAuthBar();
    if (u) {
      if (window.SullamGame) window.SullamGame.setPlayerName(u.displayName || 'لاعب');
      db.ref(`players/${u.uid}`).update({
        name: (u.displayName || 'لاعب').slice(0, 40),
        photo: u.photoURL || '',
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
      }).catch(() => {});
    }
  });
  auth.getRedirectResult().catch(() => {});

  window.SullamMultiplayer = { createRoom, joinRoom, startRoom, randomWorld, syncScore, signIn };
})();
