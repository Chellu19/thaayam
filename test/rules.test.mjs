import assert from 'node:assert/strict';
import * as G from '../game.js';

// path sanity: 49 distinct squares per seat, all cover the board
for (const p of G.PATHS) { assert.equal(new Set(p.map(G.key)).size, 49); }
assert.deepEqual(G.PATHS[1][0], [3, 6]);
// adjacency: each step moves one square orthogonally
for (const p of G.PATHS) for (let i = 1; i < 49; i++) {
  const d = Math.abs(p[i][0]-p[i-1][0]) + Math.abs(p[i][1]-p[i-1][1]); assert.ok(d === 1 || (i === 24 && d === 2), "step "+i);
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
assert.deepEqual(s.players[0].coins.slice(0, 2), [0, 0]);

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

// No cut yet → chokes before the 5x5 entry corner
s = G.newGame({ numPlayers: 2, coins: 6 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 21 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: 3 });   // opponent still cuttable
s = G.apply(s, { type: 'roll', value: 2 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[0].coins[0], 23, 'can move up to the last outer square');
s = G.apply(s, { type: 'setTurn', player: 0 });
s = G.apply(s, { type: 'roll', value: 3 });
assert.equal(s.turn.player, 1, 'no move into 5x5 without a cut');
// release: once nothing is left to cut, an uncut side may go in
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 0; c < 6; c++) s = G.apply(s, { type: 'place', player: 1, coin: c, pos: c < 5 ? G.HOME : 30 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 22 });
assert.ok(G.mayEnter(s, 0));
s = G.apply(s, { type: 'roll', value: 3 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[0].coins[0], 25);
// safe squares: 4 starts + 4 corners of the 5x5 + centre
assert.equal(G.SAFE.size, 9);
for (const sq of [8, 12, 36, 40]) assert.ok(G.SAFE.has(sq));
// coin limits
assert.equal(G.newGame({ coins: 2 }).players[0].coins.length, 6);
assert.equal(G.newGame({ coins: 20 }).players[0].coins.length, 12);

// Overshoot near home ends turn
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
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

// Rolls before a side's first 1 are thrown away; rolls after it are kept
s = G.newGame({ numPlayers: 2, coins: 6 });
s = G.apply(s, { type: 'roll', value: 5 });
s = G.apply(s, { type: 'roll', value: 6 });
assert.deepEqual(s.turn.rolls, []);
assert.deepEqual(s.turn.discarded, [5, 6]);
s = G.apply(s, { type: 'roll', value: 1 });
s = G.apply(s, { type: 'roll', value: 12 });
s = G.apply(s, { type: 'roll', value: 3 });
assert.deepEqual(s.turn.rolls, [1, 12, 3]);
// once unlocked, nothing is thrown away
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
s = G.apply(s, { type: 'setTurn', player: 0 });
s = G.apply(s, { type: 'roll', value: 6 });
assert.deepEqual(s.turn.rolls, [6]);
console.log('discard tests passed');

// Only one kuththaattam per turn: cutting again during the extra turn gives nothing more
s = G.newGame({ numPlayers: 2, coins: 6 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 2 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: G.posOfSquare(2, G.squareOf(0, 5)) });
s = G.apply(s, { type: 'place', player: 1, coin: 1, pos: G.posOfSquare(2, G.squareOf(0, 7)) });
s = G.apply(s, { type: 'roll', value: 3 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.ok(s.turn.isBonus && s.turn.player === 0);
s = G.apply(s, { type: 'roll', value: 2 });
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.players[1].coins[1], G.YARD, 'second cut still happens');
assert.equal(s.lastEvent.bonus, false);
assert.equal(s.turn.player, 1, 'but no second kuththaattam');
console.log('kuththaattam tests passed');

// Every roll must be used: if they can't all be used, the whole turn is skipped
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 30 });
s = G.apply(s, { type: 'toggleFlag', player: 0, flag: 'hasCut' });
s = G.apply(s, { type: 'roll', value: 12 });
s = G.apply(s, { type: 'roll', value: 3 });     // 30+12+3 = 45 fits
assert.equal(s.turn.player, 0);
assert.equal(G.legalMoves(s).length, 2);
s = G.apply(s, { type: 'setTurn', player: 0 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 40 });
s = G.apply(s, { type: 'roll', value: 6 });
s = G.apply(s, { type: 'roll', value: 3 });     // 40+3 ok, but 6 more overshoots → can't use all
assert.equal(s.turn.player, 1, 'whole turn skipped');
assert.equal(s.players[0].coins[0], 40, 'nothing moved');
// with two coins, a move that would strand a roll is not offered
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 2; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 44 });
s = G.apply(s, { type: 'place', player: 0, coin: 1, pos: 30 });
s = G.apply(s, { type: 'toggleFlag', player: 0, flag: 'hasCut' });
s = G.apply(s, { type: 'roll', value: 12 });
s = G.apply(s, { type: 'roll', value: 4 });
// 12 only fits coin 1 (30→42); then 4 can go to either. 4 on coin 1 first (→34) still lets 12 go 34→46.
const mv2 = G.legalMoves(s);
assert.ok(mv2.every(m => !(m.coin === 0 && m.value === 12)));
assert.ok(mv2.some(m => m.coin === 0 && m.value === 4));
console.log('use-every-roll tests passed');

