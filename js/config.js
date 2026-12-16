// Firebase web app config for the HandAndFoot project.
// These values identify the project; they aren't secrets. firestore.rules controls access.
// Set apiKey back to 'PASTE_YOUR_API_KEY' to run in Demo mode (games saved on one device only).
export const firebaseConfig = {
  apiKey: 'AIzaSyDhN91djaIfKW_x4GwOMg-Fcivqdo0_fmA',
  authDomain: 'handandfoot-d76f4.firebaseapp.com',
  projectId: 'handandfoot-d76f4',
  storageBucket: 'handandfoot-d76f4.firebasestorage.app',
  messagingSenderId: '848433023624',
  appId: '1:848433023624:web:d5621ddb3bc8236f34ad3d',
};

// Firebase console → Project settings → Cloud Messaging → Web Push certificates (public key).
export const vapidKey = 'BBHurIl8fg3clir54wE8wwmV6JyObyaxM02VnuBMC7jGiUo1LmASYGw3obzc-5WDCFGgwy8XJw1Mhv1xfe0_KtU';

// Closed-app push notifications need the Cloud Function in /functions, which needs Firebase's
// pay-as-you-go (Blaze) plan. Set this to true after deploying it (see README).
export const pushEnabled = false;

export const appSettings = {
  title: 'Hand & Foot',
};
