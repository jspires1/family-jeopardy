// Natural-sounding host voice: Kokoro (open-source neural text-to-speech, Apache-2.0) running on this computer.
// The model (~310 MB) downloads once into models/ (gitignored). Every line is turned into a WAV here and the
// TV plays it. Finished lines are kept in memory, and the game's clues are prepared in the background so they
// play instantly. If anything fails, the TV falls back to the browser's built-in (robotic) voice.
const { modelProcess } = require('./model-process');
const { pronounce } = require('./pronounce');

const VOICES = { // the better English voices (Kokoro's own quality grade in brackets)
  af_heart: 'Heart, US woman (best, A)', af_bella: 'Bella, US woman (A-)', am_michael: 'Michael, US man (C+)',
  am_fenrir: 'Fenrir, US man, deeper (C+)', am_puck: 'Puck, US man, upbeat (C+)', bm_george: 'George, British man (C)',
  bm_fable: 'Fable, British man (C)', bf_emma: 'Emma, British woman (B-)', af_nicole: 'Nicole, US woman, soft (B-)',
};
let voice = 'am_michael';
const model = modelProcess('tts-worker.js', { readyMsg: 'Host voice ready', failMsg: 'Host voice unavailable (TV uses the browser voice)' });
const cache = new Map();   // "voice|text" -> Promise<Buffer>
const queue = [];          // jobs waiting their turn: {key, text, v, resolve, reject}
let busy = false;

// What to actually say: "$1,200" reads better as "1,200 dollars"; quotes and dashes confuse it.
const clean = t => pronounce(t).replace(/[^\p{L}\p{N}\p{P}\s$]/gu, ' ').replace(/\$(\d[\d,]*)/g, '$1 dollars').replace(/[“”"]/g, '').replace(/\s+—\s+|\s+-\s+/g, ', ').replace(/\s+/g, ' ').trim();

// While someone is answering, background preparation waits, so listening to the answer gets the whole computer.
let held = false;
const hold = on => { held = !!on; if (!held) pump(); };
async function pump() {
  if (busy) return; busy = true;
  try {
    while (queue.length) {
      if (held && !queue[0].urgent) break;
      const job = queue.shift();
      try { await model.load(); const { wav } = await model.ask({ text: clean(job.text), voice: job.v }); job.resolve(Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength)); }
      catch (e) { cache.delete(job.key); job.reject(e); }
    }
  } finally { busy = false; }
}

// Get the WAV for a line. urgent = the TV is waiting for it now (goes to the front of the line).
function speech(text, urgent = false, v = voice) {
  if (!VOICES[v]) v = voice;
  const key = v + '|' + text;
  if (cache.has(key)) {
    if (urgent) { const i = queue.findIndex(j => j.key === key); if (i >= 0) { queue[i].urgent = true; if (i > 0) queue.unshift(...queue.splice(i, 1)); pump(); } }
    return cache.get(key);
  }
  let job; const p = new Promise((resolve, reject) => { job = { key, text, v, resolve, reject, urgent }; });
  p.catch(() => {});
  cache.set(key, p);
  if (cache.size > 400) cache.delete(cache.keys().next().value); // keep memory in check (oldest first)
  urgent ? queue.unshift(job) : queue.push(job);
  pump();
  return p;
}
const prepare = texts => { for (const t of texts) if (t) speech(t, false); };
const setVoice = v => {
  if (!VOICES[v] || v === voice) return;
  voice = v;
  for (const job of queue.splice(0)) { cache.delete(job.key); job.reject(new Error('voice changed')); } // old voice's backlog
};

module.exports = { speech, prepare, load: model.load, setVoice, hold, clean, voices: VOICES, get voice() { return voice; }, get ready() { return model.ready; }, get failed() { return model.failed; } };
