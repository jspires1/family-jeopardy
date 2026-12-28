// Auto-host judging: is what the player said (or typed) close enough to the clue's answer?
// Lenient like a friendly host: ignores "what is", "the", punctuation, accents, small spelling or
// speech-to-text slips, and accepts a last name alone ("Sagan" for "Carl Sagan"). Players can overrule.

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'at', 'by', 'with', 'from',
  'um', 'uh', 'er', 'like', 'i', 'think', 'its', 'it', 'is', 'that', 'thats', 'maybe', 'oh', 'hmm', 'okay', 'ok', 'so']);

const NUMS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };

// One form for singular and plural, so "peas" = "pea", "wolves" = "wolf", "dogs" = "dog" (both sides get the same treatment)
const IRREG = { geese: 'goose', mice: 'mouse', teeth: 'tooth', feet: 'foot', men: 'man', women: 'woman', children: 'child', oxen: 'ox',
  wolves: 'wolf', knives: 'knife', leaves: 'leaf', lives: 'life', halves: 'half', calves: 'calf', loaves: 'loaf', thieves: 'thief',
  wives: 'wife', elves: 'elf', shelves: 'shelf', scarves: 'scarf', hooves: 'hoof', cacti: 'cactus', fungi: 'fungus', dice: 'die', people: 'person' };
function sing(w) {
  if (w.length < 4 || /^\d+$/.test(w)) return w;
  if (IRREG[w]) return IRREG[w];
  if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';             // cherries
  if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);              // boxes, dishes, glasses
  if (/oes$/.test(w)) return w.slice(0, -2);                                   // potatoes, volcanoes
  if (/s$/.test(w) && !/(ss|us|is|os|[^e]as)$/.test(w)) return w.slice(0, -1); // dogs, peas (but not glass, venus, paris, texas)
  return w;
}
// Words that only say what kind of thing it is: "the Mississippi" for the Mississippi River, "peas" for pea plants
const GENERIC = new Set(['river', 'ocean', 'sea', 'lake', 'plant', 'tree', 'inc', 'corp', 'corporation', 'company', 'co', 'ltd', 'llc', 'band', 'desert', 'dynasty', 'family']);

function norm(s) {
  let t = String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/(\d),(\d)/g, '$1$2').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // "what is ...", "who are ...", "what's ..." and friends, possibly said twice
  for (let k = 0; k < 2; k++) t = t.replace(/^(um |uh |er |oh )*(what|who|where|when|which|how)( s| is| are| was| were| re)? /, '').replace(/^(whats|whos|wheres) /, '');
  t = t.replace(/^(the|a|an) /, '').replace(/\b(\w+)\b/g, w => (w in NUMS ? String(NUMS[w]) : w));
  return t.trim();
}

// Every accepted form of an answer: "Nineteen Eighty-Four (1984)" -> both; "Fir / Fur" -> each; "X or Y" -> each.
function variants(answer) {
  const a = String(answer || '');
  const out = new Set([a.replace(/\(.*?\)/g, ' ')]);
  for (const m of a.matchAll(/\((.*?)\)/g)) out.add(m[1].replace(/^or /i, ''));
  for (const v of [...out]) for (const part of v.split(/\s*\/\s*|\s+or\s+/i)) out.add(part);
  return [...out].map(norm).filter(Boolean);
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// Rough "sounds like" key, for speech-to-text picking the wrong spelling of the right sound
// ("read" for "red", "blew" for "blue", "nite" for "night"): spell consonant sounds one way, drop silent letters,
// and keep only whether each vowel sound is "front" (e, ea, i, igh) or "back" (o, u, ew, oo), so "rod" isn't "red".
function sound(w) {
  if (/^\d+$/.test(w)) return w;
  let t = w.replace(/^kn|^gn|^pn|^wr/, m => m[1]).replace(/^x/, 's').replace(/ph/g, 'f').replace(/gh(?![aeiou])/g, '').replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's').replace(/[cq]/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's').replace(/dg/g, 'j').replace(/th/g, '0')
    .replace(/sh|ti(?=[ao])/g, 'X').replace(/mb$/, 'm').replace(/(?<=.)h/g, '');
  t = t.replace(/ew|ue|oo|ou|ow|oa|[ou]+/g, 'U').replace(/[aeiy]+/g, 'E').replace(/(?<=[^EU])E$/, '').replace(/(.)\1+/g, '$1');
  return t;
}
const soundsAlike = (a, b) => { const x = sound(a), y = sound(b); return x.length >= 3 && x === y && Math.abs(a.length - b.length) <= 2; };
const close = (a, b) => a === b || sing(a) === sing(b) || (Math.min(a.length, b.length) >= 4 && lev(a, b) <= (Math.max(a.length, b.length) >= 8 ? 2 : 1)) || soundsAlike(a, b);
const words = s => s.split(' ').filter(w => w && !STOP.has(w));

