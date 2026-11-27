import * as G from './game.js';

// ---------- identity & helpers ----------
const LS = window.localStorage;
const SS = window.sessionStorage; // per tab, so two tabs on one computer act as two people
const myId = SS.getItem('thaayam-id') || (() => {
  const id = Math.random().toString(36).slice(2, 10); SS.setItem('thaayam-id', id); return id;
})();
let myName = LS.getItem('thaayam-name') || '';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const peerIdFor = code => 'thaayam-v1-' + code;
const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
};

// ---------- room state ----------
// Every device keeps a full copy; the host's copy is the authority.
let room = { code: null, game: null, claims: {}, people: {}, history: [] };
let mode = null;               // 'local' | 'host' | 'guest'
let net = { peer: null, conns: new Map(), hostConn: null, status: 'offline', lostAt: 0 };
let ui = { selRoll: null, edit: false, editSel: null, shells: null, rolling: false, toast: '', setup: G.defaultSettings(), names: ['', '', '', ''] };

const saveHost = () => {
  if (mode === 'local') LS.setItem('thaayam-local', JSON.stringify({ game: room.game, history: room.history.slice(-30) }));
  if (mode === 'host') LS.setItem('thaayam-room-' + room.code, JSON.stringify({ game: room.game, claims: room.claims, history: room.history.slice(-30) }));
};

// ---------- authority: apply a request ----------
function handle(msg, from) {
  const g = room.game;
  try {
    if (msg.type === 'hello') { room.people[from] = { name: String(msg.name || 'Guest').slice(0, 20) }; }
    else if (msg.type === 'newGame') {
      if (g) room.history.push(g);
      room.game = G.newGame(msg.settings, msg.names);
      room.claims = {};
    } else if (msg.type === 'claim') {
      const k = String(msg.player);
      if (msg.release) { if (room.claims[k] === from || !room.people[room.claims[k]]) delete room.claims[k]; }
      else if (!room.claims[k] || !room.people[room.claims[k]] || room.claims[k] === from) room.claims[k] = from;
      else throw new Error('Someone else has that colour');
    } else if (msg.type === 'undo') {
      if (!room.history.length) throw new Error('Nothing to undo');
      room.game = room.history.pop();
    } else if (msg.type === 'act') {
      if (!g) throw new Error('No game yet');
      const a = msg.action;
      if (['roll', 'move', 'endTurn'].includes(a.type) && !mayPlay(g, from)) throw new Error("It's not your colour's turn");
      const next = G.apply(g, a);
      room.history.push(g); if (room.history.length > 60) room.history.shift();
      room.game = next;
    }
  } catch (e) {
    return reply(from, e.message);
  }
  saveHost();
  broadcast();
}

function mayPlay(g, who) {
  if (g.settings.anyoneCanMove) return true;
  const owner = room.claims[String(g.turn.player)];
  return !owner || owner === who || !room.people[owner];
}

function snapshot() {
  return { type: 'sync', code: room.code, game: room.game, claims: room.claims, people: room.people, canUndo: room.history.length > 0 };
}
function broadcast() {
  const snap = snapshot();
  for (const c of net.conns.values()) if (c.open) c.send(snap);
  receive(snap);
}
function reply(to, err) {
  if (to === myId) return flash(err);
  const c = [...net.conns.values()].find(c => c.metadata?.id === to);
  c?.open && c.send({ type: 'error', message: err });
}

// Anything the user does goes through here.
function send(msg) {
  if (mode === 'guest') {
    if (net.hostConn?.open) net.hostConn.send(msg);
    else flash('Not connected to the host yet…');
  } else handle(msg, myId);
}
const act = action => send({ type: 'act', action });

// Incoming snapshot (from host, or our own broadcast)
function receive(snap) {
  room.code = snap.code; room.game = snap.game; room.claims = snap.claims; room.people = snap.people; room.canUndo = snap.canUndo;
  if (mode === 'guest' && room.code) LS.setItem('thaayam-mirror-' + room.code, JSON.stringify({ game: room.game, claims: room.claims }));
  const g = room.game;
  if (g && g.turn.stage === 'moving') {
    const moves = G.legalMoves(g);
    if (ui.selRoll == null || g.turn.rolls[ui.selRoll] === undefined || !moves.some(m => m.value === g.turn.rolls[ui.selRoll]))
      ui.selRoll = moves.length ? moves[0].roll : null;
  } else ui.selRoll = null;
  render();
}

