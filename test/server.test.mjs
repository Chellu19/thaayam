// Real connections to a real room server on a spare port.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createServer } from '../server.js';

let server, port;
async function start(p = 0) { server = createServer().listen(p); await once(server, 'listening'); port = server.address().port; }
async function client(id, join) {
  const ws = new WebSocket(`ws://localhost:${port}`), got = [], waiting = [];
  ws.on('message', d => { const m = JSON.parse(d); const w = waiting.shift(); w ? w(m) : got.push(m); });
  await once(ws, 'open');
  const c = { ws, send: m => ws.send(JSON.stringify(m)),
    next: () => got.length ? Promise.resolve(got.shift()) : new Promise((ok, no) => { const t = setTimeout(() => no(new Error('no message for ' + id)), 3000); waiting.push(m => { clearTimeout(t); ok(m); }); }) };
  if (join) c.send({ type: 'join', id, name: id, ...join });
  return c;
}
const act = action => ({ type: 'act', action });
const newGame = { type: 'newGame', settings: { numPlayers: 2, coins: 6 }, names: ['Red', 'Yellow'] };

await start();
const lost = await client('lost1', { code: 'ZZZZZ' });
assert.equal((await lost.next()).type, 'no-room', 'a wrong code says so');

const a = await client('asha', { code: 'ABCDE', create: 'new' });
assert.equal((await a.next()).game, null);
const b = await client('bala', { code: 'ABCDE' });
assert.equal(Object.keys((await b.next()).people).length, 2);
assert.deepEqual((await a.next()).people.bala, { name: 'bala' });
const clash = await client('chitra', { code: 'ABCDE', create: 'new' });
assert.equal((await clash.next()).type, 'taken');

const both = async () => { const [x, y] = [await a.next(), await b.next()]; assert.deepEqual(x, y, 'everyone sees the same thing'); return x; };
a.send(newGame); assert.equal((await both()).game.players.length, 2);
a.send({ type: 'claim', player: '0' }); assert.equal((await both()).claims['0'], 'asha');
b.send(act({ type: 'roll', value: 1 }));
assert.match((await b.next()).message, /not your colour/, "can't play someone else's colour");
b.send({ type: 'claim', player: '0' }); assert.match((await b.next()).message, /Someone else/);
a.send(act({ type: 'roll', value: 1 })); assert.deepEqual((await both()).game.turn.rolls, [1]);
b.ws.send('not json'); b.send({ type: 'claim', player: '__proto__' }); assert.equal((await b.next()).type, 'error');
b.send({ type: 'ping' }); assert.equal((await b.next()).type, 'pong');

// the creator leaves: the room stays open for the others
a.ws.close();
let s = await b.next();
assert.deepEqual(Object.keys(s.people), ['bala']); assert.deepEqual(s.game.turn.rolls, [1]);

// the server restarts: the room comes back from a browser's copy, and the newest copy wins
const copy = { game: s.game, claims: s.claims, rev: s.rev }, old = { ...copy, rev: copy.rev - 1, game: { ...copy.game, turn: { ...copy.game.turn, rolls: [] } } };
const samePort = port; await server.stop(); await start(samePort);
const a2 = await client('asha', { code: 'ABCDE', create: true, restore: old });
assert.deepEqual((await a2.next()).game.turn.rolls, []);
const b2 = await client('bala', { code: 'ABCDE', create: true, restore: copy });
s = await b2.next();
assert.deepEqual(s.game.turn.rolls, [1]); assert.equal(s.claims['0'], 'asha');
await a2.next();
const bad = await client('bad1', { code: 'ABCDE', restore: { rev: 999, game: { players: [{}, {}] } } });
assert.deepEqual((await bad.next()).game.turn.rolls, [1], 'a broken copy is ignored');

// the same person opening the room again takes over from their old connection
const closed = once(b2.ws, 'close');
await client('bala', { code: 'ABCDE' });
assert.equal((await closed)[0], 4001);
await server.stop();
console.log('room server tests passed');
process.exit(0);
