// Runs a speech model in its own process, so heavy work never stalls the game (or the buzzers).
// Shared by tts.js (the host's voice) and stt.js (listening to answers).
// The worker script gets { id, load: true } or { id, ...job } and replies { id, ...result } or { id, error }.
// VOICE=off turns both models off (used by the tests: no downloads, no heavy CPU).
const path = require('path');
const { fork } = require('child_process');

const OFF = process.env.VOICE === 'off';

function modelProcess(script, { readyMsg, failMsg, retryMs = 3000 }) {
  let child = null, ready = false, loading = null, failed = OFF ? 'turned off (VOICE=off)' : null, seq = 0;
  const waiting = new Map(); // job id -> { resolve, reject }

  function worker() {
    if (child) return child;
    const c = child = fork(path.join(__dirname, script), [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    c.on('message', m => { const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); m.error ? w.reject(new Error(m.error)) : w.resolve(m); });
    const gone = () => { // it crashed or couldn't start: the next job starts a new one
      if (child !== c) return;
      child = null; ready = false; loading = null;
      for (const w of waiting.values()) w.reject(new Error(script + ' stopped')); waiting.clear();
    };
    c.on('exit', gone); c.on('error', gone);
    return child;
  }
  const ask = job => (OFF ? Promise.reject(new Error(failed))
    : new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); worker().send({ ...job, id }); }));

  // Right after a model's first download, Windows can keep the file locked for a moment: wait and try again.
  // Only the first time, so a computer that can't run the model doesn't wait again on every clue.
  const tryLoad = async tries => {
    try { return await ask({ load: true }); }
    catch (e) { if (tries <= 1) throw e; await new Promise(r => setTimeout(r, retryMs)); return tryLoad(tries - 1); }
  };
  function load() {
    if (OFF) return Promise.reject(new Error(failed));
    if (ready) return Promise.resolve();
    if (!loading) {
      const t = Date.now();
      loading = tryLoad(failed ? 1 : 3).then(() => { ready = true; failed = null; console.log(`  ${readyMsg} (${((Date.now() - t) / 1000).toFixed(1)} s)`); })
        .catch(e => { failed = e.message; loading = null; console.error(failMsg + ':', e.message); throw e; });
    }
    return loading;
  }
  return { ask, load, stop() { if (child) child.disconnect(); }, get ready() { return ready; }, get failed() { return failed; } };
}
module.exports = { modelProcess };
