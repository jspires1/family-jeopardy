// Family Jeopardy server: static pages + WebSocket game state.
// Answers are only ever sent to the host connection (localhost only by default).
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const GAMES_DIR = path.join(__dirname, 'games');
const IMAGES_DIR = path.join(GAMES_DIR, 'images');
const ARCHIVE_DIR = path.join(GAMES_DIR, 'archive'); // played games go here so they leave the list (and are never repeated)
const PUBLIC = path.join(__dirname, 'public');
const HOST_ANYWHERE = process.env.HOST_ANYWHERE === '1';
const EARLY_MS = 250;           // buzzing before the buzzers open locks you out this long (like the real show)
// Fair buzzing: each phone times the player's reaction (from the moment red appeared on THAT phone to the tap).
// After the first buzz arrives, the server waits only as long as a phone that hasn't buzzed yet would need
// to deliver a FASTER reaction (based on each phone's measured Wi-Fi delay), then the fastest reaction wins.
// If everyone who can buzz already has, it decides immediately. Never waits longer than this:
const BUZZ_WINDOW_MS = 250;
const RTT_DEFAULT = 150;        // assumed Wi-Fi round trip for a phone we haven't measured yet (ms)
const RTT_MARGIN = 25;          // small safety margin on top of the measured delay (ms)

// ---------- network ----------
function lanIp() {
  if (process.env.JOIN_IP) return process.env.JOIN_IP;
  // Skip virtual/hotspot adapters (WSL, Hyper-V, "Local Area Connection*", VPNs); prefer real Wi-Fi / Ethernet.
  const bad = /vethernet|wsl|virtual|vmware|vbox|hyper-v|local area connection|bluetooth|tailscale|vpn/i;
  const all = Object.entries(os.networkInterfaces())
    .filter(([n]) => !bad.test(n))
    .flatMap(([, v]) => v).filter(i => i.family === 'IPv4' && !i.internal);
  const pref = all.find(i => /^192\.168\./.test(i.address)) || all.find(i => /^10\./.test(i.address)) || all[0];
  return pref ? pref.address : 'localhost';
}
const JOIN_URL = `http://${lanIp()}:${PORT}/`;

// ---------- game state ----------
let game = null, gameFile = null, gameError = null, gameArchived = false, archivedAs = null;
let phase = 'lobby';            // lobby | board | dd | ddwager | clue | open | answering | reveal | fj-cat | fj-clue | fj-reveal | final
let cur = null;                 // {c, i} in the current round's board
let buzzKey = null, buzzName = null;
let ddWager = null;             // set while a Daily Double is being answered
let control = null;             // entity that picks the next clue
let locked = new Set();         // entity keys that already tried this clue
const players = new Map();      // id -> {id,name,team,on}
const teamNames = new Map();    // lowercase -> display
const scores = new Map();       // entity key -> score
const kicked = new Set();       // player ids removed by the host
const earlyUntil = new Map();   // player id -> time their early-buzz lockout ends
let showJoin = true;            // big join/QR screen on the TV
let fj = null;                  // Final Jeopardy state
let fx = { n: 0, type: null };  // last sound effect for the TV to play
let undoStack = [];             // snapshots before each host action
let openId = 0, openAt = 0;     // each time buzzers open: a new id (phones restart their reaction timer) and the time
let pending = null;             // buzz race in progress: {list: [{key, name, rt}], first, timer}
let buzzTimes = [];             // the last decided buzz race, fastest first (shown to host, TV and phones)
let fjSaved = null;             // Final Jeopardy that was cancelled, so Undo can bring back its wagers/answers
let gamesCache = null;          // game list (reading 30+ files on every update would slow buzzers down)

function readGame(file) {
  return JSON.parse(fs.readFileSync(path.join(GAMES_DIR, path.basename(file)), 'utf8').replace(/^\uFEFF/, ''));
}
const games = () => gamesCache || (gamesCache = listGames());
function listGames() {
  return fs.readdirSync(GAMES_DIR).filter(f => f.endsWith('.json')).sort().map(file => {
    let title = file, adult = false; try { const g = readGame(file); title = g.title || file; adult = !!g.adult; } catch { title = file + ' (has an error)'; }
    return { file, title, adult };
  });
}

