// Every game file: does it load, are its pictures there, can its answers be given, and does nothing repeat?
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const repeats = require('../tools/repeats');
const { grade, norm } = require('../judge');
const { isNoise } = require('../stt');

const plain = a => a.replace(/\(.*?\)/g, ' ').trim();
for (const dir of [repeats.GAMES, repeats.ARCHIVE]) for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
  test(`${path.basename(dir)}/${f}`, () => {
    const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, ''));
    assert.ok(g.title, 'needs a title');
    const items = [];
    for (const [round, b] of [['round 1', g], ['double', g.double]]) {
      if (!b) continue;
      assert.ok(Array.isArray(b.categories) && b.categories.length, `${round} needs categories`);
      for (const c of b.categories) { assert.ok(c.name, `${round}: a category has no name`); c.clues.forEach((q, i) => items.push([`${c.name} #${i + 1}`, q])); }
    }
    if (g.final) items.push(['Final', g.final]);
    for (const [where, q] of items) {
      assert.ok(q.clue || q.image, `${where}: needs a clue or image`);
      assert.ok(q.answer, `${where}: needs an answer`);
      if (q.image && !/^https?:/.test(q.image)) assert.ok(fs.existsSync(path.join(repeats.GAMES, 'images', path.basename(q.image))), `${where}: missing picture ${q.image}`);
      const said = plain(String(q.answer));
      assert.ok(norm(said), `${where}: "${q.answer}" has no sayable answer`);
      assert.strictEqual(grade([said], q.answer), 'yes', `${where}: the judge rejects its own answer "${said}"`);
      assert.ok(!isNoise(said, String(q.answer)), `${where}: "${said}" would be thrown away as background noise`);
    }
  });
}
test('no answer repeats across games', () => {
  assert.deepStrictEqual(repeats.report(repeats.check(repeats.readGames())), []);
});
