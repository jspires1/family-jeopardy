// Speech-to-text for the answers phones record: Whisper, run on this computer in its own process.
const path = require('path'), os = require('os');
const tf = require('@huggingface/transformers');
tf.env.cacheDir = path.join(__dirname, 'models');
const MODEL = process.env.STT_MODEL || 'onnx-community/whisper-base.en';
let asr = null;
async function load() {
  if (!asr) asr = await tf.pipeline('automatic-speech-recognition', MODEL, {
    dtype: 'q8', device: 'cpu',   // compressed: as accurate as full precision on 80 noisy answers, about 15% faster session_options: { intraOpNumThreads: Math.max(2, Math.min(6, os.cpus().length - 8)) /* 6 was fastest here; 12 was slower */, interOpNumThreads: 1 },
  });
  if (!asr.warm) { asr.warm = true; const w = new Float32Array(16000 * 2); for (let i = 0; i < w.length; i++) w[i] = Math.sin(i / 8) * 0.1; await asr(w); } // first run is slow: do it now
  return asr;
}
process.on('message', async m => {
  try {
    if (m.load) { await load(); return process.send({ id: m.id, ok: true }); }
    const a = await load();
    const pcm = new Float32Array(m.pcm.buffer ? m.pcm.buffer.slice(m.pcm.byteOffset, m.pcm.byteOffset + m.pcm.byteLength) : m.pcm);
    const t = Date.now(); const out = await a(pcm); if (process.env.STT_DEBUG) console.error('stt', Date.now() - t, 'ms');
    process.send({ id: m.id, text: String(out.text || '').trim() });
  } catch (e) { process.send({ id: m.id, error: String(e && e.message || e) }); }
});
process.on('disconnect', () => process.exit(0)); // the game server stopped
