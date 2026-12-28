// Records a spoken answer on the phone and has the game computer turn it into text (Whisper).
// The mic is switched on once (that needs a tap), then stays ready: recording starts the instant
// the player buzzes, with no second tap and no wait, which iPhones' own speech recognition can't do.
const Rec = (() => {
  let ctx = null, stream = null, node = null, arming = null, cur = null, floor = 0.004;
  const RATE = 16000, PRE_S = 0.35, GUESS_MS = 450, QUIET_MS = 900, MAX_MS = 8000; // MAX_MS counts from the first word
  const pre = []; let preLen = 0; // the last moment before recording starts, so the first word isn't clipped

  const live = () => !!(stream && stream.getAudioTracks().some(t => t.readyState === 'live') && ctx && ctx.state === 'running');

  // Call from a tap. Resolves true when the mic is on.
  function arm() {
    if (live()) return Promise.resolve(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.isSecureContext) return Promise.resolve(false);
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return Promise.resolve(false); } }
    const resumed = ctx.resume().catch(() => {}); // must start inside the tap
    if (arming) return arming;
    arming = (async () => {
      try {
        if (!stream || !stream.getAudioTracks().some(t => t.readyState === 'live')) {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
          const src = ctx.createMediaStreamSource(stream);
          node = ctx.createScriptProcessor(4096, 1, 1);
          const mute = ctx.createGain(); mute.gain.value = 0;
          src.connect(node); node.connect(mute); mute.connect(ctx.destination);
          node.onaudioprocess = e => onAudio(e.inputBuffer.getChannelData(0), ctx.sampleRate);
        }
        await resumed; await ctx.resume();
        return live();
      } catch (e) { Rec.error = e && e.name; return false; }
      finally { arming = null; }
    })();
    return arming;
  }

  function down(d, rate) { // to 16 kHz, averaging
    const step = rate / RATE, out = new Float32Array(Math.floor(d.length / step));
    for (let i = 0; i < out.length; i++) { const a = Math.floor(i * step), b = Math.min(d.length, Math.floor((i + 1) * step)); let s = 0; for (let j = a; j < b; j++) s += d[j]; out[i] = s / Math.max(1, b - a); }
    return out;
  }
  function onAudio(d, rate) {
    const x = down(d, rate); let e = 0; for (const v of x) e += v * v; const lvl = Math.sqrt(e / Math.max(1, x.length));
    const r = cur;
    if (!r) { // between answers: learn how loud the room is, and keep a moment of audio
      floor = floor * 0.9 + Math.min(lvl, 0.05) * 0.1;
      pre.push(x); preLen += x.length; while (preLen - pre[0].length > RATE * PRE_S) preLen -= pre.shift().length;
      return;
    }
    const t = performance.now(), loud = lvl > Math.max(0.012, floor * 3);
    r.parts.push(x); r.len += x.length;
    if (!r.spoke && !loud) { // still thinking: keep only the last moment, so Whisper isn't sent seconds of silence
      while (r.len - r.parts[0].length > RATE * PRE_S) r.len -= r.parts.shift().length;
    }
    if (loud) { if (!r.spoke) { r.spoke = t; r.onSpeech && r.onSpeech(); } r.lastLoud = t; r.guess = null; }
    if (!r.spoke) { if (t - r.start > r.waitMs) finish(r); return; }
    const quietFor = t - r.lastLoud;
    // a short pause: start working out the words now. If they carry on talking, this guess is thrown away.
    if (quietFor > GUESS_MS && !r.guess) r.guess = hear(r);
    if ((quietFor > QUIET_MS && t - r.spoke > 400) || t - r.spoke > MAX_MS) finish(r);
  }

  // Send what's recorded so far to the game computer: resolves to the words, or null if it couldn't listen.
  function hear(r) {
    const all = new Int16Array(r.len); let o = 0;
    for (const p of r.parts) for (const v of p) all[o++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    return fetch('/hear?id=' + encodeURIComponent(Rec.id || ''), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: all.buffer })
      .then(x => (x.ok ? x.json() : Promise.reject(new Error('hear ' + x.status)))).then(j => String(j.text || '')).catch(() => null);
  }
  function finish(r) {
    if (cur !== r) return; cur = null;
    if (!r.spoke) return r.done('');
    r.onBusy && r.onBusy();
    (r.guess || Promise.resolve(null)).then(text => (text === null ? hear(r) : text)).then(text => { if (!r.aborted) r.done(text); });
  }

  // Start recording now. done(text): '' = nothing said, null = the game computer couldn't listen.
  function start({ done, onSpeech, onBusy, waitMs = 5000, preroll = true }) {
    if (!live()) return null;
    stop();
    const kept = pre.splice(0), r = { parts: preroll ? kept : [], len: preroll ? preLen : 0, start: performance.now(), spoke: 0, lastLoud: 0, guess: null, waitMs, done, onSpeech, onBusy, aborted: false };
    preLen = 0; cur = r;
    return { abort() { r.aborted = true; if (cur === r) cur = null; }, stop() { finish(r); } };
  }
  function stop() { if (cur) { cur.aborted = true; cur = null; } }

  return { arm, start, stop, get ready() { return live(); }, error: null };
})();