// One board of categories. base = value step (200 for Jeopardy, 400 for Double Jeopardy).
function parseBoard(cats, base, ddCount, label) {
  if (!Array.isArray(cats) || !cats.length) throw new Error(`${label}: "categories" must be a non-empty list`);
  const board = cats.map((c, ci) => {
    if (!c.name || !Array.isArray(c.clues)) throw new Error(`${label} category ${ci + 1} needs a "name" and a "clues" list`);
    return {
      name: String(c.name),
      clues: c.clues.map((x, i) => {
        if ((!x.clue && !x.image) || !x.answer) throw new Error(`"${c.name}" clue ${i + 1} needs "clue" (or "image") and "answer"`);
        return { value: Number(x.value) || (i + 1) * base, clue: String(x.clue || ''), answer: String(x.answer), image: x.image ? String(x.image) : null, dd: !!x.dailyDouble, used: false };
      }),
    };
  });
  // Daily Doubles: clues marked "dailyDouble": true, otherwise hide some at random
  // (never in the top row, and never two in the same category).
  if (!board.some(c => c.clues.some(q => q.dd))) {
    const cols = board.map((c, ci) => ci).filter(ci => board[ci].clues.length > 1);
    for (let k = 0; k < ddCount && cols.length; k++) {
      const ci = cols.splice(Math.floor(Math.random() * cols.length), 1)[0];
      const rows = board[ci].clues.length - 1;
      board[ci].clues[1 + Math.floor(Math.random() * rows)].dd = true;
    }
  }
  return board;
}

function loadGame(file) {
  try {
    const raw = readGame(file);
    const f = raw.final;
    if (f && ((!f.clue && !f.image) || !f.answer)) throw new Error('"final" needs "clue" and "answer"');
    const rounds = [{ name: 'Jeopardy!', categories: parseBoard(raw.categories, 200, raw.dailyDoubles ?? 1, 'Round 1') }];
    if (raw.double) rounds.push({ name: 'Double Jeopardy!', categories: parseBoard(raw.double.categories, 400, raw.double.dailyDoubles ?? 2, 'Double Jeopardy') });
    game = {
      title: raw.title || 'Jeopardy!', rounds, round: 0,
      final: f ? { category: String(f.category || 'Final Jeopardy'), clue: String(f.clue || ''), answer: String(f.answer), image: f.image ? String(f.image) : null, seconds: Number(f.seconds) || 30 } : null,
    };
    gameFile = path.basename(file); gameError = null; gameArchived = false;
    scores.clear(); closeClue(); control = null; fj = null; fjSaved = null; showJoin = true; undoStack = [];
    phase = 'board';
  } catch (e) {
    gameError = `Could not load ${file}: ${e.message}`;
  }
}

// "Mark as played": move the loaded game into games/archive/ (it stays on screen until you load another one),
// then rewrite games/used-answers.txt, the list new clues are checked against.
function archiveGame() {
  if (!gameFile || gameArchived) return;
  try {
    const src = path.join(GAMES_DIR, gameFile);
    if (!fs.existsSync(src)) throw new Error('the file is not in games/ any more');
    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    let dest = path.join(ARCHIVE_DIR, gameFile);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(ARCHIVE_DIR, gameFile.replace(/\.json$/, `-${n}.json`));
    fs.renameSync(src, dest);
    archivedAs = dest; gameArchived = true; gamesCache = null;
    console.log(`Marked as played: ${gameFile} -> games/archive/${path.basename(dest)}`);
    try { const r = require('./tools/repeats.js'); r.writeUsedList(r.readGames()); } catch (e) { console.error('used-answers.txt not updated:', e.message); }
  } catch (e) { gameError = `Could not archive ${gameFile}: ${e.message}`; }
}

// Undo "Mark as played" for the game that is still loaded: move it back into games/.
function unarchiveGame() {
  if (!gameArchived || !archivedAs) return;
  try {
    const back = path.join(GAMES_DIR, gameFile);
    if (fs.existsSync(back)) throw new Error('a game with that file name is already in games/');
    fs.renameSync(archivedAs, back);
    gameArchived = false; archivedAs = null; gamesCache = null;
    console.log(`Un-archived: ${gameFile} is back in games/`);
    try { const r = require('./tools/repeats.js'); r.writeUsedList(r.readGames()); } catch (e) { console.error('used-answers.txt not updated:', e.message); }
  } catch (e) { gameError = `Could not un-archive ${gameFile}: ${e.message}`; }
}

