/* Sullam privacy & terms page (v141).
   Language follows the game's saved choice (sullam_lang: ar|en);
   the toggle here updates the same key so the game opens in it too.
   Text is built with DOM nodes (no innerHTML) under the site CSP. */
(function () {
  'use strict';

  var CONTENT = {
    ar: {
      title: 'سُلَّم — الخصوصية والشروط | Sullam',
      home: '→ الرجوع للعبة',
      toggle: 'EN',
      updated: 'آخر تحديث: 31 كانون الأول 2026',
      sections: [
        { h: 'سياسة الخصوصية', blocks: [
          { h: '1. من نحن', p: '«سُلَّم» لعبة قوائم وتخمين من إعداد Ayadiino. توضّح هذه الصفحة البيانات التي نجمعها عند لعبك، ولماذا نجمعها، وكيف نتعامل معها.' },
          { h: '2. البيانات التي نجمعها', ul: [
            'بيانات الحساب: البريد الإلكتروني وكلمة المرور (تُحفظ كلمة المرور على شكل بصمة تجزئة (hash) لدى مزوّد خدمة تسجيل الدخول، ولا نراها ولا نخزّنها بأنفسنا)، واسم المستخدم الذي تختاره.',
            'بيانات اللعب: نقاطك ونتائج جولاتك وسلسلة أيام لعبك وإنجازاتك وموضعك في لوحات المتصدرين. أثناء الجولة تُحفظ على الخادم أيضاً تخميناتك بصيغتها المُطبَّعة وحالة المحاولات والتلميحات ومعرّفات الأسئلة (ومنها الأسئلة التي رأيتها مؤخراً) ومعرّف حسابك، لتشغيل الجولة والتحقق من نتيجتها.',
            'بيانات الملف: طريقة تسجيل الدخول، وصورة الحساب أو الأفاتار إن وجدت، ووقت آخر ظهور أو نشاط (يُحدَّث عند استعادة جلستك ومزامنة ملفك، لا عند تسجيل الدخول الصريح فقط).',
            'اللعب كضيف: اسم مستخدم تختاره ومعرّف حساب مجهول مؤقت، من دون بريد إلكتروني.',
            'اقتراحات الأسئلة التي ترسلها من داخل اللعبة إن اخترت إرسالها، مرتبطة بمعرّف حسابك وبأي اسم أو ملاحظة تكتبها فيها.',
            'بيانات محلية على جهازك فقط تُحفظ في متصفحك: اللغة والمظهر والصوت وتقدّمك المحلي، والاسم الاختياري الذي تكتبه مع اقتراح سؤال (يُتذكَّر على الجهاز)، ومؤقّت منع تكرار رسائل البريد الذي يحفظ بصمة تجزئة (hash) لبريدك الإلكتروني لطلبات إعادة تعيين كلمة المرور أو لمعرّف حسابك لرسائل التأكيد مع وقت الطلب — لا البريد نفسه — ويُحذف تلقائياً بعد انتهاء مدته عند طلب رسالة لاحق. كما يُحفظ رمز رابط التأكيد أو إعادة التعيين مؤقتاً في تخزين جلسة التبويب لمدة تصل إلى 15 دقيقة لإتمام العملية.',
            'جلسة تسجيل دخول محفوظة: يبقيك Firebase Auth مسجّلاً للدخول بين الزيارات وإعادة تشغيل المتصفح، بحفظ بيانات ورموز الجلسة في تخزين متصفحك على جهازك (لا كلمة المرور نفسها). من يصل إلى جهازك أو ملف متصفحك غير المقفل قد يصل إلى حسابك؛ سجّل الخروج أو امسح بيانات الموقع لإزالتها، وقد تنتهي الجلسة أو تُلغى من المزوّد.',
            'حالة جولات محلية على جهازك: سجل الجولة الجارية (الفردية/الدقيقة الذهبية) ويشمل معرّف حسابك ونمط اللعب ومعرّف الجولة وفئتها ووقت انتهائها وآخر نشاط ونقاط الخبرة المحسوبة، لاستئنافها بعد تحديث الصفحة، ويُمسح عند انتهاء الجولة أو تجاهلها أو انتهاء صلاحيته؛ وقائمة بمعرّفات آخر 1000 سؤال رأيته على الجهاز لتقليل التكرار. وإذا تعذّر تسجيل نتيجة أو انقطع، تُحفظ محلياً نتيجة معلّقة تشمل رمز نتيجة صادراً عن الخادم ومعرّف حسابك ونمط اللعب والنقاط ومعرّفات الجولة/النافذة ووقت الحفظ (وقد يشمل سجل تحدي اليوم المحلي رمز نتيجته أيضاً)، وتُعاد محاولة إرسالها إلى خدمة التحقق عند عودة الاتصال أو تسجيل الدخول، وتُمسح عند نجاح التسجيل أو تجاهل النتيجة أو بعد 7 أيام كحد أقصى.',
            'ذاكرة عامل الخدمة (Service Worker): يخزّن متصفحك نسخاً من ملفات اللعبة العامة (الصفحات وملفات CSS/JavaScript وملف التطبيق والأيقونات والأفاتارات) في Cache Storage ليعمل الموقع أسرع ودون اتصال أحياناً وليُحدَّث عند صدور نسخة جديدة. لا يخزّن عامل الخدمة بيانات حسابك أو لعبك أو ردود واجهات Firebase/التحقق، وتبقى النسخ حتى يستبدلها تحديث أو تمسح بيانات الموقع.'
          ] },
          { h: '3. كيف نستخدم بياناتك', ul: [
            'تشغيل حسابك وحفظ نقاطك وتقدّمك بين الأجهزة.',
            'عرض اسم المستخدم والنقاط في لوحات المتصدرين العامة داخل اللعبة. تنبيه: صفوف اللوحات قابلة للقراءة علناً عبر الإنترنت حتى من دون تسجيل دخول، وتشمل معرّف الحساب ووقت تسجيل النتيجة وأعداد اللعب والسلسلة. أما سجل اسم مستخدم بعينه (ربط الاسم بمعرّف الحساب) فلا يقرأه إلا حساب مسجّل الدخول، بما فيه حساب الضيف، ولا يستطيع الزائر غير المسجّل قراءته أو تعداد الأسماء.',
            'إرسال رسائل تأكيد البريد الإلكتروني وإعادة تعيين كلمة المرور عند طلبك.',
            'حماية اللعبة من الغش والإساءة، ومراجعة اقتراحات الأسئلة.',
            'لا نبيع بياناتك، ولا نستخدمها للإعلانات، ولا نشاركها لأغراض تسويقية.'
          ] },
          { h: '4. مزوّدو الخدمة', p: 'نعتمد على مزوّدين تقنيين لتشغيل اللعبة، أبرزهم Google Firebase (تسجيل الدخول وقاعدة البيانات) وCloudflare (استضافة الموقع والتحقق من النتائج). يعالج هؤلاء البيانات نيابةً عنا بالقدر اللازم لتشغيل الخدمة، وتخضع معالجتهم لسياسات الخصوصية الخاصة بهم. خدمة التحقق من النتائج على Cloudflare تستلم عنوان IP الخاص بك وتعالجه لتحديد معدّل الطلبات ومنع إساءة الاستخدام: يُحتفظ بالعنوان كما هو مؤقتاً في ذاكرة الخدمة كمفتاح لحدود المعدّل مع أوقات الطلبات لنافذة الحد (دقيقة واحدة)، وقد يبقى في الذاكرة حتى يُنظَّف أو يُستبدل، ولا يُكتب في تخزين دائم بهذه الصورة. أما حدود المعدّل الدائمة لبعض الطلبات (مثل اقتراحات الأسئلة وحجز اسم المستخدم) وهوية جولات الضيف من دون رمز دخول فتستخدم بصمة تجزئة (HMAC) من العنوان بدلاً منه. كما تُحمَّل خطوط Google Fonts من خوادم Google، ما يكشف عنوان IP ومتصفحك لها. قد تُعالج بياناتك على خوادم خارج بلدك. وقد تُنشئ Cloudflare وGoogle/Firebase سجلات تشغيلية وأمنية عند معالجة الطلبات (قد تشمل عنوان IP ووقت الطلب وعنوانه وبيانات المتصفح/الجهاز وحالة الاستجابة أو الخطأ ومعرّفات حساب أو طلب عند الاقتضاء) لتشغيل الخدمة وتأمينها وتصحيح الأعطال ومنع الإساءة، وتُحتفظ بها وفق سياسات المزوّدين وإعداداتهم ولا نتحكم بمدتها الدقيقة. كما قد يحمّل مساعد Firebase Auth سكربتاً أو إطاراً من apis.google.com (ومعالج الدخول من نطاق firebaseapp.com)، وإن كانت لحسابك صورة ملف Google فقد تُحمَّل من نطاق *.googleusercontent.com؛ تكشف هذه الطلبات عنوان IP ومتصفحك/جهازك ووقت الطلب لـGoogle.' },
          { h: '5. مدة الاحتفاظ والحذف', p: 'نحتفظ ببيانات حسابك ما دام حسابك قائماً. حالة الجولة غير المنتهية تُحذف بعد انتهائها بساعتين تقريباً، وحالة الجولة المنتهية تُحتفظ بها حتى 7 أيام بعد انتهائها ثم تُحذف تلقائياً. يمكنك طلب حذف بيانات لعبك المرتبطة بحسابك بالتواصل مع صاحب اللعبة عبر قناة Ayadiino، وسنحذفها خلال مدة معقولة؛ لكن أداة الحذف الحالية لا تحذف حساب تسجيل الدخول نفسه لدى مزوّد الدخول (Firebase Auth)، فقد تبقى بيانات اعتماد الدخول (البريد وبصمة كلمة المرور) ويظل تسجيل الدخول ممكناً بملف جديد فارغ، وقد تبقى أيضاً سجلات محدودة لمنع إساءة الاستخدام أو الامتثال لالتزام قانوني، منها سجل منع رجوع الحساب المحذوف وسجل الحظر الدائم إن وجد وفهرس ربط اسم المستخدم بمعرّف الحساب، ونسخ احتياطية سبق تصديرها من اقتراحات الأسئلة قد تحتوي على اقتراحاتك واسمك أو ملاحظتك ومعرّف حسابك حتى تُحذف تلك النسخ. تسجيل خروج الضيف الطوعي يحاول حذف حساب الضيف وبيانات ملفه وحجز اسمه وبياناته المحلية على الجهاز وينهي نقاطه، لكنه ليس حذفاً مضموناً بالكامل: قد تبقى إحصاءات لعب مجردة من الاسم وصفوف لوحات قديمة قد تحمل اسمك السابق ونقاطك واقتراحات أسئلة أرسلتها وفهرس ربط الاسم، كلها مرتبطة بمعرّف مجهول، وإذا تعذّر حذف الحساب أو الملف أو تحرير الاسم فقد يبقى أيٌّ منها محجوزاً؛ وعند تسجيل الخروج القسري بسبب الحظر لا يُحذف حساب الضيف ولا ملفه ولا حجزه. لاحظ نتيجة رسالة تسجيل الخروج وتواصل مع صاحب اللعبة إن أردت متابعة الحذف. حسابات الضيف القديمة برمز PIN استثناء: تسجيل الخروج منها لا ينهي الحساب ولا النقاط ولا يحرر الاسم، وتقدر ترجع برمزك.' },
          { h: '6. حقوقك', p: 'يحق لك طلب الاطّلاع على بياناتك أو تصحيح اسم المستخدم أو حذف حسابك. اسم المستخدم ونقاطك ظاهرة للاعبين الآخرين في لوحات المتصدرين، فاختر اسماً لا يكشف هويتك إن رغبت بذلك.' },
          { h: '7. الأطفال', p: 'اللعبة موجّهة لجمهور عام. إن كنت دون السن القانونية في بلدك، فاستخدم اللعبة بموافقة وليّ أمرك، ولا تشارك بيانات شخصية في اسم المستخدم أو الاقتراحات.' },
          { h: '8. الأمان', p: 'نتخذ إجراءات تقنية معقولة لحماية البيانات، منها التحقق من النتائج على الخادم وتقييد الوصول إلى قاعدة البيانات. لا توجد وسيلة نقل أو تخزين آمنة بنسبة 100%، لذا حافظ على سرية كلمة مرورك ولا تشاركها مع أحد.' }
        ] },
        { h: 'شروط الاستخدام', blocks: [
          { h: '1. قبول الشروط', p: 'باستخدامك «سُلَّم» فأنت توافق على هذه الشروط وسياسة الخصوصية أعلاه. إن لم توافق، فتوقّف عن استخدام اللعبة.' },
          { h: '2. الحساب', ul: [
            'أنت مسؤول عن نشاط حسابك وعن الحفاظ على سرية كلمة المرور.',
            'تحدي اليوم ولوحات المتصدرين تتطلب بريداً إلكترونياً مؤكداً.',
            'اللعب كضيف متاح للعب الفردي والدقيقة الذهبية، وقد تُفقد نقاط الضيف عند تسجيل الخروج أو مسح بيانات المتصفح (حسابات الضيف القديمة برمز PIN تبقى وتقدر ترجع برمزك).'
          ] },
          { h: '3. اللعب النزيه', ul: [
            'يُمنع الغش بكل صوره: التلاعب بالنقاط أو النتائج، واستغلال الثغرات، واستخدام أدوات آلية أو حسابات متعددة للتحايل على حدود اللعب أو لوحات المتصدرين.',
            'يُمنع اختيار أسماء مستخدمين مسيئة أو منتحلة لشخصية الغير أو مخالفة للقانون.',
            'يحق لنا حذف النتائج المخالفة وحظر الحساب المخالف، مؤقتاً أو نهائياً، من دون إشعار مسبق عند الإساءة الواضحة.'
          ] },
          { h: '4. المحتوى والأسئلة', p: 'أسئلة اللعبة وقوائمها اجتهادية وقد تتغير ترتيباتها بمرور الوقت، ولا نضمن خلوّها الكامل من الخطأ. بإرسالك اقتراح سؤال فأنت تمنحنا حق استخدامه وتعديله داخل اللعبة من دون مقابل. جميع حقوق اللعبة وتصميمها ومحتواها محفوظة لصاحبها.' },
          { h: '5. توفّر الخدمة والتغييرات', p: 'قد تتوقف اللعبة مؤقتاً للصيانة أو لأسباب خارجة عن إرادتنا، وقد نعدّل المزايا أو قواعد النقاط أو هذه الشروط. سنحدّث تاريخ هذه الصفحة عند إجراء تغيير جوهري، واستمرارك في اللعب بعد التحديث يعني قبولك به.' },
          { h: '6. حدود المسؤولية', p: 'تُقدَّم اللعبة «كما هي» من دون ضمانات. لا نتحمل مسؤولية فقدان النقاط أو تقدّم اللعب الناتج عن أعطال تقنية أو مسح بيانات جهازك أو إغلاق حساب مخالف.' },
          { h: '7. التواصل', p: 'لأي استفسار عن الخصوصية أو الشروط أو طلب حذف حساب، تواصل مع صاحب اللعبة عبر قناة Ayadiino على يوتيوب (الرابط أسفل هذه الصفحة). ابدأ بتعليق عام يذكر اسم المستخدم فقط وطلبك، ولا تنشر بريدك الإلكتروني أو كلمة مرورك في تعليق عام أبداً. قد نطلب تحققاً إضافياً من الهوية قبل حذف أي حساب، وإذا تعذّر التحقق بأمان فقد لا نتمكن من تنفيذ الحذف.' }
        ] }
      ]
    },
    en: {
      title: 'Sullam — Privacy & Terms | Sullam',
      home: '← Back to the game',
      toggle: 'عربي',
      updated: 'Last updated: 31 December 2026',
      sections: [
        { h: 'Privacy Policy', blocks: [
          { h: '1. Who we are', p: 'Sullam is a list-guessing game by Ayadiino. This page explains what data we collect when you play, why we collect it, and how we handle it.' },
          { h: '2. Data we collect', ul: [
            'Account data: your email address and password (your password is stored as a cryptographic hash by the sign-in provider; we never see or store it ourselves), and the username you choose.',
            'Gameplay data: your scores, round results, play streak, achievements, and leaderboard positions. During a round, your guesses in canonical (normalised) form, attempt and hint state, question IDs (including recently seen questions), and your account ID are also stored server-side to run the round and verify its result.',
            'Profile data: your sign-in method, account photo or avatar if any, and last-seen / last-active time (updated when your session is restored and your profile syncs, not only on an explicit sign-in).',
            'Guest play: a username you choose and a temporary anonymous account ID, with no email address.',
            'Question suggestions you choose to send from inside the game, linked to your account ID and any name or note you include.',
            'Data stored locally on your device only, kept in your browser: language, theme, sound and local progress; the optional name you enter with a question suggestion (remembered on the device); and a mail anti-repeat cooldown timer keyed by a hash of your email address for password-reset requests, or of your account ID for verification mail, with the request time — not the address itself — which is pruned automatically after it expires when a later mail request is made. The one-time code from a verification or password-reset link is also kept temporarily in tab session storage for up to 15 minutes to complete that flow.',
            'Persisted sign-in session: Firebase Auth keeps you signed in between visits and browser restarts by storing session credentials/tokens in your browser storage on your device (not your password itself). Anyone with access to your unlocked device or browser profile may be able to access your account; sign out or clear the site data to remove it, and the session may also expire or be revoked by the provider.',
            'Local round state on your device: an active-round record (solo/Golden Minute) containing your account ID, game mode, round ID and category, expiry and last-activity times, and XP credited, so the round can resume after a page refresh; it is cleared when the round finishes, is discarded, or expires. A list of the IDs of the last 1,000 questions seen on the device is also kept to reduce repeats. If recording a result fails or is interrupted, a pending result is stored locally including a server-issued result token, your account ID, game mode, score, round/window IDs, and save time (the local Daily Challenge record may also hold its result token); it is retried to the verification service when you reconnect or sign in, and is cleared on successful recording, on discard, or after at most 7 days.',
            'Service-worker cache: your browser stores copies of the game\u2019s public files (pages, CSS/JavaScript, the app manifest, icons, and avatars) in Cache Storage so the site loads faster, can work offline at times, and updates when a new version is released. The service worker does not store your account or gameplay data or Firebase/verification API responses, and the copies remain until an update replaces them or you clear the site data.'
          ] },
          { h: '3. How we use your data', ul: [
            'To run your account and keep your scores and progress across devices.',
            'To show your username and scores on the public in-game leaderboards. Note: leaderboard rows are publicly readable online even without signing in, including account ID, result timestamps, and play/streak counts. An individual username record (the name-to-account-ID mapping), however, is readable only by a signed-in account, including a guest account; unauthenticated visitors cannot read it or enumerate usernames.',
            'To send email-verification and password-reset messages when you request them.',
            'To protect the game from cheating and abuse, and to review question suggestions.',
            'We do not sell your data, use it for advertising, or share it for marketing.'
          ] },
          { h: '4. Service providers', p: 'We rely on technical providers to run the game, mainly Google Firebase (sign-in and database) and Cloudflare (site hosting and result verification). They process data on our behalf only as needed to operate the service, under their own privacy policies. The result-verification service on Cloudflare receives your IP address and processes it for rate limiting and abuse prevention: the raw address is held transiently in the service\u2019s memory as a rate-limit key with request timestamps for the limit window (one minute), may linger in memory until pruned or evicted, and is not written to durable storage in that form. Durable rate limits for some requests (such as question suggestions and username claims) and the identity of tokenless guest rounds instead use an HMAC hash of the address. Google Fonts are also loaded from Google servers, which reveals your IP address and browser to Google. Your data may be processed on servers outside your country. Cloudflare and Google/Firebase may also generate operational and security logs when processing requests (which may include IP address, request time and URL, browser/device information, response or error status, and account or request identifiers where applicable) to operate and secure the service, debug faults, and prevent abuse; these are retained under the providers\u2019 own policies and settings, and we do not control their exact retention period. The Firebase Auth helper may also load a script or frame from apis.google.com (and the sign-in handler from a firebaseapp.com domain), and if your account has a Google profile photo it may be loaded from a *.googleusercontent.com domain; those requests reveal your IP address, browser/device, and request time to Google.' },
          { h: '5. Retention and deletion', p: 'We keep your account data for as long as your account exists. Unfinished round state is deleted about 2 hours after the round expires, and finished round state is kept for up to 7 days after it finishes and then deleted automatically. You may request deletion of the gameplay data associated with your account by contacting the game owner via the Ayadiino channel, and we will delete it within a reasonable time; however, the current deletion tool does not delete the sign-in account itself with the sign-in provider (Firebase Auth), so the sign-in credential (email and password hash) may remain and signing back in with a fresh empty profile may remain possible. Limited records may also remain where needed to prevent abuse or meet a legal obligation, including a deleted-account tombstone, a permanent ban record if any, and the username-to-account-ID owner index; previously exported backups of question suggestions may contain your suggestions, name or note, and account ID until those copies are deleted. Voluntary guest sign-out attempts to delete the guest account, its profile data, username claim, and local data on the device, and ends its scoring, but it is not a guaranteed complete wipe: nameless gameplay statistics, old leaderboard rows that may carry your former username and score, question suggestions you sent, and the username-owner index may remain linked to an anonymous ID, and if account/profile deletion or name release fails, any of those may stay reserved. On a forced sign-out due to a ban, the guest account, profile, and claim are not deleted. Note the sign-out message outcome and contact the game owner if you want deletion followed up. Legacy guest-PIN accounts are an exception: signing out of one does not end the account or points or release the username, and you can sign back in with your code.' },
          { h: '6. Your rights', p: 'You may request access to your data, correction of your username, or deletion of your account. Your username and scores are visible to other players on the leaderboards, so choose a name that does not identify you if you prefer.' },
          { h: '7. Children', p: 'The game is intended for a general audience. If you are under the legal age in your country, use the game with a parent or guardian\u2019s permission and do not share personal data in your username or suggestions.' },
          { h: '8. Security', p: 'We take reasonable technical measures to protect data, including server-side result verification and restricted database access. No method of transmission or storage is 100% secure, so keep your password secret and never share it.' }
        ] },
        { h: 'Terms of Use', blocks: [
          { h: '1. Accepting these terms', p: 'By using Sullam you agree to these terms and the privacy policy above. If you do not agree, please stop using the game.' },
          { h: '2. Your account', ul: [
            'You are responsible for activity on your account and for keeping your password secret.',
            'The Daily Challenge and leaderboards require a verified email address.',
            'Guest play covers solo mode and the Golden Minute; guest scores may be lost when you sign out or clear your browser data (legacy guest-PIN accounts persist and can sign back in with their code).'
          ] },
          { h: '3. Fair play', ul: [
            'Cheating in any form is prohibited: manipulating scores or results, exploiting bugs, or using automated tools or multiple accounts to bypass play limits or leaderboards.',
            'Offensive usernames, impersonation, and unlawful names are prohibited.',
            'We may remove violating results and suspend or permanently ban violating accounts, without prior notice in clear cases of abuse.'
          ] },
          { h: '4. Content and questions', p: 'The game\u2019s questions and ranked lists are best-effort and rankings may change over time; we do not guarantee they are completely error-free. By submitting a question suggestion you grant us the right to use and edit it in the game without payment. All rights in the game, its design, and its content belong to its owner.' },
          { h: '5. Availability and changes', p: 'The game may be temporarily unavailable for maintenance or reasons beyond our control, and we may change features, scoring rules, or these terms. We will update the date on this page for material changes, and continuing to play after an update means you accept it.' },
          { h: '6. Limitation of liability', p: 'The game is provided \u201cas is\u201d without warranties. We are not liable for lost scores or progress caused by technical failures, clearing your device data, or closure of a violating account.' },
          { h: '7. Contact', p: 'For privacy or terms questions, or to request account deletion, contact the game owner via the Ayadiino YouTube channel (link below). Start with a public comment giving only your username and your request; never post your email address or password in a public comment. We may ask for further identity verification before deleting any account, and if we cannot verify safely we may be unable to carry out the deletion.' }
        ] }
      ]
    }
  };

  function getLang() {
    try { return localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar'; }
    catch (e) { return 'ar'; }
  }
  // Track the rendered language in a variable: if localStorage is
  // blocked/full, re-reading it on toggle never flips (setItem threw,
  // getLang() keeps returning the old value, toggle gets stuck).
  var currentLang = getLang();

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function render(lang) {
    currentLang = lang;
    var c = CONTENT[lang];
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    document.title = c.title;
    var desc = document.querySelector('meta[name="description"]');
    if (desc && desc.dataset.enDescription) {
      if (!desc.dataset.arDescription) desc.dataset.arDescription = desc.getAttribute('content') || '';
      desc.setAttribute('content', lang === 'en' ? desc.dataset.enDescription : desc.dataset.arDescription);
    }
    document.getElementById('privacy-home').textContent = c.home;
    var langBtn = document.getElementById('privacy-lang');
    langBtn.textContent = c.toggle;
    // Button label is in the TARGET language: tag it so screen
    // readers pronounce it correctly, with a descriptive name.
    langBtn.lang = lang === 'en' ? 'ar' : 'en';
    langBtn.setAttribute('aria-label', lang === 'en' ? 'التبديل إلى العربية' : 'Switch to English');
    document.getElementById('privacy-updated').textContent = c.updated;
    var pTitle = document.getElementById('privacy-title');
    if (pTitle) pTitle.textContent = lang === 'en' ? 'Sullam — Privacy & Terms' : 'سُلَّم — الخصوصية والشروط';
    var contact = document.getElementById('privacy-contact');
    if (contact) contact.textContent = lang === 'en' ? 'Ayadiino on YouTube' : 'قناة Ayadiino على يوتيوب';
    var pLogo = document.getElementById('privacy-logo');
    if (pLogo) pLogo.alt = lang === 'en' ? 'Sullam' : 'سُلَّم';

    var root = document.getElementById('privacy-content');
    root.textContent = '';
    c.sections.forEach(function (section, si) {
      var h2 = el('h2', 'font-hand text-3xl font-bold text-[var(--ink)] ' + (si ? 'mt-8' : ''), section.h);
      root.appendChild(h2);
      section.blocks.forEach(function (block) {
        root.appendChild(el('h3', 'font-bold text-[var(--ink)] mt-5 mb-1.5', block.h));
        if (block.p) root.appendChild(el('p', '', block.p));
        if (block.ul) {
          var ul = el('ul', 'list-disc list-inside space-y-1.5');
          block.ul.forEach(function (item) { ul.appendChild(el('li', '', item)); });
          root.appendChild(ul);
        }
      });
    });
  }

  // Cross-tab: theme-init flips lang/dir on sullam_lang change;
  // re-render content too or it stays in the old language (a53/a58/a90).
  window.addEventListener('storage', function (e) {
    if (e.key === 'sullam_lang') render(getLang());
  });

  document.addEventListener('DOMContentLoaded', function () {
    render(currentLang);
    document.documentElement.classList.remove('i18n-pending');
    document.getElementById('privacy-lang').addEventListener('click', function () {
      var next = currentLang === 'en' ? 'ar' : 'en';
      try { localStorage.setItem('sullam_lang', next); } catch (e) {}
      render(next);
    });
  });
})();
