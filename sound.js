// Little synthesized sounds (Web Audio, no files): shells, wooden taps, cuts, your-turn chime.
let ctx = null;
let muted = localStorage.getItem('thaayam-muted') === '1';

// Browsers only allow audio after the person has touched the page once.
function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
}
['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, unlock, { capture: true, passive: true }));

export const isMuted = () => muted;
export function setMuted(m) { muted = m; localStorage.setItem('thaayam-muted', m ? '1' : '0'); if (!m) unlock(); }

function ready() { return !muted && ctx && ctx.state === 'running'; }

function noiseBuffer() {
  if (noiseBuffer.buf) return noiseBuffer.buf;
  const len = ctx.sampleRate * 0.5;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return (noiseBuffer.buf = buf);
}

function noise(t, { dur = 0.05, freq = 3000, q = 1, gain = 0.3, type = 'bandpass' } = {}) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer();
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(t, Math.random() * 0.4); src.stop(t + dur + 0.02);
}

function tone(t, { freq = 440, to = null, dur = 0.2, gain = 0.2, type = 'sine', attack = 0.004 } = {}) {
  const o = ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + dur + 0.02);
}

// ---------- recorded sounds (optional) ----------
// Drop real recordings into sounds/ with these names and they're used instead of the
// synthesized ones: shells-shake, shells-land, kattai-shake, kattai-land (.mp3/.m4a/.wav/.ogg).
const samples = {};
const EXT = ['m4a', 'mp3', 'wav', 'ogg'];
async function loadSample(name) {
  if (name in samples) return samples[name];
  samples[name] = null;
  for (const ext of EXT) {
    try {
      const res = await fetch(`sounds/${name}.${ext}`);
      if (!res.ok) continue;
      samples[name] = await ctx.decodeAudioData(await res.arrayBuffer());
      break;
    } catch { /* try next */ }
  }
  return samples[name];
}
export function preload(kind) { if (ctx) ['shake', 'land'].forEach(w => loadSample(`${kind}-${w}`)); }
function playSample(name, ms) {
  const buf = samples[name];
  if (!buf) return false;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const g = ctx.createGain(); g.gain.value = 0.9;
  src.connect(g).connect(ctx.destination);
  src.start();
  if (ms) { g.gain.setValueAtTime(0.9, ctx.currentTime + ms / 1000 - 0.08); g.gain.linearRampToValueAtTime(0, ctx.currentTime + ms / 1000); src.stop(ctx.currentTime + ms / 1000 + 0.02); }
  return true;
}

// A hard, glassy click: what porcelain-smooth cowries sound like knocking together.
function cowrieClick(t, gain = 0.18) {
  const f = 3800 + Math.random() * 3200;
  noise(t, { dur: 0.012, freq: f, q: 9, gain: gain * 1.4 });
  tone(t, { freq: f * (0.98 + Math.random() * 0.04), dur: 0.035, gain: gain * 0.35, type: 'sine', attack: 0.001 });
}
// Brass ringing: a few inharmonic partials, like a struck bar.
function brassRing(t, { base = 900, gain = 0.2, dur = 0.5 } = {}) {
  [[1, 1], [2.76, 0.55], [5.4, 0.3], [8.93, 0.16]].forEach(([r, a]) =>
    tone(t, { freq: base * r * (0.99 + Math.random() * 0.02), dur: dur / Math.sqrt(r), gain: gain * a, type: 'sine', attack: 0.001 }));
  noise(t, { dur: 0.015, freq: 5000, q: 1.5, gain: gain * 0.6 });
}

// Shaking: shells clicking in cupped hands, or two brass dice knocking together.
export function rattle(ms = 650, kind = 'shells') {
  if (!ready()) return;
  loadSample(`${kind}-shake`);
  if (playSample(`${kind}-shake`, ms)) return;
  const t0 = ctx.currentTime;
  let t = 0;
  if (kind === 'kattai') {
    while (t < ms / 1000) { brassRing(t0 + t, { base: 1400 + Math.random() * 500, gain: 0.07 + Math.random() * 0.06, dur: 0.25 }); t += 0.07 + Math.random() * 0.09; }
  } else {
    while (t < ms / 1000) { cowrieClick(t0 + t, 0.06 + Math.random() * 0.1); t += 0.012 + Math.random() * 0.035; }
    noise(t0, { dur: ms / 1000, freq: 6000, q: 0.7, gain: 0.025 });   // the soft hiss of shells sliding in the palm
  }
}

