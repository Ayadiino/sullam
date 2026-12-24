(function () {
  'use strict';

  const firebaseConfig = {
    apiKey: "AIzaSyD5Q8v6p-oK2TKQdiT1yUAqNDzKrmFWDsQ",
    authDomain: "sullam-c9522.firebaseapp.com",
    databaseURL: "https://sullam-c9522-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "sullam-c9522",
    storageBucket: "sullam-c9522.firebasestorage.app",
    messagingSenderId: "288672424263",
    appId: "1:288672424263:web:ec3d483165e3f0673aac62"
  };

  window.SullamConfig = {
    version: '2.0.0',
    dataPaths: {
      categories: './data/categories.json',
      questions: './data/questions.json',
      daily: './data/daily.json',
    },
    firebase: firebaseConfig,
    online: {
      enabled: true,
      firebaseDbUrl: firebaseConfig.databaseURL,
    },
  };
})();
