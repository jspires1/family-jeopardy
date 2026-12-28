// Family Jeopardy server: static pages + WebSocket game state.
// Answers are only ever sent to the host connection (localhost only by default).
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { judge, grade, norm } = require('./judge');
const tts = require('./tts'); // natural host voice (Kokoro, runs on this computer)
const power = require('./power');
const stt = require('./stt'); // listening to spoken answers recorded on phones (Whisper, runs on this computer)

const PORT = Number(process.env.PORT) || 3000;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || PORT + 443;   // 3443: phones use this in auto-host mode (mic needs https)
const repeats = require('./tools/repeats');
const GAMES_DIR = repeats.GAMES;
const IMAGES_DIR = path.join(GAMES_DIR, 'images');
const ARCHIVE_DIR = repeats.ARCHIVE; // played games go here so they leave the list (and are never repeated)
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
// Everything that depends on this computer's Wi-Fi address. It can change during a game night (router restart,
// different network), so it's re-checked every few seconds: the links, QR code and https certificate follow along.
const { makeServerCert } = require('./certs');
let net = networkFor(lanIp());
function networkFor(ip) {
  let tls = null; // { key, cert, caDer }: made for this address
  try { tls = makeServerCert(ip === 'localhost' ? ['127.0.0.1'] : [ip]); }
  catch (e) { console.error('https is off (hands-free mic answers unavailable):', e.message); }
  return { ip, tls, join: `http://${ip}:${PORT}/`, setup: `http://${ip}:${PORT}/setup`, secure: tls ? `https://${ip}:${HTTPS_PORT}/` : null };
}
function checkNetwork() {
  const ip = lanIp();
  if (ip === net.ip || ip === 'localhost') return; // same, or Wi-Fi is off for a moment: keep the last address
  net = networkFor(ip);
  if (sserver && net.tls) sserver.setSecureContext({ key: net.tls.key, cert: net.tls.cert });
  console.log(`  Wi-Fi address changed. Phones now join at ${net.join}` + (net.secure ? ` (auto-host: ${net.secure})` : ''));
  broadcast();
}
// auto-host mode sends new phones to the https address, where the mic can work
const joinUrl = () => (auto.on && net.secure ? net.secure : net.join);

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
let buzzId = null;              // the player (not team) who won the buzz: their phone gets the microphone

function readGame(file) {
  return JSON.parse(fs.readFileSync(path.join(GAMES_DIR, path.basename(file)), 'utf8').replace(/^\uFEFF/, ''));
}
const games = () => gamesCache || (gamesCache = listGames());
function listGames() {
  return fs.readdirSync(GAMES_DIR).filter(f => f.endsWith('.json')).sort().map(file => {
    let title = file, adult = false, test = false; try { const g = readGame(file); title = g.title || file; adult = !!g.adult; test = !!g.test; } catch { title = file + ' (has an error)'; }
    return { file, title, adult, test };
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
      title: raw.title || 'Jeopardy!', rounds, round: 0, test: !!raw.test,
      final: f ? { category: String(f.category || 'Final Jeopardy'), clue: String(f.clue || ''), answer: String(f.answer), image: f.image ? String(f.image) : null, seconds: Number(f.seconds) || 30 } : null,
    };
    gameFile = path.basename(file); gameError = null; gameArchived = false;
    scores.clear(); closeClue(); control = null; fj = null; fjSaved = null; showJoin = true; undoStack = [];
    phase = 'board'; autoReset(); prepareVoice();
  } catch (e) {
    gameError = `Could not load ${file}: ${e.message}`;
  }
}

function updateUsedAnswers() {
  try { repeats.writeUsedList(repeats.readGames()); } catch (e) { console.error('used-answers.txt not updated:', e.message); }
}

