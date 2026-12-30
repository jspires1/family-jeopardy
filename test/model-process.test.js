// Loading a speech model: a file that's briefly locked right after its first download must not turn the voice off.
const test = require('node:test'), assert = require('node:assert');
delete process.env.VOICE;
const { modelProcess } = require('../model-process');
const make = fails => { process.env.FLAKY_FAILS = fails; return modelProcess('test/flaky-worker.js', { readyMsg: 'ready', failMsg: 'failed', retryMs: 20 }); };

test('a model that fails to load at first is tried again', async () => {
  const m = make(2);
  await m.load();
  assert.ok(m.ready); assert.strictEqual(m.failed, null);
  assert.strictEqual((await m.ask({})).tries, 4); m.stop(); // 3 loads + this one
});
test('a model that never loads gives up, and later tries fail right away', async () => {
  const m = make(100);
  await assert.rejects(m.load(), /13/); assert.match(m.failed, /13/);
  await assert.rejects(m.load(), /13/);
  assert.strictEqual((await m.ask({})).tries, 5); m.stop(); // 3 loads, then only 1 more, + this one
});