// ---------- networking (PeerJS / WebRTC, no server of our own) ----------
const PEER_OPTS = { debug: 1 };

function startHost(code, restore) {
  mode = 'host';
  room.code = code;
  if (restore) Object.assign(room, restore);
  room.people[myId] = { name: myName || 'Host' };
  SS.setItem('thaayam-hosting', code);
  history.replaceState(null, '', '?room=' + code);
  saveHost();
  openHostPeer();
  broadcast();
}

function openHostPeer() {
  if (!window.Peer) { net.status = 'error'; flash('Could not load the connection library — check internet.'); return render(); }
  const peer = new Peer(peerIdFor(room.code), PEER_OPTS);
  net.peer = peer; net.status = 'connecting';
  peer.on('open', () => { net.status = 'online'; render(); });
  peer.on('disconnected', () => { net.status = 'reconnecting'; render(); setTimeout(() => !peer.destroyed && peer.reconnect(), 1500); });
  peer.on('error', err => {
    if (err.type === 'unavailable-id') {
      // Our old session may still be registered after a refresh: try again shortly.
      net.status = 'code-busy'; render();
      peer.destroy(); setTimeout(openHostPeer, 4000);
    } else if (err.type !== 'peer-unavailable') { net.status = 'error: ' + err.type; render(); }
  });
  peer.on('connection', conn => {
    conn.on('open', () => {
      const id = conn.metadata?.id || conn.peer;
      const old = net.conns.get(id); if (old && old !== conn) old.close();
      net.conns.set(id, conn);
      room.people[id] = { name: String(conn.metadata?.name || 'Guest').slice(0, 20) };
      broadcast();
    });
    conn.on('data', msg => handle(msg, conn.metadata?.id || conn.peer));
    conn.on('close', () => {
      const id = conn.metadata?.id || conn.peer;
      if (net.conns.get(id) === conn) { net.conns.delete(id); delete room.people[id]; broadcast(); }
    });
  });
}

function startGuest(code) {
  mode = 'guest';
  room.code = code;
  const mirror = LS.getItem('thaayam-mirror-' + code);
  if (mirror) Object.assign(room, JSON.parse(mirror));
  history.replaceState(null, '', '?room=' + code);
  if (!window.Peer) { net.status = 'error'; flash('Could not load the connection library — check internet.'); return render(); }
  const peer = new Peer(PEER_OPTS);
  net.peer = peer; net.status = 'connecting'; net.lostAt = Date.now();
  peer.on('open', connectToHost);
  peer.on('disconnected', () => setTimeout(() => !peer.destroyed && peer.reconnect(), 1500));
  peer.on('error', err => {
    if (err.type === 'peer-unavailable') { net.status = 'waiting-host'; render(); setTimeout(connectToHost, 3000); }
    else { net.status = 'error: ' + err.type; render(); }
  });
  render();
}

function connectToHost() {
  if (mode !== 'guest' || net.peer.destroyed) return;
  if (net.hostConn?.open) return;
  const conn = net.peer.connect(peerIdFor(room.code), { reliable: true, metadata: { id: myId, name: myName || 'Guest' } });
  net.hostConn = conn;
  conn.on('open', () => { net.status = 'online'; render(); });
  conn.on('data', msg => {
    if (msg.type === 'sync') receive(msg);
    else if (msg.type === 'error') flash(msg.message);
  });
  conn.on('close', () => {
    if (net.hostConn !== conn) return;
    net.status = 'waiting-host'; net.lostAt = Date.now(); render();
    setTimeout(connectToHost, 2000);
  });
}

