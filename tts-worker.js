// Runs Kokoro (the host's voice) in its own process, started by tts.js. Making speech keeps the CPU busy for
// a second or more and parts of it block, so doing it here keeps the game server (and buzzer timing) smooth.
const path = require('path');
const os = require('os');
// Normal priority: at "below normal" Windows ran it about half as fast. It's its own process, so the game server stays responsive anyway.

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null;

async function load() {
  if (tts) return tts;
  const { KokoroTTS } = require('kokoro-js');            // the CommonJS build finds its voice files correctly
  const tf = require('@huggingface/transformers');       // same copy kokoro-js uses
  tf.env.cacheDir = path.join(__dirname, 'models');      // model lives in models/ (gitignored), not node_modules
  // Full precision on several threads: about 5x faster than real time here (the compressed model on 1 thread was slower than real time).
  const threads = Math.max(2, Math.min(8, os.cpus().length - 4));
  const [model, tokenizer] = await Promise.all([
    tf.StyleTextToSpeech2Model.from_pretrained(MODEL, { dtype: 'fp32', device: 'cpu', session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 } }),
    tf.AutoTokenizer.from_pretrained(MODEL),
  ]);
  return (tts = new KokoroTTS(model, tokenizer));
}

function toWav(samples, rate) {
  const n = samples.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

process.on('message', async m => {
  try {
    if (m.load) { await load(); return process.send({ id: m.id, ok: true }); }
    const a = await (await load()).generate(m.text, { voice: m.voice });
    process.send({ id: m.id, wav: toWav(a.audio, a.sampling_rate) });
  } catch (e) { process.send({ id: m.id, error: e.message }); }
});
process.on('disconnect', () => process.exit(0)); // the game server stopped