// "Mark as played": move the loaded game into games/archive/ (it stays on screen until you load another one),
// then rewrite games/used-answers.txt, the list new clues are checked against.
function archiveGame() {
  if (!gameFile || gameArchived || (game && game.test)) return; // the practice game is never archived
  try {
    const src = path.join(GAMES_DIR, gameFile);
    if (!fs.existsSync(src)) throw new Error('the file is not in games/ any more');
    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    let dest = path.join(ARCHIVE_DIR, gameFile);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(ARCHIVE_DIR, gameFile.replace(/\.json$/, `-${n}.json`));
    fs.renameSync(src, dest);
    archivedAs = dest; gameArchived = true; gamesCache = null;
    console.log(`Marked as played: ${gameFile} -> games/archive/${path.basename(dest)}`);
    updateUsedAnswers();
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
    updateUsedAnswers();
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
    phase, title: game && game.title, joinUrl: joinUrl(), showJoin, fx, buzzId,
    auto: autoState(),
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
      games: games(), gameFile, gameTitle: game ? game.title : null, isTest: !!(game && game.test), archived: gameArchived, error: gameError, maxWager: maxValue(),
      ddCells: board().flatMap((c, ci) => c.clues.map((q, i) => (q.dd ? `${ci}-${i}` : null)).filter(Boolean)),
      players: [...players.values()],
      hasFinal: !!(game && game.final), hasDouble: !!(game && game.rounds.length > 1 && game.round === 0),
      final: game && game.final ? { ...game.final, image: imgUrl(game.final.image) } : null,
      fjAll: fj ? s.ents.map(e => ({ key: e.key, name: e.name, score: e.score, start: fj.start.get(e.key) ?? 0, shown: fj.shown.has(e.key), spot: fj.spot === e.key, wager: fj.wagers.has(e.key) ? fj.wagers.get(e.key) : null, answer: fj.answers.get(e.key) ?? null, judged: fj.judged.has(e.key) ? fj.judged.get(e.key) : null })) : [],
      undo: undoStack.length ? undoStack[undoStack.length - 1].label : null,
      secureUrl: net.secure, setupUrl: net.setup, httpUrl: net.join, onBattery: power.onBattery,
    };
    if (auto.on) { // the host is playing too: keep the answers (and Daily Double spots) off their screen
      s.host.answer = null; s.host.ddCells = [];
      s.host.fjAll = s.host.fjAll.map(x => ({ ...x, answer: x.answer === null || x.shown ? x.answer : '(hidden until the reveal)' }));
      if (s.host.final) s.host.final = { ...s.host.final, answer: '(hidden while auto-host runs the game)' };
    }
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
    queued = false;
    try { if (auto.on && auto.key !== autoKey()) autoStep(); } catch (e) { console.error('Auto-host error:', e.message); } // catch up before anyone sees the new state
    const base = publicState();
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
  if (buzzKey && !keys.has(buzzKey)) { buzzKey = buzzName = null; ddWager = null; if (['answering', 'judging', 'ddwager'].includes(phase)) phase = cur && curClue().dd ? 'dd' : 'open'; }
  if (phase === 'judging') phase = 'answering'; // an auto-host ruling being undone: they answer again
  auto.judging = null;
  if (control && !keys.has(control)) control = null;
  dropPending(); if (phase === 'open') openBuzzers();
  sfx('stop');
}

// ---------- actions ----------
function closeClue() { phase = 'board'; cur = null; buzzKey = buzzName = buzzId = null; ddWager = null; locked = new Set(); dropPending(); buzzTimes = []; }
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
  buzzKey = ok[0].key; buzzName = ok[0].name; buzzId = ok[0].id || null; phase = 'answering'; sfx('buzz');
  broadcast();
}