// If the host's device is gone for good, a guest can carry on hosting with its copy.
function takeOver() {
  // Use whichever copy is newest: what we mirrored as a guest, or what this device saved when it hosted.
  let keep = { game: room.game, claims: room.claims, history: [] };
  const saved = JSON.parse(LS.getItem('thaayam-room-' + room.code) || 'null');
  if (saved?.game && (!keep.game || saved.game.seq >= keep.game.seq)) keep = saved;
  net.peer?.destroy();
  net = { peer: null, conns: new Map(), hostConn: null, status: 'offline', lostAt: 0 };
  room.people = {};
  startHost(room.code, keep);
}

function leaveRoom() {
  if (mode === 'host') SS.removeItem('thaayam-hosting');
  net.peer?.destroy();
  location.href = location.pathname;
}

// ---------- UI actions ----------
let toastTimer;
function flash(msg) { ui.toast = msg; render(); clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.toast = ''; render(); }, 3200); }

function iControlTurn() {
  const g = room.game; if (!g) return false;
  if (g.settings.anyoneCanMove) return true;
  const owner = room.claims[String(g.turn.player)];
  return !owner || owner === myId || !room.people[owner];
}

function rollShells() {
  if (ui.rolling) return;
  ui.rolling = true;
  let ticks = 0;
  const spin = setInterval(() => {
    ui.shells = G.rollShells().shells; render();
    if (++ticks >= 6) {
      clearInterval(spin);
      const r = G.rollShells();
      ui.shells = r.shells; ui.rolling = false;
      act({ type: 'roll', value: r.value });
    }
  }, 70);
}

function clickCoin(pIdx, coin) {
  const g = room.game;
  if (ui.edit) { ui.editSel = { player: pIdx, coin }; return render(); }
  if (g.turn.stage !== 'moving' || pIdx !== g.turn.player || !iControlTurn()) return;
  const moves = G.legalMoves(g);
  const pos = g.players[pIdx].coins[coin];
  const val = g.turn.rolls[ui.selRoll];
  const m = moves.find(m => m.value === val && (m.coin === coin || (m.kind === 'move' && g.players[pIdx].coins[m.coin] === pos) || (m.kind === 'spawn' && pos === G.YARD)));
  if (!m) return flash(val ? `That coin can't use the ${val}` : 'Pick a roll first');
  act({ type: 'move', roll: m.roll, coin: m.coin });
}

function clickSquare(sq) {
  if (!ui.edit || !ui.editSel) return;
  const g = room.game; const { player, coin } = ui.editSel;
  const pos = G.posOfSquare(g.players[player].seat, sq);
  act({ type: 'place', player, coin, pos });
  ui.editSel = null;
}

function clickYard(pIdx) {
  if (!ui.edit || !ui.editSel || ui.editSel.player !== pIdx) return;
  act({ type: 'place', player: pIdx, coin: ui.editSel.coin, pos: G.YARD });
  ui.editSel = null;
}

function inviteLink() { return location.origin + location.pathname + '?room=' + room.code; }
async function copyInvite() {
  const text = inviteLink();
  try { await navigator.clipboard.writeText(text); flash('Invite link copied'); }
  catch { prompt('Copy this link:', text); }
}

// ---------- rendering ----------
const app = $('#app');

function render() {
  app.replaceChildren(mode ? gameScreen() : homeScreen());
  const log = $('.log'); if (log) log.scrollTop = log.scrollHeight;
  if (ui.toast) app.append(h('div', { class: 'toast' }, ui.toast));
}

