// Small helpers shared by the backends and the UI.
// A name's key: lowercase letters and digits only. "Maddy", "maddy", "Mad dy" and "Maddy."
// all share the key "maddy", so only one of them can ever be registered.
export const slugify = (name) =>
  String(name).trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '').slice(0, 24);

export const cleanName = (name) => String(name).replace(/\s+/g, ' ').trim().slice(0, 24);

export const validPin = (pin) => /^\d{4}$/.test(String(pin));

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

export const clone = (x) => (x == null ? x : structuredClone(x));

export class FriendlyError extends Error {}

export function friendly(err) {
  if (!err) return 'Something went wrong.';
  if (err.name === 'RuleError' || err instanceof FriendlyError) return err.message;
  const code = err.code || '';
  const map = {
    'auth/wrong-password': 'That PIN doesn’t match.',
    'auth/invalid-credential': 'That PIN doesn’t match.',
    'auth/invalid-login-credentials': 'That PIN doesn’t match.',
    'auth/too-many-requests': 'Too many tries. Wait a minute and try again.',
    'auth/email-already-in-use': 'That name is already taken.',
    'auth/network-request-failed': 'You look offline. Check your connection.',
    'permission-denied': 'You don’t have access to that.',
    unavailable: 'You look offline. Check your connection.',
    aborted: 'Someone else moved at the same time. Try again.',
  };
  return map[code] || err.message || 'Something went wrong.';
}
