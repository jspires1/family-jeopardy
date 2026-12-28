// Auto-host: players overruling and challenging the host's calls.
const test = require('node:test'), assert = require('node:assert');
const { startAuto } = require('./helpers');

test('others can overrule a wrong call', async t => {
  const g = await startAuto(t, ['Ann', 'Bob']), [ann, bob] = g.players;
  await g.pickAndBuzz(0, 0, ann);
  ann.send({ t: 'answer', text: 'navy' });
  assert.strictEqual((await g.verdict(ann)).verdict, 'no');
  bob.send({ t: 'overrule' });
  await ann.phase('board');
  assert.strictEqual(g.score('Ann'), 200);
  assert.match(g.srv.log, /right \(players overruled\): heard "navy"/);
});

test('a challenge is accepted by a vote', async t => {
  const g = await startAuto(t, ['Ann', 'Bob', 'Cy']), [ann, , cy] = g.players;
  await g.pickAndBuzz(1, 0, ann);
  ann.send({ t: 'answer', text: 'ox' });
  await g.verdict(ann);
  ann.send({ t: 'overrule' }); ann.send({ t: 'challenge' }); // you can't vote for yourself, only challenge
  const s = await cy.until('the challenge', s => s.auto.judging && s.auto.judging.challenge);
  assert.strictEqual(s.auto.judging.votes, 0);
  cy.send({ t: 'overrule' });
  await ann.phase('board');
  assert.strictEqual(g.score('Ann'), 200);
});

test('a rejected challenge stands and reopens the clue for the others', async t => {
  const g = await startAuto(t, ['Ann', 'Bob', 'Cy']), [ann, bob] = g.players;
  await g.pickAndBuzz(1, 0, ann);
  ann.send({ t: 'answer', text: 'giraffe' }); await g.verdict(ann);
  ann.send({ t: 'challenge' }); await bob.until('the challenge', s => s.auto.judging && s.auto.judging.challenge);
  bob.send({ t: 'reject' });
  const s = await bob.phase('open');
  assert.deepStrictEqual(s.locked, ['p:ann']);
  assert.strictEqual(g.score('Ann'), -200);
});
