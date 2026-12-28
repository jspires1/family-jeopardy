// Starts a throwaway game server (free port, temporary copy of the practice game, voices off) and fake players.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const WebSocket = require('ws');
const ROOT = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject).listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function practiceGame(change) { // the practice game with no Daily Doubles and a short Final, so tests are predictable
  const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'games/test.json'), 'utf8'));
  g.dailyDoubles = 0; g.double.dailyDoubles = 0; g.final.seconds = 2;
  change && change(g);
  return g;
}

async function startServer(t, { change, env = {}, nodeArgs = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeopardy-test-'));
  fs.writeFileSync(path.join(dir, 'practice.json'), JSON.stringify(practiceGame(change)));
  const port = await freePort(), httpsPort = await freePort();
  const child = spawn(process.execPath, [...nodeArgs, 'server.js', 'practice.json'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: port, HTTPS_PORT: httpsPort, GAMES_DIR: dir, VOICE: 'off', JOIN_IP: '127.0.0.1', ...env },
  });
  const srv = { port, httpsPort, dir, log: '', url: `http://127.0.0.1:${port}` };
  child.stdout.on('data', d => { srv.log += d; }); child.stderr.on('data', d => { srv.log += d; });
  const sockets = [];
  t.after(async () => {
    sockets.forEach(w => w.terminate());
    const gone = new Promise(r => child.once('exit', r)); if (child.exitCode === null) { child.kill(); await gone; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; !srv.log.includes('Phones join at'); i++) {
    if (i > 200 || child.exitCode !== null) throw new Error('server did not start:\n' + srv.log);
    await sleep(50);
  }

  srv.connect = hello => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`); sockets.push(ws);
    const c = {
      get s() { return c.state; }, state: null,
      send: m => ws.send(JSON.stringify(m)),
      // wait until the state this client sees matches
      until: async (what, fn, ms = 10000) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (c.state && fn(c.state)) return c.state;
        throw new Error(`timed out waiting for: ${what} (phase ${c.state && c.state.phase})\n${srv.log}`);
      },
      phase: (p, ms) => c.until('phase ' + p, s => s.phase === p, ms),
    };
    ws.on('message', d => { const s = JSON.parse(d); if (!s.pong) { c.state = s; } });
    ws.on('error', reject);
    ws.on('open', async () => { c.send({ t: 'hello', ...hello }); try { await c.until('first state', () => true); resolve(c); } catch (e) { reject(e); } });
  });
  srv.player = name => srv.connect({ role: 'player', id: name.toLowerCase(), name });
  return srv;
}

// A game in auto-host mode, with a TV that "reads" each line instantly.
async function startAuto(t, names, opts) {
  const srv = await startServer(t, opts);
  const host = await srv.connect({ role: 'host' }), tv = await srv.connect({ role: 'tv' });
  const players = []; for (const n of names) players.push(await srv.player(n));
  const said = []; let last = 0;
  const timer = setInterval(() => {
    for (const x of tv.s.auto.says) if (x.n > last) { last = x.n; said.push(x.text); if (x.kind) tv.send({ t: 'spoken', n: x.n }); }
  }, 10);
  t.after(() => clearInterval(timer));
  host.send({ t: 'autoHost', on: true }); host.send({ t: 'toggleJoin' });
  await players[0].until('a first picker', s => s.auto.pickKey);
  const picker = () => players.find(p => p.s.auto.pickKey === p.s.me.key);
  // whoever has control picks a clue, then `who` buzzes in
  const pickAndBuzz = async (c, i, who) => {
    await who.until('someone to pick', s => s.phase === 'board' && s.auto.pickKey, 20000);
    picker().send({ t: 'pick', c, i });
    const s = await who.phase('open');
    who.send({ t: 'buzz', rt: 0, openId: s.openId });
    await who.phase('answering');
  };
  const verdict = async who => (await who.phase('judging')).auto.judging;
  const score = name => host.s.ents.find(e => e.name === name).score;
  return { srv, host, tv, players, said, picker, pickAndBuzz, verdict, score };
}
module.exports = { ROOT, sleep, startServer, startAuto };
