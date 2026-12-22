// Hand & Foot rules engine — pure functions, no UI or network code.
// Shared by the browser (both backends) and the tests.

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SUITS = ['S', 'H', 'D', 'C'];
export const GLYPH = { S: '♠', H: '♥', D: '♦', C: '♣', X: '★' };
export const MINS = [50, 90, 120, 150];
export const HAND_SIZE = 11;
export const DECKS = 4; // every game uses four 54-card decks (jokers in)
export const BOOK_SIZE = 7;
export const PICKUP_COUNT = 7;
export const SPIN_VALUES = [18, 19, 20, 21, 22, 23, 24, 25, 26];
export const SPIN_TARGET = HAND_SIZE * 2; // 22: the exact number of cards you need
export const SPIN_BONUS = 100;
export const CLEAN_BOOK = 500;
export const DIRTY_BOOK = 300;
export const OUT_BONUS = 100;

const SORT_ORDER = { '3': 0, '4': 1, '5': 2, '6': 3, '7': 4, '8': 5, '9': 6, '10': 7, J: 8, Q: 9, K: 10, A: 11, '2': 12, JK: 13 };
const RANK_NAME = { A: 'Aces', J: 'Jacks', Q: 'Queens', K: 'Kings', JK: 'Jokers' };

export class RuleError extends Error {
  constructor(msg) { super(msg); this.name = 'RuleError'; }
}
const fail = (msg) => { throw new RuleError(msg); };

// ---------- cards ----------
export const rank = (c) => String(c).split('-')[0];
export const suit = (c) => String(c).split('-')[1];
export const isWild = (c) => { const r = rank(c); return r === '2' || r === 'JK'; };
export const isRed = (c) => { const s = suit(c); return s === 'H' || s === 'D'; };
export const isThree = (c) => rank(c) === '3';
export const value = (c) => {
  const r = rank(c);
  if (r === 'JK') return 50;
  if (r === '2' || r === 'A') return 20;
  if (['8', '9', '10', 'J', 'Q', 'K'].includes(r)) return 10;
  if (r === '3') return 0;
  return 5;
};
export const penalty = (c) => (isThree(c) ? (isRed(c) ? 300 : 10) : value(c));
export const face = (c) => (rank(c) === 'JK' ? 'Joker' : rank(c) + GLYPH[suit(c)]);
export const rankName = (r) => RANK_NAME[r] || `${r}s`;
export const sortCards = (cards) =>
  [...cards].sort((a, b) => SORT_ORDER[rank(a)] - SORT_ORDER[rank(b)] || suit(a).localeCompare(suit(b)) || a.localeCompare(b));

export function defaultRng() {
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] / 4294967296;
  }
  return Math.random();
}

