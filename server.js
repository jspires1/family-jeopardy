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
const PUBLIC = path.join(__dirname, 'public');
const HOST_ANYWHERE = process.env.HOST_ANYWHERE === '1';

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
let game = null, gameFile = null, gameError = null;
let phase = 'lobby';            // lobby | board | dd | clue | open | answering | reveal
let cur = null;                 // {c, i}
let buzzKey = null, buzzName = null;
let ddWager = null;             // set while a Daily Double is being answered
let lastCorrect = null;         // entity that last answered correctly (has "control")
let locked = new Set();         // entity keys that already tried this clue
const players = new Map();      // id -> {id,name,team,on}
const teamNames = new Map();    // lowercase -> display
const scores = new Map();       // entity key -> score
const kicked = new Set();       // player ids removed by the host
let showJoin = true;            // big join/QR screen on the TV (until the first clue, or when the host toggles it)
let fj = null;                // Final Jeopardy: {wagers, answers, judged: Map key->..., ends}

function readGame(file) {
  return JSON.parse(fs.readFileSync(path.join(GAMES_DIR, path.basename(file)), 'utf8').replace(/^\uFEFF/, ''));
}
function listGames() {
  return fs.readdirSync(GAMES_DIR).filter(f => f.endsWith('.json')).sort().map(file => {
    let title = file; try { title = readGame(file).title || file; } catch { title = file + ' (has an error)'; }
    return { file, title };
  });
}

function loadGame(file) {
  try {
    const raw = readGame(file);
    if (!Array.isArray(raw.categories) || !raw.categories.length) throw new Error('"categories" must be a non-empty list');
    const f = raw.final;
    if (f && (!f.clue || !f.answer)) throw new Error('"final" needs "clue" and "answer"');
    const g = {
      title: raw.title || 'Jeopardy!',
      final: f ? { category: String(f.category || 'Final Jeopardy'), clue: String(f.clue), answer: String(f.answer), seconds: Number(f.seconds) || 30 } : null,
      categories: raw.categories.map((c, ci) => {
        if (!c.name || !Array.isArray(c.clues)) throw new Error(`Category ${ci + 1} needs a "name" and a "clues" list`);
        return {
          name: String(c.name),
          clues: c.clues.map((x, i) => {
            if (!x.clue || !x.answer) throw new Error(`"${c.name}" clue ${i + 1} needs "clue" and "answer"`);
            return { value: Number(x.value) || (i + 1) * 200, clue: String(x.clue), answer: String(x.answer), dd: !!x.dailyDouble, used: false };
          }),
        };
      }),
    };
    // Daily Doubles: use clues marked "dailyDouble": true, otherwise hide N at random (never in the top row).
    if (!g.categories.some(c => c.clues.some(q => q.dd))) {
      const n = raw.dailyDoubles === undefined ? 1 : Number(raw.dailyDoubles) || 0;
      const pool = g.categories.flatMap(c => c.clues.filter((q, i) => i > 0));
      for (let k = 0; k < n && pool.length; k++) pool.splice(Math.floor(Math.random() * pool.length), 1)[0].dd = true;
    }
    game = g; gameFile = path.basename(file); gameError = null;
    scores.clear(); closeClue(); lastCorrect = null; fj = null; showJoin = true;
    phase = 'board';
  } catch (e) {
    gameError = `Could not load ${file}: ${e.message}`;
  }
}

const entKey = p => (p.team ? 't:' + p.team.toLowerCase() : 'p:' + p.id);
const curClue = () => (cur && game ? game.categories[cur.c].clues[cur.i] : null);
const maxValue = () => (game ? Math.max(0, ...game.categories.flatMap(c => c.clues.map(q => q.value))) : 1000);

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
    ends: fj.ends, now: Date.now(),
    wagered: [...fj.wagers.keys()], answered: [...fj.answers.keys()],
    results: [...fj.judged].map(([k, ok]) => ({ key: k, name: name(k), answer: fj.answers.get(k) || '', wager: fj.wagers.get(k) || 0, correct: ok })),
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
  const x = curClue(), ents = entities();
  const allUsed = !!game && game.categories.every(c => c.clues.every(q => q.used));
  return {
    phase, title: game && game.title, joinUrl: JOIN_URL, showJoin,
    cats: game ? game.categories.map(c => ({ name: c.name, cells: c.clues.map(q => ({ v: q.value, used: q.used })) })) : [],
    over: (allUsed && phase === 'board' && !game.final) || phase === 'final',
    finalNext: allUsed && phase === 'board' && !!game.final,
    cur: x ? { c: cur.c, i: cur.i, cat: game.categories[cur.c].name, value: x.value, clue: ['dd', 'ddwager'].includes(phase) ? '' : x.clue } : null,
    answer: x && phase === 'reveal' ? x.answer : null,
    dd: !!x && x.dd, wager: ddWager, ddMax: phase === 'ddwager' && buzzKey ? ddMaxFor(buzzKey) : null,
    ents, buzz: buzzKey, buzzName, locked: [...locked], lastCorrect,
    teams: [...teamNames.values()],
    fj: finalState(ents),
  };
}