function homeScreen() {
  const code = new URLSearchParams(location.search).get('room');
  const nameInput = h('input', { class: 'name', placeholder: 'Your name', value: myName, maxlength: 20, oninput: e => { myName = e.target.value; LS.setItem('thaayam-name', myName); } });
  const codeInput = h('input', { class: 'code', placeholder: 'Room code', value: code || '', maxlength: 5, autocapitalize: 'characters' });
  return h('main', { class: 'home' },
    h('div', { class: 'home-card' },
      h('div', { class: 'mark' }, boardMark()),
      h('h1', {}, 'Thaayam'),
      h('p', { class: 'sub' }, 'A shared 7×7 board for playing across countries. Everyone sees the same coins, live.'),
      h('label', {}, 'Your name', nameInput),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => startHost(newCode(), { game: null, claims: {}, history: [] }) }, 'Create a room')),
      h('div', { class: 'or' }, 'or join one'),
      h('div', { class: 'row' }, codeInput,
        h('button', { onclick: () => { const c = codeInput.value.trim().toUpperCase(); if (c.length === 5) startGuest(c); else flash('Room codes are 5 letters'); } }, 'Join')),
      h('button', { class: 'link', onclick: () => {
        mode = 'local'; room.code = null;
        const saved = LS.getItem('thaayam-local'); if (saved) Object.assign(room, JSON.parse(saved));
        broadcast();
      } }, 'Play on this device only'),
    ));
}

function boardMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 70 70');
  let inner = '';
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const safe = G.SAFE.has(r * 7 + c);
    inner += `<rect x="${c * 10 + .5}" y="${r * 10 + .5}" width="9" height="9" rx="1.2" fill="${safe ? '#e9cfa1' : '#f6ead2'}"/>`;
    if (safe) inner += `<path d="M${c * 10 + 2.5} ${r * 10 + 2.5}l5 5M${c * 10 + 7.5} ${r * 10 + 2.5}l-5 5" stroke="#a8442a" stroke-width="1"/>`;
  }
  svg.innerHTML = inner;
  return svg;
}

function statusText() {
  if (mode === 'local') return 'This device only';
  const n = Object.keys(room.people).length;
  const s = net.status;
  if (s === 'online') return mode === 'host' ? `Hosting · ${n} here` : `Connected · ${n} here`;
  if (s === 'waiting-host') return 'Waiting for host…';
  if (s === 'code-busy') return 'Re-opening room…';
  if (s === 'connecting' || s === 'reconnecting') return 'Connecting…';
  return s;
}

function gameScreen() {
  const g = room.game;
  const top = h('header', { class: 'top' },
    h('div', { class: 'brand' }, 'Thaayam'),
    room.code ? h('div', { class: 'room' },
      h('span', { class: 'label' }, 'Room'), h('b', { class: 'codebig' }, room.code),
      h('button', { class: 'small', onclick: copyInvite }, 'Copy invite link')) : null,
    h('div', { class: 'status ' + (net.status === 'online' || mode === 'local' ? 'ok' : 'warn') }, statusText()),
    h('button', { class: 'small ghost', onclick: () => { if (confirm('Leave this room?')) leaveRoom(); } }, 'Leave'),
  );
  const takeoverBar = mode === 'guest' && net.status === 'waiting-host' && room.game && Date.now() - net.lostAt > 8000
    ? h('div', { class: 'banner' }, 'The host seems to be gone. ',
      h('button', { class: 'small', onclick: takeOver }, 'Keep playing — host from this device'))
    : null;
  if (mode === 'guest' && net.status === 'waiting-host' && room.game && !takeoverBar) setTimeout(render, 8500);
  if (!g) return h('div', { class: 'screen' }, top, takeoverBar, setupPanel());
  return h('div', { class: 'screen' }, top, takeoverBar,
    h('div', { class: 'layout' },
      h('section', { class: 'board-wrap' }, boardView(g)),
      h('aside', { class: 'side' }, turnPanel(g), playersPanel(g), toolsPanel(g), logPanel(g))));
}

