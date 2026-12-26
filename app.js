import * as G from './game.js';
import * as S from './sound.js';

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
let room = { code: null, game: null, claims: {}, people: {}, history: [] };   // what this screen shows
let host = { game: null, claims: {}, people: {}, history: [] };               // the authority (host / local only)
let mode = null;               // 'local' | 'host' | 'guest'
let net = { peer: null, conns: new Map(), hostConn: null, status: 'offline', lostAt: 0 };
let ui = { selRoll: null, edit: false, editSel: null, shells: null, rolling: false, toast: '', setup: G.defaultSettings(), names: ['', '', '', ''], members: [[], [], [], []], colors: [...G.COLORS] };

const saveHost = () => {
  if (mode === 'local') LS.setItem('thaayam-local', JSON.stringify({ game: host.game, history: host.history.slice(-30) }));
  if (mode === 'host') LS.setItem('thaayam-room-' + room.code, JSON.stringify({ game: host.game, claims: host.claims, history: host.history.slice(-30) }));
};

// ---------- authority: apply a request ----------
function handle(msg, from) {
  const g = host.game;
  try {
    if (msg.type === 'hello') { host.people[from] = { name: String(msg.name || 'Guest').slice(0, 20) }; }
    else if (msg.type === 'newGame') {
      if (g) host.history.push(g);
      host.game = G.newGame(msg.settings, msg.names, msg.colors, msg.members);
      host.claims = {};
    } else if (msg.type === 'claim') {
      const k = String(msg.player);
      if (msg.release) { if (host.claims[k] === from || !host.people[host.claims[k]]) delete host.claims[k]; }
      else if (!host.claims[k] || !host.people[host.claims[k]] || host.claims[k] === from) host.claims[k] = from;
      else throw new Error('Someone else has that colour');
    } else if (msg.type === 'undo') {
      if (!host.history.length) throw new Error('Nothing to undo');
      host.game = host.history.pop();
    } else if (msg.type === 'act') {
      if (!g) throw new Error('No game yet');
      const a = msg.action;
      if (['roll', 'move', 'endTurn'].includes(a.type) && !mayPlay(g, from)) throw new Error("It's not your colour's turn");
      const next = G.apply(g, a);
      host.history.push(g); if (host.history.length > 60) host.history.shift();
      host.game = next;
    }
  } catch (e) {
    return reply(from, e.message);
  }
  saveHost();
  broadcast();
}

function mayPlay(g, who) {
  if (g.settings.anyoneCanMove) return true;
  const owner = host.claims[G.claimKey(g, g.turn.player, g.turn.member)];
  return !owner || owner === who || !host.people[owner];
}

function snapshot() {
  return { type: 'sync', code: room.code, game: host.game, claims: host.claims, people: host.people, canUndo: host.history.length > 0 };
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
  const prev = room.game;
  const next = snap.game;
  const fresh = prev && next && next.seq > prev.seq && prev.players.length === next.players.length;
  // A shell throw: everyone watches the shells tumble before the result shows.
  if (fresh && next.lastEvent?.type === 'roll' && next.lastEvent.faces && !fx.reduced && !document.hidden) {
    fx.pending = snap;
    if (!fx.shaking) shake(() => { const s = fx.pending; fx.pending = null; apply(s, prev); });
    return;
  }
  if (fx.shaking) { fx.pending = snap; return; }
  apply(snap, prev);
}

function apply(snap, prev) {
  room.code = snap.code; room.game = snap.game; room.claims = snap.claims; room.people = snap.people; room.canUndo = snap.canUndo;
  if (mode === 'guest' && room.code) LS.setItem('thaayam-mirror-' + room.code, JSON.stringify({ game: room.game, claims: room.claims }));
  const g = room.game;
  if (g?.lastEvent?.type === 'roll') ui.rolling = false;
  if (g) S.preload(g.settings.dice || 'shells');
  if (g) g.players.forEach(p => { if (!G.isColor(p.color)) p.color = G.COLORS[p.seat]; });
  if (g && g.turn.stage === 'moving') {
    const moves = G.legalMoves(g);
    if (ui.selRoll == null || g.turn.rolls[ui.selRoll] === undefined || !moves.some(m => m.value === g.turn.rolls[ui.selRoll]))
      ui.selRoll = moves.length ? moves[0].roll : null;
  } else ui.selRoll = null;
  const anims = prev && g && g.seq > prev.seq ? planMoves(prev, g) : [];
  // Chime when a new turn starts for a colour this person has taken (works in background tabs too).
  if (prev && g && g.seq > prev.seq && mode !== 'local' && g.phase === 'playing' && room.claims[G.claimKey(g, g.turn.player, g.turn.member)] === myId) {
    const t = g.turn, pt = prev.turn;
    const started = t.stage === 'rolling' && !t.rolls.length && !(t.discarded || []).length;
    const changed = pt.player !== t.player || pt.stage !== 'rolling' || pt.rolls.length || (pt.discarded || []).length;
    if (started && changed) setTimeout(S.chime, anims.length ? 700 : 0);
  }
  // A coin crossing into the 5x5 square lights up its side's entry triangles as it passes the corner.
  const ev = g?.lastEvent;
  if (prev && g && g.seq > prev.seq && ev?.type === 'move' && ev.kind === 'move' && !document.hidden) {
    const from = prev.players[ev.player]?.coins[ev.coin], to = g.players[ev.player].coins[ev.coin];
    if (from >= 0 && from < G.OUTER_LEN && to >= G.OUTER_LEN) {
      const start = performance.now() + (G.OUTER_LEN - from) * STEP_MS;
      fx.boost = { player: ev.player, start, end: start + 1300 };
      setTimeout(() => { S.zap(); render(); }, start - performance.now());
      setTimeout(render, fx.boost.end - performance.now() + 30);
    }
  }
  render();
  if (anims.length) runMoves(anims, g);
}

// ---------- effects: shells, sliding coins, cuts ----------
const fx = {
  hidden: new Map(),       // "s<sq>:<player>" / "y<player>" -> coins still in flight
  shaking: false, shakeFaces: null, pending: null, gen: 0,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
};
const fxLayer = document.body.appendChild(h('div', { class: 'fx' }));

function shake(done) {
  fx.shaking = true;
  const kind = room.game?.settings.dice || 'shells';
  S.rattle(9 * 75, kind);
  let n = 0;
  const tick = () => {
    fx.shakeFaces = G.throwDice(room.game?.settings.dice).faces;
    render();
    if (++n < 9) setTimeout(tick, 75);
    else { fx.shaking = false; fx.shakeFaces = null; S.land(kind); done(); }
  };
  tick();
}

const STEP_MS = 150;
function planMoves(prev, next) {
  if (fx.reduced || document.hidden) return []; // background tabs freeze animations
  const ev = next.lastEvent;
  const out = [];
  next.players.forEach((p, pi) => {
    const a0 = prev.players[pi]?.coins, a1 = p.coins;
    if (!a0 || a0.length !== a1.length) return;
    a1.forEach((b, ci) => {
      const a = a0[ci];
      if (a === b) return;
      let pts;
      if (a >= 0 && b > a && ev?.type === 'move' && ev.player === pi) {
        pts = []; for (let k = a; k <= b; k++) pts.push({ sq: G.squareOf(p.seat, k) });
      } else pts = [a >= 0 ? { sq: G.squareOf(p.seat, a) } : { yard: pi }, b >= 0 ? { sq: G.squareOf(p.seat, b) } : { yard: pi }];
      out.push({ pi, color: p.color, pts, to: b >= 0 ? `s${G.squareOf(p.seat, b)}:${pi}` : 'y' + pi, victim: b === G.YARD && ev?.cut > 0 && ev.victims.includes(pi) });
    });
  });
  return out.length > 14 ? [] : out;
}