function viewFor(client) {
  const s = publicState();
  if (client.role === 'host') {
    const x = curClue();
    s.host = {
      answer: x ? x.answer : null, clue: x ? x.clue : null, games: listGames(), gameFile, error: gameError, maxWager: maxValue(),
      ddCells: game ? game.categories.flatMap((c, ci) => c.clues.map((q, i) => (q.dd ? `${ci}-${i}` : null)).filter(Boolean)) : [],
      players: [...players.values()],
      hasFinal: !!(game && game.final),
      final: game && game.final ? { ...game.final } : null,
      fjAll: fj ? s.ents.map(e => ({ key: e.key, name: e.name, score: e.score, start: fj.start.get(e.key) ?? 0, shown: fj.shown.has(e.key), spot: fj.spot === e.key, wager: fj.wagers.has(e.key) ? fj.wagers.get(e.key) : null, answer: fj.answers.get(e.key) ?? null, judged: fj.judged.has(e.key) ? fj.judged.get(e.key) : null })) : [],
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
  setImmediate(() => { queued = false; for (const c of clients) if (c.ws.readyState === 1) c.ws.send(viewFor(c)); });
}

// ---------- actions ----------
function closeClue() { phase = 'board'; cur = null; buzzKey = buzzName = null; ddWager = null; locked = new Set(); }

function removePlayer(id) {
  const p = players.get(id); if (!p) return;
  players.delete(id); kicked.add(id);
  if (!p.team) scores.delete(entKey(p));
  for (const c of clients) if (c.role === 'player' && c.id === id) { c.ws.send('{"kicked":1}'); clients.delete(c); }
  // if whoever was answering is gone, give the clue back
  if (buzzKey && !entities().some(e => e.key === buzzKey)) {
    buzzKey = buzzName = null;
    if (ddWager !== null || phase === 'ddwager') { ddWager = null; phase = 'dd'; } else if (phase === 'answering') phase = 'open';
  }
  if (lastCorrect && !entities().some(e => e.key === lastCorrect)) lastCorrect = null;
}

const hostActions = {
  load: m => { loadGame(m.file); },
  select: m => {
    if (phase !== 'board' || !game) return;
    const q = game.categories[m.c]?.clues[m.i];
    if (!q || q.used) return;
    showJoin = false;
    q.used = true; cur = { c: m.c, i: m.i }; locked = new Set(); buzzKey = buzzName = null; ddWager = null;
    phase = q.dd ? 'dd' : 'clue';
  },
  // Daily Double: host picks who plays; their phone then asks for the wager (host can also type it in).
  ddAsk: m => {
    if (phase !== 'dd' && phase !== 'ddwager') return;
    const e = entities().find(x => x.key === m.key); if (!e) return;
    buzzKey = e.key; buzzName = e.name; phase = 'ddwager';
  },
  ddStart: m => {
    if (phase !== 'dd' && phase !== 'ddwager') return;
    const e = entities().find(x => x.key === m.key); if (!e) return;
    ddWager = clamp(m.wager, ddMaxFor(e.key));
    buzzKey = e.key; buzzName = e.name; phase = 'answering';
  },
  // Final Jeopardy
  fjStart: () => {
    if (!game || !game.final || inFinal()) return;
    closeClue();
    fj = { wagers: new Map(), answers: new Map(), judged: new Map(), shown: new Set(), spot: null, ends: null,
           start: new Map(entities().map(e => [e.key, e.score])) }; // scores going in, for reveal order
    phase = 'fj-cat';
  },
  fjShow: m => { if (phase === 'fj-reveal') { fj.spot = String(m.key); fj.shown.add(fj.spot); } },
  fjClue: () => { if (phase === 'fj-cat') { phase = 'fj-clue'; fj.ends = Date.now() + game.final.seconds * 1000; } },
  fjReveal: () => { if (phase === 'fj-clue') phase = 'fj-reveal'; },
  fjJudge: m => {
    if (phase !== 'fj-reveal') return;
    const k = String(m.key), w = fj.wagers.get(k) || 0;
    if (fj.judged.has(k)) scores.set(k, (scores.get(k) || 0) - (fj.judged.get(k) ? w : -w)); // undo a previous ruling
    scores.set(k, (scores.get(k) || 0) + (m.correct ? w : -w));
    fj.judged.set(k, !!m.correct); fj.shown.add(k); fj.spot = k;
  },
  fjFinish: () => { if (phase === 'fj-reveal') phase = 'final'; },
  fjCancel: () => { if (inFinal()) { fj = null; phase = 'board'; } },
  open: () => { if (phase === 'clue' || phase === 'open') phase = 'open'; },
  correct: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) + (ddWager ?? x.value));
    lastCorrect = buzzKey; phase = 'reveal';
  },
  wrong: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) - (ddWager ?? x.value));
    if (ddWager !== null) { phase = 'reveal'; return; } // only the Daily Double player gets a shot
    locked.add(buzzKey); buzzKey = buzzName = null;
    phase = entities().every(e => locked.has(e.key)) ? 'reveal' : 'open';
  },
  reveal: () => { if (['dd', 'ddwager', 'clue', 'open', 'answering'].includes(phase)) { if (ddWager === null) buzzKey = buzzName = null; phase = 'reveal'; } },
  back: () => { if (cur) closeClue(); },
  adjust: m => { if (entities().some(e => e.key === m.key)) scores.set(m.key, (scores.get(m.key) || 0) + Number(m.delta || 0)); },
  resetScores: () => { scores.clear(); lastCorrect = null; },
  toggleJoin: () => { showJoin = !showJoin; },
  kick: m => removePlayer(String(m.id)),
  clearPlayers: () => { for (const id of [...players.keys()]) removePlayer(id); scores.clear(); teamNames.clear(); lastCorrect = null; showJoin = true; },
};

