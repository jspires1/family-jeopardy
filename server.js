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
let phase = 'lobby';            // lobby | board | clue | open | answering | reveal
let cur = null;                 // {c, i}
let buzzKey = null, buzzName = null;
let locked = new Set();         // entity keys that already tried this clue
const players = new Map();      // id -> {id,name,team,on}
const teamNames = new Map();    // lowercase -> display
const scores = new Map();       // entity key -> score

const listGames = () => fs.readdirSync(GAMES_DIR).filter(f => f.endsWith('.json')).sort();

function loadGame(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(GAMES_DIR, path.basename(file)), 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(raw.categories) || !raw.categories.length) throw new Error('"categories" must be a non-empty list');
    game = {
      title: raw.title || 'Jeopardy!',
      categories: raw.categories.map((c, ci) => {
        if (!c.name || !Array.isArray(c.clues)) throw new Error(`Category ${ci + 1} needs a "name" and a "clues" list`);
        return {
          name: String(c.name),
          clues: c.clues.map((x, i) => {
            if (!x.clue || !x.answer) throw new Error(`"${c.name}" clue ${i + 1} needs "clue" and "answer"`);
            return { value: Number(x.value) || (i + 1) * 200, clue: String(x.clue), answer: String(x.answer), used: false };
          }),
        };
      }),
    };
    gameFile = path.basename(file); gameError = null;
    scores.clear(); cur = null; buzzKey = buzzName = null; locked = new Set();
    phase = 'board';
  } catch (e) {
    gameError = `Could not load ${file}: ${e.message}`;
  }
}

const entKey = p => (p.team ? 't:' + p.team.toLowerCase() : 'p:' + p.id);
const curClue = () => (cur && game ? game.categories[cur.c].clues[cur.i] : null);

function entities() {
  const m = new Map();
  for (const p of players.values()) {
    const k = entKey(p);
    if (!m.has(k)) m.set(k, { key: k, name: p.team || p.name, team: !!p.team, members: [], score: scores.get(k) || 0 });
    m.get(k).members.push({ name: p.name, on: p.on });
  }
  return [...m.values()];
}

function publicState() {
  const x = curClue();
  return {
    phase, title: game && game.title, joinUrl: JOIN_URL,
    cats: game ? game.categories.map(c => ({ name: c.name, cells: c.clues.map(q => ({ v: q.value, used: q.used })) })) : [],
    over: !!game && game.categories.every(c => c.clues.every(q => q.used)) && phase === 'board',
    cur: x ? { c: cur.c, i: cur.i, cat: game.categories[cur.c].name, value: x.value, clue: x.clue } : null,
    answer: x && phase === 'reveal' ? x.answer : null,
    ents: entities(), buzz: buzzKey, buzzName, locked: [...locked],
    teams: [...teamNames.values()],
  };
}

function viewFor(client) {
  const s = publicState();
  if (client.role === 'host') {
    const x = curClue();
    s.host = { answer: x ? x.answer : null, games: listGames(), gameFile, error: gameError };
  }
  if (client.role === 'player') {
    const p = players.get(client.id);
    s.me = p ? { id: p.id, name: p.name, team: p.team, key: entKey(p) } : null;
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
function closeClue() { phase = 'board'; cur = null; buzzKey = buzzName = null; locked = new Set(); }

const hostActions = {
  load: m => { loadGame(m.file); },
  select: m => {
    if (phase !== 'board' || !game) return;
    const q = game.categories[m.c]?.clues[m.i];
    if (!q || q.used) return;
    q.used = true; cur = { c: m.c, i: m.i }; locked = new Set(); buzzKey = buzzName = null; phase = 'clue';
  },
  open: () => { if (phase === 'clue' || phase === 'open') phase = 'open'; },
  correct: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) + x.value); phase = 'reveal';
  },
  wrong: () => {
    const x = curClue(); if (phase !== 'answering' || !x) return;
    scores.set(buzzKey, (scores.get(buzzKey) || 0) - x.value);
    locked.add(buzzKey); buzzKey = buzzName = null;
    phase = entities().every(e => locked.has(e.key)) ? 'reveal' : 'open';
  },
  reveal: () => { if (['clue', 'open', 'answering'].includes(phase)) { buzzKey = buzzName = null; phase = 'reveal'; } },
  back: () => { if (cur) closeClue(); },
  adjust: m => { if (scores.has(m.key) || entities().some(e => e.key === m.key)) scores.set(m.key, (scores.get(m.key) || 0) + Number(m.delta || 0)); },
  resetScores: () => scores.clear(),
  newGame: () => { if (gameFile) loadGame(gameFile); },
  kick: m => { const p = players.get(m.id); if (p) { players.delete(m.id); } },
};

function playerMsg(client, m) {
  if (m.t === 'buzz') {
    const p = players.get(client.id);
    if (!p || phase !== 'open') return;
    const k = entKey(p);
    if (locked.has(k)) return;
    buzzKey = k; buzzName = p.name; phase = 'answering';
  }
}

function join(client, m) {
  const id = String(m.id || '').slice(0, 40); if (!id) return;
  const name = String(m.name || '').trim().slice(0, 20) || 'Player';
  let team = String(m.team || '').trim().slice(0, 20);
  if (team) { const l = team.toLowerCase(); if (!teamNames.has(l)) teamNames.set(l, team); team = teamNames.get(l); }
  const old = players.get(id);
  players.set(id, { id, name, team, on: true });
  client.id = id;
  // moving teams: a solo player's old score stays with them
  if (old && entKey(old) !== entKey(players.get(id))) { /* scores stay with the entity they earned them for */ }
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const isLocal = req => HOST_ANYWHERE || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = url.pathname;
  if (file === '/qr.svg') {
    const svg = await QRCode.toString(JOIN_URL, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(svg);
  }
  if (file === '/host' && !isLocal(req)) { res.writeHead(403); return res.end('Host page is only available on the host computer.'); }
  file = { '/': '/play.html', '/tv': '/tv.html', '/host': '/host.html' }[file] || file;
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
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
      else { client.role = 'player'; join(client, m); }
      clients.add(client); broadcast(); return;
    }
    if (m.t === 'ping') return ws.send('{"pong":1}');
    if (client.role === 'host' && hostActions[m.t]) { hostActions[m.t](m); broadcast(); }
    else if (client.role === 'player') {
      if (m.t === 'join') join(client, m); else playerMsg(client, m);
      broadcast();
    }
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
if (first) loadGame(process.argv[2] ? path.basename(process.argv[2]) : first);

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  FAMILY JEOPARDY\n');
  console.log(`  Host (your computer): http://localhost:${PORT}/host`);
  console.log(`  TV board (cast this): http://localhost:${PORT}/tv`);
  console.log(`  Phones join at:       ${JOIN_URL}\n`);
  if (gameError) console.log('  ' + gameError);
});
