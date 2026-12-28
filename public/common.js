// Shared WebSocket client with auto-reconnect and a watchdog.
// Phones that sleep (iPhones especially) can keep a dead connection that still looks open, so taps would
// silently go nowhere. We ping when things are quiet and reconnect if the server stops answering.
function connect(hello, onState, onStatus) {
  let ws = null, last = Date.now(), started = 0, stopped = false;
  const api = {
    send: m => ws && ws.readyState === 1 && ws.send(JSON.stringify(m)),
    close: () => { stopped = true; const w = ws; ws = null; try { w && w.close(); } catch {} },
  };
  function open() {
    if (stopped) return;
    const sock = ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    started = last = Date.now();
    sock.onopen = () => { if (sock !== ws) return; last = Date.now(); api.send(typeof hello === 'function' ? hello() : hello); onStatus && onStatus(true); };
    sock.onmessage = e => {
      if (sock !== ws) return;
      const t = performance.now(); last = Date.now();   // t: when this update arrived (phones time reactions from it)
      const s = JSON.parse(e.data); if (s.pong) return;
      s._t = t; onState(s);
    };
    sock.onclose = () => { if (sock !== ws) return; ws = null; onStatus && onStatus(false); if (!stopped) setTimeout(open, 500); };
  }
  function revive() { // drop a dead or stuck connection and start a fresh one
    if (stopped) return;
    const old = ws; ws = null; try { old && old.close(); } catch {}
    onStatus && onStatus(false); open();
  }
  setInterval(() => {
    if (stopped || !ws) return;
    const quiet = Date.now() - last;
    if (ws.readyState === 0 && Date.now() - started > 6000) return revive();   // stuck connecting
    if (ws.readyState !== 1) return;
    if (quiet > 9000) return revive();            // no updates and no answer to our pings: it's dead
    if (quiet > 4000) api.send({ t: 'ping' });
  }, 2000);
  // Coming back to the page (phone unlocked, app switched back): check right away instead of waiting.
  const check = () => {
    if (stopped || document.hidden) return;
    if (ws && ws.readyState === 0) return;          // still connecting
    if (!ws || ws.readyState !== 1) return revive();
    const t = Date.now(); api.send({ t: 'ping' });
    setTimeout(() => { if (last < t) revive(); }, 2500);
  };
  document.addEventListener('visibilitychange', check);
  addEventListener('pageshow', check);
  addEventListener('online', check);
  open();
  return api;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = n => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString();
