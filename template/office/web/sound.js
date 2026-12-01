/* Agent Office — sound FX, synthesized with WebAudio (no audio files, no CDN).
 * Starts only after the first user gesture (autoplay policy). Max 1 sound per category per 1.5 s,
 * and at most 3 sounds per 400 ms overall so bursts stay pleasant. Settings live in localStorage
 * (per-viewer convenience, wrapped by safeStorage). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const store = O.safeStorage('localStorage');
  const KEY = 'office.sound.v1';

  // labels come from i18n.js (sound.cat.<id> / .hint) so they follow the UI language
  const CATS = ['talk', 'request', 'reply', 'done', 'eureka', 'waiting', 'limit', 'error', 'handoff', 'door'].map((id) => ({
    id,
    get label() {
      return O.t('sound.cat.' + id);
    },
    get hint() {
      return O.t('sound.cat.' + id + '.hint');
    },
  }));
  const defaults = () => ({ on: true, volume: 0.35, cats: Object.fromEntries(CATS.map((c) => [c.id, true])) });
  let settings = defaults();
  try {
    const saved = JSON.parse(store.get(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      settings.on = saved.on !== false;
      if (typeof saved.volume === 'number') settings.volume = Math.max(0, Math.min(1, saved.volume));
      if (saved.cats) for (const c of CATS) if (typeof saved.cats[c.id] === 'boolean') settings.cats[c.id] = saved.cats[c.id];
    }
  } catch (e) {
    settings = defaults();
  }
  const save = () => {
    try {
      store.set(KEY, JSON.stringify(settings));
    } catch (e) { /* per-viewer only */ }
  };

  let ctx = null;
  let master = null;
  let unlocked = false;
  const lastAt = {};
  let burst = [];
  const listeners = new Set();

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = settings.volume * 0.6;
      master.connect(ctx.destination);
    } catch (e) {
      ctx = null;
    }
    return ctx;
  }

  /* --- tiny synth helpers --- */
  function tone(t, freq, dur, opts) {
    const o = opts || {};
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const peak = (o.gain == null ? 0.5 : o.gain);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(o.dest || master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
  function noise(t, dur, opts) {
    const o = opts || {};
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = o.filter || 'bandpass';
    f.frequency.setValueAtTime(o.from || 800, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    f.Q.value = o.q || 1.2;
    const g = ctx.createGain();
    const peak = o.gain == null ? 0.35 : o.gain;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  const VOICES = {
    talk(t) {
      const f = 520 + Math.random() * 220;
      tone(t, f, 0.06, { type: 'square', gain: 0.12 });
      tone(t + 0.07, f * 1.18, 0.05, { type: 'square', gain: 0.09 });
    },
    request(t) {
      noise(t, 0.32, { from: 600, to: 3200, gain: 0.28, q: 0.8 });
      tone(t + 0.02, 380, 0.22, { type: 'triangle', to: 760, gain: 0.1 });
    },
    reply(t) {
      tone(t, 1318.5, 0.5, { type: 'sine', gain: 0.32 });
      tone(t, 2637, 0.25, { type: 'sine', gain: 0.06 });
    },
    done(t) {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(t + i * 0.09, f, 0.35, { type: 'triangle', gain: 0.24 }));
    },
    eureka(t) {
      [1046.5, 1318.5, 1568, 2093, 2637].forEach((f, i) => tone(t + i * 0.05, f, 0.22, { type: 'sine', gain: 0.16 }));
      noise(t + 0.05, 0.3, { from: 6000, to: 9000, filter: 'highpass', gain: 0.05 });
    },
    waiting(t) {
      [0, 0.16].forEach((d) => {
        tone(t + d, 190, 0.09, { type: 'sine', to: 120, gain: 0.45 });
        noise(t + d, 0.05, { from: 1800, gain: 0.08 });
      });
    },
    limit(t) {
      tone(t, 392, 0.24, { type: 'triangle', gain: 0.28 });
      tone(t + 0.26, 293.66, 0.38, { type: 'triangle', gain: 0.28 });
    },
    error(t) {
      tone(t, 110, 0.28, { type: 'sawtooth', gain: 0.12 });
      tone(t, 116, 0.28, { type: 'sawtooth', gain: 0.1 });
    },
    handoff(t) {
      noise(t, 0.24, { from: 3000, to: 500, gain: 0.22 });
      noise(t + 0.2, 0.24, { from: 500, to: 3000, gain: 0.22 });
      tone(t + 0.18, 660, 0.18, { type: 'sine', to: 990, gain: 0.12 });
    },
    door(t) {
      tone(t, 1567.98, 0.7, { type: 'sine', gain: 0.22 });
      tone(t + 0.18, 1174.66, 0.9, { type: 'sine', gain: 0.2 });
    },
  };

  function canPlay(name) {
    if (!settings.on || !settings.cats[name] || !unlocked) return false;
    const t = performance.now();
    if (lastAt[name] && t - lastAt[name] < 1500) return false;
    burst = burst.filter((x) => t - x < 400);
    if (burst.length >= 3) return false;
    lastAt[name] = t;
    burst.push(t);
    return true;
  }

  const Sound = (O.Sound = {
    CATEGORIES: CATS,
    get settings() {
      return settings;
    },
    /** call from any user gesture; safe to call repeatedly */
    unlock() {
      if (unlocked && ctx && ctx.state === 'running') return;
      if (!ensure()) return;
      unlocked = true;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
    play(name, force) {
      if (!VOICES[name]) return;
      if (!force && !canPlay(name)) return;
      if (!ensure()) return;
      if (ctx.state === 'suspended') return;
      try {
        VOICES[name](ctx.currentTime + 0.01);
      } catch (e) { /* never let audio break the UI */ }
    },
    preview(name) {
      this.unlock();
      if (!ensure()) return;
      const run = () => {
        try {
          VOICES[name](ctx.currentTime + 0.02);
        } catch (e) { /* ignore */ }
      };
      if (ctx.state === 'suspended') ctx.resume().then(run).catch(() => {});
      else run();
    },
    setOn(v) {
      settings.on = !!v;
      save();
      listeners.forEach((fn) => fn(settings));
    },
    setVolume(v) {
      settings.volume = Math.max(0, Math.min(1, Number(v) || 0));
      if (master) master.gain.value = settings.volume * 0.6;
      save();
      listeners.forEach((fn) => fn(settings));
    },
    setCategory(id, v) {
      if (!(id in settings.cats)) return;
      settings.cats[id] = !!v;
      save();
      listeners.forEach((fn) => fn(settings));
    },
    onChange(fn) {
      listeners.add(fn);
    },
  });

  // first gesture anywhere unlocks audio
  const first = () => {
    Sound.unlock();
    window.removeEventListener('pointerdown', first, true);
    window.removeEventListener('keydown', first, true);
  };
  window.addEventListener('pointerdown', first, true);
  window.addEventListener('keydown', first, true);
})();
