import assert from 'node:assert/strict';
import * as G from '../game.js';

// path sanity: 49 distinct squares per seat, all cover the board
for (const p of G.PATHS) { assert.equal(new Set(p.map(G.key)).size, 49); }
assert.deepEqual(G.PATHS[1][0], [3, 6]);
// adjacency: each step moves one square orthogonally
for (const p of G.PATHS) for (let i = 1; i < 49; i++) {
  const d = Math.abs(p[i][0]-p[i-1][0]) + Math.abs(p[i][1]-p[i-1][1]); assert.ok(d === 1 || (i === 48 && d === 2), "step "+i);
}

let s = G.newGame({ numPlayers: 2, coins: 2 });
assert.deepEqual(s.players.map(p => p.seat), [0, 2]);
// no 1 → can't move, turn passes
s = G.apply(s, { type: 'roll', value: 5 });
s = G.apply(s, { type: 'roll', value: 3 });
assert.equal(s.turn.player, 1);
// chain 1,6,2 for player 1: 1 spawns, 6 moves, 2 moves
s = G.apply(s, { type: 'roll', value: 1 });
s = G.apply(s, { type: 'roll', value: 6 });
assert.equal(s.turn.stage, 'rolling');
s = G.apply(s, { type: 'roll', value: 2 });
let mv = G.legalMoves(s);
assert.deepEqual(mv.map(m => m.kind), ['spawn']); // only the 1 is usable now
s = G.apply(s, { type: 'move', roll: mv[0].roll, coin: mv[0].coin });
assert.equal(s.players[1].coins[0], 0);
mv = G.legalMoves(s);
assert.equal(mv.length, 2);
s = G.apply(s, { type: 'move', roll: mv.find(m=>m.value===6).roll, coin: 0 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[1].coins[0], 8);
assert.equal(s.turn.player, 0);

// 5 must spawn once unlocked
s = G.apply(s, { type: 'roll', value: 1 });
s = G.apply(s, { type: 'roll', value: 5 });
s = G.apply(s, { type: 'roll', value: 3 });
mv = G.legalMoves(s);
assert.ok(mv.filter(m => m.value === 1).every(m => m.kind === 'spawn'));
s = G.apply(s, { type: 'move', roll: s.turn.rolls.indexOf(1), coin: 0 });
mv = G.legalMoves(s);
assert.ok(mv.filter(m => m.value === 5).every(m => m.kind === 'spawn'));
s = G.apply(s, { type: 'move', roll: s.turn.rolls.indexOf(5), coin: 1 });
assert.deepEqual(s.players[0].coins, [0, 0]);

// Cutting: put player0 coin where player1 coin is minus 3 (non-safe), then move 3
s = G.newGame({ numPlayers: 2, coins: 1 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 2 });       // (6,5)
const target = G.posOfSquare(2, G.squareOf(0, 5));
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: target });
s = G.apply(s, { type: 'roll', value: 3 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[1].coins[0], G.YARD);
assert.ok(s.players[0].hasCut);
assert.equal(s.turn.player, 0, 'kuththaattam bonus turn');
assert.ok(s.turn.isBonus);
s = G.apply(s, { type: 'roll', value: 2 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.turn.player, 1, 'only one bonus');

// Safe square: no cut on start squares
s = G.newGame({ numPlayers: 2, coins: 1 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 9 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: 0 }); // seat 2 start = (0,3) = seat0 pos 12
assert.equal(G.squareOf(0, 12), G.squareOf(2, 0));
s = G.apply(s, { type: 'roll', value: 3 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[1].coins[0], 0);

// No cut yet → wraps round outer ring
s = G.newGame({ numPlayers: 2, coins: 1 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 22 });
s = G.apply(s, { type: 'roll', value: 4 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[0].coins[0], 2);

// Overshoot near home ends turn
s = G.newGame({ numPlayers: 2, coins: 1 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 46 });
s = G.apply(s, { type: 'toggleFlag', player: 0, flag: 'hasCut' });
s = G.apply(s, { type: 'roll', value: 3 });
assert.equal(s.turn.player, 1);
// exact finish → wins, game over for 2 players
s = G.apply(s, { type: 'setTurn', player: 0 });
s = G.apply(s, { type: 'roll', value: 2 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.phase, 'over');
assert.deepEqual(s.winners, [0, 1]);
console.log('all rules tests passed');
