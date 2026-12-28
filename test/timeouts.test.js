// Auto-host: nobody answering, and the answer clock.
const test = require('node:test'), assert = require('node:assert');
const { startAuto } = require('./helpers');

test('nobody buzzes: the answer is read and play goes on', async t => {
  const g = await startAuto(t, ['Ann', 'Bob']), [ann] = g.players;
  g.picker().send({ t: 'pick', c: 0, i: 0 });
  assert.strictEqual((await ann.phase('reveal')).answer, 'Blue');
  await ann.phase('board');
  assert.ok(g.said.includes('The answer was: Blue.'));
});

test('a buzz with no answer runs out of time, and the others get a shot', async t => {
  const g = await startAuto(t, ['Ann', 'Bob']), [ann] = g.players;
  await g.pickAndBuzz(0, 0, ann);
  await ann.phase('judging', 12000);
  assert.strictEqual(ann.s.auto.judging.heard, '');
  await ann.phase('open');
  assert.strictEqual(g.score('Ann'), -200);
});
