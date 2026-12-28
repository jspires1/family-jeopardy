// Original synthesized game sounds (Web Audio, no audio files). Used by the TV page.
const Sounds = (() => {
  let ctx = null, master = null, music = null;
  const now = () => ctx.currentTime;

  function init() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = 0.5; master.connect(ctx.destination);
    }
    return ctx.resume().then(() => ctx.state === 'running');
  }

  // one note: frequency (Hz), start offset, duration, waveform, volume, optional glide-to frequency
  function tone(f, t, d, type = 'sine', vol = 0.3, glide = null, dest = master) {
    const o = ctx.createOscillator(), g = ctx.createGain(), s = now() + t;
    o.type = type; o.frequency.setValueAtTime(f, s);
    if (glide) o.frequency.exponentialRampToValueAtTime(glide, s + d);
    g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(vol, s + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, s + d);
    o.connect(g); g.connect(dest); o.start(s); o.stop(s + d + 0.05);
    return o;
  }
  function tick(t, vol = 0.15, dest = master) { // short noise click, like a clock
    const len = 0.03, b = ctx.createBuffer(1, ctx.sampleRate * len, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
    const src = ctx.createBufferSource(), g = ctx.createGain(), hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 3000; g.gain.value = vol;
    src.buffer = b; src.connect(hp); hp.connect(g); g.connect(dest); src.start(now() + t);
  }
  const N = n => 440 * 2 ** ((n - 69) / 12); // MIDI note -> Hz
  const arp = (notes, step, type, vol, len) => notes.forEach((n, i) => tone(N(n), i * step, len || step * 2, type, vol));

  const fx = {
    open:    () => tone(N(84), 0, 0.12, 'sine', 0.2),
    buzz:    () => { tone(N(76), 0, 0.5, 'triangle', 0.35); tone(N(83), 0.09, 0.6, 'triangle', 0.3); },
    correct: () => arp([72, 76, 79, 84], 0.09, 'sine', 0.3, 0.5),
    wrong:   () => { tone(N(50), 0, 0.35, 'sawtooth', 0.18, N(46)); tone(N(45), 0.3, 0.6, 'sawtooth', 0.18, N(40)); },
    timeup:  () => [0, 0.2, 0.4].forEach(t => tone(N(69), t, 0.14, 'square', 0.12)),
    dd:      () => { tone(200, 0, 0.7, 'sawtooth', 0.15, 2000); arp([84, 88, 91, 96, 91, 96], 0.08, 'sine', 0.22, 0.4); },
    round:   () => { arp([60, 64, 67, 72], 0.16, 'sawtooth', 0.12, 0.5); tone(N(72), 0.64, 1.0, 'sawtooth', 0.12); tone(N(76), 0.64, 1.0, 'sine', 0.2); tone(N(79), 0.64, 1.0, 'sine', 0.2); },
    final:   () => { arp([55, 60, 64, 67], 0.22, 'sawtooth', 0.12, 0.6); tone(N(72), 0.88, 1.4, 'sine', 0.25); },
    win:     () => { arp([60, 64, 67, 72, 76, 79, 84], 0.1, 'triangle', 0.25, 0.6); [72, 76, 79].forEach(n => tone(N(n), 0.75, 1.6, 'sine', 0.18)); },
    fill:    () => { for (let i = 0; i < 24; i++) tone(N(72 + (i * 7) % 24), i * 0.06, 0.12, 'sine', 0.07); }, // board filling in
    cat:     () => { tone(300, 0, 0.25, 'triangle', 0.1, 900); tone(N(79), 0.18, 0.5, 'sine', 0.22); },    // a category revealed
    think:   (secs = 30) => playThink(secs),
    stop:    () => stopMusic(),
  };

  // Original "thinking" music: a ticking clock over a gentle arpeggiated chord loop, ending with a ding.
  function playThink(secs) {
    stopMusic();
    const bus = ctx.createGain(); bus.gain.value = 1; bus.connect(master); music = bus;
    const beat = 0.5, chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]; // Am F C G
    const beats = Math.floor(secs / beat);
    for (let b = 0; b < beats; b++) {
      const t = b * beat, ch = chords[Math.floor(b / 4) % 4];
      tick(t, b % 2 ? 0.08 : 0.16, bus);
      tone(N(ch[0] - 12), t, beat * 0.9, 'triangle', b % 4 === 0 ? 0.16 : 0.08, null, bus);
      tone(N(ch[(b % 3)] + 12), t + beat / 2, beat * 0.8, 'sine', 0.07, null, bus);
    }
    tone(N(81), secs - 0.1, 1.2, 'sine', 0.3, null, bus); tone(N(88), secs - 0.1, 1.2, 'sine', 0.15, null, bus);
  }
  function stopMusic() {
    if (!music) return;
    const m = music; music = null;
    m.gain.setValueAtTime(m.gain.value, now()); m.gain.linearRampToValueAtTime(0, now() + 0.3);
    setTimeout(() => m.disconnect(), 400);
  }

  // Your own sound files: anything in public/sounds/ named after an effect (think.mp3, buzz.wav, dd.mp3, ...)
  // replaces the built-in sound for that effect. The server lists them at /sounds.json.
  let custom = {}, customMusic = null;
  fetch('/sounds.json').then(r => r.json()).then(j => { custom = j; }).catch(() => {});
  function playCustom(type) {
    const a = new Audio(custom[type]); a.volume = 0.9;
    if (type === 'think') { stopMusic(); customMusic = a; }
    a.play().catch(() => {});
  }
  function stopAll() {
    stopMusic();
    if (customMusic) { const a = customMusic; customMusic = null; a.pause(); }
  }

  // Natural-voice audio goes through the same unlocked AudioContext, so it never needs another click.
  async function playVoice(bytes, onEnd) {
    const buf = await ctx.decodeAudioData(bytes);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
    let fin = false; const end = () => { if (!fin) { fin = true; onEnd(); } };
    src.onended = end; src.start();
    return { stop() { try { src.stop(); } catch {} end(); } };
  }

  return {
    init, playVoice,
    get ctx() { return ctx; },
    get ready() { return !!ctx && ctx.state === 'running'; },
    play(type, arg) {
      if (!ctx || ctx.state !== 'running') return;
      if (type === 'stop') return stopAll();
      if (custom[type]) return playCustom(type);
      if (fx[type]) fx[type](arg);
    },
  };
})();