function centerOf(pt) {
  const el = pt.sq != null ? document.querySelector(`.sq[data-sq="${pt.sq}"]`) : document.querySelector(`.yard[data-yard="${pt.yard}"] .ycoins`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function runMoves(anims, g) {
  const gen = ++fx.gen;
  fxLayer.querySelectorAll('.ghost').forEach(el => el.remove()); // drop any older flights
  fx.hidden.clear();
  const cell = document.querySelector('.sq')?.getBoundingClientRect();
  if (!cell) return;
  const size = cell.width * .74;
  const movers = anims.filter(a => !a.victim);
  const cutting = g.lastEvent?.type === 'move' && g.lastEvent.cut > 0;
  const moverMs = Math.max(0, ...movers.map(a => (a.pts.length - 1) * STEP_MS));
  let end = 0;
  for (const a of anims) fx.hidden.set(a.to, (fx.hidden.get(a.to) || 0) + 1);
  render();
  for (const a of anims) {
    const pts = a.pts.map(centerOf);
    if (pts.some(p => !p)) continue;
    const ghost = h('div', { class: 'coin ghost', style: `--c:${a.color};width:${size}px;height:${size}px` }, piece());
    fxLayer.append(ghost);
    const at = (p, s = 1) => `translate(${p.x - size / 2}px, ${p.y - size / 2}px) scale(${s})`;
    let frames, duration, delay = 0;
    if (a.victim) {
      // Stands on its square until the cutter lands, gets slashed in two, then a fresh
      // coin streaks back to its yard.
      const [p0, p1] = pts;
      ghost.style.transform = at(p0);
      setTimeout(() => ghost.remove(), moverMs);
      const back = h('div', { class: 'coin ghost', style: `--c:${a.color};width:${size}px;height:${size}px` }, piece());
      fxLayer.append(back);
      const mid = { x: (p0.x + p1.x) / 2, y: Math.min(p0.y, p1.y) - 80 };
      frames = [{ transform: at(p0, .3), opacity: 0 }, { transform: at(p0, .8), opacity: .9, offset: .12 },
        { transform: at(mid, 1.2) + ' rotate(200deg)', opacity: 1, offset: .5 }, { transform: at(p1, .8) + ' rotate(360deg)', opacity: 1 }];
      duration = 600; delay = moverMs + CUT_MS;
      end = Math.max(end, delay + duration);
      back.animate(frames, { duration, delay, easing: 'ease-in-out', fill: 'both' }).onfinish = () => {
        back.remove();
        if (gen !== fx.gen) return;
        fx.hidden.set(a.to, Math.max(0, (fx.hidden.get(a.to) || 1) - 1));
        render();
      };
      continue;
    } else if (pts.length > 2) {              // walk square by square with a little hop
      frames = [];
      pts.forEach((p, i) => {
        if (i) { const q = pts[i - 1]; frames.push({ transform: at({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, 1.18) }); }
        frames.push({ transform: at(p) });
      });
      duration = (pts.length - 1) * STEP_MS;
      if (cutting) {                          // lunge onto the victim
        const last = pts[pts.length - 1];
        frames.push({ transform: at(last, 1.4) + ' rotate(-25deg)' }, { transform: at(last) });
        duration += 240;
      }
      for (let i = 1; i < pts.length; i++) S.tap(i * STEP_MS, i === pts.length - 1);
    } else {                                  // straight glide (bring out, edits, undo)
      frames = [{ transform: at(pts[0]) }, { transform: at(pts[1], 1.15), offset: .5 }, { transform: at(pts[1]) }];
      duration = 380;
      S.tap(330, true);
    }
    end = Math.max(end, delay + duration);
    const anim = ghost.animate(frames, { duration, delay, easing: 'ease-in-out', fill: 'both' });
    anim.onfinish = () => {
      ghost.remove();
      if (gen !== fx.gen) return;
      fx.hidden.set(a.to, Math.max(0, (fx.hidden.get(a.to) || 1) - 1));
      render();
    };
  }
  const ev = g.lastEvent;
  if (ev?.type === 'move' && ev.cut > 0) {
    const victims = anims.filter(a => a.victim);
    const spot = victims.length ? centerOf(victims[0].pts[0]) : null;
    setTimeout(() => { if (spot) slashFx(spot, size, victims.map(v => v.color)); }, moverMs + 60);
    setTimeout(() => cutMoment(g, ev), moverMs + CUT_MS - 120);
  }
  if (ev?.type === 'move' && g.players[ev.player].coins[ev.coin] === G.HOME) {
    setTimeout(S.home, moverMs + 60);
    setTimeout(() => homeMoment(g, ev), moverMs + 120);
  }
  setTimeout(() => { if (gen === fx.gen) { fx.hidden.clear(); fxLayer.querySelectorAll('.ghost').forEach(el => el.remove()); render(); } }, end + 60);
}

const CUT_MS = 650; // time for the slash before the cut coin goes home

// The cut, wizard-duel style: a blade flashes across, the coin splits in two and
// splatters red across the floor; the stain fades after a moment.
function slashFx(p, size, colors) {
  S.slash();
  const span = size * 2.6;
  const blade = svgEl('svg', { viewBox: '0 0 100 100', class: 'slash', style: `left:${p.x - span / 2}px;top:${p.y - span / 2}px;width:${span}px;height:${span}px` });
  blade.innerHTML = '<path d="M88 10 Q 55 42 12 90" pathLength="100" />';
  fxLayer.append(blade);
  const path = blade.firstChild;
  path.animate([{ strokeDashoffset: 100, opacity: 1 }, { strokeDashoffset: 0, opacity: 1, offset: .45 }, { strokeDashoffset: 0, opacity: 0 }], { duration: 380, easing: 'ease-out', fill: 'both' })
    .onfinish = () => blade.remove();

  // the two halves fall apart along the cut
  colors.forEach((c, k) => {
    [['polygon(0 0, 100% 0, 0 100%)', -1], ['polygon(100% 0, 100% 100%, 0 100%)', 1]].forEach(([clip, dir]) => {
      const half = h('div', { class: 'coin ghost half', style: `--c:${c};width:${size}px;height:${size}px;clip-path:${clip}` }, piece());
      fxLayer.append(half);
      const at = (dx, dy, r = 0) => `translate(${p.x - size / 2 + dx + k * 6}px, ${p.y - size / 2 + dy}px) rotate(${r}deg)`;
      half.animate([{ transform: at(0, 0), opacity: 1 }, { transform: at(dir * size * .35, -dir * size * .25, dir * 25), opacity: 1, offset: .35 },
        { transform: at(dir * size * .6, size * .7, dir * 70), opacity: 0 }], { duration: 650, delay: 90, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'both' })
        .onfinish = () => half.remove();
    });
  });

  // blood: a splat on the floor and droplets thrown out with a bit of gravity
  const stain = svgEl('svg', { viewBox: '-50 -50 100 100', class: 'stain', style: `left:${p.x - size}px;top:${p.y - size}px;width:${size * 2}px;height:${size * 2}px` });
  let blobs = '<circle r="17"/>';
  for (let i = 0; i < 9; i++) {
    const a = Math.random() * Math.PI * 2, d = 12 + Math.random() * 22, r = 4 + Math.random() * 8;
    blobs += `<circle cx="${Math.cos(a) * d}" cy="${Math.sin(a) * d}" r="${r}"/>`;
    blobs += `<path d="M0 0L${Math.cos(a) * (d + r * 1.2)} ${Math.sin(a) * (d + r * 1.2)}" stroke-width="${r * .8}"/>`;
  }
  stain.innerHTML = `<g fill="url(#blood)" stroke="#e01b12" stroke-linecap="round">${blobs}</g><ellipse cx="-6" cy="-7" rx="7" ry="4" fill="#fff" opacity=".35"/>`;
  fxLayer.append(stain);
  stain.animate([{ transform: 'scale(.2) rotate(0deg)', opacity: 0 }, { transform: 'scale(1.1) rotate(8deg)', opacity: .95, offset: .12 },
    { transform: 'scale(1) rotate(8deg)', opacity: .9, offset: .7 }, { transform: 'scale(1) rotate(8deg)', opacity: 0 }], { duration: 3200, delay: 120, easing: 'ease-out', fill: 'both' })
    .onfinish = () => stain.remove();
  for (let i = 0; i < 24; i++) {
    const r = 2 + Math.random() * 5;
    const drop = h('div', { class: 'drop', style: `width:${r * 2}px;height:${r * 2}px;left:${p.x - r}px;top:${p.y - r}px` });
    fxLayer.append(drop);
    const ang = -Math.PI * (0.05 + Math.random() * 0.9) + (Math.random() < .25 ? Math.PI : 0);
    const v = size * (.6 + Math.random() * 1.6);
    const dx = Math.cos(ang) * v, dy = Math.sin(ang) * v;
    drop.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${dx * .6}px, ${dy * .6 - 10}px) scale(1.1)`, offset: .35 },
      { transform: `translate(${dx}px, ${dy * .4 + size * .9}px) scale(.8, .5)`, offset: .6 },
      { transform: `translate(${dx}px, ${dy * .4 + size * .9}px) scale(.8, .5)`, opacity: .85, offset: .85 },
      { transform: `translate(${dx}px, ${dy * .4 + size * .9}px) scale(.8, .5)`, opacity: 0 }], { duration: 2400, delay: 100 + Math.random() * 60, easing: 'ease-out', fill: 'both' })
      .onfinish = () => drop.remove();
  }
}

function cutMoment(g, ev) {
  S.cut();
  const wrap = document.querySelector('.frame');
  wrap?.animate([{ transform: 'none' }, { transform: 'translate(-7px, 2px) rotate(-.6deg)' }, { transform: 'translate(6px, -3px) rotate(.5deg)' },
    { transform: 'translate(-4px, 1px)' }, { transform: 'translate(2px, 0)' }, { transform: 'none' }], { duration: 420, easing: 'ease-out' });
  // Only the first cut of a turn earns the குத்தாட்டம்; later cuts still get the dance, as a plain வெட்டு! (cut).
  const who = g.players[ev.player];
  const names = ev.victims.map(i => g.players[i].name).join(' & ');
  const cut = `${ev.by || who.name} cut ${names}${ev.cut > 1 ? ` ×${ev.cut}` : ''}`;
  showBanner(who.color, ev.bonus ? 'குத்தாட்டம்!' : 'வெட்டு!', ev.bonus ? `${cut} — one more turn` : cut, false);
}

// A coin reached the centre: பழம் (pazham)! The raja and rani put on crowns and dance.
function homeMoment(g, ev) {
  const who = g.players[ev.player];
  const home = who.coins.filter(p => p === G.HOME).length;
  const sub = who.finishedRank ? `${who.name} is home — finished #${who.finishedRank}!` : `${ev.by || who.name} got a coin home · ${home}/${who.coins.length}`;
  showBanner(who.color, 'பழம்!', sub, true);
}

function showBanner(color, title, sub, crowned) {
  fxLayer.querySelectorAll('.cut-banner').forEach(el => el.remove());
  const banner = h('div', { class: 'cut-banner' + (crowned ? ' pazham' : ''), style: `--c:${color}` },
    h('div', { class: 'cb-title', lang: 'ta' }, title),
    h('div', { class: 'cb-sub' }, sub));
  banner.insertAdjacentHTML('beforeend', dollSvg('rani', 'l', crowned) + dollSvg('raja', 'r', crowned));
  fxLayer.append(banner);
  banner.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(.6) rotate(-4deg)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1.06) rotate(-2deg)', offset: .18 },
    { opacity: 1, transform: 'translate(-50%, -50%) scale(1) rotate(-2deg)', offset: .8 }, { opacity: 0, transform: 'translate(-50%, -50%) scale(1.04) rotate(-2deg)' }], { duration: 2200, easing: 'ease-out', fill: 'both' })
    .onfinish = () => banner.remove();
}

