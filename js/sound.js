(function () {
  'use strict';

  const Sound = (() => {
    let ctx = null;
    let sfxMuted = localStorage.getItem('sullam_sfx_muted') === '1';
    let musicMuted = localStorage.getItem('sullam_music_muted') === '1';
    let musicTimer = null;
    let musicStep = 0;
    let musicGain = null;

    function ensure() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function tone(freq, dur, type = 'sine', gain = 0.08, delay = 0, dest = null) {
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
      g.connect(dest || c.destination);
      o.start(c.currentTime + delay);
      o.stop(c.currentTime + delay + dur + 0.02);
    }

    function sfx(fn) { if (!sfxMuted) fn(); }

    // Gentle generative background music: soft pentatonic plucks over a warm pad, very quiet.
    const MELODY = [392, 440, 523.25, 587.33, 523.25, 440, 392, 329.63, 392, 440, 493.88, 587.33, 659.25, 587.33, 523.25, 440];
    const PAD = [[196, 246.94, 293.66], [174.61, 220, 261.63], [164.81, 196, 246.94], [196, 246.94, 293.66]];
    function musicTick() {
      if (musicMuted) return;
      const c = ensure();
      if (!c) return;
      if (!musicGain) {
        musicGain = c.createGain();
        musicGain.gain.value = 0.5;
        musicGain.connect(c.destination);
      }
      const step = musicStep++;
      if (step % 8 === 0) {
        PAD[(step / 8) % PAD.length].forEach((f) => tone(f, 3.6, 'sine', 0.012, 0, musicGain));
      }
      if (step % 2 === 0) {
        tone(MELODY[(step / 2) % MELODY.length], 0.9, 'triangle', 0.016, 0, musicGain);
      }
    }
    function startMusic() {
      if (musicMuted || musicTimer) return;
      musicTick();
      musicTimer = setInterval(musicTick, 950);
    }
    function stopMusic() {
      if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
    }

    return {
      toggle() {
        sfxMuted = !sfxMuted;
        localStorage.setItem('sullam_sfx_muted', sfxMuted ? '1' : '0');
        return sfxMuted;
      },
      isMuted() { return sfxMuted; },
      toggleMusic() {
        musicMuted = !musicMuted;
        localStorage.setItem('sullam_music_muted', musicMuted ? '1' : '0');
        if (musicMuted) stopMusic(); else startMusic();
        return musicMuted;
      },
      isMusicMuted() { return musicMuted; },
      startMusic,
      click() { sfx(() => tone(620, 0.045, 'sine', 0.028, 0)); },
      open() { sfx(() => { tone(440, 0.09, 'triangle', 0.04, 0); tone(660, 0.12, 'sine', 0.035, 0.05); }); },
      close() { sfx(() => { tone(560, 0.08, 'triangle', 0.035, 0); tone(380, 0.11, 'sine', 0.03, 0.05); }); },
      enter() { sfx(() => { tone(523.25, 0.1, 'triangle', 0.045, 0); tone(783.99, 0.16, 'sine', 0.04, 0.06); }); },
      exit() { sfx(() => { tone(587.33, 0.09, 'triangle', 0.04, 0); tone(392, 0.14, 'sine', 0.035, 0.06); }); },
      correct(rank) {
        sfx(() => {
          const f = 430 + (10 - rank) * 24;
          tone(f, 0.14, 'triangle', 0.09, 0);
          tone(f * 1.25, 0.2, 'sine', 0.07, 0.05);
          tone(f * 1.5, 0.22, 'sine', 0.05, 0.1);
        });
      },
      wrong() {
        sfx(() => {
          tone(160, 0.13, 'triangle', 0.1, 0);
          tone(115, 0.18, 'sine', 0.08, 0.05);
        });
      },
      invalid() { sfx(() => tone(310, 0.07, 'sine', 0.05, 0)); },
      hint() {
        sfx(() => {
          tone(440, 0.1, 'sine', 0.06, 0);
          tone(554, 0.14, 'sine', 0.06, 0.05);
        });
      },
      win() {
        sfx(() => [392, 494, 587, 784].forEach((f, i) => tone(f, 0.25, 'triangle', 0.08, i * 0.08)));
      },
      unlock() {
        sfx(() => {
          [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.3, 'triangle', 0.085, i * 0.09));
          tone(1318.5, 0.45, 'sine', 0.06, 0.38);
        });
      },
    };
  })();

  window.SullamSound = Sound;

  // Music starts on the first interaction (browser autoplay rule), if not muted.
  document.addEventListener('pointerdown', () => Sound.startMusic(), { once: true });
})();
