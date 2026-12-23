(function () {
  'use strict';

  // سيتم تعبئة إعدادات قاعدة البيانات الفعلية هنا في الخطوة 2
  // (Firebase Realtime Database أو Supabase)
  window.SullamConfig = {
    version: '1.0.0',
    dataPaths: {
      categories: './data/categories.json',
      questions: './data/questions.json',
      daily: './data/daily.json',
    },
    online: {
      enabled: false,
      firebaseDbUrl: localStorage.getItem('sullam_fb_url') || '',
    },
  };
})();