// Short-circuit: a chain roll that already overshoots ends the turn at once
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 43 });
s = G.apply(s, { type: 'toggleFlag', player: 0, flag: 'hasCut' });
s = G.apply(s, { type: 'roll', value: 12 });
assert.equal(s.turn.player, 1, 'no more rolling after the 12 overshoots');
assert.equal(s.players[0].coins[0], 43);
// ...but not while a coin waits in the yard (a later 1 could bring it out)
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 5; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 43 });
s = G.apply(s, { type: 'roll', value: 12 });
assert.equal(s.turn.stage, 'rolling');
// dice: both kinds give the same set of values; faces are checked
for (let i = 0; i < 300; i++) for (const k of ['shells', 'kattai']) {
  const r = G.throwDice(k); assert.ok(G.ROLL_VALUES.includes(r.value)); assert.equal(G.DICE[k].value(r.faces), r.value);
}
assert.equal(G.DICE.kattai.value([0, 0]), 12);
s = G.newGame({ numPlayers: 2, coins: 6, dice: 'kattai' });
s = G.apply(s, { type: 'roll', value: 3, faces: [1, 2] });
assert.deepEqual(s.lastEvent.faces, [1, 2]);
s = G.apply(s, { type: 'setTurn', player: 0 });
s = G.apply(s, { type: 'roll', value: 4, faces: [true, false] });  // wrong kind → stored without faces
assert.equal(s.lastEvent.faces, null);
console.log('overshoot + dice tests passed');

