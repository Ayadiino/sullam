/* Sullam privacy & terms page (v141).
   Language follows the game's saved choice (sullam_lang: ar|en);
   the toggle here updates the same key so the game opens in it too.
   Text is built with DOM nodes (no innerHTML) under the site CSP. */
(function () {
  'use strict';

  var CONTENT = {
    ar: {
      title: 'سُلَّم — الخصوصية والشروط',
      home: '← الرجوع للعبة',
      toggle: 'EN',
      updated: 'آخر تحديث: 31 كانون الأول 2026',
      sections: [
        { h: 'سياسة الخصوصية', blocks: [
          { h: '1. من نحن', p: '«سُلَّم» لعبة قوائم وتخمين من إعداد Ayadiino. توضّح هذه الصفحة البيانات التي نجمعها عند لعبك، ولماذا نجمعها، وكيف نتعامل معها.' },
          { h: '2. البيانات التي نجمعها', ul: [
            'بيانات الحساب: البريد الإلكتروني وكلمة المرور (تُحفظ كلمة المرور مشفّرة لدى مزوّد خدمة تسجيل الدخول، ولا نراها ولا نخزّنها بأنفسنا)، واسم المستخدم الذي تختاره.',
            'بيانات اللعب: نقاطك ونتائج جولاتك وسلسلة أيام لعبك وإنجازاتك وموضعك في لوحات المتصدرين.',
            'اللعب كضيف: اسم مستخدم تختاره ومعرّف حساب مجهول مؤقت، من دون بريد إلكتروني.',
            'اقتراحات الأسئلة التي ترسلها من داخل اللعبة إن اخترت إرسالها.',
            'إعدادات محلية على جهازك فقط (اللغة والمظهر والصوت وتقدّمك المحلي)، وتُحفظ في متصفحك ولا تُرسل إلينا إلا ما يلزم لتشغيل حسابك ونقاطك.'
          ] },
          { h: '3. كيف نستخدم بياناتك', ul: [
            'تشغيل حسابك وحفظ نقاطك وتقدّمك بين الأجهزة.',
            'عرض اسم المستخدم والنقاط في لوحات المتصدرين العامة داخل اللعبة.',
            'إرسال رسائل تأكيد البريد الإلكتروني وإعادة تعيين كلمة المرور عند طلبك.',
            'حماية اللعبة من الغش والإساءة، ومراجعة اقتراحات الأسئلة.',
            'لا نبيع بياناتك، ولا نستخدمها للإعلانات، ولا نشاركها لأغراض تسويقية.'
          ] },
          { h: '4. مزوّدو الخدمة', p: 'نعتمد على مزوّدين تقنيين لتشغيل اللعبة، أبرزهم Google Firebase (تسجيل الدخول وقاعدة البيانات) وCloudflare (استضافة الموقع والتحقق من النتائج). يعالج هؤلاء البيانات نيابةً عنا بالقدر اللازم لتشغيل الخدمة، وتخضع معالجتهم لسياسات الخصوصية الخاصة بهم. قد تُعالج بياناتك على خوادم خارج بلدك.' },
          { h: '5. مدة الاحتفاظ والحذف', p: 'نحتفظ ببيانات حسابك ما دام حسابك قائماً. يمكنك طلب حذف حسابك وبياناتك المرتبطة به بالتواصل مع صاحب اللعبة عبر قناة Ayadiino، وسنحذفها خلال مدة معقولة، مع إمكانية الاحتفاظ بسجلات محدودة عند الحاجة لمنع إساءة الاستخدام أو الامتثال لالتزام قانوني. حذف حساب الضيف يتم بتسجيل الخروج، وينهي نقاطه.' },
          { h: '6. حقوقك', p: 'يحق لك طلب الاطّلاع على بياناتك أو تصحيح اسم المستخدم أو حذف حسابك. اسم المستخدم ونقاطك ظاهرة للاعبين الآخرين في لوحات المتصدرين، فاختر اسماً لا يكشف هويتك إن رغبت بذلك.' },
          { h: '7. الأطفال', p: 'اللعبة موجّهة لجمهور عام. إن كنت دون السن القانونية في بلدك، فاستخدم اللعبة بموافقة وليّ أمرك، ولا تشارك بيانات شخصية في اسم المستخدم أو الاقتراحات.' },
          { h: '8. الأمان', p: 'نتخذ إجراءات تقنية معقولة لحماية البيانات، منها التحقق من النتائج على الخادم وتقييد الوصول إلى قاعدة البيانات. لا توجد وسيلة نقل أو تخزين آمنة بنسبة 100%، لذا حافظ على سرية كلمة مرورك ولا تشاركها مع أحد.' }
        ] },
        { h: 'شروط الاستخدام', blocks: [
          { h: '1. قبول الشروط', p: 'باستخدامك «سُلَّم» فأنت توافق على هذه الشروط وسياسة الخصوصية أعلاه. إن لم توافق، فتوقّف عن استخدام اللعبة.' },
          { h: '2. الحساب', ul: [
            'أنت مسؤول عن نشاط حسابك وعن الحفاظ على سرية كلمة المرور.',
            'تحدي اليوم ولوحات المتصدرين تتطلب بريداً إلكترونياً مؤكداً.',
            'اللعب كضيف متاح للعب الفردي والدقيقة الذهبية، وقد تُفقد نقاط الضيف عند تسجيل الخروج أو مسح بيانات المتصفح.'
          ] },
          { h: '3. اللعب النزيه', ul: [
            'يُمنع الغش بكل صوره: التلاعب بالنقاط أو النتائج، واستغلال الثغرات، واستخدام أدوات آلية أو حسابات متعددة للتحايل على حدود اللعب أو لوحات المتصدرين.',
            'يُمنع اختيار أسماء مستخدمين مسيئة أو منتحلة لشخصية الغير أو مخالفة للقانون.',
            'يحق لنا حذف النتائج المخالفة وحظر الحساب المخالف، مؤقتاً أو نهائياً، من دون إشعار مسبق عند الإساءة الواضحة.'
          ] },
          { h: '4. المحتوى والأسئلة', p: 'أسئلة اللعبة وقوائمها اجتهادية وقد تتغير ترتيباتها بمرور الوقت، ولا نضمن خلوّها الكامل من الخطأ. بإرسالك اقتراح سؤال فأنت تمنحنا حق استخدامه وتعديله داخل اللعبة من دون مقابل. جميع حقوق اللعبة وتصميمها ومحتواها محفوظة لصاحبها.' },
          { h: '5. توفّر الخدمة والتغييرات', p: 'قد تتوقف اللعبة مؤقتاً للصيانة أو لأسباب خارجة عن إرادتنا، وقد نعدّل المزايا أو قواعد النقاط أو هذه الشروط. سنحدّث تاريخ هذه الصفحة عند إجراء تغيير جوهري، واستمرارك في اللعب بعد التحديث يعني قبولك به.' },
          { h: '6. حدود المسؤولية', p: 'تُقدَّم اللعبة «كما هي» من دون ضمانات. لا نتحمل مسؤولية فقدان النقاط أو تقدّم اللعب الناتج عن أعطال تقنية أو مسح بيانات جهازك أو إغلاق حساب مخالف.' },
          { h: '7. التواصل', p: 'لأي استفسار عن الخصوصية أو الشروط أو طلب حذف حساب، تواصل مع صاحب اللعبة عبر قناة Ayadiino على يوتيوب.' }
        ] }
      ]
    },
    en: {
      title: 'Sullam — Privacy & Terms',
      home: '← Back to the game',
      toggle: 'عربي',
      updated: 'Last updated: 31 December 2026',
      sections: [
        { h: 'Privacy Policy', blocks: [
          { h: '1. Who we are', p: 'Sullam is a list-guessing game by Ayadiino. This page explains what data we collect when you play, why we collect it, and how we handle it.' },
          { h: '2. Data we collect', ul: [
            'Account data: your email address and password (your password is stored encrypted by the sign-in provider; we never see or store it ourselves), and the username you choose.',
            'Gameplay data: your scores, round results, play streak, achievements, and leaderboard positions.',
            'Guest play: a username you choose and a temporary anonymous account ID, with no email address.',
            'Question suggestions you choose to send from inside the game.',
            'Settings stored locally on your device only (language, theme, sound, and local progress), kept in your browser; only what is needed to run your account and scores is sent to us.'
          ] },
          { h: '3. How we use your data', ul: [
            'To run your account and keep your scores and progress across devices.',
            'To show your username and scores on the public in-game leaderboards.',
            'To send email-verification and password-reset messages when you request them.',
            'To protect the game from cheating and abuse, and to review question suggestions.',
            'We do not sell your data, use it for advertising, or share it for marketing.'
          ] },
          { h: '4. Service providers', p: 'We rely on technical providers to run the game, mainly Google Firebase (sign-in and database) and Cloudflare (site hosting and result verification). They process data on our behalf only as needed to operate the service, under their own privacy policies. Your data may be processed on servers outside your country.' },
          { h: '5. Retention and deletion', p: 'We keep your account data for as long as your account exists. You may request deletion of your account and its associated data by contacting the game owner via the Ayadiino channel; we will delete it within a reasonable time, while possibly retaining limited records where needed to prevent abuse or meet a legal obligation. Signing out deletes a guest account and ends its scores.' },
          { h: '6. Your rights', p: 'You may request access to your data, correction of your username, or deletion of your account. Your username and scores are visible to other players on the leaderboards, so choose a name that does not identify you if you prefer.' },
          { h: '7. Children', p: 'The game is intended for a general audience. If you are under the legal age in your country, use the game with a parent or guardian\u2019s permission and do not share personal data in your username or suggestions.' },
          { h: '8. Security', p: 'We take reasonable technical measures to protect data, including server-side result verification and restricted database access. No method of transmission or storage is 100% secure, so keep your password secret and never share it.' }
        ] },
        { h: 'Terms of Use', blocks: [
          { h: '1. Accepting these terms', p: 'By using Sullam you agree to these terms and the privacy policy above. If you do not agree, please stop using the game.' },
          { h: '2. Your account', ul: [
            'You are responsible for activity on your account and for keeping your password secret.',
            'The Daily Challenge and leaderboards require a verified email address.',
            'Guest play covers solo mode and the Golden Minute; guest scores may be lost when you sign out or clear your browser data.'
          ] },
          { h: '3. Fair play', ul: [
            'Cheating in any form is prohibited: manipulating scores or results, exploiting bugs, or using automated tools or multiple accounts to bypass play limits or leaderboards.',
            'Offensive usernames, impersonation, and unlawful names are prohibited.',
            'We may remove violating results and suspend or permanently ban violating accounts, without prior notice in clear cases of abuse.'
          ] },
          { h: '4. Content and questions', p: 'The game\u2019s questions and ranked lists are best-effort and rankings may change over time; we do not guarantee they are completely error-free. By submitting a question suggestion you grant us the right to use and edit it in the game without payment. All rights in the game, its design, and its content belong to its owner.' },
          { h: '5. Availability and changes', p: 'The game may be temporarily unavailable for maintenance or reasons beyond our control, and we may change features, scoring rules, or these terms. We will update the date on this page for material changes, and continuing to play after an update means you accept it.' },
          { h: '6. Limitation of liability', p: 'The game is provided \u201cas is\u201d without warranties. We are not liable for lost scores or progress caused by technical failures, clearing your device data, or closure of a violating account.' },
          { h: '7. Contact', p: 'For privacy or terms questions, or to request account deletion, contact the game owner via the Ayadiino YouTube channel.' }
        ] }
      ]
    }
  };

  function getLang() {
    try { return localStorage.getItem('sullam_lang') === 'en' ? 'en' : 'ar'; }
    catch (e) { return 'ar'; }
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function render(lang) {
    var c = CONTENT[lang];
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    document.title = c.title;
    document.getElementById('privacy-home').textContent = c.home;
    document.getElementById('privacy-lang').textContent = c.toggle;
    document.getElementById('privacy-updated').textContent = c.updated;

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

  document.addEventListener('DOMContentLoaded', function () {
    render(getLang());
    document.getElementById('privacy-lang').addEventListener('click', function () {
      var next = getLang() === 'en' ? 'ar' : 'en';
      try { localStorage.setItem('sullam_lang', next); } catch (e) {}
      render(next);
    });
  });
})();
