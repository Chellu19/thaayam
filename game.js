// Thaayam rules engine — pure functions, no DOM. Used by the browser app and by tests.
// Board: 7x7. Each side's coins start at the middle square of its outer edge,
// go anticlockwise round the outer ring (24 squares), clockwise round the middle
// ring (16), anticlockwise round the inner ring (8), and finish at the centre.

export const SIZE = 7;
export const PATH_LEN = 49;          // path indices 0..48
export const HOME = 48;              // centre square = finished
export const YARD = -1;              // not yet on the board
export const OUTER_LEN = 24;
export const CHAIN_VALUES = [1, 5, 6, 12]; // these give another roll
export const ROLL_VALUES = [1, 2, 3, 4, 5, 6, 12];
export const COLORS = ['#d23b3b', '#2f7ad8', '#e8b021', '#2e9e5b'];
export const COLOR_NAMES = ['Red', 'Blue', 'Yellow', 'Green'];

// Seat 0 = bottom, 1 = right, 2 = top, 3 = left (anticlockwise turn order).
function basePath() {
  const p = [];
  // outer ring, anticlockwise from bottom-middle (6,3)
  for (let c = 3; c <= 6; c++) p.push([6, c]);
  for (let r = 5; r >= 0; r--) p.push([r, 6]);
  for (let c = 5; c >= 0; c--) p.push([0, c]);
  for (let r = 1; r <= 6; r++) p.push([r, 0]);
  for (let c = 1; c <= 2; c++) p.push([6, c]);
  // middle ring, clockwise from (5,2)
  for (let c = 2; c >= 1; c--) p.push([5, c]);
  for (let r = 4; r >= 1; r--) p.push([r, 1]);
  for (let c = 2; c <= 5; c++) p.push([1, c]);
  for (let r = 2; r <= 5; r++) p.push([r, 5]);
  p.push([5, 4], [5, 3]);
  // inner ring, anticlockwise from (4,3)
  p.push([4, 3], [4, 4], [3, 4], [2, 4], [2, 3], [2, 2], [3, 2], [4, 2]);
  p.push([3, 3]);
  return p;
}
const rot = ([r, c]) => [SIZE - 1 - c, r];
export const PATHS = [0, 1, 2, 3].map(seat => {
  let path = basePath();
  for (let k = 0; k < seat; k++) path = path.map(rot);
  return path;
});

export const key = ([r, c]) => r * SIZE + c;
export const START_SQUARES = PATHS.map(p => key(p[0]));
export const CENTER = key([3, 3]);
export const SAFE = new Set([...START_SQUARES, CENTER]);

export function squareOf(seat, pos) {
  return pos >= 0 ? key(PATHS[seat][pos]) : null;
}
export function posOfSquare(seat, sq) {
  return PATHS[seat].findIndex(rc => key(rc) === sq);
}

export function seatsFor(n) {
  return n === 1 ? [0] : n === 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
}

export function defaultSettings() {
  return { numPlayers: 4, coins: 4, cutToEnterInner: true, anyoneCanMove: false };
}

export function newGame(settings, names = []) {
  const s = { ...defaultSettings(), ...settings };
  s.numPlayers = clamp(s.numPlayers | 0, 1, 4);
  s.coins = clamp(s.coins | 0, 1, 6);
  const players = seatsFor(s.numPlayers).map((seat, i) => ({
    seat,
    name: names[i] || COLOR_NAMES[seat],
    color: COLORS[seat],
    coins: Array(s.coins).fill(YARD),
    unlocked: false,   // has used a 1 to bring out their first coin
    hasCut: false,     // has cut at least once (needed for the inner rings)
    finishedRank: 0,
  }));
  return {
    phase: 'playing',            // 'playing' | 'over'
    settings: s,
    players,
    turn: freshTurn(0),
    winners: [],
    log: ['Game started. Roll a 1 to bring out your first coin.'],
    seq: 0,
  };
}