const board = () => (game ? game.rounds[game.round].categories : []);
const entKey = p => (p.team ? 't:' + p.team.toLowerCase() : 'p:' + p.id);
const curClue = () => (cur && game ? board()[cur.c].clues[cur.i] : null);
const maxValue = () => (game ? Math.max(0, ...board().flatMap(c => c.clues.map(q => q.value))) : 1000);
const roundDone = () => !!game && board().every(c => c.clues.every(q => q.used));
const sfx = type => { fx = { n: fx.n + 1, type }; };
const imgUrl = s => (!s ? null : /^https?:\/\//.test(s) ? s : '/img/' + encodeURIComponent(path.basename(s)));

function entities() {
  const m = new Map();
  for (const p of players.values()) {
    const k = entKey(p);
    if (!m.has(k)) m.set(k, { key: k, name: p.team || p.name, team: !!p.team, members: [], score: scores.get(k) || 0 });
    m.get(k).members.push({ name: p.name, on: p.on });
  }
  return [...m.values()];
}

const ddMaxFor = key => Math.max(scores.get(key) || 0, maxValue());   // Daily Double: score or top board value
const fjMaxFor = key => Math.max(0, scores.get(key) || 0);               // Final: up to your score
const inFinal = () => ['fj-cat', 'fj-clue', 'fj-reveal', 'final'].includes(phase);

function finalState(ents) {
  if (!inFinal() || !fj || !game.final) return null;
  const name = k => (ents.find(e => e.key === k) || { name: '(left)' }).name;
  const allJudged = ents.length > 0 && ents.every(e => fj.judged.has(e.key));
  return {
    cat: game.final.category,
    clue: phase === 'fj-cat' ? null : game.final.clue,
    image: phase === 'fj-cat' ? null : imgUrl(game.final.image),
    ends: fj.ends, now: Date.now(), seconds: game.final.seconds,
    wagered: [...fj.wagers.keys()], answered: [...fj.answers.keys()],
    // the player currently spotlighted on the TV: answer once shown, wager + result once judged
    spot: fj.spot ? {
      key: fj.spot, name: name(fj.spot), answer: fj.answers.get(fj.spot) || '',
      judged: fj.judged.has(fj.spot), correct: fj.judged.get(fj.spot) ?? null,
      wager: fj.judged.has(fj.spot) ? fj.wagers.get(fj.spot) || 0 : null,
      score: fj.judged.has(fj.spot) ? scores.get(fj.spot) || 0 : null,
    } : null,
    answer: phase === 'final' || allJudged ? game.final.answer : null,
  };
}

function publicState() {
  const x = curClue(), ents = entities(), done = roundDone(), lastRound = !game || game.round === game.rounds.length - 1;
  const hidden = ['dd', 'ddwager'].includes(phase);
  return {
    phase, title: game && game.title, joinUrl: JOIN_URL, showJoin, fx,
    sound: [...clients].some(c => c.role === 'tv' && c.sound), // has a TV page turned its sound on?
    round: game ? game.round : 0, roundName: game ? game.rounds[game.round].name : '', rounds: game ? game.rounds.length : 1,
    cats: board().map(c => ({ name: c.name, cells: c.clues.map(q => ({ v: q.value, used: q.used })) })),
    over: (done && phase === 'board' && lastRound && !game.final) || phase === 'final',
    finalNext: done && phase === 'board' && lastRound && !!game.final,
    doubleNext: done && phase === 'board' && !lastRound,
    cur: x ? { c: cur.c, i: cur.i, cat: board()[cur.c].name, value: x.value, clue: hidden ? '' : x.clue, image: hidden ? null : imgUrl(x.image) } : null,
    answer: x && phase === 'reveal' ? x.answer : null,
    dd: !!x && x.dd, wager: ddWager, ddMax: phase === 'ddwager' && buzzKey ? ddMaxFor(buzzKey) : null,
    ents, buzz: buzzKey, buzzName, locked: [...locked], control, openId, buzzTimes,
    teams: [...teamNames.values()],
    fj: finalState(ents),
  };
}

function viewFor(client, base) {
  const s = { ...base };
  if (client.role === 'host') {
    const x = curClue();
    s.host = {
      answer: x ? x.answer : null, clue: x ? x.clue : null, image: x ? imgUrl(x.image) : null,
      games: games(), gameFile, gameTitle: game ? game.title : null, archived: gameArchived, error: gameError, maxWager: maxValue(),
      ddCells: board().flatMap((c, ci) => c.clues.map((q, i) => (q.dd ? `${ci}-${i}` : null)).filter(Boolean)),
      players: [...players.values()],
      hasFinal: !!(game && game.final), hasDouble: !!(game && game.rounds.length > 1 && game.round === 0),
      final: game && game.final ? { ...game.final, image: imgUrl(game.final.image) } : null,
      fjAll: fj ? s.ents.map(e => ({ key: e.key, name: e.name, score: e.score, start: fj.start.get(e.key) ?? 0, shown: fj.shown.has(e.key), spot: fj.spot === e.key, wager: fj.wagers.has(e.key) ? fj.wagers.get(e.key) : null, answer: fj.answers.get(e.key) ?? null, judged: fj.judged.has(e.key) ? fj.judged.get(e.key) : null })) : [],
      undo: undoStack.length ? undoStack[undoStack.length - 1].label : null,
    };
  }
  if (client.role === 'player') {
    const p = players.get(client.id);
    s.me = p ? { id: p.id, name: p.name, team: p.team, key: entKey(p) } : null;
    if (p && fj) {
      const k = entKey(p);
      s.me.fjWager = fj.wagers.has(k) ? fj.wagers.get(k) : null;
      s.me.fjAnswer = fj.answers.get(k) ?? null;
      s.me.fjMax = fjMaxFor(k);
    }
  }
  return JSON.stringify(s);
}

const clients = new Set();
let queued = false;
function broadcast() {
  if (queued) return; queued = true;
  setImmediate(() => {
    queued = false; const base = publicState();
    // phones first (they're racing to buzz), then the TV and host
    const order = [...clients].sort((a, b) => (a.role === 'player' ? 0 : 1) - (b.role === 'player' ? 0 : 1));
    for (const c of order) if (c.ws.readyState === 1) c.ws.send(viewFor(c, base));
  });
}

// ---------- undo ----------
// Everything the host can change (not players joining or typing). Player-submitted Final Jeopardy
// wagers/answers are kept when undoing, so undoing a host click never erases what phones sent.
function snapshot(label) {
  return {
    label, phase, cur, buzzKey, buzzName, ddWager, control, showJoin, locked: [...locked], scores: [...scores],
    round: game ? game.round : 0,
    used: game ? game.rounds.map(r => r.categories.map(c => c.clues.map(q => q.used))) : null,
    fj: fj ? { judged: [...fj.judged], shown: [...fj.shown], spot: fj.spot, ends: fj.ends, start: [...fj.start] } : null,
  };
}
const stateKey = () => JSON.stringify(snapshot(''));
function restore(s) {
  ({ phase, cur, buzzKey, buzzName, ddWager, control, showJoin } = s);
  locked = new Set(s.locked); scores.clear(); for (const [k, v] of s.scores) scores.set(k, v);
  if (game && s.used) { game.round = s.round; game.rounds.forEach((r, ri) => r.categories.forEach((c, ci) => c.clues.forEach((q, i) => { q.used = s.used[ri][ci][i]; }))); }
  if (s.fj) {
    const keep = fj || fjSaved || { wagers: new Map(), answers: new Map() };
    fj = { wagers: keep.wagers, answers: keep.answers, judged: new Map(s.fj.judged), shown: new Set(s.fj.shown), spot: s.fj.spot, ends: s.fj.ends, start: new Map(s.fj.start) };
  } else fj = null;
  const keys = new Set(entities().map(e => e.key));
  if (buzzKey && !keys.has(buzzKey)) { buzzKey = buzzName = null; ddWager = null; if (['answering', 'ddwager'].includes(phase)) phase = cur && curClue().dd ? 'dd' : 'open'; }
  if (control && !keys.has(control)) control = null;
  dropPending(); if (phase === 'open') openBuzzers();
  sfx('stop');
}

// ---------- actions ----------
function closeClue() { phase = 'board'; cur = null; buzzKey = buzzName = null; ddWager = null; locked = new Set(); dropPending(); buzzTimes = []; }
function openBuzzers() { phase = 'open'; openId++; openAt = Date.now(); dropPending(); }
function dropPending() { if (pending) clearTimeout(pending.timer); pending = null; }
// Worst recent Wi-Fi round trip for any online phone on this player/team.
function rttOf(key) {
  let worst = -1;
  for (const c of clients) {
    const p = c.role === 'player' && players.get(c.id);
    if (p && entKey(p) === key && c.ws.rtts && c.ws.rtts.length) worst = Math.max(worst, ...c.ws.rtts);
  }
  return worst < 0 ? RTT_DEFAULT : worst;
}
// Decide as soon as nobody who hasn't buzzed yet could still beat the best reaction so far.
function scheduleDecision() {
  const best = Math.min(...pending.list.map(b => b.rt));
  const waiting = entities().filter(e => canStillBuzz(e) && !pending.list.some(b => b.key === e.key));
  // a phone still to be heard from would have tapped at openAt + (its delay) + (a faster reaction), arriving a round trip after "open"
  const at = waiting.length ? Math.min(pending.first + BUZZ_WINDOW_MS, openAt + best + Math.max(...waiting.map(e => rttOf(e.key))) + RTT_MARGIN) : 0;
  clearTimeout(pending.timer);
  pending.timer = setTimeout(decideBuzz, Math.max(0, at - Date.now()));
}
// An entity counts as "still able to buzz" only if someone on it is online and it hasn't tried yet.
const canStillBuzz = e => !locked.has(e.key) && e.members.some(m => m.on);
function decideBuzz() {
  const list = pending && pending.list; dropPending();
  if (!list || phase !== 'open') return;
  const keys = new Set(entities().map(e => e.key));
  const ok = list.filter(b => keys.has(b.key) && !locked.has(b.key)).sort((a, b) => a.rt - b.rt);
  if (!ok.length) return;
  buzzTimes = ok.map(b => ({ key: b.key, name: b.name, rt: Math.round(b.rt) }));
  buzzKey = ok[0].key; buzzName = ok[0].name; phase = 'answering'; sfx('buzz');
  broadcast();
}

const TEAM_NAMES = ['Team Tinsel', 'Team Eggnog', 'Team Mistletoe', 'Team Fruitcake', 'Team Jingle', 'Team Snowball', 'Team Krampus', 'Team Grinch'];
function assignTeam(p, team) {
  team = String(team || '').trim().slice(0, 20);
  if (team) { const l = team.toLowerCase(); if (!teamNames.has(l)) teamNames.set(l, team); team = teamNames.get(l); }
  if (team === p.team) { p.hostSet = true; return; }
  if (!p.team) scores.delete(entKey(p));       // a solo score doesn't follow you onto a team
  p.team = team; p.hostSet = true;
  if (buzzKey && !entities().some(e => e.key === buzzKey)) { buzzKey = buzzName = null; if (phase === 'answering') phase = 'open'; }
  if (control && !entities().some(e => e.key === control)) control = null;
}
function pruneScores() { // a team (or solo player) that no longer exists shouldn't leave a score for a newcomer to inherit
  const keys = new Set([...players.values()].map(entKey));
  for (const k of [...scores.keys()]) if (!keys.has(k)) scores.delete(k);
}
function tidyTeams() { // forget team names nobody is on anymore (phones show these as suggestions)
  pruneScores();
  const used = new Set([...players.values()].map(p => p.team.toLowerCase()).filter(Boolean));
  for (const l of [...teamNames.keys()]) if (!used.has(l)) teamNames.delete(l);
}

function removePlayer(id) {
  const p = players.get(id); if (!p) return;
  players.delete(id); kicked.add(id);
  pruneScores();
  for (const c of clients) if (c.role === 'player' && c.id === id) { c.ws.send('{"kicked":1}'); clients.delete(c); }
  // if whoever was answering is gone, give the clue back
  if (buzzKey && !entities().some(e => e.key === buzzKey)) {
    buzzKey = buzzName = null;
    if (ddWager !== null || phase === 'ddwager') { ddWager = null; phase = 'dd'; } else if (phase === 'answering') openBuzzers();
  }
  if (control && !entities().some(e => e.key === control)) control = null;
}

const name = k => (entities().find(e => e.key === k) || { name: '?' }).name;
const amt = () => { const x = curClue(); return x ? (ddWager ?? x.value) : 0; };

// Host actions. `label` (if present) makes the action undoable and describes it on the Undo button.
const hostActions = {
  load: { run: m => { gamesCache = null; loadGame(m.file); } },
  archive: { run: () => archiveGame() },
  unarchive: { run: () => unarchiveGame() },
  select: { label: m => `pick ${board()[m.c]?.name} $${board()[m.c]?.clues[m.i]?.value}`, run: m => {
    if (phase !== 'board' || !game) return;
    const q = board()[m.c]?.clues[m.i];
    if (!q || q.used) return;
    showJoin = false;
    q.used = true; cur = { c: m.c, i: m.i }; locked = new Set(); buzzKey = buzzName = null; ddWager = null; buzzTimes = []; dropPending();
    phase = q.dd ? 'dd' : 'clue';
    if (q.dd) sfx('dd');
  } },
  // Daily Double: host picks who plays; their phone then asks for the wager (host can also type it in).
  ddAsk: { label: () => 'Daily Double player', run: m => {
    if (phase !== 'dd' && phase !== 'ddwager') return;
    const e = entities().find(x => x.key === m.key); if (!e) return;
    buzzKey = e.key; buzzName = e.name; phase = 'ddwager';
  } },
  ddStart: { label: () => 'Daily Double wager', run: m => {
    if (phase !== 'dd' && phase !== 'ddwager') return;
    const e = entities().find(x => x.key === m.key); if (!e) return;
    ddWager = clamp(m.wager, ddMaxFor(e.key));
    buzzKey = e.key; buzzName = e.name; phase = 'answering';
  } },
  open: { label: () => 'open buzzers', run: () => { if (phase === 'clue') { openBuzzers(); sfx('open'); } } },
  // throw out a buzz with no penalty (someone hit it by accident) and reopen the buzzers
  clearBuzz: { label: () => `throw out ${buzzName}'s buzz`, run: () => {
    if (phase !== 'answering' || ddWager !== null) return;
    buzzKey = buzzName = null; openBuzzers();
  } },
  correct: { label: () => `${buzzName} correct (+$${amt()})`, run: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) + amt());
    control = buzzKey; phase = 'reveal'; sfx('correct');
  } },
  wrong: { label: () => `${buzzName} wrong (−$${amt()})`, run: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) - amt());
    sfx('wrong');
    if (ddWager !== null) { phase = 'reveal'; return; } // only the Daily Double player gets a shot
    locked.add(buzzKey); buzzKey = buzzName = null;
    if (entities().some(canStillBuzz)) openBuzzers(); else phase = 'reveal'; // offline players don't hold things up
  } },
  reveal: { label: () => 'show answer', run: () => {
    if (!['dd', 'ddwager', 'clue', 'open', 'answering'].includes(phase)) return;
    if (ddWager === null) buzzKey = buzzName = null;
    phase = 'reveal'; sfx('timeup');
  } },
  back: { label: () => 'back to board', run: () => { if (cur) closeClue(); } },
  adjust: { label: m => `${name(m.key)} ${m.delta > 0 ? '+' : '−'}$${Math.abs(m.delta)}`, run: m => { if (entities().some(e => e.key === m.key)) scores.set(m.key, (scores.get(m.key) || 0) + Number(m.delta || 0)); } },
  setControl: { label: m => `${name(m.key)} picks next`, run: m => { if (entities().some(e => e.key === m.key)) control = m.key; } },
  resetScores: { label: () => 'reset scores', run: () => { scores.clear(); control = null; } },
  nextRound: { label: () => 'start Double Jeopardy', run: () => {
    if (!game || game.round >= game.rounds.length - 1 || inFinal()) return;
    closeClue(); game.round++;
    // like the show, whoever is in last place picks first in Double Jeopardy
    const low = [...entities()].sort((a, b) => a.score - b.score)[0]; if (low) control = low.key;
    sfx('round');
  } },
  // Final Jeopardy
  fjStart: { label: () => 'start Final Jeopardy', run: () => {
    if (!game || !game.final || inFinal()) return;
    closeClue();
    fj = { wagers: new Map(), answers: new Map(), judged: new Map(), shown: new Set(), spot: null, ends: null,
           start: new Map(entities().map(e => [e.key, e.score])) }; // scores going in, for reveal order
    phase = 'fj-cat'; sfx('final');
  } },
  fjClue: { label: () => 'show Final Jeopardy clue', run: () => { if (phase === 'fj-cat') { phase = 'fj-clue'; fj.ends = Date.now() + game.final.seconds * 1000; sfx('think'); } } },
  fjReveal: { label: () => 'reveal answers', run: () => { if (phase === 'fj-clue') { phase = 'fj-reveal'; sfx('stop'); } } },
  fjShow: { label: m => `show ${name(m.key)}'s answer`, run: m => { if (phase === 'fj-reveal') { fj.spot = String(m.key); fj.shown.add(fj.spot); } } },
  fjJudge: { label: m => `${name(m.key)} ${m.correct ? 'correct' : 'wrong'} in Final`, run: m => {
    if (phase !== 'fj-reveal') return;
    const k = String(m.key), w = fj.wagers.get(k) || 0;
    if (fj.judged.has(k)) scores.set(k, (scores.get(k) || 0) - (fj.judged.get(k) ? w : -w)); // re-ruling: take back the old one
    scores.set(k, (scores.get(k) || 0) + (m.correct ? w : -w));
    fj.judged.set(k, !!m.correct); fj.shown.add(k); fj.spot = k;
    sfx(m.correct ? 'correct' : 'wrong');
  } },
  fjFinish: { label: () => 'finish game', run: () => { if (phase === 'fj-reveal') { phase = 'final'; sfx('win'); } } },
  fjCancel: { label: () => 'cancel Final Jeopardy', run: () => { if (inFinal()) { fjSaved = fj; fj = null; phase = 'board'; sfx('stop'); } } },
  undo: { run: () => { const s = undoStack.pop(); if (s) restore(s); } },
  toggleJoin: { run: () => { showJoin = !showJoin; } },
  kick: { run: m => removePlayer(String(m.id)) },
  // teams set by the host (random or by hand); these win over what the phone typed
  setTeam: { run: m => { const p = players.get(String(m.id)); if (p) assignTeam(p, m.team); tidyTeams(); } },
  randomTeams: { run: m => {
    const n = Math.max(2, Math.min(6, Math.round(Number(m.count) || 2)));
    const list = [...players.values()];
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    const names = TEAM_NAMES.slice().sort(() => Math.random() - 0.5).slice(0, n);
    scores.clear(); control = null;
    list.forEach((p, i) => assignTeam(p, names[i % n])); tidyTeams();
  } },
  removeTeam: { run: m => { const l = String(m.team || '').trim().toLowerCase(); if (!l) return; for (const p of players.values()) if (p.team.toLowerCase() === l) assignTeam(p, ''); tidyTeams(); } },
  allSolo: { run: () => { for (const p of players.values()) assignTeam(p, ''); tidyTeams(); } },
  clearPlayers: { run: () => { for (const id of [...players.keys()]) removePlayer(id); scores.clear(); teamNames.clear(); control = null; showJoin = true; undoStack = []; } },
};