export function shuffle(arr, rng = defaultRng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newDeck(decks, rng = defaultRng) {
  const d = [];
  let id = 0;
  for (let k = 0; k < decks; k++) {
    for (const s of SUITS) for (const r of RANKS) d.push(`${r}-${s}-${id++}`);
    d.push(`JK-X-${id++}`, `JK-X-${id++}`);
  }
  return shuffle(d, rng);
}

export const randomSpin = (rng = defaultRng) => SPIN_VALUES[Math.floor(rng() * SPIN_VALUES.length)];

// ---------- melds ----------
export const meldRank = (cards) => { const n = cards.find((c) => !isWild(c)); return n ? rank(n) : null; };
export const isBook = (m) => m.cards.length >= BOOK_SIZE;
export const isClean = (m) => !m.cards.some(isWild);
export const meldPoints = (cards) => cards.reduce((a, c) => a + value(c), 0);

// The team's unfinished (not yet a book) meld of a rank, if any.
export const openMeldOf = (melds, r) => (melds || []).find((m) => m.r === r && !isBook(m)) || null;

// Validates a full set of cards as one meld. Returns the natural rank.
export function checkMeld(cards, { isNew = true } = {}) {
  const nat = cards.filter((c) => !isWild(c));
  const wilds = cards.length - nat.length;
  if (!nat.length) fail('A meld needs natural cards, not just wilds.');
  const r = rank(nat[0]);
  if (nat.some((c) => rank(c) !== r)) fail('Natural cards in a meld must all be the same rank.');
  if (r === '3') fail('3s can’t be melded.');
  if (isNew && cards.length < 3) fail('A new meld needs at least 3 cards.');
  if (wilds >= nat.length) fail('A meld needs more natural cards than wilds.');
  return r;
}

// Team requirements to go out: a book of 7s (clean or dirty), plus 2 clean and 2 dirty books.
// 7s books never count toward the clean/dirty books, however many you have.
export function requirements(team) {
  const books = (team.melds || []).filter(isBook);
  const sevens = books.some((m) => m.r === '7');
  const others = books.filter((m) => m.r !== '7');
  const clean = others.filter(isClean).length;
  const dirty = others.length - clean;
  return { sevens, clean, dirty, met: sevens && clean >= 2 && dirty >= 2 };
}

// ---------- game setup ----------
export function teamsFor(n, mode = 'partners') {
  if (n === 4 && mode === 'partners') return [{ seats: [0, 2] }, { seats: [1, 3] }];
  return Array.from({ length: n }, (_, i) => ({ seats: [i] }));
}

export function createGame({ id, name, players, names, createdBy, mode = 'partners', now = Date.now() }) {
  const n = players.length;
  if (n !== 2 && n !== 4) fail('Pick 2 or 4 players.');
  if (new Set(players).size !== n) fail('Each player can only sit once.');
  const teams = teamsFor(n, mode).map((t) => ({ ...t, melds: [], down: false }));
  return {
    id, name: name || 'Hand & Foot', createdBy, createdAt: now, updatedAt: now,
    players: [...players], names: { ...names },
    mode: n === 4 && mode === 'partners' ? 'partners' : 'solo',
    teams, status: 'spinning', round: 0, mins: [...MINS],
    spins: {}, turn: 0, phase: 'draw', pile: [], stockCount: 0, counts: {},
    turnState: emptyTurnState(), results: [], totals: teams.map(() => 0),
    log: [{ s: null, t: 'Game created. Spin the wheel to grab your cards.' }], seq: 0, nextMeldId: 1,
  };
}

const emptyTurnState = () => ({ staged: [], pickup: null, touched: [], lines: [] });

export const teamIndexOf = (g, seat) => g.teams.findIndex((t) => t.seats.includes(seat));
export const seatOf = (g, uid) => g.players.indexOf(uid);
export const stagedPoints = (g) => (g.turnState?.staged || []).reduce((a, m) => a + meldPoints(m.cards), 0);
export const minFor = (g) => g.mins[g.round];

// ---------- applying actions ----------
// state = { g, hands: { [seat]: {hand, foot, inFoot} }, stock: [...], tally: { [seat]: number } }
// Only the acting player's hand needs to be present (all hands are created at deal time).
// Returns { state, touched: { hands: [seats], stock, tally } }. Throws RuleError on illegal moves.
export function apply(state, seat, action, rng = defaultRng) {
  const s = structuredClone(state);
  const ctx = { s, seat, touchedHands: new Set(), stock: false, tally: false, endRound: undefined, rng };
  const g = s.g;
  if (seat < 0 || seat >= g.players.length) fail('You’re not seated in this game.');
  const fn = ACTIONS[action.type];
  if (!fn) fail(`Unknown action: ${action.type}`);
  fn(ctx, action);
  for (const st of ctx.touchedHands) {
    const h = s.hands[st];
    g.counts[st] = { hand: h.hand.length, foot: h.foot.length, inFoot: !!h.inFoot };
    s.tally = s.tally || {};
    s.tally[st] = [...h.hand, ...h.foot].reduce((a, c) => a + penalty(c), 0);
    ctx.tally = true;
  }
  if (ctx.endRound !== undefined) scoreRound(s, ctx.endRound);
  g.stockCount = s.stock ? s.stock.length : g.stockCount;
  g.seq = (g.seq || 0) + 1;
  if (!ctx.quiet) g.updatedAt = Date.now();
  return { state: s, touched: { hands: [...ctx.touchedHands], stock: ctx.stock, tally: ctx.tally } };
}

function log(g, s, t) {
  g.log = [...(g.log || []), { s, t }].slice(-14);
  if (s != null && g.status === 'playing' && s === g.turn && g.turnState) {
    g.turnState.lines = [...(g.turnState.lines || []), t];
  }
}

function touch(g, id) {
  if (!g.turnState) return;
  const t = g.turnState.touched || [];
  if (!t.includes(id)) g.turnState.touched = [...t, id];
}

// Emoji, plus picture reactions named by a word (drawn from icons/react-<word>.png).
export const REACTIONS = ['👍', '👏', '😂', '😮', '😬', '😤', '🔥', '🙏', '👀', '🤯', '🤦', '🖕', 'gulp', 'toolbox'];

function myHand(ctx) {
  const h = ctx.s.hands[ctx.seat];
  if (!h) fail('Your cards haven’t loaded yet.');
  ctx.touchedHands.add(ctx.seat);
  return h;
}

function requireTurn(ctx, phase) {
  const g = ctx.s.g;
  if (g.status !== 'playing') fail('The round isn’t in play right now.');
  if (g.turn !== ctx.seat) fail('It’s not your turn.');
  if (phase && g.phase !== phase) fail(phase === 'draw' ? 'You’ve already drawn this turn.' : 'Draw before you play.');
}

function takeFromHand(h, cards) {
  if (new Set(cards).size !== cards.length) fail('You picked the same card twice.');
  for (const c of cards) {
    const i = h.hand.indexOf(c);
    if (i < 0) fail('That card isn’t in your hand anymore.');
    h.hand.splice(i, 1);
  }
}

function deal(ctx) {
  const { s } = ctx;
  const g = s.g;
  const n = g.players.length;
  const deck = newDeck(DECKS, ctx.rng);
  s.hands = {};
  for (let st = 0; st < n; st++) {
    s.hands[st] = { hand: deck.splice(0, HAND_SIZE), foot: deck.splice(0, HAND_SIZE), inFoot: false };
    ctx.touchedHands.add(st);
  }
  g.pile = [deck.pop()];
  s.stock = deck;
  ctx.stock = true;
  g.teams.forEach((t) => { t.melds = []; t.down = false; });
  g.turn = g.round % n;
  g.phase = 'draw';
  g.turnState = emptyTurnState();
  g.lastTurn = null;
  g.status = 'playing';
  log(g, null, `Round ${g.round + 1} dealt. You need ${minFor(g)} points to go down.`);
}

// After any play: handle empty hands (pick up foot / go out).
function afterPlay(ctx, { discarded = false } = {}) {
  const g = ctx.s.g;
  const h = ctx.s.hands[ctx.seat];
  const team = g.teams[teamIndexOf(g, ctx.seat)];
  if (h.hand.length) {
    // In your foot, until your team can go out you need a card to discard and one to keep.
    if (h.inFoot && !discarded && h.hand.length < 2 && !requirements(team).met) {
      fail('Keep at least 2 cards in your foot (one to discard, one to hold) until your team has a 7s book, 2 clean books and 2 dirty books.');
    }
    return 'continue';
  }
  if (!h.inFoot) {
    h.hand = h.foot; h.foot = []; h.inFoot = true;
    log(g, ctx.seat, 'picked up their foot');
    return discarded ? 'endTurn' : 'continue';
  }
  if (!requirements(team).met) {
    fail('Your team needs a 7s book, 2 clean books and 2 dirty books before you can go out. Keep a card to discard.');
  }
  log(g, ctx.seat, 'went out!');
  ctx.endRound = ctx.seat;
  return 'out';
}

function nextTurn(g) {
  g.lastTurn = { seat: g.turn, melds: g.turnState.touched || [], lines: g.turnState.lines || [] };
  g.turn = (g.turn + 1) % g.players.length;
  g.phase = 'draw';
  g.turnState = emptyTurnState();
}

function commitStagedIfReady(ctx) {
  const g = ctx.s.g;
  const team = g.teams[teamIndexOf(g, ctx.seat)];
  if (team.down || !g.turnState.staged.length) return;
  const pts = stagedPoints(g);
  if (pts < minFor(g)) return;
  for (const m of g.turnState.staged) team.melds.push({ id: m.id, r: m.r, cards: m.cards });
  team.down = true;
  g.turnState.staged = [];
  g.turnState.pickup = null;
  log(g, ctx.seat, `went down with ${pts} points`);
}

const ACTIONS = {
  spin(ctx, { value: v }) {
    const g = ctx.s.g;
    if (g.status !== 'spinning') fail('Spinning is done for this round.');
    if (g.spins[ctx.seat] !== undefined) fail('You already spun this round.');
    if (!SPIN_VALUES.includes(v)) fail('That spin isn’t on the wheel.');
    g.spins[ctx.seat] = v;
    log(g, ctx.seat, v === SPIN_TARGET ? `grabbed exactly ${v} cards (+${SPIN_BONUS})` : `grabbed ${v} cards`);
    if (Object.keys(g.spins).length === g.players.length) deal(ctx);
  },

  draw(ctx) {
    requireTurn(ctx, 'draw');
    const { s } = ctx;
    const g = s.g;
    const h = myHand(ctx);
    if (!s.stock) fail('The stock hasn’t loaded yet.');
    ctx.stock = true;
    if (!s.stock.length) {
      log(g, ctx.seat, 'found the stock empty. Round over.');
      ctx.endRound = null;
      return;
    }
    const drawn = s.stock.splice(-2);
    h.hand.push(...drawn);
    g.phase = 'play';
    log(g, ctx.seat, `drew ${drawn.length} card${drawn.length === 1 ? '' : 's'}`);
  },

  pickup(ctx, { naturals = [], target = null }) {
    requireTurn(ctx, 'draw');
    const g = ctx.s.g;
    const h = myHand(ctx);
    if (!g.pile.length) fail('The pile is empty.');
    const top = g.pile[g.pile.length - 1];
    if (isWild(top)) fail('You can’t pick up the pile when a wild card is on top.');
    if (isThree(top)) fail('You can’t pick up the pile when a 3 is on top.');
    if (naturals.length !== 2) fail(`Select two natural ${rankName(rank(top))} from your hand to pick up the pile.`);
    if (naturals.some((c) => isWild(c) || rank(c) !== rank(top))) fail(`You need two natural ${rankName(rank(top))} to match the top card.`);
    takeFromHand(h, naturals);
    const taken = g.pile.splice(-PICKUP_COUNT);
    const rest = taken.slice(0, -1);
    h.hand.push(...rest);
    const team = g.teams[teamIndexOf(g, ctx.seat)];
    // With a target, the pile's top card and the two naturals join that unfinished meld of
    // the same rank; without one they start a new meld (the app asks the player first).
    const open = team.down && target != null
      ? team.melds.find((m) => m.id === target && m.r === rank(top) && !isBook(m)) : null;
    if (target != null && team.down && !open) fail('That meld isn’t available.');
    if (open) {
      open.cards = [...open.cards, top, ...naturals];
      touch(g, open.id);
    } else {
      const meld = { id: g.nextMeldId++, r: rank(top), cards: [top, ...naturals] };
      touch(g, meld.id);
      if (team.down) team.melds.push(meld);
      else {
        g.turnState.staged.push({ ...meld, locked: true });
        g.turnState.pickup = { taken, naturals };
      }
    }
    g.phase = 'play';
    log(g, ctx.seat, `picked up ${taken.length} from the pile`);
    commitStagedIfReady(ctx);
    afterPlay(ctx);
  },

  cancelPickup(ctx) {
    requireTurn(ctx, 'play');
    const g = ctx.s.g;
    const h = myHand(ctx);
    const p = g.turnState.pickup;
    if (!p) fail('There’s no pickup to undo.');
    // Every staged card goes back to the hand, except the pile meld's own three (the pile's
    // top card and the two naturals), which are put back below. Cards added to the pile
    // meld from the hand come back too, so nothing is lost.
    const top = p.taken[p.taken.length - 1];
    for (const m of g.turnState.staged) {
      h.hand.push(...(m.locked ? m.cards.filter((c) => c !== top && !p.naturals.includes(c)) : m.cards));
    }
    g.turnState.staged = [];
    const rest = p.taken.slice(0, -1);
    takeFromHand(h, rest);
    h.hand.push(...p.naturals);
    g.pile.push(...p.taken);
    g.turnState.pickup = null;
    g.turnState.touched = [];
    g.phase = 'draw';
    log(g, ctx.seat, 'put the pile back');
  },

  meld(ctx, { cards = [], target = null }) {
    requireTurn(ctx, 'play');
    const g = ctx.s.g;
    const h = myHand(ctx);
    if (!cards.length) fail('Select some cards first.');
    if (cards.some(isThree)) fail('3s can’t be melded.');
    const team = g.teams[teamIndexOf(g, ctx.seat)];
    const pool = team.down ? team.melds : g.turnState.staged;
    let msg;
    if (target != null) {
      const m = pool.find((x) => x.id === target);
      if (!m) fail('That meld isn’t available.');
      const nat = cards.filter((c) => !isWild(c));
      if (nat.some((c) => rank(c) !== m.r)) fail(`Only ${rankName(m.r)} or wilds can go on that meld.`);
      if (isBook(m) && isClean(m) && cards.some(isWild)) fail('Wilds can’t go on a clean book. It would turn it dirty.');
      const wasBook = isBook(m);
      checkMeld([...m.cards, ...cards], { isNew: false });
      takeFromHand(h, cards);
      m.cards = [...m.cards, ...cards];
      touch(g, m.id);
      msg = `added ${cards.length} to the ${rankName(m.r)}`;
      if (!wasBook && isBook(m)) msg += ` and closed a ${isClean(m) ? 'clean' : 'dirty'} book`;
    } else {
      const r = checkMeld(cards, { isNew: true });
      takeFromHand(h, cards);
      const m = { id: g.nextMeldId++, r, cards: [...cards] };
      pool.push(m);
      touch(g, m.id);
      msg = `started a meld of ${rankName(r)}`;
      if (isBook(m)) msg += ` (a ${isClean(m) ? 'clean' : 'dirty'} book)`;
    }
    if (!team.down && !h.hand.length && stagedPoints(g) < minFor(g)) {
      fail(`You need ${minFor(g)} points to go down. Keep a card to discard.`);
    }
    log(g, ctx.seat, team.down ? msg : `${msg} (staged)`);
    commitStagedIfReady(ctx);
    afterPlay(ctx);
  },

  unstage(ctx, { meldId }) {
    requireTurn(ctx, 'play');
    const g = ctx.s.g;
    const h = myHand(ctx);
    const i = g.turnState.staged.findIndex((m) => m.id === meldId);
    if (i < 0) fail('That meld isn’t staged.');
    const m = g.turnState.staged[i];
    if (m.locked) fail('The pile meld stays put. Use “Put pile back” to undo the pickup.');
    h.hand.push(...m.cards);
    g.turnState.staged.splice(i, 1);
  },

  discard(ctx, { card }) {
    requireTurn(ctx, 'play');
    const g = ctx.s.g;
    const h = myHand(ctx);
    if (g.turnState.staged.length) {
      fail(`You have ${stagedPoints(g)} of ${minFor(g)} points staged. Add more to go down, or take them back first.`);
    }
    takeFromHand(h, [card]);
    g.pile.push(card);
    log(g, ctx.seat, `discarded ${face(card)}`);
    const res = afterPlay(ctx, { discarded: true });
    if (res !== 'out') nextTurn(g);
  },

  // End a game early for everyone. It won't count toward anyone's record.
  endGame(ctx) {
    const g = ctx.s.g;
    if (g.status === 'over' || g.status === 'ended') fail('This game is already finished.');
    g.status = 'ended';
    g.endedBy = ctx.seat;
    g.turnState = emptyTurnState();
    log(g, ctx.seat, 'ended the game');
  },

  react(ctx, { emoji }) {
    const g = ctx.s.g;
    if (!REACTIONS.includes(emoji)) fail('That reaction isn’t available.');
    g.reaction = { s: ctx.seat, e: emoji, n: ((g.reaction && g.reaction.n) || 0) + 1 };
    ctx.quiet = true;
  },

  setRematch(ctx, { id }) {
    const g = ctx.s.g;
    if (g.status !== 'over') fail('The game isn’t over yet.');
    if (!g.rematch) g.rematch = String(id);
    ctx.quiet = true;
  },

  nextRound(ctx) {
    const g = ctx.s.g;
    if (g.status !== 'roundEnd') fail('The round isn’t over yet.');
    g.round += 1;
    g.status = 'spinning';
    g.spins = {};
    g.pile = [];
    g.counts = {};
    g.turnState = emptyTurnState();
    g.teams.forEach((t) => { t.melds = []; t.down = false; });
    g.lastTurn = null;
    log(g, null, `Round ${g.round + 1}: spin the wheel to grab your cards.`);
  },
};

export function scoreRound(s, outSeat) {
  const g = s.g;
  const rows = g.teams.map((t) => {
    const books = t.melds.filter(isBook);
    const clean = books.filter(isClean).length;
    const dirty = books.length - clean;
    const bookPts = clean * CLEAN_BOOK + dirty * DIRTY_BOOK;
    const cardPts = t.melds.reduce((a, m) => a + meldPoints(m.cards), 0);
    const out = outSeat != null && t.seats.includes(outSeat) ? OUT_BONUS : 0;
    const spin = t.seats.reduce((a, st) => a + (g.spins[st] === SPIN_TARGET ? SPIN_BONUS : 0), 0);
    const pen = t.seats.reduce((a, st) => a + ((s.tally && s.tally[st]) || 0), 0);
    return { clean, dirty, bookPts, cardPts, out, spin, penalty: pen, total: bookPts + cardPts + out + spin - pen };
  });
  rows.forEach((r, i) => { g.totals[i] = (g.totals[i] || 0) + r.total; });
  g.results = [...(g.results || []), { round: g.round, out: outSeat ?? null, rows, stockLeft: s.stock ? s.stock.length : g.stockCount || 0 }];
  g.status = g.round >= g.mins.length - 1 ? 'over' : 'roundEnd';
  g.turnState = emptyTurnState();
  if (g.status === 'over') {
    const best = Math.max(...g.totals);
    const winners = g.totals.map((v, i) => (v === best ? i : -1)).filter((i) => i >= 0);
    g.winners = winners;
  }
}

// Which seats still owe something right now (for "waiting on…" text and notifications).
export function waitingOn(g) {
  if (g.status === 'spinning') return g.players.map((_, i) => i).filter((i) => g.spins[i] === undefined);
  if (g.status === 'playing') return [g.turn];
  return [];
}
