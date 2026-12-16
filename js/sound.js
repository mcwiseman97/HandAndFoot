// Small synthesized sound effects (no audio files). Starts silent until the first tap,
// as browsers require, and respects the player's sound setting.
let ctx = null;
let master = null;
let enabled = true;

export function setSoundEnabled(on) { enabled = !!on; }
export function soundEnabled() { return enabled; }

function audio() {
  if (!enabled) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

// Unlock audio on the first user gesture (iOS needs this).
export function unlockAudio() { audio(); }

let noiseBuf = null;
function noise(c) {
  if (noiseBuf) return noiseBuf;
  noiseBuf = c.createBuffer(1, c.sampleRate * 0.4, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

// A card snapping onto felt: filtered noise with a fast decay.
function flick(c, t, { freq = 2600, dur = 0.07, gain = 0.6 } = {}) {
  const src = c.createBufferSource();
  src.buffer = noise(c);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = freq;
  bp.Q.value = 0.9;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp).connect(g).connect(master);
  src.start(t, Math.random() * 0.3, dur + 0.02);
}

function tone(c, t, f, { dur = 0.5, type = 'sine', gain = 0.22 } = {}) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.value = f;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export const sfx = {
  card() { const c = audio(); if (c) flick(c, c.currentTime); },
  draw() { const c = audio(); if (!c) return; const t = c.currentTime; flick(c, t, { freq: 2200 }); flick(c, t + 0.09, { freq: 2500 }); },
  meld() { const c = audio(); if (!c) return; const t = c.currentTime; flick(c, t, { freq: 1800, gain: 0.7 }); flick(c, t + 0.05, { freq: 2100, gain: 0.5 }); },
  select() { const c = audio(); if (c) flick(c, c.currentTime, { freq: 4200, dur: 0.03, gain: 0.25 }); },
  shuffle() {
    const c = audio(); if (!c) return;
    const t = c.currentTime;
    for (let i = 0; i < 16; i++) flick(c, t + i * 0.035 + Math.random() * 0.01, { freq: 1800 + Math.random() * 1600, dur: 0.05, gain: 0.35 });
  },
  tick(gain = 0.35) { const c = audio(); if (c) flick(c, c.currentTime, { freq: 3400, dur: 0.025, gain }); },
  turn() { const c = audio(); if (!c) return; const t = c.currentTime; tone(c, t, 880, { dur: 0.35, gain: 0.12 }); tone(c, t + 0.12, 1318.5, { dur: 0.5, gain: 0.1 }); },
  book() {
    const c = audio(); if (!c) return;
    const t = c.currentTime;
    [1046.5, 1318.5, 1568].forEach((f, i) => tone(c, t + i * 0.08, f, { dur: 0.7, type: 'triangle', gain: 0.14 }));
  },
  win() {
    const c = audio(); if (!c) return;
    const t = c.currentTime;
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => tone(c, t + i * 0.11, f, { dur: 0.9, type: 'triangle', gain: 0.15 }));
  },
  jackpot() {
    const c = audio(); if (!c) return;
    const t = c.currentTime;
    [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => tone(c, t + i * 0.07, f, { dur: 0.6, type: 'square', gain: 0.05 }));
  },
  error() { const c = audio(); if (!c) return; tone(c, c.currentTime, 150, { dur: 0.18, type: 'sine', gain: 0.25 }); },
  pop() { const c = audio(); if (!c) return; tone(c, c.currentTime, 660, { dur: 0.12, type: 'sine', gain: 0.12 }); },
};