function runHost(m) {
  const a = hostActions[m.t]; if (!a) return;
  if (!a.label) return a.run(m);
  const before = snapshot(a.label(m)), key = stateKey();
  a.run(m);
  if (stateKey() !== key) { undoStack.push(before); if (undoStack.length > 50) undoStack.shift(); } // only if something changed
}

const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));

function playerMsg(client, m) {
  const p = players.get(client.id); if (!p) return;
  const k = entKey(p);
  if (m.t === 'buzz') {
    if (phase === 'clue') { earlyUntil.set(p.id, Date.now() + EARLY_MS); return; } // too early: short lockout
    if (phase !== 'open' || locked.has(k) || (earlyUntil.get(p.id) || 0) > Date.now()) return;
    if (m.openId !== undefined && m.openId !== openId) return;      // a stale tap from an earlier opening
    const since = Date.now() - openAt;
    let rt = Number(m.rt); if (!(rt >= 0) || rt > since) rt = since; // no timer from the phone: use arrival time
    if (!pending) pending = { list: [], first: Date.now(), timer: null };
    const mine = pending.list.find(b => b.key === k);                // teammates: the team's fastest tap counts
    if (!mine) pending.list.push({ key: k, name: p.name, rt });
    else if (rt < mine.rt) { mine.rt = rt; mine.name = p.name; }
    scheduleDecision();
    return;
  } else if (m.t === 'rename') { // score and team stay the same
    const name = String(m.name || '').trim().slice(0, 20); if (!name) return;
    if (buzzKey === k && buzzName === p.name) buzzName = name;
    p.name = name;
  } else if (m.t === 'ddWager') {
    if (phase !== 'ddwager' || k !== buzzKey) return;
    ddWager = clamp(m.wager, ddMaxFor(k)); phase = 'answering';
  } else if (m.t === 'fjWager') {
    if (phase === 'fj-cat') fj.wagers.set(k, clamp(m.wager, fjMaxFor(k)));
  } else if (m.t === 'fjAnswer') {
    if (phase === 'fj-clue' && Date.now() <= fj.ends + 2000) fj.answers.set(k, String(m.answer || '').trim().slice(0, 120));
  }
}

