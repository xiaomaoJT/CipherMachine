/**
 * CipherMachine · Web Audio 合成音效
 * 无外部音频文件，首次交互时惰性初始化
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CipherAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const root = globalThis;
  let ctx = null;
  let enabled = true;
  let noiseBuffer = null;

  function ensure() {
    if (!enabled) return null;
    if (!ctx) {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, dur, opts) {
    const c = ensure();
    if (!c) return;
    const o = opts || {};
    const t = c.currentTime + (o.delay || 0);
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, o.to), t + dur);
    const vol = o.vol == null ? 0.08 : o.vol;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(c.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  function noise(dur, opts) {
    const c = ensure();
    if (!c) return;
    const o = opts || {};
    if (!noiseBuffer) {
      const len = Math.floor(c.sampleRate * 0.25);
      noiseBuffer = c.createBuffer(1, len, c.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    const t = c.currentTime + (o.delay || 0);
    const src = c.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = c.createBiquadFilter();
    filter.type = o.filter || 'bandpass';
    filter.frequency.value = o.freq || 1600;
    filter.Q.value = o.q || 1.4;
    const gain = c.createGain();
    const vol = o.vol == null ? 0.05 : o.vol;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(gain).connect(c.destination);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  return {
    setEnabled(v) { enabled = !!v; },
    isEnabled() { return enabled; },
    select() { tone(560, 0.05, { type: 'triangle', vol: 0.045, to: 700 }); },
    place(colorIndex) {
      const base = 300 + (colorIndex || 0) * 38;
      tone(base, 0.075, { type: 'triangle', vol: 0.075, to: base * 1.35 });
      noise(0.03, { freq: 2200, vol: 0.028 });
    },
    clear() { tone(320, 0.09, { type: 'sine', vol: 0.05, to: 190 }); },
    knob() {
      noise(0.06, { freq: 1400, vol: 0.055 });
      tone(160, 0.12, { type: 'square', vol: 0.04, to: 110 });
      tone(440, 0.09, { type: 'triangle', vol: 0.05, delay: 0.05, to: 660 });
    },
    reveal(green, white) {
      const n = Math.max(1, green + white);
      for (let i = 0; i < n; i++) {
        tone(green > 0 && i < green ? 880 : 660, 0.09, {
          type: 'sine', vol: 0.05, delay: 0.12 + i * 0.065
        });
      }
    },
    error() {
      tone(190, 0.1, { type: 'square', vol: 0.05, to: 140 });
      tone(160, 0.12, { type: 'square', vol: 0.05, delay: 0.11, to: 110 });
    },
    tool() {
      tone(620, 0.08, { type: 'sine', vol: 0.06, to: 940 });
      tone(940, 0.12, { type: 'sine', vol: 0.05, delay: 0.07, to: 1240 });
    },
    tick() { tone(920, 0.035, { type: 'sine', vol: 0.035 }); },
    win() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        tone(f, 0.34, { type: 'triangle', vol: 0.08, delay: i * 0.09 });
        tone(f * 2, 0.18, { type: 'sine', vol: 0.025, delay: i * 0.09 });
      });
    },
    lose() {
      [392, 330, 262, 196].forEach((f, i) => {
        tone(f, 0.28, { type: 'sawtooth', vol: 0.045, delay: i * 0.11, to: f * 0.9 });
      });
    }
  };
});
