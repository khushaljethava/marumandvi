// Town soundscape, synthesised with Web Audio (no audio files): sea surf near the shore, traffic hum and the odd
// horn, crowd murmur by stalls and people, birds by day, crickets at night, bells near real temples.
// Starts on the first click/key (browsers block audio before that). Mute is remembered per browser.
import { isWet } from './city.js';

const TEMPLE = /temple|mandir|derasar|jain|gurudwara|church/i;

export function createAudio(w, places) {
  let ctx = null, master = null, layers = null, muted = false, nextQuery = 0, nextBird = 0, nextBell = 0, nextHorn = 0;
  try { muted = localStorage.getItem('pom:sound') === 'off'; } catch { /* private mode: default on */ }
  const temples = places.filter(p => TEMPLE.test(p.c || ''));
  const env = { sea: 0, traffic: 0, crowd: 0, temple: Infinity };

  function noise(seconds = 2) { // looping white noise buffer
    const b = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; s.start(); return s;
  }
  function bed(type, freq, q) { // noise → filter → gain (volume set each frame)
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    noise().connect(f); f.connect(g); g.connect(master); return g;
  }
  function start() {
    if (ctx) return;
    try { ctx = new AudioContext(); } catch { return; } // no Web Audio: silent game
    master = ctx.createGain(); master.gain.value = muted ? 0 : 0.7; master.connect(ctx.destination);
    layers = { sea: bed('lowpass', 700, 0.4), traffic: bed('lowpass', 180, 0.7), crowd: bed('bandpass', 700, 0.8), crickets: null };
    // crickets: a high tone pulsed by a fast LFO
    const osc = ctx.createOscillator(), g = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
    osc.frequency.value = 4400; lfo.frequency.value = 14; lg.gain.value = 0.5; g.gain.value = 0;
    lfo.connect(lg); lg.connect(g.gain); osc.connect(g); g.connect(master); osc.start(); lfo.start();
    layers.crickets = g;
  }
  const tone = (freq, at, dur, vol, type = 'sine', slideTo) => { // one short note with an exponential fade
    const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + at;
    o.type = type; o.frequency.setValueAtTime(freq, t0); if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.05);
  };
  const horn = (kind = 'car', vol = 0.05) => { for (const at of [0, 0.22]) tone(kind === 'car' ? 330 : 480, at, 0.16, vol, 'square'); };
  const bell = vol => { for (const [f, v] of [[880, 1], [1320, 0.5], [2200, 0.25]]) tone(f, 0, 2.2, vol * v); };
  const chirp = () => { const f = 2600 + Math.random() * 1600; for (let i = 0; i < 3; i++) tone(f, i * 0.09, 0.07, 0.025, 'sine', f * 1.4); };

  return {
    start,
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      try { localStorage.setItem('pom:sound', muted ? 'off' : 'on'); } catch { /* not saved: fine */ }
      if (master) master.gain.setTargetAtTime(muted ? 0 : 0.7, ctx.currentTime, 0.1);
      return muted;
    },
    horn: kind => { if (ctx && !muted) horn(kind, 0.06); },
    // called every frame; heavy look-ups (shore distance, who's near) only twice a second
    update(t, px, pz, nightK, near) {
      if (!ctx || muted) return;
      if (t > nextQuery) {
        nextQuery = t + 0.5;
        let sea = 0; // how close is open water: probe rings at 25/60/120 m
        for (const [r, k] of [[25, 1], [60, 0.6], [120, 0.3]]) for (let a = 0; a < 8; a++)
          if (isWet(w, px + Math.cos(a * Math.PI / 4) * r, pz + Math.sin(a * Math.PI / 4) * r)) sea = Math.max(sea, k);
        const n = near(px, pz);
        env.sea = sea; env.traffic = Math.min(1, n.vehicles / 6); env.crowd = Math.min(1, n.people / 10);
        env.temple = temples.reduce((m, p) => Math.min(m, Math.hypot(p.x - px, p.z - pz)), Infinity);
        if (n.vehicles && t > nextHorn) { nextHorn = t + 4 + Math.random() * 10; if (Math.random() < 0.5) horn(Math.random() < 0.5 ? 'car' : 'bike', 0.015); }
      }
      const now = ctx.currentTime, ease = (g, v) => g.gain.setTargetAtTime(v, now, 0.6);
      ease(layers.sea, env.sea * (0.1 + 0.07 * Math.sin(t * 0.9))); // surf swelling in and out
      ease(layers.traffic, env.traffic * 0.08);
      ease(layers.crowd, env.crowd * 0.035);
      ease(layers.crickets, nightK * 0.012);
      if (nightK < 0.5 && t > nextBird) { nextBird = t + 2 + Math.random() * 6; chirp(); }
      if (env.temple < 70 && t > nextBell) { nextBell = t + 6 + Math.random() * 8; bell(0.05 * (1 - env.temple / 70)); }
    },
  };
}
