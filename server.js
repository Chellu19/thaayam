// The room server: holds each room's game and passes every change to everyone in it.
// Devices only ever talk to this server, so rooms work on any network that can open a website.
// Rooms live in memory; browsers keep a copy and hand it back if the server restarts.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import * as R from './room.js';

const MAX_ROOMS = 500, MAX_PEOPLE = 16, MAX_PER_SECOND = 30;
const EMPTY_ROOM_MS = 6 * 60 * 60 * 1000;
const REPLACED = 4001;   // close code: the same person opened the room somewhere else

export function createServer() {
  const rooms = new Map();   // code -> { ...room, conns: Map(id -> socket), emptySince }
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end('Thaayam room server is running\n');
  });
  const wss = new WebSocketServer({ server, maxPayload: 128 * 1024 });
  const tell = (ws, msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
  const broadcast = (code, room) => { const s = R.snapshot(room, code); for (const c of room.conns.values()) tell(c, s); };

  function join(ws, msg) {
    const code = String(msg.code || ''), id = String(msg.id || '');
    if (!/^[A-Z0-9]{5}$/.test(code) || !/^[a-z0-9]{4,20}$/.test(id)) return tell(ws, { type: 'error', message: 'Bad room code' });
    if (ws.code && (ws.code !== code || ws.id !== id)) return tell(ws, { type: 'error', message: 'Already in a room' });
    let room = rooms.get(code);
    // create: 'new' = a brand new code, true = bring back a room this person was in before
    if (room && msg.create === 'new' && !room.conns.has(id)) return tell(ws, { type: 'taken' });
    if (!room) {
      if (!msg.create) return tell(ws, { type: 'no-room' });
      if (rooms.size >= MAX_ROOMS) return tell(ws, { type: 'error', message: 'The server is full, try again later' });
      rooms.set(code, room = { ...R.newRoom(), conns: new Map() });
    }
    if (!room.conns.has(id) && room.conns.size >= MAX_PEOPLE) return tell(ws, { type: 'error', message: 'That room is full' });
    const old = room.conns.get(id);
    ws.code = code; ws.id = id;
    room.conns.set(id, ws);
    if (old && old !== ws) old.close(REPLACED);
    room.people[id] = { name: R.cleanName(msg.name) };
    R.restore(room, msg.restore);
    broadcast(code, room);
  }

  wss.on('connection', ws => {
    ws.alive = true;
    let count = 0, since = Date.now();
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('message', data => {
      if (Date.now() - since > 1000) { since = Date.now(); count = 0; }
      if (++count > MAX_PER_SECOND) return ws.close(1008);
      ws.alive = true;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') return tell(ws, { type: 'pong' });
      if (msg.type === 'join') return join(ws, msg);
      const room = rooms.get(ws.code);
      if (!room || room.conns.get(ws.id) !== ws) return;
      try { R.request(room, msg, ws.id); } catch (e) { return tell(ws, { type: 'error', message: e.message }); }
      broadcast(ws.code, room);
    });
    ws.on('close', () => {
      const room = rooms.get(ws.code);
      if (!room || room.conns.get(ws.id) !== ws) return;
      room.conns.delete(ws.id);
      delete room.people[ws.id];
      if (room.conns.size) broadcast(ws.code, room); else room.emptySince = Date.now();
    });
  });

  // Drop connections that died without saying so, and rooms nobody has come back to.
  const sweep = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } }
    for (const [code, r] of rooms) if (!r.conns.size && Date.now() - r.emptySince > EMPTY_ROOM_MS) rooms.delete(code);
  }, 30000);
  server.on('close', () => clearInterval(sweep));
  server.stop = () => { for (const ws of wss.clients) ws.terminate(); return new Promise(r => server.close(r)); };
  return server;
}

if (process.argv[1] === import.meta.filename) {
  const port = process.env.PORT || 8787;
  createServer().listen(port, () => console.log(`Room server on port ${port}`));
}