// Can't finish on a chain roll: another roll (at least 2) always follows
function lastCoin(pos) {
  let s = G.newGame({ numPlayers: 2, coins: 6 });
  for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
  s = G.apply(s, { type: 'place', player: 0, coin: 0, pos });
  return G.apply(s, { type: 'toggleFlag', player: 0, flag: 'hasCut' });
}
s = G.apply(lastCoin(G.HOME - 6), { type: 'roll', value: 6 });
assert.equal(s.turn.player, 1, '6 away, rolling a 6 ends the turn at once');
s = G.apply(lastCoin(G.HOME - 3), { type: 'roll', value: 1 });
assert.equal(s.turn.stage, 'rolling', '3 away: 1 then a 2 could still finish');
s = G.apply(s, { type: 'roll', value: 1 });
assert.equal(s.turn.player, 1, '3 away: 1 + 1 means at least 4 — turn over');
s = G.apply(lastCoin(G.HOME - 8), { type: 'roll', value: 6 });
s = G.apply(s, { type: 'roll', value: 2 });
assert.equal(G.legalMoves(s).length, 2, '8 away: 6 + 2 finishes');
// ...except a lone 1 when the last coin is exactly one step away
s = G.apply(lastCoin(G.HOME - 1), { type: 'roll', value: 1 });
assert.equal(s.turn.stage, 'moving', '1 away: the 1 stops the rolling');
s = G.apply(s, { type: 'move', roll: 0, coin: 0 });
assert.equal(s.phase, 'over'); assert.deepEqual(s.winners, [0, 1]);
for (const v of [5, 6, 12, 2, 3, 4]) {
  s = G.apply(lastCoin(G.HOME - 1), { type: 'roll', value: v });
  assert.equal(s.turn.player, 1, `1 away: a ${v} is still an overshoot`);
}
s = G.apply(lastCoin(G.HOME - 6), { type: 'roll', value: 5 });
assert.equal(s.turn.player, 1, '6 away: 5 + 1 is not a lone 1');
s = G.apply(lastCoin(G.HOME - 2), { type: 'roll', value: 1 });
assert.equal(s.turn.player, 1, '2 away: a 1 does not finish, and more must follow');
s = G.apply(lastCoin(G.HOME - 1), { type: 'place', player: 0, coin: 1, pos: 5 });
s = G.apply(s, { type: 'roll', value: 1 });
assert.equal(s.turn.stage, 'rolling', 'with another coin still out, a 1 rolls again as usual');
// in a team, someone who isn't in yet can finish with their own first 1
s = G.newGame({ numPlayers: 2, coins: 6 }, [], [], [['Asha', 'Bala'], []]);
for (let c = 0; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: c ? G.HOME : G.HOME - 1 });
const sixOne = G.apply(G.apply(s, { type: 'roll', value: 6 }), { type: 'roll', value: 1 });
assert.equal(sixOne.phase, 'playing'); assert.equal(sixOne.turn.player, 1, '6 then 1 never finishes, even with the 6 thrown away');
s = G.apply(G.apply(s, { type: 'roll', value: 1 }), { type: 'move', roll: 0, coin: 0 });
assert.equal(s.phase, 'over');
s = G.apply(lastCoin(G.HOME - 7), { type: 'roll', value: 6 });
assert.equal(s.turn.player, 1, '7 away: 6 + 1 cannot finish');
console.log('chain-finish tests passed');

// Choked (no cut yet): going past the entry ends the turn at once
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME }); // only one coin outside
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 18 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: G.posOfSquare(2, G.squareOf(0, 3)) }); // opponent behind, can't be cut
s = G.apply(s, { type: 'roll', value: 5 });     // 18+5 = 23 ok, but another roll must follow → past the entry
assert.equal(s.turn.player, 1, 'choked: 5 then anything overshoots the entry');
// ...but if a move this turn could cut, the turn goes on
s = G.newGame({ numPlayers: 2, coins: 6 });
for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 14 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: G.posOfSquare(2, G.squareOf(0, 20)) });
s = G.apply(s, { type: 'roll', value: 6 });     // 14+6 = 20 cuts → entry opens for the next roll
assert.equal(s.turn.stage, 'rolling');
console.log('choke-overshoot tests passed');


