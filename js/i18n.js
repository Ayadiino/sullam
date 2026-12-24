/* Sullam language toggle: Arabic / English for the main interface.
   Question content stays in its original language. */
(function () {
  'use strict';
  const EN = {
    'سُلَّم': 'Sullam',
    'تحدي العشرة الكبار': 'Top 10 Challenge',
    'سجل دخولك حتى تنحفظ بياناتك ونقاطك، وبعدها العب.': 'Sign in so your data and points are saved, then play.',
    'تسجيل الدخول للعب الجماعي': 'Sign in to play',
    'اختر طريقة الدخول حتى تنشئ غرفة أو تنضم لأصدقائك.': 'Choose how to sign in to create a room or join friends.',
    'الدخول عبر Google': 'Continue with Google',
    'دخول بالإيميل': 'Sign in with email',
    'حساب جديد بالإيميل': 'Create email account',
    'الدخول كضيف': 'Play as guest',
    'نسيت رمز حسابي': 'Forgot my password',
    'اللعب الفردي': 'Solo Play',
    'تحدي اليوم': 'Daily Challenge',
    'الأصدقاء والعالم': 'Friends & World',
    'الدقيقة الذهبية': 'Golden Minute',
    'لوحة المتصدرين': 'Leaderboard',
    'اليوم': 'Today',
    'الأسبوع': 'Week',
    'الرئيسية': 'Home',
    'إنشاء غرفة (دعوة أصدقاء)': 'Create room (invite friends)',
    'الانضمام / مواجهة عشوائية': 'Join / Random match',
    'ابدأ الجولة الآن': 'Start round now',
    'انضمام إلى الغرفة': 'Join room',
    'حسابي': 'My account',
    'تسجيل خروج': 'Sign out',
    'تسجيل الدخول': 'Sign in',
    'مشاركة النتيجة': 'Share result',
    'سؤال ثاني': 'Next question',
    'تحقق': 'Check',
  };
  let lang = 'ar';
  try { lang = localStorage.getItem('sullam_lang') || 'ar'; } catch (e) {}
  const originals = new Map();

  let applying = false;
  function apply() {
    if (applying) return;
    applying = true;
    try { applyInner(); } finally { applying = false; }
  }
  function applyInner() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => {
      if (!originals.has(node)) originals.set(node, node.nodeValue);
      const original = originals.get(node);
      const trimmed = original.trim();
      if (lang === 'en' && EN[trimmed]) {
        node.nodeValue = original.replace(trimmed, EN[trimmed]);
      } else if (lang === 'ar') {
        node.nodeValue = original;
      }
    });
    const btn = document.getElementById('btn-lang');
    if (btn) btn.textContent = lang === 'en' ? 'عربي' : 'EN';
  }

  function init() {
    const header = document.querySelector('header .flex.items-center.gap-2.shrink-0');
    if (header && !document.getElementById('btn-lang')) {
      const btn = document.createElement('button');
      btn.id = 'btn-lang';
      btn.className = 'sketch-btn btn-paper h-9 px-2.5 text-xs font-bold';
      btn.textContent = lang === 'en' ? 'عربي' : 'EN';
      btn.addEventListener('click', () => {
        lang = lang === 'en' ? 'ar' : 'en';
        try { localStorage.setItem('sullam_lang', lang); } catch (e) {}
        apply();
      });
      header.prepend(btn);
    }
    apply();
    // Re-apply when dynamic UI (login card, profile) appears
    let pending = null;
    new MutationObserver(() => {
      if (lang !== 'en' || applying || pending) return;
      pending = setTimeout(() => { pending = null; apply(); }, 300);
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
