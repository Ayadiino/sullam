(function () {
  'use strict';

  const Sound = (() => {
    let ctx = null;
    let muted = false;

    function ensure() {
      if (muted) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function tone(freq, dur, type = 'sine', gain = 0.08, delay = 0) {
      const c = ensure();
      if (!c) return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, c.currentTime + delay);
      g.gain.setValueAtTime(0.0001, c.currentTime + delay);
      g.gain.exponentialRampToValueAtTime(gain, c.currentTime + delay + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + delay + dur);
      o.connect(g);
      g.connect(c.destination);
      o.start(c.currentTime + delay);
      o.stop(c.currentTime + delay + dur + 0.02);
    }

    return {
      toggle() { muted = !muted; return muted; },
      click() { tone(520, 0.04, 'sine', 0.03, 0); },
      correct(rank) {
        const f = 430 + (10 - rank) * 24;
        tone(f, 0.14, 'triangle', 0.09, 0);
        tone(f * 1.25, 0.2, 'sine', 0.07, 0.05);
      },
      wrong() {
        tone(160, 0.13, 'triangle', 0.1, 0);
        tone(115, 0.18, 'sine', 0.08, 0.05);
      },
      invalid() { tone(310, 0.07, 'sine', 0.05, 0); },
      hint() {
        tone(440, 0.1, 'sine', 0.06, 0);
        tone(554, 0.14, 'sine', 0.06, 0.05);
      },
      win() {
        [392, 494, 587, 784].forEach((f, i) => tone(f, 0.25, 'triangle', 0.08, i * 0.08));
      },
    };
  })();

  window.SullamSound = Sound;
})();
