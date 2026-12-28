// Answers spoken into a phone, turned into text on this computer: Whisper (open-source speech recognition, MIT),
// run in its own process (stt-worker.js). Phones record the answer themselves and send it here, which works
// hands-free on iPhones (their built-in speech recognition only starts from a tap, and slowly).
// The model (~290 MB) downloads once into models/ (gitignored).
const { modelProcess } = require('./model-process');
const { judge } = require('./judge');
const model = modelProcess('stt-worker.js', { readyMsg: 'Answer listening ready', failMsg: 'Answer listening unavailable (phones use their own)' });
let chain = Promise.resolve(); // one answer at a time

// What Whisper tends to "hear" in silence or noise. Ignored, unless it's the answer ("Thank you" has been one).
const JUNK = /^(you|thank you|thanks for watching|thanks|bye|okay|uh|um|hmm|so|\.|\s)*[.!?]*$/i;

const isNoise = (text, answer) => JUNK.test(text) && !(answer && judge(text, answer));

// pcm16: 16 kHz mono 16-bit samples; answer: the right answer, if known. Returns the words heard ('' for nothing).
function hear(pcm16, answer) {
  const f = new Float32Array(pcm16.length); for (let i = 0; i < pcm16.length; i++) f[i] = pcm16[i] / 32768;
  const job = chain.then(() => model.load()).then(() => model.ask({ pcm: f })).then(m => {
    const text = String(m.text || '').replace(/\s+/g, ' ').trim();
    return isNoise(text, answer) ? '' : text;
  });
  chain = job.catch(() => {});
  return job;
}
module.exports = { load: model.load, hear, isNoise, get ready() { return model.ready; }, get failed() { return model.failed; } };
