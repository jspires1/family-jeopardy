// The real pages in real Chrome: no script errors, and an iPhone-style phone answers out loud with no extra tap.
// Chrome's fake microphone plays a tone, and /hear is answered here, so no speech model is needed.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright-core');
const { startAuto, sleep } = require('./helpers');

function toneWav(file) { // 7 s of silence (someone thinking), 0.8 s of sound, then silence
  const rate = 48000, n = rate * 20, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = rate * 7; i < rate * 7.8; i++) b.writeInt16LE(Math.round(Math.sin(i / 20) * 12000), 44 + i * 2);
  fs.writeFileSync(file, b);
}

test('phone, TV and host pages work, and a slow thinker is still heard', async t => {
  const wav = path.join(os.tmpdir(), `jeopardy-mic-${process.pid}.wav`); toneWav(wav);
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + wav] });
  t.after(async () => { await browser.close(); fs.rmSync(wav, { force: true }); });
  const g = await startAuto(t, ['Bob']), errors = [];
  const open = async (url, opts) => {
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true, ...opts })).newPage();
    page.on('pageerror', e => errors.push(`${url}: ${e.message}`));
    await page.goto(url); return page;
  };
  await open(g.srv.url + '/tv'); await open(g.srv.url + '/setup');
  const host = await open(g.srv.url + '/host');
  await host.waitForSelector('#board .cell');

  const phone = await open(`https://127.0.0.1:${g.srv.httpsPort}/`, { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  let clip = 0;
  await phone.route('**/hear*', r => { clip = r.request().postDataBuffer().length / 32000; return r.fulfill({ json: { text: 'What is blue?' } }); });
  // the models are off in tests: tell the page the computer can listen
  await phone.evaluate(() => { const r = render; render = s => { s.auto.hear = true; r(s); }; });
  await phone.fill('#name', 'Ann'); await phone.tap('#go');
  await g.host.until('Ann to join', s => s.ents.length === 2);
  g.players[0].send({ t: 'pick', c: 0, i: 0 });
  await phone.waitForSelector('#buzz.open');
  await phone.tap('#buzz');                                  // the only tap needed to answer
  await phone.waitForSelector('#jud:not([hidden])', { timeout: 20000 });
  assert.strictEqual(await phone.textContent('#jVerdict'), '✓ Correct');
  assert.ok(clip > 0.8 && clip < 3, `sent ${clip.toFixed(1)} s of audio: should be the answer without the silence before it`);
  await sleep(200); assert.deepStrictEqual(errors, []);
});