function matchOne(r, v) {
  if (!r || !v) return false;
  if (r === v) return true;
  const rs = r.replace(/ /g, ''), vs = v.replace(/ /g, '');   // "spider man" vs "spiderman"
  if (rs === vs) return true;
  if (vs.length >= 5 && 1 - lev(rs, vs) / Math.max(rs.length, vs.length) >= 0.8) return true;
  const rw = words(r), vw = words(v);
  if (!vw.length || !rw.length) return false;
  const hit = (w, list) => list.some(x => close(w, x));
  const covered = vw.filter(w => hit(w, rw)).length / vw.length;    // how much of the answer they said
  const relevant = rw.filter(w => hit(w, vw)).length / rw.length;   // how much of what they said is the answer
  // a name with its middle left out ("John Adams" for John Quincy Adams) may be someone else: ask, don't accept
  const skippedMiddle = vw.length >= 3 && hit(vw[0], rw) && hit(vw[vw.length - 1], rw) && vw.slice(1, -1).some(w => w.length >= 3 && !hit(w, rw));
  if (covered >= 0.6 && relevant >= 0.7 && !skippedMiddle) return true;
  // all of the answer except words like "river" or "plants"
  const generic = w => GENERIC.has(sing(w)), core = vw.filter(w => !generic(w));
  if (core.length && core.length < vw.length && core.join('').length >= 3 && core.every(w => rw.some(x => x === w || sing(x) === sing(w) || soundsAlike(x, w) || (w.length >= 6 && close(x, w)))) && rw.every(w => hit(w, core) || generic(w))) return true;
  // a last name alone for a person, or the key word of a short title ("Tordesillas"): the answer's last word, at least 4 letters
  const last = vw[vw.length - 1];
  if (vw.length <= 3 && !GENERIC.has(sing(last)) && last.length >= 4 && (rw.length === 1 ? rw[0].length >= 4 && close(rw[0], last) : close(rw.join(''), last))) return true; // "washing ton"
  // the end of a name said as one word or in pieces: "davinci" / "da vinci" for Leonardo da Vinci, "vangogh" for Vincent van Gogh
  const said = rw.join('');
  for (let k = 2; k <= Math.min(3, vw.length - 1); k++) { const tail = vw.slice(-k).join(''); if (tail.length >= 5 && close(said, tail)) return true; }
  return false;
}

// Partly right: they said some of the answer's key words ("Adams" family, one of four states, half a title),
// or something spelled much like it. The host asks them to be more specific instead of ruling right away.
function closeOne(r, v) {
  if (!r || !v) return false;
  const rs = r.replace(/ /g, ''), vs = v.replace(/ /g, '');
  if (vs.length >= 5 && 1 - lev(rs, vs) / Math.max(rs.length, vs.length) >= 0.6) return true;
  const rw = words(r), vw = words(v);
  if (!vw.length || !rw.length) return false;
  const hit = (w, list) => list.some(x => close(w, x));
  const covered = vw.filter(w => hit(w, rw)).length / vw.length, relevant = rw.filter(w => hit(w, vw)).length / rw.length;
  return covered > 0 && relevant >= 0.5;
}

const list = rs => (Array.isArray(rs) ? rs : [rs]).map(norm).filter(Boolean);
// responses: what the phone heard (speech recognition can give a few guesses), or what they typed
function judge(responses, answer) {
  const vs = variants(answer);
  return list(responses).some(r => vs.some(v => matchOne(r, v)));
}
// 'yes' | 'close' | 'no'
function grade(responses, answer) {
  if (judge(responses, answer)) return 'yes';
  const vs = variants(answer);
  return list(responses).some(r => vs.some(v => closeOne(r, v))) ? 'close' : 'no';
}

module.exports = { judge, grade, norm, variants };