const TEAM_NAMES = ['Team Tinsel', 'Team Eggnog', 'Team Mistletoe', 'Team Fruitcake', 'Team Jingle', 'Team Snowball', 'Team Krampus', 'Team Grinch'];
function assignTeam(p, team) {
  team = String(team || '').trim().slice(0, 20);
  if (team) { const l = team.toLowerCase(); if (!teamNames.has(l)) teamNames.set(l, team); team = teamNames.get(l); }
  if (team === p.team) { p.hostSet = true; return; }
  if (!p.team) scores.delete(entKey(p));       // a solo score doesn't follow you onto a team
  p.team = team; p.hostSet = true;
  if (buzzKey && !entities().some(e => e.key === buzzKey)) { buzzKey = buzzName = null; if (phase === 'answering' || phase === 'judging') { phase = 'open'; auto.judging = null; } }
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
    auto.judging = null;
    if (ddWager !== null || phase === 'ddwager') { ddWager = null; phase = 'dd'; } else if (phase === 'answering' || phase === 'judging') openBuzzers();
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
    if (phase === 'judging') { phase = 'answering'; auto.judging = null; } // overriding the auto-host's call
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) + amt());
    control = buzzKey; phase = 'reveal'; sfx('correct');
  } },
  wrong: { label: () => `${buzzName} wrong (−$${amt()})`, run: () => {
    if (phase === 'judging') { phase = 'answering'; auto.judging = null; }
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) - amt());
    sfx('wrong');
    if (ddWager !== null) { phase = 'reveal'; return; } // only the Daily Double player gets a shot
    locked.add(buzzKey); buzzKey = buzzName = null;
    if (entities().some(canStillBuzz)) openBuzzers(); else phase = 'reveal'; // offline players don't hold things up
  } },
  reveal: { label: () => 'show answer', run: () => {
    if (!['dd', 'ddwager', 'clue', 'open', 'answering', 'judging'].includes(phase)) return;
    auto.judging = null;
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
  autoHost: { run: m => setAuto(m.on, m.name, m.voice) },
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

// ---------- auto-host ----------
// A virtual host runs the game so the person at the computer can play too. The TV reads everything aloud
// (speech synthesis in the TV window); phones pick clues, and the buzz winner's phone listens for the answer
// (or takes a typed one). Answers are checked by judge.js; partly right answers get one "be more specific";
// other players can overrule any call from their phones. The host page's buttons still work and win.
const T = { ANSWER: 9000, DD_ANSWER: 13000, CLARIFY: 8000, NOBUZZ: 5000, REBUZZ: 4000, VOTE_RIGHT: 3500, VOTE_WRONG: 5000, CHALLENGE: 10000, REVEAL: 3000,
  DDWAGER: 30000, FJWAGER: 45000, ROUND_END: 4000 };
const auto = { on: false, host: 'Gil Goodwin', key: '', at: 0, says: [], sayN: 0, answerEnds: null, draft: null,
  judging: null, clarified: false, quiet: false, picker: null, readUntil: 0, welcomed: false, djWelcomed: false, fjQueue: [], fjStep: 0, enteredAt: 0, spoken: 0,
  hearing: 0, hearingUntil: 0, retry: 0, calls: [] };
const readMs = t => 1500 + String(t || '').split(/\s+/).filter(Boolean).length * 400;  // roughly how long the TV takes to say it
const speakable = a => String(a).replace(/\(.*?\)/g, ' ').replace(/\s*\/\s*/g, ' or ').replace(/\s+/g, ' ').trim();
const dollars = n => (n < 0 ? 'minus ' : '') + '$' + Math.abs(n).toLocaleString();
const anyOf = list => list[Math.floor(Math.random() * list.length)];
// The host's stock phrases (prepared first, so they play the moment they're needed)
const SAY = { right: ['Correct!', 'Yes!', "That's right!"], wrong: ['No, sorry.', "Sorry, that's not it.", 'No.'], clarify: ['Can you be more specific?', 'More specific, please.', 'Can you clarify?'],
  timeUp: ["Time's up."], anyPick: ['Anyone can pick a clue on your phone.'], roundEnd: ["That's the end of the round.", "That's the end of the round. Get ready for Final Jeopardy!"], letsSee: ["Let's see your answers."] };
const revealLine = x => `The answer was: ${speakable(x.answer)}.`;
const welcomeLine = () => `Welcome to ${game.title}! I'm your host, ${auto.host}.`;
// how much longer than normal reading time to wait for the TV to say it finished (the natural voice may still be being made)
const voiceSlack = () => (tts.failed ? 2000 : 25000);
const online = e => e.members.some(m => m.on);

// Take out anything the host said in the last 20 seconds that a phone's mic picked up from the TV
function stripHost(text) {
  let t = String(text || '');
  const recent = auto.says.filter(x => x.at > Date.now() - 20000).map(x => x.text);
  for (const line of [...recent, ...SAY.clarify]) {
    const words = norm(line).split(' ').filter(Boolean);
    if (words.length < 2) continue;
    const re = new RegExp('\\b' + words.map(w => w.replace(/[^a-z0-9]/g, '')).join('\\W+') + '\\b', 'gi');
    t = t.replace(re, ' ');
  }
  t = t.replace(/\b((can you )?be )?more specific( please)?\b|\bcan you clarify\b/gi, ' '); // a partly heard request
  return /[a-z0-9]/i.test(t) ? t.replace(/\s+/g, ' ').replace(/^[^a-z0-9]+/i, '').trim() : '';
}
function say(text, kind = null) { // kind: 'clue' | 'dd' | 'fj' = the TV reports back when it finishes reading
  auto.says.push({ n: ++auto.sayN, text, kind, at: Date.now() }); if (auto.says.length > 20) auto.says.shift();
  if (auto.on && !tts.failed) tts.speech(text, true); // start making the audio now, before the TV asks for it
}
const clueLine = (catName, q) => `${catName}, for ${dollars(q.value)}. ${q.clue}`;
// Make the audio for every clue in the background, so the TV can read each one the moment it's picked.
function prepareVoice() {
  if (!auto.on || !game || tts.failed) return;
  tts.load().catch(() => {});
  tts.speech(welcomeLine(), true);           // the first thing the host says
  const lines = Object.values(SAY).flat();   // stock phrases first, then each clue and its answer, in board order
  lines.push(...entities().map(e => `${e.name}, it's your pick.`));
  // clues of the round being played first (so the first pick is ready), then their answers, then later rounds
  const rounds = [game.rounds[game.round], ...game.rounds.filter((_, i) => i !== game.round)];
  for (const r of rounds) {
    const qs = r.categories.flatMap(c => c.clues.filter(q => !q.used).map(q => [c, q]));
    for (const [c, q] of qs) lines.push(q.clue ? clueLine(c.name, q) : null, q.dd ? q.clue : null);
    for (const [, q] of qs) lines.push(revealLine(q));
  }
  if (game.final) lines.push(game.final.clue);
  tts.prepare(lines.filter(Boolean));
}
function autoReset() { Object.assign(auto, { key: '', at: 0, answerEnds: null, draft: null, judging: null, clarified: false, quiet: false, picker: null, welcomed: false, djWelcomed: false, fjQueue: [], fjStep: 0 }); }
function setAuto(on, hostName, voice) {
  const was = auto.on; auto.on = !!on; if (!auto.on) tts.hold(false);
  const n = String(hostName || '').trim().slice(0, 30); if (n) auto.host = n;
  if (voice && voice !== tts.voice) { tts.setVoice(voice); if (auto.on) say(`Hi, I'm ${auto.host}. This is my new voice.`); }
  if (auto.on && (!was || voice)) prepareVoice();
  auto.key = ''; auto.at = 0; auto.answerEnds = null;
  if (phase === 'judging') phase = 'answering';
  auto.judging = null;
}
function autoState() {
  const now = Date.now(), j = auto.judging;
  return {
    on: auto.on, host: auto.host, says: auto.says, secureUrl: net.secure, setupUrl: net.setup,
    voice: tts.voice, voices: tts.voices, voiceOk: !tts.failed, voiceReady: tts.ready, hear: stt.ready,
    answerLeft: auto.on && phase === 'answering' && auto.answerEnds ? Math.max(0, auto.answerEnds - now) : null,
    reading: auto.on && phase === 'answering' && now < auto.readUntil,   // Daily Double clue still being read
    retry: auto.retry, // the phone heard only the host: it listens again
    clarify: auto.on && phase === 'answering' && auto.clarified ? (auto.lastHeard || '') : null, // "be more specific": what they said first
    // who may pick: the player in control, or anyone if nobody has control (or they've gone offline)
    pickKey: auto.on && phase === 'board' && !showJoin ? (entities().some(e => e.key === control && online(e)) ? control : '*') : null,
    judging: j ? { key: j.key, name: j.name, heard: j.heard, verdict: j.correct ? 'yes' : 'no', votes: j.votes.size, no: j.no.size, need: votesNeeded(j), flipped: j.flipped, challenge: j.challenge } : null,
  };
}
const votesNeeded = j => Math.max(1, Math.ceil(entities().filter(e => e.key !== j.key && online(e)).length / 2));
const autoKey = () => [phase, cur ? cur.c + '-' + cur.i : '', openId, buzzKey, game ? game.round : '', showJoin, ddWager !== null].join('|');

function pickLine() {
  const c = entities().find(e => e.key === control && online(e));
  return c ? `${c.name}, it's your pick.` : 'Anyone can pick a clue on your phone.';
}

// Called once each time the game moves to a new state (whether the auto-host or the host page moved it).
function autoEnter(now) {
  auto.at = 0; auto.enteredAt = now;
  const x = curClue();
  switch (phase) {
    case 'board': {
      if (showJoin) return;
      const done = roundDone(), last = game.round === game.rounds.length - 1, fresh = board().every(c => c.clues.every(q => !q.used));
      if (done && last && !game.final) {
        const t = [...entities()].sort((a, b) => b.score - a.score)[0];
        if (t) say(`That's the game! ${t.name} wins with ${dollars(t.score)}. Thanks for playing!`);
        return sfx('win');
      }
      if (done) { auto.at = now + T.ROUND_END; return say(last ? "That's the end of the round. Get ready for Final Jeopardy!" : "That's the end of the round."); }
      if (fresh && game.round === 0 && !auto.welcomed) {
        auto.welcomed = true;
        // nobody has control yet: pick a random player (or team) to choose the first clue
        if (!entities().some(e => e.key === control && online(e))) {
          const on = entities().filter(online); if (on.length) control = on[Math.floor(Math.random() * on.length)].key;
        }
        say(welcomeLine()); return say(pickLine());
      }
      if (fresh && game.round > 0 && !auto.djWelcomed) { auto.djWelcomed = true; return say(`Welcome to Double Jeopardy, where the values double! ${pickLine()}`); }
      return say(pickLine());
    }
    case 'clue': {
      if (!x) return;
      const text = clueLine(board()[cur.c].name, x);
      say(text, 'clue'); auto.at = now + readMs(text) + voiceSlack(); // normally opens as soon as the TV says it has finished reading
      return;
    }
    case 'dd': { // the player in control (or who picked it) plays the Daily Double
      const e = entities().find(v => v.key === control) || entities().find(v => v.key === auto.picker) || entities()[0];
      if (!e) { phase = 'reveal'; auto.at = now + T.REVEAL; return; }
      buzzKey = e.key; buzzName = e.name; buzzId = null; phase = 'ddwager'; auto.at = now + T.DDWAGER;
      return say(`It's a Daily Double! ${e.name}, make your wager on your phone.`);
    }
    case 'ddwager': auto.at = now + T.DDWAGER; return;
    case 'answering':
      auto.draft = null; auto.clarified = false;
      auto.readUntil = 0;
      if (ddWager !== null && x) { say(x.clue, 'dd'); auto.readUntil = now + readMs(x.clue) + voiceSlack(); auto.answerEnds = auto.readUntil + T.DD_ANSWER; } // answer timer restarts when the reading ends
      else auto.answerEnds = now + T.ANSWER;
      return;
    case 'open': auto.at = now + (locked.size ? T.REBUZZ : T.NOBUZZ); return;
    case 'reveal':
      for (const c of auto.calls.splice(0)) console.log('  ' + c); // for improving judge.js; only once the clue is over, since the host may be playing
      auto.at = now + (auto.quiet ? 1200 : T.REVEAL);
      if (!auto.quiet && x) { const l = revealLine(x); say(l); auto.at = now + Math.max(T.REVEAL, readMs(l) - 500); }
      auto.quiet = false;
      return;
    case 'fj-cat':
      auto.at = now + T.FJWAGER;
      return say(`It's time for Final Jeopardy! The category is: ${game.final.category}. Make your wagers on your phones.`);
    case 'fj-clue':
      if (fj) fj.ends = now + readMs(game.final.clue) + voiceSlack() + game.final.seconds * 1000; // the timer really starts when the TV finishes reading
      return say(game.final.clue, 'fj');
    case 'fj-reveal':
      auto.fjQueue = [...entities()].sort((a, b) => (fj.start.get(a.key) ?? 0) - (fj.start.get(b.key) ?? 0)).map(e => e.key);
      auto.fjStep = 0; auto.at = now + 2500;
      return say("Let's see your answers.");
    case 'final': {
      const t = [...entities()].sort((a, b) => b.score - a.score)[0];
      if (t) say(`And the winner is ${t.name}, with ${dollars(t.score)}! Thanks for playing!`);
      return;
    }
  }
}

// The buzz winner answered (or time ran out): rule on it.
function autoJudge(resp) {
  const x = curClue(); if (!x || phase !== 'answering') return;
  const heard = (Array.isArray(resp) ? resp : [resp]).map(s => String(s || '').trim().slice(0, 120)).filter(Boolean);
  const g = heard.length ? grade(heard, x.answer) : 'no';
  if (g === 'close' && !auto.clarified) { // partly right: ask once for more
    const line = anyOf(SAY.clarify), now = Date.now();
    auto.clarified = true; auto.draft = null; auto.lastHeard = heard[0];
    // the phone waits for the TV to finish asking, so it doesn't record the host's own words
    auto.readUntil = now + readMs(line) + (tts.failed ? 1000 : 5000); auto.answerEnds = auto.readUntil + T.CLARIFY;
    return say(line, 'clarify');
  }
  const correct = g === 'yes';
  auto.judging = { key: buzzKey, name: buzzName, heard: heard[0] || '', correct, until: Date.now() + (!heard.length ? 3000 : correct ? T.VOTE_RIGHT : T.VOTE_WRONG), votes: new Set(), no: new Set(), flipped: false, challenge: false };
  phase = 'judging'; auto.answerEnds = null;
  sfx(correct ? 'correct' : 'wrong');
  say(correct ? anyOf(SAY.right) : heard.length ? anyOf(SAY.wrong) : SAY.timeUp[0]);
}

// The overrule window is over: make the call stick (it can be undone from the host page).
function commitJudging() {
  const j = auto.judging; auto.judging = null; phase = 'answering';
  auto.calls.push(`${j.correct ? 'right' : 'wrong'}${j.flipped === true ? ' (players overruled)' : ''}: heard "${j.heard}" for "${curClue().answer}"`);
  const before = snapshot(`auto-host: ${j.name} ${j.correct ? 'correct' : 'wrong'}`);
  const v = amt();
  if (j.correct) { scores.set(j.key, (scores.get(j.key) || 0) + v); control = j.key; phase = 'reveal'; auto.quiet = true; }
  else {
    scores.set(j.key, (scores.get(j.key) || 0) - v);
    if (ddWager !== null) phase = 'reveal';
    else { locked.add(j.key); buzzKey = buzzName = buzzId = null; if (entities().some(canStillBuzz)) openBuzzers(); else phase = 'reveal'; }
  }
  undoStack.push(before); if (undoStack.length > 50) undoStack.shift();
}

// Runs a few times a second. Returns true when something changed (so phones and TV get an update).
function autoStep() {
  if (!auto.on || !game) return false;
  const now = Date.now(), k = autoKey();
  if (k !== auto.key) { auto.key = k; autoEnter(now); auto.key = autoKey(); tts.hold(phase === 'answering' || phase === 'fj-clue'); return true; }
  const due = auto.at && now >= auto.at;
  switch (phase) {
    case 'board':
      if (!due) return false;
      auto.at = 0;
      if (roundDone() && game.round < game.rounds.length - 1) { hostActions.nextRound.run(); return true; }
      if (roundDone() && game.final) { hostActions.fjStart.run(); return true; }
      return false;
    case 'clue': if (due) { openBuzzers(); sfx('open'); return true; } return false;
    case 'ddwager':
      if (due) { const x = curClue(); ddWager = clamp(x ? x.value : 0, ddMaxFor(buzzKey)); phase = 'answering'; return true; }
      return false;
    case 'open':
      if (due && !pending) { phase = 'reveal'; buzzKey = buzzName = buzzId = null; sfx('timeup'); return true; }
      return false;
    case 'answering':
      if (auto.readUntil && now >= auto.readUntil) { auto.readUntil = 0; return true; } // tell the phone to start listening
      if (auto.answerEnds && now > auto.answerEnds + 1000 && !(auto.hearingUntil > now)) { autoJudge(auto.draft || ''); return true; }
      return false;
    case 'judging':
      if (!auto.judging) { phase = 'answering'; return true; }
      if (now >= auto.judging.until) { commitJudging(); return true; }
      return false;
    case 'reveal': if (due) { closeClue(); return true; } return false;
    case 'fj-cat': {
      const allIn = entities().every(e => fj.wagers.has(e.key) || fjMaxFor(e.key) === 0);
      if (due || (allIn && now - auto.enteredAt > 8000)) { phase = 'fj-clue'; return true; }
      return false;
    }
    case 'fj-clue': if (fj && fj.ends && now > fj.ends + 2000) { phase = 'fj-reveal'; sfx('stop'); return true; } return false;
    case 'fj-reveal': {
      if (!due) return false;
      const key = auto.fjQueue[Math.floor(auto.fjStep / 2)];
      if (key === undefined) { phase = 'final'; sfx('win'); return true; }
      const nm = name(key), ans = fj.answers.get(key) || '';
      if (auto.fjStep % 2 === 0) {
        fj.spot = key; fj.shown.add(key);
        const line = ans ? `${nm} wrote: ${ans}.` : `${nm} didn't write an answer.`;
        say(line); auto.at = now + readMs(line);
      } else if (!fj.judged.has(key)) { // the host page may have ruled already
        const ok = !!ans && judge(ans, game.final.answer), w = fj.wagers.get(key) || 0;
        scores.set(key, (scores.get(key) || 0) + (ok ? w : -w)); fj.judged.set(key, ok);
        sfx(ok ? 'correct' : 'wrong');
        say(`${ok ? 'Correct!' : "Sorry, that's wrong."} ${nm} wagered ${dollars(w)}.`); auto.at = now + 4500;
      } else auto.at = now + 500;
      auto.fjStep++;
      return true;
    }
  }
  return false;
}
setInterval(() => { try { if (autoStep()) broadcast(); } catch (e) { console.error('Auto-host error (game keeps running):', e.message); } }, 150);

// The TV finished reading something aloud.
function tvSpoken(n) {
  const s = auto.says.find(x => x.n === n); if (!auto.on || !s || !s.kind || auto.spoken >= n) return;
  auto.spoken = n; const now = Date.now();
  if (s.kind === 'clue' && phase === 'clue') auto.at = now + 100;
  if (s.kind === 'clarify' && phase === 'answering' && auto.readUntil) { auto.readUntil = 0; auto.answerEnds = now + T.CLARIFY; }
  if (s.kind === 'dd' && phase === 'answering') { auto.readUntil = 0; auto.answerEnds = now + T.DD_ANSWER; }
  if (s.kind === 'fj' && phase === 'fj-clue' && fj) { fj.ends = now + game.final.seconds * 1000; sfx('think'); }
}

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
    if (!mine) pending.list.push({ key: k, name: p.name, id: p.id, rt });
    else if (rt < mine.rt) { mine.rt = rt; mine.name = p.name; mine.id = p.id; }
    scheduleDecision();
    return;
  } else if (m.t === 'pick') { // auto-host: the player in control picks a clue on their phone
    const st = autoState(); if (!st.pickKey || (st.pickKey !== '*' && st.pickKey !== k)) return;
    auto.picker = k; runHost({ t: 'select', c: Number(m.c), i: Number(m.i) });
  } else if (m.t === 'answer' || m.t === 'draft') { // auto-host: the buzz winner's answer (heard by their phone, or typed)
    if (auto.on && auto.key !== autoKey()) autoStep();
    if (!auto.on || phase !== 'answering' || k !== buzzKey || !auto.answerEnds) return;
    const raw = (Array.isArray(m.alts) && m.alts.length ? m.alts : [m.text]).map(x => String(x || '').slice(0, 120)).slice(0, 5);
    const list = raw.map(stripHost).filter(Boolean);
    if (m.t === 'draft') { auto.draft = list; return; }
    if (!list.length && raw.some(Boolean)) { // the phone only picked up the host talking: listen again
      auto.retry++; auto.draft = null; auto.answerEnds = Math.max(auto.answerEnds, Date.now() + T.CLARIFY); return;
    }
    autoJudge(list);
  } else if (m.t === 'hearing') { // auto-host: the answerer's phone hears them talking: don't run out the clock mid-answer
    if (auto.on && phase === 'answering' && k === buzzKey && auto.answerEnds) auto.answerEnds = Math.max(auto.answerEnds, Date.now() + 4000);
  } else if (m.t === 'challenge') { // auto-host: the answerer says their "wrong" answer was right; the others vote
    const j = auto.judging; if (phase !== 'judging' || !j || j.flipped || j.correct || j.challenge || k !== j.key) return;
    j.challenge = true; j.until = Math.max(j.until, Date.now() + T.CHALLENGE);
    say(`${j.name} is challenging! Everyone else, vote on your phones.`);
  } else if (m.t === 'reject') { // auto-host: a vote to keep the call as it is
    const j = auto.judging; if (phase !== 'judging' || !j || j.flipped || k === j.key) return;
    j.no.add(k); j.votes.delete(k);
    if (j.no.size >= votesNeeded(j)) { j.until = Math.min(j.until, Date.now() + 1500); if (j.challenge) say('The challenge is denied.'); j.flipped = 'kept'; }
  } else if (m.t === 'overrule') { // auto-host: other players think the call was wrong (or accept a challenge)
    const j = auto.judging; if (phase !== 'judging' || !j || j.flipped || k === j.key) return;
    j.votes.add(k); j.no.delete(k); j.until = Math.max(j.until, Date.now() + 3000); // a vote in progress gets time to finish
    if (j.votes.size >= votesNeeded(j)) {
      j.correct = !j.correct; j.flipped = true; j.until = Date.now() + 3000;
      sfx(j.correct ? 'correct' : 'wrong');
      say(j.challenge ? "Challenge accepted. That's correct!" : j.correct ? "The players have overruled me. That's correct!" : "The players have overruled me. Sorry, that's wrong.");
    }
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
    const svg = await QRCode.toString(joinUrl(), { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(svg);
  }
  if (file === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (file === '/ca.crt') { // the certificate phones install once so the https address shows no warning
    if (!net.tls) { res.writeHead(404); return res.end('https is off'); }
    res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="Family-Jeopardy.crt"', 'Cache-Control': 'no-store' });
    return res.end(net.tls.caDer);
  }
  if (file === '/tts') { // the host's voice for one line the server said (by its number)
    const n = Number(url.searchParams.get('n')), line = auto.says.find(x => x.n === n);
    if (!line || tts.failed) { res.writeHead(404); return res.end(); }
    const wav = await Promise.race([tts.speech(line.text, true), new Promise(r => setTimeout(r, 30000, null))]).catch(() => null);
    if (!wav) { res.writeHead(503); return res.end(); } // too slow or failed: the TV uses the browser voice for this line
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
    return res.end(wav);
  }
  if (file === '/hear' && req.method === 'POST') { // a phone's recorded answer (16 kHz, 16-bit mono): what did they say?
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1_000_000) { res.writeHead(413); return res.end(); } chunks.push(c); }
    const b = Buffer.concat(chunks), pcm = new Int16Array(b.buffer, b.byteOffset, Math.floor(b.length / 2));
    // the buzz winner's answer is being worked out: the answer clock waits for it (up to 12 s)
    const p = players.get(url.searchParams.get('id') || ''), mine = p && auto.on && phase === 'answering' && entKey(p) === buzzKey;
    if (mine) { auto.hearing++; auto.hearingUntil = Date.now() + 12000; }
    const text = await stt.hear(pcm, inFinal() ? game.final.answer : curClue()?.answer).catch(e => { console.error('Listening failed:', e.message); return null; });
    if (mine) setTimeout(() => { if (--auto.hearing === 0) auto.hearingUntil = 0; }, 1500); // the phone sends the words right after this
    res.writeHead(text === null ? 503 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ text: text || '' }));
  }
  if (file === '/tts-sample' && isLocal(req)) { // host page: hear a voice before picking it
    const v = url.searchParams.get('v');
    const wav = await tts.speech(`Hi! I'm ${auto.host}, and I'll be your host tonight. Let's play!`, true, v).catch(() => null);
    if (!wav) { res.writeHead(503); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length }); return res.end(wav);
  }
  if (file === '/setup.json') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ secureUrl: net.secure, httpUrl: net.join })); }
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
  file = { '/': '/play.html', '/tv': '/tv.html', '/host': '/host.html', '/setup': '/setup.html' }[file] || file;
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  sendFile(req, res, full);
}

