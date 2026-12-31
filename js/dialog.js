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
  var dialogSeq = 0;
  // History entry of a just-closed dialog whose removal is deferred
  // one microtask (see done()): a dialog opened by the awaited
  // caller's continuation inherits this entry instead of pushState-ing
  // ahead of the pending history.back() traversal.
  var pendingHistoryCleanup = null;
  // Android/browser Back while a dialog is open cancels the dialog
  // (like Escape) instead of navigating / queueing a second confirm.
  window.addEventListener('popstate', function (e) {
    // Synthetic pop from our own history.back() on button-close: consume
    // the suppress token exactly once (no time window — a slow popstate
    // used to leak through as navigation, and a genuine Back within
    // 600ms used to be swallowed). Tag the event so the app handler,
    // which runs after this one for the same popstate, also skips it.
    if (window.__sullamDialogSuppressPop) {
      // Expiry backstop: if our history.back() traversal was cancelled
      // and this popstate is a much later genuine Back, do not eat it.
      var suppressAge = Date.now() - window.__sullamDialogSuppressPop;
      window.__sullamDialogSuppressPop = 0;
      if (suppressAge > 1500) {
        if (open && currentCancel) { if (e) e.__sullamDialogHandled = true; currentCancel(true); }
        return;
      }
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
    // Document language wins over sullam_lang: the admin panel is
    // Arabic-only (lang=ar) even when the game language is English,
    // so its dialogs must not flip. Only a page with no lang at all
    // falls back to the stored game language.
    var docLang = (document.documentElement.lang || '').toLowerCase();
    if (docLang) return docLang.indexOf('en') === 0;
    try { return localStorage.getItem('sullam_lang') === 'en'; } catch (e) { return false; }
  }
  // Confirm call sites pass Arabic strings; in EN mode translate the
  // known ones so dialogs never mix languages.
  var EN_TEXT = {
    'الاستسلام': 'Surrender', 'استسلام': 'Surrender',
    // Surrender / leave confirms (app.js L() pairs, exact English so
    // the i18n reverse map restores Arabic on a mid-dialog toggle).
    'الاستسلام ينهي تحدي اليوم ويكشف الإجابات، ومحاولتك اليوم تنحسب عليك وما تقدر تعيدها. متأكد؟': 'Surrendering ends today\u2019s Daily Challenge and reveals the answers, and today\u2019s attempt counts against you and cannot be replayed. Are you sure?',
    'الاستسلام ينهي تحدي ذاك اليوم ويكشف الإجابات، ومحاولة ذاك اليوم تنحسب عليك. تحدي اليوم الجديد بعده متاح. متأكد؟': 'Surrendering ends that day\u2019s Daily Challenge and reveals the answers, and that day\u2019s attempt counts against you. Today\u2019s new challenge is still available. Are you sure?',
    'الاستسلام ينهي الجولة بدون كشف الإجابات. نقاط اللي لقيتها بس تنحسب. متأكد؟': 'Surrendering ends the round without revealing the answers. Only the points you found count. Are you sure?',
    'سؤال غيره': 'Another question',
    'تترك هاي الجولة وتروح لسؤال غيره؟ تقدمك بيها راح يضيع.': 'Leave this round for another question? Your progress here will be lost.',
    'تجاهل نتيجة هاي الجولة نهائياً؟ ما راح تنحسب.': "Discard this round's result for good? It will not count.",
    'ترك الجولة': 'Leave round', 'اتركها': 'Leave it', 'إلغاء': 'Cancel',
    'تترك تحدي اليوم؟ محاولتك اليوم تنحسب عليك وما تقدر تعيدها.': "Leave today's Daily Challenge? Today's attempt counts against you and cannot be replayed.",
    'تترك تحدي ذاك اليوم؟ محاولة ذاك اليوم تنحسب عليك، وتحدي اليوم الجديد بعده متاح.': "Leave that day's Daily Challenge? That day's attempt counts; today's new challenge is still available.",
    'تترك الدقيقة الذهبية؟ المؤقّت يبقى يمشي وانت تقرر، ونتيجتك الحالية ما راح تنحفظ.': 'Leave the Golden Minute? The timer keeps running while you decide, and your current result will not be saved.',
    'تترك هاي الجولة؟ تقدمك بيها راح يضيع.': 'Leave this round? Your progress in it will be lost.',
    'استسلام وكشف الإجابات': 'Surrender & reveal answers',
    'تسجيل خروج الضيف': 'Guest sign-out', 'تسجيل خروج': 'Sign out', 'تسجيل الخروج': 'Sign out',
    // Current sign-out warnings (multiplayer.js confirmSignOutWarnings
    // L() pairs): guest deletion / legacy guest-PIN, alone and
    // combined with the unsaved-result warning (joined with a space,
    // then the are-you-sure suffix appended).
    'أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. متأكد؟': 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. Are you sure?',
    'أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. You have a round result that is not saved yet — signing out may lose it. Are you sure?',
    'أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق). متأكد؟': 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter). Are you sure?',
    'أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق). عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter). You have a round result that is not saved yet — signing out may lose it. Are you sure?',
    'عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You have a round result that is not saved yet — signing out may lose it. Are you sure?',
    'مشاركة النتيجة': 'Share result', 'انسخ النتيجة وشاركها:': 'Copy your result and share it:', 'تم': 'Done'
  };
  function tr(text, en) {
    if (!en || !text) return text;
    return EN_TEXT[text] || text;
  }

  function ensureStyles() {
    if (document.getElementById('sullam-dialog-style')) return;
    var st = document.createElement('style');
    st.id = 'sullam-dialog-style';
    st.textContent = [
      // Safe-area + keyboard aware padding: this injected sheet loads
      // after styles.css, so a flat padding:16px here used to override
      // the kb-offset/safe-area rules there (notch + iOS keyboard).
      '.sd-backdrop{position:fixed;inset:0;z-index:300;background:rgba(0,0,0,.5);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) calc(max(16px,env(safe-area-inset-bottom)) + var(--kb-offset,0px)) max(16px,env(safe-area-inset-left));box-sizing:border-box}',
      '.sd-card{background:var(--bg-card,#FFFDF7);color:var(--ink,#2B2620);border:2px solid var(--border,#2B2620);border-radius:255px 15px 225px 15px/15px 225px 15px 255px;box-shadow:4px 4px 0 var(--shadow,#2B2620);max-width:min(420px,calc(100vw - max(32px,env(safe-area-inset-left) + env(safe-area-inset-right))));width:100%;max-height:calc(100vh - 32px);max-height:calc(100dvh - max(32px,env(safe-area-inset-top) + env(safe-area-inset-bottom)) - var(--kb-offset,0px));overflow-y:auto;padding:22px 20px 18px;box-sizing:border-box;font-family:inherit;animation:sd-pop .16s ease}',
      '@keyframes sd-pop{from{transform:scale(.94);opacity:0}to{transform:scale(1);opacity:1}}',
      '.sd-title{font-size:1.15rem;font-weight:800;margin:0 0 8px;line-height:1.4}',
      '.sd-msg{font-size:.95rem;line-height:1.7;color:var(--ink-soft,#5A5147);margin:0;white-space:pre-line;overflow-wrap:anywhere}',
      '.sd-input{width:100%;margin-top:14px;padding:10px 12px;box-sizing:border-box;background:var(--bg-soft,#F1EADA);color:var(--ink,#2B2620);border:2px solid var(--border,#2B2620);border-radius:14px 220px 12px 240px/220px 12px 240px 12px;font:inherit;font-size:16px}',
      '.sd-actions{display:flex;gap:10px;margin-top:20px}',
      '.sd-btn{flex:1;min-height:46px;padding:10px 14px;border:2px solid var(--border,#2B2620);border-radius:14px 220px 12px 240px/220px 12px 240px 12px;box-shadow:2.5px 2.5px 0 var(--shadow,#2B2620);font:inherit;font-weight:700;font-size:.95rem;cursor:pointer;transition:transform .12s ease,box-shadow .12s ease}',
      '.sd-btn:active{transform:translate(2px,2px);box-shadow:.5px .5px 0 var(--shadow,#2B2620)}',
      '.sd-btn:focus-visible{outline:3px solid var(--brass,#B3882F);outline-offset:2px}',
      '.sd-confirm{background:var(--accent-2,#1E4E6E);color:#FAF5EB}',
      // Dark accents are lightened (#63A4CF / #E27A58): cream text on
      // them is ~2.5:1, so dark text in dark mode (matches .btn-blue).
      'html.dark .sd-confirm{color:#181613}',
      '@media (prefers-reduced-motion:reduce){.sd-card{animation:none}.sd-btn{transition:none}}',
      '.sd-confirm.sd-danger{background:var(--accent,#A84A2E)}',
      '.sd-cancel{background:var(--bg-soft,#F1EADA);color:var(--ink,#2B2620)}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function show(job, inheritedPush) {
    open = true;
    var pushed = !!inheritedPush;
    if (!pushed && pendingHistoryCleanup) {
      // Chained dialog (await confirm(); await confirm()): inherit
      // the previous dialog's history entry; its deferred removal
      // must not traverse under this dialog.
      pendingHistoryCleanup = null;
      pushed = true;
    }
    if (!pushed) { try { history.pushState({ sullamDialog: true }, '', location.pathname + location.search + location.hash); pushed = true; } catch (e) {} }
    ensureStyles();
    var en = isEn();
    var prevFocus = document.activeElement;
    var backdrop = document.createElement('div');
    backdrop.className = 'sd-backdrop';

    var card = document.createElement('div');
    card.className = 'sd-card';
    card.setAttribute('role', job.kind === 'alert' ? 'alertdialog' : 'dialog');
    card.setAttribute('aria-modal', 'true');
    var seq = ++dialogSeq;
    card.setAttribute('aria-labelledby', 'sd-title-' + seq);
    card.setAttribute('aria-describedby', 'sd-msg-' + seq);

    var title = document.createElement('h2');
    title.className = 'sd-title';
    title.id = 'sd-title-' + seq;
    title.setAttribute('dir', 'auto');
    title.textContent = tr(job.opts.title, en) || (job.kind === 'alert'
      ? (en ? 'Notice' : 'تنبيه')
      : (en ? 'Are you sure?' : 'متأكد؟'));
    card.appendChild(title);

    var msg = document.createElement('p');
    msg.className = 'sd-msg';
    msg.id = 'sd-msg-' + seq;
    msg.setAttribute('dir', 'auto');
    msg.textContent = tr(job.message, en) || '';
    card.appendChild(msg);

    var input = null;
    if (job.kind === 'prompt') {
      input = document.createElement('textarea');
      input.className = 'sd-input';
      input.rows = 3;
      input.value = job.value || '';
      // Accessible name from the title; an aria-label copying the
      // message duplicated the card's aria-describedby announcement.
      input.setAttribute('aria-labelledby', 'sd-title-' + seq);
      input.setAttribute('dir', 'auto');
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
    // Make the background inert so keyboard/AT cannot reach behind
    // the aria-modal dialog; restore each node's previous state.
    var inerted = [];
    try {
      Array.prototype.forEach.call(document.body.children, function (el) {
        // #toast stays live: inert would silence its role=status
        // announcements while a dialog is open.
        if (el === backdrop || el.id === 'toast' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
        inerted.push([el, el.inert]);
        el.inert = true;
      });
    } catch (e) {}

    var settled = false;
    function done(result, viaBack) {
      if (settled) return; // double-close must not skip queue / pop twice
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      inerted.forEach(function (pair) { try { pair[0].inert = pair[1]; } catch (e) {} });
      open = false;
      if (currentCancel === cancel) currentCancel = null;
      var next = queue.shift();
      if (prevFocus && prevFocus.focus && prevFocus.isConnected) { try { prevFocus.focus(); } catch (e) {} }
      // Resolve BEFORE removing our history entry, and defer that
      // removal one microtask: a caller chaining
      // `await confirm(); await confirm()` opens the next dialog in
      // its continuation microtask, which runs before the cleanup
      // microtask queued here — show() then inherits the entry
      // (pendingHistoryCleanup) instead of pushState-ing ahead of a
      // history.back() traversal that would land under it.
      job.resolve(result);
      if (next) {
        try { show(next, !viaBack && pushed); } catch (e) {
          open = false; currentCancel = null; next.resolve(cancelValue(next));
        }
        return;
      }
      if (!viaBack && pushed) {
        var token = {};
        pendingHistoryCleanup = token;
        queueMicrotask(function () {
          if (pendingHistoryCleanup !== token) return; // inherited
          pendingHistoryCleanup = null;
          window.__sullamDialogSuppressPop = Date.now();
          try { history.back(); } catch (e) {}
        });
      }
    }
    function accept() {
      done(job.kind === 'prompt' ? input.value : true, false);
    }
    function cancel(viaBack) {
      done(job.kind === 'prompt' ? null : false, !!viaBack);
    }
    currentCancel = cancel;
    function onKey(e) {
      // Held-key repeat must not cancel/confirm (a repeat Escape
      // from closing a previous dialog, or Enter held through the
      // opening keystroke). Prompt Enter stays a newline, repeat
      // included, so only non-prompt Enter is gated.
      if (e.repeat && (e.key === 'Escape' || (e.key === 'Enter' && job.kind !== 'prompt'))) {
        e.preventDefault(); e.stopPropagation(); return;
      }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(false); }
      else if (e.key === 'Enter' && job.kind !== 'prompt') { e.preventDefault(); if (cancelBtn && document.activeElement === cancelBtn) cancel(); else if (document.activeElement === confirmBtn) accept(); else if (job.opts.danger) cancel(); else accept(); }
      else if (e.key === 'Tab') {
        var focusables = [];
        if (input) focusables.push(input);
        focusables.push(confirmBtn);
        if (cancelBtn) focusables.push(cancelBtn);
        var idx = focusables.indexOf(document.activeElement);
        e.preventDefault();
        if (idx === -1) focusables[e.shiftKey ? focusables.length - 1 : 0].focus();
        else focusables[(idx + (e.shiftKey ? focusables.length - 1 : 1)) % focusables.length].focus();
      }
    }
    confirmBtn.addEventListener('click', accept);
    if (cancelBtn) cancelBtn.addEventListener('click', function () { cancel(false); });
    backdrop.addEventListener('click', function (e) {
      if (e.target !== backdrop) return;
      // A stray backdrop tap must not dismiss a danger confirm, nor
      // throw away text typed into a prompt (untouched prefill,
      // e.g. the share text, may still backdrop-cancel).
      if (job.opts.danger) return;
      if (input && input.value !== (job.value || '')) return;
      cancel(false);
    });
    document.addEventListener('keydown', onKey, true);

    if (input) { input.focus(); input.select(); }
    else if (job.opts.danger && cancelBtn) cancelBtn.focus();
    else confirmBtn.focus();
  }

  function cancelValue(job) { return job.kind === 'prompt' ? null : false; }
  function enqueue(kind, message, value, opts) {
    return new Promise(function (resolve) {
      var job = { kind: kind, message: message, value: value, opts: opts || {}, resolve: resolve };
      if (open) { queue.push(job); return; }
      try { show(job); } catch (e) {
        // A throw while building the dialog must not wedge the queue.
        open = false; currentCancel = null;
        resolve(cancelValue(job));
        var next = queue.shift();
        if (next) { try { show(next); } catch (e2) { open = false; next.resolve(cancelValue(next)); } }
      }
    });
  }

  window.SullamDialog = {
    isOpen: function () { return open; },
    // Programmatic cancel for an orphaned dialog (e.g. a forced
    // sign-out won the race against its confirm): resolves the open
    // dialog as cancelled and lets any queued dialog proceed.
    close: function () { if (open && currentCancel) currentCancel(false); },
    // Cancel the open dialog AND every queued one (all resolve as
    // cancelled, none is shown).
    closeAll: function () {
      var queued = queue.splice(0, queue.length);
      if (open && currentCancel) currentCancel(false);
      queued.forEach(function (job) { job.resolve(cancelValue(job)); });
    },
    // Alias: logout/expiry call sites read as cancel-all.
    cancelAll: function () { window.SullamDialog.closeAll(); },
    confirm: function (message, opts) { return enqueue('confirm', message, null, opts); },
    alert: function (message, opts) { return enqueue('alert', message, null, opts).then(function () {}); },
    prompt: function (message, value, opts) { return enqueue('prompt', message, value, opts); }
  };
})();