function setupPanel() {
  const s = ui.setup;
  const num = (label, key, min, max) => h('label', { class: 'field' }, label,
    h('div', { class: 'stepper' },
      h('button', { onclick: () => { s[key] = Math.max(min, s[key] - 1); render(); } }, '−'),
      h('b', {}, s[key]),
      h('button', { onclick: () => { s[key] = Math.min(max, s[key] + 1); render(); } }, '+')));
  const check = (label, key, hint) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: s[key], onchange: e => { s[key] = e.target.checked; } }),
    h('span', {}, label, hint ? h('small', {}, hint) : null));
  const seats = G.seatsFor(s.numPlayers);
  return h('main', { class: 'setup' },
    h('div', { class: 'home-card wide' },
      h('h2', {}, 'New game'),
      mode !== 'local' ? h('p', { class: 'sub' }, 'Share the room code ', h('b', {}, room.code), ' or the invite link. Anyone in the room can set up and start.') : null,
      h('div', { class: 'grid2' }, num('Players / teams', 'numPlayers', 1, 4), num('Coins each', 'coins', 1, 6)),
      h('div', { class: 'names' }, seats.map((seat, i) => h('label', { class: 'nm' },
        h('i', { class: 'dot', style: `background:${G.COLORS[seat]}` }),
        h('input', { placeholder: G.COLOR_NAMES[seat] + ' team name', value: ui.names[i], maxlength: 20, oninput: e => { ui.names[i] = e.target.value; } })))),
      check('Must cut once before entering the inner squares', 'cutToEnterInner', 'Until then, coins keep going round the outer ring.'),
      check('Anyone can move for any colour', 'anyoneCanMove', 'Off: once someone picks a colour, only they can roll for it.'),
      h('button', { class: 'primary', onclick: () => send({ type: 'newGame', settings: { ...s }, names: ui.names.slice(0, s.numPlayers) }) }, 'Start game')));
}

function boardView(g) {
  const turnP = g.players[g.turn.player];
  const moves = G.legalMoves(g);
  const myTurn = iControlTurn() && !ui.edit;
  const selVal = g.turn.rolls[ui.selRoll];
  const live = moves.filter(m => m.value === selVal);
  const movableKeys = new Set(live.map(m => m.kind === 'spawn' ? 'y' : turnP.coins[m.coin]));
  const targets = new Set(live.map(m => G.squareOf(turnP.seat, m.to)));

  // group coins per square
  const at = new Map();
  g.players.forEach((p, pi) => p.coins.forEach((pos, ci) => {
    if (pos < 0) return;
    const sq = G.squareOf(p.seat, pos);
    if (!at.has(sq)) at.set(sq, []);
    at.get(sq).push({ pi, ci, pos });
  }));

  const board = h('div', { class: 'board' + (ui.edit ? ' editing' : '') });
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const sq = r * 7 + c;
    const startSeat = G.START_SQUARES.indexOf(sq);
    const ring = Math.min(r, c, 6 - r, 6 - c);
    const cell = h('div', {
      class: `sq ring${ring}` + (G.SAFE.has(sq) ? ' safe' : '') + (sq === G.CENTER ? ' center' : '') + (myTurn && targets.has(sq) ? ' target' : ''),
      style: startSeat >= 0 && g.players.some(p => p.seat === startSeat) ? `--seat:${G.COLORS[startSeat]}` : null,
      onclick: () => clickSquare(sq),
    });
    if (G.SAFE.has(sq)) cell.append(h('span', { class: 'x' }));
    const here = at.get(sq) || [];
    // one disc per player present, with a count
    const byP = new Map();
    here.forEach(o => { if (!byP.has(o.pi)) byP.set(o.pi, []); byP.get(o.pi).push(o); });
    const stack = h('div', { class: 'stack n' + byP.size });
    for (const [pi, list] of byP) {
      const p = g.players[pi];
      const canGo = myTurn && pi === g.turn.player && list.some(o => movableKeys.has(o.pos));
      const sel = ui.edit && ui.editSel && ui.editSel.player === pi && list.some(o => o.ci === ui.editSel.coin);
      stack.append(h('button', {
        class: 'coin' + (canGo ? ' can' : '') + (sel ? ' sel' : '') + (sq === G.CENTER ? ' home' : ''),
        style: `--c:${p.color}`,
        title: `${p.name} ×${list.length}`,
        onclick: e => { e.stopPropagation(); if (ui.edit && ui.editSel && !list.some(o => o.ci === ui.editSel.coin)) return clickSquare(sq); clickCoin(pi, list[0].ci); },
      }, list.length > 1 ? h('span', {}, list.length) : null));
    }
    cell.append(stack);
    board.append(cell);
  }

  // yards sit outside each player's side
  const yard = side => {
    const pi = g.players.findIndex(p => p.seat === side);
    if (pi < 0) return h('div', { class: 'yard empty side' + side });
    const p = g.players[pi];
    const waiting = p.coins.map((pos, ci) => ({ pos, ci })).filter(o => o.pos === G.YARD);
    const home = p.coins.filter(x => x === G.HOME).length;
    const canSpawn = myTurn && pi === g.turn.player && movableKeys.has('y');
    return h('div', { class: 'yard side' + side + (pi === g.turn.player ? ' active' : ''), style: `--c:${p.color}`, onclick: () => clickYard(pi) },
      h('div', { class: 'yname' }, p.name, p.hasCut ? h('em', { title: 'Has cut — may enter inner rings' }, ' ✂') : null),
      h('div', { class: 'ycoins' }, waiting.map(o => h('button', {
        class: 'coin' + (canSpawn ? ' can' : '') + (ui.edit && ui.editSel?.player === pi && ui.editSel.coin === o.ci ? ' sel' : ''),
        style: `--c:${p.color}`,
        onclick: e => { e.stopPropagation(); clickCoin(pi, o.ci); },
      })), waiting.length === 0 ? h('small', {}, 'all out') : null),
      home ? h('div', { class: 'yhome' }, `${home} home`) : null);
  };
  return h('div', { class: 'table' }, yard(2), h('div', { class: 'mid' }, yard(3), board, yard(1)), yard(0));
}

