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

// Turn notifications are sent by the Cloudflare Worker in /notify-worker (free plan).
// Paste its address here after `npx wrangler deploy`; leave it empty to keep alerts off.
export const notifyUrl = 'https://handandfoot-notify.mcwiseman97-apps.workers.dev';
export const pushEnabled = Boolean(notifyUrl);
// The iPhone app's notification worker (notify-worker-ios in the iOS project). Pinging it after
// every move made here lets iPhone players hear about it straight away.
export const notifyIosUrl = 'https://handandfoot-notify-ios.mcwiseman97-apps.workers.dev';

// Firebase App Check (optional, recommended): a reCAPTCHA Enterprise site key from the Firebase
// console (App Check → Apps → your web app). Leave empty to keep App Check off.
export const appCheckSiteKey = '';

export const appSettings = {
  title: 'Hand & Foot',
};