// Same game on https (phones in auto-host mode, so their browsers allow the microphone).
const sserver = net.tls ? https.createServer({ key: net.tls.key, cert: net.tls.cert }, (req, res) => server.emit('request', req, res)) : null;
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
for (const srv of [server, sserver]) if (srv) srv.on('upgrade', (req, sock, head) => wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)));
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
    else if (client.role === 'tv' && m.t === 'spoken') { tvSpoken(Number(m.n)); broadcast(); }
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
setInterval(checkNetwork, 5000);
power.watch(() => broadcast());
// Never let one bad message or bug end the game night (nothing is saved to disk, so a crash would lose the scores).
process.on('uncaughtException', e => console.error('Unexpected error (game keeps running):', e));
process.on('unhandledRejection', e => console.error('Unexpected error (game keeps running):', e));

const first = listGames()[0];
if (first) loadGame(process.argv[2] ? path.basename(process.argv[2]) : (fs.existsSync(path.join(GAMES_DIR, 'christmas.json')) ? 'christmas.json' : first.file));

server.listen(PORT, '0.0.0.0', () => {
  stt.load().catch(() => {});  // and the listening for spoken answers
  tts.load().catch(() => {}); // get the host's voice ready now, so even the welcome is in the chosen voice
  console.log('\n  FAMILY JEOPARDY\n');
  console.log(`  Host (your computer): http://localhost:${PORT}/host`);
  console.log(`  TV board (cast this): http://localhost:${PORT}/tv`);
  console.log(`  Phones join at:       ${net.join}\n`);
  if (net.secure) console.log(`  Auto-host mode (phones answer by voice): ${net.secure}\n  One-time phone setup (no security warning): ${net.setup}\n`);
  if (gameError) console.log('  ' + gameError);
});
if (sserver) sserver.listen(HTTPS_PORT, '0.0.0.0').on('error', e => console.error(`https port ${HTTPS_PORT} unavailable:`, e.message));
