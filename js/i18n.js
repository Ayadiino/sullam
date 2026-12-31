/* Sullam language toggle: Arabic / English for the main interface.
   Question content stays in its original language. */
(function () {
  'use strict';
  const EN = {
    'سُلَّم': 'Sullam',
    'تحدي العشرة الكبار': 'Top 10 Challenge',
    'سجل دخولك حتى تنحفظ بياناتك ونقاطك، وبعدها العب.': 'Sign in so your data and points are saved, then play.',
    'تسجيل الدخول للعب': 'Sign in to play',
    'دخول بالإيميل': 'Sign in with email',
    'حساب جديد بالإيميل': 'Create email account',
    'الدخول كضيف': 'Play as guest',
    'اختر username خاص بيك — ما يقدر شخص ثاني ياخذه.': 'Pick your own username — nobody else can take it.',
    'اختر username ورمز PIN خاص بيك — ما يقدر شخص ثاني ياخذه، وترجع بيه لحسابك.': 'Pick a username and PIN — nobody else can take it, and you can return to your account.',
    'رمز PIN (4-8 أرقام)': 'PIN code (4-8 digits)',
    'اكتب الـ username مالتك...': 'Type your username...',
    'ابدأ اللعب بهذا الـ username': 'Start playing with this username',
    'رجوع لطرق الدخول': 'Back to sign-in options',
    'نسيت رمز حسابي': 'Forgot my password',
    'اللعب الفردي': 'Solo Play',
    'تحدي اليوم': 'Daily Challenge',
    'الدقيقة الذهبية': 'Golden Minute',
    'لوحة المتصدرين': 'Leaderboard',
    'اليوم': 'Today',
    'الأسبوع': 'Week',
    'الرئيسية': 'Home',
    '60 ثانية': '60 seconds',
    'حسابي': 'My account',
    'تسجيل خروج': 'Sign out',
    'تسجيل الدخول': 'Sign in',
    'مشاركة النتيجة': 'Share result',
    'سؤال ثاني': 'Next question',
    'تحقق': 'Check',
    'لعبة القوائم العربية': 'The Arabic list game',
    'اخمّن أفضل 10 إجابات، اصعد السُلَّم درجة بدرجة، ونافس على لوحة المتصدرين.': 'Guess the top 10 answers, climb the ladder, and compete on the leaderboard.',
    'اختر قسمك المفضل من 10 أقسام وابدأ تحدي العشرة الكبار.': 'Pick your favourite of 10 categories and start the Top 10 challenge.',
    'اختر القسم': 'Choose category',
    'ادخل التحدي': 'Enter challenge',
    'ابدأ السباق': 'Start race',
    'حل سؤال ورا سؤال خلال 60 ثانية! كل ما تحل أكثر، تصعب الأسئلة أكثر.': 'Solve question after question in 60 seconds. The more you solve, the harder it gets.',
    '60 ثانية': '60 seconds',
    'حساب ضيف': 'Guest account',
    'ضيف': 'Guest',
    'لاعب': 'Player',
    'الاسم': 'Name',
    'صورة الحساب': 'Account photo',
    'رفع صورة من الجهاز': 'Upload photo',
    'حفظ التعديلات': 'Save changes',
    'تثبيت اللعبة كتطبيق': 'Install as app',
    'مشاركة اللعبة': 'Share game',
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
    'تلميح (-20 نقطة)': 'Hint (-20 points)',
    'سؤال غيره': 'Another question',
    'كشف الإجابات': 'Reveal answers',
    'إجابات حقيقية لكنها ليست من الـ 10:': 'Real answers, but not in the Top 10:',
    'الوقت المتبقي': 'Time left',
    'العب تحدي اليوم': 'Play Daily Challenge',
    'يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — نفس السؤال لكل اللاعبين.': 'A new question every day at midnight Baghdad time — same question for all players.',
    '🏆 متصدرو تحدي اليوم': '🏆 Daily Challenge leaders',
    'عاشت إيدك!': 'Well done!',
    'مراجعة السُلَّم': 'Review the ladder',
    'المكتشف': 'Found',
    'النقاط': 'Score',
    'تجاهل النتيجة': 'Discard result',
    'عرض الترتيب': 'View leaderboard',
    'إعادة حفظ النتيجة': 'Save result again',
    'أنهيت الدقيقة الذهبية!': 'Golden Minute complete!',
    'انتهى الوقت (60 ثانية)': 'Time up (60 seconds)',
    'انتهت جولة السرعة': 'Speed round finished',
    'سؤال غيره': 'Another question',
    'عندك فكرة سؤال أو قائمة عشرية؟': 'Have a question idea?',
    'اقترحها علينا وراح نراجعها ونضيفها للعبة.': 'Suggest it and we will review and add it.',
    'اقترح سؤالاً': 'Suggest a question',
    'لوحة متصدري تحدي اليوم': 'Daily Challenge leaderboard',
    'لا نتائج بعد — العب وكن أول المتصدرين.': 'No results yet — play and be first.',
    'حساب النقاط:': 'Scoring:',
    'تحدي موحّد للجميع يتجدد كل يوم منتصف الليل — أكمله مرة واحدة باليوم.': 'One challenge for everyone, renews daily at midnight — complete it once a day.',
    'العب أول جولة حتى يظهر تقدمك هنا.': 'Play your first round to see your progress here.',
    'جميع الحقوق محفوظة': 'All rights reserved',
    'قناة': 'Channel',
    'اليومي': 'Daily',
    'متاح': 'Available',
    '© 2026 جميع الحقوق محفوظة — Ayadiino': '© 2026 All rights reserved — Ayadiino',
    'قناة Ayadiino': 'Ayadiino channel',
    'الخصوصية والشروط': 'Privacy & Terms',
    'فاتتك': 'Missed',


    'شلون تلعب؟': 'How to play?',
    'خمّن إجابات القائمة العشرة: الأول +30، الثاني +20، والباقي +10. عندك 5 محاولات، والتلميح بـ -20 نقطة.': 'Guess the top-10 answers: 1st +30, 2nd +20, the rest +10. You have 5 attempts, and a hint costs -20 points.',
    'أنت ضيف أو إيميلك غير مؤكد — نقاطك ما تنحسب بلوحة المتصدرين.': 'You are a guest or your email is unverified — your points do not count on the leaderboard.',
    'الدخول كضيف: تلعب فردي والدقيقة الذهبية، بس تحدي اليوم ولوحة المتصدرين للإيميل المؤكد، وتسجيل الخروج ينهي حساب الضيف ونقاطه.': 'Guest: play solo and Golden Minute, but Daily Challenge and leaderboards need a verified email, and signing out ends the guest account and its points.',
    'استسلام وكشف الإجابات': 'Surrender & reveal answers',
    'استسلام': 'Surrender',
    'جارٍ التحقق من تسجيل الدخول…': 'Checking sign-in…',
    'إعادة المحاولة': 'Retry', 'إغلاق': 'Close',
    'إعادة إنهاء الجولة': 'Retry finishing round',
    'حرفين على الأقل، بدون مسافات': 'At least 2 characters, no spaces',
    'كلمة المرور': 'Password', 'الصوت': 'Sound', 'الموسيقى': 'Music',
    'تبديل الصوت': 'Toggle sound', 'تبديل الموسيقى': 'Toggle music',
    'تبديل الوضع الليلي والنهاري': 'Toggle dark/light mode', 'الوضع الليلي / النهاري': 'Dark / light mode',
    'المحاولات المتبقية (5)': 'Attempts left (5)',
    'اختر username خاص بيك': 'Pick your own username',
    'اكتب إجابتك': 'Type your answer',
    'البريد الإلكتروني': 'Email',
    'اسم المستخدم': 'Username',
    'قناة Ayadiino على يوتيوب': 'Ayadiino on YouTube',
    'مشاركة اللعبة / دعوة صديق': 'Share the game / invite a friend',
    'جارٍ تحميل تقدمك…': 'Loading your progress…',
    'تعذر تحميل تقدمك — تحقق من النت وافتح البروفايل مرة ثانية': 'Could not load your progress — check your connection and reopen your profile',
    'هذا الاسم غير مقبول — اختر اسم ثاني': 'That name is not allowed — choose another',
    'حسابك موقوف حالياً — ما تقدر تلعب': 'Your account is suspended — you cannot play',
    'جربت هاي الإجابة قبل — ما انخصمت محاولة': 'You already tried that answer — no attempt deducted',
    'خلصت التخطيات بهذه الجولة — كمّل هالسؤال': 'No skips left this round — finish this question',
    'تخطي السؤال': 'Skip question',
    'السؤال التالي!': 'Next question!',
    'نتيجتك محفوظة — نعيد تسجيلها باللوحة من يرجع النت': 'Your result is saved — we will record it when the connection returns',
    'انتهت صلاحية تأكيد النتيجة — نعيد تأكيدها من الخادم': 'Result confirmation expired — re-confirming with the server',
    'لوحة تحدي اليوم للمسجلين فقط.': 'The Daily Challenge leaderboard is for registered players only.',
    'أرسل نتيجتي للوحة تحدي اليوم': 'Submit my result to the Daily leaderboard',
    'جارٍ تحميل ترتيب تحدي اليوم...': 'Loading the Daily Challenge leaderboard...',
    'تحديث': 'Refresh',
    'الأفاتار — كل 10 إجابات صحيحة = نقطة': 'Avatar — every 10 correct answers = 1 point',
    'بعدين': 'Later',
    'فتحت أفاتار جديد!': 'New avatar unlocked!',
  };
  let lang = 'ar';
  try { lang = localStorage.getItem('sullam_lang') || 'ar'; } catch (e) {}
  const originals = new WeakMap();
  // Content containers (answers, question title, player names, guesses)
  // must never be phrase-regex translated.
  // Gate/header lang+mute labels are managed by syncGateControls /
  // apply() below, never phrase-translated (v114): the walker captured
  // their already-synced text as the "original" and restored it stale.
  const CONTENT_SEL = '#q-title, #wrong-list, #ladder, #feedback-note, #hint-box, .i18n-skip, .lb-name, '
    + '#gate-btn-lang, #gate-btn-mute, #btn-lang, '
    + 'script, style, textarea';
  function isContentNode(node) {
    const el = node && node.parentElement;
    return !!(el && el.closest && el.closest(CONTENT_SEL));
  }

  let applying = false;
  let mo = null;
  function apply() {
    if (applying) return;
    applying = true;
    // Disconnect the observer while we mutate, so our own writes cannot
    // retrigger apply() in a 300ms loop.
    if (mo) mo.disconnect();
    try { applyInner(); } finally {
      applying = false;
      if (mo && document.body) mo.observe(document.body, { childList: true, subtree: true });
    }
  }
  let lastAppliedLang = '';
  function applyInner() {
    // v139 rerender hook: on an actual language change, dynamic
    // labels repaint in the new language (daily card, hint label,
    // retention bar, leaderboard) instead of staying stale.
    if (lastAppliedLang && lastAppliedLang !== lang
        && window.SullamGame && window.SullamGame.rerenderDynamic) {
      try { window.SullamGame.rerenderDynamic(); } catch (e) {}
    }
    lastAppliedLang = lang;
    // Category counts are per-language; re-render BEFORE the walker
    // (v120): v119 re-rendered at the end of applyInner, after the
    // sweep, while the MutationObserver was disconnected — the fresh
    // Arabic cards were never observed and stayed Arabic in EN mode
    // until some unrelated mutation triggered another apply().
    if (window.SullamGame && window.SullamGame.rerenderCategoryGridIfLangChanged) window.SullamGame.rerenderCategoryGridIfLangChanged();
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => {
      if (isContentNode(node)) return;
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
        [/التلميح: يكشف حرفاً ومعلومة إن وجدت مقابل -20 نقطة، بحد أقصى 3 بالجولة وواحد بالأونلاين\./g, 'Hint: reveals a letter and info if available for -20 points, max 3 per round.'],
        [/الدقيقة الذهبية: أسئلة متتالية خلال 60 ثانية، الخطأ ما يخصم وقت، والصعوبة تزيد كل 10 إجابات صحيحة\./g, 'Golden Minute: back-to-back questions in 60 seconds; wrong answers cost no time, and difficulty rises every 10 correct answers.'],
        [/تحدي اليوم: للمسجلين بالإيميل فقط، نفس السؤال لكل اللاعبين بنفس اللغة، ويتجدد كل يوم منتصف الليل بتوقيت بغداد\./g, 'Daily Challenge: verified-email players only, same question for everyone in the same language, renews daily at midnight Baghdad time.'],
        [/المركز الأول:/g, '1st place:'], [/الثاني:/g, '2nd:'], [/المراكز 3–10:/g, 'Places 3-10:'], [/التلميح:/g, 'Hint:'],
        [/مسجل دخول: ضيف/g, 'Signed in: Guest'],
        [/مسجل دخول: لاعب/g, 'Signed in: Player'],
        [/مسجل دخول:/g, 'Signed in:'],
        [/بدأت تحدي هاي الفترة قبل — المحاولة تنحسب من تبدي، انتظر الفترة الجاية/g, 'You already started this period\'s Daily Challenge — the attempt counts from when you start, wait for the next period'],
        [/جميع الحقوق محفوظة/g, 'All rights reserved'],
        [/قناة Ayadiino/g, 'Ayadiino channel'],
        [/الجولات:/g, 'Rounds:'], [/مجموع النقاط:/g, 'Total points:'],
        [/إجابات صحيحة:/g, 'Correct answers:'], [/أفضل دقيقة ذهبية:/g, 'Best Golden Minute:'],
        [/العب أول جولة حتى يظهر تقدمك هنا\./g, 'Play your first round to see your progress here.'],
        [/القوانين/g, 'Rules'],
        [/لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم/g, 'Sign in with email to play the Daily Challenge'],
        [/أكملت تحدي اليوم/g, 'Daily Challenge completed'],
        [/نتيجتك:/g, 'Your score:'],
        [/مشاركة نتيجة تحدي اليوم/g, 'Share Daily Challenge result'],
        [/اخترت الأفاتار — اضغط حفظ التعديلات/g, 'Avatar picked — press Save changes'],
        [/اخترت (.+) — اضغط حفظ التعديلات/g, 'You picked $1 — press Save changes'],
        [/ينفتح بعد ([\d.]+) نقطة — عندك ([\d.]+) نقطة/g, 'Unlocks at $1 points — you have $2 points'],
        [/نقاطك: ([\d.]+) نقطة \((\d+) إجابة صحيحة\) — الأفاتار الجاي ينفتح بـ ([\d.]+) نقطة/g, 'Your points: $1 points ($2 correct answers) — next avatar unlocks at $3 points'],
        [/نقاطك: ([\d.]+) نقطة \((\d+) إجابة صحيحة\) — فتحت كل الأفاتارات/g, 'Your points: $1 points ($2 correct answers) — all avatars unlocked'],
        [/الأفاتار — كل 10 إجابات صحيحة = نقطة/g, 'Avatar — every 10 correct answers = 1 point'],
        [/فتحت أفاتار جديد!/g, 'New avatar unlocked!'],
        [/استخدمه هسه/g, 'Use it now'],
        [/صار هذا أفاتارك/g, 'This is now your avatar'],
        [/تعذر حفظ الأفاتار/g, 'Could not save the avatar'],
        [/بانتظار اللاعبين… شارك الكود ويا أصدقائك/g, 'Waiting for players… share the code with your friends'],
        [/أنت غير مسجل دخول\./g, 'You are not signed in.'],
        [/تم تسجيل نتيجتك في لوحة متصدري اليوم! 🏆/g, "Your score was saved to today's leaderboard! 🏆"],
        [/لا توجد أسئلة متاحة حالياً/g, 'No questions available right now'],
        [/متاح · يتجدد منتصف الليل بتوقيت بغداد \(بعد (\d+)س (\d+)د\)/g, 'Available · renews at midnight Baghdad (in $1h $2m)'],
        [/أكملته · سؤال جديد منتصف الليل بتوقيت بغداد \(بعد (\d+)س (\d+)د\)/g, 'Done · new question at midnight Baghdad (in $1h $2m)'],
        [/تعذر تحميل الترتيب — تحقق من النت\./g, 'Could not load the leaderboard — check your connection.'],
        [/تعذر تحميل الترتيب حالياً — تأكد من الاتصال بالإنترنت\./g, 'Could not load the leaderboard — check your connection.'],
        [/متاح · يتجدد بعد (\d+)س (\d+)د/g, 'Available · renews in $1h $2m'],
        [/متاح · يتجدد بعد (\d+)د/g, 'Available · renews in $1m'],
        [/يتجدد بعد (\d+)س (\d+)د/g, 'Renews in $1h $2m'],
        [/يتجدد بعد (\d+)د/g, 'Renews in $1m'],
        [/ما متوفرة أسئلة بهذا القسم بهذه اللغة بعد/g, 'No questions in this category in this language yet'],
        [/تحتاج 20 نقطة حتى تستخدم التلميح/g, 'You need 20 points to use a hint'],
        [/صح! الدرجة #(\d+):/g, 'Correct! Rank #$1:'],
        [/هذه الإجابة مكتشفة مسبقاً!/g, 'That answer is already found!'],
        [/إجابة خاطئة — «(.+?)» ليست ضمن العشرة الكبار \(باقي (\d+) محاولات\)/g, 'Wrong answer — "$1" is not in the top 10 ($2 attempts left)'],
        [/سرعة \+(\d+)/g, 'speed +$1'],
        [/تلميح لدرجة #(\d+): يبدأ بحرف «(.+?)»/g, 'Hint for rank #$1: starts with "$2"'],
        [/\(-20 نقطة\)/g, '(-20 points)'],
        [/فاتتك/g, 'Missed'],
        [/إجابة صحيحة/g, 'Correct answer'],
        [/صح ✓/g, 'Correct ✓'],
        [/كومبو/g, 'Combo'],
        [/السؤال التالي! أكملت (\d+) — المستوى (\d+)/g, 'Next question! Completed $1 — level $2'],
        [/تعذر تحميل الأسئلة حالياً — تأكد من الاتصال بالإنترنت/g, 'Could not load questions — check your internet connection'],
        [/الأسئلة قيد التحميل، حاول بعد ثانية\.\.\./g, 'Questions are loading, try again in a second...'],
        [/لا توجد أسئلة في هذا القسم حالياً/g, 'No questions in this category right now'],
        [/أكملت أسئلة هذا القسم — نبدأ من جديد!/g, 'You finished this category — starting again!'],
        [/لا يوجد سؤال لتحدي اليوم حالياً/g, 'No Daily Challenge question right now'],
        [/اكتب إيميلك أول وبعدين اضغط نسيت الرمز/g, 'Type your email first, then press Forgot password'],
        [/انرسل رابط تغيير الرمز لإيميلك/g, 'Password reset link sent to your email'],
        [/انشئ حسابك وانرسل رابط التأكيد لإيميلك — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك/g, 'Account created and a verification link was sent to your email — verify your email from that message to play the Daily Challenge, and check Spam if it does not arrive'],
        [/انشئ حسابك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك/g, 'Account created — verify your email to play the Daily Challenge. You can resend the verification link from your profile'],
        [/إيميلك بعد ما تأكد — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم\. شيّك السبام إذا ما وصلك الرابط\./g, 'Your email is not verified yet — verify it from the message you received to play the Daily Challenge. Check Spam if the link did not arrive.'],
        [/أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم/g, 'Verify your email from the message you received to play the Daily Challenge'],
        [/إعادة إرسال رابط التأكيد/g, 'Resend verification link'],
        [/انرسل رابط التأكيد لإيميلك — شيّك السبام إذا ما وصلك/g, 'Verification link sent to your email — check Spam if it does not arrive'],
        [/سجل اسمك أول/g, 'Enter your name first'],
        [/أهلاً (.+)/g, 'Welcome $1'],
        [/اكتب الإيميل وكلمة المرور/g, 'Enter your email and password'],
        [/جارٍ بدء الجولة\.\.\./g, 'Starting the round...'],
        [/(\d+) سؤال/g, '$1 questions'],
        [/اقترح سؤال:/g, 'Suggest a question:'],
        [/بالأونلاين تلميح واحد بس بالجولة/g, 'Only one hint per online round'],
        [/كشف الإجابات بس من الكل تخلص حيواتهم/g, 'Answers reveal only when everyone is out of lives'],
        [/هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة/g, 'That word is not recognised — no attempt deducted'],
        [/تعذر الانضمام: /g, 'Could not join: '],
        [/تعذر بدء الجولة: /g, 'Could not start round: '],
        [/خطأ غير معروف/g, 'unknown error'],
        [/بانتظار لاعبين بعد/g, 'waiting for more players'],
        [/ما لقيت القسم أو السؤال ببالك؟/g, "Can't find the category or question you have in mind?"],
        [/مبتدئ السلم/g, 'Ladder Beginner'], [/متسلق/g, 'Climber'], [/صائد العشرة/g, 'Top-10 Hunter'], [/أسطورة السلم/g, 'Ladder Legend'],
        [/(\d+) جولة · (\d+) نقطة/g, '$1 rounds · $2 points'],
        [/الأيام السابقة:/g, 'Previous days:'],
        [/العب أول جولة حتى يظهر تقدمك هنا\./g, 'Play your first round to see progress here.'],
        [/لا نتائج بعد — العب وكن أول المتصدرين\./g, 'No results yet — play and be first on the leaderboard.'],
        [/الطفل/g, 'Baby'], [/التلميذ/g, 'Student'], [/الفكرة/g, 'Idea'], [/المستكشف/g, 'Explorer'],
        [/البطل/g, 'Champion'], [/الفارس/g, 'Knight'], [/الساحر/g, 'Wizard'], [/الملك الذهبي/g, 'Golden King'],

        [/بدأت الجولة!/g, 'Round started!'],
        [/تحتاج لاعب ثاني على الأقل حتى تبدي الجولة/g, 'You need at least one more player to start'],
        [/شارك الكود، وبس يدخلون أصدقائك اضغط ابدأ/g, 'Share the code, and press Start when your friends join'],
        [/هذا الحساب محظور من اللعب/g, 'This account is banned from playing'],
        [/اكتب اسم صحيح/g, 'Enter a valid name'],
        [/حساب الضيف ما عنده رمز — سجل بالإيميل/g, 'Guest accounts have no password — sign in with email'],
        [/من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»/g, 'From the browser menu choose Install app or Add to Home Screen'],
        [/جارٍ تحميل الترتيب\.\.\./g, 'Loading leaderboard...'],
        [/جارٍ تحميل ترتيب اليوم\.\.\./g, "Loading today's leaderboard..."],
        [/جارٍ الإرسال\.\.\./g, 'Sending...'],
        [/رابط الموقع غير مضاف لنطاقات تسجيل الدخول المسموحة في Firebase — لازم ينضاف من لوحة Firebase/g, 'This site is not in the allowed sign-in domains in Firebase — it must be added from the Firebase console'],
        [/صار خطأ داخلي بتسجيل الدخول — حاول مرة ثانية \(auth\/internal-error\)/g, 'Internal sign-in error — try again (auth/internal-error)'],
        [/المتصفح يمنع نافذة الدخول — جرب مرة ثانية أو الدخول كضيف/g, 'The browser blocked the sign-in window — try again or play as guest'],
        [/انغلقت نافذة الدخول قبل ما تكمل/g, 'The sign-in window closed before finishing'],
        [/انحظر نافذة الدخول — جرب الدخول كضيف أو بالإيميل/g, 'The sign-in window was blocked — try guest or email sign-in'],
        [/هذا الإيميل غير مسجل — اضغط حساب جديد بالإيميل/g, 'This email is not registered — press Create email account'],
        [/محاولات كثيرة — انتظر دقائق وحاول مجدداً/g, 'Too many attempts — wait a few minutes and try again'],
        [/طال الاتصال — تحقق من النت وحاول مرة ثانية/g, 'Connection timed out — check your internet and try again'],
        [/انرفض تسجيل الاسم — جرّب username ثاني/g, 'That username was rejected — try another username'],
        [/تعذر الاتصال — تحقق من النت وحاول مجدداً/g, 'Could not connect — check your internet and try again'],
        [/هذا الإيميل مسجل بطريقة دخول ثانية — جرب الدخول بالإيميل/g, 'This email uses another sign-in method — try email sign-in'],
        [/طريقة الدخول هذه غير مفعلة حالياً/g, 'This sign-in method is not enabled right now'],
        [/الإيميل أو كلمة المرور غير صحيحة/g, 'Email or password is incorrect'],
        [/هذا الإيميل مسجل — اضغط دخول بالإيميل/g, 'This email is already registered — press Sign in with email'],
        [/كلمة المرور ضعيفة — لازم حرف كبير وصغير ورقم/g, 'Weak password — needs an uppercase letter, a lowercase letter and a number'],
        [/اكتب إيميل صحيح/g, 'Enter a valid email'],
        [/مشكلة بمفتاح الدخول على هذا الرابط — جرب الدخول كضيف/g, 'Sign-in key problem on this link — try playing as guest'],
        [/تعذر تسجيل الدخول \((.+?)\) — حاول مرة ثانية/g, 'Could not sign in ($1) — try again'],
        [/تعذر تسجيل الدخول، حاول مرة ثانية/g, 'Could not sign in, try again'],
        [/سجل دخولك أول حتى ترسل اقتراح\./g, 'Sign in first to send a suggestion.'],
        [/الجولة دا تبدي — انتظر لحظة واضغط ابدأ مرة ثانية/g, 'The round is starting — wait a moment and press Start again'],
        [/تثبيت اللعبة كتطبيق/g, 'Install the game as an app'],
        [/تثبيت اللعبة \(من قائمة المتصفح\)/g, 'Install the game (from browser menu)'],
        [/مشاركة اللعبة/g, 'Share the game'],
        [/اقترح سؤالاً لـ «سُلَّم»/g, 'Suggest a question for Sullam'],
        [/شاركنا فكرتك أو قائمتك العشرية — نراجع كل الاقتراحات ونضيف الأفضل للعبة\./g, 'Share your idea or top-10 list — we review every suggestion and add the best.'],
        [/اسمك أو حسابك \(اختياري\)/g, 'Your name or account (optional)'],
        [/عنوان السؤال \*/g, 'Question title *'],
        [/شلون تحب تكتب الإجابات؟/g, 'How do you want to write the answers?'],
        [/إرسال سريع \(الأسهل\)/g, 'Quick send (easiest)'],
        [/قائمة الـ 10 كاملة/g, 'Full top-10 list'],
        [/ملاحظة أو مصدر الترتيب \(اختياري\)/g, 'Note or ranking source (optional)'],
        [/وصل اقتراحك، عاشت إيدك!/g, 'Suggestion received, thank you!'],
        [/رجوع للعبة/g, 'Back to the game'],
        [/إرسال الاقتراح/g, 'Send suggestion'],
        [/أعلى: (\d+)/g, 'Best: $1'],
        [/أكملت (\d+) سؤال وجمعت (\d+) إجابة صحيحة • رقم قياسي جديد! (\d+) نقطة/g, 'Completed $1 questions with $2 correct answers • New record! $3 points'],
        [/أكملت (\d+) سؤال وجمعت (\d+) إجابة صحيحة • أعلى رقم لك: (\d+) نقطة/g, 'Completed $1 questions with $2 correct answers • Your best: $3 points'],
        [/مكافأة السرعة: \+(\d+) نقطة \((\d+) ث متبقية\)/g, 'Speed bonus: +$1 points ($2s left)'],
        [/انتهت الـ 60 ثانية/g, 'The 60 seconds are up'],
        [/رقم قياسي جديد! (\d+) نقطة/g, 'New record! $1 points'],
        [/أعلى رقم لك: (\d+) نقطة/g, 'Your best: $1 points'],
        [/جاري إرسال الرابط…/g, 'Sending the link…'],
        [/جولة سرعة جديدة/g, 'New speed round'],
        [/انتهت الدقيقة الذهبية/g, 'Golden Minute finished'],
        [/سرعة رهيبة!/g, 'Amazing speed!'],
        [/محاولة حلوة/g, 'Nice try'],
        [/تغيير القسم/g, 'Change category'],
        [/صعدت السُلَّم كاملاً!/g, 'You climbed the whole ladder!'],
        [/انتهت الجولة/g, 'Round finished'],
        [/راحت الثواني!/g, 'Time ran out!'],
        [/عاشت إيدك يا بطل!/g, 'Well done, champion!'],
        [/تلميح لدرجة #(\d+): يبدأ بحرف «(.+?)»/g, 'Hint for rank #$1: starts with "$2"'],
        [/\(أنت\)/g, '(you)'],
        [/اكتب كل إجابة بسطر \(أو افصلها بفاصلة\) — بحد أقصى 10\./g, 'Write each answer on a line (or separate with commas) — maximum 10.'],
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
        [/تعذر إرسال التخمين — تأكد من الإنترنت/g, 'Could not send guess — check your internet'],
        [/تعذر التلميح — تأكد من الإنترنت/g, 'Could not get hint — check your internet'],
        [/تعذر إنهاء الجولة — تأكد من الإنترنت وحاول مرة ثانية/g, 'Could not finish round — check internet and retry'],
        [/الإيميل أو كلمة المرور غير صحيحة/g, 'Email or password is incorrect'],
        [/هذا الـ username مأخوذ — اختر واحد ثاني/g, 'That username is taken — choose another'],
        [/اكتب username صحيح \(حرفين على الأقل\)/g, 'Enter a valid username (at least 2 characters)'],
        [/جارٍ التحقق من تسجيل الدخول…/g, 'Checking sign-in…'],
        [/تعذر الاتصال بخدمة تسجيل الدخول\./g, 'Could not reach the sign-in service.'],
        [/إعادة المحاولة/g, 'Retry'], [/إغلاق/g, 'Close'],
        [/الكشف بعد ما يخلص الكل أو يخلص الوقت/g, 'Reveal unlocks when everyone finishes or time ends'],
        [/على كيفك — انتظر لحظة/g, 'Slow down — wait a moment'],
        [/خلصت التلميحات بهذه الجولة/g, 'No hints left this round'],
        [/هذا الحساب محظور من اللعب/g, 'This account is banned'],
        [/تعذر حفظ النتيجة — تأكد من الإنترنت/g, 'Could not save result — check internet'],
        [/سجل دخولك حتى تنحفظ نتيجتك/g, 'Sign in so your result is saved'], 
        [/أعد إنهاء الجولة أو اضغط «تجاهل النتيجة» أولاً/g, 'Retry finishing the round or press Discard result first'],
        [/أنت مسجل دخول أصلاً/g, 'You are already signed in'],
        [/اكتب username صحيح — حرفين على الأقل، بدون مسافات/g, 'Enter a valid username — at least 2 characters, no spaces'],
        [/الأسئلة قيد التحميل\.\.\./g, 'Questions are loading...'],
        [/الأسئلة ما تحملت بعد — تأكد من الإنترنت واضغط ابدأ مرة ثانية/g, 'Questions have not loaded yet — check your internet and press Start again'],
        [/الاتصال بطيء — جارٍ التحقق من تسجيل الدخول، انتظر لحظة/g, 'Slow connection — checking sign-in, wait a moment'],
        [/الاتصال بطيء — إعادة تحميل الصفحة/g, 'Slow connection — reload the page'],
        [/الاسم قصير أو غير صالح — اختر اسم ثاني/g, 'That name is too short or invalid — choose another'],
        [/انتظر لحظة — جارٍ إرسال إجابتك/g, 'Wait a moment — sending your answer'],
        [/انتهت الجولة بدون كشف الإجابات — نقاط اللي لقيتها بس تنحسب/g, 'Round ended without revealing answers — only found points count'],
        [/انكشفت الإجابات/g, 'Answers revealed'],
        [/بدأت تحدي اليوم قبل — المحاولة تنحسب من تبدي، انتظر باجر/g, 'You already started today\'s challenge — the attempt counts from starting, wait until tomorrow'],
        [/تعذر إرسال الإيموجي:/g, 'Could not send emoji:'],
        [/تعذر بدء الجولة — تأكد من الإنترنت وحاول مرة ثانية/g, 'Could not start the round — check your internet and try again'],
        [/تعذر تأكيد حفظ النتيجة — نعيد المحاولة من تسجل دخولك/g, 'Could not confirm saving your result — we will retry when you sign in'],
        [/تعذر تحميل الأسئلة — تأكد من الإنترنت وحاول مرة ثانية/g, 'Could not load questions — check your internet and try again'],
        [/تعذر جلب السؤال التالي — نعيد المحاولة\.\.\./g, 'Could not fetch the next question — retrying...'],
        [/تعذر حفظ النتيجة — اضغط «إعادة حفظ النتيجة» حتى نعيد المحاولة، نتيجتك ما انحسبت بعد/g, 'Could not save your result — press Save result again to retry, it is not counted yet'],
        [/تعذر حفظ نتيجة الدقيقة الذهبية — نعيد المحاولة\.\.\./g, 'Could not save the Golden Minute result — retrying...'],
        [/تم تسجيل نتيجتك في لوحة تحدي اليوم! 🏆/g, 'Your result is on the Daily Challenge leaderboard! 🏆'],
        [/جاري تجهيز تسجيل الدخول… حاول بعد ثواني/g, 'Preparing sign-in… try in a few seconds'],
        [/جاري تسجيل الدخول… انتظر لحظة/g, 'Signing in… wait a moment'],
        [/جاري الدخول… \(١\/٣\)/g, 'Signing in… (1/3)'],
        [/جاري حجز الاسم… \(٢\/٣\)/g, 'Reserving your username… (2/3)'],
        [/جاري تجهيز حسابك… \(٣\/٣\)/g, 'Setting up your account… (3/3)'],
        [/جاري الدخول…/g, 'Signing in…'],
        [/جارٍ الانضمام… انتظر لحظة/g, 'Joining… wait a moment'],
        [/جارٍ بدء الجولة… انتظر لحظة/g, 'Starting the round… wait a moment'],
        [/جارٍ بدء الجولة\.\.\./g, 'Starting the round...'],
        [/جارٍ فتح تحدي اليوم… انتظر لحظة/g, 'Opening the Daily Challenge… wait a moment'],
        [/حسابك موقوف حالياً — ما تقدر تبدي جولة/g, 'Your account is suspended — you cannot start a round'],
        [/محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية/g, 'Too many attempts too fast — wait a minute and try again'],
        [/هذا الأفاتار بعد ما انفتح — العب أكثر حتى تفتحه/g, 'This avatar is not unlocked yet — play more to unlock it'],
        [/هذا الأفاتار بعد ما انفتح/g, 'This avatar is not unlocked yet'],
        [/هذا الاسم محجوز — اختر اسم ثاني/g, 'That name is reserved — choose another'],
        [/تعذر كشف الإجابات \((.+?)\) — حاول مرة ثانية/g, 'Could not reveal answers ($1) — try again'],
        [/تعذر إنهاء الجولة \((.+?)\) — اضغط «إعادة إنهاء الجولة» أو «تجاهل النتيجة»/g, 'Could not finish the round ($1) — press Retry finish or Discard result'],
        [/ينفتح بعد (\d+) نقطة — عندك ([\d.]+) نقطة/g, 'Unlocks at $1 points — you have $2 points'],
        [/أكملت تحدي اليوم — محاولتك انحسبت، يتجدد منتصف الليل/g, 'Daily Challenge done — your attempt counted, renews at midnight'],
        [/أكملت تحدي اليوم — يتجدد منتصف الليل/g, 'Daily Challenge done — renews at midnight'],
        [/لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم/g, 'Sign in with email to play the Daily Challenge'],
        [/جربت هاي الإجابة قبل — ما انخصمت محاولة/g, 'You already tried that answer — no attempt deducted'],
        [/خلصت التخطيات بهذه الجولة — كمّل هالسؤال/g, 'No skips left this round — finish this question'],
        [/هذا الاسم غير مقبول — اختر اسم ثاني/g, 'That name is not allowed — choose another'],
        [/حسابك موقوف حالياً — ما تقدر تلعب/g, 'Your account is suspended — you cannot play'],
        [/جارٍ تحميل تقدمك…/g, 'Loading your progress…'],
        [/قناة Ayadiino على يوتيوب/g, 'Ayadiino on YouTube'],
        [/مشاركة اللعبة \/ دعوة صديق/g, 'Share the game / invite a friend'],

      ];
      let node;
      while ((node = walker.nextNode())) {
        if (isContentNode(node)) continue;
        let v = node.nodeValue;
        for (const [re, rep] of phrases) v = v.replace(re, rep);
        if (v !== node.nodeValue) node.nodeValue = v;
      }
    }
    const rulesList = document.querySelector('#modal-rules ul');
    if (rulesList) {
      if (!rulesList.dataset.arHtml) rulesList.dataset.arHtml = rulesList.innerHTML;
      // Complete EN rules matching the Arabic list.
      rulesList.innerHTML = lang === 'en'
        ? '<li><strong>Points:</strong> 1st (+30), 2nd (+20), places 3-10 (+10).</li>'
          + '<li><strong>Gibberish / random word:</strong> a yellow warning appears and <strong>no attempt is lost</strong>.</li>'
          + '<li><strong>Real word outside the 10:</strong> one of your 5 attempts is lost.</li>'
          + '<li><strong>Hint:</strong> reveals a letter and info if available for <strong>-20 points</strong>, max 3 per round.</li>'
          + '<li><strong>Golden Minute:</strong> back-to-back questions in 60 seconds; wrong answers cost no time, and difficulty rises every 10 correct answers.</li>'
          + '<li><strong>Daily Challenge:</strong> verified-email players only, same question for everyone in the same language, renews daily at midnight Baghdad time.</li>'
        : rulesList.dataset.arHtml;
    }
    document.querySelectorAll('input[placeholder], textarea[placeholder]').forEach((input) => {
      if (!input.dataset.arPlaceholder) input.dataset.arPlaceholder = input.placeholder;
      const ar = input.dataset.arPlaceholder;
      const map = { 'اكتب إجابتك هنا...': 'Type your answer...', 'اسمك...': 'Your name...', 'كلمة المرور': 'Password', 'سجل اسمك...': 'Enter your name...', 'اكتب اسمك للترتيب...': 'Your name for the leaderboard...', 'مثال: @username أو محمد': 'Example: @username or Mohammed', 'مثال: أكثر 10 أكلات شعبية عراقية': 'Example: Top 10 Iraqi dishes', 'مثال: حسب تصنيف الفيفا، أو ملاحظة لتلميح معيّن': 'Example: According to FIFA, or a hint note' };
      input.placeholder = lang === 'en'
        ? (map[ar] || EN[ar] || ar.replace(/^الإجابة #(\d+)$/, 'Answer #$1').replace('تگدر تكتب الإجابات هنا (كل إجابة بسطر) أو تتركه فارغ وتكتفي بفكرة السؤال...', 'Write the answers here (one per line) or leave empty with just the question idea...'))
        : ar;
    });
    document.querySelectorAll('[aria-label],[title]').forEach((el) => {
      ['aria-label','title'].forEach((attr) => {
        const cur = el.getAttribute(attr); if (!cur) return;
        const key = 'ar' + attr.replace('-','');
        if (!el.dataset[key]) el.dataset[key] = cur;
        el.setAttribute(attr, lang === 'en' ? (EN[el.dataset[key]] || el.dataset[key]) : el.dataset[key]);
      });
    });
    document.title = lang === 'en' ? 'Sullam — Top 10 Challenge' : 'سُلَّم — تحدي العشرة الكبار';
    const btn = document.getElementById('btn-lang');
    if (btn) btn.textContent = lang === 'en' ? 'عربي' : 'EN';
    // Gate labels follow every language change, incl. header toggle
    const gateBtn = document.getElementById('gate-btn-lang');
    if (gateBtn) gateBtn.textContent = lang === 'en' ? 'عربي' : 'EN';
    if (window.SullamGame && window.SullamGame.syncGateControls) window.SullamGame.syncGateControls();
  }

  function init() {
    const header = document.querySelector('header .flex.items-center.gap-1\\.5.shrink-0');
    if (header && !document.getElementById('btn-lang')) {
      const btn = document.createElement('button');
      btn.id = 'btn-lang';
      btn.className = 'sketch-btn btn-paper h-9 px-2 text-xs font-bold';
      btn.textContent = lang === 'en' ? 'عربي' : 'EN';
      btn.addEventListener('click', () => {
        lang = lang === 'en' ? 'ar' : 'en';
        try { localStorage.setItem('sullam_lang', lang); } catch (e) {}
        apply();
      });
      header.prepend(btn);
    }
    apply();
    // Re-apply when dynamic UI (login card, profile) appears.
    // Throttled (v113): full-DOM sweep at most once/sec, and only when
    // added nodes actually contain Arabic — timer/ladder churn during
    // timed play no longer re-translates the whole page ~3x/sec.
    let pending = null, lastApplyAt = 0;
    const AR_RE = /[\u0600-\u06FF]/;
    mo = new MutationObserver((records) => {
      if (lang !== 'en' || applying || pending) return;
      const relevant = records.some((r) => Array.from(r.addedNodes).some((n) => AR_RE.test(n.textContent || '')));
      if (!relevant) return;
      const wait = Math.max(300, 1000 - (Date.now() - lastApplyAt));
      pending = setTimeout(() => { pending = null; lastApplyAt = Date.now(); apply(); }, wait);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  window.SullamI18n = {
    getLang: () => lang,
    setLang(next) {
      if (next !== 'ar' && next !== 'en') return;
      if (lang === next) return;
      lang = next;
      try { localStorage.setItem('sullam_lang', lang); } catch (e) {}
      apply();
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
