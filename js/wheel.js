// The "grab your cards" spin wheel.
import { SPIN_VALUES, SPIN_TARGET } from './engine.js';

const SEG = 360 / SPIN_VALUES.length;

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

export function wheelSVG() {
  const cx = 150, cy = 150, r = 140;
  let segs = '';
  SPIN_VALUES.forEach((v, i) => {
    const a0 = i * SEG, a1 = (i + 1) * SEG;
    const [x0, y0] = polar(cx, cy, r, a0);
    const [x1, y1] = polar(cx, cy, r, a1);
    const cls = v === SPIN_TARGET ? 'wseg wseg-target' : `wseg wseg-${i % 2 ? 'b' : 'a'}`;
    segs += `<path class="${cls}" d="M${cx},${cy} L${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 0 1 ${x1.toFixed(2)},${y1.toFixed(2)} Z"/>`;
    const [tx, ty] = polar(cx, cy, r * 0.72, a0 + SEG / 2);
    segs += `<text class="seg-label${v === SPIN_TARGET ? ' is-target' : ''}" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" transform="rotate(${(a0 + SEG / 2).toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)})">${v}</text>`;
  });
  return `
  <div class="wheel">
    <div class="wheel-pointer" aria-hidden="true"></div>
    <svg viewBox="0 0 300 300" class="wheel-svg" role="img" aria-label="Card count wheel from ${SPIN_VALUES[0]} to ${SPIN_VALUES.at(-1)}">
      <g class="wheel-rotor">
        <circle cx="150" cy="150" r="146" class="wheel-rim"/>
        ${segs}
        <circle cx="150" cy="150" r="30" class="wheel-hub"/>
        <text x="150" y="150" class="wheel-hub-label">${SPIN_TARGET}</text>
      </g>
    </svg>
  </div>`;
}

// Rotation (degrees) that brings value v under the pointer at the top.
export function angleFor(v, turns = 6) {
  const i = SPIN_VALUES.indexOf(v);
  const jitter = (Math.random() - 0.5) * SEG * 0.6;
  return turns * 360 + (360 - (i * SEG + SEG / 2)) + jitter;
}

// Spin the rotor inside `root` to land on `v`. Resolves when the animation ends.
export function spinTo(root, v, { reduced = false } = {}) {
  const rotor = root.querySelector('.wheel-svg');
  if (!rotor) return Promise.resolve();
  const deg = angleFor(v, reduced ? 1 : 6);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    rotor.style.transition = 'none';
    rotor.style.transform = 'rotate(0deg)';
    // force layout, then animate
    void rotor.getBoundingClientRect();
    rotor.style.transition = reduced ? 'transform 600ms ease-out' : 'transform 4200ms cubic-bezier(0.12, 0.66, 0.08, 1)';
    rotor.style.transform = `rotate(${deg}deg)`;
    rotor.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, reduced ? 900 : 4600);
  });
}

// Show a wheel already resting on v (after a reload).
export function restOn(root, v) {
  const rotor = root.querySelector('.wheel-svg');
  if (!rotor) return;
  const i = SPIN_VALUES.indexOf(v);
  rotor.style.transition = 'none';
  rotor.style.transform = `rotate(${360 - (i * SEG + SEG / 2)}deg)`;
}
