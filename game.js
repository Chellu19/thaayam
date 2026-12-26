// Thaayam rules engine — pure functions, no DOM. Used by the browser app and by tests.
// Board: 7x7. Each side's coins start at the middle square of its outer edge,
// go anticlockwise round the outer ring (24 squares), clockwise round the middle
// ring (16), anticlockwise round the inner ring (8), and finish at the centre.

export const SIZE = 7;
export const PATH_LEN = 49;          // path indices 0..48
export const HOME = 48;              // centre square = finished
export const YARD = -1;              // not yet on the board
export const OUTER_LEN = 24;
export const MIN_COINS = 6;
export const MAX_COINS = 12;
export const CHAIN_VALUES = [1, 5, 6, 12]; // these give another roll
export const ROLL_VALUES = [1, 2, 3, 4, 5, 6, 12];
export const COLORS = ['#d8322f', '#2f6fe0', '#ffd21a', '#21a35a'];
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
  // middle (5x5) ring: enter at its corner (5,1), go clockwise
  for (let r = 5; r >= 1; r--) p.push([r, 1]);
  for (let c = 2; c <= 5; c++) p.push([1, c]);
  for (let r = 2; r <= 5; r++) p.push([r, 5]);
  for (let c = 4; c >= 2; c--) p.push([5, c]);
  // inner (3x3) ring: enter at (4,2), clockwise, then the centre
  p.push([4, 2], [3, 2], [2, 2], [2, 3], [2, 4], [3, 4], [4, 4], [4, 3]);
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
export const ENTRY_SQUARES = PATHS.map(p => key(p[OUTER_LEN])); // corners of the 5x5 ring
export const SAFE = new Set([...START_SQUARES, ...ENTRY_SQUARES, CENTER]);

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
  return { numPlayers: 4, coins: 6, anyoneCanMove: false, dice: 'shells' };
}

export const isColor = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

// Team play: a side may have 2-4 people sharing its coins. They take the side's turns in
// rotation, and each one's rolls count only after that person has rolled their own 1.
// `members` is a list of name lists, one per side; fewer than 2 names means a side of one.
export const MAX_MEMBERS = 4;
function makeMembers(list) {
  if (!Array.isArray(list) || list.length < 2) return null;
  return list.slice(0, MAX_MEMBERS).map((n, i) => ({ name: String(n || '').trim().slice(0, 20) || `Player ${i + 1}`, unlocked: false }));
}
// Who is playing the current turn: "Asha (Red)" in a team, otherwise just the side's name.
export function actorName(state) {
  const pl = state.players[state.turn.player], m = pl.members?.[state.turn.member];
  return m ? `${m.name} (${pl.name})` : pl.name;
}
// Key a person claims to play as: the side, or one place within a team.
export const claimKey = (state, player, member = 0) => state.players[player].members ? `${player}:${member}` : String(player);

export function newGame(settings, names = [], colors = [], members = []) {
  const s = { ...defaultSettings(), ...settings };
  s.numPlayers = clamp(s.numPlayers | 0, 2, 4);
  s.coins = clamp(s.coins | 0, MIN_COINS, MAX_COINS);
  if (!DICE[s.dice]) s.dice = 'shells';
  const players = seatsFor(s.numPlayers).map((seat, i) => ({
    seat,
    name: names[i] || COLOR_NAMES[seat],
    color: isColor(colors[i]) ? colors[i].toLowerCase() : COLORS[seat],
    coins: Array(s.coins).fill(YARD),
    unlocked: false,   // has used a 1 to bring out their first coin
    hasCut: false,     // has cut at least once (needed for the inner rings)
    finishedRank: 0,
    members: makeMembers(members?.[i]),   // null for a side of one
    nextMember: 0,                         // whose go it is next within the team
  }));
  const state = {
    phase: 'playing',            // 'playing' | 'over'
    settings: s,
    players,
    turn: null,
    winners: [],
    log: ['Game started. Roll a 1 to bring out your first coin.'],
    seq: 0,
  };
  state.turn = startTurn(state, 0);
  return state;
}

