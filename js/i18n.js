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
    'لعبة القوائم العربية': 'The Arabic list game',
    'اخمّن أفضل 10 إجابات، اصعد السُلَّم درجة بدرجة، ونافس أصدقاءك أو العالم.': 'Guess the top 10 answers, climb the ladder, and challenge friends or the world.',
    'اختر قسمك المفضل من 10 أقسام وابدأ تحدي العشرة الكبار.': 'Pick your favourite of 10 categories and start the Top 10 challenge.',
    'اختر القسم': 'Choose category',
    'ادخل التحدي': 'Enter challenge',
    'ابدأ السباق': 'Start race',
    'العب جماعياً': 'Play together',
    'أنشئ غرفة بكود وباركود QR، أو ادخل مواجهة عشوائية.': 'Create a room with a code and QR, or join a random match.',
    'حل سؤال ورا سؤال خلال 60 ثانية! كل ما تحل أكثر، تصعب الأسئلة أكثر.': 'Solve question after question in 60 seconds. The more you solve, the harder it gets.',
    '60 ثانية': '60 seconds',
    'حساب ضيف': 'Guest account',
    'الاسم': 'Name',
    'صورة الحساب': 'Account photo',
    'رفع صورة من الجهاز': 'Upload photo',
    'حفظ التعديلات': 'Save changes',
    'تثبيت اللعبة كتطبيق': 'Install as app',
    'مشاركة اللعبة / دعوة صديق': 'Share game / invite friend',
    'تغيير رمز الحساب': 'Change password',
    'اضغط على أي قسم لبدء تحدي العشرة الكبار من أسئلته:': 'Tap a category to start its Top 10 challenge:',
    'أسئلة عامة': 'General',
    'الأكلات': 'Food',
    'الحيوانات': 'Animals',
    'جغرافيا': 'Geography',
    'تاريخ': 'History',
    'علوم': 'Science',
    'تكنولوجيا': 'Technology',
    'أفلام ومسلسلات': 'Movies & Series',
    'رياضة': 'Sports',
    'أنمي': 'Anime',
    'ألعاب': 'Games',
    'نقطة': 'points',
    'تلميح (-50 نقطة)': 'Hint (-50 points)',
    'سؤال غيره': 'Another question',
    'كشف الإجابات': 'Reveal answers',
    'عندك فكرة سؤال أو قائمة عشرية؟': 'Have a question idea?',
    'اقترحها علينا وراح نراجعها ونضيفها للعبة.': 'Suggest it and we will review and add it.',
    'اقترح سؤالاً': 'Suggest a question',
    'لوحة متصدري تحدي اليوم': 'Daily Challenge leaderboard',
    'لا نتائج بعد — العب وكن أول المتصدرين.': 'No results yet — play and be first.',
    'أرسل الكود أو امسح الباركود للدخول مع أصدقائك.': 'Send the code or scan the QR to play with friends.',
    'كود الغرفة:': 'Room code:',
    'نسخ الكود': 'Copy code',
    'نسخ رابط الدعوة': 'Copy invite link',
    'كود جديد': 'New code',
    'ادخل غرفة صديقك': "Join your friend's room",
    'اكتب اسمك وكود الغرفة المرسل لك.': 'Enter your name and the room code.',
    'مواجهة عشوائية (3–6 لاعبين)': 'Random match (3-6 players)',
    'نافس لاعبين آخرين مباشرة على نفس السؤال.': 'Compete live on the same question.',
    'ابحث عن خصوم وابدأ فوراً': 'Find opponents and start',
    'ربط أونلاين': 'Online',
    'حساب النقاط:': 'Scoring:',
    'تحدي موحّد للجميع يتجدد كل 8 ساعات — أكمله مرة واحدة بكل فترة.': 'One challenge for everyone, renews every 8 hours — complete it once per period.',
    'العب أول جولة حتى يظهر تقدمك هنا.': 'Play your first round to see your progress here.',
    'جميع الحقوق محفوظة': 'All rights reserved',
    'قناة': 'Channel',
    'اليومي': 'Daily',
    'متاح': 'Available',
    '© 2026 جميع الحقوق محفوظة — Ayadiino': '© 2026 All rights reserved — Ayadiino',
    'قناة Ayadiino': 'Ayadiino channel',
    'فاتتك': 'Missed',
    'اللاعبون في الغرفة': 'Players in room',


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
    if (lang === 'en') {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const phrases = [
        [/سلسلة اللعب: (\d+) يوم — العب اليوم حتى ما تنكسر/g, 'Play streak: $1 days — play today to keep it'],
        [/دروع حماية السلسلة: (\d+)/g, 'Streak shields: $1'],
        [/أعلى سلسلة: (\d+)/g, 'Best streak: $1'],
        [/مبتدئ السلم/g, 'Ladder beginner'],
        [/جميع الحقوق محفوظة/g, 'All rights reserved'],
        [/اقترح سؤالاً/g, 'Suggest a question'],
        [/جارٍ التحميل…/g, 'Loading…'],
        [/قوانين «سُلَّم»/g, 'Sullam rules'],
        [/النقاط: الأول \(\+30\)، الثاني \(\+20\)، المراكز 3 إلى 10 \(\+10\)\./g, 'Points: 1st (+30), 2nd (+20), places 3-10 (+10).'],
        [/كلمة غير مفهومة \/ عشوائية: يظهر تنبيه أصفر ولا تُخصم محاولة\./g, 'Gibberish word: yellow warning, no attempt lost.'],
        [/كلمة حقيقية خارج الـ 10: تنخصم محاولة واحدة من الـ 5\./g, 'Real word outside the 10: one of 5 attempts is lost.'],
        [/التلميح: يكشف حرفاً ومعلومة مقابل -50 نقطة\./g, 'Hint: reveals a letter and info for -50 points.'],
        [/الدقيقة الذهبية: سؤال واحد خلال 60 ثانية؛ عند إكمال العشرة قبل نهاية الوقت تربح \+2 نقطة عن كل ثانية متبقية\./g, 'Golden Minute: questions in 60 seconds; finishing early earns +2 per second left.'],
        [/المركز الأول:/g, '1st place:'], [/الثاني:/g, '2nd:'], [/المراكز 3–10:/g, 'Places 3-10:'], [/التلميح:/g, 'Hint:'],
        [/مسجل دخول:/g, 'Signed in:'],
        [/اللاعبون في الغرفة/g, 'Players in room'],
        [/سجل دخولك بـ Google لإنشاء غرفة حقيقية واضغط «ابدأ الجولة الآن»/g, 'Sign in with Google to create a real room, then press Start round now'],
        [/جميع الحقوق محفوظة/g, 'All rights reserved'],
        [/قناة Ayadiino/g, 'Ayadiino channel'],
        [/الجولات:/g, 'Rounds:'], [/مجموع النقاط:/g, 'Total points:'],
        [/إجابات صحيحة:/g, 'Correct answers:'], [/أفضل دقيقة ذهبية:/g, 'Best Golden Minute:'],
        [/العب أول جولة حتى يظهر تقدمك هنا\./g, 'Play your first round to see your progress here.'],
        [/القوانين/g, 'Rules'],
        [/تحدي اليوم للمسجلين فقط — سجل دخولك بإيميل أو Google حتى ما يتعاد/g, 'Daily Challenge is for registered players only — sign in with email or Google'],
        [/أكملت تحدي اليوم/g, 'Daily Challenge completed'],
        [/نتيجتك:/g, 'Your score:'],
        [/مشاركة نتيجة تحدي اليوم/g, 'Share Daily Challenge result'],
        [/سلسلة:/g, 'Streak:'], [/يوم/g, 'days'],
        [/التحدي القادم بعد:/g, 'Next challenge in:'],
        [/نسخ نتيجتي للمشاركة/g, 'Copy my result to share'],
        [/متصدرو اليوم/g, "Today's leaders"],
        [/أرسل نتيجتي/g, 'Submit my result'],
        [/تحديث/g, 'Refresh'],
        [/الأفاتار — ينفتح كل ما تلعب أكثر/g, 'Avatar — unlock more as you play'],
        [/تعذر حفظ التعديلات/g, 'Could not save changes'],
        [/انحفظت تعديلات حسابك/g, 'Account changes saved'],
        [/هذا الاسم مأخوذ، اختر اسم ثاني/g, 'That name is taken, choose another'], 

      ];
      let node;
      while ((node = walker.nextNode())) {
        let v = node.nodeValue;
        for (const [re, rep] of phrases) v = v.replace(re, rep);
        if (v !== node.nodeValue) node.nodeValue = v;
      }
    }
    const rulesList = document.querySelector('#modal-rules ul');
    if (rulesList) {
      if (!rulesList.dataset.arHtml) rulesList.dataset.arHtml = rulesList.innerHTML;
      rulesList.innerHTML = lang === 'en'
        ? '<li><strong>Points:</strong> 1st (+30), 2nd (+20), places 3-10 (+10).</li><li><strong>Gibberish word:</strong> yellow warning, <strong>no attempt lost</strong>.</li><li><strong>Real word outside the 10:</strong> one of 5 attempts is lost.</li><li><strong>Hint:</strong> reveals a letter and info for <strong>-50 points</strong>.</li><li><strong>Golden Minute:</strong> questions in 60 seconds; finishing early earns <strong>+2 per second left</strong>.</li>'
        : rulesList.dataset.arHtml;
    }
    document.querySelectorAll('input[placeholder]').forEach((input) => {
      if (!input.dataset.arPlaceholder) input.dataset.arPlaceholder = input.placeholder;
      const ar = input.dataset.arPlaceholder;
      const map = { 'اكتب إجابتك هنا...': 'Type your answer...', 'اسمك...': 'Your name...', 'كلمة المرور': 'Password', 'سجل اسمك...': 'Enter your name...' };
      input.placeholder = lang === 'en' && map[ar] ? map[ar] : ar;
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
