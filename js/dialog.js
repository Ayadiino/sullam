/* Sullam in-app dialogs — replaces native confirm/alert/prompt.
   window.SullamDialog.confirm(message, opts) -> Promise<boolean>
   window.SullamDialog.alert(message, opts)   -> Promise<void>
   window.SullamDialog.prompt(message, value, opts) -> Promise<string|null>
   opts: { title, confirmText, cancelText, danger } */
(function () {
  'use strict';
  var queue = [];
  var open = false;
  var currentCancel = null;
  // Android/browser Back while a dialog is open cancels the dialog
  // (like Escape) instead of navigating / queueing a second confirm.
  window.addEventListener('popstate', function (e) {
    // Synthetic pop from our own history.back() on button-close: consume
    // the suppress token exactly once (no time window — a slow popstate
    // used to leak through as navigation, and a genuine Back within
    // 600ms used to be swallowed). Tag the event so the app handler,
    // which runs after this one for the same popstate, also skips it.
    if (window.__sullamDialogSuppressPop) {
      window.__sullamDialogSuppressPop = 0;
      if (e) e.__sullamDialogHandled = true;
      return;
    }
    if (open && currentCancel) {
      // Tag before cancelling: cancel() sets open=false, so without the
      // tag the app handler would treat this same Back as navigation
      // and queue a second confirm / pushState loop.
      if (e) e.__sullamDialogHandled = true;
      currentCancel(true);
    }
  });

  function isEn() {
    try { if (localStorage.getItem('sullam_lang') === 'en') return true; } catch (e) {}
    return (document.documentElement.lang || '').toLowerCase().indexOf('en') === 0;
  }
  // Confirm call sites pass Arabic strings; in EN mode translate the
  // known ones so dialogs never mix languages.
  var EN_TEXT = {
    'الاستسلام': 'Surrender', 'استسلام': 'Surrender',
    'الاستسلام ينهي تحدي اليوم ويكشف الإجابات، ومحاولتك اليوم تنحسب عليك وما تقدر تعيدها. متأكد؟': "Surrendering ends today's Daily and reveals the answers. Today's attempt counts and cannot be replayed. Are you sure?",
    'الاستسلام ينهي الجولة بدون كشف الإجابات. نقاط اللي لقيتها بس تنحسب. متأكد؟': 'Surrendering ends the round without revealing answers. Only points you found count. Are you sure?',
    'سؤال غيره': 'Another question',
    'تترك هاي الجولة وتروح لسؤال غيره؟ تقدمك بيها راح يضيع.': 'Leave this round for another question? Your progress here will be lost.',
    'تجاهل نتيجة هاي الجولة نهائياً؟ ما راح تنحسب.': "Discard this round's result for good? It will not count.",
    'كود جديد': 'New code',
    'كود جديد يعني غرفة جديدة، والكود القديم يبطل. متأكد؟': 'A new code means a new room, and the old code stops working. Are you sure?',
    'مغادرة الغرفة': 'Leave room', 'مغادرة': 'Leave',
    'تغادر الغرفة وتنهي جولتك؟': 'Leave the room and end your round?',
    'ترك الجولة': 'Leave round', 'اتركها': 'Leave it',
    'تسجيل خروج الضيف': 'Guest sign-out', 'تسجيل خروج': 'Sign out',
    'أنت داخل كضيف — تسجيل الخروج ينهي حساب الضيف ونقاطه، واسمك ممكن ينأخذ. متأكد؟': 'You are signed in as a guest — signing out ends the guest account and its points, and your name may be taken. Are you sure?',
    'ريماتش': 'Rematch', 'رجوع للوبي': 'Back to lobby',
    'ترجعون كلكم للوبي وتبدون جولة جديدة؟': 'Send everyone back to the lobby and start a new round?',
    'أنت صاحب الغرفة — مغادرتك تنقل الصاحبية للاعب ثاني. متأكد؟': 'You are the room host — leaving passes host to another player. Are you sure?',
    'أنت داخل كضيف وبالغرفة لاعبين ثانيين — تسجيل الخروج يترك الغرفة وينهي حساب الضيف ونقاطه، واسمك ممكن ينأخذ. متأكد؟': 'You are signed in as a guest and there are other players in the room — signing out leaves the room and ends the guest account and its points, and your name may be taken. Are you sure?',
    'تترك تحدي اليوم؟ محاولتك اليوم تنحسب عليك وما تقدر تعيدها.': "Leave today's Daily? Today's attempt counts and cannot be replayed.",
    'تترك الدقيقة الذهبية؟ نتيجتك الحالية ما راح تنحفظ.': 'Leave the Golden Minute? Your current score will not be saved.',
    'تترك هاي الجولة؟ تقدمك بيها راح يضيع.': 'Leave this round? Your progress here will be lost.',
    'استسلام وكشف الإجابات': 'Surrender & reveal answers',
    'إنهاء جولتي': 'End my round',
    'ترك البحث': 'Leave search', 'تترك البحث عن خصوم وتطلع من غرفة الانتظار؟': 'Leave the opponent search and exit the waiting room?', 'اترك البحث': 'Leave search',
    'مشاركة النتيجة': 'Share result', 'انسخ النتيجة وشاركها:': 'Copy your result and share it:', 'تم': 'Done'
  };
  function tr(text, en) {
    if (!en || !text) return text;
    if (EN_TEXT[text]) return EN_TEXT[text];
    var m = String(text).match(/^كود جديد يعني غرفة جديدة، و(\d+) لاعب بالغرفة الحالية راح ينطردون والكود القديم يبطل\. متأكد؟$/);
    if (m) return 'A new code means a new room, and ' + m[1] + ' player(s) in the current room will be kicked out and the old code stops working. Are you sure?';
    m = String(text).match(/^الغرفة بيها (\d+) لاعب غيرك — متأكد تتركهم وتطلع؟$/);
    if (m) return 'There are ' + m[1] + ' other player(s) in this room — leave them and exit?';
    return text;
  }

  function ensureStyles() {
    if (document.getElementById('sullam-dialog-style')) return;
    var st = document.createElement('style');
    st.id = 'sullam-dialog-style';
    st.textContent = [
      '.sd-backdrop{position:fixed;inset:0;z-index:300;background:rgba(0,0,0,.5);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}',
      '.sd-card{background:var(--bg-card,#FFFDF7);color:var(--ink,#2B2620);border:2px solid var(--border,#2B2620);border-radius:255px 15px 225px 15px/15px 225px 15px 255px;box-shadow:4px 4px 0 var(--shadow,#2B2620);max-width:min(420px,calc(100vw - 32px));width:100%;max-height:calc(100dvh - 32px);overflow-y:auto;padding:22px 20px 18px;box-sizing:border-box;font-family:inherit;animation:sd-pop .16s ease}',
      '@keyframes sd-pop{from{transform:scale(.94);opacity:0}to{transform:scale(1);opacity:1}}',
      '.sd-title{font-size:1.15rem;font-weight:800;margin:0 0 8px;line-height:1.4}',
      '.sd-msg{font-size:.95rem;line-height:1.7;color:var(--ink-soft,#5A5147);margin:0;white-space:pre-line;overflow-wrap:anywhere}',
      '.sd-input{width:100%;margin-top:14px;padding:10px 12px;box-sizing:border-box;background:var(--bg-soft,#F1EADA);color:var(--ink,#2B2620);border:2px solid var(--border,#2B2620);border-radius:14px 220px 12px 240px/220px 12px 240px 12px;font:inherit;font-size:16px}',
      '.sd-actions{display:flex;gap:10px;margin-top:20px}',
      '.sd-btn{flex:1;min-height:46px;padding:10px 14px;border:2px solid var(--border,#2B2620);border-radius:14px 220px 12px 240px/220px 12px 240px 12px;box-shadow:2.5px 2.5px 0 var(--shadow,#2B2620);font:inherit;font-weight:700;font-size:.95rem;cursor:pointer;transition:transform .12s ease,box-shadow .12s ease}',
      '.sd-btn:active{transform:translate(2px,2px);box-shadow:.5px .5px 0 var(--shadow,#2B2620)}',
      '.sd-btn:focus-visible{outline:3px solid var(--brass,#B3882F);outline-offset:2px}',
      '.sd-confirm{background:var(--accent-2,#1E4E6E);color:#FAF5EB}',
      '.sd-confirm.sd-danger{background:var(--accent,#C05638)}',
      '.sd-cancel{background:var(--bg-soft,#F1EADA);color:var(--ink,#2B2620)}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function show(job, inheritedPush) {
    open = true;
    var pushed = !!inheritedPush;
    if (!inheritedPush) { try { history.pushState({ sullamDialog: true }, '', location.pathname + location.search); pushed = true; } catch (e) {} }
    ensureStyles();
    var en = isEn();
    var prevFocus = document.activeElement;
    var backdrop = document.createElement('div');
    backdrop.className = 'sd-backdrop';

    var card = document.createElement('div');
    card.className = 'sd-card';
    card.setAttribute('role', job.kind === 'alert' ? 'alertdialog' : 'dialog');
    card.setAttribute('aria-modal', 'true');

    var title = document.createElement('h2');
    title.className = 'sd-title';
    title.textContent = tr(job.opts.title, en) || (job.kind === 'alert'
      ? (en ? 'Notice' : 'تنبيه')
      : (en ? 'Are you sure?' : 'متأكد؟'));
    card.appendChild(title);

    var msg = document.createElement('p');
    msg.className = 'sd-msg';
    msg.textContent = tr(job.message, en) || '';
    card.appendChild(msg);

    var input = null;
    if (job.kind === 'prompt') {
      input = document.createElement('textarea');
      input.className = 'sd-input';
      input.rows = 3;
      input.value = job.value || '';
      input.setAttribute('aria-label', job.message || '');
      input.setAttribute('autocomplete', 'off'); input.setAttribute('autocorrect', 'off'); input.setAttribute('spellcheck', 'false');
      card.appendChild(input);
    }

    var actions = document.createElement('div');
    actions.className = 'sd-actions';

    var confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'sd-btn sd-confirm' + (job.opts.danger ? ' sd-danger' : '');
    confirmBtn.textContent = tr(job.opts.confirmText, en) || (en ? 'Confirm' : 'تأكيد');
    actions.appendChild(confirmBtn);

    var cancelBtn = null;
    if (job.kind !== 'alert') {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'sd-btn sd-cancel';
      cancelBtn.textContent = tr(job.opts.cancelText, en) || (en ? 'Cancel' : 'إلغاء');
      actions.appendChild(cancelBtn);
    }
    card.appendChild(actions);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    function done(result, viaBack) {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      open = false;
      if (currentCancel === cancel) currentCancel = null;
      var next = queue.shift();
      // Closed by button/Esc/backdrop: remove our pushed history entry
      // (suppressed so app popstate doesn't treat it as navigation).
      // If a queued dialog follows, it inherits the entry instead.
      if (!viaBack && !next && pushed) {
        window.__sullamDialogSuppressPop = Date.now();
        try { history.back(); } catch (e) {}
      }
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) {} }
      job.resolve(result);
      if (next) show(next, !viaBack && pushed);
    }
    function accept() {
      done(job.kind === 'prompt' ? input.value : true, false);
    }
    function cancel(viaBack) {
      done(job.kind === 'prompt' ? null : false, !!viaBack);
    }
    currentCancel = cancel;
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(false); }
      else if (e.key === 'Enter' && job.kind !== 'prompt') { e.preventDefault(); if (cancelBtn && document.activeElement === cancelBtn) cancel(); else if (document.activeElement === confirmBtn) accept(); else if (job.opts.danger) cancel(); else accept(); }
      else if (e.key === 'Tab') {
        var btns = cancelBtn ? [confirmBtn, cancelBtn] : [confirmBtn];
        var idx = btns.indexOf(document.activeElement);
        e.preventDefault();
        btns[(idx + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
      }
    }
    confirmBtn.addEventListener('click', accept);
    if (cancelBtn) cancelBtn.addEventListener('click', function () { cancel(false); });
    backdrop.addEventListener('click', function (e) { if (e.target === backdrop) cancel(false); });
    document.addEventListener('keydown', onKey, true);

    if (input) { input.focus(); input.select(); }
    else if (job.opts.danger && cancelBtn) cancelBtn.focus();
    else confirmBtn.focus();
  }

  function enqueue(kind, message, value, opts) {
    return new Promise(function (resolve) {
      var job = { kind: kind, message: message, value: value, opts: opts || {}, resolve: resolve };
      if (open) queue.push(job);
      else show(job);
    });
  }

  window.SullamDialog = {
    isOpen: function () { return open; },
    confirm: function (message, opts) { return enqueue('confirm', message, null, opts); },
    alert: function (message, opts) { return enqueue('alert', message, null, opts).then(function () {}); },
    prompt: function (message, value, opts) { return enqueue('prompt', message, value, opts); }
  };
})();
