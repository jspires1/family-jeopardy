// Auto-host: ordinary clues from pick to score.
const test = require('node:test'), assert = require('node:assert');
const { startAuto, sleep } = require('./helpers');

test('right answer scores, keeps answers hidden from the host page, and only the picker can pick', async t => {
  const g = await startAuto(t, ['Ann', 'Bob']), [ann, bob] = g.players;
  assert.strictEqual(g.host.s.host.answer, null);
  assert.match(g.said.join(' '), /Welcome to .* it's your pick\./); // a random player is named
  await g.pickAndBuzz(0, 0, ann);
  assert.strictEqual(g.host.s.host.answer, null, 'the host is playing too');
  ann.send({ t: 'answer', text: 'what is blue' });
  assert.strictEqual((await g.verdict(ann)).verdict, 'yes');
  await ann.phase('board');
  assert.strictEqual(g.score('Ann'), 200);
  assert.strictEqual(ann.s.auto.pickKey, 'p:ann');
  bob.send({ t: 'pick', c: 0, i: 1 }); await sleep(200);
  assert.strictEqual(bob.s.phase, 'board', 'Bob picked out of turn');
  assert.match(g.srv.log, /right: heard "what is blue" for "Blue"/);
});

test('fastest reaction wins the buzz, not the first to arrive', async t => {
  const g = await startAuto(t, ['Ann', 'Bob']), [ann, bob] = g.players;
  g.picker().send({ t: 'pick', c: 0, i: 0 });
  const { openId } = await ann.phase('open'); await bob.phase('open');
  await sleep(60);
  ann.send({ t: 'buzz', rt: 50, openId }); bob.send({ t: 'buzz', rt: 20, openId });
  assert.strictEqual((await ann.phase('answering')).buzz, 'p:bob');
});

test('partly right gets one chance to be more specific, and the host\'s own voice is not an answer', async t => {
  const g = await startAuto(t, ['Ann', 'Bob'], { change: x => { x.categories[0].clues[0].answer = 'John Quincy Adams'; } }), [ann] = g.players;
  await g.pickAndBuzz(0, 0, ann);
  ann.send({ t: 'answer', text: 'John Adams' });
  await ann.until('a request to be more specific', s => s.auto.clarify === 'John Adams' && !s.auto.reading);
  ann.send({ t: 'answer', text: 'Can you be more specific?' });
  await ann.until('the phone to listen again', s => s.auto.retry === 1 && s.phase === 'answering');
  ann.send({ t: 'answer', text: 'More specific, please. John Quincy Adams' });
  const j = await g.verdict(ann);
  assert.deepStrictEqual([j.verdict, j.heard], ['yes', 'John Quincy Adams']);
});
