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
    'نسيت كلمة المرور؟': 'Forgot password?',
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
    'لعبة القوائم العربية': 'The Top 10 list game',
    'خمّن أفضل 10 إجابات، اصعد السُلَّم درجة بدرجة، ونافس على لوحة المتصدرين.': 'Guess the top 10 answers, climb the ladder, and compete on the leaderboard.',
    'اختر قسمك المفضل من 11 قسماً وابدأ تحدي العشرة الكبار.': 'Pick your favourite of 11 categories and start the Top 10 Challenge.',
    'اختر القسم': 'Choose category',
    'ادخل التحدي': 'Enter challenge',
    'ابدأ السباق': 'Start race',
    'حل سؤال ورا سؤال خلال 60 ثانية! كل ما تحل أكثر، تصعب الأسئلة أكثر.': 'Solve question after question in 60 seconds. The more you solve, the harder it gets.',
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
    'اضغط على أي قسم لبدء تحدي العشرة الكبار من أسئلته:': 'Tap a category to start its Top 10 Challenge:',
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
    '🏆 متصدرو تحدي اليوم': '🏆 Daily Challenge leaders',
    // Daily leaderboard modal title (index.html): the 🏆 is a separate
    // aria-hidden span, so the text node is exactly this string.
    'متصدرو تحدي اليوم': 'Daily Challenge leaders',
    'عاشت إيدك!': 'Well done!',
    'مراجعة السُلَّم': 'Review the ladder',
    'المكتشف': 'Found',
    'النقاط': 'Score',
    'تجاهل النتيجة': 'Discard result',
    'عرض الترتيب': 'View leaderboard',
    'إعادة حفظ النتيجة': 'Save result again',
    'أنهيت الدقيقة الذهبية!': 'Golden Minute complete!',
    'انتهى الوقت (60 ثانية)': 'Time up (60 seconds)',
    'انتهت جولة السرعة': 'Golden Minute finished',
    'عندك فكرة سؤال أو قائمة عشرية؟': 'Have a question idea or a top-10 list?',
    'عندك فكرة سؤال أو قائمة أفضل 10؟': 'Have a question idea or a top-10 list?',
    // Current home suggest-CTA heading (app.js injectSuggestionsUI).
    'عندك فكرة سؤال أو قائمة من 10 إجابات؟': 'Have a question idea or a top-10 list?',
    'اقترحها علينا وراح نراجعها ونضيفها للعبة.': 'Suggest it — we will review it and add it if it fits the game.',
    'اقترحها علينا وراح نراجعها، وإذا ناسبت اللعبة نضيفها.': 'Suggest it — we will review it and add it if it fits the game.',
    'اقترح سؤالاً': 'Suggest a question',
    // Suggest modal subtitle (current wording) + built-once L()
    // paragraphs (app.js SUGGEST_STATIC_TEXT): exact pairs so the
    // toggle repaints them both ways even while the modal is open;
    // app.js also repaints them on every open.
    'شاركنا فكرتك أو قائمتك من 10 إجابات — نراجع كل الاقتراحات ونضيف الأفضل للعبة.': 'Share your idea or top-10 list — we review every suggestion and add the best.',
    'اختياري ويشوفه صاحب اللعبة — لا تكتب إيميلك أو رقمك أو كلمة سرك أو أي بيانات شخصية.': 'Optional, and the game owner will see it — do not write your email, phone number, password or any personal data.',
    'إجاباتك مرتّبة من المركز الأول للأخير — رقم 1 هو الأعلى، كل إجابة بسطر': 'Your answers ranked from first to last — #1 is the top answer, one per line',
    'رتّبها من المركز الأول إلى العاشر — رقم 1 هو الأعلى. اكتب على الأقل 3 إجابات (والأفضل كل العشرة حتى ننشره بسرعة)، واملأ من المركز الأول بدون فراغات:': 'Rank them from #1 (top) to #10. Write at least 3 answers (all ten is best), filling from rank 1 with no gaps:',
    'يشوفها صاحب اللعبة — لا تكتب إيميل أو رقم تلفون أو كلمة سر أو بيانات شخصية.': 'The game owner will see it — do not write an email, phone number, password or personal data.',
    'الاقتراح يرتبط بحسابك، وتگدر اللعبة تستخدمه أو تعدّله بدون مقابل، والاسم الاختياري ينحفظ على هذا الجهاز. التفاصيل بصفحة الخصوصية.': 'Your suggestion is linked to your account, may be used or edited in the game without payment, and the optional name is remembered on this device. See the privacy page for details.',
    // Suggest dynamic text while the modal is open (app.js
    // updateQuickPreview / submitSuggestion / openSuggestModal):
    // exact pairs for the current L() wordings so the toggle works
    // both directions (AR_BY_EN reverses them); the dynamic
    // wait-seconds/daily-limit errors are stored {ar,en} pairs in
    // app.js and repainted by rerenderDynamic instead. Keep in sync
    // with app.js — several phrase-regex variants below use older
    // wording and must not win over these exact entries.
    'اكتب كل إجابة بسطر (أو افصلها بفاصلة) — بحد أقصى 10.': 'Write each answer on its own line (or separate with commas) — up to 10.',
    'جارٍ تحميل الأقسام…': 'Loading categories…',
    'تعذر تحميل الأقسام — حاول مرة ثانية': 'Categories failed to load — retry',
    'تعذر تحميل الأقسام — اضغط الزر حتى تعيد المحاولة.': 'Could not load categories — press the button to retry.',
    'إرسال الاقتراحات غير متاح حالياً — حاول لاحقاً.': 'Sending suggestions is unavailable right now — try again later.',
    'الأقسام بعدها تتحمل — انتظر لحظة وحاول مرة ثانية.': 'Categories are still loading — wait a moment and try again.',
    'انحملت الأقسام — اضغط إرسال مرة ثانية.': 'Categories loaded — press submit again.',
    'اختر قسماً متوفراً من القائمة.': 'Choose an available category from the list.',
    'اكتب عنوان سؤال واضح (5 أحرف على الأقل وبيه حروف أو أرقام).': 'Write a clear question title (at least 5 characters, with letters or numbers).',
    'في وضع «قائمة الـ 10»، اكتب 3 إجابات على الأقل أو حوّل لوضع «إرسال سريع».': 'In Full top-10 list mode, write at least 3 answers or switch to Quick send.',
    'سجل دخولك أول حتى ترسل اقتراح.': 'Sign in first to send a suggestion.',
    'تغير تسجيل دخولك أثناء الإرسال — راجع الاقتراح وحاول مرة ثانية.': 'Your sign-in changed while sending — review the suggestion and try again.',
    'تعذر تأكيد تسجيل دخولك حالياً — تأكد من الاتصال وحاول مرة ثانية.': 'Could not confirm your sign-in right now — check your connection and try again.',
    'انتظر دقيقة قبل إرسال اقتراح جديد.': 'Wait a minute before sending a new suggestion.',
    'انتهت جلسة تسجيل دخولك — سجل دخولك مرة ثانية وحاول.': 'Your sign-in session expired — sign in again and retry.',
    'الاقتراح بيه محتوى غير مدعوم — راجع العنوان والإجابات وحاول مرة ثانية.': 'The suggestion contains unsupported content — review the title and answers and try again.',
    'تعذر الإرسال حالياً — يمكن حسابك موقوف أو الصلاحيات تغيرت. جرّب لاحقاً.': 'Could not send right now — your account may be suspended or permissions changed. Try later.',
    'انتهت مهلة الإرسال — يمكن وصل اقتراحك. حاول مرة ثانية وراح نتأكد بدون تكرار.': 'Sending timed out — your suggestion may have arrived. Try again and we will confirm without duplicating it.',
    'تعذر إرسال الاقتراح حالياً، تأكد من الاتصال بالإنترنت.': 'Could not send the suggestion — check your internet connection.',
    'تعذر إرسال الاقتراح حالياً — حاول لاحقاً.': 'Could not send the suggestion right now — try again later.',
    // End-modal kicker/title (app.js setEndKicker/setEndTitle pairs):
    // exact entries as a walker fallback both ways; the stored pair
    // repaint in rerenderDynamic is primary. «انتهت الدقيقة الذهبية»
    // is deliberately absent: its EN 'Golden Minute finished' is
    // already the value of «انتهت جولة السرعة» above, so an exact
    // entry would make AR_BY_EN reverse to the wrong Arabic — the
    // phrase regex covers AR->EN and the stored pair covers EN->AR.
    'تعذر إنهاء الجولة': 'Could not finish the round',
    'النتيجة ما انحسبت بعد': 'Your result is not counted yet',
    'انتهت صلاحية الجولة': 'Round expired',
    'ابدأ من جديد': 'Start again',
    'استسلمت': 'You surrendered',
    'انكشفت الإجابات — محاولة ذاك اليوم انحسبت، وتحدي اليوم بعده متاح': 'Answers revealed — that day’s attempt counted; today’s challenge is still available',
    'انكشفت الإجابات — محاولتك اليوم انحسبت': 'Answers revealed — today’s attempt counted',
    'انتهت الجولة بدون كشف الإجابات': 'Round ended without revealing answers',
    'سرعة رهيبة!': 'Amazing speed!',
    'محاولة حلوة': 'Nice try',
    'راحت الثواني!': 'Time ran out!',
    'صعدت السُلَّم كاملاً!': 'You climbed the whole ladder!',
    'انتهت الجولة': 'Round finished',
    'عاشت إيدك يا بطل!': 'Well done, champion!',
    'لوحة متصدري تحدي اليوم': 'Daily Challenge leaderboard',
    'لا نتائج بعد — العب وكن أول المتصدرين.': 'No results yet — play and be first on the leaderboard.',
    'حساب النقاط:': 'Scoring:',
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
    'خمّن إجابات القائمة العشرة: الأول +30، الثاني +20، والباقي +10. عندك 5 محاولات، والتلميح يكلّف 20 نقطة.': 'Guess the top-10 answers: 1st +30, 2nd +20, the rest +10. You have 5 attempts, and a hint costs 20 points.',
    'أنت ضيف أو إيميلك غير مؤكد — نقاطك ما تنحسب بلوحة المتصدرين.': 'You are a guest or your email is unverified — your points do not count on the leaderboard.',
    'استسلام وكشف الإجابات': 'Surrender & reveal answers',
    'استسلام': 'Surrender',
    'جارٍ التحقق من تسجيل الدخول…': 'Checking sign-in…',
    'إعادة المحاولة': 'Retry', 'إغلاق': 'Close',
    'إعادة إنهاء الجولة': 'Retry finishing round',
    'تعذّر تحميل الأسئلة حالياً. تأكد من اتصالك بالإنترنت، وبعدها حدّث الصفحة وحاول مرة ثانية.': 'The questions could not be loaded right now. Check your internet connection, then refresh the page and try again.',
    'حرفين على الأقل، بدون مسافات': 'At least 2 characters, no spaces',
    'كلمة المرور': 'Password', 'الصوت': 'Sound', 'الموسيقى': 'Music',
    'كتم الموسيقى': 'Mute music', 'الوضع الليلي': 'Dark mode',
    'الوضع الليلي / النهاري': 'Dark / light mode',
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
    'لوحة تحدي اليوم للمسجلين فقط.': 'The Daily Challenge leaderboard is for verified-email players only.',
    'لوحة تحدي اليوم للإيميل المؤكد فقط.': 'The Daily Challenge leaderboard is for verified-email players only.',
    'أرسل نتيجتي للوحة تحدي اليوم': 'Submit my result to the Daily Challenge leaderboard',
    'جارٍ تحميل ترتيب تحدي اليوم...': 'Loading the Daily Challenge leaderboard...',
    'تحديث': 'Refresh',
    'الأفاتار — كل 10 إجابات صحيحة = نقطة': 'Avatar — every 10 correct answers = 1 avatar point',
    'بعدين': 'Later',
    'فتحت أفاتار جديد!': 'New avatar unlocked!',
    'اختر طريقة الدخول حتى تلعب.': 'Choose how to sign in to play.',
    'حرفين على الأقل، بدون مسافات أو علامات، وما يكون أرقام بس': 'At least 2 characters, no spaces or symbols, and not numbers only',
    'اكتب username صحيح — حرفين على الأقل، بدون مسافات أو علامات، وما يكون أرقام بس': 'Enter a valid username — at least 2 characters, no spaces or symbols, and not numbers only',
    'تسجيل خروج الضيف': 'Sign out as guest',
    'تسجيل الخروج': 'Sign out',
    'اننسخ رابط الدعوة': 'Invite link copied',
    'تعذر النسخ — انسخ الرابط يدوياً من شريط العنوان': 'Could not copy — copy the link manually from the address bar',
    'تعال العب سُلَّم وياي — تحدي العشرة الكبار': 'Come play Sullam with me — the Top 10 Challenge',
    'اللوحة غير متاحة حالياً.': 'The leaderboard is unavailable right now.',
    'العب كل يوم حتى تكبر سلسلتك': 'Play every day to grow your streak',
    'الدرع يحمي سلسلتك إذا فاتك يوم': 'A shield protects your streak if you miss a day',
    'الحد الأقصى': 'Max',
    '🛡️ درع التجميد أنقذ سلسلتك!': '🛡️ A freeze shield saved your streak!',
    '✅ تم نسخ النتيجة! شاركها ويا أصدقائك': '✅ Result copied! Share it with your friends',
    'انسخ النتيجة وشاركها:': 'Copy your result and share it:',
    'تم': 'Done',
    'أفاتار الطفل': 'Baby avatar',
    'أفاتار التلميذ': 'Student avatar',
    'أفاتار الفكرة': 'Idea avatar',
    'أفاتار المستكشف': 'Explorer avatar',
    'أفاتار البطل': 'Champion avatar',
    'أفاتار الفارس': 'Knight avatar',
    'أفاتار الساحر': 'Wizard avatar',
    'أفاتار الملك الذهبي': 'Golden King avatar',
    // Gate mute aria-label (index.html #gate-btn-mute); translateAttr
    // reads this map, syncGateControls only sets its text label.
    'كتم الصوت': 'Mute sound',
    'تأكيد': 'Confirm', 'تنبيه': 'Notice', 'متأكد؟': 'Are you sure?',
    'القسم': 'Category',
    'القسم *': 'Category *',
    'قسم جديد مقترح': 'Proposed new category',
    'إلغاء': 'Cancel',
    'اكتب على الأقل 3 إجابات (والأفضل كل العشرة حتى ننشره بسرعة):': 'Write at least 3 answers (all ten is best so we can publish it quickly):',
    'شكراً لمساهمتك في «سُلَّم». راح نراجع السؤال ونضيفه إذا ناسب اللعبة — تگدر ترسل فكرة ثانية بعد دقيقة.': 'Thanks for contributing to Sullam. We will review the question and add it if it fits the game — you can send another idea in a minute.',
    'انشئ حسابك وإيميلك مؤكد — تقدر تلعب تحدي اليوم': 'Account created and your email is verified — you can play the Daily Challenge',
    'النتيجة ما تأكدت من السيرفر بعد وما انحسبت': 'The result has not been confirmed by the server yet and was not counted',
    // L()-written auth surfaces (multiplayer.js): without entries
    // they stayed in the first-capture language after a toggle.
    'إنشاء حساب بالإيميل': 'Create account with email',
    'طريقة الدخول بالإيميل': 'Email sign-in method',
    'حاول مرة ثانية': 'Try again',
    'تحدي بسؤال موحّد لكل لاعبي نفس اللغة، يتجدد كل يوم منتصف الليل — وبدء التحدي ينحسب محاولة اليوم.': 'One shared question for everyone playing in the same language, renews daily at midnight — and starting it counts as today\'s attempt.',
    'يتجدد التحدي بسؤال جديد كل يوم منتصف الليل بتوقيت بغداد — نفس السؤال لكل لاعبي نفس اللغة.': 'A new question every day at midnight Baghdad time — the same question for everyone in the same language.',
    'الدخول كضيف: تلعب فردي والدقيقة الذهبية، بس تحدي اليوم ولوحة المتصدرين للإيميل المؤكد، وتسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه ويحرر اسمك (قد تبقى إحصاءات بدون اسم وصفوف لوحات قديمة واقتراحات أرسلتها مرتبطة بمعرّف مجهول).': 'Guest: play solo and Golden Minute, but Daily Challenge and leaderboards need a verified email, and signing out deletes the guest account, its profile, username claim and local data, ends its points and releases your name (nameless statistics, old leaderboard rows and suggestions you sent may remain linked to an anonymous ID).',
    // Daily guest CTA confirm (app.js openDaily): L()-written, exact
    // pair so the toggle works both ways while it is open.
    'تحدي اليوم للإيميل المؤكد فقط. تسجيل خروجك كضيف يحذف حساب الضيف ونقاطه نهائياً، وبعدها تقدر تسجل بالإيميل. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. متأكد؟': 'Daily Challenge is for verified email only. Signing out as guest deletes the guest account and its scores for good, then you can sign in with email. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. Continue?',
    // Guest step (multiplayer.js renderAuthBar): L()-written long
    // paragraphs; exact entries make the toggle work both ways
    // without re-rendering the auth card (typed inputs preserved).
    'اختر username خاص بيك — ما يقدر شخص ثاني ياخذه. حساب الضيف يعيش بهذا المتصفح بس: ما يسترجع وما يشتغل على جهاز ثاني، ومسح بيانات المتصفح يضيّعه وممكن يبقى الاسم محجوز.': 'Pick your own username — nobody else can take it. A guest account lives in this browser only: it cannot be recovered or used on another device, and clearing browser data loses it while the name may stay reserved.',
    '2 إلى 18 حرف عربي أو إنجليزي/رقم، حرف واحد على الأقل، بدون مسافات أو علامات': '2 to 18 Arabic or English letters/numbers, at least one letter, no spaces or symbols',
    '2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات': '2 to 18 letters/numbers, must start with an Arabic or English letter, no spaces or symbols',
    'اكتب username صحيح — 2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات': 'Enter a valid username — 2 to 18 letters/numbers, must start with an Arabic or English letter, no spaces or symbols',
    // Profile drawer (multiplayer.js renderProfile): L()-written
    // labels/stats repaint on toggle via exact entries both ways.
    'اسم المستخدم (username)': 'Username',
    '2 إلى 18 حرف عربي أو إنجليزي/رقم، بدون مسافات أو علامات. تغييره يحرر اسمك القديم وممكن شخص ثاني ياخذه.': '2 to 18 Arabic or English letters/numbers, no spaces or symbols. Changing it releases your old username for others to claim.',
    '2 إلى 18 حرفاً/رقماً، يبدأ بحرف عربي أو إنجليزي، بدون مسافات أو علامات. تغييره يحرر اسمك القديم وممكن شخص ثاني ياخذه.': '2 to 18 letters/numbers, must start with an Arabic or English letter, no spaces or symbols. Changing it releases your old username for others to claim.',
    'الأفاتار — كل 10 إجابات صحيحة = نقطة أفاتار': 'Avatar — every 10 correct answers = 1 avatar point',
    'الجولات:': 'Rounds:', 'مجموع النقاط:': 'Total points:',
    'إجابات صحيحة:': 'Correct answers:', 'أفضل دقيقة ذهبية:': 'Best Golden Minute:',
    'الأيام السابقة:': 'Previous days:',
    // Offline/data-error banner (app.js showDataBanner): exact
    // entries so the visible banner follows the toggle.
    'الأسئلة غير متاحة حالياً من الخادم.': 'Questions are unavailable from the server right now.',
    'محاولات هواية بسرعة — انتظر دقيقة.': 'Too many attempts too quickly — wait a minute.',
    'لا توجد أسئلة متاحة حالياً.': 'No questions are available right now.',
    'تعذر تحميل الأسئلة حالياً — تأكد من اتصالك بالإنترنت.': 'Could not load the questions — check your internet connection.',
    // Sign-out confirm (multiplayer.js confirmWarnings, current
    // guest-deletion wording), alone and combined with the
    // unsaved-result warning; dialog.js carries the same pairs.
    'أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. متأكد؟': 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. Are you sure?',
    'أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول. عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID. You have a round result that is not saved yet — signing out may lose it. Are you sure?',
    'عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You have a round result that is not saved yet — signing out may lose it. Are you sure?',
    'أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق). متأكد؟': 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter). Are you sure?',
    'أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق). عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب. متأكد؟': 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter). You have a round result that is not saved yet — signing out may lose it. Are you sure?',
  };
  // English strings whose L()/dialog wording differs from the EN
  // map value above, so AR_BY_EN cannot reverse them: EN-first
  // surfaces (avatar-unlock modal built once, dialog title,
  // profile empty-stats line) stayed English after toggling back.
  const AR_BY_EN_EXTRA = {
    'You unlocked a new avatar!': 'فتحت أفاتار جديد!',
    'Use it now': 'استخدمه هسه',
    'Guest sign-out': 'تسجيل خروج الضيف',
    'Play your first round and your progress will show here.': 'العب أول جولة حتى يظهر تقدمك هنا.',
    'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID.': 'أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول.',
    'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter).': 'أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest.local وبرمز PIN مالتك (حروف الإيميل الكبيرة والصغيرة ما تفرق).',
    'You have a round result that is not saved yet — signing out may lose it.': 'عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب.',
    // dialog.js EN_TEXT / app.js L() variants (wording differs from EN above):
    'Surrendering ends today\u2019s Daily Challenge and reveals the answers, and today\u2019s attempt counts against you and cannot be replayed. Are you sure?': 'الاستسلام ينهي تحدي اليوم ويكشف الإجابات، ومحاولتك اليوم تنحسب عليك وما تقدر تعيدها. متأكد؟',
    'Surrendering ends that day\u2019s Daily Challenge and reveals the answers, and that day\u2019s attempt counts against you. Today\u2019s new challenge is still available. Are you sure?': 'الاستسلام ينهي تحدي ذاك اليوم ويكشف الإجابات، ومحاولة ذاك اليوم تنحسب عليك. تحدي اليوم الجديد بعده متاح. متأكد؟',
    'Surrendering ends the round without revealing the answers. Only the points you found count. Are you sure?': 'الاستسلام ينهي الجولة بدون كشف الإجابات. نقاط اللي لقيتها بس تنحسب. متأكد؟',
    'Leave this round for another question? Your progress here will be lost.': 'تترك هاي الجولة وتروح لسؤال غيره؟ تقدمك بيها راح يضيع.',
    "Discard this round's result for good? It will not count.": 'تجاهل نتيجة هاي الجولة نهائياً؟ ما راح تنحسب.',
    'Leave round': 'ترك الجولة',
    'Leave it': 'اتركها',
    "Leave today's Daily Challenge? Today's attempt counts against you and cannot be replayed.": 'تترك تحدي اليوم؟ محاولتك اليوم تنحسب عليك وما تقدر تعيدها.',
    "Leave that day's Daily Challenge? That day's attempt counts; today's new challenge is still available.": 'تترك تحدي ذاك اليوم؟ محاولة ذاك اليوم تنحسب عليك، وتحدي اليوم الجديد بعده متاح.',
    'Leave the Golden Minute? The timer keeps running while you decide, and your current result will not be saved.': 'تترك الدقيقة الذهبية؟ المؤقّت يبقى يمشي وانت تقرر، ونتيجتك الحالية ما راح تنحفظ.',
    'Leave this round? Your progress in it will be lost.': 'تترك هاي الجولة؟ تقدمك بيها راح يضيع.',
  };
  let lang = 'ar';
  try { lang = localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar'; } catch (e) {}
  // Reverse exact map: a node first written in English (L()-written
  // surfaces) captures English as its "original"; on toggle to Arabic
  // restore the Arabic key instead of leaving English behind.
  const AR_BY_EN = {};
  Object.keys(EN).forEach((ar) => { if (!Object.hasOwn(AR_BY_EN, EN[ar])) AR_BY_EN[EN[ar]] = ar; });
  Object.keys(AR_BY_EN_EXTRA).forEach((en) => { if (!Object.hasOwn(AR_BY_EN, en)) AR_BY_EN[en] = AR_BY_EN_EXTRA[en]; });
  const originals = new WeakMap();
  // Value this walker last left each text node as (post exact +
  // phrase passes). If the app has since relabelled the node
  // (textContent reuses the same text node), the current value
  // differs from lastWritten and is recaptured as the new
  // original — otherwise a toggle restored the first-captured
  // static text over dynamic labels (#play-mode-pill, #q-badge,
  // #btn-reveal, #end-title, reused #toast, …).
  const lastWritten = new WeakMap();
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
  // A display name after «مسجل دخول: » / «أهلاً » is user content, not
  // UI text: a multi-word name that happens to read like a label
  // (تحدي اليوم, الحد الأقصى, إجابة صحيحة, أفاتار الطفل…) must stay
  // as-is, so these nodes skip the phrase engine entirely and only
  // the prefix translates. The reserved fallbacks ضيف/لاعب (never a
  // chosen name) still translate. The English prefixes are matched
  // too, so a re-apply over an already-translated node cannot then
  // phrase-translate the name on the second sweep.
  function nameLabelEn(v) {
    const m = v.match(/^(\s*)(مسجل دخول:|أهلاً|Signed in:|Welcome)(\s+)([\s\S]+?)(\s*)$/);
    if (!m) return null;
    const rest = m[4] === 'ضيف' ? 'Guest' : m[4] === 'لاعب' ? 'Player' : m[4];
    const prefix = (m[2] === 'مسجل دخول:' || m[2] === 'Signed in:') ? 'Signed in:' : 'Welcome';
    return m[1] + prefix + m[3] + rest + m[5];
  }

  let cachedPhrases = null;
  function buildPhrases() {
      // Singular-aware unit: "1 day/point/attempt/second", never
      // "1 days/points/attempts/seconds". Function replacements
      // below receive the captured number as a string.
      const unit = (n, one, many) => (Number(n) === 1 ? `${n} ${one}` : `${n} ${many}`);
      // Value of an Arabic countPhrase token: «نقطة وحدة»/«سؤال واحد»
      // = 1, duals («نقطتين»/«ثانيتين»/«سؤالين»/«إجابتين صحيحتين») = 2,
      // otherwise the leading number («3 نقاط», «1.5 نقطة»).
      const arVal = (t) => {
        const m = String(t).match(/[\d.]+/);
        if (m) return m[0];
        return /وحدة|واحد/.test(t) ? '1' : '2';
      };
      const PTS = '(?:نقطة وحدة|نقطتين|[\\d.]+ (?:نقاط|نقطة))';
      const APTS = '(?:نقطة أفاتار وحدة|نقطتين أفاتار|[\\d.]+ (?:نقاط|نقطة) أفاتار)';
      const phrases = [
        [/سلسلة اللعب: (\d+) يوم — العب اليوم حتى ما تنكسر/g, (m, n) => `Play streak: ${unit(n, 'day', 'days')} — play today to keep it`],
        [/دروع حماية السلسلة: (\d+)/g, 'Streak shields: $1'],
        [/أعلى سلسلة: (\d+)/g, 'Best streak: $1'],
        [/🌱 مبتدئ السُلَّم/g, '🌱 Ladder Beginner'], [/^(\s*)مبتدئ السُلَّم(\s*)$/g, '$1Ladder Beginner$2'], [/🌱 مبتدئ السلم/g, '🌱 Ladder Beginner'], [/^(\s*)مبتدئ السلم(\s*)$/g, '$1Ladder Beginner$2'],
        [/جميع الحقوق محفوظة/g, 'All rights reserved'],
        [/اقترح سؤالاً/g, 'Suggest a question'],
        [/جارٍ التحميل…/g, 'Loading…'],
        [/قوانين «سُلَّم»/g, 'Sullam rules'],
        [/النقاط: الأول \(\+30\)، الثاني \(\+20\)، المراكز 3 إلى 10 \(\+10\)\./g, 'Points: 1st (+30), 2nd (+20), places 3-10 (+10).'],
        [/كلمة غير مفهومة \/ عشوائية: يظهر تنبيه أصفر ولا تُخصم محاولة\./g, 'Gibberish word: yellow warning, no attempt lost.'],
        [/كلمة حقيقية خارج الـ 10: تنخصم محاولة واحدة من الـ 5\./g, 'Real word outside the 10: one of 5 attempts is lost.'],
        [/التلميح: يكشف أول حرف مميز من إجابة مخفية \(بدون «ال» التعريف\) مقابل 20 نقطة، بحد أقصى 3 بالجولة\./g, 'Hint: reveals the first distinctive letter of a hidden answer (without the definite article) for 20 points, max 3 per round.'],
        [/الدقيقة الذهبية: أسئلة متتالية خلال 60 ثانية، الخطأ ما يخصم وقت، والصعوبة تزيد كل 10 إجابات صحيحة حتى حدها الأقصى، وتگدر تتخطى 5 أسئلة بالجولة\./g, 'Golden Minute: back-to-back questions in 60 seconds; wrong answers cost no time, difficulty rises every 10 correct answers up to its maximum, and you may skip 5 questions per run.'],
        [/الدقيقة الذهبية: أسئلة متتالية خلال 60 ثانية، الخطأ ما يخصم وقت، والصعوبة تزيد كل 10 إجابات صحيحة\./g, 'Golden Minute: back-to-back questions in 60 seconds; wrong answers cost no time, and difficulty rises every 10 correct answers.'],
        [/تحدي اليوم: للإيميل المؤكد فقط، نفس السؤال لكل اللاعبين بنفس اللغة، ويتجدد كل يوم منتصف الليل بتوقيت بغداد\./g, 'Daily Challenge: verified-email players only, same question for everyone in the same language, renews daily at midnight Baghdad time.'],
        [/(^|[^\u0600-\u06FF])المركز الأول:/g, '$1' + '1st place:'], [/(^|[^\u0600-\u06FF])الثاني:/g, '$1' + '2nd:'], [/(^|[^\u0600-\u06FF])المراكز 3–10:/g, '$1Places 3-10:'], [/(^|[^\u0600-\u06FF])التلميح:/g, '$1Hint:'],
        [/مسجل دخول: ضيف/g, 'Signed in: Guest'],
        [/مسجل دخول: لاعب/g, 'Signed in: Player'],
        [/مسجل دخول:/g, 'Signed in:'],
        [/بدأت تحدي هاي الفترة قبل — المحاولة تنحسب من تبدي، انتظر الفترة الجاية/g, 'You already started this period\'s Daily Challenge — the attempt counts from when you start, wait for the next period'],
        [/قناة Ayadiino/g, 'Ayadiino channel'],
        [/(^|[^\u0600-\u06FF])الجولات:/g, '$1Rounds:'], [/(^|[^\u0600-\u06FF])مجموع النقاط:/g, '$1Total points:'],
        [/(^|[^\u0600-\u06FF])إجابات صحيحة:/g, '$1Correct answers:'], [/(^|[^\u0600-\u06FF])أفضل دقيقة ذهبية:/g, '$1Best Golden Minute:'],
        [/العب أول جولة حتى يظهر تقدمك هنا\./g, 'Play your first round to see your progress here.'],
        [/^(\s*)القوانين(\s*)$/g, '$1Rules$2'],
        [/لازم تسجيل دخول بالإيميل حتى تلعب تحدي اليوم/g, 'Sign in with email to play the Daily Challenge'],
        [/أكملت تحدي اليوم/g, 'Daily Challenge completed'],
        [/(^|[^\u0600-\u06FF])نتيجتك:/g, '$1Your score:'],
        [/مشاركة نتيجة تحدي اليوم/g, 'Share Daily Challenge result'],
        [/اخترت الأفاتار — اضغط حفظ التعديلات/g, 'Avatar picked — press Save changes'],
        [/اخترت (.+) — اضغط حفظ التعديلات/g, 'You picked $1 — press Save changes'],
        [new RegExp(`ينفتح (?:بعد|عند) (${APTS}|${PTS}) — عندك (${APTS}|${PTS})`, 'g'), (m, a, b) => `Unlocks at ${unit(arVal(a), 'avatar point', 'avatar points')} — you have ${unit(arVal(b), 'avatar point', 'avatar points')}`],
        [new RegExp(`نقاط الأفاتار: (${APTS}) \\((\\d+) (?:إجابات|إجابة) صحيحة\\) — الأفاتار الجاي ينفتح بـ (${APTS})`, 'g'), (m, a, b, c) => `Your avatar points: ${unit(arVal(a), 'avatar point', 'avatar points')} (${unit(b, 'correct answer', 'correct answers')}) — next avatar unlocks at ${unit(arVal(c), 'avatar point', 'avatar points')}`],
        [new RegExp(`نقاط الأفاتار: (${APTS}) \\((\\d+) (?:إجابات|إجابة) صحيحة\\) — فتحت كل الأفاتارات`, 'g'), (m, a, b) => `Your avatar points: ${unit(arVal(a), 'avatar point', 'avatar points')} (${unit(b, 'correct answer', 'correct answers')}) — you unlocked every avatar`],
        [/الأفاتار — كل 10 إجابات صحيحة = نقطة/g, 'Avatar — every 10 correct answers = 1 avatar point'],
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
        [/هذه الإجابة مكتشفة مسبقاً!/g, 'That answer has already been found!'],
        [/إجابة خاطئة — «(.+?)» ليست ضمن العشرة الكبار \(باقي (\d+) محاولات\)/g, (m, a, n) => `Wrong answer — "${a}" is not in the top 10 (${unit(n, 'attempt', 'attempts')} left)`],
        [/سرعة \+(\d+)/g, 'speed +$1'],
        [/تلميح لدرجة #(\d+): الحرف المميز «(.+?)»/g, 'Hint for rank #$1: distinctive letter "$2"'],
        [/تلميح لدرجة #(\d+): يبدأ بحرف «(.+?)»/g, 'Hint for rank #$1: starts with "$2"'],
        [/\(-20 نقطة\)/g, '(-20 points)'],
        [/^(\s*)فاتتك(\s*)$/g, '$1Missed$2'],
        [/(^|[^\u0600-\u06FF])إجابة صحيحة(?![\u0600-\u06FF])/g, '$1Correct answer'],
        [/^(\s*)صح ✓(\s*)$/g, '$1Correct ✓$2'],
        [/كومبو x(\d+)/g, 'Combo x$1'], [/كومبو \+/g, 'Combo +'],
        [/السؤال التالي! أكملت (\d+) — المستوى (\d+)/g, 'Next question! Completed $1 — level $2'],
        [/تعذر تحميل الأسئلة حالياً — تأكد من الاتصال بالإنترنت/g, 'Could not load questions — check your internet connection'],
        [/الأسئلة قيد التحميل، حاول بعد ثانية\.\.\./g, 'Questions are loading, try again in a second...'],
        [/لا توجد أسئلة في هذا القسم حالياً/g, 'No questions in this category right now'],
        [/أكملت أسئلة هذا القسم — نبدأ من جديد!/g, 'You finished this category — starting again!'],
        [/لا يوجد سؤال لتحدي اليوم حالياً/g, 'No Daily Challenge question right now'],
        [/لا يوجد سؤال لتحدي اليوم بهاي اللغة حالياً/g, 'No Daily Challenge question in this language right now'],
        [/انتهت صلاحية تأكيد النتيجة — نعيد تأكيدها من الخادم/g, 'Your result confirmation expired — re-confirming it with the server'],
        [/اكتب إيميلك أول وبعدين اضغط (?:نسيت الرمز|نسيت كلمة المرور؟?)/g, 'Type your email first, then press Forgot my password'],
        [/انرسل رابط تغيير (?:الرمز|كلمة المرور) لإيميلك/g, 'Password reset link sent to your email'],
        [/انشئ حسابك وانرسل رابط التأكيد لإيميلك — أكد إيميلك من الرسالة اللي وصلتك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك/g, 'Account created and a verification link was sent to your email — verify your email from that message to play the Daily Challenge, and check Spam if it does not arrive'],
        // Register verification-cooldown variants («قبل شوية»):
        // without these the toast stayed mixed Arabic/English in EN.
        [/سجلنا دخولك وانرسل رابط التأكيد لإيميلك قبل شوية — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك/g, 'We signed you in and a verification link was sent to your email a little while ago — verify your email to play the Daily Challenge, and check Spam if it does not arrive'],
        [/انشئ حسابك وانرسل رابط التأكيد لإيميلك قبل شوية — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك/g, 'Account created and a verification link was sent to your email a little while ago — verify your email to play the Daily Challenge, and check Spam if it does not arrive'],
        // Current guest sign-out deletion warning (sentence form,
        // for the no-dialog toast fallback joining warnings).
        [/أنت داخل كضيف — تسجيل الخروج يحذف حساب الضيف وملفه وحجز اسمه وبياناته المحلية وينهي نقاطه، واسمك يتحرر وممكن ينأخذ\. إحصاءات لعب بدون اسم وصفوف لوحات قديمة واقتراحات أسئلة أرسلتها ممكن تبقى مرتبطة بمعرّف مجهول\./g, 'You are playing as a guest — signing out deletes the guest account, its profile, username claim and local data and ends its points, and your name is released and may be taken. Nameless gameplay statistics, old leaderboard rows and question suggestions you sent may remain linked to an anonymous ID.'],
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
        [/كشف الإجابات بس من الكل تخلص حيواتهم/g, 'Answers are revealed only when everyone is out of lives'],
        [/هذه الكلمة غير موجودة أو غير مفهومة — لم تُخصم محاولة/g, 'That word is not recognised — no attempt deducted'],
        [/تعذر الانضمام: /g, 'Could not join: '],
        [/تعذر بدء الجولة: /g, 'Could not start round: '],
        [/خطأ غير معروف/g, 'unknown error'],
        [/بانتظار لاعبين بعد/g, 'waiting for more players'],
        [/ما لقيت القسم أو السؤال ببالك؟/g, "Can't find the category or question you have in mind?"],
        [/🧗 متسلق/g, '🧗 Climber'], [/^(\s*)متسلق(\s*)$/g, '$1Climber$2'], [/🎯 صائد العشرة/g, '🎯 Top-10 Hunter'], [/^(\s*)صائد العشرة(\s*)$/g, '$1Top-10 Hunter$2'], [/👑 أسطورة السُلَّم/g, '👑 Ladder Legend'], [/^(\s*)أسطورة السُلَّم(\s*)$/g, '$1Ladder Legend$2'], [/👑 أسطورة السلم/g, '👑 Ladder Legend'], [/^(\s*)أسطورة السلم(\s*)$/g, '$1Ladder Legend$2'],
        [/(\d+) جولة · (\d+) نقطة/g, (m, a, b) => `${unit(a, 'round', 'rounds')} · ${unit(b, 'point', 'points')}`],
        [/(^|[^\u0600-\u06FF])الأيام السابقة:/g, '$1Previous days:'],
        [/لا نتائج بعد — العب وكن أول المتصدرين\./g, 'No results yet — play and be first on the leaderboard.'],
        // Bare short labels are anchored (whole-node / context / Arabic
        // boundary) so a username like اليوم/الطفل/تحديث embedded in
        // أهلاً X or مسجل دخول: X is never translated as UI text.
        [/^(\s*)الطفل(\s*)$/g, '$1Baby$2'], [/^(\s*)التلميذ(\s*)$/g, '$1Student$2'], [/^(\s*)الفكرة(\s*)$/g, '$1Idea$2'], [/^(\s*)المستكشف(\s*)$/g, '$1Explorer$2'],
        [/^(\s*)البطل(\s*)$/g, '$1Champion$2'], [/^(\s*)الفارس(\s*)$/g, '$1Knight$2'], [/^(\s*)الساحر(\s*)$/g, '$1Wizard$2'], [/^(\s*)الملك الذهبي(\s*)$/g, '$1Golden King$2'],
        [/أفاتار الطفل(?![\u0600-\u06FF])/g, 'Baby avatar'], [/أفاتار التلميذ(?![\u0600-\u06FF])/g, 'Student avatar'], [/أفاتار الفكرة(?![\u0600-\u06FF])/g, 'Idea avatar'], [/أفاتار المستكشف(?![\u0600-\u06FF])/g, 'Explorer avatar'],
        [/أفاتار البطل(?![\u0600-\u06FF])/g, 'Champion avatar'], [/أفاتار الفارس(?![\u0600-\u06FF])/g, 'Knight avatar'], [/أفاتار الساحر(?![\u0600-\u06FF])/g, 'Wizard avatar'], [/أفاتار الملك الذهبي(?![\u0600-\u06FF])/g, 'Golden King avatar'],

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
        [/رابط الموقع غير مضاف لنطاقات تسجيل الدخول المسموحة في Firebase — لازم ينضاف من لوحة Firebase/g, 'Sign-in is unavailable right now — try playing as guest or try again later'],
        [/صار خطأ داخلي بتسجيل الدخول — حاول مرة ثانية \(auth\/internal-error\)/g, 'Sign-in is unavailable right now — try playing as guest or try again later'],
        [/المتصفح يمنع نافذة الدخول — جرب مرة ثانية أو الدخول كضيف/g, 'The browser blocked the sign-in window — try again or play as guest'],
        [/انغلقت نافذة الدخول قبل ما تكمل/g, 'The sign-in window closed before finishing'],
        [/انحظر[ت]? نافذة الدخول — جرّ?ب الدخول كضيف أو بالإيميل/g, 'The sign-in window was blocked — try guest or email sign-in'],
        [/هذا الإيميل غير مسجل — اضغط حساب جديد بالإيميل/g, 'This email is not registered — press Create email account'],
        [/محاولات كثيرة — انتظر دقائق وحاول مجدداً/g, 'Too many attempts — wait a few minutes and try again'],
        [/طال الاتصال — تحقق من النت وحاول مرة ثانية/g, 'Connection timed out — check your internet and try again'],
        [/انرفض تسجيل الاسم — جرّب username ثاني/g, 'That username was rejected — try another username'],
        [/تعذر الاتصال — تحقق من النت وحاول مجدداً/g, 'Could not connect — check your internet and try again'],
        [/هذا الإيميل مسجل بطريقة دخول ثانية — جرب الدخول بالإيميل/g, 'This email uses another sign-in method — try email sign-in'],
        [/طريقة الدخول هذه غير مفعلة حالياً/g, 'This sign-in method is not enabled right now'],
        [/الإيميل أو كلمة المرور غير صحيحة/g, 'Email or password is incorrect'],
        [/هذا الإيميل مسجل — اضغط دخول بالإيميل/g, 'This email is already registered — press Sign in with email'],
        [/كلمة المرور ضعيفة — لازم حرف كبير وصغير ورقم/g, 'Weak password — use at least 6 characters with an uppercase letter, a lowercase letter and a number'],
        [/كلمة المرور: 6 (?:حروف|رموز) على الأقل، وبيها حرف كبير وصغير ورقم\./g, 'Password: at least 6 characters, with an uppercase letter, a lowercase letter and a number.'],
        [/كلمة المرور (?:ضعيفة — لازم|لازم تكون) 6 (?:حروف|رموز) على الأقل، وبيها حرف كبير وصغير ورقم/g, 'Password is too weak — use at least 6 characters with an uppercase letter, a lowercase letter and a number'],
        [/تم إنشاء حسابك/g, 'Account created'],
        [/تحمّلت الأسئلة — يلا نلعب!/g, 'Questions loaded — let’s play!'],
        [/تحمّلت الأقسام — اضغط «إرسال الاقتراح» مرة ثانية\./g, 'Categories loaded — press Send suggestion again.'],
        [/اكتب إيميل صحيح/g, 'Enter a valid email'],
        [/مشكلة بمفتاح الدخول على هذا الرابط — جرب الدخول كضيف/g, 'Sign-in is unavailable right now — try playing as guest or try again later'],
        [/تعذر تسجيل الدخول \((.+?)\) — حاول مرة ثانية/g, 'Could not sign in — try again'],
        [/تعذر تسجيل الدخول، حاول مرة ثانية/g, 'Could not sign in, try again'],
        [/سجل دخولك أول حتى ترسل اقتراح\./g, 'Sign in first to send a suggestion.'],
        [/الجولة دا تبدي — انتظر لحظة واضغط ابدأ مرة ثانية/g, 'The round is starting — wait a moment and press Start again'],
        [/تثبيت اللعبة كتطبيق/g, 'Install the game as an app'],
        [/تثبيت اللعبة \(من قائمة المتصفح\)/g, 'Install the game (from browser menu)'],
        [/مشاركة اللعبة/g, 'Share the game'],
        [/اقترح سؤالاً لـ «سُلَّم»/g, 'Suggest a question for Sullam'],
        [/شاركنا فكرتك أو (?:قائمتك العشرية|قائمة أفضل 10 عندك|قائمتك من 10 إجابات) — نراجع كل الاقتراحات ونضيف الأفضل للعبة\./g, 'Share your idea or top-10 list — we review every suggestion and add the best.'],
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
        [new RegExp(`أكملت (\\d+) سؤال وجمعت (\\d+) إجابة صحيحة • رقم قياسي جديد! (${PTS})`, 'g'), (m, a, b, c) => `Completed ${unit(a, 'question', 'questions')} with ${unit(b, 'correct answer', 'correct answers')} • New record! ${unit(arVal(c), 'point', 'points')}`],
        [new RegExp(`أكملت (\\d+) سؤال وجمعت (\\d+) إجابة صحيحة • أعلى رقم لك: (${PTS})`, 'g'), (m, a, b, c) => `Completed ${unit(a, 'question', 'questions')} with ${unit(b, 'correct answer', 'correct answers')} • Your best: ${unit(arVal(c), 'point', 'points')}`],
        [new RegExp(`مكافأة السرعة: \\+(${PTS}) \\(باقي (ثانية وحدة|ثانيتين|\\d+ (?:ثواني|ثانية))\\)`, 'g'), (m, a, b) => `Speed bonus: +${unit(arVal(a), 'point', 'points')} (${unit(arVal(b), 'second', 'seconds')} left)`],
        [/انتهت الـ 60 ثانية/g, 'The 60 seconds are up'],
        [new RegExp(`رقم قياسي جديد! (${PTS})`, 'g'), (m, n) => `New record! ${unit(arVal(n), 'point', 'points')}`],
        [new RegExp(`أعلى رقم لك: (${PTS})`, 'g'), (m, n) => `Your best: ${unit(arVal(n), 'point', 'points')}`],
        [/جاري إرسال الرابط…/g, 'Sending the link…'],
        [/جولة سرعة جديدة/g, 'New Golden Minute'],
        [/انتهت الدقيقة الذهبية/g, 'Golden Minute finished'],
        [/سرعة رهيبة!/g, 'Amazing speed!'],
        [/محاولة حلوة/g, 'Nice try'],
        [/تغيير القسم/g, 'Change category'],
        [/صعدت السُلَّم كاملاً!/g, 'You climbed the whole ladder!'],
        [/انتهت الجولة/g, 'Round finished'],
        [/راحت الثواني!/g, 'Time ran out!'],
        [/عاشت إيدك يا بطل!/g, 'Well done, champion!'],
        [/\(أنت\)/g, '(you)'],
        [/اكتب كل إجابة بسطر \(أو افصلها بفاصلة\) — بحد أقصى 10\./g, 'Write each answer on a line (or separate with commas) — maximum 10.'],
        [/سلسلة:? (\d+) يوم(?![\u0600-\u06FF])/g, (m, n) => `Streak: ${unit(n, 'day', 'days')}`], [/(\d+) يوم(?![\u0600-\u06FF])/g, (m, n) => unit(n, 'day', 'days')],
        [/(^|[^\u0600-\u06FF])التحدي القادم بعد:/g, '$1Next challenge in:'],
        [/نسخ نتيجتي للمشاركة/g, 'Copy my result to share'],
        [/متصدرو اليوم/g, "Today's leaders"],
        [/(^|[^\u0600-\u06FF])تحدي اليوم(?![\u0600-\u06FF])/g, '$1Daily Challenge'],
        [/أرسل نتيجتي/g, 'Submit my result'],
        [/^(\s*)تحديث(\s*)$/g, '$1Refresh$2'],
        [/الأفاتار — ينفتح كل ما تلعب أكثر/g, 'Avatar — unlock more as you play'],
        [/تعذر حفظ التعديلات/g, 'Could not save changes'],
        [/انحفظت تعديلات حسابك/g, 'Account changes saved'],
        [/هذا الاسم مأخوذ، اختر اسم ثاني/g, 'That name is taken, choose another'],
        [/تعذر إرسال التخمين — تأكد من الإنترنت/g, 'Could not send guess — check your internet'],
        [/تعذر التلميح — تأكد من الإنترنت/g, 'Could not get hint — check your internet'],
        [/تعذر إنهاء الجولة — تأكد من الإنترنت وحاول مرة ثانية/g, 'Could not finish round — check internet and retry'],
        [/هذا الـ username مأخوذ — اختر واحد ثاني/g, 'That username is taken — choose another'],
        [/اكتب username صحيح \(حرفين على الأقل\)/g, 'Enter a valid username (at least 2 characters)'],
        [/جارٍ التحقق من تسجيل الدخول…/g, 'Checking sign-in…'],
        [/تعذر الاتصال بخدمة تسجيل الدخول\./g, 'Could not reach the sign-in service.'],
        [/إعادة المحاولة/g, 'Retry'], [/^(\s*)إغلاق(\s*)$/g, '$1Close$2'],
        [/الكشف بعد ما يخلص الكل أو يخلص الوقت/g, 'Answers cannot be revealed yet — try again in a moment'],
        [/على كيفك — انتظر لحظة/g, 'Slow down — wait a moment'],
        [/خلصت التلميحات بهذه الجولة/g, 'No hints left this round'],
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
        [/جارٍ فتح تحدي اليوم… انتظر لحظة/g, 'Opening the Daily Challenge… wait a moment'],
        [/حسابك موقوف حالياً — ما تقدر تبدي جولة/g, 'Your account is suspended — you cannot start a round'],
        [/محاولات هواية بسرعة — انتظر دقيقة وحاول مرة ثانية/g, 'Too many attempts too fast — wait a minute and try again'],
        [/هذا الأفاتار بعد ما انفتح — العب أكثر حتى تفتحه/g, 'This avatar is not unlocked yet — play more to unlock it'],
        [/هذا الأفاتار بعد ما انفتح/g, 'This avatar is not unlocked yet'],
        [/هذا الاسم محجوز — اختر اسم ثاني/g, 'That name is reserved — choose another'],
        [/تعذر كشف الإجابات \((.+?)\) — حاول مرة ثانية/g, 'Could not reveal answers ($1) — try again'],
        [/تعذر إنهاء الجولة \((.+?)\) — اضغط «إعادة إنهاء الجولة» أو «تجاهل النتيجة»/g, 'Could not finish the round ($1) — press Retry finishing round or Discard result'],
        [/أكملت تحدي اليوم — محاولتك انحسبت، يتجدد منتصف الليل/g, 'Daily Challenge done — your attempt counted, renews at midnight'],
        [/أكملت تحدي اليوم — يتجدد منتصف الليل/g, 'Daily Challenge done — renews at midnight'],
        [/جربت هاي الإجابة قبل — ما انخصمت محاولة/g, 'You already tried that answer — no attempt deducted'],
        [/خلصت التخطيات بهذه الجولة — كمّل هالسؤال/g, 'No skips left this round — finish this question'],
        [/هذا الاسم غير مقبول — اختر اسم ثاني/g, 'That name is not allowed — choose another'],
        [/حسابك موقوف حالياً — ما تقدر تلعب/g, 'Your account is suspended — you cannot play'],
        [/جارٍ تحميل تقدمك…/g, 'Loading your progress…'],
        [/قناة Ayadiino على يوتيوب/g, 'Ayadiino on YouTube'],
        [/مشاركة اللعبة \/ دعوة صديق/g, 'Share the game / invite a friend'],
        [/اختر طريقة الدخول حتى تلعب\./g, 'Choose how to sign in to play.'],
        [/اكتب username صحيح — حرفين على الأقل، بدون مسافات أو علامات، وما يكون أرقام بس/g, 'Enter a valid username — at least 2 characters, no spaces or symbols, and not numbers only'],
        [/حرفين على الأقل، بدون مسافات أو علامات، وما يكون أرقام بس/g, 'At least 2 characters, no spaces or symbols, and not numbers only'],
        [/أنت داخل كضيف — تسجيل الخروج ينهي حساب الضيف ونقاطه، واسمك ممكن ينأخذ\. متأكد؟/g, 'You are signed in as a guest — signing out ends the guest account and its points, and your username may be taken. Are you sure?'],
        [/تسجيل خروج الضيف/g, 'Sign out as guest'],
        [/اننسخ رابط الدعوة/g, 'Invite link copied'],
        [/تعذر النسخ — انسخ الرابط يدوياً من شريط العنوان/g, 'Could not copy — copy the link manually from the address bar'],
        [/اللوحة غير متاحة حالياً\./g, 'The leaderboard is unavailable right now.'],
        [/(^|[^\u0600-\u06FF])الحد الأقصى(?![\u0600-\u06FF])/g, '$1Max'],
        [/درع التجميد أنقذ سلسلتك!/g, 'A freeze shield saved your streak!'],
        [/تم نسخ النتيجة! شاركها ويا أصدقائك/g, 'Result copied! Share it with your friends'],
        [/انسخ النتيجة وشاركها:/g, 'Copy your result and share it:'],
        // Register with an already-verified email (multiplayer.js).
        [/انشئ حسابك وإيميلك مؤكد — تقدر تلعب تحدي اليوم/g, 'Account created and your email is verified — you can play the Daily Challenge'],
        // Golden Minute unconfirmed-result note (app.js end-extra-note),
        // full line first, then the standalone tail.
        [/أكملت (\d+) سؤال وجمعت (\d+) إجابة صحيحة • النتيجة ما تأكدت من السيرفر بعد وما انحسبت/g, (m, a, b) => `Completed ${unit(a, 'question', 'questions')} with ${unit(b, 'correct answer', 'correct answers')} • The result has not been confirmed by the server yet and was not counted`],
        [/النتيجة ما تأكدت من السيرفر بعد وما انحسبت/g, 'The result has not been confirmed by the server yet and was not counted'],
        // Suggest-question modal labels / success (app.js injectSuggestionsUI).
        [/القسم \*/g, 'Category *'],
        [/قسم جديد مقترح/g, 'Proposed new category'],
        [/اكتب على الأقل 3 إجابات \(والأفضل كل العشرة حتى ننشره بسرعة\):/g, 'Write at least 3 answers (all ten is best so we can publish it quickly):'],
        [/شكراً لمساهمتك في «سُلَّم»\. راح نراجع السؤال ونضيفه إذا ناسب اللعبة — تگدر ترسل فكرة ثانية بعد دقيقة\./g, 'Thanks for contributing to Sullam. We will review the question and add it if it fits the game — you can send another idea in a minute.'],
        [/^(\s*)إلغاء(\s*)$/g, '$1Cancel$2'],
        // Suggest validation / submit errors (app.js submitSuggestion).
        [/الربط بقاعدة البيانات غير متاح حالياً — حاول لاحقاً\./g, 'The database connection is unavailable right now — try again later.'],
        [/انتظر (\d+) ثانية قبل إرسال اقتراح جديد\./g, (m, n) => `Wait ${unit(n, 'second', 'seconds')} before sending a new suggestion.`],
        [/وصلت للحد اليومي للاقتراحات \((\d+) باليوم\)\. شكراً لحماسك، ننتظرك باجر!/g, "You have reached the daily suggestion limit ($1 per day). Thanks for your enthusiasm — see you tomorrow!"],
        [/اختر قسماً صحيحاً من القائمة\./g, 'Choose a valid category from the list.'],
        [/اكتب عنوان سؤال واضح \(5 أحرف على الأقل\)\./g, 'Write a clear question title (at least 5 characters).'],
        [/في وضع «قائمة الـ 10»، اكتب 3 إجابات على الأقل أو حوّل لوضع «إرسال سريع»\./g, 'In Full top-10 list mode, write at least 3 answers or switch to Quick send.'],
        [/تعذر الإرسال حالياً بسبب إعدادات صلاحيات القاعدة — جرّب لاحقاً\./g, 'Could not send right now due to database permission settings — try again later.'],
        [/تعذر إرسال الاقتراح حالياً، تأكد من الاتصال بالإنترنت\./g, 'Could not send the suggestion right now, check your internet connection.'],
        [/انتهت مهلة الإرسال — تأكد من الاتصال وحاول مرة ثانية\./g, 'Sending timed out — check your connection and try again.'],
        [/صار خطأ أثناء الإرسال\./g, 'Something went wrong while sending.'],
        // Register-fallback toasts (multiplayer.js 670-696): already-registered
        // email signed in via the fallback, or an unconfirmed creation.
        [/هذا الإيميل مسجل أصلاً وكلمة السر اللي كتبتها مو مالته — إذا حسابك اضغط دخول بالإيميل وكلمة سرك الصحيحة، أو نسيت رمز حسابي/g, 'This email is already registered and the password you entered is not its password — if this is your account, press Sign in with email and use your correct password, or Forgot my password'],
        [/طال الاتصال وما تأكد إنشاء الحساب — جرّب دخول بالإيميل بنفس كلمة السر، وإذا ما اشتغل أنشئ الحساب مرة ثانية/g, 'The connection timed out and account creation was not confirmed — try signing in with email using the same password, and if that does not work, create the account again'],
        [/طال الاتصال وما تأكد إنشاء الحساب — ممكن حسابك انشئ أصلاً، جرّب دخول بالإيميل بنفس كلمة السر حتى تأكد إيميلك وتلعب تحدي اليوم/g, 'The connection timed out and account creation was not confirmed — your account may already have been created, try signing in with email using the same password to verify your email and play the Daily Challenge'],
        [/هذا الإيميل مسجل أصلاً وسجلنا دخولك بيه وإيميلك مؤكد — تقدر تلعب تحدي اليوم/g, 'This email is already registered and we signed you in with it, and your email is verified — you can play the Daily Challenge'],
        [/هذا الإيميل مسجل أصلاً وسجلنا دخولك بيه وانرسل رابط التأكيد لإيميلك — أكد إيميلك حتى تلعب تحدي اليوم، وشيّك السبام إذا ما وصلك/g, 'This email is already registered and we signed you in with it, and a verification link was sent to your email — verify your email to play the Daily Challenge, and check Spam if it does not arrive'],
        [/سجلنا دخولك — أكد إيميلك حتى تلعب تحدي اليوم، ورابط التأكيد تكدر تعيد إرساله من بروفايلك/g, 'We signed you in — verify your email to play the Daily Challenge. You can resend the verification link from your profile'],
        // Sign-out / unban toasts (multiplayer.js 774, 779, 848, 852, 888, 892-893, 902).
        [/انرفع الحظر عن حسابك — ما سجلنا خروجك/g, 'The ban on your account was lifted — we did not sign you out'],
        [/تعذر تسجيل الخروج — بنحاول مرة ثانية/g, 'Could not sign out — we will try again'],
        [/اكتمل تسجيل الخروج — واسمك تحرر/g, 'Sign-out complete — your username has been released'],
        [/تعذر تسجيل الخروج — أنت بعدك مسجل دخول، واسمك ممكن انأخذ\. حاول مرة ثانية/g, 'Could not sign out — you are still signed in, and your username may have been taken. Try again'],
        [/تعذر تسجيل الخروج — أنت بعدك مسجل دخول، شيّك النت وحاول مرة ثانية/g, 'Could not sign out — you are still signed in, check your connection and try again'],
        [/سجلت خروجك — بس اسمك ممكن يبقى محجوز لأن تعذر تحريره/g, 'You are signed out — but your username may stay reserved because it could not be released'],
        // Profile-save avatar notes (multiplayer.js 1429, 1431).
        [/انحفظت تعديلاتك — أفاتارك السابق كان مقفل، فبدلناه بأعلى أفاتار مفتوح عندك/g, 'Your changes were saved — your previous avatar was locked, so we replaced it with your highest unlocked avatar'],
        [/انحفظ اسمك — بس تعذر تأكيد الأفاتار، فما انحفظ هالمرة/g, 'Your name was saved — but the avatar could not be verified, so it was not saved this time'],
        // Legacy guest-PIN domain toasts (multiplayer.js forgot-password
        // and register guards): that domain can never receive mail.
        [/هذا عنوان حساب ضيف قديم وما يستقبل أي رسائل، فما يوصل رابط تغيير رمز\. إذا تتذكر رمزك سجل دخولك بيه، وإذا ناسيه ما نقدر نسترجع الحساب — ادخل كضيف أو أنشئ حساب بإيميلك الحقيقي/g, 'This is an old guest-account address and it cannot receive any messages, so a password-reset link cannot reach it. If you remember your password, sign in with it; if you have forgotten it, we cannot recover the account — play as a guest or create an account with your real email'],
        [/هذا نطاق حسابات ضيف قديمة وما يستقبل رسائل — ما تقدر تنشئ حساب بيه\. استخدم إيميلك الحقيقي أو ادخل كضيف/g, 'This is a legacy guest-account domain and it cannot receive messages — you cannot create an account with it. Use your real email or play as a guest'],
        // Sign-out confirm warnings (multiplayer.js confirmWarnings):
        // sentence-level, so the guest and finish-pending warnings
        // translate alone, combined, and in the no-dialog toast
        // fallback (which joins them without «متأكد؟»).
        [/عندك نتيجة جولة بعد ما انحفظت — تسجيل الخروج ممكن يضيعها وما تنحسب\./g, 'You have a round result that is not saved yet — signing out may lose it.'],
        [/أنت داخل بحساب ضيف قديم — تسجيل الخروج ما ينهي حسابك ولا نقاطك ولا يحرر اسمك؛ تقدر ترجع تسجل دخولك بالـ username قبل @sullam-guest\.local وبرمز PIN مالتك \(حروف الإيميل الكبيرة والصغيرة ما تفرق\)\./g, 'You are on a legacy guest account — signing out does not end your account or points or release your name; you can sign back in with your username before @sullam-guest.local and your PIN (email letter case does not matter).'],
        [/متأكد؟/g, 'Are you sure?'],
        // Non-guest sign-out confirm title, anchored so the noun
        // inside longer sentences is left to those phrases.
        [/^(\s*)تسجيل الخروج(\s*)$/g, '$1Sign out$2'],
        // Sign-out / profile-save mutex and banned-force toasts
        // (multiplayer.js signOutClean, save-profile handler).
        [/جاري حفظ تعديلات بروفايلك — بنسجل خروجك بعد ما يخلص الحفظ/g, 'Saving your profile changes — we will sign you out once saving finishes'],
        [/حسابك محظور وبنسجل خروجك — نتيجة الجولة اللي ما انحفظت ممكن تضيع/g, 'Your account is banned and we will sign you out — the unsaved round result may be lost'],
        [/جاري حفظ تعديلاتك… انتظر لحظة/g, 'Saving your changes… wait a moment'],
        [/جاري تسجيل الخروج — ما ينحفظ تعديل هسه/g, 'Signing out — changes cannot be saved right now'],
        // Superseded-avatar profile-save toast (multiplayer.js).
        [/انحفظ اسمك — والأفاتار اللي اخترته أخيراً هو اللي بقى/g, 'Your name was saved — and the last avatar you picked is the one that stayed'],
        // Round10 rename/unban toasts (multiplayer.js): old-claim
        // release suffix, unknown-outcome held name, unban abort.
        [/ — بس اسمك القديم بعد ما تحرر، بنحاول تحريره مرة ثانية/g, ' — but your old username has not been released yet; we will try releasing it again'],
        [/تعذر تأكيد حفظ الاسم — الاسم الجديد يبقى محجوز إلك، حاول تحفظ نفس الاسم مرة ثانية بعد شوية/g, 'We could not confirm saving the name — the new name stays reserved for you; try saving the same name again in a little while'],
        [/انرفع الحظر عن حسابك — ما سجلنا خروجك، بس اسمك ممكن انأخذ لأن تعذر استرجاعه/g, 'The ban on your account was lifted — we did not sign you out, but your username may have been taken because it could not be recovered'],
        // Missing-category placeholder option suffix (app.js
        // suggest-category select): «<id> (لم يعد متوفراً)».
        [/\(لم يعد متوفراً\)/g, '(no longer available)'],
      ];
      // Longest-first (v148): short patterns must not fire inside
      // longer phrases — انتهت الجولة corrupted انتهت الجولة بدون
      // كشف الإجابات…, and يوم→days corrupted تحدي اليوم / باليوم
      // in جارٍ فتح تحدي اليوم…, بدأت تحدي اليوم قبل… and the
      // suggestion daily-limit error. Sorting by regex source length
      // (stable, so equal lengths keep authored order) puts every
      // long phrase ahead of any short pattern it contains.
      // Anchor/boundary boilerplate (^\s*, Arabic word boundaries)
      // must not count toward length, or a short anchored pattern
      // (تحدي اليوم with boundaries) would outrank and corrupt the
      // longer phrases containing it (أكملت تحدي اليوم — …).
      const effLen = (re) => re.source
        .replace(/\(\^\|\[\^\\u0600-\\u06FF\]\)|\(\?!\[\\u0600-\\u06FF\]\)|\^\(\\s\*\)|\(\\s\*\)\$/g, '')
        .length;
      phrases.sort((a, b) => effLen(b[0]) - effLen(a[0]));
      return phrases;
  }
  let applying = false;
  let mo = null;
  const MO_OPTS = { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['aria-label', 'title', 'alt', 'placeholder'] };
  function apply(scopeRoot) {
    if (applying) return;
    applying = true;
    // Disconnect the observer while we mutate, so our own writes cannot
    // retrigger apply() in a 300ms loop.
    if (mo) mo.disconnect();
    try { applyInner(scopeRoot && scopeRoot.nodeType === 1 ? scopeRoot : null); } finally {
      applying = false;
      if (mo && document.body) mo.observe(document.body, MO_OPTS);
    }
  }
  let lastAppliedLang = '';
  function applyInner(scopeRoot) {
    const scoped = Boolean(scopeRoot && scopeRoot !== document.body);
    const sweepRoot = scoped ? scopeRoot : document.body;
    // v139 rerender hook: on an actual language change, dynamic
    // labels repaint in the new language (daily card, hint label,
    // retention bar, leaderboard) instead of staying stale.
    if (!scoped && lastAppliedLang && lastAppliedLang !== lang
        && window.SullamGame && window.SullamGame.rerenderDynamic) {
      try { window.SullamGame.rerenderDynamic(); } catch (e) {}
    }
    lastAppliedLang = lang;
    // Category counts are per-language; re-render BEFORE the walker
    // (v120): v119 re-rendered at the end of applyInner, after the
    // sweep, while the MutationObserver was disconnected — the fresh
    // Arabic cards were never observed and stayed Arabic in EN mode
    // until some unrelated mutation triggered another apply().
    if (!scoped && window.SullamGame && window.SullamGame.rerenderCategoryGridIfLangChanged) window.SullamGame.rerenderCategoryGridIfLangChanged();
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    const walker = document.createTreeWalker(sweepRoot, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => {
      if (isContentNode(node)) return;
      if (!originals.has(node)) originals.set(node, node.nodeValue);
      else if (lastWritten.has(node) && node.nodeValue !== lastWritten.get(node)) {
        // App relabelled this node since our last sweep: recapture
        // instead of clobbering it with the stale first capture.
        originals.set(node, node.nodeValue);
      }
      const original = originals.get(node);
      const trimmed = original.trim();
      if (['نقطة', 'نقطتين', 'نقاط', 'point', 'points'].includes(trimmed)
          && node.parentElement
          && (node.parentElement.querySelector('#score-val, #daily-done-score')
            || (node.parentElement.previousElementSibling
              && ['score-val', 'daily-done-score'].includes(node.parentElement.previousElementSibling.id)))) {
        // Score-unit label beside #score-val / #daily-done-score:
        // the number is a sibling node, so a static «نقطة» was wrong
        // for 0/2/3-10 (and 103-110) in Arabic and "1 points" in EN.
        const scoreEl = node.parentElement.querySelector('#score-val, #daily-done-score')
          || node.parentElement.previousElementSibling;
        const num = Number((scoreEl.textContent || '').replace(/[^\d.]/g, ''));
        let unitText;
        if (lang === 'en') unitText = num === 1 ? 'point' : 'points';
        else if (num === 1) unitText = 'نقطة';
        else if (num === 2) unitText = 'نقطتين';
        else {
          const mod = num % 100;
          unitText = mod === 2 ? 'نقطتين'
            : (num === 0 || (mod >= 3 && mod <= 10)) ? 'نقاط' : 'نقطة';
        }
        node.nodeValue = original.replace(trimmed, unitText);
      } else if (lang === 'en' && Object.hasOwn(EN, trimmed)) {
        node.nodeValue = original.replace(trimmed, EN[trimmed]);
      } else if (lang === 'ar') {
        if (Object.hasOwn(AR_BY_EN, trimmed)) {
          // EN-first node: canonicalise the captured original to
          // Arabic, or toggling back to EN would look up the
          // English original in the EN map, miss, and leave the
          // Arabic text behind (guest step / banner repro).
          const canonical = original.replace(trimmed, AR_BY_EN[trimmed]);
          originals.set(node, canonical);
          node.nodeValue = canonical;
        } else {
          node.nodeValue = original;
        }
      }
    });
    if (lang === 'en') {
      const walker = document.createTreeWalker(sweepRoot, NodeFilter.SHOW_TEXT);
      const phrases = cachedPhrases || (cachedPhrases = buildPhrases());
      let node;
      while ((node = walker.nextNode())) {
        if (isContentNode(node)) continue;
        let v = node.nodeValue;
        // Name-label nodes («مسجل دخول: X» / «أهلاً X»): translate
        // the prefix only, never phrase-translate the name itself.
        const named = nameLabelEn(v);
        if (named !== null) {
          if (named !== v) node.nodeValue = named;
          continue;
        }
        for (const [re, rep] of phrases) v = v.replace(re, rep);
        if (v !== node.nodeValue) node.nodeValue = v;
      }
    }
    // Record what we left every swept node as, so the next sweep
    // can tell our own translation from an app relabel (above).
    {
      const w = document.createTreeWalker(sweepRoot, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) if (!isContentNode(n)) lastWritten.set(n, n.nodeValue);
    }
    const rulesList = scoped ? null : document.querySelector('#modal-rules ul');
    if (rulesList) {
      if (!rulesList.dataset.arHtml) rulesList.dataset.arHtml = rulesList.innerHTML;
      // Complete EN rules matching the Arabic list.
      rulesList.innerHTML = lang === 'en'
        ? '<li><strong>Points:</strong> 1st (+30), 2nd (+20), places 3-10 (+10).</li>'
          + '<li><strong>Gibberish / random word:</strong> a yellow warning appears and <strong>no attempt is lost</strong>.</li>'
          + '<li><strong>Real word outside the 10:</strong> one of your 5 attempts is lost.</li>'
          + '<li><strong>Hint:</strong> reveals the first distinctive letter of a hidden answer (without the definite article) for <strong>20 points</strong>, max 3 per round.</li>'
          + '<li><strong>Golden Minute:</strong> back-to-back questions in 60 seconds; wrong answers cost no time, and difficulty rises every 10 correct answers up to its maximum, and you may skip 5 questions per run.</li>'
          + '<li><strong>Daily Challenge:</strong> verified-email players only, same question for everyone in the same language, renews daily at midnight Baghdad time.</li>'
        : rulesList.dataset.arHtml;
    }
    sweepRoot.querySelectorAll('input[type="text"], textarea').forEach((el) => {
      if (!el.hasAttribute('dir')) el.setAttribute('dir', 'auto');
    });
    const phEls = [...sweepRoot.querySelectorAll('input[placeholder], textarea[placeholder]')];
    if (scoped && sweepRoot.matches && sweepRoot.matches('input[placeholder], textarea[placeholder]')) phEls.unshift(sweepRoot);
    const phMap = { 'اكتب إجابتك هنا...': 'Type your answer...', 'اسمك...': 'Your name...', 'كلمة المرور': 'Password', 'سجل اسمك...': 'Enter your name...', 'اكتب اسمك للترتيب...': 'Your name for the leaderboard...', 'مثال: @username أو محمد': 'Example: @username or Mohammed', 'مثال: أكثر 10 أكلات شعبية عراقية': 'Example: Top 10 Iraqi dishes', 'مثال: حسب تصنيف الفيفا، أو ملاحظة لتلميح معيّن': 'Example: According to FIFA, or a hint note' };
    // Rank inputs (suggest top-10 slots) are built once with an L()
    // placeholder, so «المركز #N» / "Rank #N" must map both ways
    // from whichever language they were built/captured in.
    const phEn = (ar) => (Object.hasOwn(phMap, ar) ? phMap[ar] : null) || (Object.hasOwn(EN, ar) ? EN[ar] : null) || ar.replace(/^الإجابة #(\d+)$/, 'Answer #$1').replace(/^المركز #(\d+)$/, 'Rank #$1').replace('تگدر تكتب الإجابات هنا (كل إجابة بسطر) أو تتركه فارغ وتكتفي بفكرة السؤال...', 'Write the answers here (one per line) or leave empty with just the question idea...');
    const phAr = (ar) => Object.keys(phMap).find((k) => phMap[k] === ar) || (Object.hasOwn(AR_BY_EN, ar) ? AR_BY_EN[ar] : null) || ar.replace(/^Answer #(\d+)$/, 'الإجابة #$1').replace(/^Rank #(\d+)$/, 'المركز #$1');
    phEls.forEach((input) => {
      // Recapture when the app changed the placeholder since the
      // last sweep (current is neither the captured original nor
      // either language's rendering of it), mirroring the
      // aria-label/title recapture below — a dynamically relabelled
      // field used to snap back to its first-captured placeholder.
      const cur = input.placeholder;
      if (!input.dataset.arPlaceholder
          || (cur !== input.dataset.arPlaceholder
            && cur !== phEn(input.dataset.arPlaceholder)
            && cur !== phAr(input.dataset.arPlaceholder))) {
        input.dataset.arPlaceholder = cur;
      }
      const ar = input.dataset.arPlaceholder;
      input.placeholder = lang === 'en' ? phEn(ar) : phAr(ar);
    });
    const AVATAR_EN = { 'الطفل': 'Baby', 'التلميذ': 'Student', 'الفكرة': 'Idea', 'المستكشف': 'Explorer', 'البطل': 'Champion', 'الفارس': 'Knight', 'الساحر': 'Wizard', 'الملك الذهبي': 'Golden King' };
    const avatarUnitEn = (n) => `${n} ${Number(n) === 1 ? 'avatar point' : 'avatar points'}`;
    const avatarUnitAr = (n) => {
      const v = Number(n);
      if (v === 1) return 'نقطة أفاتار وحدة';
      if (v === 2) return 'نقطتين أفاتار';
      return `${n} ${(v >= 3 && v <= 10) ? 'نقاط' : 'نقطة'} أفاتار`;
    };
    // Arabic countPhrase token («نقطة وحدة»/«نقطتين»/«3 نقاط»/
    // «23 نقطة أفاتار») -> its number.
    const arTokenVal = (t) => {
      const num = String(t).match(/[\d.]+/);
      return num ? num[0] : (/وحدة/.test(t) ? '1' : '2');
    };
    const AR_PTS = '(?:نقطة أفاتار وحدة|نقطتين أفاتار|[\\d.]+ (?:نقاط|نقطة) أفاتار|نقطة وحدة|نقطتين|[\\d.]+ (?:نقاط|نقطة))';
    const translateAttr = (ar) => {
      if (Object.hasOwn(EN, ar)) return EN[ar];
      let m = ar.match(new RegExp(`^أفاتار (.+) — ينفتح (?:بعد|عند) (${AR_PTS})$`));
      if (m) return `${Object.hasOwn(AVATAR_EN, m[1]) ? AVATAR_EN[m[1]] : m[1]} avatar — unlocks at ${avatarUnitEn(arTokenVal(m[2]))}`;
      m = ar.match(/^أفاتار (.+)$/);
      if (m) return `${Object.hasOwn(AVATAR_EN, m[1]) ? AVATAR_EN[m[1]] : m[1]} avatar`;
      m = ar.match(/^الإجابة #(\d+)$/);
      if (m) return `Answer #${m[1]}`;
      m = ar.match(/^المركز #(\d+)$/);
      if (m) return `Rank #${m[1]}`;
      m = ar.match(new RegExp(`^(${AR_PTS})$`));
      if (m) return avatarUnitEn(arTokenVal(m[1]));
      m = ar.match(new RegExp(`^ينفتح (?:بعد|عند) (${AR_PTS})$`));
      if (m) return `Unlocks at ${avatarUnitEn(arTokenVal(m[1]))}`;
      return ar;
    };
    // img[alt] included (round7): the logo alt="سُلَّم" was never
    // translated. translateAttr only matches exact EN-map entries or
    // anchored patterns, so user/content alts (names, captions) pass
    // through unchanged; empty (decorative) alts are skipped below.
    // EN-first captured attributes (Answer #N etc.) must revert too.
    const reverseAttr = (en) => {
      // EN-first avatar picker labels (multiplayer.js): without
      // these they stayed English in Arabic mode after a toggle.
      const AV_AR = { Baby: 'الطفل', Student: 'التلميذ', Idea: 'الفكرة', Explorer: 'المستكشف', Champion: 'البطل', Knight: 'الفارس', Wizard: 'الساحر', 'Golden King': 'الملك الذهبي' };
      let m = en.match(/^(.+) avatar — unlocks at ([\d.]+) (?:avatar )?points?$/);
      if (m && Object.hasOwn(AV_AR, m[1])) return `أفاتار ${AV_AR[m[1]]} — ينفتح عند ${avatarUnitAr(m[2])}`;
      m = en.match(/^(.+) avatar$/);
      if (m && Object.hasOwn(AV_AR, m[1])) return `أفاتار ${AV_AR[m[1]]}`;
      m = en.match(/^Answer #(\d+)$/);
      if (m) return `الإجابة #${m[1]}`;
      m = en.match(/^Rank #(\d+)$/);
      if (m) return `المركز #${m[1]}`;
      m = en.match(/^([\d.]+) (?:avatar )?points?$/);
      if (m) return avatarUnitAr(m[1]);
      m = en.match(/^Unlocks at ([\d.]+) (?:avatar )?points?$/);
      if (m) return `ينفتح عند ${avatarUnitAr(m[1])}`;
      return en;
    };
    const attrEls = [...sweepRoot.querySelectorAll('[aria-label],[title],img[alt]')];
    if (scoped && sweepRoot.matches && sweepRoot.matches('[aria-label],[title],img[alt]')) attrEls.unshift(sweepRoot);
    attrEls.forEach((el) => {
      ['aria-label','title','alt'].forEach((attr) => {
        if (attr === 'alt' && el.tagName !== 'IMG') return;
        // Content titles (ladder fact = its visible text) are not UI
        // labels: sweeping them could rewrite question content.
        if (attr === 'title' && el.closest && el.closest('#ladder, .i18n-skip')) return;
        const cur = el.getAttribute(attr); if (!cur) return;
        const key = 'ar' + attr.replace('-','');
        // Recapture when the app changed the attr since the last sweep
        // (cur is neither the cached original nor its translation), so
        // a dynamically-set user/content value is never overwritten
        // with stale cached text.
        if (!el.dataset[key]
            || (cur !== el.dataset[key] && cur !== translateAttr(el.dataset[key]))) {
          el.dataset[key] = cur;
        }
        el.setAttribute(attr, lang === 'en'
          ? translateAttr(el.dataset[key])
          : (Object.hasOwn(AR_BY_EN, el.dataset[key]) ? AR_BY_EN[el.dataset[key]] : reverseAttr(el.dataset[key])));
      });
    });
    if (!scoped) document.title = lang === 'en' ? 'Sullam — Top 10 Challenge' : 'سُلَّم — تحدي العشرة الكبار';
    if (!scoped) {
      const desc = document.querySelector('meta[name="description"]');
      if (desc && desc.dataset.enDescription) {
        if (!desc.dataset.arDescription) desc.dataset.arDescription = desc.getAttribute('content') || '';
        desc.setAttribute('content', lang === 'en' ? desc.dataset.enDescription : desc.dataset.arDescription);
      }
    }
    const syncLangBtn = (el) => {
      if (!el) return;
      el.textContent = lang === 'en' ? 'عربي' : 'EN';
      el.setAttribute('lang', lang === 'en' ? 'ar' : 'en');
      el.setAttribute('aria-label', lang === 'en' ? 'التبديل إلى العربية' : 'Switch to English');
    };
    if (!scoped) {
      syncLangBtn(document.getElementById('btn-lang'));
      document.documentElement.classList.remove('i18n-pending');
    }
    // Gate labels follow every language change, incl. header toggle
    syncLangBtn(document.getElementById('gate-btn-lang'));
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
    // Leaderboard status summaries: the boards themselves are not
    // aria-live (a whole top-10 re-announced on every refresh);
    // a visually-hidden role=status line announces only the state
    // (loading / empty-or-error text / entry count).
    const lbSummary = (list, summary) => {
      if (!list || !summary) return;
      const update = () => {
        const text = (list.textContent || '').replace(/\s+/g, ' ').trim();
        let msg;
        if (!text || /جارٍ تحميل|Loading/.test(text)) {
          msg = lang === 'en' ? 'Loading leaderboard…' : 'جارٍ تحميل لوحة المتصدرين…';
        } else {
          const rows = list.querySelectorAll('li').length
            || [...list.querySelectorAll('p')].filter((el) => /^\d+\./.test(el.textContent.trim())).length;
          if (rows) {
            msg = lang === 'en'
              ? `Leaderboard updated: ${rows} ${rows === 1 ? 'entry' : 'entries'}`
              : `تحدّثت لوحة المتصدرين: ${rows === 1 ? 'نتيجة وحدة' : rows === 2 ? 'نتيجتين' : `${rows} ${(rows % 100 >= 3 && rows % 100 <= 10) ? 'نتائج' : 'نتيجة'}`}`;
          } else {
            msg = text.slice(0, 160);
          }
        }
        if (summary.textContent === msg) return;
        // Clear-then-set so a repeated identical state re-announces.
        summary.textContent = '';
        requestAnimationFrame(() => { summary.textContent = msg; });
      };
      new MutationObserver(update).observe(list, { childList: true, subtree: true, characterData: true });
      update();
    };
    lbSummary(document.getElementById('golden-leaderboard-list'),
      document.getElementById('lb-status-summary'));
    lbSummary(document.getElementById('modal-lb-body'),
      document.getElementById('modal-lb-status-summary'));
    // Re-apply when dynamic UI (login card, profile) appears.
    // Throttled (v113): full-DOM sweep at most once/sec, and only when
    // added nodes actually contain Arabic — timer/ladder churn during
    // timed play no longer re-translates the whole page ~3x/sec.
    const AR_RE = /[\u0600-\u06FF]/;
    mo = new MutationObserver((records) => {
      if (applying) return;
      if (lang !== 'en') {
        // Arabic: only the score-unit plural (نقطة/نقطتين/نقاط)
        // needs a re-sweep when the score digits change.
        const scoreRoots = records
          .filter((r) => r.type === 'characterData'
            && r.target.parentElement
            && ['score-val', 'daily-done-score'].includes(r.target.parentElement.id)
            && r.target.parentElement.parentElement)
          .map((r) => r.target.parentElement.parentElement);
        if (scoreRoots.length) apply(scoreRoots[0]);
        return;
      }
      const nodeHasArabic = (n) => {
        if (n.nodeType === 3) return AR_RE.test(n.nodeValue || '') && !isContentNode(n);
        if (!n.closest || n.closest(CONTENT_SEL)) {
          // Content containers (answers/names) are never translated;
          // a toast/dialog inside one still counts via its own record.
          if (!(n.querySelector && n.querySelector('#toast, .sd-backdrop'))) return false;
        }
        if (AR_RE.test(n.textContent || '')) return true;
        if (!n.getAttribute) return false;
        if (AR_RE.test(n.getAttribute('aria-label') || '') || AR_RE.test(n.getAttribute('title') || '') || AR_RE.test(n.getAttribute('alt') || '')) return true;
        return Boolean(n.querySelector && Array.from(n.querySelectorAll('[aria-label],[title],img[alt]'))
          .some((el) => AR_RE.test(el.getAttribute('aria-label') || '') || AR_RE.test(el.getAttribute('title') || '') || AR_RE.test(el.getAttribute('alt') || '')));
      };
      // Attribute changes (aria-label/title/alt/placeholder set
      // dynamically in Arabic) count too, not just added nodes.
      const roots = [];
      records.forEach((r) => {
        if (r.type === 'characterData') {
          const pid = r.target.parentElement && r.target.parentElement.id;
          if ((pid === 'score-val' || pid === 'daily-done-score')
              && r.target.parentElement.parentElement) {
            // Digit-only change: re-sweep so نقطة flips point/points.
            roots.push(r.target.parentElement.parentElement);
          } else if (AR_RE.test(r.target.nodeValue || '') && !isContentNode(r.target)
              && r.target.parentElement) roots.push(r.target.parentElement);
        } else if (r.type === 'attributes') {
          const v = r.target.getAttribute && r.target.getAttribute(r.attributeName);
          if (v && AR_RE.test(v) && !(r.target.closest && r.target.closest(CONTENT_SEL))) {
            roots.push(r.target);
          }
        } else {
          Array.from(r.addedNodes).forEach((n) => {
            if (nodeHasArabic(n)) roots.push(n.nodeType === 1 ? n : n.parentElement);
          });
        }
      });
      const uniqRoots = [...new Set(roots.filter(Boolean))];
      if (!uniqRoots.length) return;
      // One common subtree when possible; many scattered roots
      // fall back to a full sweep (cheaper than N scoped walks).
      const scope = uniqRoots.length === 1 ? uniqRoots[0] : null;
      // Translate NOW, inside the MutationObserver microtask — before
      // the next paint and before a live region (#toast role=status)
      // announces. The old 300-1000ms throttle showed/announced the
      // Arabic first and could spend half a 2s toast untranslated.
      // apply() disconnects the observer while it writes, so this
      // cannot self-retrigger; timer/digit churn has no Arabic and
      // never reaches here.
      apply(scope);
    });
    mo.observe(document.body, MO_OPTS);
  }

  // Cross-tab language sync (storage fires only in OTHER tabs).
  window.addEventListener('storage', (e) => {
    if (e.key !== 'sullam_lang') return;
    const next = e.newValue === 'en' ? 'en' : 'ar';
    if (next === lang) return;
    lang = next;
    apply();
  });

  window.SullamI18n = {
    getLang: () => lang,
    // Write-time translation for dynamic strings (toasts/dialogs):
    // callers should pass text through this BEFORE inserting it into
    // a live region, instead of relying on the observer sweep.
    translate: (text) => {
      if (lang !== 'en' || !text) return text;
      const trimmed = String(text).trim();
      return Object.hasOwn(EN, trimmed) ? String(text).replace(trimmed, EN[trimmed]) : text;
    },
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