// The குத்தாட்டம் is announced once per turn: a second cut in the same turn isn't
s = G.newGame({ numPlayers: 2, coins: 6 });
s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 2 });
s = G.apply(s, { type: 'place', player: 0, coin: 1, pos: 8 });
s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: G.posOfSquare(2, G.squareOf(0, 5)) });
for (let c = 2; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
s = G.apply(s, { type: 'place', player: 1, coin: 1, pos: G.posOfSquare(2, G.squareOf(0, 14)) });
s = G.apply(s, { type: 'roll', value: 6 });
s = G.apply(s, { type: 'roll', value: 3 });
s = G.apply(s, { type: 'move', roll: s.turn.rolls.indexOf(3), coin: 0 });
assert.equal(s.lastEvent.bonus, true, 'first cut announces');
s = G.apply(s, { type: 'move', roll: s.turn.rolls.indexOf(6), coin: 1 });
assert.equal(s.lastEvent.cut, 1);
assert.equal(s.lastEvent.bonus, false, 'second cut in the same turn does not');
console.log('banner-once tests passed');

// A cut earns a குத்தாட்டம் that then overshoots → the whole turn is undone
{
  let s = G.newGame({ numPlayers: 2, coins: 6 });
  for (let c = 2; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
  s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 40 });
  s = G.apply(s, { type: 'place', player: 0, coin: 1, pos: 43 });
  const victim = G.posOfSquare(2, G.squareOf(0, 42));
  s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: victim });
  s = G.apply(s, { type: 'setTurn', player: 0 });
  s = G.apply(s, { type: 'roll', value: 5 });
  s = G.apply(s, { type: 'roll', value: 2 });
  s = G.apply(s, { type: 'move', roll: 0, coin: 1 });           // 43 + 5 → home
  s = G.apply(s, { type: 'move', roll: 0, coin: 0 });           // 40 + 2 → cut
  assert.equal(s.players[0].coins[1], G.HOME);
  assert.equal(s.players[1].coins[0], G.YARD, 'cut');
  assert.ok(s.turn.isBonus && s.turn.player === 0, 'குத்தாட்டம் turn');
  s = G.apply(s, { type: 'roll', value: 6 });                   // 6 away: 6 + another roll overshoots
  assert.equal(s.turn.player, 1, 'passes to the next player');
  assert.deepEqual(s.players[0].coins.slice(0, 2), [40, 43], 'finish and cut both undone');
  assert.equal(s.players[1].coins[0], victim, 'cut coin comes back');
  assert.equal(s.players[0].hasCut, false, 'cut credit removed');
  assert.ok(s.lastEvent.rewind);
}
// ...but a roll that only overshoots ONE coin isn't an overshoot: another coin can take it
{
  let s = G.newGame({ numPlayers: 2, coins: 6 });
  for (let c = 3; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
  s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 40 });
  s = G.apply(s, { type: 'place', player: 0, coin: 1, pos: 10 });
  s = G.apply(s, { type: 'place', player: 0, coin: 2, pos: 26 });
  s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: G.posOfSquare(2, G.squareOf(0, 42)) });
  s = G.apply(s, { type: 'setTurn', player: 0 });
  s = G.apply(s, { type: 'roll', value: 2 });
  s = G.apply(s, { type: 'move', roll: 0, coin: 0 });           // 40 + 2 → cut
  assert.ok(s.turn.isBonus);
  s = G.apply(s, { type: 'roll', value: 12 });                  // too far for the coin at 42…
  s = G.apply(s, { type: 'roll', value: 3 });
  assert.equal(s.turn.player, 0, '…but other coins can use it, so the turn goes on');
  assert.ok(G.legalMoves(s).length > 0);
  assert.ok(G.legalMoves(s).every(m => m.coin !== 0 || m.value === 3), 'the coin at 42 can only take the 3');
  assert.equal(s.players[1].coins[0], G.YARD, 'cut stands');
}
console.log('kuththaattam-overshoot rewind tests passed');

// Choked with coins still in the yard: only a later 1 or 5 bringing a coin out can save the chain
function chokedWithYard(yard) {
  let s = G.newGame({ numPlayers: 2, coins: 6 });
  for (let c = 1 + yard; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
  s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 20 });          // can't go past the entry: no cut yet
  s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: 0 });           // on its start square: safe, can't be cut
  s = G.apply(s, { type: 'setTurn', player: 0 });
  return G.apply(s, { type: 'roll', value: 12 });
}
{
  let s = chokedWithYard(1);
  assert.equal(s.turn.stage, 'rolling', 'one 12: a 1 or 5 could still bring out a coin to take it');
  s = G.apply(s, { type: 'roll', value: 12 });
  assert.equal(s.turn.player, 1, '12 + 12 with one coin in the yard can never be used — turn over');
  s = chokedWithYard(2);
  s = G.apply(s, { type: 'roll', value: 12 });
  assert.equal(s.turn.stage, 'rolling', 'two coins in the yard could take a 12 each');
}
console.log('choke-with-yard tests passed');