const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));

function playerMsg(client, m) {
  const p = players.get(client.id); if (!p) return;
  const k = entKey(p);
  if (m.t === 'buzz') {
    if (phase !== 'open' || locked.has(k)) return;
    buzzKey = k; buzzName = p.name; phase = 'answering';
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
  players.set(id, { id, name, team, on: true });
  client.id = id;
  return true;
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4' };
const isLocal = req => HOST_ANYWHERE || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = url.pathname;
  if (file === '/qr.svg') {
    const svg = await QRCode.toString(JOIN_URL, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(svg);
  }
  if (file === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (file === '/host' && !isLocal(req)) { res.writeHead(403); return res.end('Host page is only available on the host computer.'); }
  file = { '/': '/play.html', '/tv': '/tv.html', '/host': '/host.html' }[file] || file;
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  const type = MIME[path.extname(full)] || 'application/octet-stream', size = fs.statSync(full).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) { // videos (the keep-awake clip) are fetched in byte ranges, which iPhones require
    const start = range[1] ? +range[1] : 0, end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  fs.createReadStream(full).pipe(res);
});

const wss = new WebSocketServer({ server, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  const client = { ws, role: null, id: null };
  ws.on('message', data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.t === 'hello') {
      if (m.role === 'host') { if (!isLocal(req)) return ws.close(); client.role = 'host'; }
      else if (m.role === 'tv') client.role = 'tv';
      else { client.role = 'player'; if (!join(client, m)) return; }
      clients.add(client); broadcast(); return;
    }
    if (m.t === 'ping') return ws.send('{"pong":1}');
    if (client.role === 'host' && hostActions[m.t]) { hostActions[m.t](m); broadcast(); }
    else if (client.role === 'player' && players.has(client.id)) { playerMsg(client, m); broadcast(); }
  });
  ws.on('close', () => {
    clients.delete(client);
    if (client.role === 'player') {
      const stillThere = [...clients].some(c => c.id === client.id);
      const p = players.get(client.id); if (p) p.on = stillThere;
      broadcast();
    }
  });
});

const first = listGames()[0];
if (first) loadGame(process.argv[2] ? path.basename(process.argv[2]) : (fs.existsSync(path.join(GAMES_DIR, 'christmas.json')) ? 'christmas.json' : first.file));

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  FAMILY JEOPARDY\n');
  console.log(`  Host (your computer): http://localhost:${PORT}/host`);
  console.log(`  TV board (cast this): http://localhost:${PORT}/tv`);
  console.log(`  Phones join at:       ${JOIN_URL}\n`);
  if (gameError) console.log('  ' + gameError);
});