// Thanjavur thalaiyatti bommai — a raja and rani that bob and wobble their heads. On the cut
// banner they wave little swords; on the பழம் banner they wear crowns and twirl with both hands up.
function dollSvg(kind, side, crowned = false) {
  const rani = kind === 'rani';
  const skirt = rani ? '#c2185b' : '#0e7c6b', blouse = rani ? '#f2c84b' : '#f7eedc', gold = '#f2c84b', skin = '#e0a878', ink = '#241510';
  const crown = `<path d="M33 27 L34 11 L42 19 L50 6 L58 19 L66 11 L67 27Z" fill="${gold}" stroke="#a8781a" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<rect x="32" y="24" width="36" height="6" rx="2" fill="${gold}" stroke="#a8781a" stroke-width="1.2"/>` +
    `<circle cx="50" cy="15" r="2.6" fill="#d9302c"/><circle cx="41" cy="27" r="1.8" fill="#2e9a5a"/><circle cx="50" cy="27" r="1.8" fill="#2f6fe0"/><circle cx="59" cy="27" r="1.8" fill="#2e9a5a"/>` +
    `<circle cx="34" cy="11" r="1.8" fill="#fff6d0"/><circle cx="50" cy="6" r="1.8" fill="#fff6d0"/><circle cx="66" cy="11" r="1.8" fill="#fff6d0"/>`;
  const hair = crowned
    ? `<path d="M30 44 Q28 26 50 26 Q72 26 70 44 Q66 33 50 32 Q34 33 30 44Z" fill="${ink}"/>` + (rani ? `<circle cx="50" cy="37" r="1.8" fill="#d9302c"/>` : '') + crown
    : rani
    ? `<path d="M30 44 Q28 20 50 20 Q72 20 70 44 Q66 30 50 29 Q34 30 30 44Z" fill="${ink}"/><circle cx="50" cy="18" r="8" fill="${ink}"/>` +
      [[42, 16], [44, 11], [50, 9], [56, 11], [58, 16]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.4" fill="#fff"/>`).join('') +
      `<circle cx="50" cy="36" r="1.8" fill="#d9302c"/>`
    : `<path d="M28 38 Q28 14 50 14 Q72 14 72 38 Q50 32 28 38Z" fill="#e8742c"/><path d="M29 36 Q50 30 71 36" stroke="${gold}" stroke-width="3" fill="none"/>` +
      `<path d="M58 18 Q66 2 74 6 Q66 10 62 20Z" fill="#2e9a5a"/><circle cx="58" cy="20" r="3" fill="#d9302c"/>`;
  const mouth = rani
    ? `<path d="M45 54 Q50 61 55 54Z" fill="#8a2a22"/>`
    : `<path d="M50 53 Q44 49 39 53 Q37 50 35 52 Q38 57 44 56 Q48 56 50 54 Q52 56 56 56 Q62 57 65 52 Q63 50 61 53 Q56 49 50 53Z" fill="${ink}"/><path d="M47 58 Q50 60 53 58" stroke="#8a2a22" stroke-width="1.6" fill="none"/>`;
  return `<svg class="cb-doll ${side}${crowned ? ' crowned' : ''}" viewBox="0 0 100 160" aria-hidden="true"><g class="dl-hop"><g class="dl-body">
    <path d="M14 154 Q18 96 50 92 Q82 96 86 154 Q50 162 14 154Z" fill="${skirt}"/>
    <path d="M32 100 L26 155 M50 96 V158 M68 100 L74 155" stroke="#0003" stroke-width="2"/>
    <path d="M22 132 Q50 139 78 132" stroke="#f7eedc" stroke-width="3" fill="none"/>
    <path d="M14 154 Q50 162 86 154" stroke="${gold}" stroke-width="5" fill="none" stroke-linecap="round"/>
    <rect x="40" y="70" width="20" height="26" rx="8" fill="${blouse}"/><rect x="38" y="90" width="24" height="5" rx="2" fill="${gold}"/>
    ${crowned
      ? `<g class="dl-arm2"><path d="M41 75 Q30 70 24 60" stroke="${skin}" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="24" cy="60" r="3.5" fill="${skin}"/><path d="M21 64 L27 64" stroke="${gold}" stroke-width="2"/></g>`
      : `<path d="M41 76 Q30 84 38 92" stroke="${skin}" stroke-width="5" fill="none" stroke-linecap="round"/>`}
    <rect x="46" y="60" width="8" height="12" fill="${skin}"/>
    <g class="dl-head"><circle cx="50" cy="44" r="20" fill="${skin}"/>${hair}
      <ellipse cx="43" cy="46" rx="3.2" ry="4" fill="${ink}"/><ellipse cx="57" cy="46" rx="3.2" ry="4" fill="${ink}"/>
      <circle cx="44" cy="44.6" r="1.1" fill="#fff"/><circle cx="58" cy="44.6" r="1.1" fill="#fff"/>
      <ellipse cx="37" cy="53" rx="4" ry="2.4" fill="#ff8a9a" opacity=".7"/><ellipse cx="63" cy="53" rx="4" ry="2.4" fill="#ff8a9a" opacity=".7"/>
      ${mouth}<circle cx="30" cy="50" r="2.5" fill="${gold}"/><circle cx="30" cy="55" r="1.6" fill="${gold}"/><circle cx="70" cy="50" r="2.5" fill="${gold}"/><circle cx="70" cy="55" r="1.6" fill="${gold}"/></g>
    <g class="dl-arm"><path d="M59 75 Q70 70 76 60" stroke="${skin}" stroke-width="5" fill="none" stroke-linecap="round"/>
      ${crowned ? `<circle cx="76" cy="60" r="3.5" fill="${skin}"/><path d="M73 64 L79 64" stroke="${gold}" stroke-width="2"/></g>` : `
      <path d="M76 58 Q86 34 74 12 Q81 34 72 57Z" fill="#f4f8fb" stroke="#4a5560" stroke-width="1.6"/>
      <path d="M69 57 L83 62" stroke="${gold}" stroke-width="3" stroke-linecap="round"/><path d="M76 60 L78 67" stroke="${gold}" stroke-width="3.5" stroke-linecap="round"/>
      <circle cx="78.5" cy="68" r="2.5" fill="${gold}"/><circle cx="76" cy="60" r="3.5" fill="${skin}"/></g>`}
    <path d="M43 66 Q50 72 57 66" stroke="${gold}" stroke-width="2.5" fill="none"/>
  </g></g></svg>`;
}

// ---------- networking (PeerJS / WebRTC, no server of our own) ----------
const PEER_OPTS = { debug: 1 };

function startHost(code, restore) {
  mode = 'host';
  room.code = code;
  if (restore) Object.assign(host, restore);
  host.people[myId] = { name: myName || 'Host' };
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
      host.people[id] = { name: String(conn.metadata?.name || 'Guest').slice(0, 20) };
      broadcast();
    });
    conn.on('data', msg => handle(msg, conn.metadata?.id || conn.peer));
    conn.on('close', () => {
      const id = conn.metadata?.id || conn.peer;
      if (net.conns.get(id) === conn) { net.conns.delete(id); delete host.people[id]; broadcast(); }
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
  host.people = {};
  startHost(room.code, keep);
}

function leaveRoom() {
  if (mode === 'host') SS.removeItem('thaayam-hosting');
  net.peer?.destroy();
  location.href = location.pathname;
}

// ---------- UI actions ----------
// Browser pop-ups (confirm/prompt) can be blocked inside some apps, so risky buttons ask
// for a second tap instead: the first tap arms it for a few seconds.
let armTimer;
function sureButton(key, label, armedLabel, fn, attrs = {}) {
  const armed = ui.armed === key;
  return h('button', { ...attrs, class: (attrs.class || '') + (armed ? ' armed' : ''), onclick: () => {
    clearTimeout(armTimer);
    if (armed) { ui.armed = null; fn(); render(); return; }
    ui.armed = key; render();
    armTimer = setTimeout(() => { ui.armed = null; render(); }, 3500);
  } }, armed ? armedLabel : label);
}
let toastTimer;
function flash(msg) { ui.toast = msg; render(); clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.toast = ''; render(); }, 3200); }

