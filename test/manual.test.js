// A person hosting from the host page: the original way to play must keep working.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startServer, sleep } = require('./helpers');

test('host picks, opens, rules, undoes; players never see answers', async t => {
  const srv = await startServer(t), host = await srv.connect({ role: 'host' }), ann = await srv.player('Ann'), bob = await srv.player('Bob');
  host.send({ t: 'select', c: 0, i: 0 });
  await host.phase('clue');
  assert.strictEqual(host.s.host.answer, 'Blue');
  await ann.phase('clue');
  assert.ok(!JSON.stringify(ann.s).includes('Blue'), 'the answer reached a phone');
  ann.send({ t: 'buzz' }); // too early: short lockout
  await sleep(50); host.send({ t: 'open' });
  const { openId } = await ann.phase('open');
  ann.send({ t: 'buzz', rt: 1, openId }); await sleep(100);
  assert.strictEqual(ann.s.phase, 'open', 'an early buzz should lock Ann out for a moment');
  bob.send({ t: 'buzz', rt: 1, openId });
  assert.strictEqual((await host.phase('answering')).buzz, 'p:bob');
  host.send({ t: 'wrong' }); await host.phase('open');
  host.send({ t: 'undo' }); await host.phase('answering');
  host.send({ t: 'correct' }); await host.phase('reveal');
  assert.strictEqual(host.s.ents.find(e => e.name === 'Bob').score, 200);
});

test('"Mark as played" archives the game, and Undo brings it back', async t => {
  const srv = await startServer(t, { change: g => { delete g.test; } }), host = await srv.connect({ role: 'host' });
  const live = path.join(srv.dir, 'practice.json'), played = path.join(srv.dir, 'archive', 'practice.json');
  host.send({ t: 'archive' }); await host.until('archived', s => s.host.archived);
  assert.ok(!fs.existsSync(live) && fs.existsSync(played));
  assert.match(fs.readFileSync(path.join(srv.dir, 'used-answers.txt'), 'utf8'), /archive\/practice\.json/);
  host.send({ t: 'unarchive' }); await host.until('back', s => !s.host.archived);
  assert.ok(fs.existsSync(live) && !fs.existsSync(played));
});
