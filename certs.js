// https for phones, so their browsers allow the microphone (hands-free answers in auto-host mode).
// On first run this makes a small private "certificate authority" (CA) in certs/ that never leaves this
// computer except as the public certificate phones can install from /setup. Every server start then signs
// a fresh certificate for the current Wi-Fi address, so phones that trust the CA never see a warning,
// even after the address changes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

const DIR = path.join(__dirname, 'certs');
const CA_KEY = path.join(DIR, 'ca.key'), CA_CRT = path.join(DIR, 'ca.crt');
const pki = forge.pki;

function rsaKeys() { // Node's own key generator is much faster than forge's
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKey: pki.privateKeyFromPem(privateKey.export({ type: 'pkcs1', format: 'pem' })),
    publicKey: pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' })),
  };
}
const serial = () => '01' + crypto.randomBytes(15).toString('hex'); // positive, unique

function loadOrMakeCa() {
  if (fs.existsSync(CA_KEY) && fs.existsSync(CA_CRT)) {
    return { key: pki.privateKeyFromPem(fs.readFileSync(CA_KEY, 'utf8')), cert: pki.certificateFromPem(fs.readFileSync(CA_CRT, 'utf8')) };
  }
  const keys = rsaKeys(), cert = pki.createCertificate();
  cert.publicKey = keys.publicKey; cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400e3);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 86400e3);
  const name = [{ name: 'commonName', value: 'Family Jeopardy (this computer)' }, { name: 'organizationName', value: 'Family Jeopardy' }];
  cert.setSubject(name); cert.setIssuer(name);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CA_KEY, pki.privateKeyToPem(keys.privateKey), { mode: 0o600 });
  fs.writeFileSync(CA_CRT, pki.certificateToPem(cert));
  return { key: keys.privateKey, cert };
}

// Returns { key, cert } PEM strings for an https server on these IPs, plus the CA certificate (DER) for /setup.
function makeServerCert(ips) {
  const ca = loadOrMakeCa(), keys = rsaKeys(), cert = pki.createCertificate();
  cert.publicKey = keys.publicKey; cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400e3);
  cert.validity.notAfter = new Date(Date.now() + 390 * 86400e3); // iPhones refuse certificates valid for longer than 398 days
  cert.setSubject([{ name: 'commonName', value: ips[0] }]);
  cert.setIssuer(ca.cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [...new Set([...ips, '127.0.0.1'])].map(ip => ({ type: 7, ip })).concat([{ type: 2, value: 'localhost' }]) },
  ]);
  cert.sign(ca.key, forge.md.sha256.create());
  return {
    key: pki.privateKeyToPem(keys.privateKey),
    cert: pki.certificateToPem(cert) + pki.certificateToPem(ca.cert),
    caDer: Buffer.from(forge.asn1.toDer(pki.certificateToAsn1(ca.cert)).getBytes(), 'binary'),
  };
}

module.exports = { makeServerCert };