function iControlTurn() {
  const g = room.game; if (!g) return false;
  if (g.settings.anyoneCanMove) return true;
  const owner = room.claims[G.claimKey(g, g.turn.player, g.turn.member)];
  return !owner || owner === myId || !room.people[owner];
}

function rollShells() {
  if (ui.rolling || fx.shaking) return;
  ui.rolling = true; setTimeout(() => { ui.rolling = false; }, 2500);
  const r = G.throwDice(room.game.settings.dice);
  act({ type: 'roll', value: r.value, faces: r.faces });
}

// A roll typed in from a real throw gets matching faces (v shells up, or two dice adding to v),
// so every screen shakes, plays the sounds and shows the result just like a thrown one.
function facesFor(kind, v) {
  if (kind === 'kattai') {
    const pairs = [];
    for (let a = 0; a <= 3; a++) for (let b = 0; b <= 3; b++) if ((a + b || 12) === v) pairs.push([a, b]);
    return pairs[Math.floor(Math.random() * pairs.length)];
  }
  const up = v === 12 ? 0 : v, f = Array.from({ length: 6 }, (_, i) => i < up);
  for (let i = f.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [f[i], f[j]] = [f[j], f[i]]; }
  return f;
}
function enterRoll(v) {
  if (ui.rolling || fx.shaking) return;
  ui.rolling = true; setTimeout(() => { ui.rolling = false; }, 2500);
  act({ type: 'roll', value: v, faces: facesFor(room.game.settings.dice, v) });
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
  catch { flash('Copy this link: ' + text); }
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
      h('h1', { lang: 'ta' }, 'தாயம்'),
      h('p', { class: 'sub' }, 'A shared 7×7 board for playing across countries. Everyone sees the same coins, live.'),
      h('label', {}, 'Your name', nameInput),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => startHost(newCode(), { game: null, claims: {}, history: [] }) }, 'Create a room')),
      h('div', { class: 'or' }, 'or join one'),
      h('div', { class: 'row' }, codeInput,
        h('button', { onclick: () => { const c = codeInput.value.trim().toUpperCase(); if (c.length === 5) startGuest(c); else flash('Room codes are 5 letters'); } }, 'Join')),
      h('button', { class: 'link', onclick: () => {
        mode = 'local'; room.code = null;
        const saved = LS.getItem('thaayam-local'); if (saved) Object.assign(host, JSON.parse(saved));
        broadcast();
      } }, 'Play on this device only'),
      h('button', { class: 'link', onclick: openRules }, 'How to play'),
    ));
}