// Landing on the floor.
export function land(kind = 'shells') {
  if (!ready()) return;
  loadSample(`${kind}-land`);
  if (playSample(`${kind}-land`)) return;
  const t0 = ctx.currentTime;
  if (kind === 'kattai') {
    [0, 0.07 + Math.random() * 0.05].forEach((d, i) => {
      const t = t0 + d;
      tone(t, { freq: 120, to: 70, dur: 0.12, gain: 0.35, type: 'sine' });        // thud on the floor
      brassRing(t, { base: 820 + i * 130 + Math.random() * 60, gain: 0.22, dur: 0.9 });
      brassRing(t + 0.11 + Math.random() * 0.05, { base: 860 + i * 130, gain: 0.07, dur: 0.5 }); // small bounce
    });
  } else {
    for (let i = 0; i < 6; i++) {
      const t = t0 + i * 0.018 + Math.random() * 0.045;
      cowrieClick(t, 0.2);
      noise(t, { dur: 0.05, freq: 900, q: 1, gain: 0.08, type: 'lowpass' });      // body hitting the floor
      if (Math.random() < 0.6) cowrieClick(t + 0.05 + Math.random() * 0.07, 0.07); // little skitter
    }
  }
}

// A wooden pawn tapping down on the floor; `delay` in ms.
export function tap(delay = 0, strong = false) {
  if (!ready()) return;
  const t = ctx.currentTime + delay / 1000;
  tone(t, { freq: strong ? 520 : 680 + Math.random() * 60, to: strong ? 300 : 420, dur: strong ? 0.12 : 0.07, gain: strong ? 0.35 : 0.22, type: 'triangle' });
  noise(t, { dur: 0.02, freq: 2500, q: 2, gain: 0.12 });
}

// The cut: a thump, a whoosh as the coin flies home, a little drum flourish.
export function cut(delay = 0) {
  if (!ready()) return;
  const t = ctx.currentTime + delay / 1000;
  tone(t, { freq: 140, to: 55, dur: 0.35, gain: 0.55, type: 'sine' });
  noise(t, { dur: 0.12, freq: 600, q: 0.8, gain: 0.35, type: 'lowpass' });
  noise(t + 0.08, { dur: 0.45, freq: 1200, q: 0.6, gain: 0.12 });
  [0, 0.11, 0.22, 0.38].forEach((d, i) => tone(t + 0.25 + d, { freq: i === 3 ? 196 : 165, to: 110, dur: 0.18, gain: 0.3, type: 'sine' }));
}

// Gentle two-note bell: it's your turn.
export function chime() {
  if (!ready()) return;
  const t = ctx.currentTime + 0.05;
  [[659, 0], [988, 0.16]].forEach(([f, d]) => {
    tone(t + d, { freq: f, dur: 1.1, gain: 0.16 });
    tone(t + d, { freq: f * 2.01, dur: 0.6, gain: 0.04 });
  });
}

// A coin reaching the centre.
export function home() {
  if (!ready()) return;
  const t = ctx.currentTime;
  [523, 659, 784, 1047].forEach((f, i) => tone(t + i * 0.09, { freq: f, dur: 0.5, gain: 0.12 }));
}

// The blade: a fast swish, a steel "shing", then a wet splat as the coin splits.
export function slash() {
  if (!ready()) return;
  const t = ctx.currentTime;
  // swish — filtered noise sweeping down
  const src = ctx.createBufferSource(); src.buffer = noiseBuffer();
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2.5;
  f.frequency.setValueAtTime(7000, t); f.frequency.exponentialRampToValueAtTime(900, t + 0.2);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
  src.connect(f).connect(g).connect(ctx.destination); src.start(t); src.stop(t + 0.26);
  // shing — bright steel partials
  [[3150, .09], [4720, .07], [6890, .05], [9300, .03]].forEach(([fr, a]) =>
    tone(t + 0.06, { freq: fr, dur: 0.55, gain: a, type: 'sine', attack: 0.002 }));
  // splat — a soft low burst with a few wet drips after
  noise(t + 0.1, { dur: 0.18, freq: 500, q: 0.9, gain: 0.45, type: 'lowpass' });
  noise(t + 0.12, { dur: 0.09, freq: 1400, q: 3, gain: 0.18 });
  for (let i = 0; i < 5; i++) {
    const d = t + 0.25 + Math.random() * 0.5;
    tone(d, { freq: 900 + Math.random() * 700, to: 300, dur: 0.06, gain: 0.05, type: 'sine' });
  }
}


// A coin crossing into the 5x5 square: an electric zap — a fast rising buzz with a crackle on top.
export function zap() {
  if (!ready()) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator(); o.type = 'sawtooth';
  o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(1900, t + 0.16);
  const wob = ctx.createOscillator(); wob.frequency.value = 38;                 // buzzy wobble
  const wobAmt = ctx.createGain(); wobAmt.gain.value = 120;
  wob.connect(wobAmt).connect(o.frequency);
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
  f.frequency.setValueAtTime(700, t); f.frequency.exponentialRampToValueAtTime(3800, t + 0.16);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.28, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
  o.connect(f).connect(g).connect(ctx.destination);
  o.start(t); wob.start(t); o.stop(t + 0.28); wob.stop(t + 0.28);
  for (let i = 0; i < 7; i++) noise(t + 0.08 + Math.random() * 0.18, { dur: 0.012, freq: 5000 + Math.random() * 4000, q: 4, gain: 0.12 });   // crackle
  tone(t + 0.14, { freq: 2637, dur: 0.3, gain: 0.05, type: 'sine', attack: 0.002 });                                                         // spark
}