function freshTurn(player, bonus = false) {
  return { player, stage: 'rolling', rolls: [], discarded: [], cutThisTurn: false, isBonus: bonus };
}
// Each turn keeps a copy of the board from its start: if a cut earns a குத்தாட்டம்
// and those rolls then overshoot, the whole turn (cut, finishes and all) is undone.
function startTurn(state, player) {
  const t = freshTurn(player);
  const pl = state.players[player];
  if (pl.members) {                  // `unlocked` follows the person whose go it is
    t.member = pl.nextMember % pl.members.length;
    pl.unlocked = pl.members[t.member].unlocked;
  }
  t.start = state.players.map(p => ({ coins: [...p.coins], hasCut: p.hasCut, unlocked: p.unlocked,
    ...(p.members && { members: p.members.map(m => ({ ...m })) }) }));
  return t;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clone = o => JSON.parse(JSON.stringify(o));

// Where a coin at `pos` ends up after moving `v`, or null if illegal.
export function destination(state, pIdx, pos, v) {
  const pl = state.players[pIdx];
  if (pos < 0 || pos >= HOME) return null;
  const d = pos + v;
  // No cut yet: the coin chokes on the outer ring — it can't pass into the 5x5 square.
  if (pos < OUTER_LEN && d >= OUTER_LEN && !mayEnter(state, pIdx)) return null;
  return d <= HOME ? d : null;     // must land exactly on the centre
}

// A side may go into the 5x5 square once it has cut someone — or, if nothing is
// left for it to cut (no opponent coins waiting in a yard or on the outer ring),
// it is let in without a cut.
export function mayEnter(state, pIdx) {
  const pl = state.players[pIdx];
  if (pl.hasCut) return true;
  return !cuttableLeft(state, pIdx);
}
export function cuttableLeft(state, pIdx) {
  return state.players.some((q, qi) => qi !== pIdx && !q.finishedRank &&
    q.coins.some(p => p === YARD || (p >= 0 && p < OUTER_LEN)));
}

// Every roll in a turn must be used. A move is allowed only if, after it, the
// remaining rolls can still all be used; if they can't all be used from the
// start, the whole turn is skipped and nothing moves.
const movesCache = new WeakMap();
export function legalMoves(state) {
  // apply() mutates its working copy, so the cache is checked against what matters.
  const sig = JSON.stringify([state.phase, state.turn, state.players.map(p => [p.coins, p.hasCut, p.unlocked, p.finishedRank])]);
  const hit = movesCache.get(state);
  if (hit && hit.sig === sig) return hit.out;
  const memo = new Map();
  const out = rawMoves(state).filter(m => canUseAll(simMove(state, m), memo));
  movesCache.set(state, { sig, out });
  return out;
}

export function canUseAll(state, memo = new Map()) {
  const rolls = state.turn.rolls;
  if (!rolls.length) return true;
  const k = JSON.stringify([state.players.map(p => [[...p.coins].sort((a, b) => a - b), p.hasCut, p.unlocked, p.finishedRank]), [...rolls].sort((a, b) => a - b)]);
  if (memo.has(k)) return memo.get(k);
  let ok = false;
  for (const m of rawMoves(state)) if (canUseAll(simMove(state, m), memo)) { ok = true; break; }
  memo.set(k, ok);
  return ok;
}

// True when the rolls so far can't all be used however the chain carries on.
// A 1/5/6/12 always forces another roll and every chain ends on a 2, 3 or 4, so at
// least one more roll is coming (you can't finish on a 6 even 6 away). The check uses
// the real board: a side that hasn't cut stays choked before the 5x5 entry unless one
// of its own moves this turn could cut someone. While coins wait in the yard, the only
// way out is a later 1 or 5 bringing a fresh coin out to take the rolls, so those are
// tried too (up to three of them) before calling it an overshoot.
// (The one exception, a lone 1 that takes the last coin home, is finishesOnOne below.)
const ENDINGS = [[2], [3], [4], ...CHAIN_VALUES.flatMap(c => [[c, 2], [c, 3], [c, 4]])];
export function overshot(state) {
  const pl = state.players[state.turn.player];
  if (!pl.unlocked) return false;
  const yard = pl.coins.filter(p => p === YARD).length;
  const spawns = [[]];
  for (let k = 1; k <= Math.min(yard, 3); k++)
    for (let ones = 0; ones <= k; ones++) spawns.push([...Array(ones).fill(1), ...Array(k - ones).fill(5)]);
  const base = {
    phase: 'playing', settings: state.settings, lastEvent: null,
    players: state.players.map(p => ({ ...p, coins: [...p.coins] })),
  };
  const memo = new Map();
  return !spawns.some(pre => ENDINGS.some(more =>
    canUseAll({ ...base, turn: { ...state.turn, rolls: [...state.turn.rolls, ...pre, ...more], stage: 'moving' } }, memo)));
}

// The one chain roll you can finish on: the last coin is a single step from home and the
// turn's only roll is a 1 (not 6 then 1, even if the 6 was thrown away). That 1 ends the rolling, and the game is finished with it.
function finishesOnOne(state) {
  const { rolls, discarded, player } = state.turn;
  const left = state.players[player].coins.filter(p => p !== HOME);
  return !discarded?.length && rolls.length === 1 && rolls[0] === 1 && left.length === 1 && left[0] === HOME - 1;
}

// Play a move on a scratch copy (no log), for looking ahead.
function simMove(state, m) {
  const s = {
    phase: state.phase, settings: state.settings, lastEvent: null,
    players: state.players.map(p => ({ ...p, coins: [...p.coins] })),
    turn: { ...state.turn, rolls: [...state.turn.rolls] },
  };
  const pl = s.players[s.turn.player];
  s.turn.rolls.splice(m.roll, 1);
  if (m.kind === 'spawn') { pl.coins[m.coin] = 0; pl.unlocked = true; }
  else {
    pl.coins[m.coin] = m.to;
    doCuts(s, s.turn.player, m.to, () => {});
    if (pl.coins.every(x => x === HOME)) pl.finishedRank = 99;
  }
  return s;
}

// Moves for the remaining rolls, ignoring the use-every-roll rule.
function rawMoves(state) {
  if (state.phase !== 'playing' || state.turn.stage !== 'moving') return [];
  const pIdx = state.turn.player;
  const pl = state.players[pIdx];
  if (pl.finishedRank) return [];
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

// Two ways to throw, chosen at setup. Both give 1–6 or 12.
//  shells: six cowries, each lands face up or down 50/50; count the face-up ones, none up = 12
//          (so 12 and 6 are each 1/64, 1 and 5 are 6/64, 3 is 20/64).
//  kattai: two long four-sided dice with faces 0,1,2,3; add them, 0+0 = 12
//          (12 and 6 are 1/16, 1 and 5 are 2/16, 3 is 4/16).
export const DICE = {
  shells: { label: 'Cowrie shells', roll: rng => Array.from({ length: 6 }, () => rng() < 0.5),
    valid: f => Array.isArray(f) && f.length === 6 && f.every(x => typeof x === 'boolean'),
    value: f => f.filter(Boolean).length || 12 },
  kattai: { label: 'Two dice (0–3)', roll: rng => [0, 0].map(() => Math.floor(rng() * 4)),
    valid: f => Array.isArray(f) && f.length === 2 && f.every(x => Number.isInteger(x) && x >= 0 && x <= 3),
    value: f => f[0] + f[1] || 12 },
};
export function throwDice(kind = 'shells', rng = Math.random) {
  const d = DICE[kind] || DICE.shells;
  const faces = d.roll(rng);
  return { value: d.value(faces), faces };
}
export const rollShells = rng => { const r = throwDice('shells', rng); return { value: r.value, shells: r.faces }; };

// Apply an action and return the new state. Throws on illegal actions.
export function apply(prev, action) {
  const state = clone(prev);
  state.seq = (state.seq || 0) + 1;
  state.lastEvent = null;           // what just happened, for animations on every screen
  const t = state.turn;
  const pl = state.players[t.player];
  const log = m => { state.log.push(m); if (state.log.length > 80) state.log.shift(); };
  const who = actorName(state);

  switch (action.type) {
    case 'roll': {
      if (state.phase !== 'playing' || t.stage !== 'rolling') throw new Error('Not time to roll');
      const v = action.value;
      if (!ROLL_VALUES.includes(v)) throw new Error('Bad roll');
      const d = DICE[state.settings.dice] || DICE.shells;
      const f = action.faces ?? action.shells;
      const faces = d.valid(f) && d.value(f) === v ? f : null; // typed-in rolls have no faces
      state.lastEvent = { type: 'roll', player: t.player, value: v, faces };
      t.faces = faces;
      // Before a side's first 1, rolls are thrown away (they still chain on 1/5/6/12).
      if (!pl.unlocked && !t.rolls.includes(1) && v !== 1) (t.discarded ||= []).push(v);
      else t.rolls.push(v);
      // In a team the 1 itself lets this person in, even if no coin is left in the yard to bring out.
      if (pl.members && v === 1 && !pl.unlocked) { pl.unlocked = true; log(`${who} rolled a தாயம் — their rolls count now`); }
      const last1 = finishesOnOne(state);
      // Short-circuit: once the rolls so far can never all be used (an overshoot), stop rolling.
      if (!last1 && CHAIN_VALUES.includes(v) && t.rolls.length && overshot(state)) {
        log(`${who} rolled ${t.rolls.join(' + ')} — overshoots, turn skipped, nothing moves`);
        t.rolls = [];
        t.stage = 'moving';
        settle(state, log, 'overshoot');
        return state;
      }
      if (last1 || !CHAIN_VALUES.includes(v)) {
        t.stage = 'moving';
        const lost = t.discarded?.length ? ` (lost before the 1: ${t.discarded.join(', ')})` : '';
        log(`${who} rolled ${t.rolls.join(' + ') || 'nothing usable'}${lost}`);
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
      state.lastEvent = { type: 'move', player: t.player, coin: m.coin, kind: m.kind, cut: 0, victims: [], by: pl.members?.[t.member]?.name ?? null };
      if (m.kind === 'spawn') {
        pl.coins[m.coin] = 0;
        if (!pl.unlocked) { pl.unlocked = true; log(`${pl.name} is in! First coin out with a 1.`); }
        else log(`${who} brought out a coin with a ${m.value}`);
      } else {
        pl.coins[m.coin] = m.to;
        doCuts(state, t.player, m.to, log);
        if (m.to === HOME) log(`${who} got a coin home!`);
        else log(`${who} moved ${m.value}`);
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
      log(`${who} passed`);
      t.rolls = [];
      t.stage = 'moving';
      settle(state, log, 'pass');
      return state;
    }
    case 'place': { // free edit: put any coin anywhere
      const p = state.players[action.player];
      if (!p || action.coin < 0 || action.coin >= p.coins.length) throw new Error('Bad coin');
      const pos = action.pos;
      if (!(pos === YARD || (pos >= 0 && pos <= HOME))) throw new Error('Bad square');
      p.coins[action.coin] = pos;
      if (pos >= 0 && !p.members) p.unlocked = true; // in a team each person still needs their own 1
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
      state.turn = startTurn(state, action.player);
      log(`(edit) Turn given to ${state.players[action.player].name}`);
      return state;
    }
    case 'recolor': {
      const p = state.players[action.player];
      if (!p || !isColor(action.color)) throw new Error('Bad colour');
      p.color = action.color.toLowerCase();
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
      if (qp >= 0 && qp < HOME && squareOf(q.seat, qp) === sq) {
        q.coins[ci] = YARD; cut++;
        if (state.lastEvent && !state.lastEvent.victims.includes(qi)) state.lastEvent.victims.push(qi);
      }
    });
  });
  if (cut) {
    const me = state.players[pIdx];
    me.hasCut = true;
    // Only the first cut of an ordinary turn earns (and announces) the குத்தாட்டம்.
    if (state.lastEvent) { state.lastEvent.cut = cut; state.lastEvent.bonus = !state.turn.isBonus && !state.turn.cutThisTurn; }
    state.turn.cutThisTurn = true;
    log(`✂️ ${actorName(state)} cut ${cut} coin${cut > 1 ? 's' : ''}!`);
  }
}

// After rolling or moving: end the turn if nothing more can be done.
// forced: 'overshoot' (rolls can never all be used) or 'pass' (player gave up the rest).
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
  const who = actorName(state);
  if (t.rolls.length && !forced) log(`${who} can't use all of ${t.rolls.join(' + ')} — turn skipped, nothing moves`);
  // A cut earned a குத்தாட்டம் that can't be played out: rewind the whole turn.
  const skipped = forced === 'overshoot' || (!forced && t.rolls.length);
  if (skipped && t.isBonus && t.start) {
    t.start.forEach((b, i) => Object.assign(state.players[i], { coins: [...b.coins], hasCut: b.hasCut, unlocked: b.unlocked, ...(b.members && { members: b.members.map(m => ({ ...m })) }) }));
    if (state.lastEvent) state.lastEvent.rewind = true;
    log(`${who}'s குத்தாட்டம் overshoots — the whole turn is undone, the cut coins go back`);
  }
  // A person's first 1 sticks only if the turn wasn't skipped, like everything else in it.
  if (me.members && !skipped && me.unlocked) me.members[t.member].unlocked = true;
  // At most one kuththaattam per turn: a cut made during the extra turn earns nothing more.
  if (t.cutThisTurn && !t.isBonus && !me.finishedRank) {
    state.turn = { ...freshTurn(t.player, true), start: t.start, ...(me.members && { member: t.member }) };
    log(`குத்தாட்டம்! ${who} gets one extra turn.`);
    return;
  }
  if (me.members) me.nextMember = (t.member + 1) % me.members.length;   // a teammate plays the side's next turn
  let n = t.player;
  do { n = (n + 1) % state.players.length; } while (state.players[n].finishedRank);
  state.turn = startTurn(state, n);
}