// ---------- rules sheet (kept outside #app so live re-renders don't reset its scroll) ----------
let rulesEl = null;
function pathMap() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 70 70');
  svg.setAttribute('class', 'rules-map');
  const pt = pos => { const [r, c] = G.PATHS[0][pos]; return `${c * 10 + 5},${r * 10 + 5}`; };
  let inner = '<rect width="70" height="70" rx="2" fill="#8f3a20"/><g stroke="#f7eedc" stroke-width=".6" fill="none" opacity=".75">';
  for (let i = 1; i < 7; i++) inner += `<path d="M${i * 10} 0V70M0 ${i * 10}H70"/>`;
  for (const sq of G.SAFE) { const c = sq % 7, r = Math.floor(sq / 7); inner += `<path d="M${c * 10 + 2} ${r * 10 + 2}l6 6M${c * 10 + 8} ${r * 10 + 2}l-6 6"/>`; }
  inner += '</g>';
  const seg = (a, b, col) => `<polyline points="${Array.from({ length: b - a + 1 }, (_, i) => pt(a + i)).join(' ')}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  inner += seg(0, G.OUTER_LEN, '#ffd21a') + seg(G.OUTER_LEN, 40, '#7fd3ff') + seg(40, G.HOME, '#ff8fb0');
  const [r0, c0] = G.PATHS[0][0];
  inner += `<circle cx="${c0 * 10 + 5}" cy="${r0 * 10 + 5}" r="3" fill="#d8322f" stroke="#fff" stroke-width="1"/>`;
  inner += `<circle cx="35" cy="35" r="2.6" fill="#fff"/>`;
  svg.innerHTML = inner;
  return svg;
}
function rulesSheet() {
  const sec = (title, ...kids) => h('section', {}, h('h3', {}, title), ...kids);
  const ul = (...items) => h('ul', {}, items.map(x => h('li', {}, x)));
  const b = t => h('b', {}, t);
  const ta = t => h('span', { lang: 'ta' }, t);
  const close = () => { rulesEl.hidden = true; document.body.classList.remove('noscroll'); };
  const card = h('div', { class: 'rules-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'How to play' },
    h('header', {}, h('h2', {}, 'How to play ', ta('தாயம்')), h('button', { class: 'small ghost', 'aria-label': 'Close rules', onclick: close }, '✕')),
    h('div', { class: 'rules-body' },
      sec('The goal',
        h('p', {}, 'Get every one of your coins to the centre of the board. The first side home wins; the rest play on for the other places.')),
      sec('The path',
        h('div', { class: 'rules-path' }, pathMap(),
          ul(['Start on the middle square of your own edge (the red dot is Red\'s start).'],
            [b('Yellow:'), ' go anticlockwise once round the outer ring.'],
            [b('Blue:'), ' step into the 5×5 square at its corner and go round it clockwise.'],
            [b('Pink:'), ' step into the 3×3 square, go round clockwise, then into the centre.'])),
        h('p', {}, b('✕ squares are safe:'), ' the four start squares, the four corners of the 5×5 square, and the centre. Nobody can be cut there.')),
      sec('Rolling',
        ul([b('Cowrie shells:'), ' throw six; count the ones that land face up. None up counts as ', b('12'), '.'],
          [b('Two 0–3 dice:'), ' add the two; 0 + 0 counts as ', b('12'), '.'],
          [b('1, 5, 6, 12'), ' — roll again. ', b('2, 3, 4'), ' — stop rolling.'],
          ['When you stop, use each roll on one coin, in any order. Different rolls can go to different coins.'])),
      sec('Bringing coins out',
        ul(['Nothing moves until you roll a ', b('1'), '. That 1 brings out your first coin.'],
          ['Rolls before your first 1 are thrown away (a 5, 6 or 12 still lets you roll again).'],
          ['After that, while coins are waiting, every ', b('1'), ' and ', b('5'), ' must bring one out.'])),
      sec('Playing in teams',
        ul(['Two to four people can share one colour and its coins. Add them with ', b('+ Teammate'), ' when setting up.'],
          ['Teammates take their side\'s turns one after another; a ', ta('குத்தாட்டம்'), ' is played by whoever made the cut.'],
          ['Each person needs their own ', b('1'), ' (', ta('தாயம்'), '). Until then their rolls are thrown away, even if a teammate is already in and moving.'])),
      sec(['Cutting and ', ta('குத்தாட்டம்')],
        ul(['Land on an opponent\'s coin on a non-safe square and it goes back to their yard — every coin of theirs on that square.'],
          ['A cut earns one extra turn: ', ta('குத்தாட்டம்'), ' (kuththaattam). Only one per turn, however many you cut, and a cut during the extra turn earns nothing more.'],
          ['If the ', ta('குத்தாட்டம்'), ' rolls can\'t all be used, the ', b('whole turn is undone'), ': the cut coins come back, your coins go back to where they were, and play passes on.'])),
      sec('Going inside',
        ul(['Your coins can\'t enter the 5×5 square until your side has cut someone. Until then they wait at the squares before the entry corner.'],
          ['If there\'s nobody left for you to cut (no opponent coins in a yard or on the outer ring), you may go in without a cut.'])),
      sec('Every roll must be used',
        ul(['Coins must land ', b('exactly'), ' on the centre.'],
          ['If your rolls can\'t all be used, the whole turn is skipped and nothing moves. The game only offers moves that leave every roll usable.'],
          ['A 1, 5, 6 or 12 always brings another roll, so you can\'t finish on one: a coin 6 away can\'t go home on a 6.'],
          [b('The one exception:'), ' if your last coin is one step from the centre and your only roll is a ', b('1'), ', that 1 takes it home and you finish.'],
          ['Rolling stops the moment the rolls can no longer fit — overshooting the centre, or a side that hasn\'t cut going past the entry. With coins still waiting in the yard, it carries on only if a later 1 or 5 bringing one out could take the rolls.'])),
      sec('Playing here',
        ul(['Tap ', b('I\'m this'), ' next to a colour to play it. Only you can roll for it (unless "anyone can move" was turned on).'],
          ['Tap ', b('Roll'), ', or enter a real throw with the number buttons. Pick a roll, then tap a glowing coin.'],
          [b('Fix board'), ' lets anyone move coins by hand or give the turn to someone; ', b('Undo'), ' takes back the last action.'])),
    ));
  rulesEl = h('div', { class: 'rules', hidden: true, onclick: e => { if (e.target === rulesEl) close(); } }, card);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !rulesEl.hidden) close(); });
  document.body.append(rulesEl);
}
function openRules() {
  if (!rulesEl) rulesSheet();
  rulesEl.hidden = false;
  document.body.classList.add('noscroll');
  rulesEl.querySelector('.rules-body').scrollTop = 0;
  rulesEl.querySelector('header button').focus();
}

function boardMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 70 70');
  let inner = '<rect width="70" height="70" fill="#8f3a20"/><g stroke="#f7eedc" stroke-width="1" fill="none" opacity=".9">';
  for (let i = 1; i < 7; i++) inner += `<path d="M${i * 10} 1V69M1 ${i * 10}H69"/>`;
  inner += '<rect x="1" y="1" width="68" height="68" stroke-width="1.6"/>';
  for (const sq of G.SAFE) { const c = sq % 7, r = Math.floor(sq / 7); inner += `<path d="M${c * 10 + 2} ${r * 10 + 2}l6 6M${c * 10 + 8} ${r * 10 + 2}l-6 6"/>`; }
  svg.innerHTML = inner + '</g>';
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
    h('div', { class: 'brand', lang: 'ta' }, 'தாயம்'),
    room.code ? h('div', { class: 'room' },
      h('span', { class: 'label' }, 'Room'), h('b', { class: 'codebig' }, room.code),
      h('button', { class: 'small', onclick: copyInvite }, 'Copy invite link')) : null,
    h('div', { class: 'status ' + (net.status === 'online' || mode === 'local' ? 'ok' : 'warn') }, statusText()),
    h('button', { class: 'small', onclick: openRules }, 'Rules'),
    h('button', { class: 'small sound', title: S.isMuted() ? 'Sound off' : 'Sound on', 'aria-label': S.isMuted() ? 'Turn sound on' : 'Turn sound off',
      onclick: () => { S.setMuted(!S.isMuted()); render(); if (!S.isMuted()) setTimeout(S.chime, 60); } }, S.isMuted() ? '🔇' : '🔊'),
    sureButton('leave', 'Leave', 'Tap again to leave', leaveRoom, { class: 'small ghost' }),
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
  s.numPlayers = Math.max(2, s.numPlayers);
  const seats = G.seatsFor(s.numPlayers);
  // A side that picked its own colour isn't called "Red" etc. by default.
  const names = seats.map((seat, i) => ui.names[i] || (ui.colors[seat] !== G.COLORS[seat] ? `Team ${i + 1}` : ''));
  return h('main', { class: 'setup' },
    h('div', { class: 'home-card wide' },
      h('h2', {}, 'New game'),
      mode !== 'local' ? h('p', { class: 'sub' }, 'Share the room code ', h('b', {}, room.code), ' or the invite link. Anyone in the room can set up and start.') : null,
      h('div', { class: 'grid2' }, num('Players / teams', 'numPlayers', 2, 4), num('Coins each', 'coins', G.MIN_COINS, G.MAX_COINS)),
      h('div', { class: 'names' }, seats.map((seat, i) => h('div', { class: 'side-setup' }, h('div', { class: 'nm' },
        h('input', { type: 'color', class: 'swatch', value: ui.colors[seat], title: 'Pick this team\'s colour',
          oninput: e => { ui.colors[seat] = e.target.value; }, onchange: () => render() }),
        h('input', { placeholder: (ui.colors[seat] !== G.COLORS[seat] ? `Team ${i + 1}` : G.COLOR_NAMES[seat] + ' team') + ' name', value: ui.names[i], maxlength: 20, oninput: e => { ui.names[i] = e.target.value; } }),
        ui.members[seat].length ? null : h('button', { class: 'small ghost', title: 'Several people share this colour', onclick: () => { ui.members[seat] = ['', '']; render(); } }, '+ Teammate')),
        ui.members[seat].length ? h('div', { class: 'mates' }, ui.members[seat].map((name, m) => h('div', { class: 'mate' },
          h('input', { placeholder: `Player ${m + 1}`, 'aria-label': `Player ${m + 1} name`, value: name, maxlength: 20, oninput: e => { ui.members[seat][m] = e.target.value; } }),
          h('button', { class: 'small ghost', 'aria-label': `Remove player ${m + 1}`, onclick: () => { ui.members[seat].splice(m, 1); if (ui.members[seat].length < 2) ui.members[seat] = []; render(); } }, '✕'))),
          ui.members[seat].length < G.MAX_MEMBERS ? h('button', { class: 'small ghost', onclick: () => { ui.members[seat].push(''); render(); } }, '+ Teammate') : null) : null))),
      seats.some(seat => ui.members[seat].length) ? h('p', { class: 'hint' }, 'Teammates share the same coins and take the side\'s turns one after another. Each person\'s rolls only count once they have rolled their own தாயம் (1).') : null,
      h('p', { class: 'hint' }, 'Coins can only go into the inner 5×5 square after their side has cut someone. ✕ squares are safe.'),
      h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Throw with'),
        h('div', { class: 'seg' }, Object.entries(G.DICE).map(([k, d]) => h('button', {
          class: s.dice === k ? 'on' : '', onclick: () => { s.dice = k; render(); },
        }, d.label)))),
      h('p', { class: 'hint' }, s.dice === 'kattai'
        ? 'Two long dice with sides 0, 1, 2, 3, added up; 0 + 0 counts as 12. A 3 is most likely; 6 and 12 each come 1 in 16.'
        : 'Six cowries, each 50/50; count the ones face up, none up = 12. A 3 is most likely; 6 and 12 each come 1 in 64.'),
      check('Anyone can move for any colour', 'anyoneCanMove', 'Off: once someone picks a colour, only they can roll for it.'),
      h('button', { class: 'primary', onclick: () => send({ type: 'newGame', settings: { ...s }, names, colors: seats.map(seat => ui.colors[seat]), members: seats.map(seat => ui.members[seat]) }) }, 'Start game')));
}

const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

// Chalk lines on a red-oxide floor, drawn once per render as an SVG under the squares.
function chalkBoard(g) {
  const svg = svgEl('svg', { viewBox: '0 0 700 700', class: 'chalk', 'aria-hidden': 'true' });
  svg.innerHTML = `
    <defs>
      <filter id="chalk" x="-5%" y="-5%" width="110%" height="110%">
        <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" seed="7" result="n"/>
        <feDisplacementMap in="SourceGraphic" in2="n" scale="3.2"/>
        <feComposite in2="n" operator="in" result="grain"/>
        <feMerge><feMergeNode in="grain"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
      <filter id="floor"><feTurbulence type="fractalNoise" baseFrequency="0.035 0.6" numOctaves="3" seed="3"/>
        <feColorMatrix values="0 0 0 0 0.25  0 0 0 0 0.08  0 0 0 0 0.03  0 0 0 0.35 0"/></filter>
    </defs>
    <rect width="700" height="700" filter="url(#floor)"/>`;
  const chalk = svgEl('g', { filter: 'url(#chalk)', stroke: 'var(--chalk)', fill: 'none', 'stroke-linecap': 'round' });
  for (let i = 1; i < 7; i++) {
    chalk.append(svgEl('line', { x1: i * 100, y1: 6, x2: i * 100, y2: 694, 'stroke-width': 3.2 }));
    chalk.append(svgEl('line', { x1: 6, y1: i * 100, x2: 694, y2: i * 100, 'stroke-width': 3.2 }));
  }
  chalk.append(svgEl('rect', { x: 5, y: 5, width: 690, height: 690, 'stroke-width': 5, rx: 3 }));
  // safe squares: a big chalk ✕ corner to corner
  for (const sq of G.SAFE) {
    if (sq === G.CENTER) continue;
    const x = (sq % 7) * 100, y = Math.floor(sq / 7) * 100, p = 14;
    chalk.append(svgEl('path', { d: `M${x + p} ${y + p}L${x + 100 - p} ${y + 100 - p}M${x + 100 - p} ${y + p}L${x + p} ${y + 100 - p}`, 'stroke-width': 3, opacity: .8 }));
  }
  // starting squares get a ring in that side's colour
  g.players.forEach(p => {
    const sq = G.START_SQUARES[p.seat], x = (sq % 7) * 100, y = Math.floor(sq / 7) * 100;
    chalk.append(svgEl('rect', { x: x + 7, y: y + 7, width: 86, height: 86, rx: 6, stroke: p.color, 'stroke-width': 4, opacity: .9 }));
  });
  // entry boosts: three triangles in the side's colour, like a boost pad, from its last outer square
  // to the centre of its 5x5 entry square. Hidden until a coin actually crosses in: then they light up
  // in turn as it passes the corner, and hide again. The delay follows the clock so re-renders don't
  // restart the flash.
  const now = performance.now(), b = fx.boost && now >= fx.boost.start && now < fx.boost.end ? fx.boost : null;
  (b ? [g.players[b.player]] : []).forEach(p => {
    const ctr = pos => { const [r, c] = G.PATHS[p.seat][pos]; return [c * 100 + 50, r * 100 + 50]; };
    const [ax, ay] = ctr(G.OUTER_LEN - 1), [bx, by] = ctr(G.OUTER_LEN);
    const len = Math.hypot(bx - ax, by - ay), dx = (bx - ax) / len, dy = (by - ay) / len, nx = -dy, ny = dx;
    const mx = (ax + bx) / 2, my = (ay + by) / 2;            // the shared corner of the two squares
    // small in the outer square, growing as they reach the centre of the entry square
    [[-28, .7], [12, .9], [52, 1.1]].forEach(([off, sz], k) => {
      const cx = mx + dx * off, cy = my + dy * off;
      const pt = (f, s) => `${(cx + dx * f * sz + nx * s * sz).toFixed(1)} ${(cy + dy * f * sz + ny * s * sz).toFixed(1)}`;
      chalk.append(svgEl('path', {
        d: `M${pt(12, 0)}L${pt(-10, 15)}L${pt(-4, 0)}L${pt(-10, -15)}Z`, class: 'boost',
        fill: p.color, stroke: 'var(--chalk)', 'stroke-width': 2, 'stroke-linejoin': 'round',
        style: `animation-delay:${b.start - now + k * 120}ms`,
      }));
    });
  });
  // centre: a small kolam lotus — eight petals round a ring of dots
  const k = svgEl('g', { transform: 'translate(350 350)', 'stroke-width': 2.4 });
  for (let i = 0; i < 8; i++) k.append(svgEl('path', { d: 'M0 -9 C 13 -20 10 -36 0 -42 C -10 -36 -13 -20 0 -9Z', transform: `rotate(${i * 45})` }));
  k.append(svgEl('circle', { r: 7 }));
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 + 22.5) * Math.PI / 180;
    k.append(svgEl('circle', { cx: Math.sin(a) * 34, cy: -Math.cos(a) * 34, r: 2.2, fill: 'var(--chalk)', stroke: 'none' }));
  }
  chalk.append(k);
  svg.append(chalk);
  return svg;
}

function boardView(g) {
  const turnP = g.players[g.turn.player];
  const moves = G.legalMoves(g);
  const myTurn = iControlTurn() && !ui.edit;
  const selVal = g.turn.rolls[ui.selRoll];
  const live = moves.filter(m => m.value === selVal);
  const movableKeys = new Set(live.map(m => m.kind === 'spawn' ? 'y' : turnP.coins[m.coin]));

  // group coins per square (minus any still travelling in an animation)
  const at = new Map();
  g.players.forEach((p, pi) => p.coins.forEach((pos, ci) => {
    if (pos < 0) return;
    const sq = G.squareOf(p.seat, pos);
    if (!at.has(sq)) at.set(sq, []);
    at.get(sq).push({ pi, ci, pos });
  }));

  const board = h('div', { class: 'board' + (ui.edit ? ' editing' : '') });
  board.append(chalkBoard(g));
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const sq = r * 7 + c;
    const cell = h('div', { class: 'sq', 'data-sq': sq, onclick: () => clickSquare(sq) });
    const byP = new Map();
    (at.get(sq) || []).forEach(o => { if (!byP.has(o.pi)) byP.set(o.pi, []); byP.get(o.pi).push(o); });
    for (const [pi, list] of byP) {
      const hide = fx.hidden.get(`s${sq}:${pi}`) || 0;
      list.splice(0, hide);
      if (!list.length) byP.delete(pi);
    }
    const stack = h('div', { class: 'stack n' + byP.size });
    for (const [pi, list] of byP) {
      const p = g.players[pi];
      const canGo = myTurn && pi === g.turn.player && list.some(o => movableKeys.has(o.pos));
      const sel = ui.edit && ui.editSel && ui.editSel.player === pi && list.some(o => o.ci === ui.editSel.coin);
      stack.append(h('button', {
        class: 'coin' + (canGo ? ' can' : '') + (sel ? ' sel' : '') + (sq === G.CENTER ? ' athome' : ''),
        style: `--c:${p.color}`,
        title: `${p.name} ×${list.length}`,
        onclick: e => { e.stopPropagation(); if (ui.edit && ui.editSel && !list.some(o => o.ci === ui.editSel.coin)) return clickSquare(sq); clickCoin(pi, list[0].ci); },
      }, pieces(list.length), list.length > 3 ? h('span', { class: 'count' }, list.length) : null));
    }
    cell.append(stack);
    board.append(cell);
  }

  // yards are woven mats outside each side
  const yard = side => {
    const pi = g.players.findIndex(p => p.seat === side);
    if (pi < 0) return h('div', { class: 'yard empty side' + side });
    const p = g.players[pi];
    const waiting = p.coins.map((pos, ci) => ({ pos, ci })).filter(o => o.pos === G.YARD);
    waiting.splice(0, fx.hidden.get('y' + pi) || 0);
    const home = p.coins.filter(x => x === G.HOME).length;
    const canSpawn = myTurn && pi === g.turn.player && movableKeys.has('y');
    return h('div', { class: 'yard side' + side + (pi === g.turn.player ? ' active' : ''), 'data-yard': pi, style: `--c:${p.color}`, onclick: () => clickYard(pi) },
      h('div', { class: 'yname' }, h('i', { class: 'dot' }), h('span', {}, p.name), p.hasCut ? h('em', { title: 'Has cut — may enter the inner square' }, '✂') : null),
      h('div', { class: 'ycoins' }, waiting.map(o => h('button', {
        class: 'coin' + (canSpawn ? ' can' : '') + (ui.edit && ui.editSel?.player === pi && ui.editSel.coin === o.ci ? ' sel' : ''),
        style: `--c:${p.color}`,
        onclick: e => { e.stopPropagation(); clickCoin(pi, o.ci); },
      }, piece())), waiting.length === 0 ? h('small', {}, 'all out') : null),
      home ? h('div', { class: 'yhome' }, `${home} home`) : null);
  };
  return h('div', { class: 'table' }, yard(2), h('div', { class: 'mid' }, yard(3), h('div', { class: 'frame' }, board), yard(1)), yard(0));
}

// ---------- shells ----------
// Six cowries. Face up (mouth showing) counts; all face down = 12.
function shellSvg(up) {
  const svg = svgEl('svg', { viewBox: '0 0 40 56', class: 'cowrie' + (up ? ' up' : '') });
  if (up) {
    svg.innerHTML = `
      <ellipse cx="20" cy="28" rx="17" ry="25" fill="url(#cw-belly)" stroke="#b49a72" stroke-width="1"/>
      <path d="M20 6 C 15 18, 25 38, 20 50" stroke="#5b3b1f" stroke-width="4.5" fill="none" stroke-linecap="round"/>
      <g stroke="#7a5532" stroke-width="1.6" stroke-linecap="round">
        ${[12, 17, 22, 27, 32, 37, 42].map(y => { const x = 20 + Math.sin((y - 6) / 44 * Math.PI) * 2.2 * (y < 28 ? -1 : 1); return `<path d="M${x - 6} ${y}L${x - 2.5} ${y}M${x + 2.5} ${y}L${x + 6} ${y}"/>`; }).join('')}
      </g>`;
  } else {
    svg.innerHTML = `
      <ellipse cx="20" cy="28" rx="17" ry="25" fill="url(#cw-back)" stroke="#a7865a" stroke-width="1"/>
      <g fill="#c49a66" opacity=".55"><circle cx="14" cy="20" r="2"/><circle cx="25" cy="16" r="1.6"/><circle cx="22" cy="30" r="2.2"/><circle cx="13" cy="36" r="1.5"/><circle cx="27" cy="40" r="1.8"/></g>
      <ellipse cx="14" cy="17" rx="5" ry="9" fill="#fff" opacity=".55" transform="rotate(-15 14 17)"/>`;
  }
  return svg;
}
function shellDefs() {
  const svg = svgEl('svg', { width: 0, height: 0, style: 'position:absolute' });
  svg.innerHTML = `<defs>
    <radialGradient id="cw-belly" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#fffaf0"/><stop offset=".7" stop-color="#eadbbd"/><stop offset="1" stop-color="#cdb48c"/></radialGradient>
    <radialGradient id="blood" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#ff4a3a"/><stop offset=".55" stop-color="#e01b12"/><stop offset="1" stop-color="#9e0c07"/></radialGradient>
    <linearGradient id="ks-shade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".18"/><stop offset=".22" stop-color="#fff" stop-opacity=".28"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></linearGradient>
    <linearGradient id="ks-brass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6e4614"/><stop offset=".3" stop-color="#e0b066"/><stop offset=".55" stop-color="#b07a32"/><stop offset="1" stop-color="#6a4512"/></linearGradient>
    <linearGradient id="kt-brass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3d27a"/><stop offset=".5" stop-color="#d2a447"/><stop offset="1" stop-color="#9c7228"/></linearGradient>
    <radialGradient id="cw-back" cx=".35" cy=".3" r=".85"><stop offset="0" stop-color="#fff6e4"/><stop offset=".55" stop-color="#e8cfa4"/><stop offset="1" stop-color="#b98f5e"/></radialGradient>
  </defs>${KALASAM}`;
  return svg;
}

// ---------- pieces: kalasam pots in each side's colour ----------
// One drawing, reused everywhere with <use>, painted fully in the side's colour (--c) with neutral shading on top.
const KALASAM = `
  <symbol id="kalasam" viewBox="0 0 40 40">
    <ellipse cx="20.5" cy="37.6" rx="12.5" ry="2.3" fill="#000" opacity=".45"/>
    <g style="stroke:color-mix(in srgb,var(--c) 30%,#000)" stroke-width=".9" stroke-linejoin="round">
      <path d="M8.5 37 L31.5 37 L29.2 33.2 L10.8 33.2 Z" style="fill:color-mix(in srgb,var(--c) 70%,#000)"/>
      <path d="M10.8 33.2 Q3.6 22.5 14.8 17.6 L25.2 17.6 Q36.4 22.5 29.2 33.2 Z" style="fill:var(--c)"/>
      <path d="M10.8 33.2 Q3.6 22.5 14.8 17.6 L25.2 17.6 Q36.4 22.5 29.2 33.2 Z" fill="url(#ks-shade)" stroke="none"/>
      <rect x="13.2" y="13.4" width="13.6" height="4.2" rx="1.2" style="fill:color-mix(in srgb,var(--c) 78%,#000)"/>
      <path d="M14.2 13.6 Q15.6 7.6 20 2.8 Q24.4 7.6 25.8 13.6 Z" style="fill:var(--c)"/>
      <path d="M14.2 13.6 Q15.6 7.6 20 2.8 Q24.4 7.6 25.8 13.6 Z" fill="url(#ks-shade)" stroke="none"/>
    </g>
    <path d="M8.3 25.6 Q20 29 31.7 25.6" fill="none" stroke="#fff3d0" stroke-width="1.3" opacity=".85"/>
    <path d="M8.9 28.4 Q20 31.8 31.1 28.4" fill="none" stroke="#fff3d0" stroke-width=".8" opacity=".6"/>
    <path d="M17 12.4 Q17.8 8.6 20 5.6" stroke="#fff" stroke-width="1.1" fill="none" opacity=".5" stroke-linecap="round"/>
    <circle cx="20" cy="2.9" r="1.9" fill="#f3d27a" stroke="#7a5418" stroke-width=".5"/>
    <ellipse cx="14.4" cy="23" rx="2.1" ry="4.4" fill="#fff" opacity=".5" transform="rotate(18 14.4 23)"/>
  </symbol>`;
function piece(dx = 0, dy = 0, scale = 1) {
  const svg = svgEl('svg', { viewBox: '0 0 40 40', class: 'piece' });
  if (dx || dy || scale !== 1) svg.style.transform = `translate(${dx}%, ${dy}%) scale(${scale})`;
  svg.append(svgEl('use', { href: '#kalasam' }));
  return svg;
}
// Several of one colour on a square stand together as a small cluster.
function pieces(n) {
  if (n <= 1) return piece();
  const spots = n === 2 ? [[-16, 4], [16, -2]] : [[-20, 6], [20, 2], [0, -10]];
  const wrap = h('span', { class: 'cluster' });
  spots.slice(0, Math.min(n, 3)).sort((a, b) => a[1] - b[1]).forEach(([x, y]) => wrap.append(piece(x, y, .82)));
  return wrap;
}

// deterministic jitter so every screen shows the same scatter for a throw
function scatter(seed, i) {
  const r = n => { const x = Math.sin(seed * 9301 + i * 49297 + n * 233) * 10000; return x - Math.floor(x); };
  return { rot: (r(1) - .5) * 70, dx: (r(2) - .5) * 8, dy: (r(3) - .5) * 10 };
}

// A long four-sided brass die (thaayakattai), seen from above, showing 0–3 pips.
function kattaiSvg(n) {
  const svg = svgEl('svg', { viewBox: '0 0 132 36', class: 'kattai' });
  const pips = [];
  const xs = { 0: [], 1: [66], 2: [48, 84], 3: [38, 66, 94] }[n];
  for (const x of xs) pips.push(`<circle cx="${x}" cy="18" r="5.2" fill="#3a230e"/><circle cx="${x}" cy="18" r="5.2" fill="none" stroke="#fff3" stroke-width="1" transform="translate(.6 .8)"/>`);
  svg.innerHTML = `
    <rect x="2" y="3" width="128" height="30" rx="5" fill="url(#kt-brass)" stroke="#7a5418" stroke-width="1.2"/>
    <rect x="2" y="3" width="128" height="9" rx="4" fill="#fff" opacity=".22"/>
    <g stroke="#8c6420" stroke-width="1.4" opacity=".8"><path d="M14 5V31M19 5V31M113 5V31M118 5V31"/></g>
    ${n === 0 ? '<path d="M56 18H76" stroke="#8c6420" stroke-width="1.4" opacity=".6"/>' : ''}
    ${pips.join('')}`;
  return svg;
}

function shellTray(g) {
  const kind = g.settings.dice === 'kattai' ? 'kattai' : 'shells';
  const shown = fx.shaking ? fx.shakeFaces : (g.turn.faces || null);
  const seed = g.seq || 0;
  const blank = kind === 'kattai' ? [0, 0] : Array(6).fill(false);
  return h('div', { class: `tray ${kind}` + (fx.shaking ? ' shaking' : '') + (shown ? '' : ' idle') },
    (shown || blank).map((f, i) => {
      const s = scatter(fx.shaking ? Math.random() * 1000 : seed, i);
      const rot = kind === 'kattai' ? s.rot * .15 + (i ? 3 : -3) : s.rot;
      const el = h('span', { class: 'shell', style: `transform: translate(${s.dx}px, ${s.dy}px) rotate(${rot}deg)` });
      el.append(kind === 'kattai' ? kattaiSvg(f) : shellSvg(f));
      return el;
    }));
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
  const owner = room.claims[G.claimKey(g, t.player, t.member)];
  const who = owner && room.people[owner] ? room.people[owner].name : null;
  const person = p.members?.[t.member];
  const kids = [
    h('div', { class: 'whose', style: `--c:${p.color}` },
      h('i', { class: 'dot' }), h('span', {}, h('b', {}, person ? person.name : p.name), t.isBonus ? ' · குத்தாட்டம் turn' : "'s turn"),
      person ? h('small', {}, p.name) : null,
      who ? h('small', {}, ` (${owner === myId ? 'you' : who})`) : null),
  ];
  if (t.stage === 'rolling') {
    const lost = t.discarded || [];
    kids.push(h('div', { class: 'rolls' },
      lost.map(v => h('span', { class: 'chip done dead', title: 'Thrown away — came before the first 1' }, v)),
      t.rolls.map(v => h('span', { class: 'chip done' }, v)),
      !t.rolls.length && !lost.length ? h('span', { class: 'hint' }, p.unlocked ? 'Roll. 1, 5, 6, 12 roll again.' : person ? `${person.name} needs their own 1 (தாயம்) first. Rolls before it are thrown away.` : 'Needs a 1 to start. Rolls before it are thrown away.') : null));
    const last = [...lost, ...t.rolls].length ? (t.rolls.length ? t.rolls[t.rolls.length - 1] : lost[lost.length - 1]) : null;
    if (last != null) kids.push(h('div', { class: 'hint' }, 'Rolled a ' + last + ' — roll again!' + (!p.unlocked && !t.rolls.includes(1) ? ' Still waiting for a 1.' : '')));
    kids.push(shellTray(g));
    kids.push(h('button', { class: 'primary big', disabled: !mine || ui.rolling || fx.shaking, onclick: rollShells }, g.settings.dice === 'kattai' ? 'Roll dice' : 'Roll shells'));
    kids.push(h('div', { class: 'manual' }, h('small', {}, 'Rolled for real? Enter it:'),
      h('div', { class: 'keypad' }, G.ROLL_VALUES.map(v => h('button', { class: 'chip' + (v === 12 ? ' tall' : ''), disabled: !mine, onclick: () => enterRoll(v) }, v)))));
  } else {
    const moves = G.legalMoves(g);
    if (g.turn.faces) kids.push(shellTray(g));
    kids.push(h('div', { class: 'hint' }, 'Pick a roll, then tap a glowing coin.'));
    kids.push(h('div', { class: 'rolls' }, t.rolls.map((v, i) => {
      const usable = moves.some(m => m.value === v);
      return h('button', { class: 'chip big' + (i === ui.selRoll ? ' on' : '') + (usable ? '' : ' dead'), disabled: !mine || !usable, onclick: () => { ui.selRoll = i; render(); } }, v);
    })));
    const sel = t.rolls[ui.selRoll];
    if (sel != null && moves.some(m => m.value === sel && m.kind === 'spawn')) kids.push(h('div', { class: 'hint' }, `A ${sel} must bring out a coin — tap one in your yard.`));
    kids.push(sureButton('skip', 'Skip remaining rolls', 'Tap again to skip', () => act({ type: 'endTurn' }), { class: 'small ghost', disabled: !mine }));
  }
  if (!mine) kids.push(h('div', { class: 'hint warn' }, `Waiting for ${who || person?.name || p.name}…`));
  return h('div', { class: 'panel turn' }, kids);
}

// "I'm this" / Release / who has it, for a side or for one place in a team.
function claimButton(key) {
  if (mode === 'local') return null;
  const owner = room.claims[key];
  if (owner === myId) return h('button', { class: 'small ghost', onclick: () => send({ type: 'claim', player: key, release: true }) }, 'Release');
  if (owner && room.people[owner]) return h('small', { class: 'owner' }, room.people[owner].name);
  return h('button', { class: 'small', onclick: () => send({ type: 'claim', player: key }) }, "I'm this");
}

function playersPanel(g) {
  return h('div', { class: 'panel' }, h('h4', {}, 'Colours'),
    g.players.map((p, i) => {
      const home = p.coins.filter(x => x === G.HOME).length;
      const out = p.coins.filter(x => x >= 0 && x < G.HOME).length;
      return h('div', { class: 'prow' + (i === g.turn.player ? ' active' : ''), style: `--c:${p.color}` },
        h('input', { type: 'color', class: 'swatch', value: p.color, title: 'Change colour',
          onchange: e => act({ type: 'recolor', player: i, color: e.target.value }) }),
        h('div', { class: 'pinfo' }, h('b', {}, p.name, p.finishedRank ? ` · #${p.finishedRank}` : ''),
          h('small', {}, `${out} out · ${home}/${p.coins.length} home` + (p.hasCut ? ' · cut ✂' : G.mayEnter(g, i) ? ' · may go in (nothing to cut)' : ' · needs a cut to go in') + (p.members || p.unlocked ? '' : ' · needs a 1'))),
        p.members ? null : claimButton(String(i)),
        p.members ? h('div', { class: 'team' }, p.members.map((m, k) => {
          const now = i === g.turn.player && k === g.turn.member;
          const isIn = now ? p.unlocked : m.unlocked;
          return h('div', { class: 'member' + (now ? ' now' : '') },
            h('span', {}, m.name, h('small', {}, isIn ? ' · in' : ' · needs a 1')), claimButton(G.claimKey(g, i, k)));
        })) : null,
        ui.edit ? h('div', { class: 'editrow' },
          h('button', { class: 'small ghost', onclick: () => act({ type: 'setTurn', player: i }) }, 'Give turn'),
          h('button', { class: 'small ghost', onclick: () => act({ type: 'toggleFlag', player: i, flag: 'hasCut' }) }, p.hasCut ? 'Unset cut' : 'Set cut'),
          (ui.renaming === i
            ? h('input', { class: 'rename', value: p.name, maxlength: 20, autofocus: true,
                onkeydown: e => { if (e.key === 'Enter') { ui.renaming = null; act({ type: 'rename', player: i, name: e.target.value }); } if (e.key === 'Escape') { ui.renaming = null; render(); } },
                onblur: e => { if (ui.renaming === i) { ui.renaming = null; act({ type: 'rename', player: i, name: e.target.value }); } } })
            : h('button', { class: 'small ghost', onclick: () => { ui.renaming = i; render(); setTimeout(() => $('.rename')?.select(), 0); } }, 'Rename'))) : null);
    }));
}