// Teams: people share a side's coins, rotate turns, and each needs their own 1
{
  const roll = (s, value) => G.apply(s, { type: 'roll', value });
  const move = s => { const m = G.legalMoves(s)[0]; return G.apply(s, { type: 'move', roll: m.roll, coin: m.coin }); };
  let s = G.newGame({ numPlayers: 2, coins: 6 }, ['Red', 'Yellow'], [], [['Asha', 'Bala'], []]);
  assert.equal(s.players[1].members, null, 'the other side is a side of one');
  assert.equal(G.actorName(s), 'Asha (Red)');
  assert.equal(G.claimKey(s, 0, 1), '0:1'); assert.equal(G.claimKey(s, 1), '1');
  s = roll(roll(s, 1), 3);                       // Asha: 1 brings a coin out, 3 moves it
  s = move(s); s = move(s);
  assert.equal(s.players[0].coins.filter(p => p === 3).length, 1);
  assert.equal(s.turn.player, 1);
  s = roll(s, 2);                                // Yellow: nothing
  assert.equal(G.actorName(s), 'Bala (Red)', "the side's next turn is the teammate's");
  s = roll(s, 5);
  assert.deepEqual(s.turn.discarded, [5], "Bala isn't in: a 5 is thrown away though the team has a coin out");
  s = roll(s, 3);
  assert.equal(s.turn.player, 1, 'and the 3 counts for nothing');
  assert.deepEqual(s.players[0].members.map(m => m.unlocked), [true, false]);
  s = roll(s, 2);
  assert.equal(G.actorName(s), 'Asha (Red)');
  s = roll(s, 2);
  assert.equal(s.turn.stage, 'moving', 'Asha is still in');
  s = move(s); s = roll(s, 2);
  for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: 10 });
  s = roll(roll(s, 1), 2);                       // Bala's own 1, with no coin left in the yard
  assert.ok(G.legalMoves(s).some(m => m.value === 1 && m.kind === 'move'), 'the 1 is then an ordinary move');
  s = move(s); s = move(s);
  assert.deepEqual(s.players[0].members.map(m => m.unlocked), [true, true]);
}
{ // a skipped turn doesn't let anyone in, and a cut's extra turn stays with the same person
  let s = G.newGame({ numPlayers: 2, coins: 6 }, [], [], [['Asha', 'Bala'], []]);
  for (let c = 1; c < 6; c++) s = G.apply(s, { type: 'place', player: 0, coin: c, pos: G.HOME });
  s = G.apply(s, { type: 'place', player: 0, coin: 0, pos: 39 });
  const victim = G.posOfSquare(2, G.squareOf(0, 42));
  s = G.apply(s, { type: 'place', player: 1, coin: 0, pos: victim });
  s = G.apply(s, { type: 'setTurn', player: 0 });
  s = G.apply(G.apply(s, { type: 'roll', value: 1 }), { type: 'roll', value: 2 });
  while (s.turn.stage === 'moving') { const m = G.legalMoves(s)[0]; s = G.apply(s, { type: 'move', roll: m.roll, coin: m.coin }); }
  assert.ok(s.turn.isBonus); assert.equal(s.turn.member, 0);
  assert.equal(s.players[0].members[0].unlocked, true);
  s = G.apply(s, { type: 'roll', value: 6 });    // overshoots: the whole turn is undone
  assert.equal(s.players[1].coins[0], victim);
  assert.equal(s.players[0].members[0].unlocked, false, 'the 1 is undone with the rest of the turn');
  assert.equal(s.players[0].nextMember, 1, 'the teammate still plays next');
}
console.log('team tests passed');