function join(client, m) {
  const id = String(m.id || '').slice(0, 40); if (!id) return false;
  if (kicked.has(id)) { client.ws.send('{"kicked":1}'); return false; }
  const name = String(m.name || '').trim().slice(0, 20) || 'Player';
  let team = String(m.team || '').trim().slice(0, 20);
  if (team) { const l = team.toLowerCase(); if (!teamNames.has(l)) teamNames.set(l, team); team = teamNames.get(l); }
  const old = players.get(id);
  if (old && old.hostSet) team = old.team; // the host put them on a team: keep it when the phone reconnects
  players.set(id, { id, name, team, on: true, hostSet: !!(old && old.hostSet) });
  client.id = id;
  return true;
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' };
const isLocal = req => HOST_ANYWHERE || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

function sendFile(req, res, full) {
  const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', size = fs.statSync(full).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) { // videos (the keep-awake clip) are fetched in byte ranges, which iPhones require
    const start = range[1] ? +range[1] : 0, end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try { await handleHttp(req, res); }
  catch (e) { console.error('Request error (game keeps running):', e.message); try { res.writeHead(500); res.end('Error'); } catch {} }
});
async function handleHttp(req, res) {
  const url = new URL(req.url, 'http://x');
  let file = url.pathname;
  if (file === '/qr.svg') {
    const svg = await QRCode.toString(JOIN_URL, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(svg);
  }
  if (file === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (file === '/sounds.json') { // custom sound files in public/sounds/, by effect name
    const list = {};
    try { for (const f of fs.readdirSync(path.join(PUBLIC, 'sounds'))) { const m = /^([a-z]+)\.(mp3|wav|ogg|m4a)$/i.exec(f); if (m) list[m[1].toLowerCase()] = '/sounds/' + f; } } catch {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(list));
  }
  if (file.startsWith('/img/')) { // picture clues live in games/images/
    const full = path.join(IMAGES_DIR, path.basename(decodeURIComponent(file.slice(5))));
    if (!fs.existsSync(full)) { res.writeHead(404); return res.end('Image not found: put it in games/images/'); }
    return sendFile(req, res, full);
  }
  if (file === '/host' && !isLocal(req)) { res.writeHead(403); return res.end('Host page is only available on the host computer.'); }
  file = { '/': '/play.html', '/tv': '/tv.html', '/host': '/host.html' }[file] || file;
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  sendFile(req, res, full);
}

const wss = new WebSocketServer({ server, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  const client = { ws, role: null, id: null };
  ws.isAlive = true; ws.rtts = [];
  ws.on('pong', () => {
    ws.isAlive = true;
    if (ws.pingAt) { ws.rtts.push(Math.min(300, Date.now() - ws.pingAt)); if (ws.rtts.length > 5) ws.rtts.shift(); ws.pingAt = 0; }
  });
  ws.on('error', () => {});
  ws.on('message', data => { ws.isAlive = true; try { onMessage(data); } catch (e) { console.error('Message error (game keeps running):', e.message); } });
  function onMessage(data) {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      if (m.role === 'host') { if (!isLocal(req)) return ws.close(); client.role = 'host'; gamesCache = null; }
      else if (m.role === 'tv') client.role = 'tv';
      else { client.role = 'player'; if (!join(client, m)) return; }
      clients.add(client); broadcast(); return;
    }
    if (m.t === 'ping') return ws.send('{"pong":1}');
    if (client.role === 'host') { runHost(m); broadcast(); }
    else if (client.role === 'tv' && m.t === 'tvSound') { client.sound = !!m.on; broadcast(); }
    else if (client.role === 'player' && players.has(client.id)) { playerMsg(client, m); broadcast(); }
  }
  ws.on('close', () => {
    clients.delete(client);
    if (client.role === 'tv') broadcast();
    if (client.role === 'player') {
      const stillThere = [...clients].some(c => c.id === client.id);
      const p = players.get(client.id); if (p) p.on = stillThere;
      broadcast();
    }
  });
});

// Heartbeat: a phone that went to sleep can leave a dead connection that looks open. Ping every 10 s and
// drop connections that don't answer, so the host sees them as offline and the phone reconnects.
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.pingAt = Date.now(); ws.ping(); } catch {} } }, 10000);
// Measure each phone's Wi-Fi delay every 2 s, so buzz races can be decided with as little waiting as possible.
setInterval(() => { for (const c of clients) if (c.role === 'player' && c.ws.readyState === 1 && !c.ws.pingAt) { c.ws.pingAt = Date.now(); try { c.ws.ping(); } catch {} } }, 2000);
// Never let one bad message or bug end the game night (nothing is saved to disk, so a crash would lose the scores).
process.on('uncaughtException', e => console.error('Unexpected error (game keeps running):', e));
process.on('unhandledRejection', e => console.error('Unexpected error (game keeps running):', e));

const first = listGames()[0];
if (first) loadGame(process.argv[2] ? path.basename(process.argv[2]) : (fs.existsSync(path.join(GAMES_DIR, 'christmas.json')) ? 'christmas.json' : first.file));

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  FAMILY JEOPARDY\n');
  console.log(`  Host (your computer): http://localhost:${PORT}/host`);
  console.log(`  TV board (cast this): http://localhost:${PORT}/tv`);
  console.log(`  Phones join at:       ${JOIN_URL}\n`);
  if (gameError) console.log('  ' + gameError);
});
