// Sound effects, synthesized to imitate real cards on a felt table (no audio files).
// Each sound is built from the physical parts of the real thing: a card's slide, the paper
// snap when it lands, and the soft thud of the table under the felt. Every play is varied a
// little so repeated sounds don't feel mechanical. Starts on the first tap, as browsers require.
let ctx = null;
let master = null;
let felt = null; // gentle low-pass: the felt eats the harshest highs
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
      master.gain.value = 2.6;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 3;
      felt = ctx.createBiquadFilter();
      felt.type = 'lowpass';
      felt.frequency.value = 7000;
      felt.Q.value = 0.5;
      felt.connect(master).connect(comp).connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

export function unlockAudio() { audio(); }

const rand = (a, b) => a + Math.random() * (b - a);

let noiseBuf = null;
function noise(c) {
  if (noiseBuf) return noiseBuf;
  noiseBuf = c.createBuffer(1, Math.floor(c.sampleRate * 1.5), c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

// Filtered noise with an envelope: the building block for paper sounds.
function burst(c, t, { dur = 0.03, attack = 0.001, gain = 0.5, hp = 0, lp = 0, bp = 0, q = 1, sweepTo = 0, dest = felt } = {}) {
  const src = c.createBufferSource();
  src.buffer = noise(c);
  let node = src;
  const chain = (f) => { node.connect(f); node = f; };
  if (hp) { const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp; chain(f); }
  if (bp) {
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(bp, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    chain(f);
  }
  if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; chain(f); }
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  node.connect(g).connect(dest);
  src.start(t, rand(0, 1.2), dur + 0.05);
}

// A short pitched body (wood, table, bell partial).
function body(c, t, f, { dur = 0.06, gain = 0.3, drop = 0, type = 'sine', attack = 0.002, dest = felt } = {}) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (drop) o.frequency.exponentialRampToValueAtTime(Math.max(30, f * drop), t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + dur + 0.05);
}

// One card sliding a little, then landing flat on felt.
function cardLand(c, t, { weight = 1, slide = true } = {}) {
  const v = rand(0.85, 1.15);
  if (slide) burst(c, t, { dur: rand(0.04, 0.07), attack: 0.03, gain: 0.07 * weight, hp: 1800, bp: 4200 * v, q: 0.7, sweepTo: 2400 * v });
  const tl = t + (slide ? rand(0.035, 0.05) : 0);
  burst(c, tl, { dur: 0.006, gain: 0.55 * weight, hp: 1400 * v }); // paper edge snap
  burst(c, tl, { dur: 0.035, attack: 0.0015, gain: 0.5 * weight, bp: 1100 * v, q: 1.1, lp: 4500 }); // the card's flat "pap"
  body(c, tl, 150 * v, { dur: 0.05, gain: 0.32 * weight, drop: 0.6 }); // table thud under the felt
}

// A card pulled off the top of the stock: longer friction slide, then a light landing in the hand.
function cardSlide(c, t) {
  const v = rand(0.9, 1.1);
  burst(c, t, { dur: 0.13, attack: 0.05, gain: 0.12, hp: 1200, bp: 3200 * v, q: 0.6, sweepTo: 1700 * v });
  burst(c, t + 0.11, { dur: 0.005, gain: 0.25, hp: 2000 });
  burst(c, t + 0.11, { dur: 0.025, gain: 0.18, bp: 1500 * v, q: 1 });
}

// A bell-like strike: inharmonic partials with a long ring.
function bell(c, t, f, { gain = 0.12, dur = 1.2 } = {}) {
  [[1, 1], [2.76, 0.42], [5.4, 0.18], [8.93, 0.07]].forEach(([m, a]) => body(c, t, f * m, { dur: dur / Math.sqrt(m), gain: gain * a, attack: 0.003 }));
}

// Wooden marimba-like note: warm, short.
function wood(c, t, f, { gain = 0.2, dur = 0.35 } = {}) {
  body(c, t, f, { dur, gain, attack: 0.002 });
  body(c, t, f * 4, { dur: dur * 0.25, gain: gain * 0.25, attack: 0.001 });
  burst(c, t, { dur: 0.004, gain: gain * 0.4, bp: f * 6, q: 2 });
}

export const sfx = {
  card() { const c = audio(); if (c) cardLand(c, c.currentTime); },
  draw() { const c = audio(); if (!c) return; const t = c.currentTime; cardSlide(c, t); cardSlide(c, t + rand(0.15, 0.19)); },
  meld() { const c = audio(); if (!c) return; const t = c.currentTime; cardLand(c, t, { weight: 1.1 }); cardLand(c, t + rand(0.07, 0.09), { weight: 0.7, slide: false }); },
  select() { const c = audio(); if (!c) return; const t = c.currentTime; burst(c, t, { dur: 0.014, gain: 0.45, hp: 2200, bp: 4200, q: 1.1 }); },
  // A riffle shuffle: two halves flicking together, then the bridge as the cards cascade.
  shuffle() {
    const c = audio(); if (!c) return;
    const t0 = c.currentTime + 0.02;
    const n = 52;
    const len = 0.62;
    for (let i = 0; i < n; i++) {
      const p = i / n;
      const at = t0 + p * len + rand(-0.004, 0.004);
      const env = Math.sin(Math.PI * Math.min(1, p * 1.15)) * 0.8 + 0.2;
      burst(c, at, { dur: rand(0.006, 0.012), gain: 0.22 * env, hp: 1800, bp: rand(2200, 3600), q: 1.6 });
    }
    // bridge: cards cascading back into one stack
    const tb = t0 + len + 0.08;
    burst(c, tb, { dur: 0.32, attack: 0.02, gain: 0.16, hp: 600, bp: 2600, q: 0.6, sweepTo: 900 });
    body(c, tb + 0.28, 120, { dur: 0.06, gain: 0.22, drop: 0.6 });
    burst(c, tb + 0.28, { dur: 0.03, gain: 0.25, bp: 900, q: 1 });
  },
  // Ratchet peg on the wheel.
  tick(gain = 0.35) { const c = audio(); if (!c) return; const t = c.currentTime; burst(c, t, { dur: 0.008, gain: gain * 0.8, bp: 3200, q: 2.5 }); body(c, t, 1900, { dur: 0.018, gain: gain * 0.25, attack: 0.001 }); },
  turn() { const c = audio(); if (!c) return; const t = c.currentTime; wood(c, t, 659.25, { gain: 0.16 }); wood(c, t + 0.13, 987.77, { gain: 0.14, dur: 0.5 }); },
  book() {
    const c = audio(); if (!c) return;
    const t = c.currentTime + 0.05;
    [1046.5, 1318.5, 1568].forEach((f, i) => bell(c, t + i * 0.09, f, { gain: 0.1 }));
  },
  win() {
    const c = audio(); if (!c) return;
    const t = c.currentTime + 0.05;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(c, t + i * 0.12, f, { gain: 0.11, dur: 1.6 }));
    bell(c, t + 0.55, 1318.5, { gain: 0.09, dur: 2 });
    bell(c, t + 0.55, 1568, { gain: 0.07, dur: 2 });
  },
  jackpot() {
    const c = audio(); if (!c) return;
    const t = c.currentTime;
    [1174.66, 1396.91, 1760, 2349.32].forEach((f, i) => bell(c, t + i * 0.06, f, { gain: 0.08, dur: 0.9 }));
  },
  error() { const c = audio(); if (!c) return; const t = c.currentTime; wood(c, t, 196, { gain: 0.22, dur: 0.18 }); wood(c, t + 0.09, 164.81, { gain: 0.18, dur: 0.22 }); },
  pop() { const c = audio(); if (!c) return; const t = c.currentTime; body(c, t, 520, { dur: 0.09, gain: 0.45, drop: 1.8, attack: 0.002 }); burst(c, t, { dur: 0.012, gain: 0.3, bp: 2500, q: 2 }); },
};
