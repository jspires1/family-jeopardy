// Shared WebSocket client with auto-reconnect.
function connect(hello, onState, onStatus) {
  let ws, timer;
  const api = { send: m => ws && ws.readyState === 1 && ws.send(JSON.stringify(m)) };
  function open() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => { api.send(typeof hello === 'function' ? hello() : hello); onStatus && onStatus(true); clearInterval(timer); timer = setInterval(() => api.send({ t: 'ping' }), 15000); };
    ws.onmessage = e => { const s = JSON.parse(e.data); if (!s.pong) onState(s); };
    ws.onclose = () => { onStatus && onStatus(false); clearInterval(timer); setTimeout(open, 700); };
  }
  open();
  return api;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = n => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString();