function freshTurn(player, bonus = false) {
  return { player, stage: 'rolling', rolls: [], cutThisTurn: false, isBonus: bonus };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clone = o => JSON.parse(JSON.stringify(o));

// Where a coin at `pos` ends up after moving `v`, or null if illegal.
export function destination(state, pIdx, pos, v) {
  const pl = state.players[pIdx];
  if (pos < 0 || pos >= HOME) return null;
  if (state.settings.cutToEnterInner && !pl.hasCut && pos < OUTER_LEN) {
    return (pos + v) % OUTER_LEN; // keep circling the outer ring until you cut
  }
  const d = pos + v;
  return d <= HOME ? d : null;     // must land exactly on the centre
}

// All legal moves for the current player with the remaining rolls.
export function legalMoves(state) {
  if (state.phase !== 'playing' || state.turn.stage !== 'moving') return [];
  const pIdx = state.turn.player;
  const pl = state.players[pIdx];
  const yard = pl.coins.map((p, i) => (p === YARD ? i : -1)).filter(i => i >= 0);
  const out = [];
  const seen = new Set();
  state.turn.rolls.forEach((v, ri) => {
    if (seen.has(v)) return;          // identical rolls give identical moves
    seen.add(v);
    const spawns = v === 1 || (v === 5 && pl.unlocked);
    if (spawns && yard.length) {      // 1s and 5s must bring out coins while any are waiting
      out.push({ roll: ri, value: v, coin: yard[0], kind: 'spawn', to: 0 });
      return;
    }
    if (!pl.unlocked) return;
    const done = new Set();
    pl.coins.forEach((pos, ci) => {
      if (pos < 0 || pos >= HOME || done.has(pos)) return;
      done.add(pos);                  // stacked coins of one player are equivalent
      const to = destination(state, pIdx, pos, v);
      if (to !== null) out.push({ roll: ri, value: v, coin: ci, kind: 'move', to });
    });
  });
  return out;
}

export function rollShells(rng = Math.random) {
  // Six cowrie shells: number facing up, all down = 12.
  const up = Array.from({ length: 6 }, () => rng() < 0.5);
  const n = up.filter(Boolean).length;
  return { value: n === 0 ? 12 : n, shells: up };
}

// Apply an action and return the new state. Throws on illegal actions.
export function apply(prev, action) {
  const state = clone(prev);
  state.seq = (state.seq || 0) + 1;
  const t = state.turn;
  const pl = state.players[t.player];
  const log = m => { state.log.push(m); if (state.log.length > 80) state.log.shift(); };

  switch (action.type) {
    case 'roll': {
      if (state.phase !== 'playing' || t.stage !== 'rolling') throw new Error('Not time to roll');
      const v = action.value;
      if (!ROLL_VALUES.includes(v)) throw new Error('Bad roll');
      t.rolls.push(v);
      if (!CHAIN_VALUES.includes(v)) {
        t.stage = 'moving';
        log(`${pl.name} rolled ${t.rolls.join(' + ')}`);
        settle(state, log);
      }
      return state;
    }
    case 'move': {
      const moves = legalMoves(state);
      const m = moves.find(x => x.roll === action.roll && x.coin === action.coin)
        || moves.find(x => x.value === t.rolls[action.roll] && x.coin === action.coin);
      if (!m) throw new Error('Illegal move');
      t.rolls.splice(m.roll, 1);
      if (m.kind === 'spawn') {
        pl.coins[m.coin] = 0;
        if (!pl.unlocked) { pl.unlocked = true; log(`${pl.name} is in! First coin out with a 1.`); }
        else log(`${pl.name} brought out a coin with a ${m.value}`);
      } else {
        pl.coins[m.coin] = m.to;
        doCuts(state, t.player, m.to, log);
        if (m.to === HOME) log(`${pl.name} got a coin home!`);
        else log(`${pl.name} moved ${m.value}`);
        if (pl.coins.every(p => p === HOME) && !pl.finishedRank) {
          state.winners.push(t.player);
          pl.finishedRank = state.winners.length;
          log(`${pl.name} finished — #${pl.finishedRank}!`);
        }
      }
      settle(state, log);
      return state;
    }
    case 'endTurn': { // forfeit remaining rolls
      if (state.phase !== 'playing') throw new Error('Game over');
      if (t.stage === 'rolling' && t.rolls.length) throw new Error('Finish rolling first');
      log(`${pl.name} passed`);
      t.rolls = [];
      t.stage = 'moving';
      settle(state, log, true);
      return state;
    }
    case 'place': { // free edit: put any coin anywhere
      const p = state.players[action.player];
      if (!p || action.coin < 0 || action.coin >= p.coins.length) throw new Error('Bad coin');
      const pos = action.pos;
      if (!(pos === YARD || (pos >= 0 && pos <= HOME))) throw new Error('Bad square');
      p.coins[action.coin] = pos;
      if (pos >= 0) p.unlocked = true;
      log(`(edit) ${p.name}'s coin moved by hand`);
      return state;
    }
    case 'toggleFlag': { // edit: unlocked / hasCut
      const p = state.players[action.player];
      if (!['unlocked', 'hasCut'].includes(action.flag)) throw new Error('Bad flag');
      p[action.flag] = !p[action.flag];
      log(`(edit) ${p.name}: ${action.flag} = ${p[action.flag]}`);
      return state;
    }
    case 'setTurn': {
      if (!state.players[action.player]) throw new Error('Bad player');
      state.turn = freshTurn(action.player);
      log(`(edit) Turn given to ${state.players[action.player].name}`);
      return state;
    }
    case 'rename': {
      const p = state.players[action.player];
      if (!p) throw new Error('Bad player');
      p.name = String(action.name || '').slice(0, 20) || COLOR_NAMES[p.seat];
      return state;
    }
    default:
      throw new Error('Unknown action ' + action.type);
  }
}

function doCuts(state, pIdx, pos, log) {
  const sq = squareOf(state.players[pIdx].seat, pos);
  if (SAFE.has(sq)) return;
  let cut = 0;
  state.players.forEach((q, qi) => {
    if (qi === pIdx) return;
    q.coins.forEach((qp, ci) => {
      if (qp >= 0 && qp < HOME && squareOf(q.seat, qp) === sq) { q.coins[ci] = YARD; cut++; }
    });
  });
  if (cut) {
    const me = state.players[pIdx];
    me.hasCut = true;
    state.turn.cutThisTurn = true;
    log(`✂️ ${me.name} cut ${cut} coin${cut > 1 ? 's' : ''}!`);
  }
}

// After rolling or moving: end the turn if nothing more can be done.
function settle(state, log, forced = false) {
  const t = state.turn;
  if (t.stage !== 'moving') return;
  const active = state.players.filter(p => !p.finishedRank).length;
  const solo = state.players.length === 1;
  if ((solo && active === 0) || (!solo && active <= 1)) {
    state.players.forEach((p, i) => { if (!p.finishedRank) { state.winners.push(i); p.finishedRank = state.winners.length; } });
    state.phase = 'over';
    log('Game over!');
    return;
  }
  const me = state.players[t.player];
  if (!forced && t.rolls.length && legalMoves(state).length && !me.finishedRank) return;
  if (t.rolls.length && !forced) log(`${me.name} can't use ${t.rolls.join(', ')} — turn over`);
  if (t.cutThisTurn && !me.finishedRank) {
    state.turn = freshTurn(t.player, true);
    log(`Kuththaattam! ${me.name} gets one extra turn.`);
    return;
  }
  let n = t.player;
  do { n = (n + 1) % state.players.length; } while (state.players[n].finishedRank);
  state.turn = freshTurn(n);
}
