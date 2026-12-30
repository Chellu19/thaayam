// One room: the game, who is in it and who plays what. Pure logic, no networking, shared by
// the room server (server.js) and "play on this device only" (app.js).
import * as G from './game.js';

export const newRoom = () => ({ game: null, claims: {}, people: {}, history: [], rev: 0 });

const MAX_UNDO = 60;
export const cleanName = (s, fallback = 'Guest') => (typeof s === 'string' ? s.trim().slice(0, 20) : '') || fallback;

export function mayPlay(room, who) {
  const g = room.game;
  if (g.settings.anyoneCanMove) return true;
  const owner = room.claims[G.claimKey(g, g.turn.player, g.turn.member)];
  return !owner || owner === who || !room.people[owner];
}

// Apply one request from a person. Throws, leaving the room unchanged, when it isn't allowed.
export function request(room, msg, from) {
  const g = room.game;
  const remember = () => { room.history.push(g); if (room.history.length > MAX_UNDO) room.history.shift(); };
  switch (msg.type) {
    case 'newGame': {
      const { numPlayers, coins, anyoneCanMove, dice } = msg.settings || {};
      const list = x => (Array.isArray(x) ? x.slice(0, 4) : []);
      const next = G.newGame({ numPlayers, coins, anyoneCanMove: !!anyoneCanMove, dice },
        list(msg.names).map(n => cleanName(n, '')), list(msg.colors),
        list(msg.members).map(side => list(side).map(n => cleanName(n, ''))));
      if (g) remember();
      room.game = next;
      room.claims = {};
      break;
    }
    case 'claim': {
      const k = String(msg.player);
      if (!/^[0-3](:[0-3])?$/.test(k)) throw new Error('Bad player');
      const owner = room.claims[k], free = !owner || !room.people[owner] || owner === from;
      if (!free) { if (msg.release) break; throw new Error('Someone else has that colour'); }
      if (msg.release) delete room.claims[k]; else room.claims[k] = from;
      break;
    }
    case 'undo':
      if (!room.history.length) throw new Error('Nothing to undo');
      room.game = room.history.pop();
      break;
    case 'act': {
      if (!g) throw new Error('No game yet');
      const a = msg.action || {};
      for (const k of ['player', 'coin', 'pos', 'roll', 'value']) if (a[k] !== undefined && !Number.isInteger(a[k])) throw new Error('Bad request');
      if (['roll', 'move', 'endTurn'].includes(a.type) && !mayPlay(room, from)) throw new Error("It's not your colour's turn");
      const next = G.apply(g, a);
      remember();
      room.game = next;
      break;
    }
    default: throw new Error('Unknown request');
  }
  room.rev++;
}

export const snapshot = (room, code) => ({
  type: 'sync', code, rev: room.rev, game: room.game, claims: room.claims, people: room.people, canUndo: room.history.length > 0,
});

// Is this a game we can safely carry on from? (Copies come back from people's browsers.)
export function validGame(g) {
  try {
    const n = g.players.length;
    if (!['playing', 'over'].includes(g.phase) || n < 2 || n > 4 || !Array.isArray(g.log) || !Array.isArray(g.winners)) return false;
    if (g.log.length > 80 || !g.log.every(x => typeof x === 'string') || !Number.isInteger(g.seq)) return false;
    if (!g.players.every(p => Number.isInteger(p.seat) && p.seat >= 0 && p.seat < 4 && typeof p.name === 'string' && p.name.length <= 20 && G.isColor(p.color)
      && Array.isArray(p.coins) && p.coins.length >= G.MIN_COINS && p.coins.length <= G.MAX_COINS
      && p.coins.every(c => c === G.YARD || (Number.isInteger(c) && c >= 0 && c <= G.HOME))
      && (!p.members || (p.members.length >= 2 && p.members.length <= G.MAX_MEMBERS && p.members.every(m => typeof m.name === 'string' && m.name.length <= 20))))) return false;
    if (!g.players[g.turn.player] || !['rolling', 'moving'].includes(g.turn.stage)) return false;
    if (g.turn.rolls.length > 60 || !g.turn.rolls.every(v => G.ROLL_VALUES.includes(v)) || !G.DICE[g.settings.dice]) return false;
    G.legalMoves(g);
    return true;
  } catch { return false; }
}

// Take back a copy a browser kept, if it is newer than what the room has. This is how a game
// survives the server restarting: the free plan forgets everything when it goes to sleep.
export function restore(room, copy) {
  if (!copy || !Number.isInteger(copy.rev) || copy.rev <= room.rev || copy.rev > 1e9 || !validGame(copy.game)) return false;
  room.game = copy.game;
  room.claims = Object.fromEntries(Object.entries(copy.claims || {}).filter(([k, v]) => /^[0-3](:[0-3])?$/.test(k) && typeof v === 'string' && v.length <= 20));
  room.history = [];
  room.rev = copy.rev;
  return true;
}
