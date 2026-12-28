// Auto-host: Double Jeopardy and Final Jeopardy run by themselves.
const test = require('node:test'), assert = require('node:assert');
const { startAuto } = require('./helpers');

test('rounds advance on their own through to a winner', async t => {
  const oneClue = b => { b.categories = [{ ...b.categories[0], clues: b.categories[0].clues.slice(0, 1) }]; };
  const g = await startAuto(t, ['Ann', 'Bob'], { change: x => { oneClue(x); oneClue(x.double); } }), [ann, bob] = g.players;
  for (const key of ['p:ann', 'p:bob']) g.host.send({ t: 'adjust', key, delta: 1000 });
  for (const round of [0, 1]) {
    await g.host.until('round ' + (round + 1), s => s.round === round && s.phase === 'board' && s.auto.pickKey);
    g.host.send({ t: 'select', c: 0, i: 0 }); await g.host.phase('clue');
    g.host.send({ t: 'reveal' }); await g.host.phase('reveal');
    g.host.send({ t: 'back' });
  }
  await ann.phase('fj-cat');
  ann.send({ t: 'fjWager', wager: 600 }); bob.send({ t: 'fjWager', wager: 500 });
  await ann.phase('fj-clue', 12000);
  ann.send({ t: 'fjAnswer', answer: 'what is earth' }); bob.send({ t: 'fjAnswer', answer: 'mars' });
  await g.host.until('answers in', s => s.fj.answered.length === 2);
  assert.ok(g.host.s.host.fjAll.every(x => x.answer.startsWith('(hidden')), 'the host page must not show them early');
  await ann.phase('final', 40000);
  assert.deepStrictEqual([g.score('Ann'), g.score('Bob')], [1600, 500]);
});
