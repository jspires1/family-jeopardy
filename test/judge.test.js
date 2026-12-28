// The answer checker. When a call in a real game was wrong, add it here first, then fix judge.js.
const test = require('node:test'), assert = require('node:assert');
const { grade } = require('../judge');

const CASES = { // answer: { verdict: [things players say] }
  'Pea plants': { yes: ['peas', 'what are peas', 'pea plants'], close: ['plants'] },
  Peas: { yes: ['the pea'] },
  Wolf: { yes: ['wolves'] }, Goose: { yes: ['geese'] }, Cherry: { yes: ['cherries'] }, Dog: { yes: ['dogs'] }, Volcanoes: { yes: ['volcano'] },
  'John Quincy Adams': { yes: ['John Quincy Adams', 'who is john quincy adams'], close: ['John Adams'] },
  'John Adams': { close: ['John Quincy Adams'] },
  'Mississippi River': { yes: ['Mississippi', 'missisippi'], close: ['river'] },
  'The Nile River': { yes: ['Nile'] }, 'Apple Inc.': { yes: ['Apple'] },
  'The Dead Sea': { yes: ['Dead Sea'] },
  Red: { yes: ['red', 'read'], no: ['rod', 'blue'] }, Blue: { yes: ['what is blew'] },
  'Leonardo da Vinci': { yes: ['davinci', 'devinci', 'da vinci', 'Leonardo Da Vinci'] },
  'George Washington': { yes: ['Washington', 'washing ton'] }, 'Carl Sagan': { yes: ['Sagan'] },
  'George W. Bush': { yes: ['George Bush'] },
  'The Great Wall of China': { yes: ['Great Wall'] },
  'Martin Luther King Jr.': { yes: ['Martin Luther King'], close: ['Martin Luther'] },
  'Statue of Liberty': { close: ['statue'] },
  'Seven (7)': { yes: ['7', 'seven'] }, 'Fir / Fur': { yes: ['fur', 'fir'] },
  'John Keats': { no: ['cat'] }, 'Honeybee': { yes: ['honey bee'] }, Texas: { yes: ['Texas'] },
};
for (const [answer, byVerdict] of Object.entries(CASES)) for (const [want, said] of Object.entries(byVerdict)) for (const s of said) {
  test(`"${s}" for "${answer}" is ${want}`, () => assert.strictEqual(grade([s], answer), want));
}
test('any of several things the phone may have heard can be right', () => assert.strictEqual(grade(['bread', 'red'], 'Red'), 'yes'));
test('silence is wrong', () => assert.strictEqual(grade([''], 'Red'), 'no'));
test('background noise is ignored unless it is the answer', () => {
  const { isNoise } = require('../stt');
  assert.ok(isNoise('Thank you.', 'Red')); assert.ok(isNoise('you')); assert.ok(isNoise('', 'Red'));
  assert.ok(!isNoise('Thank you.', 'Thank you')); assert.ok(!isNoise('Red', 'Red'));
});