function toolsPanel(g) {
  return h('div', { class: 'panel tools' },
    h('button', { class: 'small', disabled: !room.canUndo, onclick: () => send({ type: 'undo' }) }, '↶ Undo'),
    h('button', { class: 'small' + (ui.edit ? ' on' : ''), onclick: () => { ui.edit = !ui.edit; ui.editSel = null; render(); } }, ui.edit ? 'Done fixing' : 'Fix board'),
    sureButton('restart', 'Restart', 'Tap again — new game (Undo brings this one back)', () => { ui.setup = { ...g.settings }; send({ type: 'newGame', settings: g.settings, names: g.players.map(p => p.name), colors: g.players.map(p => p.color), members: g.players.map(p => p.members?.map(m => m.name) || []) }); }, { class: 'small ghost' }),
    ui.edit ? h('p', { class: 'hint' }, ui.editSel ? 'Now tap a square (or that colour\'s yard) to put it there.' : 'Tap any coin, then where it should be. Rules are not checked.') : null);
}

function logPanel(g) {
  return h('div', { class: 'panel' }, h('h4', {}, 'What happened'), h('div', { class: 'log' }, g.log.map(l => h('div', {}, l))));
}

// Keep a phone's screen awake while a game is open (where the browser allows it).
let wakeLock = null;
async function keepAwake() {
  if (!mode || !('wakeLock' in navigator) || document.hidden || wakeLock) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch { /* not allowed here */ }
}
['pointerdown', 'visibilitychange'].forEach(ev => document.addEventListener(ev, keepAwake));

// ---------- boot ----------
fxLayer.append(shellDefs());
const params = new URLSearchParams(location.search);
const code = params.get('room')?.toUpperCase();
if (code) {
  if (SS.getItem('thaayam-hosting') === code) {
    const saved = LS.getItem('thaayam-room-' + code);
    startHost(code, saved ? JSON.parse(saved) : { game: null, claims: {}, history: [] });
  } else if (myName) startGuest(code);
  else render(); // ask for a name first; the code is pre-filled
} else render();