function turnPanel(g) {
  const p = g.players[g.turn.player];
  const t = g.turn;
  if (g.phase === 'over') {
    return h('div', { class: 'panel turn' },
      h('h3', {}, 'Game over'),
      h('ol', { class: 'ranks' }, g.winners.map(i => h('li', { style: `--c:${g.players[i].color}` }, g.players[i].name))),
      h('button', { class: 'primary', onclick: () => { room.game = null; ui.setup = { ...g.settings }; render(); } }, 'New game'));
  }
  const mine = iControlTurn();
  const owner = room.claims[String(t.player)];
  const who = owner && room.people[owner] ? room.people[owner].name : null;
  const kids = [
    h('div', { class: 'whose', style: `--c:${p.color}` },
      h('i', { class: 'dot' }), h('span', {}, h('b', {}, p.name), t.isBonus ? ' · Kuththaattam turn' : "'s turn"),
      who ? h('small', {}, ` (${owner === myId ? 'you' : who})`) : null),
  ];
  if (t.stage === 'rolling') {
    kids.push(h('div', { class: 'rolls' }, t.rolls.length ? t.rolls.map(v => h('span', { class: 'chip done' }, v)) : h('span', { class: 'hint' }, p.unlocked ? 'Roll. 1, 5, 6, 12 roll again.' : 'Needs a 1 to start.')));
    if (t.rolls.length) kids.push(h('div', { class: 'hint' }, 'Rolled a ' + t.rolls[t.rolls.length - 1] + ' — roll again!'));
    kids.push(h('div', { class: 'shells' }, (ui.shells || Array(6).fill(false)).map(up => h('i', { class: 'shell' + (up ? ' up' : '') }))));
    kids.push(h('button', { class: 'primary big', disabled: !mine || ui.rolling, onclick: rollShells }, 'Roll shells'));
    kids.push(h('div', { class: 'manual' }, h('small', {}, 'Rolled for real? Enter it:'),
      h('div', { class: 'chips' }, G.ROLL_VALUES.map(v => h('button', { class: 'chip', disabled: !mine, onclick: () => act({ type: 'roll', value: v }) }, v)))));
  } else {
    const moves = G.legalMoves(g);
    kids.push(h('div', { class: 'hint' }, 'Pick a roll, then tap a glowing coin.'));
    kids.push(h('div', { class: 'rolls' }, t.rolls.map((v, i) => {
      const usable = moves.some(m => m.value === v);
      return h('button', { class: 'chip big' + (i === ui.selRoll ? ' on' : '') + (usable ? '' : ' dead'), disabled: !mine || !usable, onclick: () => { ui.selRoll = i; render(); } }, v);
    })));
    const sel = t.rolls[ui.selRoll];
    if (sel != null && moves.some(m => m.value === sel && m.kind === 'spawn')) kids.push(h('div', { class: 'hint' }, `A ${sel} must bring out a coin — tap one in your yard.`));
    kids.push(h('button', { class: 'small ghost', disabled: !mine, onclick: () => { if (confirm('Give up the remaining rolls?')) act({ type: 'endTurn' }); } }, 'Skip remaining rolls'));
  }
  if (!mine) kids.push(h('div', { class: 'hint warn' }, `Waiting for ${who || p.name}…`));
  return h('div', { class: 'panel turn' }, kids);
}

