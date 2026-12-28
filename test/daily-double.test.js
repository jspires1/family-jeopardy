// Auto-host: a Daily Double.
const test = require('node:test'), assert = require('node:assert');
const { startAuto } = require('./helpers');

test('Daily Double: wager, answer, score', async t => {
  const g = await startAuto(t, ['Ann', 'Bob'], { change: x => { x.categories[0].clues[0].dailyDouble = true; } });
  const p = g.picker(), name = p.s.me.name;
  p.send({ t: 'pick', c: 0, i: 0 });
  await p.phase('ddwager');
  p.send({ t: 'ddWager', wager: 500 });
  await p.until('the clue to be read', s => s.phase === 'answering' && !s.auto.reading);
  p.send({ t: 'answer', text: 'blue' });
  await p.phase('board');
  assert.strictEqual(g.score(name), 500);
});
