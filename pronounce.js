// Fixes for words the voice engine says wrong. It can't tell "read" (reed) from "read" (red), or
// "live" (liv) from "live" (lyve), so we respell them from the words around them before it reads the text.
// Only what's spoken changes; the clue on screen stays as written.

const PRONOUN = 'i|you|we|they|to|can|could|will|would|shall|should|must|might|may|please|cannot|let\'s|don\'t|didn\'t|doesn\'t|do|does|did|can\'t|won\'t|wouldn\'t|couldn\'t|shouldn\'t|learn|learned|learning|love|loves|like|likes';
// nouns that come after the adjective "live" (lyve): live TV, live audience, ...
const LIVE_ADJ_NEXT = 'tv|television|music|audience|audiences|album|albums|action|broadcast|broadcasts|show|shows|performance|performances|concert|concerts|wire|wires|stream|streams|streaming|bait|ammo|ammunition|coverage|studio|event|events|recording|recordings|version|versions|feed|telecast|radio|sketch|comedy|theater|theatre|band|bands|animals?|lobsters?|oak|grenade|round|rounds|shot|shots|chat|vocals?|set|sets|appearance|debut|premiere|cam|camera|video|game|games|sports|news|footage|aid|from|on air|in concert|at the|at madison';

function fixRead(text) {
  // "read" right after a pronoun, "to", or a helper like "can" / "will" / "didn't" is present tense (reed);
  // at the start of a sentence it's an instruction (reed). Anywhere else ("has read", "the bear read") it's the past (red).
  return text.replace(/(^|[.!?:;"“(]\s*|\b([\w']+)\s+)(read)\b(?![-'])/gi, (m, pre, prev, w) => {
    if (prev === undefined) return m;                                       // start of a sentence: "Read the..."
    if (new RegExp(`^(${PRONOUN})$`, 'i').test(prev)) return m;
    return pre + (w[0] === 'R' ? 'Red' : 'red');
  });
}

function fixLive(text) {
  return text
    .replace(new RegExp(`\\b(live)(\\s+(?:${LIVE_ADJ_NEXT})\\b)`, 'gi'), (m, w, rest) => (w[0] === 'L' ? 'Lyve' : 'lyve') + rest) // adjective: live TV
    .replace(/\b(go|goes|went|gone|going|aired|played|performed|broadcast|shown|sung|streamed|recorded|off)\s+live\b/gi, (m, a) => `${a} lyve`) // "went live", "walked off live"
    .replace(/\blive(-action|-streamed|-stream|-blogged)\b/gi, (m, s) => 'lyve' + s)
    .replace(/\blive\b(?!-)/gi, w => (w[0] === 'L' ? 'Liv' : 'liv'))        // otherwise it's the verb: toys live, we all live on
    .replace(/\blives\b(?=\s+(?:in|on|at|with|near|under|inside|alongside|among|together|here|there|by|off)\b)/gi, w => (w[0] === 'L' ? 'Livs' : 'livs'));
}

function fixOthers(text) {
  return text
    .replace(/\btear(s|ing)?(\s+(?:down|up|apart|off|open|out|into|through|away|loose|it|them|the|a|his|her|their)\b)/gi, (m, s = '', rest) => 'tair' + s + rest)
    .replace(/\blead(\s+(?:pipe|pipes|paint|poisoning|pencil|pencils|balloon|weight|weights|bullet|bullets|shot|ore|crystal|apron|foot)\b)/gi, (m, rest) => 'led' + rest)
    .replace(/\bclose(\s+(?:the|a|an|his|her|their|its|your|my|our|down|up|off|out|shop|ranks)\b)/gi, (m, rest) => 'cloze' + rest);
}

// A run of underscores is a blank to fill in: "Three ___ to the wind" -> "Three blank to the wind"
const fixBlanks = text => text.replace(/_{2,}/g, ' blank ').replace(/(\w)\s+blank\s+(?=[,.!?;:])/g, '$1 blank').replace(/\s{2,}/g, ' ');

const pronounce = t => fixOthers(fixLive(fixRead(fixBlanks(String(t)))));
module.exports = { pronounce };
