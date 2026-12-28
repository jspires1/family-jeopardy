// What the host's voice is given to say.
const test = require('node:test'), assert = require('node:assert');
const { clean } = require('../tts');

for (const [written, spoken] of [
  ['This bear read stories aloud', 'This bear red stories aloud'],
  ['You have read a book', 'You have red a book'],
  ['She learned to read', 'She learned to read'],
  ['Read the fine print', 'Read the fine print'],
  ['Unwanted toys live here', 'Unwanted toys liv here'],
  ['He walked off live on air', 'He walked off lyve on air'],
  ['A live album', 'A lyve album'],
  ['Live Aid', 'Lyve Aid'],
  ['Tear down this wall', 'tair down this wall'],
  ['Close the door', 'cloze the door'],
  ['A close call', 'A close call'],
  ['Three ___ to the wind', 'Three blank to the wind'],
  ['Colors, for $1,200.', 'Colors, for 1,200 dollars.'],
]) test(written, () => assert.strictEqual(clean(written), spoken));
