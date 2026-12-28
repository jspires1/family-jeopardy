// The Wi-Fi address changes mid-game: links, QR code and https certificate must follow without a restart.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), tls = require('tls');
const { startServer } = require('./helpers');

const certNames = port => new Promise((resolve, reject) => {
  const s = tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => { resolve(s.getPeerCertificate().subjectaltname); s.end(); });
  s.on('error', reject);
});

test('links and certificate follow a new Wi-Fi address', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeopardy-net-')), ipFile = path.join(dir, 'ip'), preload = path.join(dir, 'fake-wifi.js');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(ipFile, '192.168.4.105');
  fs.writeFileSync(preload, `const fs = require('fs'); require('os').networkInterfaces = () => { const address = fs.readFileSync(${JSON.stringify(ipFile)}, 'utf8'); return address ? { 'Wi-Fi': [{ family: 'IPv4', internal: false, address }] } : {}; };`);
  const srv = await startServer(t, { env: { JOIN_IP: '' }, nodeArgs: ['-r', preload] }), host = await srv.connect({ role: 'host' });
  assert.ok(host.s.joinUrl.includes('192.168.4.105'));
  assert.match(await certNames(srv.httpsPort), /192\.168\.4\.105/);
  fs.writeFileSync(ipFile, '192.168.4.108');
  await host.until('the new address', s => s.joinUrl.includes('192.168.4.108'));
  assert.ok(host.s.host.secureUrl.includes('192.168.4.108'));
  assert.match(await certNames(srv.httpsPort), /192\.168\.4\.108/);
});