function playersPanel(g) {
  return h('div', { class: 'panel' }, h('h4', {}, 'Colours'),
    g.players.map((p, i) => {
      const owner = room.claims[String(i)];
      const ownerName = owner && room.people[owner] ? (owner === myId ? 'you' : room.people[owner].name) : null;
      const home = p.coins.filter(x => x === G.HOME).length;
      const out = p.coins.filter(x => x >= 0 && x < G.HOME).length;
      return h('div', { class: 'prow' + (i === g.turn.player ? ' active' : ''), style: `--c:${p.color}` },
        h('i', { class: 'dot' }),
        h('div', { class: 'pinfo' }, h('b', {}, p.name, p.finishedRank ? ` · #${p.finishedRank}` : ''),
          h('small', {}, `${out} out · ${home}/${p.coins.length} home` + (p.hasCut ? ' · cut ✂' : '') + (p.unlocked ? '' : ' · needs a 1'))),
        mode === 'local' ? null : (owner === myId
          ? h('button', { class: 'small ghost', onclick: () => send({ type: 'claim', player: i, release: true }) }, 'Release')
          : ownerName ? h('small', { class: 'owner' }, ownerName)
            : h('button', { class: 'small', onclick: () => send({ type: 'claim', player: i }) }, "I'm this")),
        ui.edit ? h('div', { class: 'editrow' },
          h('button', { class: 'small ghost', onclick: () => act({ type: 'setTurn', player: i }) }, 'Give turn'),
          h('button', { class: 'small ghost', onclick: () => act({ type: 'toggleFlag', player: i, flag: 'hasCut' }) }, p.hasCut ? 'Unset cut' : 'Set cut'),
          h('button', { class: 'small ghost', onclick: () => { const n = prompt('Name', p.name); if (n != null) act({ type: 'rename', player: i, name: n }); } }, 'Rename')) : null);
    }));
}

function toolsPanel(g) {
  return h('div', { class: 'panel tools' },
    h('button', { class: 'small', disabled: !room.canUndo, onclick: () => send({ type: 'undo' }) }, '↶ Undo'),
    h('button', { class: 'small' + (ui.edit ? ' on' : ''), onclick: () => { ui.edit = !ui.edit; ui.editSel = null; render(); } }, ui.edit ? 'Done fixing' : 'Fix board'),
    h('button', { class: 'small ghost', onclick: () => { if (confirm('Start a new game? The current board will be lost (Undo can bring it back).')) { ui.setup = { ...g.settings }; send({ type: 'newGame', settings: g.settings, names: g.players.map(p => p.name) }); } } }, 'Restart'),
    ui.edit ? h('p', { class: 'hint' }, ui.editSel ? 'Now tap a square (or that colour\'s yard) to put it there.' : 'Tap any coin, then where it should be. Rules are not checked.') : null);
}

function logPanel(g) {
  return h('div', { class: 'panel' }, h('h4', {}, 'What happened'), h('div', { class: 'log' }, g.log.map(l => h('div', {}, l))));
}

// ---------- boot ----------
const params = new URLSearchParams(location.search);
const code = params.get('room')?.toUpperCase();
if (code) {
  if (SS.getItem('thaayam-hosting') === code) {
    const saved = LS.getItem('thaayam-room-' + code);
    startHost(code, saved ? JSON.parse(saved) : { game: null, claims: {}, history: [] });
  } else if (myName) startGuest(code);
  else render(); // ask for a name first; the code is pre-filled
} else render();
