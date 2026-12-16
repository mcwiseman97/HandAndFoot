// Paste your Firebase web app config here (Firebase console → Project settings → Your apps → Web app).
// While apiKey still says PASTE, the app runs in Demo mode: games are saved only in this browser,
// which is handy for trying things out but won't sync between phones.
export const firebaseConfig = {
  apiKey: 'PASTE_YOUR_API_KEY',
  authDomain: 'your-project.firebaseapp.com',
  projectId: 'your-project',
  storageBucket: 'your-project.appspot.com',
  messagingSenderId: '000000000000',
  appId: '1:000000000000:web:0000000000000000',
};

// Firebase console → Project settings → Cloud Messaging → Web Push certificates → Key pair.
export const vapidKey = 'PASTE_YOUR_VAPID_KEY';

// Change these if you like.
export const appSettings = {
  title: 'Hand & Foot',
};
