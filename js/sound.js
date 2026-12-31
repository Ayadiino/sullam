(function () {
  'use strict';

  const Sound = (() => {
    let ctx = null;
    const store = { get(k){try{return localStorage.getItem(k)}catch(e){return null}}, set(k,v){try{localStorage.setItem(k,v)}catch(e){}} };
    let sfxMuted = store.get('sullam_sfx_muted') === '1';
    let musicMuted = store.get('sullam_music_muted') === '1';
    let musicTimer = null;
    let musicStep = 0;
    let musicWanted = false;

    function resumeCtx() {
      // iOS uses 'interrupted' (calls/Siri/route changes), not just
      // 'suspended'; both must resume or sound dies until reload.
      if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted') && !document.hidden) {
        ctx.resume().catch(() => {});
      }
    }
    function ensure() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC({ latencyHint: 'interactive' });
        ctx.addEventListener('statechange', () => {
          if (ctx.state === 'running') {
            // Do not schedule into the frozen past after an interruption.
            nextNoteTime = Math.max(nextNoteTime, ctx.currentTime + 0.05);
          } else {
            resumeCtx();
          }
        });
      }
      resumeCtx();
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
      g.gain.exponentialRampToValueAtTime(gain, c.currentTime + delay + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + delay + dur);
      o.connect(g);
      g.connect(dest || c.destination);
      o.start(c.currentTime + delay);
      o.stop(c.currentTime + delay + dur + 0.02);
    }

    function sfx(fn) { if (!sfxMuted) fn(); }

    // Calm continuous background music: warm chord pads, soft bass and a slow
    // arpeggio with echo, generated live so it loops without a hard cut.
    let musicNodes = null;
    let nextNoteTime = 0;
    const CHORDS = [
      { bass: 110.0, pad: [220.0, 261.63, 329.63], arp: [440.0, 523.25, 659.25, 523.25] },
      { bass: 87.31, pad: [174.61, 220.0, 261.63], arp: [349.23, 440.0, 523.25, 440.0] },
      { bass: 130.81, pad: [261.63, 329.63, 392.0], arp: [523.25, 659.25, 783.99, 659.25] },
      { bass: 98.0, pad: [196.0, 246.94, 293.66], arp: [392.0, 493.88, 587.33, 493.88] },
    ];
    function musicBus(c) {
      // Always return the master AudioNode: callers pass the result to
      // AudioNode.connect(), which throws on the plain {master, out}
      // bookkeeping object (that broke music from the second note on).
      if (musicNodes) return musicNodes.master;
      const master = c.createGain();
      master.gain.value = 0.9;
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
      const delay = c.createDelay(1);
      delay.delayTime.value = 0.42;
      const feedback = c.createGain();
      feedback.gain.value = 0.32;
      const wet = c.createGain();
      wet.gain.value = 0.35;
      // Output gain AFTER the echo wet path: muting ramps this (and
      // master), so the already-fed delay/feedback tail is silenced
      // too instead of ringing straight to destination.
      const out = c.createGain();
      out.gain.value = 0.9;
      out.connect(c.destination);
      master.connect(filter);
      filter.connect(out);
      filter.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(out);
      musicNodes = { master, out };
      return master;
    }
    function musicTone(freq, at, dur, type, gain) {
      const c = ensure();
      if (!c) return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(gain, at + Math.min(0.4, dur * 0.3));
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g);
      g.connect(musicBus(c));
      o.start(at);
      o.stop(at + dur + 0.05);
    }
    function musicScheduler() {
      if (musicMuted) return;
      const c = ensure();
      if (!c || c.state !== 'running') return; // never pile notes into a frozen context
      if (nextNoteTime < c.currentTime) nextNoteTime = c.currentTime + 0.05;
      while (nextNoteTime < c.currentTime + 1.2) {
        const bar = Math.floor(musicStep / 8);
        const beat = musicStep % 8;
        const chord = CHORDS[bar % CHORDS.length];
        const at = Math.max(nextNoteTime, c.currentTime + 0.05);
        if (beat === 0) {
          chord.pad.forEach((f) => musicTone(f, at, 4.4, 'sine', 0.014));
          musicTone(chord.bass, at, 4.4, 'triangle', 0.02);
        }
        if (beat % 2 === 0) {
          musicTone(chord.arp[(beat / 2) % chord.arp.length], at, 1.6, 'triangle', 0.018);
        }
        if (beat === 6 && bar % 2 === 1) {
          musicTone(chord.arp[2] * 2, at, 2.2, 'sine', 0.008);
        }
        nextNoteTime = at + 0.55;
        musicStep += 1;
      }
    }
    function rampMusicGain(target, secs = 0.2) {
      if (!ctx || !musicNodes) return;
      const now = ctx.currentTime;
      [musicNodes.master, musicNodes.out].forEach((node) => {
        if (!node) return;
        const g = node.gain;
        try {
          g.cancelScheduledValues(now);
          g.setValueAtTime(Math.max(0.0001, g.value), now);
          g.linearRampToValueAtTime(Math.max(0.0001, target), now + secs);
        } catch (e) {}
      });
    }
    function startMusic() {
      musicWanted = true;
      if (musicMuted || musicTimer || document.hidden) return;
      const c = ensure();
      if (!c) return;
      rampMusicGain(0.9);
      nextNoteTime = c.currentTime + 0.1;
      musicScheduler();
      musicTimer = setInterval(musicScheduler, 400);
    }
    function stopMusic() {
      if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
      // Silence already-scheduled notes/echo, not just future scheduling.
      rampMusicGain(0.0001);
    }

    return {
      unlockAudio() {
        const c = ensure();
        if (!c) return;
        try { const b = c.createBuffer(1, 1, 22050); const src = c.createBufferSource(); src.buffer = b; src.connect(c.destination); src.start(0); } catch (e) {}
      },
      toggle() {
        sfxMuted = !sfxMuted;
        store.set('sullam_sfx_muted', sfxMuted ? '1' : '0');
        return sfxMuted;
      },
      isMuted() { return sfxMuted; },
      toggleMusic() {
        musicMuted = !musicMuted;
        store.set('sullam_music_muted', musicMuted ? '1' : '0');
        if (musicMuted) { musicWanted = false; stopMusic(); } else startMusic();
        return musicMuted;
      },
      isMusicMuted() { return musicMuted; },
      startMusic,
      click(kind) {
        sfx(() => {
          const jitter = 0.97 + Math.random() * 0.06;
          if (kind === 'primary') { tone(660 * jitter, 0.07, 'triangle', 0.04, 0); tone(880 * jitter, 0.09, 'sine', 0.03, 0.04); }
          else if (kind === 'back') { tone(520 * jitter, 0.06, 'sine', 0.03, 0); tone(390 * jitter, 0.08, 'sine', 0.025, 0.04); }
          else if (kind === 'category') { tone(587 * jitter, 0.08, 'triangle', 0.038, 0); tone(740 * jitter, 0.1, 'sine', 0.03, 0.05); }
          else if (kind === 'toggle') { tone(740 * jitter, 0.05, 'square', 0.012, 0); }
          else if (kind === 'danger') { tone(330 * jitter, 0.09, 'triangle', 0.04, 0); }
          else if (kind === 'avatar') { tone(784 * jitter, 0.08, 'sine', 0.035, 0); tone(1046 * jitter, 0.12, 'sine', 0.025, 0.05); }
          else if (kind === 'tab') { tone(494 * jitter, 0.055, 'triangle', 0.032, 0); }
          else tone(620 * jitter, 0.045, 'sine', 0.028, 0);
        });
      },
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
      _pauseForHidden() {
        if (!musicTimer) return;
        stopMusic();
        if (ctx) setTimeout(() => { if (document.hidden && ctx) ctx.suspend().catch(() => {}); }, 250);
      },
      _resumeFromHidden() {
        resumeCtx();
        if (!musicWanted || musicMuted) return;
        startMusic();
      },
      _syncFromStorage(key, value) {
        if (key === 'sullam_sfx_muted') { sfxMuted = value === '1'; return; }
        if (key !== 'sullam_music_muted') return;
        const next = value === '1';
        if (next === musicMuted) return;
        musicMuted = next;
        if (musicMuted) { musicWanted = false; stopMusic(); }
        // Unmuted in another tab: only join in if this tab already
        // unlocked audio with a gesture (running context) and is visible.
        else if (ctx && ctx.state === 'running' && !document.hidden) startMusic();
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

  // Music starts on the first interaction (browser autoplay rule), if
  // not muted — except when that interaction IS a mute toggle: capture
  // pointerdown would start music a beat before the click mutes it.
  // touchend/click also unlock (some WebKit builds do not count
  // pointerdown as an unlocking gesture).
  const isMuteToggle = (e) => e.target && e.target.closest
    && e.target.closest('#gate-btn-mute, #btn-music, #btn-sound');
  document.addEventListener('pointerdown', (e) => {
    Sound.unlockAudio();
    if (!isMuteToggle(e)) Sound.startMusic();
  }, { capture: true });
  document.addEventListener('touchend', (e) => {
    Sound.unlockAudio();
    if (!isMuteToggle(e)) Sound.startMusic();
  }, { capture: true, passive: true });
  // click unlock too: keyboard activation and some WebKit builds
  // deliver no unlocking pointerdown/touchend. startMusic is
  // idempotent, and a mute-toggle click still never starts music.
  document.addEventListener('click', (e) => {
    Sound.unlockAudio();
    if (!isMuteToggle(e)) Sound.startMusic();
  }, { capture: true });

  // Cross-tab mute sync: muting in one tab silences the others.
  window.addEventListener('storage', (e) => {
    if (e.key === 'sullam_sfx_muted' || e.key === 'sullam_music_muted') {
      Sound._syncFromStorage(e.key, e.newValue);
    }
  });

  // Pause music while the tab is hidden; resume only if it was playing.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      Sound._pauseForHidden();
    } else {
      Sound._resumeFromHidden();
    }
  });
})();
