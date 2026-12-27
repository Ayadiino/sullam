/* Sullam in-app dialogs — replaces native confirm/alert/prompt.
   window.SullamDialog.confirm(message, opts) -> Promise<boolean>
   window.SullamDialog.alert(message, opts)   -> Promise<void>
   window.SullamDialog.prompt(message, value, opts) -> Promise<string|null>
   opts: { title, confirmText, cancelText, danger } */
(function () {
  'use strict';
  var queue = [];
  var open = false;

  function isEn() {
    return (document.documentElement.lang || '').toLowerCase().indexOf('en') === 0;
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
      '.sd-input{width:100%;margin-top:14px;padding:10px 12px;box-sizing:border-box;background:var(--bg-soft,#F1EADA);color:var(--ink,#2B2620);border:2px solid var(--border,#2B2620);border-radius:14px 220px 12px 240px/220px 12px 240px 12px;font:inherit;font-size:.9rem}',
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

  function show(job) {
    open = true;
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
    title.textContent = job.opts.title || (job.kind === 'alert'
      ? (en ? 'Notice' : 'تنبيه')
      : (en ? 'Are you sure?' : 'متأكد؟'));
    card.appendChild(title);

    var msg = document.createElement('p');
    msg.className = 'sd-msg';
    msg.textContent = job.message || '';
    card.appendChild(msg);

    var input = null;
    if (job.kind === 'prompt') {
      input = document.createElement('textarea');
      input.className = 'sd-input';
      input.rows = 3;
      input.value = job.value || '';
      input.setAttribute('aria-label', job.message || '');
      card.appendChild(input);
    }

    var actions = document.createElement('div');
    actions.className = 'sd-actions';

    var confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'sd-btn sd-confirm' + (job.opts.danger ? ' sd-danger' : '');
    confirmBtn.textContent = job.opts.confirmText || (en ? 'Confirm' : 'تأكيد');
    actions.appendChild(confirmBtn);

    var cancelBtn = null;
    if (job.kind !== 'alert') {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'sd-btn sd-cancel';
      cancelBtn.textContent = job.opts.cancelText || (en ? 'Cancel' : 'إلغاء');
      actions.appendChild(cancelBtn);
    }
    card.appendChild(actions);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    function done(result) {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      open = false;
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) {} }
      job.resolve(result);
      var next = queue.shift();
      if (next) show(next);
    }
    function accept() {
      done(job.kind === 'prompt' ? input.value : true);
    }
    function cancel() {
      done(job.kind === 'prompt' ? null : false);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter' && job.kind !== 'prompt') { e.preventDefault(); accept(); }
      else if (e.key === 'Tab') {
        var btns = cancelBtn ? [confirmBtn, cancelBtn] : [confirmBtn];
        var idx = btns.indexOf(document.activeElement);
        e.preventDefault();
        btns[(idx + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
      }
    }
    confirmBtn.addEventListener('click', accept);
    if (cancelBtn) cancelBtn.addEventListener('click', cancel);
    backdrop.addEventListener('click', function (e) { if (e.target === backdrop) cancel(); });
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
    confirm: function (message, opts) { return enqueue('confirm', message, null, opts); },
    alert: function (message, opts) { return enqueue('alert', message, null, opts).then(function () {}); },
    prompt: function (message, value, opts) { return enqueue('prompt', message, value, opts); }
  };
})();
